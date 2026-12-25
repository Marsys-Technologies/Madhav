"""Ashtottari dasha: the opening lord, the balance at birth, and the verifier that guards both.

The rule under test is BPHS 46.17-22 (R. Santhanam translation; corpus citations bphs:PG506:C1,
bphs:PG506:C2, bphs:PG508:C1). Counting from Ardra, the Sun rules 4 stars, the Moon 3, Mars 4,
Mercury 3, Saturn 4, Jupiter 3, Rahu 4 and Venus 3. Each star carries an equal share of its lord's
years: a quarter in the groups of four, a third in the groups of three.

That makes 28 stars. The 28th is Abhijit, Saturn's third: the last quarter of Uttara Ashadha and the
first 1/15 of Shravana. The equal shares are in the verse; Abhijit's width is in the translator's
Special Note and worked example.

The tables below are written out by hand, so they cannot share a slip with the code they test. They
are also compared with PyJHora: the opening lord everywhere, the balance in 24 of the 27 nakshatras.
In the other three PyJHora differs on purpose (see `test_pyjhora_leaves_abhijit_out`).

No database and no ephemeris files are needed: every test passes the Moon's longitude in.
"""
from __future__ import annotations

import functools
from datetime import datetime, timedelta, timezone

import pytest
import swisseph as swe

from brahmagyan.ganita import l1_dashas as L
from ga_writers import ga_dashas_writer as W
from tests.test_yogini_dasha_rule import (  # noqa: F401  (the fixture is autouse)
    AYA, BIRTH, BIRTH_JD, CHART, _at, _days_after_birth, _level, _moon, _no_karaka_roles_needed, _shift,
)

# (nakshatra number, name, opening lord, stars of that lord already passed, stars the lord rules)
STARS = [
    (1, "Ashwini", "Rahu", 2, 4),
    (2, "Bharani", "Rahu", 3, 4),
    (3, "Krittika", "Venus", 0, 3),
    (4, "Rohini", "Venus", 1, 3),
    (5, "Mrigasira", "Venus", 2, 3),
    (6, "Ardra", "Sun", 0, 4),
    (7, "Punarvasu", "Sun", 1, 4),
    (8, "Pushya", "Sun", 2, 4),
    (9, "Ashlesha", "Sun", 3, 4),
    (10, "Magha", "Moon", 0, 3),
    (11, "Purva Phalguni", "Moon", 1, 3),
    (12, "Uttara Phalguni", "Moon", 2, 3),
    (13, "Hasta", "Mars", 0, 4),
    (14, "Chitra", "Mars", 1, 4),
    (15, "Swati", "Mars", 2, 4),
    (16, "Vishakha", "Mars", 3, 4),
    (17, "Anuradha", "Mercury", 0, 3),
    (18, "Jyeshtha", "Mercury", 1, 3),
    (19, "Mula", "Mercury", 2, 3),
    (20, "Purva Ashadha", "Saturn", 0, 4),
    (21, "Uttara Ashadha", "Saturn", None, 4),  # holds Abhijit's first part: see SATURN_BALANCE
    (22, "Shravana", "Saturn", None, 4),        # holds Abhijit's last part: see SATURN_BALANCE
    (23, "Dhanishta", "Jupiter", 0, 3),
    (24, "Shatabhisha", "Jupiter", 1, 3),
    (25, "Purva Bhadrapada", "Jupiter", 2, 3),
    (26, "Uttara Bhadrapada", "Rahu", 0, 4),
    (27, "Revati", "Rahu", 1, 4),
]
ORDER = ["Sun", "Moon", "Mars", "Mercury", "Saturn", "Jupiter", "Rahu", "Venus"]
YEARS = {"Sun": 6, "Moon": 15, "Mars": 8, "Mercury": 17, "Saturn": 10, "Jupiter": 19, "Rahu": 12, "Venus": 21}
ALL_STARS = pytest.mark.parametrize("number,lord", [(s[0], s[2]) for s in STARS], ids=[s[1] for s in STARS])
PLAIN_STARS = pytest.mark.parametrize(
    "number,lord,passed,size", [(s[0], *s[2:]) for s in STARS if s[3] is not None],
    ids=[s[1] for s in STARS if s[3] is not None],
)

