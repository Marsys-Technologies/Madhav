"""Legacy sign stability grid. No offset is identifiable within a stable sign.
The historical match counter is retained for offline regression checks only.
"""
from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

__all__ = [
    "TrainingEvent",
    "RectificationCandidate",
    "BestRectification",
    "TRAINING_EVENTS",
    "AYANAMSHAS",
    "RECORDED_BIRTH_UTC",
    "AUTO_ACTION",
    "build_candidate_offsets",
    "domain_significator_houses",
    "score_candidate",
    "run_rectification",
    "select_best",
]

# ----------------------------------------------------------------------------
# Canonical native birth params (NEVER fabricate; from CLAUDE.md §B).
# 1984-02-05, 10:43 IST (UTC+5:30) -> 05:13:00 UTC.
# ----------------------------------------------------------------------------
RECORDED_BIRTH_UTC = datetime(1984, 2, 5, 5, 13, 0, tzinfo=timezone.utc)
NATIVE_LAT = 20.2961
NATIVE_LON = 85.8245
NATIVE_TZ = 5.5

# JL-017 (BA Phase 2.5 #11, CONTAMINATION-CLASS): TRAINING_EVENTS and
# _DASHA_LORD_NATAL_SIGN_INDEX below are the native Abhisek Mohanty's OWN LEL
# events and natal dasha-lord positions. The writer MUST gate their use behind
# the native's chart attribution — never silently apply one chart's life events
# / natal facts to another chart's rectification scan. See pipeline/orchestrator/
# writers/ph_rectification/__init__.py for the enforcing chart-attribution check.

# Five canonical ayanamsha ids that resolve DISTINCTLY in pyjhora_adapter
# (_ayanamsha.AYANAMSHA_MAP). 'krishnamurti' is NOT a distinct key — it falls
# back to lahiri — so we use the real KP id 'kp' instead. true_chitra + lahiri
# are near-identical for this epoch; both retained for FORENSIC parity (the
# 7-anchor FORENSIC fact is "Aries across all 5 ayanamshas").
AYANAMSHAS = ("lahiri", "true_chitra", "kp", "raman", "surya_siddhanta")

# Candidate scan window: ±90 minutes in 5-minute steps = 37 candidates.
SCAN_HALF_WIDTH_MIN = 90
SCAN_STEP_MIN = 5

# D43 hard gate — never anything else.
AUTO_ACTION = "stage_for_review"

# Leakage firewall thresholds.
_FIREWALL_CUTOFF = datetime(2020, 1, 1, tzinfo=timezone.utc)
# Event ids added at LEL v1.7 M5-A-S1 (2026-05-13) — held out, never trained.
_M5A_ENRICHMENT_IDS = frozenset({
    "EVT.1993.XX.XX.01", "EVT.1995.XX.XX.02", "EVT.1998.XX.XX.02",
    "EVT.2002.XX.XX.01", "EVT.2002.XX.XX.02", "EVT.2010.XX.XX.02",
    "EVT.2015.XX.XX.01", "EVT.2024.XX.XX.01", "EVT.2025.06.XX.01",
    "EVT.2025.11.XX.01",
})


@dataclass(frozen=True)
class TrainingEvent:
    """A pre-2020 LEL event used for rectification scoring.

    maha_dasha_lord is the Vimshottari mahadasha lord active on the event date,
    derived from the documented dasha boundaries (FORENSIC §5.1 lineage):
      Saturn  MD 1991-08-19 -> 2010-08-18
      Mercury MD 2010-08-18 -> 2027-08-18
    domain is the LEL category (career/education/relationship/...); it maps to
    classical significator houses via domain_significator_houses().

    antar_dasha_lord (BA Phase 2.5 Phase 3, J7) is the Vimshottari antar-dasha
    (sub-period) lord active on the event date, derived deterministically by
    `_antar_dasha_lord()` from the same two documented MD boundaries above using
    the fixed classical AD proportion rule — NOT authored by hand, NOT fabricated.
    Optional/None only when the event date falls outside the two documented MD
    windows (should not occur for the embedded TRAINING_EVENTS, all of which are
    pre-2020 and fall inside the Saturn or Mercury MD).
    """
    event_id: str
    date: datetime           # event date (UTC midnight proxy; day precision only)
    domain: str
    maha_dasha_lord: str     # graha that owns no house by itself; placed FROM candidate lagna
    date_confidence: str     # 'exact' | 'month-exact'
    antar_dasha_lord: Optional[str] = None  # derived post-hoc; see class docstring


