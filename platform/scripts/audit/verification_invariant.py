#!/usr/bin/env python3
"""verification_invariant.py — the standing watchdog for `verification_pass_status`.

WHY THIS EXISTS
---------------
Four M-22 campaigns each declared completion and each was followed by a deeper layer:

  1. F-11 fixed the writers that emitted a bare `PASS` — and left 10,591 `PASS` rows in the data.
  2. §6.15 fixed TAP-6's false red — while the detector stayed blind to two emit forms.
  3. §6.17 widened the detector — and credited `chart_dashas` as earned.
  4. §6.18 found that 0.18% of those rows had ever been examined: every `_verify_*` reads
     `level_n == 1` and the verdict was broadcast to every level.

Each layer was DISCOVERED by someone looking, not REPORTED by anything watching. Every one of
them would have been caught by one of the three checks below, all of which are cheap and none of
which existed. That is the whole point of this file: the estate should tell us it has drifted
instead of waiting for the next audit to notice.

It is deliberately NOT a required PR check — it measures the DATA, which a PR does not change.
It runs on a schedule and on dispatch. See .github/workflows/verification-invariant.yml.

    python platform/scripts/audit/verification_invariant.py            # all checks
    python platform/scripts/audit/verification_invariant.py --report   # tier counts when data is available

Exit 0 = all watchdog checks pass or the counts-only report was produced.
Exit 1 = a watchdog check reported FAIL, including liveness with no DATABASE_URL.
Exit 3 = incomplete coverage with no measured failure, or no DATABASE_URL in report mode.
DATABASE_URL is read from the environment and never taken as an argument.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from decimal import Decimal
from typing import NamedTuple

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "python-sidecar"))

from brahmagyan.verification_vocab import (  # noqa: E402
    ALL_STATUSES,
    DIVERGENT_FLAGGED,
    PROHIBITED_STATUSES,
    VERIFICATION_PASS_STATUS_VOCAB,
    VERIFIED_STATUSES,
    two_pass_verdict,
)

#: Per-table declaration of which rows a verifier DEMONSTRABLY examines.
#:
#: This is the load-bearing declaration in the file, and it is deliberately explicit rather than
#: inferred: a wrong entry here makes the check lie in the same direction the estate already
#: lied. Each predicate must mirror the writer's own verifier input filter.
#:
#: `chart_dashas`: every `_verify_*` in ga_dashas_writer.py opens with
#: `[r for r in rows if r["level_n"] == 1]`, and `_verify_vimshottari` is additionally
#: pre-filtered on `kp_sublevel is None` at its call site.
#:
#: The chart_facts, bodha_msr_signals and kala_tithi_pravesha checks below replay evidence
#: rather than count category matches. Unrecognised chart_facts and chart_divisionals remain
#: incomplete. An undeclared table with verified claims still fails.
EXAMINED_PREDICATE: dict[str, str] = {
    # PR #1056 (2026-08-05) wired `_apply_vimshottari_independent_verification` into
    # ga_dashas_writer.build_system()'s vimshottari branch: every level_n 1-4, non-KP vimshottari
    # row now earns its OWN verdict via genuine per-row comparison against an independently
    # re-implemented dasha tree (see that function's docstring — it is not a broadcast). Every
    # OTHER system (yogini, ashtottari, chara_karaka, naisargika, mudda, kalachakra, narayana)
    # still only examines level_n=1 (#1029's original scoping, unchanged). This predicate widened
    # 2026-08-06 (post-salvage T4) — the KP/Surya-Siddhanta dasha rebuild was the first production
    # write to exercise #1056's write path since it merged, and its own genuinely-examined level
    # 2-4 rows tripped this check because the predicate had never been updated to match.
    "chart_dashas": "kp_sublevel IS NULL AND (level_n = 1 OR (system_id = 'vimshottari' AND level_n <= 4))",
}

#: Divergence tolerance. Zero: a row claiming a verified tier that no verifier examined is not a
#: rounding error, it is the defect. Declared as a constant so raising it is a visible decision.
CLAIM_EVIDENCE_TOLERANCE = 0


def _tables_with_column(cur) -> list[str]:
    cur.execute(
        """
        SELECT table_name FROM information_schema.columns
        WHERE column_name = 'verification_pass_status' AND table_schema = 'public'
          AND table_name NOT LIKE %s
        ORDER BY table_name
        """,
        ("%\\_\\_ssv\\_%",),
    )
    return [r[0] for r in cur.fetchall()]


class _Fact(NamedTuple):
    chart: object
    frame: str
    id: str
    category: str
    key: str
    subject: str
    num: Decimal | None
    text: str | None
    tolerance: float | None
    source: str
    engine: str


def _longitude(value) -> bool:
    return type(value) in (int, float, Decimal) and 0 <= float(value) < 360


def _kp_matches(fact, positions, divisions) -> bool:
    """Replay both paths used by ga_kp_significators, including the actual L0 citation."""
    from brahmagyan.l0_kp_sublord_division import lookup_division
    from ga_writers.ga_kp_significators import PLANET_TO_SUBJECT, SIGNIFYING_BODIES
    from ga_writers.ga_nakshatra_compute import compute_kp_lords

    keys = ("star_lord", "sub_lord")
    if fact.key not in keys or fact.subject not in {PLANET_TO_SUBJECT[b] for b in SIGNIFYING_BODIES}:
        return False
    lon = positions.get((fact.chart, fact.frame, fact.subject))
    if lon is None:
        return False
    ref = lookup_division(lon, divisions)
    live = compute_kp_lords(lon)
    return (all(ref[k] == live[k] for k in keys)
            and fact.num is None and fact.text == ref[fact.key]
            and fact.source == f"ga_nakshatra:kp_significators:REF bg_kp_sublord_division:division_index={ref['division_index']}")


def _solar_matches(fact, positions, sign_lords, nak_lords) -> bool:
    """BPHS Ch.3 over the source Sun. Check each stored field, never broadcast longitude agreement."""
    from brahmagyan.nakshatra_vocabulary import nakshatra_number
    from ga_writers.ga_sensitive_writer import SIGNS, UPAGRAHA_TWO_PASS_TOLERANCE_ARCSEC as tolerance

    sun = positions.get((fact.chart, fact.frame, "SUN"))
    if (sun is None or not fact.engine or fact.source != f"pyjhora_adapter.sensitive/{fact.engine}"
            or fact.tolerance is None or not 0 <= fact.tolerance <= tolerance):
        return False
    dhuma = sun + 400 / 3  # 133°20′
    angles = {"DHUMA": dhuma, "VYATIPATA": -dhuma, "PARIVESHA": 180 - dhuma,
              "INDRACHAPA": dhuma - 180, "UPAKETU": sun - 30}
    if fact.subject not in angles:  # KALA has no independent path.
        return False
    angle = angles[fact.subject] % 360
    if fact.key == "longitude_sidereal":
        return (fact.text is None and _longitude(fact.num)
                and abs((float(fact.num) - angle + 180) % 360 - 180) * 3600 <= tolerance)
    sign = int(angle / 30)
    nak = int(angle * 27 / 360)
    if fact.key == "house_d1":
        lagna = positions.get((fact.chart, fact.frame, "LAGNA"))
        return lagna is not None and fact.text is None and fact.num == (sign - int(lagna / 30)) % 12 + 1
    if fact.key == "pada":
        return fact.text is None and fact.num == int(angle * 108 / 360) % 4 + 1
    if fact.num is not None or not fact.text:
        return False
    if fact.key == "nakshatra":
        return nakshatra_number(fact.text) == nak + 1  # Includes registered historical spellings.
    return fact.text == {"sign": SIGNS[sign], "sign_lord": sign_lords.get(SIGNS[sign]),
                         "nakshatra_lord": nak_lords.get(nak % 9)}.get(fact.key)


def _fact_evidence(cur) -> tuple[dict[str, _Fact], int, int]:
    """Only successfully replayed facts may support a downstream signal."""
    cur.execute("""
        SELECT chart_id, ayanamsha_id, fact_id, fact_category, fact_key, fact_subject,
               fact_value_num, fact_value_text, tolerance_arcsec, source_calculation, engine_version
          FROM chart_facts WHERE verification_pass_status = ANY(%s)
    """, (sorted(VERIFIED_STATUSES),))
    facts = [_Fact(*row) for row in cur.fetchall()]
    kp = [f for f in facts if f.category == "kp_planet_significations"]
    solar = [f for f in facts if f.category == "upagraha_position"]
    if not (kp or solar):
        return {}, 0, len(facts)

    # An ambiguous source is missing evidence. Never select one arbitrary generation.
    cur.execute("""
        SELECT chart_id, ayanamsha_id, fact_subject, min(fact_value_num)
          FROM chart_facts WHERE fact_category = 'graha_position' AND fact_key = 'longitude_sidereal'
         GROUP BY chart_id, ayanamsha_id, fact_subject HAVING count(*) = 1
    """)
    positions = {(c, a, s): float(lon) for c, a, s, lon in cur.fetchall() if _longitude(lon)}
    passed = {}
    if kp:
        from brahmagyan.l0_kp_sublord_division import load_divisions

        divisions = load_divisions(cur.connection)
        passed.update((f.id, f) for f in kp if _kp_matches(f, positions, divisions))
    if solar:
        cur.execute("SELECT canonical_name_en, lord FROM reference_signs")
        sign_lords = {name: lord.capitalize() for name, lord in cur.fetchall() if lord}
        cur.execute("SELECT lord FROM reference_nakshatras ORDER BY nakshatra_id LIMIT 9")
        nak_lords = {i: lord.capitalize() for i, (lord,) in enumerate(cur.fetchall()) if lord}
        matched = [f for f in solar if _solar_matches(f, positions, sign_lords, nak_lords)]
        anchors = {(f.chart, f.frame, f.subject, f.source, f.tolerance)
                   for f in matched if f.key == "longitude_sidereal"}
        passed.update((f.id, f) for f in matched
                      if (f.chart, f.frame, f.subject, f.source, f.tolerance) in anchors)
    examined = len(kp) + len(solar)
    return passed, examined - len(passed), len(facts) - examined


def _projection_matches(row, passed) -> bool:
    """bo_laksana inherits this tier from exactly one L1 fact in the same chart and frame."""
    chart, frame, signal_type, method, ids, config = row
    if (method != "L1_fact_projection" or not isinstance(ids, list) or len(ids) != 1
            or not isinstance(ids[0], str) or not isinstance(config, dict)):
        return False
    fact = passed.get(ids[0])
    return (fact is not None and chart == fact.chart and frame == fact.frame
            and signal_type == f"{fact.category}:{fact.key}"
            and config.get("fact_key") == fact.key and config.get("fact_subject") == fact.subject
            and config.get("fact_value_text") == fact.text
            and not isinstance(config.get("fact_value_num"), bool)
            and config.get("fact_value_num") == (float(fact.num) if fact.num is not None else None))


def _tithi_matches(converged, audit, positions, natal, source) -> bool:
    """Replay ka_tithi_pravesha's start criterion, also checking its cited L1 target (migration 670)."""
    from services.ka_tithi_pravesha.logic import LUNAR_RETURN_TOL_DEG

    if (converged is not True or not isinstance(audit, dict) or not isinstance(audit.get("start"), dict)
            or audit["start"].get("converged") is not True or not isinstance(positions, list)
            or not _longitude(source) or natal != round(float(source), 6)):
        return False
    diff = audit.get("annual_chart_moon_cross_check_diff_deg")
    moons = [g.get("longitude_deg") for g in positions if isinstance(g, dict) and g.get("name") == "Moon"]
    if (type(diff) not in (int, float) or not 0 <= diff <= LUNAR_RETURN_TOL_DEG
            or len(moons) != 1 or not _longitude(moons[0])):
        return False
    # The target above is unrounded. Annual longitude and audit distance are each rounded to 6dp.
    observed = abs((moons[0] - float(source) + 180) % 360 - 180)
    return observed <= LUNAR_RETURN_TOL_DEG + 0.5001e-6 and abs(observed - diff) <= 1.0001e-6


