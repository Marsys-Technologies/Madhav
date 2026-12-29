"""Outcome-free sampled sensitivity. Run one request per fresh Python process."""
import argparse
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import sys
from zoneinfo import TZPATH, ZoneInfo, ZoneInfoNotFoundError

from panchang_engine.swiss_state import serialized_swiss_state

from .clock import LORDS, cast_grid, utc_day

MINUTE = timedelta(minutes=1)
FILES = {
    "semo_18.se1": "1ca07bd67c24374d77226180c20a4f9996cba013697894810518e7eb582ca4f7",
    "sepl_18.se1": "ca1393ceab3a44fbc895887cf789c68819ae6a1cbc9b22225872dbe4ccd99a66",
}


def normalize(values):
    if len(values) < 2 or not all(math.isfinite(v) and v >= 0 for v in values):
        raise ValueError("Need finite nonnegative weights")
    total = math.fsum(values)
    if total <= 0:
        raise ValueError("Missing prior support")
    return tuple(v / total for v in values)


def digest(data):
    return sha256(json.dumps(data, sort_keys=True, allow_nan=False,
                             separators=(",", ":")).encode()).hexdigest()


def _zone(key, pins):
    if not isinstance(key, str):
        raise ValueError("Invalid zone")
    zone = ZoneInfo.no_cache(key)
    path = next((Path(d) / key for d in TZPATH if (Path(d) / key).is_file()), None)
    if path is None:
        raise ValueError("Missing zone data")
    pins[key] = sha256(path.read_bytes()).hexdigest()
    return zone


def instants(local, zone):
    if local.tzinfo or local.second or local.microsecond:
        raise ValueError("Expected a civil minute")
    result = set()
    for fold in (0, 1):
        utc = local.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc)
        if utc.astimezone(zone).replace(tzinfo=None) == local:
            if utc.second:
                raise ValueError("Historical offset outside minute resolution")
            result.add(utc)
    if not result:
        raise ValueError("Nonexistent civil minute")
    return sorted(result)


def scenarios(spans, zone):
    """Keep folds separate. A span may carry a justified total prior mass."""
    if not isinstance(spans, list) or not 1 <= len(spans) <= 1440:
        raise ValueError("Missing support")
    labels = {}
    for span in spans:
        if set(span) not in ({"start", "minutes"}, {"start", "minutes", "mass"}):
            raise ValueError("Unexpected support fields")
        start = datetime.fromisoformat(span["start"])
        n = span["minutes"]
        if type(n) is not int or not 1 <= n <= 1440 - len(labels):
            raise ValueError("Invalid grid size")
        mass = span.get("mass")
        if "mass" in span and (type(mass) not in (float, int) or not math.isfinite(mass) or mass < 0):
            raise ValueError("Invalid prior")
        for i in range(n):
            t = start + MINUTE * i
            if t in labels:
                raise ValueError("Overlapping civil supports")
            labels[t] = (instants(t, zone), None if mass is None else mass / n)
    if len(labels) < 2 or len({v is None for _, v in labels.values()}) != 1:
        raise ValueError("Need two labels and consistent prior metadata")
    # Multiple repeated hours on different dates admit independent fold choices.
    # The two-scenario representation is only valid for one repeated interval.
    repeated = [t for t, (choices, _) in labels.items() if len(choices) > 1]
    if repeated and max(repeated) - min(repeated) >= timedelta(days=1):
        raise ValueError("Split independent repeated hours into separate requests")
    for fold in range(max(len(times) for times, _ in labels.values())):
        pairs = sorted((times[min(fold, len(times)-1)], w) for times, w in labels.values())
        times, weights = zip(*pairs)
        if len(set(times)) != len(times):
            raise ValueError("Overlapping UTC support")
        yield times, None if weights[0] is None else normalize(weights)


def _window(window, pins):
    if window is None:
        return None
    if set(window) != {"first", "last", "zone"}:
        raise ValueError("Expected a dated civil window")
    zone = _zone(window["zone"], pins)
    first, last = [date.fromisoformat(window[k]) for k in ("first", "last")]
    if first > last:
        raise ValueError("Reversed dates")
    bounds = [instants(datetime.combine(d, datetime.min.time()), zone)
              for d in (first, last + timedelta(days=1))]
    if any(len(b) != 1 for b in bounds):
        raise ValueError("Ambiguous civil midnight")
    return tuple(utc_day(b[0]) for b in bounds)


