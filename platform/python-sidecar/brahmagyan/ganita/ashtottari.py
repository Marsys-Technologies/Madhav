"""
brahmagyan.ganita.ashtottari — which Ashtottari period is running at birth, and how far through it is.

BPHS 46.17-22 (Santhanam; corpus bphs:PG506:C1-C2, bphs:PG508:C1). From Ardra the stars fall into
groups of 4, 3, 4, 3, 4, 3, 4, 3, ruled in turn by the Sun, Moon, Mars, Mercury, Saturn, Jupiter, Rahu
and Venus. Each star carries an equal share of its lord's years, so the balance at birth depends on
the Moon's place in the whole group, not in one nakshatra.

That is 28 stars, because Saturn's four are Purva Ashadha, Uttara Ashadha, Abhijit and Shravana.
Abhijit is the last quarter of Uttara Ashadha and the first 1/15 of Shravana, and both of those are
shortened to match. The equal shares come from the verse; Abhijit's width comes from the translator's
Special Note and worked example.

PyJHora 4.8.6 has the same opening lords but no Abhijit: it spreads Saturn's 10 years evenly over the
three nakshatras. Its balance therefore differs there, by up to 10 months, and BPHS is followed.
"""
from __future__ import annotations

_STARS_PER_LORD = (4, 3, 4, 3, 4, 3, 4, 3)

# Places counted from Ardra = 0, before Abhijit is put in between.
_UTTARA_ASHADHA = 15
_SHRAVANA = 16
_ABHIJIT_OPENS = 3 / 4   # of the way through Uttara Ashadha
_ABHIJIT_ENDS = 1 / 15   # of the way through Shravana
_ABHIJIT_WIDTH = (1 - _ABHIJIT_OPENS) + _ABHIJIT_ENDS  # in nakshatras


def period_at_birth(moon_sidereal_lon: float) -> tuple[int, float]:
    """Return (place of the opening lord in the sequence, fraction of its period already elapsed)."""
    nak_span = 360.0 / 27
    nak_idx = int(moon_sidereal_lon / nak_span)
    crossed = (moon_sidereal_lon - nak_idx * nak_span) / nak_span
    star = (nak_idx - 5) % 27  # Ardra is the 6th nakshatra

    # Restate the place among 27 nakshatras as a place among the 28 stars.
    if star == _UTTARA_ASHADHA:
        if crossed < _ABHIJIT_OPENS:
            crossed /= _ABHIJIT_OPENS
        else:
            star, crossed = star + 1, (crossed - _ABHIJIT_OPENS) / _ABHIJIT_WIDTH
    elif star == _SHRAVANA:
        if crossed < _ABHIJIT_ENDS:
            crossed = (1 - _ABHIJIT_OPENS + crossed) / _ABHIJIT_WIDTH
        else:
            star, crossed = star + 1, (crossed - _ABHIJIT_ENDS) / (1 - _ABHIJIT_ENDS)
    elif star > _SHRAVANA:
        star += 1

    lord = 0
    while star >= _STARS_PER_LORD[lord]:
        star -= _STARS_PER_LORD[lord]
        lord += 1
    return lord, (star + crossed) / _STARS_PER_LORD[lord]
