"""Check D9 consumers independently of the sensitive-point projection."""
import pytest

from ga_writers import ga_sensitive_writer as writer
from ga_writers.ga_vargas_writer import _compute_d9_navamsa


@pytest.mark.parametrize("part", range(108))
def test_every_navamsa_matches_divisional_writer(part):
    longitude = (part + 0.5) * 30 / 9
    index = _compute_d9_navamsa(longitude)
    assert writer._d9_sign(longitude) == writer.SIGNS[index]
    assert writer._is_vargottama(longitude) == (part // 9 == index)


@pytest.mark.parametrize("longitude, sign", [
    (-1, "Pisces"), (0, "Aries"), (30 / 9, "Taurus"),
    (30, "Capricorn"), (60, "Libra"), (360, "Aries"), (361, "Aries"),
])
def test_sign_boundaries_and_wrap(longitude, sign):
    assert writer._d9_sign(longitude) == sign


def test_one_projection_drives_karakamsa_swamsa_padas_and_tajik():
    # Moon at 27.25 degrees of Aquarius projects to Gemini 5.25.
    args = ({"MOON": 327.25, "SUN": 35, "LAGNA": 45}, "chart", "frame", "build", "test")
    karaka = {r["fact_key"]: r for r in writer._build_karakamsa_rows(*args)}
    assert karaka["sign"]["fact_value_text"] == "Gemini"
    assert karaka["longitude_d9_sidereal"]["fact_value_num"] == pytest.approx(65.25)
    houses = {r["fact_subject"]: r["fact_value_text"]
              for r in writer._build_swamsa_rows(*args) if r["fact_key"] == "sign"}
    assert houses == {f"SWAMSA_HOUSE_{n+1}": writer.SIGNS[(n+2) % 12] for n in range(12)}
    padas = {r["fact_subject"]: (r["fact_value_text"], r["vargottama_flag_at_point"])
             for r in writer._build_nakshatra_pada_sensitive_rows(*args)
             if r["fact_key"] == "navamsha_sign"}
    assert padas == {"LAGNA_PADA": ("Taurus", True), "SUN_PADA": ("Aquarius", False),
                     "MOON_PADA": ("Gemini", False), "AK_PADA": ("Gemini", False)}
    tajik = {r["fact_key"]: r for r in writer._build_tajik_vargottama_rows(*args)}
    assert tajik["is_vargottama"]["fact_value_text"] == "true"
    assert all(r["vargottama_flag_at_point"] for r in tajik.values())
