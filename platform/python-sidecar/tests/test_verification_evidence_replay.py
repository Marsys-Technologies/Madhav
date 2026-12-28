"""Exercise the watchdog against sidecar writers. The lightweight governance job has no ephemeris stack."""

import json
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest


@pytest.fixture
def watchdog(monkeypatch):
    script = Path(__file__).resolve().parents[2] / "scripts" / "audit" / "verification_invariant.py"
    monkeypatch.setattr(sys, "path", list(sys.path))
    return runpy.run_path(str(script))["main"].__globals__


@pytest.fixture
def verified_facts(monkeypatch):
    """A real writer emission. Only DB reference reads and ephemeris inputs are fixtures."""
    from brahmagyan import l0_kp_sublord_division as kp
    from ga_writers import ga_sensitive_writer as solar
    from ga_writers.ga_kp_significators import emit_kp_significators

    divisions = kp.build_divisions()
    monkeypatch.setattr(kp, "load_divisions", lambda connection: divisions)
    positions = {"SUN": 35.0, "LAGNA": 100.0}
    native = {"dhuma": 168 + 1 / 3, "vyatipaata": 191 + 2 / 3, "parivesha": 11 + 2 / 3,
              "indrachaapa": 348 + 1 / 3, "upaketu": 5.0, "kaala": 10.0}
    solar_rows = solar._build_upagraha_rows(
        {"sensitive_points": {name: {"longitude_deg": angle} for name, angle in native.items()}},
        "chart", "frame", "build", "test", positions,
    )
    cusps = [{"house": i + 1, "start": i * 30.0, "end": (i + 1) * 30.0 % 360} for i in range(12)]
    kp_rows = emit_kp_significators(
        "chart", "frame", "build",
        {"grahas": [{"name": "Sun", "longitude_deg": 35.0, "house": 10}],
         "bhava_chalit": {"placidus": {"cusps": cusps}}},
        divisions, {i + 1: solar._SIGN_LORDS[s] for i, s in enumerate(solar.SIGNS)},
    )
    for row in kp_rows:
        row.update(fact_id=f"kp-{row['fact_key']}", tolerance_arcsec=None, engine_version="test")
    facts = [row for row in solar_rows + kp_rows if row.get("verification_pass_status") == "two_pass_verified"]
    assert len(facts) == 37
    return facts, positions, solar


def _replay(namespace, fixture):
    facts, positions, solar = fixture

    def execute(sql, params=None):
        if "fact_category = 'graha_position'" in sql:
            rows = [("chart", "frame", subject, value) for subject, value in positions.items()]
        elif "FROM chart_facts" in sql:
            fields = ("chart_id", "ayanamsha_id", "fact_id", "fact_category", "fact_key", "fact_subject",
                      "fact_value_num", "fact_value_text", "tolerance_arcsec", "source_calculation", "engine_version")
            rows = [tuple(row[field] for field in fields) for row in facts]
        elif "reference_signs" in sql:
            rows = list(solar._SIGN_LORDS.items())
        elif "reference_nakshatras" in sql:
            rows = [(lord,) for lord in solar._NAK_LORDS]
        else:
            pytest.fail(sql)
        cursor.fetchall = lambda: rows

    cursor = SimpleNamespace(execute=execute, connection=object())
    return namespace["_fact_evidence"](cursor)


@pytest.mark.parametrize("key", [
    "longitude_sidereal", "sign", "sign_lord", "nakshatra", "nakshatra_lord", "pada", "house_d1",
    "star_lord", "sub_lord",
])
def test_replay_checks_each_projected_value(watchdog, verified_facts, key):
    passed, failed, unknown = _replay(watchdog, verified_facts)
    assert (len(passed), failed, unknown) == (37, 0, 0)
    row = next(row for row in verified_facts[0] if row["fact_key"] == key)
    if row["fact_value_num"] is not None:
        row["fact_value_num"] += 1
    else:
        row["fact_value_text"] = "mismatch"
    passed, failed, unknown = _replay(watchdog, verified_facts)
    assert row["fact_id"] not in passed
    assert failed >= 1 and unknown == 0