# ----------------------------------------------------------------------------
# TRAINING SET — firewalled at authoring time (all pre-2020, exact/month-exact,
# none from the v1.7 M5-A-S1 enrichment batch). Maha-dasha lords assigned from
# the documented Vimshottari boundaries above. See LEL_v1_2 §3.
# ----------------------------------------------------------------------------
def _d(y: int, m: int, day: int) -> datetime:
    return datetime(y, m, day, tzinfo=timezone.utc)


_TRAINING_EVENTS_BASE: tuple[TrainingEvent, ...] = (
    TrainingEvent("EVT.1998.02.16.01", _d(1998, 2, 16), "relationship", "Saturn", "exact"),
    TrainingEvent("EVT.2001.03.15.01", _d(2001, 3, 15), "education", "Saturn", "month-exact"),
    TrainingEvent("EVT.2003.06.15.01", _d(2003, 6, 15), "education", "Saturn", "month-exact"),
    TrainingEvent("EVT.2004.01.15.01", _d(2004, 1, 15), "relationship", "Saturn", "month-exact"),
    TrainingEvent("EVT.2007.06.15.01", _d(2007, 6, 15), "health", "Saturn", "month-exact"),
    TrainingEvent("EVT.2007.06.15.02", _d(2007, 6, 15), "education", "Saturn", "month-exact"),
    TrainingEvent("EVT.2007.06.10.01", _d(2007, 6, 10), "career", "Saturn", "exact"),
    TrainingEvent("EVT.2008.06.09.01", _d(2008, 6, 9), "career", "Saturn", "exact"),
    TrainingEvent("EVT.2009.06.15.01", _d(2009, 6, 15), "loss", "Saturn", "month-exact"),
    TrainingEvent("EVT.2010.12.15.01", _d(2010, 12, 15), "travel", "Mercury", "month-exact"),
    TrainingEvent("EVT.2011.01.15.01", _d(2011, 1, 15), "education", "Mercury", "month-exact"),
    TrainingEvent("EVT.2011.06.15.01", _d(2011, 6, 15), "education", "Mercury", "month-exact"),
    TrainingEvent("EVT.2012.09.15.01", _d(2012, 9, 15), "creative", "Mercury", "month-exact"),
    TrainingEvent("EVT.2012.10.15.01", _d(2012, 10, 15), "relationship", "Mercury", "month-exact"),
    TrainingEvent("EVT.2013.03.15.01", _d(2013, 3, 15), "education", "Mercury", "month-exact"),
    TrainingEvent("EVT.2013.05.15.01", _d(2013, 5, 15), "career", "Mercury", "month-exact"),
    TrainingEvent("EVT.2013.12.11.01", _d(2013, 12, 11), "family", "Mercury", "exact"),
    TrainingEvent("EVT.2017.03.15.01", _d(2017, 3, 15), "career", "Mercury", "month-exact"),
    TrainingEvent("EVT.2018.11.28.01", _d(2018, 11, 28), "loss", "Mercury", "exact"),
)

