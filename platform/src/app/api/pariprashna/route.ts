import { meteringRequest, setMeteringAttribution } from '@/lib/metering/context'
import {resolveReadingPersona,personaReadingGuidance} from '@/lib/account/reading-persona'
/**
 * /api/pariprashna — Paripraśna consult route (lane PB-1/S-1, wave DHĀRĀ).
 *
 * A FORK (never an edit) of `/api/chat/consult/route.ts`. The consult route
 * runs the whole planner → tool-fetch → bundle pipeline BEFORE opening its
 * stream (inside `runAdapterDispatch`), so its first bytes only arrive after
 * the planner (an LLM call, seconds) completes, and a planner fault surfaces as
 * a post-nothing HTTP 4xx/5xx.
 *
 * Paripraśna INVERTS that ordering: the SSE stream opens and writes `turn.open`
 * + `phase{plan,start}` as its FIRST bytes, BEFORE the planner runs. Everything
 * heavy (chart resolution, planner, retrieval, synthesis, persistence) then runs
 * INSIDE the stream, and every fault — planner, chart, adapter — becomes an
 * in-stream `error` event, never a post-headers HTTP status.
 *
 * What it SHARES with consult (in-process, no forking of engine internals):
 *   • the SAME in-process retrieval registry (`getToolByName` → `getCapability`
 *     → `cap.handler(...)` — a direct function call, ZERO HTTP to any MCP edge);
 *   • the SAME planner (`callPipelinePlanner`), floor compiler, budget arbiter,
 *     NO-LEAKAGE filter, agentic loop (`runAgenticLoop` + `executeMCPTool`);
 *   • the SAME persistence path (`runOnFinishWriteThrough` → the existing
 *     `writeConversationMessages`), with the prediction-candidate detector left
 *     wired exactly as it fires today (it lives inside that shared helper).
 *
 * What differs: the wire format. Instead of AI-SDK UIMessage data-parts, this
 * route emits the typed Paripraśna vocabulary (`@/lib/pariprashna/protocol`),
 * Zod-validated end-to-end with ZERO `as any` in the writer path.
 *
 * ── P0-C / RF-1 PORTS REFACTOR (behaviour-preserving) ───────────────────────
 * This file was 1,179 lines and was the collision point for six later lanes.
 * Its pipeline now lives in `@/lib/pariprashna/pipeline/*` as the typed stage
 * modules PARIPRASHNA_ARCHITECTURE §3 names, and this file is the SHELL: it
 * mints the turn's identity, opens the stream, owns the emitter and the single
 * `finish()`, calls the stages in order, and maps the one fatal catch. Nothing
 * about the wire changed — the equality is proven scenario-by-scenario by
 * `tests/pariprashna/route_ports/`, whose baselines were captured against the
 * pre-refactor file (git history, commit order).
 *
 * WHERE TO MAKE A CHANGE NOW (the whole point of the refactor):
 *   safety / injection / entitlement  → pipeline/safety_gate.ts
 *   planning, floors, NO-LEAKAGE      → pipeline/plan_stage.ts
 *   retrieval, evidence, completeness → pipeline/evidence_stage.ts
 *   synthesis stream, passes, seams   → pipeline/synthesis_stage.ts
 *   citation / grounding validation   → pipeline/validation_stage.ts
 *   block + canonical-part vocabulary → pipeline/reading_parts.ts
 *   provenance + reader receipt       → pipeline/receipt_stage.ts
 *   write-through + canonical write   → pipeline/persistence_stage.ts
 *
 * Lane scope (PB-1/S-1): protocol + route only. The existing consult route is
 * byte-identical (must_not_touch). Verbosity binding is stubbed — see TODO(PB-4).
 */

import { PariprashnaEmitter } from '@/lib/pariprashna/protocol/emitter'
import { openTurnBuffer, appendBufferedEvent } from '@/lib/pariprashna/protocol/ring_buffer'
import { beginTurnCapture, captureEvent, endTurnCapture } from '@/lib/pariprashna/protocol/stream_capture'