ABHIJIT_START = 276.0 + 40.0 / 60.0           # 276 deg 40': the fourth pada of Uttara Ashadha
ABHIJIT_END = 280.0 + 53.0 / 60.0 + 20.0 / 3600.0  # 280 deg 53' 20": 1/15 of the way into Shravana

# Saturn's 10 years, 2.5 to each of his four stars: (Moon's longitude, years left)
SATURN_BALANCE = {
    "Purva Ashadha opens": (253.0 + 20.0 / 60.0, 10.0),
    "middle of Purva Ashadha": (260.0, 8.75),
    "Uttara Ashadha opens": (266.0 + 40.0 / 60.0, 7.5),
    "middle of Uttara Ashadha's three padas": (271.0 + 40.0 / 60.0, 6.25),
    "Abhijit opens": (ABHIJIT_START, 5.0),
    "middle of Abhijit": ((ABHIJIT_START + ABHIJIT_END) / 2.0, 3.75),
    "Abhijit ends": (ABHIJIT_END, 2.5),
    "middle of the rest of Shravana": ((ABHIJIT_END + 293.0 + 20.0 / 60.0) / 2.0, 1.25),
}
SATURN_POINTS = pytest.mark.parametrize("moon,balance", SATURN_BALANCE.values(), ids=SATURN_BALANCE.keys())

# The book's example (bphs:PG508:C1): born 24 ghatikas 20 palas into an Uttara Ashadha of 64g 16p.
# Printed answer: 6 years, 2 months, 25 days, 38 ghatikas, 36 palas, with 30-day months.
BOOK_MOON = _moon(21, (24 + 20 / 60) / (64 + 16 / 60))
BOOK_BALANCE = 6 + 2 / 12 + (25 + 38 / 60 + 36 / 3600) / 360


def _writer_rows(moon: float, birth_jd: float = BIRTH_JD) -> list[dict]:
    return W.compute_ashtottari_system(moon, birth_jd, AYA, CHART, "build")


@functools.lru_cache(maxsize=None)
def _cached_top(moon: float) -> tuple:
    return tuple(r for r in _writer_rows(moon) if r["level_n"] == 1)


def _top_rows(moon: float) -> list[dict]:
    """The level-1 rows only, computed once per Moon position; always fresh copies."""
    return [dict(r) for r in _cached_top(moon)]


def _writer_opening(moon: float) -> tuple[str, float]:
    running = _at(_top_rows(moon), 1, BIRTH)
    return running["lord_graha"], _days_after_birth(running["end_iso"]) / 365.25


def _l1_opening(moon: float) -> tuple[str, float]:
    row = L.compute_ashtottari(moon, BIRTH_JD)[0]
    return row["lord"], row["years"]


BOTH = pytest.mark.parametrize("opening", [_writer_opening, _l1_opening], ids=["writer", "l1_dashas"])


@pytest.fixture
def pyjhora_opening(monkeypatch):
    """PyJHora's own (opening lord, balance in years) for a given Moon."""
    from pyjhora_adapter import _jhora  # noqa: F401  (headless import guard)
    from jhora.horoscope.dhasa.graha import ashtottari as pyjhora

    planet = {0: "Sun", 1: "Moon", 2: "Mars", 3: "Mercury", 4: "Jupiter", 5: "Venus", 6: "Saturn", 7: "Rahu"}

    def opening(moon: float) -> tuple[str, float]:
        monkeypatch.setattr(pyjhora.charts, "get_chart_element_longitude", lambda *a, **k: moon)
        lord, start_jd = pyjhora.ashtottari_dasha_start_date(BIRTH_JD, None)
        return planet[lord], YEARS[planet[lord]] - (BIRTH_JD - start_jd) / pyjhora.year_duration

    return opening


# ── The opening lord, for all 27 nakshatras, in both implementations ─────────


@BOTH
@ALL_STARS
def test_opens_with_the_classical_lord(opening, number, lord):
    assert opening(_moon(number, 0.4))[0] == lord


@ALL_STARS
def test_table_agrees_with_pyjhora_on_the_opening_lord(pyjhora_opening, number, lord):
    for fraction in (0.01, 0.4, 0.99):
        assert pyjhora_opening(_moon(number, fraction))[0] == lord


# ── The balance at birth ─────────────────────────────────────────────────────


