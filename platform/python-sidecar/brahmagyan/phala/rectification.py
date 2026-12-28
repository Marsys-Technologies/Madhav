"""Retired PH-4-3 prototype. The orchestrator owns structural scans."""


def rectification(chart_id: str, **kwargs) -> dict:
    return {"chart_id": chart_id, "status": "unavailable", "load_bearing": False,
            "reason": "retired_method", "best_candidate_time": None, "confidence": None}


def _retired(*args, **kwargs):
    raise RuntimeError("Retired PH-4-3 method. No rating, seeding or acceptance gate.")


seed_phala_rectification = run_rectification = run_acceptance_gate = _retired

if __name__ == "__main__":
    raise SystemExit("Retired PH-4-3 method. No changes made.")
