"""CTF 4 - Preventive Advisory Engine.

Inputs: ``risk-episodes`` (keyed by episode_id) and ``validated`` live vehicle positions (keyed by asset_id).
Output: ``advisories`` keyed by asset_id.
Route data is unavailable, so these are proximity-based *potential* hazard advisories,
not guaranteed route-specific warnings. Notification delivery is out of scope.
"""
from .common import RULE_VERSION, angle_diff, bearing_deg, cfg, haversine_m, iso, r, stable_id

RADIUS_M = cfg('ADVISORY_RADIUS_METRES', 1500.0)
FRESH_S = cfg('ADVISORY_LOCATION_FRESH_SECONDS', 15.0)
MOVING_KMH = cfg('ADVISORY_MOVING_SPEED_KMH', 5.0)
MAX_BEARING_DEG = cfg('ADVISORY_MAX_RELATIVE_BEARING_DEG', 60.0)
MIN_CLOSING_M = cfg('ADVISORY_MIN_CLOSING_METRES', 1.0)
COOLDOWN_S = cfg('ADVISORY_COOLDOWN_SECONDS', 600.0)
EPISODE_TTL_S = cfg('ADVISORY_EPISODE_TTL_SECONDS', 300.0)
VEHICLE_TTL_S = cfg('ADVISORY_VEHICLE_TTL_SECONDS', 120.0)


def process(event, state, now, meta=None):
    vehicles = state.setdefault('veh', {})
    episodes = state.setdefault('eps', {})
    if event.get('event_type') == 'risk_episode':
        eid = event['episode_id']
        if event['status'] == 'ELEVATED' and event['location']['latitude'] is not None:
            episodes[eid] = {'lat': event['location']['latitude'], 'lon': event['location']['longitude'],
                             'seen': now, 'record': {k: event[k] for k in (
                                 'episode_id', 'status', 'severity', 'evidence_level', 'risk_score',
                                 'anomaly_types', 'risk_attribution', 'unique_affected_vehicles',
                                 'total_observed_vehicles', 'affected_ratio', 'geo_cell_id', 'location',
                                 'contributing_assets', 'propagation', 'fingerprint', 'confidence',
                                 'trajectory', 'explanation') if k in event}}
            return [x for asset in list(vehicles) for x in _check(asset, eid, state, now)]
        episodes.pop(eid, None)  # WATCH / STALE / NORMAL: no longer an advisory trigger
        return []

    rp = event['roadpulse']
    asset = event['asset_id']
    v = vehicles.setdefault(asset, {'dist': {}})
    if v.get('t') is not None and rp['event_time'] <= v['t']:
        return []  # older or duplicate position
    v.update(t=rp['event_time'], seen=now, ts=event['timestamp'], lat=event['location']['latitude'],
             lon=event['location']['longitude'], speed=event['speed_kmh'],
             heading=rp['heading_deg'] if rp['heading_deg'] is not None else v.get('heading'),
             heading_t=rp['event_time'] if rp['heading_deg'] is not None else v.get('heading_t'))
    return [x for eid in list(episodes) for x in _check(asset, eid, state, now)]


def _recommended_action(anomaly_types):
    """Map hazard anomaly types to a clear operational recommendation."""
    kinds = set(anomaly_types or [])
    if kinds & {'road_surface_anomaly'}:
        return 'REDUCE_SPEED_AND_PREPARE_FOR_ROAD_SURFACE_HAZARD'
    if kinds & {'sudden_swerve', 'abnormal_rotation'}:
        return 'REDUCE_SPEED_AND_AVOID_SUDDEN_STEERING'
    return 'REDUCE_SPEED_EARLY_AND_INCREASE_FOLLOWING_DISTANCE'


def _episode_exposure(eid, state, now):
    """Count nearby vehicles, excluded contributors, and approaching eligible vehicles for an episode."""
    ep = state['eps'][eid]
    contributors = set(ep['record'].get('contributing_assets', []))
    nearby = approaching = 0
    for asset, v in state['veh'].items():
        if 'lat' not in v or 'lon' not in v:
            continue
        dist = haversine_m(v['lat'], v['lon'], ep['lat'], ep['lon'])
        if dist <= RADIUS_M:
            nearby += 1
            if asset not in contributors and (now - v['t'] <= FRESH_S) and v['speed'] >= MOVING_KMH:
                prev = v['dist'].get(eid)
                closing = prev is not None and prev[1] <= v['t'] and prev[0] - dist >= 0
                to_hazard = bearing_deg(v['lat'], v['lon'], ep['lat'], ep['lon'])
                rel = angle_diff(v['heading'], to_hazard) if v.get('heading') is not None else None
                if closing and (rel is None or rel <= MAX_BEARING_DEG):
                    approaching += 1
    return {
        'nearby_vehicles': nearby,
        'excluded_contributors': len(contributors),
        'approaching_eligible': approaching,
    }


def _record_rejection(state, asset, eid, reason, now):
    rej = state.setdefault('last_rejections', [])
    rej.append({'asset_id': asset, 'episode_id': eid, 'reason': reason, 'at': iso(now)})
    if len(rej) > 20:
        del rej[:-20]


