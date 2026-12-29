
from pathlib import Path
import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routers import btr
from services.ph_rectification.web import compare

RANGE = dict(kind="range", first="2001-02-03T09:50", last="2001-02-03T10:10",
             latitude=27.7, longitude=85.32, zone="Asia/Kathmandu", recording="reported")


@pytest.fixture
def ephemeris():
    path = os.environ.get("SE_EPHE_PATH")
    if not path:
        pytest.skip("SE_EPHE_PATH must point to the pinned Swiss files")
    return Path(path)


def client(monkeypatch):
    monkeypatch.setenv("PYTHON_SIDECAR_API_KEY", "fixture-key")
    app = FastAPI()
    app.include_router(btr.router)
    return TestClient(app)


def test_authenticated_comparison_is_repeatable_and_bounded(ephemeris, monkeypatch):
    http = client(monkeypatch)
    path = "/btr/v1/compare"
    headers = {"x-api-key": "fixture-key"}
    assert http.post(path, json=RANGE).status_code == 401
    assert http.post(path, content="x" * 3000, headers={**headers, 'content-type': 'application/json'}).status_code == 413
    reply = http.post(path, json=RANGE, headers=headers)
    assert reply.status_code == 200 and reply.headers["cache-control"] == "no-store"
    assert reply.content == http.post(path, json=RANGE, headers=headers).content
    result = reply.json()
    assert result["step_seconds"] == 60
    assert result["zone"] == RANGE["zone"]
    lahiri, kp = result["runs"]
    for run in (lahiri, kp):
        assert len(run["samples"]) == 21
        assert {sample["d1"] for sample in run["samples"]} == {12}
    assert lahiri["samples"][9]["d9"] == 10 and kp["samples"][9]["d9"] == 11
    assert lahiri["samples"][11]["d10"] == 3 and kp["samples"][11]["d10"] == 4
    assert set(lahiri["samples"][0]) == {"local", "d1", "d9", "d10"}


def test_unknown_recording_keeps_both_second_ranges(ephemeris, monkeypatch):
    http = client(monkeypatch)
    query = {k:v for k,v in RANGE.items() if k != "last"}
    query.update(kind="minute", first="2001-02-03T10:00", recording="unknown")
    result = http.post("/btr/v1/compare", json=query, headers={"x-api-key": "fixture-key"}).json()
    assert result["step_seconds"] == 1
    assert {run["recording"] for run in result["runs"]} == {"rounded", "truncated"}
    for run in result["runs"]:
        assert len(run["samples"]) == 60
        assert run["samples"][0]["local"][11:19] == ("09:59:30" if run["recording"] == "rounded" else "10:00:00")


def test_repeated_hour_and_gaps(ephemeris):
    base = dict(RANGE, latitude=40.7, longitude=-74, zone="America/New_York")
    result = compare(dict(base, first="2001-10-28T01:00", last="2001-10-28T01:02"), ephemeris)
    assert {(run["fold"], run["samples"][0]["local"][-6:]) for run in result["runs"]} == {(0, "-04:00"), (1, "-05:00")}
    with pytest.raises(ValueError, match="invalid_local_minute"):
        compare(dict(base, first="2001-04-01T01:59", last="2001-04-01T03:00"), ephemeris)
    with pytest.raises(ValueError, match="range_limit"):
        compare(dict(base, first="2001-10-28T00:00", last="2001-10-29T00:00"), ephemeris)


def test_midnight_range(ephemeris):
    result = compare(dict(RANGE, first="2001-02-03T23:59", last="2001-02-04T00:01"), ephemeris)
    assert result["runs"][0]["samples"][1]["local"] == "2001-02-04T00:00:00+05:45"
