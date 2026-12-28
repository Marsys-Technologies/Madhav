-- Migration 1424. Contain the legacy sign-only scan. No chart or result rewrites.
-- The migration runner owns the transaction. Serialize the backfill with clears.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.phala_rectification_best IN SHARE ROW EXCLUSIVE MODE;

-- Human decisions are evidence about an old build, never authority for a new one.
-- Store only the decision and its original candidate reference, never event text.
CREATE TABLE IF NOT EXISTS public.phala_rectification_review_history (
    review_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    chart_id uuid NOT NULL REFERENCES public.charts(id) ON DELETE CASCADE,
    summary_id uuid NOT NULL,
    candidate_id uuid,
    candidate_birth_utc timestamptz,
    offset_minutes integer,
    scored_at timestamptz NOT NULL,
    adopted boolean NOT NULL,
    adopted_at timestamptz,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.phala_rectification_review_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phala_rectification_review_history FROM PUBLIC;
-- Default privileges can also name a reader. No secondary access to
-- decisions, including when accessed by an RLS-bypassing role.
DO $history_acl$
DECLARE
    recipient name;
BEGIN
    FOR recipient IN
        SELECT DISTINCT r.rolname FROM pg_catalog.pg_class c
        CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
        JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
        WHERE c.oid = 'public.phala_rectification_review_history'::regclass
          AND a.grantee <> c.relowner
    LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.phala_rectification_review_history FROM %I', recipient);
    END LOOP;
END;
$history_acl$;

INSERT INTO public.phala_rectification_review_history
    (chart_id, summary_id, candidate_id, candidate_birth_utc, offset_minutes, scored_at, adopted, adopted_at)
SELECT b.chart_id, b.id, b.best_candidate_id, b.candidate_birth_utc, b.offset_minutes,
       b.scored_at, b.native_adopted, b.adopted_at
FROM public.phala_rectification_best b
WHERE (b.native_adopted OR b.adopted_at IS NOT NULL)
  AND NOT EXISTS (SELECT FROM public.phala_rectification_review_history h WHERE h.summary_id = b.id);

CREATE OR REPLACE FUNCTION public.phala_record_rectification_review()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT NEW.native_adopted AND NEW.adopted_at IS NULL THEN RETURN NEW; END IF;
    ELSIF (OLD.native_adopted OR OLD.adopted_at IS NOT NULL OR NEW.native_adopted OR NEW.adopted_at IS NOT NULL)
          AND (OLD.id, OLD.chart_id, OLD.best_candidate_id, OLD.candidate_birth_utc, OLD.offset_minutes, OLD.scored_at)
          IS DISTINCT FROM
              (NEW.id, NEW.chart_id, NEW.best_candidate_id, NEW.candidate_birth_utc, NEW.offset_minutes, NEW.scored_at) THEN
        RAISE EXCEPTION 'A review belongs to its original candidate and build';
    ELSIF (OLD.native_adopted, OLD.adopted_at) IS NOT DISTINCT FROM
          (NEW.native_adopted, NEW.adopted_at) THEN
        RETURN NEW;
    END IF;
    INSERT INTO public.phala_rectification_review_history
        (chart_id, summary_id, candidate_id, candidate_birth_utc, offset_minutes, scored_at, adopted, adopted_at)
    VALUES (NEW.chart_id, NEW.id, NEW.best_candidate_id, NEW.candidate_birth_utc, NEW.offset_minutes,
            NEW.scored_at, NEW.native_adopted, NEW.adopted_at);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.phala_record_rectification_review() FROM PUBLIC;
DROP TRIGGER IF EXISTS phala_review_history ON public.phala_rectification_best;
CREATE TRIGGER phala_review_history
AFTER INSERT OR UPDATE ON public.phala_rectification_best
FOR EACH ROW EXECUTE FUNCTION public.phala_record_rectification_review();

-- Both clear and rebuild reference this function in their DELETE. A missing
-- migration therefore fails even during a mixed-version rollout.
CREATE OR REPLACE FUNCTION public.phala_review_ready(p_chart_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    IF current_setting('session_replication_role') = 'replica' OR NOT EXISTS (
        SELECT FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public.phala_rectification_best'::regclass
          AND tgname = 'phala_review_history' AND tgenabled IN ('O', 'A')
          AND tgfoid = 'public.phala_record_rectification_review()'::regprocedure
    ) THEN
        RAISE EXCEPTION 'Rectification review history unavailable';
    END IF;
    RETURN p_chart_id;
END;
$$;

-- This invoker function only checks trigger readiness and echoes its argument.
-- Table access and chart authorization remain with the calling role.
REVOKE ALL ON FUNCTION public.phala_review_ready(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.phala_review_ready(uuid) TO role_orchestrator, role_web_serve;

-- A single snapshot, including old/stale rows. No time, fit or split can be
-- inferred from this algorithm, even when its stored label says decisive.
CREATE OR REPLACE FUNCTION public.phala_get_rectification(p_chart_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object(
        'chart_id', p_chart_id,
        'candidate_count', count(*),
        'status', CASE WHEN count(*) = 0 THEN 'unavailable' ELSE 'not_estimated' END,
        'best_candidate_time', NULL, 'offset_minutes', NULL, 'confidence', NULL,
        'confidence_range', NULL, 'train_score', NULL, 'test_score', NULL,
        'auto_action', 'stage_for_review', 'load_bearing', false,
        'provenance_envelope', jsonb_build_object(
            'source', 'phala_rectification', 'asset', 'PH-4-3',
            'algorithm', 'sign_stability_only', 'freshness', 'unverified'
        )
    ) FROM public.phala_rectification WHERE chart_id = p_chart_id
$$;
COMMENT ON FUNCTION public.phala_get_rectification(uuid) IS
    'Structural sign-scan availability only. No birth-time estimate or calibration.';