# Domain -> classical significator houses (whole-sign, from the lagna).
# A dasha lord whose natal house (counted from the candidate lagna) falls in one
# of these houses is "consistent" with an event in that domain.
_DOMAIN_HOUSES: dict[str, tuple[int, ...]] = {
    "career":       (1, 6, 10, 11),
    "education":    (2, 4, 5, 9),
    "relationship": (5, 7, 11),
    "family":       (2, 4, 7),
    "health":       (1, 6, 8),
    "loss":         (4, 8, 12),     # 4th (mother/property), 8th (longevity), 12th (loss)
    "travel":       (3, 9, 12),
    "creative":     (3, 5),
    "wealth":       (2, 11),
    "spirituality": (5, 9, 12),
    "residence":    (4, 12),
    "legal":        (6, 8),
}


def domain_significator_houses(domain: str) -> tuple[int, ...]:
    """Classical significator houses for an LEL domain. Empty tuple if unknown."""
    # Handle dual-tagged domains like 'residential+travel' by union.
    if "+" in domain:
        houses: set[int] = set()
        for part in domain.split("+"):
            houses.update(domain_significator_houses(part.strip()))
        return tuple(sorted(houses))
    return _DOMAIN_HOUSES.get(domain.partition("/")[0].strip().lower(), ())


def _firewall_filter(events: tuple[TrainingEvent, ...]) -> list[TrainingEvent]:
    """Defensive re-assertion of the LEAKAGE-FIREWALL.

    Excludes any event that is (a) on/after 2020-01-01, or (b) a v1.7 M5-A-S1
    enrichment id, or (c) below month-exact date confidence. Returns the clean
    training list.
    """
    clean: list[TrainingEvent] = []
    for ev in events:
        if ev.event_id in _M5A_ENRICHMENT_IDS:
            continue
        if ev.date >= _FIREWALL_CUTOFF:
            continue
        if ev.date_confidence not in ("exact", "month-exact"):
            continue
        clean.append(ev)
    return clean


def build_candidate_offsets() -> list[int]:
    """Signed minute offsets: -90..+90 in 5-min steps. Exactly 37 candidates."""
    return list(range(-SCAN_HALF_WIDTH_MIN, SCAN_HALF_WIDTH_MIN + 1, SCAN_STEP_MIN))


# ----------------------------------------------------------------------------
# Vimshottari maha-dasha lord -> its natal sidereal longitude (degrees 0..360).
# These are FORENSIC L1 facts (natal graha positions, ayanamsha-invariant at the
# whole-sign level used here). Used to compute the house a dasha lord occupies
# FROM a candidate lagna. Sourced from chart_facts; embedded as constants because
# the engine is DB-free. Saturn + Mercury are the only two MD lords in the
# training window, so only those are required.
#   Saturn  ~ Scorpio  (natal) -> sidereal long ~217.5 deg
#   Mercury ~ Capricorn (natal) -> sidereal long ~285.0 deg
# (Whole-sign house = (graha_sign_index - lagna_sign_index) mod 12 + 1.)
# ----------------------------------------------------------------------------
_DASHA_LORD_NATAL_SIGN_INDEX: dict[str, int] = {
    # 0=Aries .. 11=Pisces
    "Saturn":  7,   # Scorpio
    "Mercury": 9,   # Capricorn
    "Sun":     9,   # Capricorn — CLAUDE.md §B FORENSIC hard anchor (Sun=Capricorn),
                    # NOT fabricated; added so antar-dasha Sun periods are scoreable.
}

# ----------------------------------------------------------------------------
# BOUNDED EXTENSION (BA Phase 2.5 Phase 3, J7): classical Vimshottari
# antar-dasha (AD, sub-period) derivation — closed-form, DB-free, no invented
# facts. Given a maha-dasha (MD) lord's documented start/end boundary and the
# fixed 9-graha Vimshottari order + per-lord total-dasha-years (summing to
# 120), the AD sequence within that MD starts at the MD lord itself and cycles
# through the standard order, each AD's share of the MD's actual span
# proportional to lord_years/120. This is the standard classical formula, not
# a fabricated value: the ONLY inputs are the two MD boundaries already
# documented above (Saturn 1991-08-19->2010-08-18, Mercury 2010-08-18->
# 2027-08-18, matching their classical 19y/17y lengths) plus the fixed
# constants below.
# ----------------------------------------------------------------------------
_VIMSHOTTARI_ORDER: tuple[str, ...] = (
    "Ketu", "Venus", "Sun", "Moon", "Mars", "Rahu", "Jupiter", "Saturn", "Mercury",
)
_VIMSHOTTARI_YEARS: dict[str, int] = {
    "Ketu": 7, "Venus": 20, "Sun": 6, "Moon": 10, "Mars": 7,
    "Rahu": 18, "Jupiter": 16, "Saturn": 19, "Mercury": 17,
}
_VIMSHOTTARI_TOTAL_YEARS = sum(_VIMSHOTTARI_YEARS.values())  # 120

