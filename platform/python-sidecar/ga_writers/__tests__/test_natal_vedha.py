"""Sarvatobhadra natal geometry. No transit or source-preference change."""
import json

import pytest

from brahmagyan.l0_nakshatra import NAKSHATRAS_ENRICHED
from brahmagyan.verification_tiers import PENDING_W3_VERIFICATION, SINGLE
from ga_writers import ga_sensitive_degree_writer as writer


def _positions():
    return {g: {"nakshatra": NAKSHATRAS_ENRICHED[i]["name_en"],
                "longitude_sidereal": (i + 0.5) * 360 / 27}
            for i, g in enumerate(writer.NINE_GRAHAS)}


def test_grid_and_printed_examples():
    # Jatakabharanam (1935), Sarvatobhadra vv. 4–6, printed p. 180.
    for src, targets in [(3, {2, 22, 16}), (4, {1, 28, 15}), (5, {27, 21, 14})]:
        assert {i for i in range(1, 29) if writer._vedha_line(src, i)} == targets
    rim = [*range(3, 22), 28, *range(22, 28), 1, 2]
    for n, star in enumerate(rim):
        side, offset = divmod(n, 7)
        expected = {rim[(other * 7) + 6 - offset] for other in range(4) if side != other}
        assert {i for i in rim if writer._vedha_line(star, i)} == expected
        assert not writer._vedha_line(star, star)


@pytest.mark.parametrize("degree, star", [
    (276.66666, 21), (276.66667, 28), (280.88888, 28), (280.88889, 22),
])
def test_abhijit_overlay_preserves_ordinary_occupancy(degree, star):
    positions = _positions()
    positions["Sun"] = {"longitude_sidereal": degree,
                        "nakshatra": "Uttara Ashadha" if degree < 280 else "Shravana"}
    data, text, status = writer._natal_vedha_evidence(positions)
    assert status == SINGLE and data["comparisons"] == 36
    assert data["nakshatra_ids_28"]["Sun"] == star
    assert data["school_tag"] == "jatakabharanam_1935"
    assert data["alignment_count"] == len(data["pairs"])
    assert text == "natal_nakshatra_alignments_computed"
    assert positions["Sun"]["nakshatra"] != "Abhijit"
    assert len({(x["first"], x["second"]) for x in data["pairs"]}) == len(data["pairs"])


@pytest.mark.parametrize("bad", [None, -1, 360, float("nan"), 270])
def test_incomplete_or_contradictory_chart_stays_pending(bad):
    positions = _positions()
    positions["Sun"]["longitude_sidereal"] = bad
    data, _, tier = writer._natal_vedha_evidence(positions)
    assert tier == PENDING_W3_VERIFICATION
    assert "incomplete_reason" in data and "pairs" not in data


def test_no_alignments_measured_are_distinct_from_missing():
    positions = _positions()
    for g in positions:
        positions[g] = positions["Sun"].copy()
    rows = writer.build_sensitive_degree_rows("chart", "build", "frame", positions)
    row, = [r for r in rows if r["fact_key"] == "sarvatobhadra_vedha"]
    data = json.loads(row["fact_value_jsonb"])
    assert data["pairs"] == [] and len(data["nakshatra_by_graha"]) == 9
    assert row["verification_pass_status"] == SINGLE
    assert row["fact_value_num"] is None
    assert "Jatakabharanam (1935)" in row["citation_human"]