def _tithi_failures(cur, verified) -> int:
    from services.ka_tithi_pravesha.writer import CANONICAL_AYANAMSHA, FORMULA_VERSION

    cur.execute("""
        SELECT t.start_converged, t.ephemeris_audit_jsonb, t.graha_positions_jsonb,
               t.natal_moon_longitude_deg, f.fact_value_num
          FROM kala_tithi_pravesha t LEFT JOIN chart_facts f
            ON f.fact_id = t.moon_fact_id AND f.chart_id = t.chart_id AND f.ayanamsha_id = t.ayanamsha_id
           AND f.fact_category = 'graha_position' AND f.fact_key = 'longitude_sidereal' AND f.fact_subject = 'MOON'
           AND t.ayanamsha_id = %s AND t.formula_version = %s
         WHERE t.verification_pass_status = ANY(%s)
    """, (CANONICAL_AYANAMSHA, FORMULA_VERSION, verified))
    return sum(not _tithi_matches(*row) for row in cur.fetchall())


def check_claim_vs_evidence(cur, results: list[dict]) -> None:
    """CHECK 1 — every row claiming a verified tier must be one a verifier actually examined.

    This is the query nobody had written. The broadcast survived four campaigns because of that.
    """
    verified = sorted(VERIFIED_STATUSES)
    evidence = None
    for tbl in _tables_with_column(cur):
        pred = EXAMINED_PREDICATE.get(tbl)
        if pred is None:
            cur.execute(
                f'SELECT count(*) FROM "{tbl}" WHERE verification_pass_status = ANY(%s)',  # noqa: S608
                (verified,),
            )
            n = cur.fetchone()[0]
            if n and tbl in ("chart_facts", "bodha_msr_signals", "kala_tithi_pravesha"):
                unknown = 0
                if tbl == "kala_tithi_pravesha":
                    failed = _tithi_failures(cur, verified)
                else:
                    if evidence is None:
                        evidence = _fact_evidence(cur)
                    if tbl == "chart_facts":
                        _, failed, unknown = evidence
                    else:
                        cur.execute("""
                            SELECT chart_id, ayanamsha_id, signal_type_id, verification_method,
                                   constituent_facts_array, configuration_jsonb
                              FROM bodha_msr_signals WHERE verification_pass_status = ANY(%s)
                        """, (verified,))
                        failed = sum(not _projection_matches(row, evidence[0]) for row in cur.fetchall())
                results.append({
                    "check": "claim_vs_evidence", "table": tbl,
                    "status": "FAIL" if failed else "INCOMPLETE" if unknown else "PASS",
                    "detail": (f"{n} row(s) claim a verified tier. {failed} failed replay."
                               + (f" Examined-row coverage is unknown for {unknown} other row(s)." if unknown else "")),
                })
            elif tbl in ("chart_facts", "chart_divisionals"):
                detail = (
                    f"{n} row(s) claim a verified tier. Examined-row coverage is unknown without "
                    f"a qualified row-level predicate for {tbl}."
                    if n else "0 row(s) claim a verified tier. No verified claims to assess."
                )
                results.append({
                    "check": "claim_vs_evidence", "table": tbl,
                    "status": "INCOMPLETE" if n else "PASS", "detail": detail,
                })
            elif n:
                results.append({
                    "check": "claim_vs_evidence", "table": tbl, "status": "FAIL",
                    "detail": (
                        f"{n} row(s) claim a verified tier but {tbl} has NO examined-row predicate "
                        f"declared in EXAMINED_PREDICATE. Undeclared is not exempt — declare what a "
                        f"verifier reads for this table, or demote the rows."
                    ),
                })
            continue

        cur.execute(
            f'SELECT count(*) FROM "{tbl}" '  # noqa: S608
            f"WHERE verification_pass_status = ANY(%s) AND ({pred}) IS NOT TRUE",
            (verified,),
        )
        unexamined = cur.fetchone()[0]
        cur.execute(
            f'SELECT count(*) FROM "{tbl}" WHERE verification_pass_status = ANY(%s)',  # noqa: S608
            (verified,),
        )
        claimed = cur.fetchone()[0]
        status = "FAIL" if unexamined > CLAIM_EVIDENCE_TOLERANCE else "PASS"
        results.append({
            "check": "claim_vs_evidence", "table": tbl, "status": status,
            "detail": (
                f"{claimed} row(s) claim a verified tier; {unexamined} of them fall OUTSIDE the "
                f"declared examined predicate ({pred}). Tolerance {CLAIM_EVIDENCE_TOLERANCE}."
            ),
        })