# The only two MD boundaries documented in this file (see TrainingEvent
# docstring / module docstring). Do not extend without a documented source —
# this dict is deliberately incomplete (native's dasha lineage is only
# resolved for these two lords in this DB-free module).
_MD_BOUNDARIES: dict[str, tuple[datetime, datetime]] = {
    "Saturn":  (datetime(1991, 8, 19, tzinfo=timezone.utc), datetime(2010, 8, 18, tzinfo=timezone.utc)),
    "Mercury": (datetime(2010, 8, 18, tzinfo=timezone.utc), datetime(2027, 8, 18, tzinfo=timezone.utc)),
}


def _antar_dasha_lord(maha_dasha_lord: str, event_date: datetime) -> Optional[str]:
    """Classical Vimshottari antar-dasha lord active on event_date, derived
    purely from the documented MD boundary + the fixed AD proportion rule.

    Returns None if maha_dasha_lord's MD boundaries aren't documented here, or
    event_date falls outside that MD window (should not happen for the
    embedded TRAINING_EVENTS). Never guesses/fabricates a date or lord.
    """
    bounds = _MD_BOUNDARIES.get(maha_dasha_lord)
    if bounds is None:
        return None
    md_start, md_end = bounds
    if not (md_start <= event_date <= md_end):
        return None
    md_span = (md_end - md_start).total_seconds()
    if md_span <= 0:
        return None
    start_idx = _VIMSHOTTARI_ORDER.index(maha_dasha_lord)
    elapsed = (event_date - md_start).total_seconds()
    cursor = 0.0
    n = len(_VIMSHOTTARI_ORDER)
    for i in range(n):
        lord = _VIMSHOTTARI_ORDER[(start_idx + i) % n]
        ad_span = md_span * (_VIMSHOTTARI_YEARS[lord] / _VIMSHOTTARI_TOTAL_YEARS)
        if cursor <= elapsed < cursor + ad_span or i == n - 1:
            return lord
        cursor += ad_span
    return None  # unreachable; loop always returns on last iteration


# TRAINING_EVENTS with antar_dasha_lord populated deterministically (see
# _antar_dasha_lord docstring) — 19/19 events resolve to an AD lord since all
# fall within the two documented MD windows.
TRAINING_EVENTS: tuple[TrainingEvent, ...] = tuple(
    dataclasses.replace(
        ev, antar_dasha_lord=_antar_dasha_lord(ev.maha_dasha_lord, ev.date)
    )
    for ev in _TRAINING_EVENTS_BASE
)

_SIGN_NAMES = (
    "Aries", "Taurus", "Gemini", "Cancer", "Leo", "Virgo",
    "Libra", "Scorpio", "Sagittarius", "Capricorn", "Aquarius", "Pisces",
)


def _sign_index(sign_name: str) -> int:
    return _SIGN_NAMES.index(sign_name)


def _house_of_lord_from_lagna(
    lord: str,
    lagna_sign_index: int,
    dasha_lord_natal_sign_index: Optional[dict[str, int]] = None,
) -> Optional[int]:
    """Whole-sign house (1..12) occupied by a dasha lord, counted from lagna."""
    lord_signs = dasha_lord_natal_sign_index or {}
    g = lord_signs.get(lord)
    if g is None:
        return None
    return ((g - lagna_sign_index) % 12) + 1


