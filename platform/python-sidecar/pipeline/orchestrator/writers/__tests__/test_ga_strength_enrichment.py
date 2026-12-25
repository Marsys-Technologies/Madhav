"""
test_ga_strength_enrichment.py — Tests for Amendment 1 per-varga strength enrichment.

Tests use no real DB — the conn is mocked to return canned rows.
"""
from __future__ import annotations

import sys
import os
from unittest.mock import MagicMock

# ---------------------------------------------------------------------------
# Path bootstrap: ensure python-sidecar is on sys.path for direct test runs.
# ---------------------------------------------------------------------------
_sidecar_root = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..")
)
if _sidecar_root not in sys.path:
    sys.path.insert(0, _sidecar_root)

import pytest

# ---------------------------------------------------------------------------
# We only test the three new Amendment-1 functions — no full orchestrator import.
# ---------------------------------------------------------------------------
from ga_writers.ga_strength_writer import (
    _derive_ashtakavarga_for_varga,
    _build_ashtakavarga_per_varga_rows,
    _build_kala_cheshta_floor_rows,
    _build_positional_components_per_varga_rows,
    SARVA_BINDU_TOTAL,
)

# ---------------------------------------------------------------------------
# Test fixtures / helpers
# ---------------------------------------------------------------------------

CHART_ID = "482012f1-710e-4a25-994a-93821f5871aa"
BUILD_ID = "test-build-001"
AYANAMSHA_ID = "LAHIRI"
COMPUTED_AT = "2026-06-17T00:00:00+00:00"
ENG_VER = "test-0.0.1"


def _grid_conn(lagna=0):
    from ga_writers.ga_vargas_writer import _build_ashtakavarga_rows

    planets = ["Sun", "Moon", "Mars", "Mercury", "Jupiter", "Venus", "Saturn", "Rahu", "Ketu"]
    data = {name: {"sign_idx": n} for n, name in enumerate(planets)}
    data["Lagna"] = {"sign_idx": lagna}
    cells = _build_ashtakavarga_rows(CHART_ID, AYANAMSHA_ID, BUILD_ID, 9, "D9", data)
    conn = MagicMock()
    conn.execute.return_value.fetchall.return_value = cells
    return conn


def _make_conn_with_dignity_rows(dignity_map: dict[str, str], varga: str = "D5") -> MagicMock:
    """
    Return a mock conn whose execute().fetchall() returns varga_dignity rows.
    dignity_map: {planet_code: dignity_string}
    """
    rows = []
    for planet_code, dignity in dignity_map.items():
        rows.append({
            "fact_subject": f"{varga}.{planet_code}",
            "fact_value_text": dignity,
        })
    cursor_mock = MagicMock()
    cursor_mock.fetchall.return_value = rows
    conn_mock = MagicMock()
    conn_mock.execute.return_value = cursor_mock
    return conn_mock


class TestDeriveAshtakavargaForVarga:
    @pytest.mark.parametrize("lagna", [0, 5])
    def test_projects_real_ga_vargas_grid_in_house_order(self, lagna):
        conn = _grid_conn(lagna)
        result = _derive_ashtakavarga_for_varga(conn, CHART_ID, AYANAMSHA_ID, "D9")
        assert sum(result["SARVA"]) == SARVA_BINDU_TOTAL == 337
        assert set(result) == {"Sun", "Moon", "Mars", "Mercury", "Jupiter", "Venus", "Saturn", "SARVA"}
        for cell in conn.execute.return_value.fetchall.return_value:
            house_index = (cell["sign_number"] - 1 - lagna) % 12
            assert result[cell["graha"]][house_index] == cell["fact_value_num"]
        sql, args = conn.execute.call_args.args
        assert "varga_ashtakavarga" in sql and args == (CHART_ID, AYANAMSHA_ID, "D9")

    @pytest.mark.parametrize("size", [0, 36])
    def test_incomplete_grid_halts_instead_of_silently_skipping(self, size):
        conn = _grid_conn()
        cursor = conn.execute.return_value
        cursor.fetchall.return_value = cursor.fetchall.return_value[:size]
        with pytest.raises(ValueError, match="Incomplete divisional bindus"):
            _derive_ashtakavarga_for_varga(conn, CHART_ID, AYANAMSHA_ID, "D9")