def check_vocabulary_conformance(cur, results: list[dict]) -> None:
    """CHECK 2 — no stored value outside the settled vocabulary, and no deprecated alias.

    `PASS` survived two campaigns because nothing watched the DATA. The writers were fixed both
    times; the rows were not.
    """
    deprecated = {e.status: e.deprecated_alias_of for e in VERIFICATION_PASS_STATUS_VOCAB if e.deprecated_alias_of}
    for tbl in _tables_with_column(cur):
        cur.execute(
            f'SELECT verification_pass_status, count(*) FROM "{tbl}" GROUP BY 1',  # noqa: S608
        )
        for value, n in cur.fetchall():
            if value is None:
                continue
            if value in PROHIBITED_STATUSES:
                results.append({
                    "check": "vocabulary_conformance", "table": tbl, "status": "FAIL",
                    "detail": f"{n} row(s) hold PROHIBITED value {value!r} (DVA Ruling 13 — names no pass that ran).",
                })
            elif value not in ALL_STATUSES:
                results.append({
                    "check": "vocabulary_conformance", "table": tbl, "status": "FAIL",
                    "detail": f"{n} row(s) hold {value!r}, which is not in the settled vocabulary.",
                })
            elif value in deprecated:
                results.append({
                    "check": "vocabulary_conformance", "table": tbl, "status": "FAIL",
                    "detail": f"{n} row(s) hold deprecated alias {value!r} — canonical form is {deprecated[value]!r}.",
                })