@dataclass
class RectificationCandidate:
    offset_minutes: int
    candidate_birth_utc: datetime
    ayanamsha_id: str
    lagna_sign: str
    lagna_longitude_deg: float
    lagna_degree_in_sign: float
    lagna_stable: bool
    lel_fit_score: Optional[float]
    lel_events_matched: Optional[int]
    lel_events_tested: int


@dataclass
class BestRectification:
    best_candidate: Optional[RectificationCandidate]
    candidate_birth_utc: Optional[datetime]
    offset_minutes: Optional[int]
    best_lagna_sign: Optional[str]
    best_lagna_longitude: Optional[float]
    best_lel_fit_score: Optional[float]
    confidence_low: Optional[float]
    confidence_high: Optional[float]
    confidence_label: Optional[str]
    win_margin: Optional[float]
    competing_candidates: list[dict]
    lel_training_events: int
    lel_training_matched: Optional[int]
    leakage_firewall_note: str
    auto_action: str = AUTO_ACTION


# Type of an ascendant function: (ut_offset_minutes, ayanamsha_id) -> dict with
# keys 'sign', 'longitude_deg', 'degree_in_sign'. Injected so the engine is
# testable without PyJHora; the writer supplies a PyJHora-backed implementation.
AscendantFn = Callable[[int, str], dict]


def _score_dasha_match(
    lagna_sign_index: int,
    events: list[TrainingEvent],
    dasha_lord_natal_sign_index: Optional[dict[str, int]] = None,
) -> int:
    """Count classical-rule matches across training events, counted from the
    given candidate lagna sign.

    Each event contributes:
      +1 if its maha-dasha (MD) lord sits in a domain-significator house.
      +1 MORE ("double match", BA Phase 2.5 Phase 3 J7) if, in addition, its
        antar-dasha (AD) lord ALSO sits in a domain-significator house. The AD
        bonus is conditioned on the MD match (an MD+AD double match is a
        strictly stronger classical signal than either alone) and only applies
        when the AD lord has a documented natal sign (see
        _DASHA_LORD_NATAL_SIGN_INDEX) — most AD lords in the training window
        (Ketu/Venus/Moon/Mars/Rahu/Jupiter) have no documented natal position
        in this DB-free module and correctly contribute no bonus rather than a
        guessed one.

    The returned integer is therefore a simple count of classical-rule matches
    (0..2 per event, summed) — no invented formula beyond "count of matches".
    """
    matched = 0
    houses_cache: dict[str, tuple[int, ...]] = {}
    for ev in events:
        houses = houses_cache.setdefault(ev.domain, domain_significator_houses(ev.domain))
        md_house = _house_of_lord_from_lagna(ev.maha_dasha_lord, lagna_sign_index, dasha_lord_natal_sign_index)
        md_match = md_house is not None and md_house in houses
        if md_match:
            matched += 1
            if ev.antar_dasha_lord:
                ad_house = _house_of_lord_from_lagna(
                    ev.antar_dasha_lord, lagna_sign_index, dasha_lord_natal_sign_index
                )
                if ad_house is not None and ad_house in houses:
                    matched += 1
    return matched


