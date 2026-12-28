
"""Bounded, comparison-only worker for the BTR web service."""
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import sys
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import precision, sensitivity

CLOCKS = [{"mode": mode, "year": 365.25} for mode in ("lahiri", "kp")]


def minute(value):
    if not isinstance(value, str):
        raise ValueError("invalid_clock")
    label = datetime.fromisoformat(value)
    if label.tzinfo or label.isoformat(timespec="minutes") != value:
        raise ValueError("invalid_clock")
    if not 1800 <= label.year < 2400:
        raise ValueError("unsupported_year")
    return label


def compare(request, path):
    precision.fields(request, ("kind", "first", "zone", "latitude", "longitude", "recording"), ("last",))
    if not all(isinstance(request[k], str) for k in ("kind", "zone", "recording")):
        raise ValueError("invalid_input")
    lat, lon = request["latitude"], request["longitude"]
    if not (precision.number(lat) and precision.number(lon) and -90 < lat < 90 and -180 <= lon <= 180):
        raise ValueError("invalid_coordinates")
    zone = ZoneInfo(request["zone"])
    first = minute(request["first"])
    place = {k: request[k] for k in ("zone", "latitude", "longitude")}
    base = dict(place, precision_km=0, recording=request["recording"])
    if request["kind"] == "range":
        if request["recording"] != "reported":
            raise ValueError("invalid_recording")
        last = minute(request.get("last"))
        count = (last - first) // timedelta(minutes=1) + 1
        if not 2 <= count <= 181:
            raise ValueError("range_limit")
        for i in range(count):
            try:
                sensitivity.instants(first + timedelta(minutes=i), zone)
            except ValueError as exc:
                raise ValueError("invalid_local_minute") from exc
        result = sensitivity.report(dict(base, settings=CLOCKS,
                                         spans=[dict(start=request["first"], minutes=count)]), path)
        pins = result["settings"]
    elif request["kind"] == "minute" and "last" not in request:
        source = dict(id="user-input", revision="1", sha256=sensitivity.digest(request))
        result = precision.report(dict(base, source=source, label=request["first"],
                                       resolution_seconds=60,
                                       settings=[dict(s, scale="utc_proxy") for s in CLOCKS]), path)
        pins = result["pins"]
    else:
        raise ValueError("invalid_input")
    runs = []
    for run in result["runs"]:
        samples = []
        for row in run["samples"]:
            instant = datetime.fromisoformat(row["utc"])
            local = instant.astimezone(zone)
            samples.append(dict(local=local.isoformat(timespec="seconds"), d1=int(row["states"]["D1"]),
                                d9=int(row["states"]["D9"]), d10=int(row["states"]["D10"])))
        runs.append(dict(mode=run.get("clock", run)["mode"], fold=run["fold"],
                         recording=run.get("recording", "reported"), samples=samples))
    return dict(version=1, status="sampled", step_seconds=result["step_seconds"],
                zone=request["zone"], runs=runs, digest=result["digest"],
                provenance=dict(engine=pins["engine"], binding=str(pins["binding"]), files=pins["files"],
                                zone_digest=pins["zones"][request["zone"]],
                                implementation=pins.get("precision", pins["screen"]), day_count=365.25))


def main():
    try:
        request = json.load(sys.stdin, object_pairs_hook=precision._object)
        output = compare(request, Path(os.environ["SE_EPHE_PATH"]))
    except ZoneInfoNotFoundError:
        output = dict(status="unavailable", reason="invalid_zone")
    except (ValueError, TypeError, KeyError, OSError, OverflowError) as exc:
        allowed = {"invalid_clock", "invalid_input", "invalid_coordinates", "invalid_recording",
                   "invalid_local_minute", "unsupported_year", "range_limit",
                   "nonexistent_civil_second", "ambiguous_civil_midnight", "unsupported_historical_offset"}
        output = dict(status="unavailable", reason=str(exc) if str(exc) in allowed else "calculation_unavailable")
    json.dump(output, sys.stdout, separators=(",", ":"), allow_nan=False)


if __name__ == "__main__":
    main()