def test_sources_must_resolve_in_the_same_frame(watchdog, verified_facts):
    facts, positions, _ = verified_facts
    positions.pop("LAGNA")
    next(row for row in facts if row["fact_key"] == "star_lord")["source_calculation"] = "missing"
    next(row for row in facts if row["fact_key"] == "sub_lord")["ayanamsha_id"] = "different"
    next(row for row in facts if row["fact_key"] == "sign")["tolerance_arcsec"] = 1
    passed, failed, unknown = _replay(watchdog, verified_facts)
    assert failed >= 8 and unknown == 0
    assert not any(f.key in {"star_lord", "sub_lord", "house_d1"} for f in passed.values())


def test_unexamined_fields_and_kala_cannot_borrow_a_verified_tier(watchdog, verified_facts):
    facts, _, _ = verified_facts
    longitude = next(row for row in facts if row["fact_key"] == "longitude_sidereal")
    kp = next(row for row in facts if row["fact_key"] == "star_lord")
    facts.extend([
        {**longitude, "fact_id": "kala", "fact_subject": "KALA"},
        {**kp, "fact_id": "house", "fact_key": "kp_cuspal_house"},
        {**kp, "fact_id": "other", "fact_category": "unexamined"},
    ])
    passed, failed, unknown = _replay(watchdog, verified_facts)
    assert (len(passed), failed, unknown) == (37, 2, 1)
    assert not passed.keys() & {"kala", "house", "other"}


def test_kp_disagreement_rejects_both_lords(watchdog, verified_facts, monkeypatch):
    from ga_writers import ga_nakshatra_compute as live

    compute = live.compute_kp_lords
    monkeypatch.setattr(live, "compute_kp_lords", lambda lon: {**compute(lon), "sub_lord": "wrong"})
    passed, failed, unknown = _replay(watchdog, verified_facts)
    assert (len(passed), failed, unknown) == (35, 2, 0)
    assert not any(f.key in {"star_lord", "sub_lord"} for f in passed.values())


def test_msr_must_project_a_verified_fact_exactly(watchdog, verified_facts):
    from pipeline.orchestrator.writers import bo_laksana

    passed, _, _ = _replay(watchdog, verified_facts)
    fact = next(f for f in passed.values() if f.key == "star_lord")
    source = next(f for f in verified_facts[0] if f["fact_id"] == fact.id)
    signal = bo_laksana._build_signal_row(
        source, "chart", "build", {}, {}, {}, "2026-12-28T00:00:00Z", valid_fact_ids={fact.id},
    )
    config = json.loads(signal["configuration_jsonb"])
    row = [signal[k] for k in ("chart_id", "ayanamsha_id", "signal_type_id", "verification_method",
                               "constituent_facts_array")] + [config]
    check = watchdog["_projection_matches"]
    assert check(row, passed)
    assert not check(row, {})
    for index, value in enumerate(("wrong", "wrong", "wrong", "wrong", [fact.id, "extra"],
                                   {**config, "fact_value_text": "wrong"})):
        assert not check(row[:index] + [value] + row[index + 1:], passed)


@pytest.mark.parametrize("diff", [0.005, 0.01, 0.010001, -0.005, None, False, "0.005"])
def test_tithi_requires_real_convergence_and_circular_moon_agreement(watchdog, diff):
    check = watchdog["_tithi_matches"]
    audit = {"start": {"converged": True}, "annual_chart_moon_cross_check_diff_deg": diff}
    positions = [{"name": "Moon", "longitude_deg": 0.002}]
    target = 360.002 - (diff if isinstance(diff, float) and diff > 0 else 0.005)
    row = [True, audit, positions, round(target, 6), target]
    assert check(*row) == (diff in (0.005, 0.01))
    assert not check(False, *row[1:])
    assert not check(*row[:4], None)
    assert not check(*row[:4], 1.0)
    assert not check(*row[:2], positions + positions, *row[3:])
    assert not check(*row[:2], [{"name": "Moon", "longitude_deg": 0.001}], *row[3:])
    audit["start"]["converged"] = False
    assert not check(*row)
