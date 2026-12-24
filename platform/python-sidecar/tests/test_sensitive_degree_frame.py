"""Kranti must use the chart's own instant and rotation, including nutation."""
import os

import pytest
import swisseph as swe

from ga_writers import ga_sensitive_degree_writer as writer
from panchang_engine.swiss_state import swiss_state_scope


@pytest.mark.parametrize("frame, mode", [
    ("true_chitra", swe.SIDM_TRUE_CITRA),
    ("surya_siddhanta_classical", swe.SIDM_SURYASIDDHANTA),
    ("lahiri_chitrapaksha", swe.SIDM_LAHIRI),
    ("krishnamurti", swe.SIDM_KRISHNAMURTI),
    ("raman", swe.SIDM_RAMAN),
])
@pytest.mark.parametrize("year", [1986, 2004])
def test_rotation_recovers_tropical_longitude(frame, mode, year, monkeypatch):
    path = os.getenv("MARSYS_TEST_SE1_DIR") or os.getenv("SE_EPHE_PATH")
    if not path:
        pytest.skip("requires Swiss .se1 files")
    monkeypatch.setenv("SE_EPHE_PATH", path)
    birth = {"datetime_iso": f"{year}-02-02T02:30:00", "tz_offset_hours": 5.5}
    offset = writer._ayanamsha_offset_deg(birth, frame)
    jd = swe.julday(year, 2, 1, 21.0)
    with swiss_state_scope():
        swe.set_sid_mode(mode)
        flags = swe.FLG_SWIEPH | swe.FLG_TRUEPOS
        for body in (swe.SUN, swe.MOON, swe.MEAN_NODE):
            sid = swe.calc_ut(jd, body, flags | swe.FLG_SIDEREAL)[0][0]
            tropical = swe.calc_ut(jd, body, flags)[0][0]
            assert (sid + offset) % 360 == pytest.approx(tropical, abs=1e-8)


def test_missing_instant_never_borrows_another_charts_offset():
    with pytest.raises((KeyError, ValueError)):
        writer._ayanamsha_offset_deg({}, "true_chitra")
