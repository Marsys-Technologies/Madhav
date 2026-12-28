"""The ascendant is a reference point, never a neighbour of the Moon."""

import pytest

from ga_writers.ga_yoga_writer import ChartState, _evaluate_yoga


@pytest.mark.parametrize(("relation", "moon_sign", "opposite"), [
    ("planet_not_sun_in_2nd_from_moon", "pisces", None),
    ("planet_not_sun_in_12th_from_moon", "taurus", None),
    ("planets_not_sun_in_both_2nd_and_12th_from_moon", "pisces", "aquarius"),
    ("planets_not_sun_in_both_2nd_and_12th_from_moon", "taurus", "gemini"),
])
def test_only_planets_can_supply_a_neighbor(relation, moon_sign, opposite):
    def position(subject, value):
        house = {"aries": 1, "taurus": 2, "gemini": 3, "aquarius": 11, "pisces": 12}[value]
        common = dict(fact_category="graha_position", fact_subject=subject, fact_value_jsonb=None)
        return [
            dict(common, fact_id=subject + "_sign", fact_key="sign", fact_value_text=value, fact_value_num=None),
            dict(common, fact_id=subject, fact_key="house_d1", fact_value_num=house, fact_value_text=None),
        ]

    yoga = {"canonical_id": "synthetic", "formation_rule_jsonb": {"requires": [{"relation": relation}]}}
    facts = position("lagna", "aries") + position("sun", "aries") + position("moon", moon_sign)
    if opposite:
        facts.extend(position("venus", opposite))
    assert _evaluate_yoga(yoga, ChartState(facts)) is None

    result = _evaluate_yoga(yoga, ChartState(facts + position("mars", "aries")))
    expected = {"moon", "mars", "venus"} if opposite else {"moon", "mars"}
    assert set(result["constituent_planets"]) == expected
    assert set(result["constituent_fact_ids"]) == expected