# ---------------------------------------------------------------------------
# Test 2: _build_ashtakavarga_per_varga_rows returns correct categories/keys
# ---------------------------------------------------------------------------

class TestBuildAshtakavargaPerVargaRows:
    def _get_rows(self, varga: str = "D9") -> list[dict]:
        conn = _grid_conn()
        bav = _derive_ashtakavarga_for_varga(conn, CHART_ID, AYANAMSHA_ID, varga)
        return _build_ashtakavarga_per_varga_rows(
            bav, varga, CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER
        )

    def test_contains_bindu_per_varga_rows_with_D9_key(self):
        rows = self._get_rows("D9")
        bindu_rows = [r for r in rows if r["fact_category"] == "ashtakavarga_bindu_per_varga"]
        assert len(bindu_rows) > 0, "Must have ashtakavarga_bindu_per_varga rows"
        # All bindu rows must have fact_key == "D9"
        for r in bindu_rows:
            assert r["fact_key"] == "D9", f"Expected fact_key=D9, got {r['fact_key']}"

    def test_pinda_sarva_rows_present(self):
        rows = self._get_rows("D9")
        pinda_rows = [r for r in rows if r["fact_category"] == "ashtakavarga_pinda_sarva_per_varga"]
        # 7 planets + SARVA = 8 pinda rows
        assert len(pinda_rows) == 8, f"Expected 8 pinda_sarva rows, got {len(pinda_rows)}"

    def test_all_rows_have_required_fields(self):
        rows = self._get_rows("D9")
        required_fields = {"chart_id", "build_id", "ayanamsha_id", "computed_at", "engine_version",
                           "fact_id", "fact_category", "fact_subject", "fact_key", "source_calculation",
                           "verification_pass_status"}
        for r in rows:
            missing = required_fields - r.keys()
            assert not missing, f"Row missing fields: {missing}"

    def test_row_chart_id_and_build_id_correct(self):
        rows = self._get_rows("D9")
        for r in rows:
            assert r["chart_id"] == CHART_ID
            assert r["build_id"] == BUILD_ID

    def test_bindu_rows_count(self):
        rows = self._get_rows("D9")
        # 8 planets (7+SARVA) × 12 houses = 96 bindu rows
        bindu_rows = [r for r in rows if r["fact_category"] == "ashtakavarga_bindu_per_varga"]
        assert len(bindu_rows) == 96, f"Expected 96 bindu rows, got {len(bindu_rows)}"


# ---------------------------------------------------------------------------
# Test 3 & 4: _build_kala_cheshta_floor_rows
# ---------------------------------------------------------------------------

class TestBuildKalaCheshtaFloorRows:
    FLOOR_VARGAS = ["D2", "D3", "D9"]  # subset for speed

    def _get_rows(self):
        return _build_kala_cheshta_floor_rows(
            CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER, self.FLOOR_VARGAS
        )

    def test_row_count_is_7_grahas_x_2_components_x_n_vargas(self):
        rows = self._get_rows()
        n_vargas = len(self.FLOOR_VARGAS)
        expected = 7 * 2 * n_vargas  # 7 grahas × 2 categories × n vargas
        assert len(rows) == expected, f"Expected {expected} rows, got {len(rows)}"

    def test_all_verification_status_floored(self):
        rows = self._get_rows()
        for r in rows:
            assert r["verification_pass_status"] == "floored", (
                f"Expected 'floored', got {r['verification_pass_status']}"
            )

    def test_fact_value_text_is_floor_message(self):
        rows = self._get_rows()
        expected_text = "floored: no_canonical_per_varga_method"
        for r in rows:
            assert r["fact_value_text"] == expected_text, (
                f"Expected '{expected_text}', got {r['fact_value_text']}"
            )

    def test_categories_are_kala_and_cheshta(self):
        rows = self._get_rows()
        cats = {r["fact_category"] for r in rows}
        assert "graha_kala_bala_per_varga" in cats
        assert "graha_cheshta_bala_per_varga" in cats

    def test_all_rows_have_chart_id_build_id_ayanamsha(self):
        rows = self._get_rows()
        for r in rows:
            assert r["chart_id"] == CHART_ID
            assert r["build_id"] == BUILD_ID
            assert r["ayanamsha_id"] == AYANAMSHA_ID
            assert r["computed_at"] == COMPUTED_AT
            assert r["engine_version"] == ENG_VER

    def test_fact_value_num_is_none_for_floor_rows(self):
        rows = self._get_rows()
        for r in rows:
            assert r["fact_value_num"] is None


