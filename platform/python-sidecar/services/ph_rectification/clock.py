"""Candidate-specific arithmetic for offline BTR. Never read the recorded chart.

Use the Swiss adapter only in a dedicated process. Swiss settings are mutable.
No global settings are changed on import.
"""
from bisect import bisect_right
from dataclasses import dataclass
from datetime import datetime, timedelta
from math import isfinite
from pathlib import Path

from panchang_engine.swiss_state import serialized_swiss_state

LORDS = ("ketu", "venus", "sun", "moon", "mars", "rahu", "jupiter", "saturn", "mercury")
YEARS = dict(zip(LORDS, (7, 20, 6, 10, 7, 18, 16, 19, 17)))
RULERS = "mars venus mercury moon sun mercury venus mars jupiter saturn saturn jupiter".split()


def utc_day(time: datetime) -> float:
    if time.utcoffset() != timedelta(0):
        raise ValueError("Supply an unambiguous UTC instant")
    return time.timestamp() / 86400 + 2440587.5


@dataclass(frozen=True)
class Periods:
    edges: tuple[float, ...]
    lords: tuple[str, ...]

    def overlaps(self, start: float, end: float):
        """Yield lord and share of the closed-open interval, even at a cusp."""
        if not self.edges[0] <= start < end <= self.edges[-1]:
            raise ValueError("Incomplete clock coverage")
        i = bisect_right(self.edges, start) - 1
        while self.edges[i] < end:
            a = max(start, self.edges[i])
            b = min(end, self.edges[i + 1])
            yield self.lords[i], (b - a) / (end - start)
            i += 1

    def exposure(self, start: float, end: float, active: frozenset[str]) -> float:
        return min(1.0, sum(w for lord, w in self.overlaps(start, end) if lord in active))


def vimshottari(moon: float, birth: float, year: float = 365.25) -> tuple[Periods, ...]:
    """Keep the original full MD when calculating child boundaries, even at birth."""
    if not 0 <= moon < 360 or not isfinite(birth) or year not in (365.25, 365.25636):
        raise ValueError("Invalid lunar clock")
    nak = moon * 27 / 360
    i = int(nak) % 9
    first = birth - (nak % 1) * YEARS[LORDS[i]] * year
    edges = [[first] for _ in range(3)]
    names = [[] for _ in range(3)]

    def append(level, index, start, end):
        edges[level].append(end)
        names[level].append(LORDS[index])
        if level == 2:
            return
        prev = start
        elapsed = 0
        for n in range(9):
            child = (index + n) % 9
            elapsed += YEARS[LORDS[child]]
            stop = end if n == 8 else start + (end - start) * elapsed / 120
            append(level + 1, child, prev, stop)
            prev = stop

    while first < birth + 120 * year:
        last = first + YEARS[LORDS[i]] * year
        append(0, i, first, last)
        first, i = last, (i + 1) % 9
    return tuple(Periods(tuple(e), tuple(n)) for e, n in zip(edges, names))


@dataclass(frozen=True)
class Positions:
    asc: float
    # Nine absolute longitudes in LORDS order. No lookup by ambiguous aliases.
    longitudes: tuple[float, ...]

    def __post_init__(self):
        if len(self.longitudes) != 9 or not all(
            0 <= x < 360 for x in (self.asc, *self.longitudes)
        ):
            raise ValueError("Incomplete or invalid chart")

    def lon(self, lord: str) -> float:
        return self.longitudes[LORDS.index(lord)]

    def occupants(self, house: int) -> frozenset[str]:
        if house not in range(1, 13):
            raise ValueError("Unsupported house")
        sign = (int(self.asc // 30) + house - 1) % 12
        return frozenset(g for g in LORDS if int(self.lon(g) // 30) == sign)

    def career_route(self) -> frozenset[str]:
        """D9 dispositor of each D1 tenth lord. Encodes no polarity."""
        refs = (self.asc, self.lon("moon"), self.lon("sun"))
        tenth = {RULERS[(int(x // 30) + 9) % 12] for x in refs}
        return frozenset(RULERS[int(self.lon(g) * 9 / 30) % 12] for g in tenth)

    def rising_signs(self) -> tuple[int, int, int]:
        """One-based D1, D9 and D10. D10 even signs start at their ninth."""
        sign = int(self.asc // 30)
        ninth = int(self.asc * 9 / 30) % 12
        tenth = (sign + (8 if sign % 2 else 0) + int((self.asc % 30) // 3)) % 12
        return sign + 1, ninth + 1, tenth + 1


@dataclass(frozen=True)
class Candidate:
    time: datetime
    positions: Positions
    periods: tuple[Periods, ...]


@serialized_swiss_state
def cast_grid(start: datetime, count: int, latitude: float, longitude: float,
              ephemeris: Path, *, mode="lahiri", year=365.25) -> tuple[Candidate, ...]:
    """Cast a masked UTC grid for one source. Never optimize over conventions."""
    import swisseph as swe

    if not (-90 < latitude < 90 and -180 <= longitude <= 180):
        raise ValueError("Invalid coordinates")
    if type(count) is not int or not 2 <= count <= 1440 or start.second or start.microsecond:
        raise ValueError("Expected 2–1440 consecutive minute labels")
    if mode not in ("lahiri", "kp") or not ephemeris.is_dir():
        raise ValueError("Unsupported setting or missing ephemeris")
    utc_day(start)
    swe.set_ephe_path(str(ephemeris))
    swe.set_sid_mode(swe.SIDM_LAHIRI if mode == "lahiri" else swe.SIDM_KRISHNAMURTI)
    bodies = (swe.VENUS, swe.SUN, swe.MOON, swe.MARS, swe.MEAN_NODE,
              swe.JUPITER, swe.SATURN, swe.MERCURY)
    flags = (swe.FLG_SWIEPH | swe.FLG_SIDEREAL | swe.FLG_TRUEPOS |
             swe.FLG_NONUT | swe.FLG_NOGDEFL | swe.FLG_SPEED)
    grid = []
    for offset in range(count):
        instant = start + timedelta(minutes=offset)
        jd = utc_day(instant)
        # Preserve the published development panel's ascendant convention.
        asc = swe.houses_ex(jd, latitude, longitude, b"P", 66450)[1][0]
        angles = []
        for body in bodies:
            xx, used = swe.calc_ut(jd, body, flags)
            if body != swe.MEAN_NODE and not used & swe.FLG_SWIEPH:
                raise ValueError("Swiss files unavailable, refusing fallback")
            angles.append(xx[0])
        node = angles[bodies.index(swe.MEAN_NODE)]
        pos = Positions(asc, ((node + 180) % 360, *angles))
        grid.append(Candidate(instant, pos, vimshottari(pos.lon("moon"), jd, year)))
    return tuple(grid)
