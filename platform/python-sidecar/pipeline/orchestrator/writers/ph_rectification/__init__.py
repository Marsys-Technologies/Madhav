"""D43 NO-AUTO-OVERRIDE. Write 185 structural rows and one unresolved summary.
Birth parameters belong to the requested chart. No event lookup or rating.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone

from pipeline.orchestrator.birth_params import resolve_birth_params
from pipeline.orchestrator.writers import WriterBase, WriterResult, register
from services.mimamsa.lel_calibration import judgment_flags
from services.ph_rectification.engine import (
    AUTO_ACTION,
    TrainingEvent,
    run_rectification,
    select_best,
)

logger = logging.getLogger(__name__)

_SIGN_INDEX = {
    "Aries": 0, "Taurus": 1, "Gemini": 2, "Cancer": 3, "Leo": 4, "Virgo": 5,
    "Libra": 6, "Scorpio": 7, "Sagittarius": 8, "Capricorn": 9,
    "Aquarius": 10, "Pisces": 11,
}


def _apply_discrimination_gate(flags: dict, win_margin) -> dict:
    """The sign-only method cannot discriminate offsets, regardless of margin."""
    flags = {**flags, "load_bearing": False}
    flags["load_bearing_note"] = (
        f"Sign stability only. A win_margin of {win_margin!r} cannot establish a birth time."
    )
    return flags


# Legacy chart-scoped diagnostic loaders, never inputs to the writer.
def _lord(value):
    aliases = {"SUN": "Sun", "MON": "Moon", "MOO": "Moon", "MAR": "Mars",
               "MER": "Mercury", "JUP": "Jupiter", "VEN": "Venus", "SAT": "Saturn",
               "RAH_MEAN": "Rahu", "KET_MEAN": "Ketu"}
    return aliases.get(str(value).upper(), str(value).capitalize())


def _dasha_lord_on_date(conn, chart_id: str, ev_date, level_n: int):
    """This chart's OWN Vimshottari dasha lord (level_n=1 maha, 2 antar) active
    on ev_date, from ITS chart_dashas (lahiri reference). Never the native's.
    Served by cd_temporal_lookup_idx (chart_id, ayanamsha_id, system_id,
    level_n, start_date, end_date)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT lord_graha FROM chart_dashas
            WHERE chart_id = %s AND system_id = 'vimshottari' AND level_n = %s
              AND ayanamsha_id = 'lahiri_chitrapaksha'
              AND start_date <= %s AND end_date >= %s
            ORDER BY start_date
            LIMIT 1
            """,
            (chart_id, level_n, ev_date, ev_date),
        )
        r = cur.fetchone()
    return r["lord_graha"] if r else None


def _load_chart_training_events(conn, chart_id: str) -> list[TrainingEvent]:
    """Diagnostic only. The scoped view cannot establish precision or known-by.
    Mark precision unknown so these rows cannot pass the legacy firewall.
    Schema gaps return an empty list. Access failures propagate.
    """
    import psycopg
    from services.phala.life_events_scope import fetch_chart_life_events
    # (imported here, not at module top: the asset declarations pin line numbers of this file)
    try:
        rows = fetch_chart_life_events(  # SAVEPOINT-wrapped: a failed read never aborts the build transaction
            conn, chart_id, ("event_id", "event_date", "category", "domain"), order_by=("event_date",),
        )
    except (psycopg.errors.UndefinedTable, psycopg.errors.UndefinedColumn) as e:
        # ONLY a schema gap degrades: pre-423 schema (no chart_id column) or missing table → no per-chart
        # training source → structural-only rectification. Never a hard failure.
        # EVERYTHING else (privilege, timeout, deadlock, lost connection, aborted transaction, malformed chart_id,
        # foreign row) propagates: an unreadable log is not an empty log (SS N-105 / N-112).
        # (The helper already rolled back its own SAVEPOINT, so the build transaction is still usable.)
        logger.warning(
            "ph_rectification: chart-scoped life_events read failed (%s); "
            "proceeding structural-only (no LEL training)", e,
        )
        return []
    rows = [r for r in rows if r.get("event_date") is not None]

    events: list[TrainingEvent] = []
    for row in rows:
        ev_date = row["event_date"]
        d = ev_date.date() if hasattr(ev_date, "date") else ev_date
        md_lord = _dasha_lord_on_date(conn, chart_id, d, 1)
        if md_lord is None:
            continue  # can't place this chart's own MD lord — skip, never guess
        ad_lord = _dasha_lord_on_date(conn, chart_id, d, 2)
        events.append(TrainingEvent(
            event_id=str(row.get("event_id") or f"EVT.{d.isoformat()}"),
            date=datetime(d.year, d.month, d.day, tzinfo=timezone.utc),
            domain=str(row.get("domain") or row.get("category") or "unknown"),
            maha_dasha_lord=_lord(md_lord),
            date_confidence="unknown",
            antar_dasha_lord=(_lord(ad_lord) if ad_lord else None),
        ))
    return events


def _load_chart_natal_sign_index(conn, chart_id: str) -> dict[str, int]:
    """This chart's OWN natal graha -> sidereal sign index (0=Aries..11=Pisces),
    from ITS chart_facts graha_position/sign facts. Feeds the dasha-lord natal
    house computation for per-chart rectification scoring. Never the native's."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT fact_subject, fact_value_text
            FROM chart_facts
            WHERE chart_id = %s AND ayanamsha_id = 'lahiri_chitrapaksha'
              AND fact_category = 'graha_position' AND fact_key = 'sign'
            """,
            (chart_id,),
        )
        rows = cur.fetchall()
    idx: dict[str, int] = {}
    for row in rows:
        subj = row.get("fact_subject")
        sign_i = _SIGN_INDEX.get(row.get("fact_value_text"))
        if subj and sign_i is not None:
            idx[_lord(subj)] = sign_i
    return idx


def _build_ascendant_fn(local_birth_dt: datetime, lat: float, lon: float, tz_offset_hours: float):
    """Return a PyJHora-backed ascendant function (offset_min, ayanamsha) -> dict.

    Imports PyJHora lazily so the module imports cleanly even where the native
    ephemeris is unavailable (e.g. lint-only environments); the orchestrator
    always runs with PyJHora present.

    JD convention: drik.ascendant expects a LOCAL-time Julian Day (see
    compute.py docstring). Using swe.julday with UTC hours gives the wrong sign
    (a 9-sign error caused by the tz offset). We build the base JD from LOCAL
    birth time via utils.julian_day_number and shift candidates via JD arithmetic.

    Args:
        local_birth_dt: naive datetime representing the chart's LOCAL birth time.
        lat: birth latitude in decimal degrees.
        lon: birth longitude in decimal degrees.
        tz_offset_hours: UTC offset in fractional hours (e.g. 5.5 for IST).
    """
    from jhora import utils
    from jhora.panchanga import drik as _drik
    from pyjhora_adapter.houses import compute_ascendant  # type: ignore

    _base_jd = utils.julian_day_number(
        _drik.Date(local_birth_dt.year, local_birth_dt.month, local_birth_dt.day),
        (local_birth_dt.hour, local_birth_dt.minute, local_birth_dt.second),
    )

    def fn(offset_minutes: int, ayanamsha_id: str) -> dict:
        jd = _base_jd + offset_minutes / 1440.0  # 1440 min per JD day
        asc = compute_ascendant(
            jd, ayanamsha_id, lat=lat, lon=lon, tz=tz_offset_hours
        )
        return {
            "sign": asc["sign"],
            "longitude_deg": asc["longitude_deg"],
            "degree_in_sign": asc["degree_in_sign"],
        }

    return fn


@register("ph_rectification")
class PhRectificationWriter(WriterBase):
    """Builds phala_rectification + phala_rectification_best.

    D43: unresolved summary only (auto_action='stage_for_review').
    The writer never executes UPDATE/DELETE against the charts table.
    """
    asset_id = "ph_rectification"

    def run(self, ctx) -> WriterResult:
        conn = ctx.db_conn  # NEVER commit or close — orchestrator owns the txn
        chart_id = ctx.config["chart_id"]

        birth_params = resolve_birth_params(chart_id, ctx.config.get("birth_params"))

        # Derive LOCAL birth datetime and UTC birth datetime from birth_params.
        # birth_params['datetime_iso'] is the LOCAL birth datetime (naive ISO string).
        # birth_params['tz_offset_hours'] is the UTC offset in fractional hours.
        local_birth_dt = datetime.fromisoformat(birth_params["datetime_iso"])
        if local_birth_dt.tzinfo is not None or local_birth_dt.microsecond:
            raise ValueError("Expected local whole seconds plus a separate offset")
        tz_offset_hours = float(birth_params["tz_offset_hours"])
        if not -14 <= tz_offset_hours <= 14:
            raise ValueError("Unsupported UTC offset")
        lat = float(birth_params["latitude_deg"])
        lon = float(birth_params["longitude_deg"])

        # Derive UTC birth time: local - tz_offset as a UTC-aware datetime.
        from datetime import timedelta
        utc_birth_dt = (local_birth_dt - timedelta(hours=tz_offset_hours)).replace(
            tzinfo=timezone.utc
        )

        # Delete-then-insert idempotency (L1+ standard, §N.3). Children first.
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM phala_rectification_best WHERE chart_id = public.phala_review_ready(%s)", (chart_id,)
            )
            cur.execute(
                "DELETE FROM phala_rectification WHERE chart_id = %s", (chart_id,)
            )

        flags = _apply_discrimination_gate(judgment_flags(0), None)
        flags.update(status="not_estimated", lel_event_count=None,
                     rectification_basis="sign_stability_only", events_examined=False)

        ascendant_fn = _build_ascendant_fn(local_birth_dt, lat, lon, tz_offset_hours)
        candidates = run_rectification(
            ascendant_fn,
            recorded_birth_utc=utc_birth_dt,
            training_events=[],
            dasha_lord_natal_sign_index={},
        )
        best = select_best(candidates, training_events=[])
        rows_inserted = 0
        with conn.cursor() as cur:
            for c in candidates:
                cur.execute(
                    """
                    INSERT INTO phala_rectification (
                        chart_id, candidate_birth_utc, offset_minutes, ayanamsha_id,
                        lagna_sign, lagna_longitude_deg, lagna_degree_in_sign,
                        lel_fit_score, lel_events_matched, lel_events_tested,
                        lagna_stable
                    ) VALUES (
                        %s, %s, %s, %s,
                        %s, %s, %s,
                        %s, %s, %s,
                        %s
                    )
                    """,
                    (
                        chart_id, c.candidate_birth_utc, c.offset_minutes, c.ayanamsha_id,
                        c.lagna_sign, c.lagna_longitude_deg, c.lagna_degree_in_sign,
                        c.lel_fit_score, c.lel_events_matched, c.lel_events_tested,
                        c.lagna_stable,
                    ),
                )
                rows_inserted += 1

            cur.execute(
                """
                INSERT INTO phala_rectification_best (
                    chart_id, best_candidate_id, candidate_birth_utc, offset_minutes,
                    best_lagna_sign, best_lagna_longitude, best_lel_fit_score,
                    confidence_low, confidence_high, confidence_label, win_margin,
                    competing_candidates, lel_training_events, lel_training_matched,
                    leakage_firewall_note, judgment_flags, auto_action
                ) VALUES (
                    %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s,
                    %s::jsonb, %s, %s,
                    %s, %s::jsonb, %s
                )
                """,
                (
                    chart_id, None, best.candidate_birth_utc, best.offset_minutes,
                    best.best_lagna_sign, best.best_lagna_longitude, best.best_lel_fit_score,
                    best.confidence_low, best.confidence_high, best.confidence_label,
                    best.win_margin,
                    json.dumps(best.competing_candidates),
                    best.lel_training_events, best.lel_training_matched,
                    f"[basis={flags['rectification_basis']}] {best.leakage_firewall_note}",
                    json.dumps(flags), AUTO_ACTION,
                ),
            )
            rows_inserted += 1

        logger.info(
            "ph_rectification: inserted %d rows (%d candidates + 1 best) for %s",
            rows_inserted, len(candidates), chart_id,
        )
        return WriterResult(asset_id="ph_rectification", rows_inserted=rows_inserted)