def _pins(path, zones):
    import swisseph as swe

    if os.getenv("SE_EPHE_PATH") and Path(os.environ["SE_EPHE_PATH"]).resolve() != path.resolve():
        raise ValueError("Conflicting ephemeris paths")
    if any(sha256((path / file).read_bytes()).hexdigest() != pin for file, pin in FILES.items()):
        raise ValueError("Unverified Swiss files")
    if swe.version != "2.10.03":
        raise ValueError("Unverified engine")
    return {"engine": swe.version, "binding": swe.__version__, "files": FILES, "zones": zones,
            "reference": "geocentric, mean nodes, whole sign", "houses_flags": 66450,
            "planet_flags_requested": 66386,
            "screen": sha256(Path(__file__).read_bytes()).hexdigest(),
            "clock": sha256(Path(__file__).with_name("clock.py").read_bytes()).hexdigest()}


@serialized_swiss_state
def _grid(times, lat, lon, path, mode, year, pins):
    """Recheck actual flags and non-sidereal positions for every supported sample."""
    import swisseph as swe

    bodies = [swe.MEAN_NODE, swe.VENUS, swe.SUN, swe.MOON, swe.MARS,
              swe.MEAN_NODE, swe.JUPITER, swe.SATURN, swe.MERCURY]
    candidates = []
    i = 0
    while i < len(times):
        j = i + 1
        while j < len(times) and times[j] == times[j-1] + MINUTE:
            j += 1
        # An isolated label needs a second point for the frozen grid API.
        # The padding is never part of the modeled support.
        group = cast_grid(times[i], max(2, j-i), lat, lon, path, mode=mode, year=year)
        swe.set_sid_mode(swe.SIDM_LAHIRI if mode == "lahiri" else swe.SIDM_KRISHNAMURTI)
        for c in group[:j-i]:
            jd = utc_day(c.time)
            # Independent eastern-horizon equation. Restrict to the supported
            # Placidus latitude range and preserve the panel's nutation convention.
            eps = math.radians(swe.calc_ut(jd, swe.ECL_NUT)[0][0])
            theta = math.radians(swe.sidtime(jd) * 15 + lon)
            tropical = math.degrees(math.atan2(-math.cos(theta),
                math.sin(eps) * math.tan(math.radians(lat)) + math.cos(eps) * math.sin(theta))) + 180
            check_asc = tropical - swe.get_ayanamsa_ex_ut(jd, swe.FLG_SWIEPH)[1]
            if abs(math.remainder(check_asc - c.positions.asc, 360)) > 1e-7:
                raise ValueError("Ascendant cross-check failed")
            ayan = swe.get_ayanamsa_ut(jd)
            flags = {}
            for lord, body in zip(LORDS, bodies):
                _, flags[lord] = swe.calc_ut(jd, body, pins["planet_flags_requested"])
                if flags[lord] != 67410:
                    raise ValueError("Unexpected Swiss flags")
                x, _ = swe.calc_ut(jd, body, pins["planet_flags_requested"] - swe.FLG_SIDEREAL)
                check = x[0] - ayan + (180 if lord == "ketu" else 0)
                if abs(math.remainder(check - c.positions.lon(lord), 360)) > 1e-7:
                    raise ValueError("Longitude cross-check failed")
            pins["planet_flags_returned"] = flags
            candidates.append(c)
        i = j
    return candidates


def _sample(c, window):
    pos = c.positions
    states = dict(zip(("D1", "D9", "D10"), map(str, pos.rising_signs())))
    states["route"] = "+".join(sorted(pos.career_route()))
    for h in range(1, 13):
        for lord in pos.occupants(h):
            states["house_" + lord] = str(h)
    shares = {}
    if window:
        if window[0] < utc_day(c.time):
            raise ValueError("Window precedes birth")
        for label, periods in zip(("MD", "AD", "PD"), c.periods):
            totals = defaultdict(float)
            for lord, fraction in periods.overlaps(*window):
                totals[lord] += fraction
            states[label] = "+".join(sorted(totals))
            shares[label] = dict(totals)
    return {"utc": c.time.isoformat(), "asc": pos.asc, "longitudes": dict(zip(LORDS, pos.longitudes)),
            "balance_days": c.periods[0].edges[1] - utc_day(c.time),
            "states": states, "window_duration_shares": shares}