@pytest.mark.parametrize("fraction", [0.0, 0.4, 0.99])
@BOTH
@PLAIN_STARS
def test_balance_counts_the_whole_group(opening, number, lord, passed, size, fraction):
    expected = YEARS[lord] * (size - passed - fraction) / size
    assert opening(_moon(number, fraction)) == (lord, pytest.approx(expected, abs=1e-5))


@pytest.mark.parametrize(
    "number,lord,passed,size", [(s[0], *s[2:]) for s in STARS if s[2] != "Saturn"],
    ids=[s[1] for s in STARS if s[2] != "Saturn"],
)
def test_table_agrees_with_pyjhora_on_the_balance_outside_saturns_group(pyjhora_opening, number, lord, passed, size):
    for fraction in (0.01, 0.4, 0.99):
        expected = YEARS[lord] * (size - passed - fraction) / size
        assert pyjhora_opening(_moon(number, fraction)) == (lord, pytest.approx(expected, abs=1e-6))


@BOTH
@SATURN_POINTS
def test_each_of_saturns_four_stars_carries_a_quarter(opening, moon, balance):
    assert opening(moon) == ("Saturn", pytest.approx(balance, abs=1e-5))


@BOTH
def test_the_books_own_example(opening):
    assert BOOK_BALANCE == pytest.approx(6.2379, abs=0.00005)
    assert opening(BOOK_MOON) == ("Saturn", pytest.approx(BOOK_BALANCE, abs=1e-4))


@BOTH
@pytest.mark.parametrize("edge,balance", [(ABHIJIT_START, 5.0), (ABHIJIT_END, 2.5)], ids=["opens", "ends"])
def test_the_balance_has_no_jump_at_the_edges_of_abhijit(opening, edge, balance):
    just_before, just_after = opening(edge - 1e-5), opening(edge + 1e-5)
    assert just_before == ("Saturn", pytest.approx(balance, abs=1e-4))
    assert just_after == ("Saturn", pytest.approx(balance, abs=1e-4))
    assert just_before[1] > just_after[1]


def test_the_balance_runs_down_smoothly_all_the_way_round_the_zodiac():
    """Every 0.01 degree: the balance only falls, by a sliver, until the next lord opens in full."""
    order, moon = [], 66.6667  # just inside Ardra
    lord, left = _l1_opening(moon)
    for step in range(1, 36000):
        now, now_left = _l1_opening((moon + step / 100) % 360.0)
        if now == lord:
            assert 0 < left - now_left < 0.01, step
        else:
            order.append(now)
            assert left < 0.01 and now_left > YEARS[now] - 0.01, step
        lord, left = now, now_left
    assert order == ORDER[1:]


def test_pyjhora_leaves_abhijit_out(pyjhora_opening):
    """Why PyJHora is no check on the balance in Purva Ashadha, Uttara Ashadha and Shravana.

    It spreads Saturn's 10 years evenly over the three nakshatras. The book gives Abhijit its own
    quarter although it is only 4 deg 13' 20" wide. On the book's example that is 10 months.
    """
    lord, balance = pyjhora_opening(BOOK_MOON)
    assert (lord, balance) == ("Saturn", pytest.approx(5.4046, abs=0.0001))
    assert BOOK_BALANCE - balance == pytest.approx(10 / 12, abs=0.001)


# ── A worked example: Moon at 327.055 degrees, Purva Bhadrapada ──────────────

# By hand: 327.055 x 27/360 = 24.529125, so the Moon has crossed 0.529125 of the 25th star, the last
# of Jupiter's three. Balance = 19 x 0.470875 / 3 = 2.98221 years = 1089.25 days: 1987-01-29.
# Whole periods of 365.25-day years follow: Rahu 12, Venus 21, Sun 6, Moon 15. The first ends at
# 11:15 UT, and 39 such years are 0.25 day short of 39 calendar years here: 2026-01-29, 05:15 UT.
EXAMPLE_MOON = 327.055
EXAMPLE_PERIODS = [
    ("Rahu", "1987-01-29", "1999-01-29"),
    ("Venus", "1999-01-29", "2020-01-29"),
    ("Sun", "2020-01-29", "2026-01-29"),
    ("Moon", "2026-01-29", "2041-01-28"),
]