def evaluate_eligibility(asset, eid, state, now):
    """Evaluate all CTF4 safety filters and return (eligible, reason, context)."""
    v, ep = state['veh'][asset], state['eps'][eid]
    dist = haversine_m(v['lat'], v['lon'], ep['lat'], ep['lon'])
    prev = v['dist'].get(eid)
    v['dist'][eid] = [dist, v['t']]
    if asset in ep['record'].get('contributing_assets', []):
        return False, 'contributor_excluded', {'dist': dist, 'prev': prev}
    if now - v['t'] > FRESH_S:
        return False, 'stale_position', {'dist': dist, 'prev': prev}
    if v['speed'] < MOVING_KMH:
        return False, 'stationary', {'dist': dist, 'prev': prev}
    if dist > RADIUS_M:
        return False, 'outside_radius', {'dist': dist, 'prev': prev}
    closing = prev is not None and prev[1] < v['t'] and prev[0] - dist >= MIN_CLOSING_M
    if not closing:
        return False, 'not_closing', {'dist': dist, 'prev': prev}
    to_hazard = bearing_deg(v['lat'], v['lon'], ep['lat'], ep['lon'])
    rel = angle_diff(v['heading'], to_hazard) if v.get('heading') is not None else None
    if rel is not None and rel > MAX_BEARING_DEG:
        return False, 'bearing_exceeded', {'dist': dist, 'prev': prev, 'rel': rel, 'to_hazard': to_hazard}
    sent = state.setdefault('sent', {})
    key = f'{asset}|{eid}'
    if key in sent and now - sent[key] < COOLDOWN_S:
        return False, 'cooldown_active', {'dist': dist, 'prev': prev, 'rel': rel, 'to_hazard': to_hazard}
    return True, 'eligible', {'dist': dist, 'prev': prev, 'rel': rel, 'to_hazard': to_hazard}


def _check(asset, eid, state, now):
    ok, reason, info = evaluate_eligibility(asset, eid, state, now)
    if not ok:
        _record_rejection(state, asset, eid, reason, now)
        return []
    v, ep = state['veh'][asset], state['eps'][eid]
    dist, prev = info['dist'], info['prev']
    rel, to_hazard = info['rel'], info['to_hazard']
    sent = state.setdefault('sent', {})
    sent[f'{asset}|{eid}'] = now
    eta = dist / (v['speed'] / 3.6)
    lead_time_s = max(0.0, eta - max(0.0, now - v['t']))
    rec = ep['record']
    conf_cat = (rec.get('confidence') or {}).get('category', rec.get('evidence_level', 'HIGH'))
    fp_label = (rec.get('fingerprint') or {}).get('pattern_label', 'COLLECTIVE_HAZARD')
    n_aff = rec.get('unique_affected_vehicles', 0)
    n_obs = rec.get('total_observed_vehicles', 0)
    shockwave = bool((rec.get('propagation') or {}).get('shockwave_detected'))
    priority = 'URGENT_SHOCKWAVE' if shockwave else ('HIGH_CONFIDENCE' if conf_cat == 'HIGH_CORROBORATED' else 'STANDARD')
    action = _recommended_action(rec.get('anomaly_types'))
    exposure = _episode_exposure(eid, state, now)
    msg = (f'Potential {", ".join(rec.get("anomaly_types", [])) or "road"} hazard ahead ({fp_label}). '
           f'{n_aff} of {n_obs} independent vehicles reported compatible signals in H3 cell {rec.get("geo_cell_id")}. '
           f'Approaching at {round(dist)} m, ETA ~{round(eta)} s (confidence: {conf_cat}).')
    return [('advisories', asset, {
        'schema_version': '1.0', 'event_type': 'hazard_advisory',
        'advisory_id': stable_id(asset, eid, int(now // COOLDOWN_S)),
        'advisory_type': 'PROXIMITY_POTENTIAL_HAZARD',
        'priority': priority,
        'recommended_action': action,
        'warning_lead_time_s': r(lead_time_s, 1),
        'exposure': exposure,
        'explanation_message': msg,
        'relevance_factors': {
            'distance_m': r(dist, 1), 'relative_bearing_deg': r(rel, 2),
            'speed_kmh': v['speed'], 'closing_m': r(prev[0] - dist, 1),
            'eta_seconds': r(eta, 1), 'confidence_category': conf_cat,
        },
        'note': 'Proximity-based potential hazard advisory; no route data, not a route-specific warning.',
        'asset_id': asset, 'episode_id': eid, 'timestamp': v['ts'], 'issued_at': iso(now),
        'vehicle': {'location': {'latitude': v['lat'], 'longitude': v['lon']}, 'speed_kmh': v['speed'],
                    'heading_deg': r(v.get('heading'), 2), 'heading_known': v.get('heading') is not None},
        'hazard': rec,
        'distance_m': r(dist, 1), 'previous_distance_m': r(prev[0], 1), 'closing_m': r(prev[0] - dist, 1),
        'bearing_to_hazard_deg': r(to_hazard, 2), 'relative_bearing_deg': r(rel, 2),
        'eta_seconds': r(eta, 1),
        'criteria': {'episode_status': 'ELEVATED', 'radius_m': RADIUS_M, 'location_fresh_s': FRESH_S,
                     'max_relative_bearing_deg': MAX_BEARING_DEG, 'cooldown_s': COOLDOWN_S,
                     'moving_kmh': MOVING_KMH},
        'rule_version': RULE_VERSION})]


def tick(state, now):
    for eid in [e for e, ep in state.get('eps', {}).items() if now - ep['seen'] > EPISODE_TTL_S]:
        del state['eps'][eid]
    for asset in [a for a, v in state.get('veh', {}).items() if now - v.get('seen', 0) > VEHICLE_TTL_S]:
        del state['veh'][asset]
    for v in state.get('veh', {}).values():
        v['dist'] = {e: d for e, d in v['dist'].items() if e in state.get('eps', {})}
    state['sent'] = {k: t for k, t in state.get('sent', {}).items() if now - t < COOLDOWN_S}
    return []