import type { TurnIdentity, TurnParams } from '@/lib/pariprashna/pipeline/stage_context'
import {
  admitRequest,
  admitWithinLimits,
  bindTurnParams,
  bindByokTurnParams,
  authorizeTurn,
  runSafetyPolicyGate,
} from '@/lib/pariprashna/pipeline/safety_gate'
import { configService } from '@/lib/config'
import { AiConsoleError } from '@/lib/ai-console/errors'
import { DuplicateTurnRequestError } from '@/lib/ai-console/repository'
import { deriveClientRequestTurnId } from '@/lib/pariprashna/request_identity'
import { authenticateByokUser, prepareByokTurn } from '@/lib/pariprashna/pipeline/byok_preflight'
import { LEGACY_TURN_RUNTIME, type TurnRuntime } from '@/lib/pariprashna/pipeline/turn_runtime'
import { runPlanStage } from '@/lib/pariprashna/pipeline/plan_stage'
import { runEvidenceStage } from '@/lib/pariprashna/pipeline/evidence_stage'
import { assembleSynthesisContext, runSynthesisStage } from '@/lib/pariprashna/pipeline/synthesis_stage'
import { runValidationStage } from '@/lib/pariprashna/pipeline/validation_stage'
import { emitCompletenessReceipt } from '@/lib/pariprashna/pipeline/receipt_stage'
import { runPersistenceStage } from '@/lib/pariprashna/pipeline/persistence_stage'
import { buildGroundingSummary } from '@/lib/pariprashna/citations/grounding_summary'
import { buildStructuredResponseAccountability, restoreRegisterCitationMarkers } from '@/lib/vidhi/inquiry'
import { getPinnedCapabilityKnowledgeSnapshot } from '@/lib/retrieval/registry/knowledge'
import { isByokEvidencePayloadWithinLimit, validateByokUiMessages } from '@/lib/limits/byok_admission'
import { getChartReadinessMap } from '@/lib/charts/readiness'

export const maxDuration = 120

export async function POST(request: Request) {
  return meteringRequest(() => executeMeteredRequest(request))
}