def test_worked_example_writer():
    assert _writer_opening(EXAMPLE_MOON) == ("Jupiter", pytest.approx(2.98221, abs=0.00001))
    periods = [(r["lord_graha"], str(r["start_date"]), str(r["end_date"])) for r in _level(_top_rows(EXAMPLE_MOON), 1)]
    at = periods.index(EXAMPLE_PERIODS[0])
    assert periods[at:at + 4] == EXAMPLE_PERIODS


def test_worked_example_l1_dashas():
    rows = L.compute_ashtottari(EXAMPLE_MOON, BIRTH_JD)
    assert (rows[0]["lord"], rows[0]["start_date"], rows[0]["end_date"]) == ("Jupiter", "1984-02-05", "1987-01-29")
    assert [(r["lord"], r["start_date"], r["end_date"]) for r in rows[1:5]] == EXAMPLE_PERIODS


# ── Shape of the stored ladder ───────────────────────────────────────────────


@ALL_STARS
def test_the_period_running_at_birth_is_a_full_one_already_under_way(number, lord):
    running = _at(_top_rows(_moon(number, 0.4)), 1, BIRTH)
    whole = _days_after_birth(running["end_iso"]) - _days_after_birth(running["start_iso"])
    assert whole == pytest.approx(YEARS[lord] * 365.25, abs=0.001)


def test_ladder_covers_the_window_without_gaps_and_sub_periods_fill_their_parent():
    rows = _writer_rows(EXAMPLE_MOON)
    top = _level(rows, 1)
    assert str(top[0]["start_date"]) == "1950-01-01"
    assert str(top[-1]["end_date"]) == "2100-12-31"
    for level in (1, 2):
        ladder = _level(rows, level)
        assert all(a["end_iso"] == b["start_iso"] for a, b in zip(ladder, ladder[1:])), f"gap at level {level}"
    for parent in top[1:-1]:
        lords = [r["lord_graha"] for r in _level(rows, 2) if r["parent_row_id"] == parent["dasha_row_id"]]
        start = ORDER.index(parent["lord_graha"])
        assert lords == [ORDER[(start + k) % 8] for k in range(8)]


@pytest.mark.parametrize("year", [1900, 1950, 1951, 1999, 2026])
def test_the_start_is_right_whatever_the_birth_year(year):
    """The ladder is stepped back to 1950 from any birth year without losing its anchor."""
    rows = _writer_rows(_moon(6, 0.5), swe.julday(year, 6, 1, 0.0))  # 3.5 of the Sun's 4 stars to go
    birth = datetime(year, 6, 1, tzinfo=timezone.utc)
    if year < 1950:
        birth += timedelta(days=108 * 365.25)  # one cycle later, inside the window
    running = _at(rows, 1, birth)
    assert running["lord_graha"] == "Sun"
    balance = datetime.fromisoformat(running["end_iso"]) - birth
    assert balance / timedelta(days=365.25) == pytest.approx(6 * 3.5 / 4, abs=1e-6)
    assert str(_level(rows, 1)[0]["start_date"]) == "1950-01-01"


# ── The verifier must be able to fail ────────────────────────────────────────


@ALL_STARS
def test_verifier_accepts_the_correct_ladder(number, lord):  # noqa: ARG001
    for fraction in (0.0, 0.4, 0.99):
        moon = _moon(number, fraction)
        assert W._verify_ashtottari(_top_rows(moon), moon, BIRTH_JD) == "single"


@SATURN_POINTS
def test_verifier_accepts_every_part_of_saturns_group(moon, balance):  # noqa: ARG001
    assert W._verify_ashtottari(_top_rows(moon), moon, BIRTH_JD) == "single"


@pytest.mark.parametrize("year", [1800, 1900, 1949, 1950, 2026])
def test_verifier_accepts_births_before_and_inside_the_window(year):
    """An old chart must not be stopped just because its birth lies before the first row."""
    jd = swe.julday(year, 3, 1, 7.5)
    for number in (2, 21, 25):
        for fraction in (0.0, 0.4, 0.9999999):
            moon = _moon(number, fraction)
            assert W._verify_ashtottari(_writer_rows(moon, jd), moon, jd) == "single"


