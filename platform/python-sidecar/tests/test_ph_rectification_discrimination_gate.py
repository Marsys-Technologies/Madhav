"""ph_rectification: `load_bearing: true` on a fit that discriminates between nothing.

F3 (L4_W1_ANALYSIS_BATCH_D.md §ph_rectification / §N.8): `judgment_flags()`
(services.mimamsa.lel_calibration, shared with L5) computes `load_bearing` as a pure
function of event_count -- true iff calibration_state == 'calibrated'. That is a
statement about DATA AVAILABILITY (enough recorded life events). It says nothing
about DISCRIMINATION (did the fit actually distinguish between candidate offsets),
which only exists once `win_margin` is computed downstream. Measured live: 95/95
scored rows on the canonical chart have win_margin=0 with load_bearing=true.

_apply_discrimination_gate() closes that gap at the writer's own call site --
deliberately NOT inside the shared lel_calibration module, whose own docstring
forbids reshaping judgment_flags() without a coordinated migration.
"""
from __future__ import annotations

from pipeline.orchestrator.writers.ph_rectification import _apply_discrimination_gate


def _calibrated_flags() -> dict:
    return {
        "calibration": "calibrated",
        "calibration_state": "calibrated",
        "rectification_basis": "lel_fit",
        "lel_event_count": 40,
        "load_bearing": True,
    }


def _structural_flags() -> dict:
    return {
        "calibration": "structural",
        "calibration_state": "structural",
        "rectification_basis": "structural_no_lel",
        "lel_event_count": 0,
        "load_bearing": False,
    }


def test_even_positive_or_invalid_margins_cannot_enable_legacy_method():
    for flags in (_calibrated_flags(), _structural_flags()):
        original = flags.copy()
        for margin in (0, None, 0.001, 0.12, float("nan")):
            gated = _apply_discrimination_gate(flags, margin)
            assert gated["load_bearing"] is False
            assert "win_margin" in gated["load_bearing_note"]
            assert flags == original