async function executeMeteredRequest(request: Request) {
  const requestStartedAt = Date.now()
  const byokEnabled = configService.getFlag('AI_CONSOLE_BYOK')

  // ── Pre-stream: auth + validation only (fast; real HTTP responses). ────────
  // Everything DB/LLM-bound runs INSIDE the stream so `turn.open` is the first
  // byte and every downstream fault is an in-stream `error` event.
  const admission = await admitRequest(request)
  if (!admission.admitted) return admission.response
  const { user, body, chartId } = admission.value
  let { messages } = admission.value
  if (body.client_request_id && !byokEnabled) {
    return Response.json({ code: 'CLIENT_REQUEST_RECOVERY_UNAVAILABLE', error: 'Durable request recovery is unavailable.' }, { status: 503 })
  }

  // Conversation identity is resolvable synchronously (generated for a first
  // turn) so `turn.open` can carry it before any DB round-trip.
  const clientConversationId = body.conversationId
  // V3-E-045: `turnId` and `queryId` used to be two independently-generated
  // `crypto.randomUUID()` calls for what is, in practice, one durable turn
  // identity — the wire (`turn.open`/`turn.commit`/`turn.close`/
  // `receipt.define`, all keyed on `turn_id`) and the persisted
  // `conversation_messages.metadata_json.custom.queryId` for that same turn's
  // message pointed at two different UUIDs, so a caller holding only the wire
  // `turn_id` could not look up the persisted row by that id directly.
  // `queryId` is consumed downstream purely as an opaque correlation id — a
  // `pending_streams` row key (`ON CONFLICT (query_id)`, upserted/deleted only
  // by this same turn, so reusing `turnId` cannot collide with another turn's
  // row any more than the old independent UUID could), a `plan.query_plan_id`
  // stamp, and an optional planner trace tag — nothing parses its format or
  // requires it to differ from `turnId`, so the safe fix is to derive it
  // directly from `turnId` rather than mint a second random UUID.
  const turnId = body.client_request_id
    ? deriveClientRequestTurnId(user.uid, chartId, body.client_request_id)
    : crypto.randomUUID()
  const identity: TurnIdentity = {
    chartId,
    clientConversationId,
    isFirstTurn: !clientConversationId,
    conversationId: clientConversationId ?? crypto.randomUUID(),
    turnId,
    queryId: turnId,
  }
  const { conversationId } = identity
  setMeteringAttribution({ userId:user.uid,conversationId,turnId,channel:'web',purpose:'customer',payer:'platform' })

  let runtime: TurnRuntime = LEGACY_TURN_RUNTIME
  let params: TurnParams
  if (byokEnabled) {
    try {
      messages = await validateByokUiMessages(messages)
      const auth = await authenticateByokUser()
      if (auth.user.uid !== user.uid) throw new AiConsoleError('AI_PERMISSION_DENIED')
      const questionChars = messages
        .filter(message => message.role === 'user')
        .flatMap(message => message.parts ?? [])
        .filter(part => part.type === 'text')
        .reduce((total, part) => total + ((part as { text?: string }).text?.length ?? 0), 0)
      runtime = await prepareByokTurn({
        userId: user.uid,
        role: auth.profile.role,
        chartId,
        conversationId,
        isFirstTurn: identity.isFirstTurn,
        turnId,
        requestedSelection: body.ai_selection,
        questionChars,
        ...(body.client_request_id ? { rejectExistingTurn: true } : {}),
      })
      params = bindByokTurnParams(body, runtime)
    } catch (error) {
      if (runtime.kind === 'byok') runtime.releaseAdmission()
      if (error instanceof DuplicateTurnRequestError) {
        return Response.json({ code: 'CLIENT_REQUEST_ALREADY_CLAIMED', error: error.message }, { status: 409 })
      }
      const safe = error instanceof AiConsoleError ? error : new AiConsoleError('AI_EXECUTION_FAILED')
      return Response.json(safe.toJSON(), { status: safe.code === 'AI_RATE_LIMITED' ? 429 : 400 })
    }
  } else {
    // Flag-off order remains exactly the established bind → legacy admission.
    params = await bindTurnParams(body, request)
    const withinLimits = await admitWithinLimits({ user, params })
    if (!withinLimits.admitted) return withinLimits.response
  }

  const turnAbort = runtime.kind === 'byok' ? new AbortController() : undefined
  const turnSignal = turnAbort
    ? AbortSignal.any([request.signal, turnAbort.signal])
    : request.signal
  let sourceCancelled = false
  let execution: Promise<void> | undefined
  let runtimeFinalized = false
  const finalizeRuntime = (): void => {
    if (runtimeFinalized || runtime.kind !== 'byok') return
    runtimeFinalized = true
    runtime.releaseAdmission()
  }
  let captureEnded = false
  const endCapture = () => {
    if (captureEnded) return
    captureEnded = true
    endTurnCapture(turnId)
  }

  // ── Open the stream. `turn.open` + `phase{plan,start}` are the FIRST bytes. ─
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      execution = (async () => {
      if (runtime.kind === 'byok' && turnSignal.aborted) {
        return
      }
      // PB-2/M-5: seed this turn's ring buffer BEFORE the first event is
      // emitted, so a resume request that races the very first byte still
      // finds turn metadata. Awaited (not fire-and-forget) for exactly that
      // reason — the write is a single Redis SET (or in-memory Map.set) and
      // is not on the model-latency critical path.
      try {
        await openTurnBuffer({ turnId, chartId, conversationId })
        if (runtime.kind === 'byok' && turnSignal.aborted) {
          return
        }
      } catch (error) {
        controller.error(error)
        return
      }
      // SAMĀPTI/B-PB8-BYTEEQ: opt-in, sampled, durable capture of this turn's
      // raw wire stream so BRIEF_PB-2 §G-1's "byte-equality against one real
      // deployed reading" can actually be run (see
      // protocol/stream_capture.ts). OFF unless PARIPRASHNA_STREAM_CAPTURE=1;
      // decided ONCE here so a turn is captured whole or not at all.
      let em: PariprashnaEmitter
      try {
        beginTurnCapture({ turnId, conversationId, chartId })
        em = new PariprashnaEmitter(controller, (event) => {
          void appendBufferedEvent(turnId, event)
          void captureEvent(turnId, event)
        })

        // FIRST BYTES — before the planner, before any DB/LLM work.
        em.turnOpen({
          turn_id: turnId,
          conversation_id: conversationId,
          chart_id: chartId,
          model_id: params.modelId,
          reading_depth: params.readingDepth,
          length_tier: params.lengthTier,
        })
        em.phase({ phase: 'plan', status: 'start' })
      } catch (error) {
        endCapture()
        controller.error(error)
        return
      }

      let finished = false
      const finish = (status: 'ok' | 'error' | 'aborted'): void => {
        if (finished) return
        finished = true
        if (!sourceCancelled) {
          em.turnClose({ turn_id: turnId, status, ms: Date.now() - requestStartedAt })
          em.close()
        }
        // Release the in-process capture mark AFTER the terminal turn.close has
        // been emitted (and therefore captured) — never before.
        endCapture()
      }

      try {
        // ── Entitlement + conversation resolution (PPR-11, fail-closed). ─────
        const authorized = await authorizeTurn({ em, user, identity })
        if (authorized.halted) return finish(authorized.status)
        const beforePreparation = (await getChartReadinessMap([chartId])).get(chartId)
        if (beforePreparation?.preparationDataUnavailable) {
          em.error({
            code: 'CHART_PREPARATION_INCOMPLETE',
            message: authorized.value.chartPermission === 'all'
              ? 'Chart preparation is in progress or needs a retry. Open Chart Preparation to check its status.'
              : 'Chart preparation is incomplete. Try again later or ask the chart owner or an administrator for help.',
            retryable: true,
            phase: 'plan',
          })
          return finish('error')
        }
        if(body.persona_id !== undefined){
          try {
            if(typeof body.persona_id !== 'string')throw Error('Persona unavailable')
            const persona=await resolveReadingPersona(user.uid,body.persona_id)
            params={...params,personaGuidance:personaReadingGuidance(persona),style:persona.default_style ?? params.style}
          } catch {
            em.error({code:'PERSONA_UNAVAILABLE',message:'The selected persona could not be loaded. Choose another persona and try again.',retryable:true,phase:'plan'})
            return finish('error')
          }
        }
        if (runtime.kind === 'byok' && turnSignal.aborted) return finish('aborted')

        // ── Safety (PPR-12, lane G1-A). AFTER consent (it needs subject_kind),
        //    BEFORE the planner (a blocked class must never build a plan). ────
        const safetyGate = await runSafetyPolicyGate({
          em,
          identity,
          messages,
          subjectKind: authorized.value.subjectKind,
        })
        if (safetyGate.halted) return finish(safetyGate.status)
        if (runtime.kind === 'byok' && turnSignal.aborted) return finish('aborted')
        const safetyDecision = safetyGate.value

        // ── Plan: query text → planner → budgets → floors → NO-LEAKAGE. ──────
        const planned = await runPlanStage({
          em, request, messages, identity, params, safetyDecision, runtime, abortSignal: turnSignal,
          chartPermission: authorized.value.chartPermission,
        })
        if (planned.halted) return finish(planned.status)
        if (runtime.kind === 'byok' && turnSignal.aborted) return finish('aborted')
        const {
          plan,
          queryPlan,
          manifest,
          orientationPromise,
          queryText,
          lastUserMessage,
          toolsAuthorized,
          plannerModelId,
          plannerLatencyMs,
          judgmentFlags,
          inquiryContract,
        } = planned.value
        // The plan-time pass may have ESCALATED the decision (a plan revealing a
        // health or longevity domain the question's wording hid). If it crossed
        // into the seal path, no reading leaves this session — stop here, before
        // retrieval and before synthesis. The plan is already built and that is
        // accepted: the requirement HS-3/HS-4 enforce is that no INTERPRETATION
        // goes out unreviewed, not that no plan was ever composed.
        const postPlanSafety = planned.value.safetyDecision
        if (
          postPlanSafety.enforced &&
          postPlanSafety.action !== safetyDecision.action &&
          (postPlanSafety.action === 'seal_pending_signoff' || postPlanSafety.action === 'hard_stop')
        ) {
          const { SEAL_PENDING_ACKNOWLEDGMENT, HS2_FIXED_RESPONSE } = await import('@/lib/pariprashna/safety')
          const text =
            postPlanSafety.action === 'hard_stop' ? HS2_FIXED_RESPONSE : SEAL_PENDING_ACKNOWLEDGMENT
          em.flag({ code: `safety_decision:${postPlanSafety.action}`, level: 'warn', detail: 'escalated at plan time' })
          em.blockOpen({ block_id: 'safety-postplan-0', pass_id: 1, role: 'prose' })
          em.blockDelta({ block_id: 'safety-postplan-0', delta: text })
          em.blockCommit({ block_id: 'safety-postplan-0', text })
          return finish('ok')
        }

        // ── Evidence: retrieval pass 1 + completeness receipt. ───────────────
        const evidence = await runEvidenceStage({
          em,
          request,
          chartId,
          userUid: user.uid,
          plan,
          queryPlan,
          manifest,
          toolsAuthorized,
          orientationPromise,
          inquiryContract,
          abortSignal: turnSignal,
          // `authorizeTurn` above authorized this caller on this chart (fail-closed); the shared
          // successor envelope takes its actual result, plus the safety pass's exclusions, so a
          // successor is held to everything the plan-time capabilities were.
          chartPermission: authorized.value.chartPermission,
          excludedCapabilities: postPlanSafety.excluded_capabilities,
        })
        if (runtime.kind === 'byok' && turnSignal.aborted) return finish('aborted')
        const afterPreparation = (await getChartReadinessMap([chartId])).get(chartId)
        if (afterPreparation?.preparationDataUnavailable ||
            afterPreparation?.latestRunId !== beforePreparation?.latestRunId) {
          em.error({
            code: 'CHART_PREPARATION_INCOMPLETE',
            message: 'The chart changed during evidence retrieval. Try your question again once preparation is ready.',
            retryable: true,
          })
          return finish('error')
        }
        if (runtime.kind === 'byok') {
          if (!isByokEvidencePayloadWithinLimit({ messages, bundle: evidence.bundle,
            toolResults: evidence.validToolResults })) throw new AiConsoleError('AI_EXECUTION_FAILED')
        }

        // ── Synthesis: prompt assembly, then the streaming interpretation. ───
        const synthesisContext = await assembleSynthesisContext({
          messages,
          bundle: evidence.bundle,
          plan,
          orientation: evidence.orientation,
          conversationId,
          safetyDecision: postPlanSafety,
          lengthTier: params.lengthTier,
          personaGuidance:params.personaGuidance,
          // Synthesis is shown the inquiry's admitted evidence, register-annotated, so the fact
          // register describes what the model actually saw (RC-6.2 Portal).
          ...(evidence.inquiryContract
            ? { admittedEvidence: {
                contract: evidence.inquiryContract,
                payloads: evidence.validToolResults,
                snapshot: getPinnedCapabilityKnowledgeSnapshot(),
              } }
            : {}),
          ...(runtime.kind === 'byok' ? {
            workerExecutor: runtime.executors.worker,
            abortSignal: turnSignal,
            maxOutputTokens: params.modelMeta.maxOutputTokens,
          } : {}),
        })
        const synthesized = await runSynthesisStage({
          em,
          request,
          messages,
          queryText,
          params,
          queryPlan,
          context: synthesisContext,
          safetyDecision: postPlanSafety,
          // ── INJECTION CONTAINMENT (lane G1-G · PPR-13 / PPR-11). ──────────
          // `chartId` is the AUTHENTICATED chart — it came from the request
          // body, was UUID-validated pre-stream, and was re-authorized against
          // the caller by `authorizeTurn` above. It is deliberately the ONLY
          // entitled id handed to the answer-side scan: this turn is scoped to
          // one chart, so any OTHER chart named in the answer is out of scope
          // for this reading even if the caller happens to own it elsewhere.
          // Widening this to the caller's whole entitled set would weaken the
          // scan to no benefit.
          authorizedChartIds: [chartId],
          removedCapabilities: planned.value.removedCapabilities,
          // Lane G2-B. This turn's own retrieval scope — the citation
          // resolver (when the flag is on) prefetches labels against exactly
          // what THIS turn retrieved, never a wider or unrelated source.
          validToolResults: evidence.validToolResults,
          // P2-close item 6 (lane P2-E's own follow-up, filed in
          // synthesis_observation.ts's header comment). `turnId`/`conversationId`
          // already live in `identity`; `user.uid` is the authenticated caller.
          // Wiring this activates the honest-skip-when-absent write this
          // module has carried since P2-E — see its header for why identity
          // was left optional rather than fabricated.
          observability: { turnId, conversationId, userId: user.uid },
          abortSignal: turnSignal,
          ...(runtime.kind === 'byok' ? { synthesizerExecutor: runtime.executors.synthesizer } : {}),
        })
        if (synthesized.halted) return finish(synthesized.status)
        if (runtime.kind === 'byok' && turnSignal.aborted) return finish('aborted')
        const { assembler, accumulatedText, synthesisStartedAt } = synthesized.value
        // Lane G2-B. Server-derived grounding summary — counts + grade rollup
        // from what the rewriter actually resolved this turn, completeness
        // line read straight off the SAME completeness receipt
        // `emitCompletenessReceipt` reports below (never a second,
        // independently-computed coverage number). `null` (no summary) when
        // the flag was off this turn — the honest absence the client's
        // adapter reads as "fall back to your own estimate, and label it".
        const groundingSummary = synthesized.value.citationRewriteEnabled
          ? buildGroundingSummary({
              resolvedCitations: synthesized.value.resolvedCitations,
              hallucinationCount: synthesized.value.citationHallucinationCount,
              completenessReceipt: evidence.completenessReceipt,
            })
          : undefined
        // The tool-sequence anomaly reaches the RECEIPT as well as the wire
        // (PPR-13: "trace-flagged"). `judgmentFlags` is the receipt's own
        // channel and is read by the validation stage.
        if (synthesized.value.toolSequenceMonitor?.anomalous) {
          judgmentFlags.push('injection_tool_sequence_anomaly')
        }
        const responseAccountability = evidence.inquiryContract
          ? buildStructuredResponseAccountability(evidence.inquiryContract, {
              // The live rewriter already turned register sentinels into `[n]` markers; give
              // accountability the handles those markers stood for (no-op when the flag is off).
              response_text: restoreRegisterCitationMarkers(accumulatedText, synthesized.value.resolvedCitations),
              evidence_payloads: evidence.validToolResults,
              knowledge_snapshot: getPinnedCapabilityKnowledgeSnapshot(),
              ...(synthesisContext.visibleCitationHandles
                ? { synthesis_visible_handles: synthesisContext.visibleCitationHandles }
                : {}),
            })
          : null

        // ── Validation: the B.11 citation gate (adapter-path parity). ────────
        const citationGate = runValidationStage({
          em,
          accumulatedText,
          bundle: evidence.bundle,
          validToolResults: evidence.validToolResults,
          plan,
          judgmentFlags,
        })

        // ── Finalize: provenance stamp, write-through, canonical turn write. ─
        const persisted = await runPersistenceStage({
          em,
          identity,
          params,
          user,
          isSuperAdmin: authorized.value.isSuperAdmin,
          messages,
          lastUserMessage,
          plan,
          plannerModelId,
          plannerLatencyMs,
          committedBlocks: assembler.committedBlocks,
          accumulatedText,
          validToolResults: evidence.validToolResults,
          citationGate,
          synthesisStartedAt,
          abortSignal: turnSignal,
          safetyDecision: postPlanSafety,
          citationRewriteEnabled: synthesized.value.citationRewriteEnabled,
          resolvedCitations: synthesized.value.resolvedCitations,
          groundingSummary,
          // Lane G3-A (PPR-01). Real, already-computed sources for the
          // AcharyaReadingReceipt's `coverage`/`honest_gaps` and
          // `evidence_grades.hallucination_count` fields — see
          // persistence_stage.ts's own doc comment on these params. No-op
          // when PARIPRASHNA_RECEIPT_EMISSION_ENABLED is off (the default).
          completenessReceipt: evidence.completenessReceipt,
          citationHallucinationCount: synthesized.value.citationHallucinationCount,
          responseAccountability,
          runtime,
        })

        // Completeness + aggregated judgment flags (grade/flag — always emitted).
        emitCompletenessReceipt({
          em,
          completenessReceipt: evidence.completenessReceipt,
          inquiryContract: evidence.inquiryContract,
          responseAccountability,
        })

        em.phase({ phase: 'finalize', status: 'end' })
        // A refused or unverified write closes the turn as an error, never 'ok'.
        return finish(persisted.status)
      } catch (fatal) {
        if (runtime.kind === 'byok' && turnSignal.aborted) return finish('aborted')
        console.error('[pariprashna] fatal in-stream error:', fatal)
        if (runtime.kind === 'byok') {
          const safe = fatal instanceof AiConsoleError ? fatal : new AiConsoleError('AI_EXECUTION_FAILED')
          em.error(safe.toJSON())
        } else {
          em.error({ code: 'INTERNAL', message: fatal instanceof Error ? fatal.message : String(fatal), retryable: false })
        }
        return finish('error')
      }
      })().finally(finalizeRuntime)
      if (runtime.kind === 'byok') {
        void execution.catch(() => undefined)
        return
      }
      return execution
    },
    async cancel() {
      if (runtime.kind !== 'byok') return
      sourceCancelled = true
      turnAbort!.abort()
      await execution?.catch(() => undefined)
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      // Acceptance evidence must identify the exact served source revision.
      // The deploy workflow supplies this immutable SHA; omit rather than
      // fabricate a value in local development.
      ...(process.env.NIRMANA_DEPLOYED_SHA
        ? { 'x-madhav-source-revision': process.env.NIRMANA_DEPLOYED_SHA }
        : {}),
    },
  })
}