# ---------------------------------------------------------------------------
# Test 5: _build_positional_components_per_varga_rows
# ---------------------------------------------------------------------------

class TestBuildPositionalComponentsPerVargaRows:
    GAP_VARGAS = ["D5", "D6"]

    def _make_multi_dignity_conn(self):
        """Mock conn that returns different dignity rows for each varga query."""
        dignity_map = {
            "SUN": "exalted", "MOON": "own_sign", "MAR": "friend",
            "MER": "neutral", "JUP": "enemy", "VEN": "debilitated", "SAT": "moolatrikona",
        }
        rows = []
        # We'll return the same dignity map for both vargas — that's fine for testing
        for planet_code, dignity in dignity_map.items():
            rows.append({
                "fact_subject": f"D5.{planet_code}",
                "fact_value_text": dignity,
            })
        cursor_mock = MagicMock()
        cursor_mock.fetchall.return_value = rows
        conn_mock = MagicMock()
        conn_mock.execute.return_value = cursor_mock
        return conn_mock

    def test_returns_sthana_rows_for_dignity_values(self):
        conn = self._make_multi_dignity_conn()
        rows = _build_positional_components_per_varga_rows(
            conn, CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER,
            self.GAP_VARGAS, "two_pass_verified",
        )
        sthana_rows = [r for r in rows if r["fact_category"] == "graha_sthana_bala_per_varga"]
        # 7 grahas × 2 vargas = 14 sthana rows
        assert len(sthana_rows) == 14, f"Expected 14 sthana rows, got {len(sthana_rows)}"

    def test_exalted_dignity_maps_to_3_rupa(self):
        conn = self._make_multi_dignity_conn()
        rows = _build_positional_components_per_varga_rows(
            conn, CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER,
            ["D5"], "two_pass_verified",
        )
        sun_sthana = [
            r for r in rows
            if r["fact_category"] == "graha_sthana_bala_per_varga"
            and r["fact_subject"] == "SUN"
        ]
        assert len(sun_sthana) == 1
        assert sun_sthana[0]["fact_value_num"] == 3.0, (
            f"Exalted should map to 3.0 rupa, got {sun_sthana[0]['fact_value_num']}"
        )

    def test_drik_rows_have_floored_text(self):
        conn = self._make_multi_dignity_conn()
        rows = _build_positional_components_per_varga_rows(
            conn, CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER,
            self.GAP_VARGAS, "two_pass_verified",
        )
        drik_rows = [r for r in rows if r["fact_category"] == "graha_drik_bala_per_varga"]
        assert len(drik_rows) == 14, f"Expected 14 drik rows, got {len(drik_rows)}"
        for r in drik_rows:
            assert r["fact_value_text"] == "floored: drik_requires_varga_aspect_geometry"
            assert r["verification_pass_status"] == "floored"

    def test_all_rows_have_required_metadata(self):
        conn = self._make_multi_dignity_conn()
        rows = _build_positional_components_per_varga_rows(
            conn, CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER,
            self.GAP_VARGAS, "two_pass_verified",
        )
        required = {"chart_id", "build_id", "ayanamsha_id", "computed_at", "engine_version",
                    "fact_id", "fact_category", "source_calculation", "verification_pass_status"}
        for r in rows:
            missing = required - r.keys()
            assert not missing, f"Row missing fields: {missing}"

    def test_moolatrikona_maps_to_2_rupa(self):
        conn = self._make_multi_dignity_conn()
        rows = _build_positional_components_per_varga_rows(
            conn, CHART_ID, BUILD_ID, AYANAMSHA_ID, COMPUTED_AT, ENG_VER,
            ["D5"], "two_pass_verified",
        )
        sat_sthana = [
            r for r in rows
            if r["fact_category"] == "graha_sthana_bala_per_varga"
            and r["fact_subject"] == "SAT"
        ]
        assert len(sat_sthana) == 1
        assert sat_sthana[0]["fact_value_num"] == 2.0, (
            f"Moolatrikona should map to 2.0 rupa, got {sat_sthana[0]['fact_value_num']}"
        )
