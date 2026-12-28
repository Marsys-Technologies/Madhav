"""Second-resolution, offline sensitivity. One JSON request per fresh process."""
import argparse
from datetime import date, datetime, time, timedelta, timezone
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import sys
from zoneinfo import ZoneInfoNotFoundError

from panchang_engine.swiss_state import serialized_swiss_state

from .clock import Candidate, LORDS, Positions, utc_day, vimshottari
from .sensitivity import _pins, _sample, _zone, digest

SECOND = timedelta(seconds=1)
UTC = timezone.utc
LEVELS = ("MD", "AD", "PD")
VERSION = "sensitivity.v3"
CONVENTION = "geocentric_true_mean_nodes_v1"
RULE = "full_parent_proportional_120_v1"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def fields(row, required, optional=()):
    require(isinstance(row, dict) and set(required) <= row.keys()
            and not row.keys() - set(required) - set(optional), "unexpected_or_missing_fields")


def number(x):
    return type(x) in (float, int) and math.isfinite(x)


def provenance(source):
    fields(source, ("id", "revision", "sha256"))
    require(all(isinstance(source[k], str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", source[k])
                for k in ("id", "revision")), "invalid_source_reference")
    require(isinstance(source["sha256"], str) and re.fullmatch("[a-f0-9]{64}", source["sha256"]),
            "invalid_source_digest")


@serialized_swiss_state
def configure(request, path):
    import swisseph as swe
    provenance(request["source"])
    lat, lon = request["latitude"], request["longitude"]
    require(number(lat) and -90 < lat < 90 and number(lon) and -180 <= lon <= 180,
            "invalid_coordinates")
    require(number(request["precision_km"]) and request["precision_km"] >= 0, "invalid_precision")
    pins = _pins(path, {})
    pins["precision"] = sha256(Path(__file__).read_bytes()).hexdigest()
    pins["swiss_binary"] = sha256(Path(swe.get_library_path()).read_bytes()).hexdigest()
    pins["reference"] = CONVENTION
    pins["period_rule"] = RULE
    pins["source_digest_verification"] = "custodian_supplied"
    # An optional external leap-second table would change UTC conversion.
    require(not (path / "seleapsec.txt").exists(), "unpinned_leap_table")
    require(not any((path / name).exists() for name in ("swe_deltat.txt", "sedeltat.txt")),
            "unpinned_delta_t")
    swe.set_ephe_path(str(path))
    return pins


def convention(setting):
    fields(setting, ("scale", "mode", "year"))
    require(setting["scale"] in ("utc_proxy", "swiss_ut1")
            and setting["mode"] in ("lahiri", "kp")
            and setting["year"] in (365.25, 365.25636), "unsupported_clock")


@serialized_swiss_state
def day(instant, scale):
    """UTC-proxy reproduces v1/v2. Swiss UT1 is the binding's model, not measured DUT1."""
    import swisseph as swe
    proxy = utc_day(instant)
    if scale == "utc_proxy":
        return proxy
    require(scale == "swiss_ut1" and instant.year >= 1972, "unsupported_ut1_epoch")
    return swe.utc_to_jd(instant.year, instant.month, instant.day, instant.hour, instant.minute,
                         instant.second + instant.microsecond / 1e6, swe.GREG_CAL)[1]


def alternatives(local, zone):
    require(local.tzinfo is None and not local.microsecond, "whole_civil_seconds_required")
    values = set()
    for fold in (0, 1):
        utc = local.replace(tzinfo=zone, fold=fold).astimezone(UTC)
        if utc.astimezone(zone).replace(tzinfo=None) == local:
            values.add(utc)
    require(values, "nonexistent_civil_second")
    return sorted(values)


def midnight(d, zone):
    values = alternatives(datetime.combine(d, time.min), zone)
    require(len(values) == 1, "ambiguous_midnight")
    return values[0]


def window(bounds, pins, scale):
    if bounds is None:
        return None
    fields(bounds, ("first", "last", "zone"))
    zone = _zone(bounds["zone"], pins["zones"])
    first, last = date.fromisoformat(bounds["first"]), date.fromisoformat(bounds["last"])
    require(first <= last, "reversed_window")
    return (day(midnight(first, zone), scale), day(midnight(last + timedelta(days=1), zone), scale))


def support(label, recording, zone, resolution):
    """Nearest labels use ties toward the later minute. Each valid fold is a scenario."""
    require(isinstance(label, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?", label),
            "missing_civil_clock")
    local = datetime.fromisoformat(label)
    require(type(resolution) is int and resolution in (1, 60, 300, 600, 900, 1800, 3600),
            "unsupported_resolution")
    if recording == "exact":
        require(resolution == 1 and len(label) == 19, "explicit_exact_second_required")
    else:
        require(recording in ("rounded", "truncated", "unknown") and resolution > 1
                and (local.minute * 60 + local.second) % resolution == 0, "invalid_recording_label")
    for process in (("truncated", "rounded") if recording == "unknown" else (recording,)):
        start = local - (resolution // 2 if process == "rounded" else 0) * SECOND
        options = [alternatives(start + i * SECOND, zone) for i in range(resolution)]
        for fold in range(max(map(len, options))):
            times = [x[min(fold, len(x)-1)] for x in options]
            require(all(a < b for a, b in zip(times, times[1:])), "overlapping_support")
            yield process, fold, times


@serialized_swiss_state
def cast(instant, request, setting, pins):
    """Same settings as the frozen clock, with explicit time scale and second."""
    import swisseph as swe
    swe.set_sid_mode(swe.SIDM_LAHIRI if setting["mode"] == "lahiri" else swe.SIDM_KRISHNAMURTI)
    jd = day(instant, setting["scale"])
    lat, lon = request["latitude"], request["longitude"]
    asc = swe.houses_ex(jd, lat, lon, b"P", pins["houses_flags"])[1][0]
    eps = math.radians(swe.calc_ut(jd, swe.ECL_NUT)[0][0])
    theta = math.radians(swe.sidtime(jd) * 15 + lon)
    horizon = math.degrees(math.atan2(-math.cos(theta),
        math.sin(eps)*math.tan(math.radians(lat)) + math.cos(eps)*math.sin(theta))) + 180
    require(abs(math.remainder(horizon - swe.get_ayanamsa_ex_ut(jd, 2)[1] - asc, 360)) < 1e-7,
            "horizon_discrepancy")
    requested = pins["planet_flags_requested"]
    ayan = swe.get_ayanamsa_ut(jd)
    angles = {}
    for name, body in zip(LORDS[1:], (swe.VENUS, swe.SUN, swe.MOON, swe.MARS, swe.MEAN_NODE,
                                      swe.JUPITER, swe.SATURN, swe.MERCURY)):
        x, flags = swe.calc_ut(jd, body, requested)
        require(flags == 67410, "unexpected_ephemeris_flags")
        tropical, _ = swe.calc_ut(jd, body, requested - swe.FLG_SIDEREAL)
        require(abs(math.remainder(tropical[0] - ayan - x[0], 360)) < 1e-7, "longitude_discrepancy")
        pins.setdefault("planet_flags_returned", {})[name] = flags
        angles[name] = x[0]
    angles["ketu"] = (angles["rahu"] + 180) % 360
    positions = Positions(asc, tuple(angles[lord] for lord in LORDS))
    return jd, Candidate(instant, positions, vimshottari(angles["moon"], jd, setting["year"]))


def sample(instant, request, setting, pins, bounds):
    jd, candidate = cast(instant, request, setting, pins)
    result = _sample(candidate, None)
    result.update(jd=jd, ut_minus_proxy_seconds=(jd - utc_day(instant))*86400,
                  balance_days=candidate.periods[0].edges[1] - jd)
    if bounds:
        require(bounds[0] >= jd, "window_precedes_birth")
        for name, periods in zip(LEVELS, candidate.periods):
            shares = {}
            for lord, value in periods.overlaps(*bounds):
                shares[lord] = shares.get(lord, 0.0) + value
            require(abs(math.fsum(shares.values())-1) < 1e-9, "incomplete_coverage")
            result["states"][name] = "+".join(sorted(shares))
            result["window_duration_shares"][name] = shares
    return result


def summarize(samples, times):
    features = {}
    for feature in samples[0]["states"]:
        runs, brackets, ranges = [], [], {}
        for i, row in enumerate(samples):
            state = row["states"][feature]
            adjacent = i and times[i] - times[i-1] == SECOND
            if not adjacent or runs[-1]["state"] != state:
                if adjacent:
                    brackets.append([samples[i-1]["utc"], row["utc"]])
                runs.append({"state": state, "first": row["utc"]})
            runs[-1]["last"] = row["utc"]
        if feature in LEVELS:
            shares = [s["window_duration_shares"][feature] for s in samples]
            for lord in sorted(set().union(*shares)):
                values = [s.get(lord, 0) for s in shares]
                ranges[lord] = [min(values), max(values)]
        features[feature] = {"runs": runs, "change_brackets": brackets,
                             "duration_share_ranges": ranges}
    return features


@serialized_swiss_state
def report(request, path):
    """Screen civil second labels from JSON stdin. See CLOCKS.md for the input contract."""
    fields(request, ("source", "latitude", "longitude", "precision_km", "zone", "label",
                     "recording", "resolution_seconds", "settings"), ("window",))
    settings = request["settings"]
    require(isinstance(settings, list) and 1 <= len(settings) <= 8, "invalid_settings")
    for setting in settings:
        convention(setting)
    require(len({digest(s) for s in settings}) == len(settings), "duplicate_setting")
    pins = configure(request, path)
    zone = _zone(request["zone"], pins["zones"])
    runs = []
    budget = 0
    for process, fold, times in support(request["label"], request["recording"], zone,
                                        request["resolution_seconds"]):
        budget += len(times) * len(settings)
        require(budget <= 14400, "split_large_scenarios")
        for setting in settings:
            bounds = window(request.get("window"), pins, setting["scale"])
            samples = [sample(t, request, setting, pins, bounds) for t in times]
            runs.append({"recording": process, "fold": fold, "clock": setting, "window_jd": bounds,
                         "features": summarize(samples, times), "samples": samples})
    # Keep disagreements visible even if individual scenarios are constant.
    summary = {}
    for key in runs[0]["features"]:
        states = sorted({s["states"][key] for r in runs for s in r["samples"]})
        changing_duration = False
        if key in LEVELS:
            windows = [s["window_duration_shares"][key] for r in runs for s in r["samples"]]
            changing_duration = any(max(w.get(lord, 0) for w in windows) -
                                    min(w.get(lord, 0) for w in windows) > 1e-9
                                    for lord in set().union(*windows))
        summary[key] = {"sampled_states": states, "duration_changes": changing_duration,
                        "status": "unresolved" if len(states) > 1 or changing_duration else "sampled"}
    return {"schema": VERSION, "step_seconds": 1, "continuous_coverage": False,
            "scope": "integer_second_labels_at_fixed_coordinates", "probabilities_assigned": False,
            "next_evidence": ("verify_recording_process" if request["recording"] == "unknown" else
                              "resolve_zone_fold" if any(r["fold"] for r in runs) else
                              "review_clock_conventions" if len(settings) > 1 else
                              "inspect_unresolved_features" if any(
                                  v["status"] == "unresolved" for v in summary.values()) else
                              "sampled_only"),
            "status": "unresolved" if any(v["status"] == "unresolved" for v in summary.values()) else "sampled",
            "inference": "withheld", "birth_time_estimated": False, "summary": summary,
            "pins": pins, "request": request, "digest": digest([request, pins]), "runs": runs}


def _object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate_json_key")
    return obj


def cli(function):
    import swisseph as swe
    parser = argparse.ArgumentParser(description=function.__doc__)
    parser.add_argument("--ephemeris", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = function(json.load(sys.stdin, object_pairs_hook=_object), args.ephemeris)
        text = json.dumps(result, sort_keys=True, allow_nan=False)
    except (ValueError, TypeError, KeyError, OSError, OverflowError, AttributeError, ZoneInfoNotFoundError,
            swe.Error) as exc:
        reason = str(exc) if type(exc) is ValueError and re.fullmatch("[a-z_]+", str(exc)) else "invalid_or_unavailable_input"
        print(json.dumps({"status": "unavailable", "reason": reason, "inference": "withheld",
                          "birth_time_estimated": False}))
        return 2
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(cli(report))
