"""Regression: karakamsa_position is the Atmakaraka's real navamsa (D9) sign and longitude.

Defect: `_build_karakamsa_rows` took the sign from `_d9_sign`, which clamps the navamsa index to
0-3 (a sign has nine navamsas) and starts every movable / fixed / dual sign at Aries / Capricorn /
Cancer. The Atmakaraka has the highest degree in its sign, so it nearly always sits past the
fourth navamsa and collapsed onto one of three signs (Libra, Aries or Cancer). `longitude_d9_sidereal`
was the start of that wrong sign, which is why Aries read as 0.0.

Every expected value below is worked by hand or comes from a different writer (ga_vargas, the L1
authority for D9), never from the code under test. Pure functions, no DB.
"""
from __future__ import annotations

import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from ga_writers import ga_sensitive_writer as gsw  # noqa: E402
from ga_writers import ga_vargas_writer as gvw  # noqa: E402

SIGNS = [
    "Aries", "Taurus", "Gemini", "Cancer", "Leo", "Virgo",
    "Libra", "Scorpio", "Sagittarius", "Capricorn", "Aquarius", "Pisces",
]


def _karakamsa(ak_key: str, ak_long: float) -> dict[str, dict]:
    """Build the rows with `ak_key` as Atmakaraka: every other graha sits at 0° of its sign."""
    longs = {k: 0.0 for k in ("SUN", "MOON", "MAR", "MER", "JUP", "VEN", "SAT")}
    longs[ak_key] = ak_long
    longs["LAGNA"] = 12.43
    rows = gsw._build_karakamsa_rows(longs, "chart-x", "lahiri_chitrapaksha", "build-x", "eng/1.0")
    return {r["fact_key"]: r for r in rows}


def test_moon_aquarius_27_03_is_gemini_not_aries_zero():
    """The reported case: Moon at Aquarius 27°03' is the 9th navamsa from Libra = Gemini."""
    rows = _karakamsa("MOON", 327.055045493657)
    assert rows["atmakaraka_graha"]["fact_value_text"] == "Moon"
    assert rows["sign"]["fact_value_text"] == "Gemini"
    # 27.055045° is 0.388379° into the 9th navamsa (26°40'-30°); nine times that = 3.495409° Gemini.
    assert rows["longitude_d9_sidereal"]["fact_value_num"] == pytest.approx(63.495409, abs=1e-5)


@pytest.mark.parametrize(
    ("ak_key", "ak_long", "expected_sign"),
    [
        # Movable sign, 8th navamsa counted from itself: Libra 23.8° -> Taurus.
        ("VEN", 203.817030989104, "Taurus"),
        # Dual sign, 9th (vargottama) navamsa counted from its 5th: Virgo 29.8° -> Virgo.
        ("VEN", 179.768721619346, "Virgo"),
        # Dual sign, 9th navamsa, last sign of the zodiac: Pisces 29.8° -> Pisces.
        ("MAR", 359.783916443011, "Pisces"),
        # Movable sign, 1st navamsa of Aries really is Aries: a true 0-sign must still be allowed.
        ("SUN", 1.0, "Aries"),
    ],
)
def test_sign_by_modality_hand_worked(ak_key, ak_long, expected_sign):
    assert _karakamsa(ak_key, ak_long)["sign"]["fact_value_text"] == expected_sign


@pytest.mark.parametrize("sign_idx", range(12))
@pytest.mark.parametrize("navamsa0", range(9))
def test_all_108_navamsas_agree_with_classical_rule_and_ga_vargas(sign_idx, navamsa0):
    lon = sign_idx * 30.0 + (navamsa0 + 0.5) * (30.0 / 9.0)
    # Trikona-start: movable from itself, fixed from its 9th, dual from its 5th.
    start = (sign_idx + {0: 0, 1: 8, 2: 4}[sign_idx % 3]) % 12
    expected_idx = (start + navamsa0) % 12

    rows = _karakamsa("JUP", lon)
    assert rows["sign"]["fact_value_text"] == SIGNS[expected_idx]
    assert gvw._compute_d9_navamsa(lon) == expected_idx

    # Midpoint of a navamsa expands to 15° of the D9 sign, and the two facts name the same sign.
    d9_long = rows["longitude_d9_sidereal"]["fact_value_num"]
    assert d9_long == pytest.approx(expected_idx * 30.0 + 15.0, abs=1e-6)
    assert SIGNS[int(d9_long // 30)] == rows["sign"]["fact_value_text"]


@pytest.mark.parametrize("ak_long", [0.0001, 29.9999, 359.9999999, 359.99999999999994])
def test_longitude_stays_in_range_at_zodiac_edges(ak_long):
    rows = _karakamsa("SAT", ak_long)
    assert 0.0 <= rows["longitude_d9_sidereal"]["fact_value_num"] < 360.0
    assert rows["sign"]["fact_value_text"] in SIGNS
