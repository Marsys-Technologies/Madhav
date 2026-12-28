"""Independent geometry, rational clock, sampled transitions and civil-time controls."""
from datetime import datetime, timezone
from fractions import Fraction
import math
import os
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from services.ph_rectification.clock import Positions, vimshottari
from services.ph_rectification.sensitivity import (
    _summarize, _window, digest, instants, report, scenarios,
)

REQUEST = {
    "zone": "Asia/Kathmandu", "recording": "rounded", "precision_km": 1,
    "latitude": 22.5, "longitude": 75.0,
    "spans": [{"start": "2001-02-03T09:50", "minutes": 21, "mass": 3},
              {"start": "2001-02-03T10:40", "minutes": 1, "mass": 1}],
    "window": {"first": "2020-11-01", "last": "2020-11-01", "zone": "America/New_York"},
    "settings": [{"mode": "lahiri", "year": 365.25},
                 {"mode": "kp", "year": 365.25636}],
}


def test_civil_folds_gap_and_zone_change():
    ny = ZoneInfo("America/New_York")
    alternatives = list(scenarios([{"start": "2020-11-01T01:58", "minutes": 4, "mass": 1}], ny))
    assert len(alternatives) == 2
    assert [a[0][0].hour for a in alternatives] == [5, 6]
    assert all(sum(a[1]) == 1 for a in alternatives)
    assert alternatives[0][0][-1] == alternatives[1][0][-1]
    for zone, d in [(ny, "2020-03-08T02:01"), (ZoneInfo("Pacific/Apia"), "2011-12-30T01:05")]:
        with pytest.raises(ValueError, match="Nonexistent"):
            instants(datetime.fromisoformat(d), zone)
    a, b = _window(REQUEST["window"], {})
    assert (b-a)*24 == pytest.approx(25)
    assert instants(datetime(2001, 2, 3), ZoneInfo("Asia/Kathmandu"))[0].day == 2


@pytest.mark.parametrize("spans", [
    [{"start": "2020-01-01T01:00", "minutes": 2}] * 2,
    [{"start": "2020-01-01T01:00", "minutes": 2, "mass": v} for v in [0]],
    [{"start": "2020-01-01T01:00", "minutes": 2, "mass": -1}],
    [{"start": "2020-01-01T01:00:01", "minutes": 2}],
])
def test_ambiguous_support_fails_closed(spans):
    with pytest.raises(ValueError):
        list(scenarios(spans, ZoneInfo("UTC")))


def test_exact_cusps_and_return_transition():
    def signs(deg):
        return Positions(deg, (0,) * 9).rising_signs()
    assert signs(0) == (1, 1, 1)
    assert signs(3 - 1e-8)[2] == 1 and signs(3)[2] == 2
    assert signs(30) == (2, 10, 10)
    assert signs(360 - 1e-8) == (12, 12, 5)
    with pytest.raises(ValueError):
        signs(360)
    times, weights = next(scenarios([{"start": "2020-01-01T23:58", "minutes": 3}], ZoneInfo("UTC")))
    rows = [{"utc": str(t), "states": {"D1": x}} for t, x in zip(times, "ABA")]
    result = _summarize(times, weights, rows)["D1"]
    assert len(result["change_brackets"]) == 2
    assert result["prior_share"] is None