def score_candidate(
    offset_minutes: int,
    ascendant_fn: AscendantFn,
    reference_signs: dict[str, str],
    training_events: Optional[list[TrainingEvent]] = None,
    recorded_birth_utc: Optional[datetime] = None,
    dasha_lord_natal_sign_index: Optional[dict[str, int]] = None,
) -> list[RectificationCandidate]:
    """Score one candidate birth time across all ayanamshas.

    reference_signs: ayanamsha_id -> lagna sign at the RECORDED time (offset 0).
    A candidate is lagna_stable only if its sign matches the reference sign for
    EVERY ayanamsha. Returns one RectificationCandidate per ayanamsha.
    """
    if recorded_birth_utc is None or recorded_birth_utc.utcoffset() != timedelta(0):
        raise ValueError("Explicit UTC time required")
    training_events = _firewall_filter(tuple(training_events or ()))
    base_utc = recorded_birth_utc

    cand_birth = base_utc + timedelta(minutes=offset_minutes)
    per_ayan: dict[str, dict] = {}
    signs: dict[str, str] = {}
    for ay in AYANAMSHAS:
        asc = ascendant_fn(offset_minutes, ay)
        per_ayan[ay] = asc
        signs[ay] = asc["sign"]

    # Lagna stable iff every ayanamsha's sign equals the recorded-time sign.
    stable = all(signs[ay] == reference_signs.get(ay) for ay in AYANAMSHAS)

    n_tested = len(training_events)
    out: list[RectificationCandidate] = []
    for ay in AYANAMSHAS:
        asc = per_ayan[ay]
        fit: Optional[float] = None
        matched: Optional[int] = None
        if stable and n_tested > 0:
            lagna_idx = _sign_index(asc["sign"])
            matched = _score_dasha_match(lagna_idx, training_events, dasha_lord_natal_sign_index)
            # Max possible matched is 2 per event (MD match + MD+AD double
            # match, see _score_dasha_match docstring) — normalize against
            # that so lel_fit_score stays bounded in [0, 1] as before.
            fit = round(matched / (2 * n_tested), 4)
        out.append(RectificationCandidate(
            offset_minutes=offset_minutes,
            candidate_birth_utc=cand_birth,
            ayanamsha_id=ay,
            lagna_sign=asc["sign"],
            lagna_longitude_deg=round(float(asc["longitude_deg"]), 4),
            lagna_degree_in_sign=round(float(asc["degree_in_sign"]), 4),
            lagna_stable=stable,
            lel_fit_score=fit,
            lel_events_matched=matched,
            lel_events_tested=n_tested,
        ))
    return out


def run_rectification(
    ascendant_fn: AscendantFn,
    recorded_birth_utc: Optional[datetime] = None,
    training_events: Optional[list[TrainingEvent]] = None,
    dasha_lord_natal_sign_index: Optional[dict[str, int]] = None,
) -> list[RectificationCandidate]:
    """Generate and score all 37 candidates across all 5 ayanamshas.

    An explicit UTC time is mandatory. Omitted event and placement inputs
    are empty. Historical regression fixtures must be passed explicitly.

    Returns a flat list of RectificationCandidate (37 * 5 = 185 rows).
    """
    # Reference signs from the recorded time (offset 0).
    reference_signs = {ay: ascendant_fn(0, ay)["sign"] for ay in AYANAMSHAS}
    training = _firewall_filter(tuple(training_events or ()))

    results: list[RectificationCandidate] = []
    for off in build_candidate_offsets():
        results.extend(
            score_candidate(
                off, ascendant_fn, reference_signs, training, recorded_birth_utc,
                dasha_lord_natal_sign_index,
            )
        )
    return results


def select_best(
    candidates: list[RectificationCandidate],
    training_events: Optional[list[TrainingEvent]] = None,
) -> BestRectification:
    """Compatibility summary. Neither a tie nor a sole survivor estimates time."""
    firewall_note = (
        f"Sign stability only across {len(candidates)} samples. Birth time not estimated."
    )
    firewall_note = (
        f"Sign stability only across {len(candidates)} samples. Birth time not estimated."
    )
    firewall_note = (
        f"Sign stability only across {len(candidates)} samples. Birth time not estimated."
    )
    return BestRectification(
        best_candidate=None, candidate_birth_utc=None, offset_minutes=None,
        best_lagna_sign=None, best_lagna_longitude=None, best_lel_fit_score=None,
        confidence_low=None, confidence_high=None, confidence_label="unresolved",
        win_margin=None, competing_candidates=[],
        lel_training_events=len(_firewall_filter(tuple(training_events or ()))),
        lel_training_matched=None,
        leakage_firewall_note=firewall_note,
    )