def test_verifier_rejects_the_old_start_rule():
    """`nak_idx % 8` opened this Moon with the Sun, not Jupiter."""
    wrong = _top_rows(_moon(6, 0.4))
    with pytest.raises(ValueError, match="at birth"):
        W._verify_ashtottari(wrong, _moon(25, 0.4), BIRTH_JD)


def test_verifier_rejects_an_ignored_balance():
    """Right lord, but its full length counted from birth: the second half of the defect."""
    moon = _moon(25, 0.4)
    ignored = _shift(_top_rows(moon), 19 * 2.4 / 3 * 365.25)
    with pytest.raises(ValueError, match="balance"):
        W._verify_ashtottari(ignored, moon, BIRTH_JD)


def test_verifier_rejects_a_balance_taken_from_one_star_alone():
    """The balance the old code computed: the unexpired part of the nakshatra, not of the group."""
    moon = _moon(25, 0.4)
    one_star = _shift(_top_rows(moon), 19 * (2.4 / 3 - 0.4) * 365.25)
    with pytest.raises(ValueError, match="balance"):
        W._verify_ashtottari(one_star, moon, BIRTH_JD)


def test_verifier_rejects_a_balance_that_leaves_abhijit_out(pyjhora_opening):
    _, without_abhijit = pyjhora_opening(BOOK_MOON)
    shifted = _shift(_top_rows(BOOK_MOON), (without_abhijit - BOOK_BALANCE) * 365.25)
    with pytest.raises(ValueError, match="balance"):
        W._verify_ashtottari(shifted, BOOK_MOON, BIRTH_JD)


def test_verifier_rejects_a_broken_sequence_a_gap_and_a_wrong_length():
    moon = _moon(25, 0.4)

    swapped = _top_rows(moon)
    top = _level(swapped, 1)
    top[-3]["lord_graha"], top[-4]["lord_graha"] = top[-4]["lord_graha"], top[-3]["lord_graha"]
    with pytest.raises(ValueError, match="sequence"):
        W._verify_ashtottari(swapped, moon, BIRTH_JD)

    gapped = _top_rows(moon)
    top = _level(gapped, 1)
    top[-3]["end_iso"] = (datetime.fromisoformat(top[-3]["end_iso"]) - timedelta(days=30)).isoformat()
    with pytest.raises(ValueError, match="gap"):
        W._verify_ashtottari(gapped, moon, BIRTH_JD)

    stretched = _top_rows(moon)
    top = _level(stretched, 1)
    late = datetime.fromisoformat(top[-3]["end_iso"]) + timedelta(days=30)
    top[-3]["end_iso"] = top[-2]["start_iso"] = late.isoformat()
    with pytest.raises(ValueError, match="years"):
        W._verify_ashtottari(stretched, moon, BIRTH_JD)


def test_verifier_needs_the_moon_and_the_birth_time_together():
    moon = _moon(25, 0.4)
    with pytest.raises(ValueError, match="together"):
        W._verify_ashtottari(_top_rows(moon), moon)


@pytest.mark.parametrize("fault", ["start", "balance"])
def test_a_faulty_ladder_stops_the_real_build(monkeypatch, fault):
    """Through build_system itself: the check is wired in, not merely available."""
    moon = _moon(25, 0.4)
    good = _top_rows(moon)
    bad = _top_rows(_moon(6, 0.4)) if fault == "start" else _shift(good, 19 * 2.4 / 3 * 365.25)
    birth_params = {
        "datetime_iso": "1984-02-05T10:43:00", "latitude_deg": 20.2961, "longitude_deg": 85.8245,
        "tz_offset_hours": 5.5, "place_name": "Test", "subject_label": "synthetic",
    }
    monkeypatch.setattr(W, "_get_moon_position", lambda aya, birth=None: (moon, BIRTH_JD))

    monkeypatch.setattr(W, "compute_ashtottari_system", lambda *a, **k: [dict(r) for r in good])
    result = W.build_system("ashtottari", AYA, CHART, birth_params=birth_params, skip_db=True)
    assert (result["status"], result["verification"]) == ("PASS", "single")

    monkeypatch.setattr(W, "compute_ashtottari_system", lambda *a, **k: [dict(r) for r in bad])
    with pytest.raises(ValueError, match="Ashtottari"):
        W.build_system("ashtottari", AYA, CHART, birth_params=birth_params, skip_db=True)