def _summarize(times, weights, samples):
    features = {}
    for key in samples[0]["states"]:
        runs, transitions = [], []
        mass = defaultdict(float)
        for i, sample in enumerate(samples):
            state = sample["states"][key]
            continuous = i > 0 and times[i] - times[i-1] == MINUTE
            if not continuous or runs[-1]["state"] != state:
                if continuous:
                    transitions.append([samples[i-1]["utc"], sample["utc"]])
                runs.append({"state": state, "first": sample["utc"]})
            runs[-1]["last"] = sample["utc"]
            if weights is not None:
                mass[state] += weights[i]
        features[key] = {"sample_runs": runs, "change_brackets": transitions,
                         "first_change": transitions[0] if transitions else None,
                         "distinct_states": len({r["state"] for r in runs}),
                         "prior_share": dict(mass) if weights is not None else None}
    return features


def report(request, path):
    required = {"spans", "zone", "latitude", "longitude", "recording", "precision_km"}
    if not required <= request.keys() or request.keys() - required - {"window", "settings"}:
        raise ValueError("Unexpected or missing fields")
    if request["recording"] not in ("rounded", "truncated", "reported", "unknown"):
        raise ValueError("Unknown recording process")
    if any(type(request[k]) not in (float, int) or not math.isfinite(request[k])
           for k in ("latitude", "longitude", "precision_km")) or request["precision_km"] < 0:
        raise ValueError("Invalid location")
    zones = {}
    zone = _zone(request["zone"], zones)
    window = _window(request.get("window"), zones)
    settings = request.get("settings", [{"mode": "lahiri", "year": 365.25}])
    if not isinstance(settings, list) or not 1 <= len(settings) <= 4 or any(
            set(s) != {"mode", "year"} or s["mode"] not in ("lahiri", "kp")
            or s["year"] not in (365.25, 365.25636) for s in settings):
        raise ValueError("Invalid settings")
    pins = _pins(path, zones)
    runs = []
    for fold, (times, weights) in enumerate(scenarios(request["spans"], zone)):
        for setting in settings:
            grid = _grid(times, request["latitude"], request["longitude"], path, **setting, pins=pins)
            samples = [_sample(c, window) for c in grid]
            runs.append({"fold": fold, **setting, "prior": weights, "samples": samples,
                         "features": _summarize(times, weights, samples)})
    changing = set()
    dependent = set()
    for key in runs[0]["features"]:
        if any(r["features"][key]["distinct_states"] > 1 for r in runs):
            changing.add(key)
        for fold in {r["fold"] for r in runs}:
            sequences = {tuple(sample["states"][key] for sample in r["samples"])
                         for r in runs if r["fold"] == fold}
            if len(sequences) > 1:
                dependent.add(key)
    fold_dependent = sorted(key for key in runs[0]["features"] if any(
        [x["states"][key] for x in r["samples"]] != [x["states"][key] for x in other["samples"]]
        for r in runs for other in runs if r["fold"] != other["fold"]
        and (r["mode"], r["year"]) == (other["mode"], other["year"])))
    summary = {"changes_within_support": sorted(changing),
               "changes_between_settings": sorted(dependent), "changes_between_folds": fold_dependent,
               "next_evidence": ("Obtain the recorded UTC offset or fold." if fold_dependent else
                    "Check a narrower source interval against the change brackets." if changing else
                    "No finer record needed for these sampled states under each setting."),
               "checks": ["horizon_equation", "tropical_minus_ayanamsha", "pinned_files", "returned_flags"]}
    return {"schema": "sensitivity.v2", "summary": summary, "status": "sampled", "step_seconds": 60,
            "birth_time_estimated": False, "location": "fixed at supplied coordinates",
            "request": request, "settings": pins, "digest": digest([request, pins]),
            "window_jd": window, "runs": runs}


def main():
    import swisseph as swe
    parser = argparse.ArgumentParser()
    parser.add_argument("--ephemeris", required=True, type=Path)
    args = parser.parse_args()
    try:
        request = json.load(sys.stdin)
        if isinstance(request, dict) and not request.get("spans"):
            print(json.dumps({"status": "insufficient_clock_information", "birth_time_estimated": False}))
            return 2
        result = report(request, args.ephemeris)
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, OSError,
            ZoneInfoNotFoundError, swe.Error) as error:
        print(json.dumps({"status": "unavailable", "unknown": "entire_support", "reason": str(error) if type(error) is ValueError
                          else type(error).__name__, "birth_time_estimated": False}))
        return 2
    print(json.dumps(result, sort_keys=True, allow_nan=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