def test_full_nested_clock_against_flat_rational_sums():
    # 20 degrees is halfway through the Venus mansion. The parent began ten years earlier.
    names = "venus sun moon mars rahu jupiter saturn mercury ketu".split()
    years = (20, 6, 10, 7, 18, 16, 19, 17, 7)
    for year in (365.25, 365.25636):
        periods = vimshottari(20, 2450000, year)
        for level, p in enumerate(periods):
            elapsed = Fraction(-10)
            for n, lord in enumerate(p.lords):
                i = (n // (9**level)) % 9
                duration = Fraction(years[i])
                for j in reversed(range(level)):
                    i = (i + (n // (9**j)) % 9) % 9
                    duration *= Fraction(years[i], 120)
                assert names[i] == lord
                assert abs(p.edges[n] - (2450000 + float(elapsed)*year)) < 1e-8
                elapsed += duration
            assert abs(p.edges[-1] - (2450000 + float(elapsed)*year)) < 1e-8
            edge = p.edges[1]
            assert list(p.overlaps(edge, edge + 0.01))[0][0] == p.lords[1]
            assert list(p.overlaps(edge - 0.01, edge))[0][0] == p.lords[0]


def test_unverified_or_unexpected_inputs(tmp_path):
    with pytest.raises(ValueError, match="Unexpected"):
        report(dict(REQUEST, target=2), tmp_path)
    with pytest.raises((ValueError, OSError)):
        report(REQUEST, tmp_path)


@pytest.fixture
def ephe():
    if not os.getenv("SE_EPHE_PATH"):
        pytest.skip("requires pinned ephemerides")
    return Path(os.environ["SE_EPHE_PATH"])


def test_numerical_cross_checks(ephe):
    import swisseph as swe
    from pipeline.orchestrator.writers.ph_rectification import _build_ascendant_fn

    result = report(REQUEST, ephe)
    assert result["status"] == "sampled"
    assert "D10" in result["summary"]["changes_within_support"]
    assert result["summary"]["changes_between_settings"]
    assert not result["summary"]["changes_between_folds"]
    for run in result["runs"]:
        swe.set_sid_mode(swe.SIDM_LAHIRI if run["mode"] == "lahiri" else swe.SIDM_KRISHNAMURTI)
        for row in run["samples"]:
            dt = datetime.fromisoformat(row["utc"])
            jd = swe.julday(dt.year, dt.month, dt.day, dt.hour + dt.minute / 60)
            # Eastern horizon from true obliquity and local apparent sidereal time.
            eps = math.radians(swe.calc_ut(jd, swe.ECL_NUT)[0][0])
            theta = math.radians(swe.sidtime(jd)*15 + 75)
            asc = math.degrees(math.atan2(-math.cos(theta),
                math.sin(eps)*math.tan(math.radians(22.5)) + math.cos(eps)*math.sin(theta))) + 180
            assert abs(math.remainder(asc - swe.get_ayanamsa_ex_ut(jd, 2)[1] - row["asc"], 360)) < 1e-7
            assert all(abs(sum(v.values()) - 1) < 1e-9 for v in row["window_duration_shares"].values())
        assert len(run["samples"]) == 22 and run["prior"][-1] == pytest.approx(0.25)
        assert all(sum(v["prior_share"].values()) == pytest.approx(1) for v in run["features"].values())
        assert run["features"]["D10"]["first_change"]
    first = result["runs"][0]["samples"][0]
    assert datetime.fromisoformat(first["utc"]) == datetime(2001, 2, 3, 4, 5, tzinfo=timezone.utc)
    local = _build_ascendant_fn(datetime(2001, 2, 3, 9, 50), 22.5, 75, 5.75)
    assert abs(local(0, "lahiri")["longitude_deg"] - first["asc"]) < 1e-6
    reversed_runs = report(dict(REQUEST, settings=REQUEST["settings"][::-1]), ephe)["runs"]
    assert digest(result["runs"]) == digest(reversed_runs[::-1])
    assert report({k: v for k, v in REQUEST.items() if k != "window"}, ephe)["window_jd"] is None
    with pytest.raises(swe.Error):
        report(dict(REQUEST, latitude=89.9), ephe)


def test_subminute_counterexample_to_continuous_stability(ephe):
    """A minute-label transition may already have happened at the half minute."""
    import swisseph as swe
    from datetime import timedelta
    from services.ph_rectification.clock import utc_day
    example = dict(REQUEST, latitude=27.7, longitude=85.32, settings=REQUEST["settings"][:1])
    rows = report(example, ephe)["runs"][0]["samples"]
    transitions = []
    for left, right in zip(rows[:20], rows[1:21]):
        t = datetime.fromisoformat(left["utc"]) + timedelta(seconds=30)
        asc = swe.houses_ex(utc_day(t), 27.7, 85.32, b"P", 66450)[1][0]
        for i, feature in enumerate(("D1", "D9", "D10")):
            mid = str(Positions(asc, (0,)*9).rising_signs()[i])
            if mid != left["states"][feature] and mid == right["states"][feature]:
                transitions.append((t, feature))
    assert transitions
