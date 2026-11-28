"""CTF 1 - Data Quality Gate.

Input : live driver telemetry (key: whatever the simulator sends).
Output: ``validated`` keyed by asset_id; malformed events raise BadEvent -> DLQ.
Duplicates are dropped (and counted) instead of being sent to the DLQ.
"""
from pydantic import ValidationError

from .common import BadEvent, bearing_deg, cfg, haversine_m, iso, parse_time, r, stable_id
from .models import Telemetry

MAX_AGE_S = cfg('MAX_EVENT_AGE_SECONDS', 120.0)      # older than this vs wall clock -> late
FUTURE_S = cfg('MAX_FUTURE_SECONDS', 10.0)           # clock-skew allowance
LATENESS_S = cfg('ASSET_LATENESS_SECONDS', 10.0)     # out-of-order allowance per asset
MAX_GPS_KMH = cfg('MAX_GPS_SPEED_KMH', 200.0)        # physically implausible above this
GPS_JITTER_M = cfg('GPS_JITTER_METRES', 15.0)
GPS_GAP_S = cfg('GPS_MAX_GAP_SECONDS', 30.0)         # only compare positions closer than this
HEADING_MIN_MOVE_M = cfg('HEADING_MIN_MOVE_METRES', 5.0)
HEADING_MAX_GAP_S = cfg('HEADING_MAX_GAP_SECONDS', 15.0)
HISTORY_S = max(MAX_AGE_S, GPS_GAP_S) + LATENESS_S


def _schema_error(exc):
    first = exc.errors()[0]
    where = '.'.join(str(p) for p in first.get('loc', ())) or 'event'
    return BadEvent(f'schema: {where}: {first.get("msg")}')


def process(event, state, now, meta=None):
    if not isinstance(event, dict):
        raise BadEvent('payload is not a JSON object')
    try:
        tel = Telemetry.model_validate(event)
    except ValidationError as exc:
        raise _schema_error(exc) from None
    t = parse_time(tel.timestamp)
    if t > now + FUTURE_S:
        raise BadEvent(f'timestamp {tel.timestamp} is more than {FUTURE_S}s in the future')
    if t < now - MAX_AGE_S:
        raise BadEvent(f'late event: {round(now - t, 1)}s old exceeds {MAX_AGE_S}s')

    asset = tel.asset_id
    uid = stable_id(asset, tel.device_id, tel.trip_id, tel.timestamp)
    track = state.setdefault(asset, {'pos': [], 'seen': {}, 'max_t': t})
    if uid in track['seen']:
        return []  # duplicate: idempotent drop
    if t < track['max_t'] - LATENESS_S:
        raise BadEvent(f'late event: {round(track["max_t"] - t, 1)}s behind asset watermark')

    lat, lon = tel.location.latitude, tel.location.longitude
    history = track['pos']
    prev = next((p for p in reversed(history) if p[0] < t), None)
    nxt = next((p for p in history if p[0] > t), None)
    for sample in (prev, nxt):
        if sample is None or abs(t - sample[0]) > GPS_GAP_S:
            continue
        gap = abs(t - sample[0])
        metres = haversine_m(sample[1], sample[2], lat, lon)
        allowed = GPS_JITTER_M + MAX_GPS_KMH / 3.6 * gap
        if metres > allowed:
            raise BadEvent(f'impossible GPS movement: {round(metres)} m in {round(gap, 2)} s '
                           f'(limit {round(allowed)} m at {MAX_GPS_KMH} km/h)')

    heading = step = None
    if prev is not None and t - prev[0] <= HEADING_MAX_GAP_S:
        step = haversine_m(prev[1], prev[2], lat, lon)
        if step >= HEADING_MIN_MOVE_M:
            heading = bearing_deg(prev[1], prev[2], lat, lon)

    history.append([t, lat, lon])
    history.sort(key=lambda p: p[0])
    track['seen'][uid] = t
    out_of_order = t < track['max_t']
    track['max_t'] = max(track['max_t'], t)

    record = dict(event)  # preserve every original field untouched
    record['roadpulse'] = {
        'event_id': uid,
        'event_time': t,
        'heading_deg': r(heading, 2),
        'heading_reliable': heading is not None,
        'gps_step_m': r(step, 2),
        'gps_gap_s': r(t - prev[0], 3) if prev else None,
        'out_of_order': out_of_order,
        'monitoring_present': tel.driver_monitoring is not None,
        'quality_processed_at': iso(now),
        'ingest_lag_ms': round((now - t) * 1000, 1),
        'rule_version_quality': '1.0',
    }
    return [('validated', asset, record)]


def tick(state, now):
    horizon = now - HISTORY_S
    for asset in list(state):
        track = state[asset]
        track['pos'] = [p for p in track['pos'] if p[0] >= horizon]
        track['seen'] = {k: v for k, v in track['seen'].items() if v >= horizon}
        if not track['pos'] and not track['seen']:
            del state[asset]
    return []
