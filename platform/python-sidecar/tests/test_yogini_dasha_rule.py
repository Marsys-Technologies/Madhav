"""Yogini dasha: the starting Yogini, the balance at birth, and the verifier that guards both.

The rule under test is BPHS 46.195-199 (R. Santhanam translation; corpus citation
bphs:PG564:C1): add 3 to the number of the janma nakshatra (Ashwini = 1), divide by 8, and
the remainder 1..7 is Mangala..Siddha, with 0 meaning the 8th, Sankata. The balance at birth
is the unexpired part of the Moon's nakshatra. The text's own example is Mrigasira (5):
5 + 3 = 8, remainder 0, Sankata.

`FIRST_YOGINI` below is written out star by star, not computed, so it cannot share a slip
with the code it tests. It is separately compared with PyJHora, which stores the same rule
as star lists.

No database and no ephemeris files are needed: every test passes the Moon's longitude in.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import functools

import pytest
import swisseph as swe

from brahmagyan.ganita import l1_dashas as L
from ga_writers import ga_dashas_writer as W

CHART = "00000000-0000-4000-8000-000000000001"  # synthetic: no native-anchored gate runs
AYA = "lahiri"
NAK_SPAN = 360.0 / 27.0
BIRTH_JD = swe.julday(1984, 2, 5, 5.0 + 13.0 / 60.0)  # 1984-02-05 10:43 IST
BIRTH = datetime(1984, 2, 5, 5, 13, tzinfo=timezone.utc)

# (nakshatra number, name, first Yogini)
FIRST_YOGINI = [
    (1, "Ashwini", "Bhramari"),
    (2, "Bharani", "Bhadrika"),
    (3, "Krittika", "Ulka"),
    (4, "Rohini", "Siddha"),
    (5, "Mrigasira", "Sankata"),
    (6, "Ardra", "Mangala"),
    (7, "Punarvasu", "Pingala"),
    (8, "Pushya", "Dhanya"),
    (9, "Ashlesha", "Bhramari"),
    (10, "Magha", "Bhadrika"),
    (11, "Purva Phalguni", "Ulka"),
    (12, "Uttara Phalguni", "Siddha"),
    (13, "Hasta", "Sankata"),
    (14, "Chitra", "Mangala"),
    (15, "Swati", "Pingala"),
    (16, "Vishakha", "Dhanya"),
    (17, "Anuradha", "Bhramari"),
    (18, "Jyeshtha", "Bhadrika"),
    (19, "Mula", "Ulka"),
    (20, "Purva Ashadha", "Siddha"),
    (21, "Uttara Ashadha", "Sankata"),
    (22, "Shravana", "Mangala"),
    (23, "Dhanishta", "Pingala"),
    (24, "Shatabhisha", "Dhanya"),
    (25, "Purva Bhadrapada", "Bhramari"),
    (26, "Uttara Bhadrapada", "Bhadrika"),
    (27, "Revati", "Ulka"),
]
YEARS = {
    "Mangala": 1, "Pingala": 2, "Dhanya": 3, "Bhramari": 4,
    "Bhadrika": 5, "Ulka": 6, "Siddha": 7, "Sankata": 8,
}
ALL_STARS = pytest.mark.parametrize(
    "number,first", [(n, y) for n, _, y in FIRST_YOGINI], ids=[name for _, name, _ in FIRST_YOGINI]
)


@pytest.fixture(autouse=True)
def _no_karaka_roles_needed():
    """Yogini lords carry no karaka role; seed an empty set so no DB read is attempted."""
    saved = dict(W._KARAKA_ROLE_CACHE)
    W.set_karaka_roles(CHART, AYA, {})
    yield
    W._KARAKA_ROLE_CACHE.clear()
    W._KARAKA_ROLE_CACHE.update(saved)


def _moon(number: int, fraction: float) -> float:
    """Sidereal longitude `fraction` of the way through nakshatra `number` (1-27)."""
    return (number - 1 + fraction) * NAK_SPAN


def _writer_rows(moon: float, birth_jd: float = BIRTH_JD) -> list[dict]:
    return W.compute_yogini_system(moon, birth_jd, AYA, CHART, "build")


@functools.lru_cache(maxsize=None)
def _cached_top(moon: float) -> tuple:
    return tuple(r for r in _writer_rows(moon) if r["level_n"] == 1)


def _top_rows(moon: float) -> list[dict]:
    """The level-1 rows only, computed once per Moon position; always fresh copies."""
    return [dict(r) for r in _cached_top(moon)]


def _level(rows: list[dict], n: int) -> list[dict]:
    return sorted((r for r in rows if r["level_n"] == n), key=lambda r: r["start_iso"])


def _at(rows: list[dict], level: int, when: datetime) -> dict:
    """The one period of `level` running at `when`."""
    hits = [
        r for r in rows
        if r["level_n"] == level
        and datetime.fromisoformat(r["start_iso"]) <= when < datetime.fromisoformat(r["end_iso"])
    ]
    assert len(hits) == 1, f"{len(hits)} level-{level} periods cover {when}"
    return hits[0]


def _days_after_birth(iso: str) -> float:
    return (datetime.fromisoformat(iso) - BIRTH).total_seconds() / 86400.0


# ── The rule itself, for all 27 nakshatras, in both implementations ──────────


@ALL_STARS
def test_writer_starts_with_the_classical_yogini(number, first):
    assert _at(_top_rows(_moon(number, 0.4)), 1, BIRTH)["lord_graha"] == first


@ALL_STARS
def test_l1_dashas_starts_with_the_classical_yogini(number, first):
    assert L.compute_yogini(_moon(number, 0.4), BIRTH_JD)[0]["lord"] == first


def test_bphs_table_agrees_with_pyjhora():
    """A second implementation: PyJHora stores the rule as star lists, not as a formula."""
    from pyjhora_adapter import _jhora  # noqa: F401  (headless import guard)
    from jhora.horoscope.dhasa.graha import yogini as pyjhora_yogini

    planet_id = {"Sun": 0, "Moon": 1, "Mars": 2, "Mercury": 3, "Jupiter": 4, "Venus": 5, "Saturn": 6, "Rahu": 7}
    planet_of = {name: graha for name, graha, _ in W.YOGINI_SEQUENCE}
    for number, star, first in FIRST_YOGINI:
        assert pyjhora_yogini._maha_dhasa(number) == (planet_id[planet_of[first]], YEARS[first]), star


# ── The balance at birth ─────────────────────────────────────────────────────


@pytest.mark.parametrize("fraction", [0.0, 0.4, 0.99])
@ALL_STARS
def test_writer_first_period_ends_after_the_balance(number, first, fraction):
    rows = _top_rows(_moon(number, fraction))
    running = _at(rows, 1, BIRTH)
    expected_days = YEARS[first] * (1.0 - fraction) * 365.25
    assert running["lord_graha"] == first
    assert _days_after_birth(running["end_iso"]) == pytest.approx(expected_days, abs=0.001)
    # The rest of that same period lies before birth: it is a full-length period, already running.
    assert -_days_after_birth(running["start_iso"]) == pytest.approx(YEARS[first] * fraction * 365.25, abs=0.001)


@pytest.mark.parametrize("fraction", [0.0, 0.25, 0.75, 0.99])
@ALL_STARS
def test_l1_dashas_first_period_is_the_balance(number, first, fraction):
    row = L.compute_yogini(_moon(number, fraction), BIRTH_JD)[0]
    assert row["lord"] == first
    assert row["years"] == pytest.approx(YEARS[first] * (1.0 - fraction), abs=1e-5)


# ── The worked example: Moon at 327.055 degrees, Purva Bhadrapada ────────────

# By hand: 327.055 x 27/360 = 24.529125, so the Moon has crossed 0.529125 of the 25th star.
# Balance = 4 x 0.470875 = 1.8835 years = 687.948 days, so Bhramari ends 1985-12-24 03:58 UT.
# Whole periods of 365.25-day years then put Bhadrika at 2021-12-24 to 2026-12-24 and Ulka to
# 2032-12-23. (The owner's workbook has 22 December: its Moon is about 0.02 degrees away.)
EXAMPLE_MOON = 327.055


def test_worked_example_writer():
    rows = _top_rows(EXAMPLE_MOON)
    at_birth = _at(rows, 1, BIRTH)
    assert at_birth["lord_graha"] == "Bhramari"
    assert _days_after_birth(at_birth["end_iso"]) / 365.25 == pytest.approx(1.884, abs=0.0005)

    periods = {(r["lord_graha"], str(r["start_date"]), str(r["end_date"])) for r in _level(rows, 1)}
    assert ("Bhadrika", "2021-12-24", "2026-12-24") in periods
    assert ("Ulka", "2026-12-24", "2032-12-23") in periods
    # What the faulty code served for the same chart.
    assert ("Bhramari", "2026-02-04", "2030-02-04") not in periods


def test_worked_example_l1_dashas():
    rows = L.compute_yogini(EXAMPLE_MOON, BIRTH_JD)
    assert (rows[0]["lord"], rows[0]["start_date"]) == ("Bhramari", "1984-02-05")
    assert rows[0]["years"] == pytest.approx(1.884, abs=0.0005)
    assert {"lord": "Ulka", "start_date": "2026-12-24", "end_date": "2032-12-23"}.items() <= next(
        r for r in rows if r["lord"] == "Ulka" and r["start_date"] > "2020"
    ).items()


def test_the_two_implementations_agree_on_every_boundary_after_birth():
    for number, _, _ in FIRST_YOGINI:
        moon = _moon(number, 0.4)
        writer = [(r["lord_graha"], str(r["end_date"])) for r in _level(_top_rows(moon), 1)
                  if datetime.fromisoformat(r["end_iso"]) > BIRTH]
        legacy = [(r["lord"], r["end_date"]) for r in L.compute_yogini(moon, BIRTH_JD)]
        assert writer[: len(legacy)] == legacy


# ── Shape of the stored ladder ───────────────────────────────────────────────


def test_ladder_covers_the_window_without_gaps_and_sub_periods_fill_their_parent():
    rows = _writer_rows(EXAMPLE_MOON)
    top = _level(rows, 1)
    assert str(top[0]["start_date"]) == "1950-01-01"
    assert str(top[-1]["end_date"]) == "2100-12-31"
    # Levels 3 and 4 have small gaps by design: a period inside one calendar day is not stored.
    for level in (1, 2):
        ladder = _level(rows, level)
        assert all(a["end_iso"] == b["start_iso"] for a, b in zip(ladder, ladder[1:])), f"gap at level {level}"

    # Each full major period opens with its own Yogini and runs all eight in order.
    order = [name for name, _, _ in W.YOGINI_SEQUENCE]
    for parent in top[1:-1]:
        lords = [r["lord_graha"] for r in _level(rows, 2) if r["parent_row_id"] == parent["dasha_row_id"]]
        start = order.index(parent["lord_graha"])
        assert lords == [order[(start + k) % 8] for k in range(8)]


def test_the_start_is_right_whatever_the_birth_year():
    """The ladder is stepped back to 1950 from any birth year without losing its anchor."""
    for year in (1950, 1951, 1999, 2026):
        jd = swe.julday(year, 6, 1, 0.0)
        rows = _writer_rows(_moon(1, 0.5), jd)
        when = datetime(year, 6, 1, tzinfo=timezone.utc)
        running = _at(rows, 1, when)
        assert running["lord_graha"] == "Bhramari"
        end = datetime.fromisoformat(running["end_iso"])
        assert (end - when) == pytest.approx(timedelta(days=2 * 365.25), abs=timedelta(seconds=90))
        assert str(_level(rows, 1)[0]["start_date"]) == "1950-01-01"


def test_l0_reference_text_states_the_same_rule():
    from brahmagyan import l0_dasha_systems as ref

    systems = next(
        v for v in vars(ref).values()
        if isinstance(v, list) and v and isinstance(v[0], dict) and "canonical_id" in v[0]
    )
    text = next(s for s in systems if s["canonical_id"] == "yogini")["computation_pseudocode"]
    assert "((nakshatra_number + 3) mod 8)" in text and "0→Sankata" in text


# ── The verifier must be able to fail ────────────────────────────────────────


def _shift(rows: list[dict], days: float) -> list[dict]:
    """The same ladder moved in time: right lords and lengths, wrong balance."""
    out = []
    for r in rows:
        moved = dict(r)
        for edge in ("start", "end"):
            at = datetime.fromisoformat(r[f"{edge}_iso"]) + timedelta(days=days)
            moved[f"{edge}_iso"], moved[f"{edge}_date"] = at.isoformat(), at.date()
        out.append(moved)
    return out


@ALL_STARS
def test_verifier_accepts_the_correct_ladder(number, first):  # noqa: ARG001
    for fraction in (0.0, 0.4, 0.99):
        moon = _moon(number, fraction)
        assert W._verify_yogini(_top_rows(moon), moon, BIRTH_JD) == "single"


@pytest.mark.parametrize("year", [1900, 1920, 1949, 1950, 2026])
def test_verifier_accepts_births_before_and_inside_the_window(year):
    """An old chart must not be stopped just because its birth lies before the first row."""
    jd = swe.julday(year, 3, 1, 7.5)
    for fraction in (0.0, 0.4, 0.9999999):
        moon = _moon(25, fraction)
        assert W._verify_yogini(_writer_rows(moon, jd), moon, jd) == "single"


def test_verifier_rejects_the_old_start_rule():
    """`nak_idx % 8` gave this Moon the ladder that belongs to a star three places back."""
    wrong = _top_rows(_moon(22, 0.4))  # opens with Mangala
    with pytest.raises(ValueError, match="at birth"):
        W._verify_yogini(wrong, _moon(25, 0.4), BIRTH_JD)


def test_verifier_rejects_an_ignored_balance():
    """Right Yogini, but its full length counted from birth: the second half of the defect."""
    moon = _moon(25, 0.4)
    ignored = _shift(_top_rows(moon), 0.4 * 4 * 365.25)
    with pytest.raises(ValueError, match="balance"):
        W._verify_yogini(ignored, moon, BIRTH_JD)


def test_verifier_rejects_a_broken_sequence_a_gap_and_a_wrong_length():
    moon = _moon(25, 0.4)

    swapped = _top_rows(moon)
    top = _level(swapped, 1)
    top[-3]["lord_graha"], top[-4]["lord_graha"] = top[-4]["lord_graha"], top[-3]["lord_graha"]
    with pytest.raises(ValueError, match="sequence"):
        W._verify_yogini(swapped, moon, BIRTH_JD)

    missing = _top_rows(moon)
    missing.remove(_level(missing, 1)[-9])
    with pytest.raises(ValueError):
        W._verify_yogini(missing, moon, BIRTH_JD)

    stretched = _top_rows(moon)
    top = _level(stretched, 1)
    late = datetime.fromisoformat(top[-3]["end_iso"]) + timedelta(days=30)
    top[-3]["end_iso"] = top[-2]["start_iso"] = late.isoformat()
    with pytest.raises(ValueError, match="years"):
        W._verify_yogini(stretched, moon, BIRTH_JD)


def test_verifier_needs_the_moon_and_the_birth_time_together():
    moon = _moon(25, 0.4)
    with pytest.raises(ValueError, match="together"):
        W._verify_yogini(_top_rows(moon), moon)


@pytest.mark.parametrize("fault", ["start", "balance"])
def test_a_faulty_ladder_stops_the_real_build(monkeypatch, fault):
    """Through build_system itself: the check is wired in, not merely available."""
    moon = _moon(25, 0.4)
    good = _top_rows(moon)
    bad = _top_rows(_moon(22, 0.4)) if fault == "start" else _shift(good, 0.4 * 4 * 365.25)
    birth_params = {
        "datetime_iso": "1984-02-05T10:43:00", "latitude_deg": 20.2961, "longitude_deg": 85.8245,
        "tz_offset_hours": 5.5, "place_name": "Test", "subject_label": "synthetic",
    }
    monkeypatch.setattr(W, "_get_moon_position", lambda aya, birth=None: (moon, BIRTH_JD))

    monkeypatch.setattr(W, "compute_yogini_system", lambda *a, **k: [dict(r) for r in good])
    result = W.build_system("yogini", AYA, CHART, birth_params=birth_params, skip_db=True)
    assert (result["status"], result["verification"]) == ("PASS", "single")

    monkeypatch.setattr(W, "compute_yogini_system", lambda *a, **k: [dict(r) for r in bad])
    with pytest.raises(ValueError, match="Yogini"):
        W.build_system("yogini", AYA, CHART, birth_params=birth_params, skip_db=True)
