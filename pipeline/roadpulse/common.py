"""Shared configuration, encoding, time and geo helpers for every RoadPulse stage.

Every threshold is read from an ``RP_<NAME>`` environment variable so it can be
changed in Condense (Edit ENVs) without a rebuild. Defaults are the initial
experimental values from the Phase 1 specification, not validated safety limits.
"""
import hashlib
import json
import math
import os
from datetime import datetime, timezone

import h3


class BadEvent(ValueError):
    """A permanent, data-related failure. The record goes to the DLQ."""


def cfg(name, default):
    raw = os.getenv('RP_' + name)
    if raw is None:
        return default
    if isinstance(default, bool):
        return raw.strip().lower() in ('1', 'true', 'yes')
    return type(default)(raw)


RULE_VERSION = cfg('RULE_VERSION', '1.0')
SCHEMA_VERSION = '1.0'


def encode(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(',', ':')).encode()


def stable_id(*parts):
    return hashlib.sha256('|'.join(str(p) for p in parts).encode()).hexdigest()[:32]


def iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def parse_time(value):
    if not isinstance(value, str) or 'T' not in value:
        raise BadEvent('timestamp must be an ISO-8601 string')
    try:
        stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError as exc:
        raise BadEvent('timestamp is not valid ISO-8601') from exc
    if stamp.tzinfo is None:
        raise BadEvent('timestamp has no timezone')
    return stamp.timestamp()


def clamp01(value):
    return 0.0 if value <= 0 else 1.0 if value >= 1 else float(value)


def median(values):
    data = sorted(values)
    n = len(data)
    if not n:
        return None
    mid = n // 2
    return data[mid] if n % 2 else (data[mid - 1] + data[mid]) / 2


def r(value, digits=3):
    return None if value is None else round(float(value), digits)


# ---------------------------------------------------------------- geography
EARTH_M = 6371008.8
H3_RES = cfg('H3_RESOLUTION', 9)          # ~0.1 km² hexagons (~174 m edge)
H3_ZONE_RES = cfg('H3_ZONE_RESOLUTION', 7)  # ~5 km² hexagons for fleet speed context


def haversine_m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_M * math.asin(math.sqrt(min(1.0, h)))


def bearing_deg(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return math.degrees(math.atan2(x, y)) % 360


def angle_diff(a, b):
    return abs((a - b + 180) % 360 - 180)


def cell(lat, lon, res=H3_RES):
    return h3.latlng_to_cell(lat, lon, res)


def ring(cell_id, k=1):
    return h3.grid_disk(cell_id, k)


def direction_bucket(heading):
    """8 compass sectors (0=N .. 7=NW); None when heading is unknown."""
    return None if heading is None else int(((heading + 22.5) % 360) // 45)


def directions_compatible(a, b):
    return a is None or b is None or min((a - b) % 8, (b - a) % 8) <= 1


def severity_label(value):
    return 'HIGH' if value >= 0.66 else 'MEDIUM' if value >= 0.33 else 'LOW'
