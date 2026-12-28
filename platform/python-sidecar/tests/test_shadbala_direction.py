"""Compare with a complete recomputation from independent circular distances."""

import pytest

from pyjhora_adapter import strength as adapter


@pytest.mark.parametrize("jd", [2451545.0, 2451590.0])
def test_direction_and_dependent_components(monkeypatch, jd):
    from jhora import const
    from jhora.horoscope.chart import strength as upstream

    actual = adapter.compute_shadbala(jd)
    place = adapter._place(0, 0, 0)
    adapter._set_ayanamsha("lahiri")

    def short_arc(jd, place):
        houses = adapter.drik.bhaava_madhya(jd, place)
        positions = dict(adapter.charts.rasi_chart(jd, place))
        result = []
        for planet, house in enumerate(const.dig_bala_powerless_houses_of_planets):
            sign, angle = positions[planet]
            distance = (sign * 30 + angle - houses[house] + 180) % 360 - 180
            result.append(round(abs(distance) / 3, 2))
        return result

    # The second fixture changes the planetary war term for both participants.
    raw = upstream.shad_bala(jd, place)
    monkeypatch.setattr(upstream, "_dig_bala", short_arc)
    expected = upstream.shad_bala(jd, place)
    if jd == 2451590.0:
        assert sum(a != b for a, b in zip(raw[1], expected[1])) == 2
    for i, name in enumerate(adapter.CLASSICAL_PLANETS):
        row = actual[name]
        assert 0 <= row["dig"] <= 1
        for k, component in enumerate(("sthana", "kala", "dig", "cheshta", "naisargika", "drik")):
            assert row[component] == round(expected[k][i] / 60, 4)
        assert row["total_virupas"] == expected[6][i]
        assert row["total"] == expected[7][i]
        assert row["strength_ratio"] == expected[8][i]
