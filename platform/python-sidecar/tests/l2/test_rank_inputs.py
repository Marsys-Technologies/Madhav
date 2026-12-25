"""Regression checks for the L1 to Bodha ranking join."""

import json

import pytest

from pipeline.orchestrator.writers import bo_laksana as writer


def _row(subject="D9_MAR", category="graha_centrality", data=None, **extra):
    fact = dict(fact_subject=subject, fact_category=category, fact_key="metric",
                fact_value_jsonb=data or {}, fact_id="fact", ayanamsha_id="frame")
    return writer._build_signal_row(
        fact, "chart", "build", {"MAR": 1.2}, {"MAR": "own"},
        {("MAR", "D9", 7): 0, ("MAR", "D9", 2): 8, ("MAR", "D1", 7): 5},
        "now", vargottama_lookup={"MAR": 0.0}, argala_lookup={
            ("D9", 7): -0.1, ("D9", 2): 0.2, ("D1", 7): 0.0,
        }, **extra,
    )


def _inputs(row):
    return json.loads(row["epistemic_jsonb"])["ranking_inputs"]


def test_zero_bindus_and_negative_argala_survive_the_writer():
    row = _row(houses={("D9", "MAR"): 7, ("D1", "MAR"): 2})
    assert _inputs(row)["bhinna"] == 0
    assert row["ashtakavarga_support_multiplier"] == 0.70
    assert row["argala_modifier"] == -0.1
    assert row["salience_inputs_complete"] is True


@pytest.mark.parametrize("bad", [None, 0, 13, True, 2.5, "bad"])
def test_unknown_house_never_borrows_house_two(bad):
    row = _row(data={"house": bad})
    assert _inputs(row)["house"] is None
    assert row["ashtakavarga_support_multiplier"] is row["argala_modifier"] is None
    assert row["salience_inputs_complete"] is False


def test_lord_occupancy_and_cell_have_distinct_scopes():
    houses = {("D9", "MAR"): 7}
    lord = _row("D9_H2", "lord_in_house_per_varga", {"lord": "Mars", "house": 2}, houses=houses)
    assert _inputs(lord)["house"] == 7
    grid = _row("MAR-HOUSE_2", "ashtakavarga_bindu_per_varga", {"varga": "D9"}, houses=houses)
    assert _inputs(grid)["house"] == 2
    assert _inputs(grid)["bhinna"] == 8


def test_d1_legacy_bindus_have_sign_suffix_and_measured_zero_argala():
    row = _row("MAR-HOUSE_2", "ashtakavarga_bindu", sign_houses={("D1", 2): 7})
    assert _inputs(row)["bhinna"] == 5
    assert row["argala_modifier"] == 0
    assert row["salience_inputs_complete"] is True


def test_sign_matrix_has_no_primary_graha():
    row = _row("D9_SIGN_3", "argala_natal_matrix", sign_houses={("D9", 3): 7})
    assert row["argala_modifier"] == -0.1
    assert _inputs(row)["graha"] is None
    assert row["salience_inputs_complete"] is False


def test_placement_index_excludes_other_frames_and_rejects_conflicts():
    fact = dict(fact_subject="D9_MAR", fact_category="graha_dignity_per_varga",
                fact_key="dignity_state", fact_value_jsonb={"house": 7, "varga": "D9"},
                ayanamsha_id="frame")
    wrong = dict(fact, fact_value_jsonb={"house": 2, "varga": "D9"})
    assert writer._ranking_houses([fact, dict(wrong, ayanamsha_id="other")], "frame") == {("D9", "MAR"): 7}
    with pytest.raises(ValueError):
        writer._ranking_houses([fact, wrong], "frame")


def test_position_uses_planet_over_sign_lord_and_karakas_keep_schools_separate():
    assert writer._resolve_position_subject("graha_position", "SUN", {}, "Taurus")[0] == "SUN"
    fact = dict(fact_subject="ATMAKARAKA", fact_category="karaka_chara_position",
                fact_key="assigned_graha", fact_value_text="Mars", formula_id="a",
                ayanamsha_id="frame")
    assert writer._ranking_karakas([fact, dict(fact, formula_id="b", fact_value_text="Moon")],
                                   "frame") == {("a", "ATMAKARAKA"): "MAR", ("b", "ATMAKARAKA"): "MOON"}



def test_no_value_rows_are_visible_but_do_not_take_a_rank():
    from bodha_writers.formulas import EXCLUDED_NO_VALUE_STATUSES

    real = _row(houses={("D9", "MAR"): 7})
    rows = [real, *(dict(real, verification_pass_status=status) for status in EXCLUDED_NO_VALUE_STATUSES)]
    ranked = writer._ranking_population(rows)
    writer._set_top_k_ranks(ranked)
    writer._set_salience_pctl_in_class(ranked)
    writer._assign_tiers_by_percentile(ranked)
    assert real["top_k_salience_rank"] == 1 and real["salience_pctl_in_class"] == 0.0
    for row in rows[1:]:
        assert row["top_k_salience_rank"] is row["salience_pctl_in_class"] is row["signature_tier"] is None
    status = next(iter(EXCLUDED_NO_VALUE_STATUSES))
    sal = writer._compute_salience(
        {"verification_pass_status": status}, {"graha": "Mars", "house": 1},
        {"MAR": 1}, {"MAR": "own"}, {("MAR", "D1", 1): 4},
        vargottama_lookup={"MAR": 0}, argala_lookup={("D1", 1): 0},
    )
    assert not sal["salience_inputs_complete"]
    assert sal["ranking_inputs"]["status"] == "excluded_no_value"

@pytest.mark.parametrize("category", sorted(writer._FLOOD_PRONE_FAMILIES))
def test_aggregate_cites_all_members_but_never_borrows_the_first_planet(category):
    members = [
        dict(fact_subject="D9_" + ("MAR" if i % 2 else "RAH_MEAN"),
             fact_category=category, fact_key=f"house_{i}",
             fact_value_jsonb={"varga": "D9", "house": 7},
             fact_id=f"id{i}", ayanamsha_id="frame", citation_human=f"member {i}")
        for i in range(1, 15)
    ]
    def build(rows):
        passthrough, [group] = writer._partition_flood(rows)
        assert not passthrough
        assert group["citation_human"] is None
        return writer._build_signal_row(
            group, "chart", "build", {"MAR": 1.5}, {"MAR": "own"},
            {("MAR", "D9", 7): 6}, "now", vargottama_lookup={"MAR": 0.25},
            argala_lookup={("D9", 7): -0.1}, houses={("D9", "MAR"): 7},
        )

    direct, reverse = build(members), build(list(reversed(members)))
    for row in (direct, reverse):
        assert set(row["constituent_facts_array"]) == {m["fact_id"] for m in members}
        assert "graha" not in json.loads(row["configuration_jsonb"])
        assert _inputs(row)["status"] == "no_single_graha_resolved"
        assert _inputs(row)["graha"] is _inputs(row)["house"] is None
        assert row["salience_inputs_complete"] is False
        assert row["argala_modifier"] is row["ashtakavarga_support_multiplier"] is None
    for field in ("computed_salience", "configuration_jsonb", "constituent_facts_array"):
        assert direct[field] == reverse[field]