def check_detector_liveness(results: list[dict]) -> None:
    """CHECK 3 — the disagreement path must still be able to fire.

    `divergent_flagged` has zero rows estate-wide. That is only good news if the comparison CAN
    disagree. A verifier that has quietly lost its ability to fail is this campaign's defect
    reappearing, and it would look exactly like a clean table.

    Proven against the live sanctioned helper AND the live ga_nakshatra path that calls it — not
    against a copy of the logic, which would prove nothing about the shipped code.
    """
    if two_pass_verdict(1, 2) != DIVERGENT_FLAGGED:
        results.append({
            "check": "detector_liveness", "table": "-", "status": "FAIL",
            "detail": "two_pass_verdict() no longer returns divergent_flagged on disagreement.",
        })
        return
    if two_pass_verdict(1, 1) not in VERIFIED_STATUSES:
        results.append({
            "check": "detector_liveness", "table": "-", "status": "FAIL",
            "detail": "two_pass_verdict() no longer returns a verified tier on agreement.",
        })
        return

    try:
        from pipeline.orchestrator.writers import ga_nakshatra as gn
    except Exception as exc:  # pragma: no cover - import guard
        results.append({
            "check": "detector_liveness", "table": "-", "status": "FAIL",
            "detail": f"could not import the live ga_nakshatra verifier: {exc}",
        })
        return

    nak, pada = gn._derive_nakshatra_pada(13.5)
    # A PLAUSIBLE wrong value (a valid nakshatra id that is not the right one), never an
    # impossible one — per the §6.18 operational test.
    wrong = (nak % 27) + 3
    verdicts = gn._nakshatra_pada_verdicts(
        {"grahas": [{"name": "Sun", "longitude_deg": 13.5, "nakshatra_id": wrong, "pada": pada}], "ascendant": {}}
    )
    got = verdicts.get("SUN", {}).get("nakshatra")
    if got != DIVERGENT_FLAGGED:
        results.append({
            "check": "detector_liveness", "table": "-", "status": "FAIL",
            "detail": (
                f"the live ga_nakshatra second pass did NOT flag a plausible wrong nakshatra id "
                f"(expected {DIVERGENT_FLAGGED!r}, got {got!r}). The disagreement path is dead."
            ),
        })
        return
    results.append({
        "check": "detector_liveness", "table": "-", "status": "PASS",
        "detail": "two_pass_verdict and the live ga_nakshatra path both fire divergent_flagged on a plausible wrong value.",
    })


def tier_report(cur) -> dict[str, dict[str, int]]:
    """Counts by tier by table — emitted every run so drift is visible as a TREND, not only as a
    threshold breach. A number that moves 2% a month never trips a gate and is still the story."""
    out: dict[str, dict[str, int]] = {}
    for tbl in _tables_with_column(cur):
        cur.execute(f'SELECT verification_pass_status, count(*) FROM "{tbl}" GROUP BY 1 ORDER BY 2 DESC')  # noqa: S608
        rows = {(v or "NULL"): n for v, n in cur.fetchall()}
        if rows:
            out[tbl] = rows
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--report", action="store_true", help="emit tier counts when database data is available")
    args = ap.parse_args()

    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        print("QUARANTINED: DATABASE_URL not set — the data checks cannot run.", file=sys.stderr)
        # Liveness needs no DB, so still run it rather than skipping silently.
        results: list[dict] = []
        check_detector_liveness(results)
        print(json.dumps({"results": results}, indent=2))
        if not args.report and any(row["status"] == "FAIL" for row in results):
            return 1
        return 3

    import psycopg

    results = []
    with psycopg.connect(dsn) as conn, conn.cursor() as cur:
        cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        report = tier_report(cur)
        if args.report:
            print(json.dumps({"tier_report": report}, indent=2))
            return 0
        check_claim_vs_evidence(cur, results)
        check_vocabulary_conformance(cur, results)
    check_detector_liveness(results)

    fails = [r for r in results if r["status"] == "FAIL"]
    incomplete = [r for r in results if r["status"] == "INCOMPLETE"]
    print(json.dumps({"tier_report": report, "results": results}, indent=2))
    print("\n=== verification invariant ===")
    for r in results:
        print(f"[{r['status']}] {r['check']}:{r['table']} — {r['detail']}")
    print(f"\n{len(fails)} FAIL / {len(results)} checks")
    if incomplete:
        print(f"{len(incomplete)} INCOMPLETE / {len(results)} checks")
    if fails:
        return 1
    return 3 if incomplete else 0


if __name__ == "__main__":
    raise SystemExit(main())
