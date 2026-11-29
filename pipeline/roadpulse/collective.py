"""CTF 3 - Collective Road Intelligence (spatio-temporal cluster tracking).

Input : ``enriched`` (all observations, normal and abnormal; keyed by H3 cell|direction).
Output: ``risk-episodes`` keyed by episode_id.
An episode is a *suspected* hazard area. Telemetry alone never confirms an exact
hazard (pothole, oil, obstruction) and H3 cells are not verified road segments.
"""
from .common import (RULE_VERSION, cfg, directions_compatible, iso, r, ring, severity_label,
                     stable_id)

WINDOW_S = cfg('EPISODE_WINDOW_SECONDS', 180.0)
LATENESS_S = cfg('EPISODE_LATENESS_SECONDS', 10.0)
ELEVATED_MIN_VEHICLES = cfg('ELEVATED_MIN_VEHICLES', 3)
ELEVATED_MIN_RATIO = cfg('ELEVATED_MIN_AFFECTED_RATIO', 0.30)
NEIGHBOUR_RINGS = cfg('EPISODE_NEIGHBOUR_RINGS', 1)
REPEAT_S = cfg('EPISODE_HEARTBEAT_SECONDS', 30.0)
MAX_EVIDENCE = cfg('EPISODE_MAX_EVIDENCE', 20)
COLLECTIVE_FAMILIES = {'braking', 'swerve', 'surface', 'grip'}  # acceleration is driver behaviour


def _ref(state, now):
    return max(state.get('wm', 0.0), now - LATENESS_S)


def process(event, state, now, meta=None):
    rp = event['roadpulse']
    a = rp['analysis']
    t = rp['event_time']
    if rp['event_id'] in state.setdefault('seen', {}):
        return []
    state['seen'][rp['event_id']] = t
    state['wm'] = max(state.get('wm', 0.0), t)
    geo = rp['geo']
    c, d = geo['cell_id'], geo['direction_bucket']
    families = sorted({x['family'] for x in a['anomalies']} & COLLECTIVE_FAMILIES)
    obs = {'t': t, 'ts': event['timestamp'], 'asset': event['asset_id'], 'id': rp['event_id'],
           'dir': d, 'families': families, 'risk': a['risk_score'], 'peak': a['peak_intensity'],
           'attr': a['risk_attribution'], 'lat': event['location']['latitude'],
           'lon': event['location']['longitude'], 'cell': c,
           'driver': sorted(a['driver']['conditions']), 'monitoring': a['driver']['monitoring_quality'],
           'anomalies': [{'rule': x['rule'], 'family': x['family'], 'intensity': x['intensity'],
                          'severity': x['severity'], 'values': x['values'], 'thresholds': x['thresholds']}
                         for x in a['anomalies'] if x['family'] in COLLECTIVE_FAMILIES]}
    state.setdefault('obs', {}).setdefault(c, []).append(obs)
    episodes = state.setdefault('episodes', {})

    for fam in families:
        if not any(ep['family'] == fam and c in ring(ep['anchor'], NEIGHBOUR_RINGS)
                   and directions_compatible(ep['dir'], d) and ep['status'] != 'STALE'
                   for ep in episodes.values()):
            eid = stable_id(c, fam, d, t)
            episodes[eid] = {'id': eid, 'anchor': c, 'family': fam, 'dir': d, 'first': t,
                             'status': 'NEW', 'sig': None, 'emitted_at': None}
    out = []
    ref = _ref(state, now)
    for ep in list(episodes.values()):
        if c in ring(ep['anchor'], NEIGHBOUR_RINGS):
            out.extend(_evaluate(ep, state, ref, now))
    return out


def _evaluate(ep, state, ref, now):
    cells = ring(ep['anchor'], NEIGHBOUR_RINGS)
    window = [o for cid in cells for o in state['obs'].get(cid, [])
              if ref - WINDOW_S <= o['t'] <= ref + LATENESS_S and directions_compatible(ep['dir'], o['dir'])]
    observed = {o['asset'] for o in window}
    best = {}
    for o in window:
        if ep['family'] in o['families'] and (o['asset'] not in best or o['peak'] > best[o['asset']]['peak']):
            best[o['asset']] = o  # one vehicle counts once, however many anomalies it reports
    n_aff, n_obs = len(best), len(observed)
    ratio = n_aff / n_obs if n_obs else 0.0
    if n_aff == 0:
        if ep['status'] in ('NEW', 'STALE'):
            state['episodes'].pop(ep['id'], None)
            return []
        status = 'STALE'
    elif n_aff >= ELEVATED_MIN_VEHICLES and ratio >= ELEVATED_MIN_RATIO:
        status = 'ELEVATED'
    else:
        status = 'WATCH'
    sig = (status, n_aff, n_obs, tuple(sorted(best)))
    if sig == ep['sig'] and (status == 'STALE' or (ep['emitted_at'] and ref - ep['emitted_at'] < REPEAT_S)):
        return []
    ep['_all_episodes'] = state.get('episodes', {})
    record = _record(ep, status, best, observed, n_aff, n_obs, ratio, ref, now)
    ep.pop('_all_episodes', None)
    ep.update(status=status, sig=sig, emitted_at=ref)
    if status == 'STALE':
        ep['last_record'] = record
    return [('risk-episodes', ep['id'], record)]


def _attribution(best):
    kinds = {o['attr'] for o in best.values()}
    if not kinds:
        return 'UNKNOWN'
    if kinds == {'DRIVER_RELATED'}:
        return 'DRIVER_RELATED'
    if 'MIXED' in kinds or ('DRIVER_RELATED' in kinds and 'ROAD_RELATED' in kinds):
        return 'MIXED'
    if 'ROAD_RELATED' in kinds:
        return 'ROAD_RELATED'
    return 'UNKNOWN'


def _record(ep, status, best, observed, n_aff, n_obs, ratio, ref, now):
    vehicles = sorted(best.values(), key=lambda o: -o['peak'])
    if vehicles:
        lat = sum(o['lat'] for o in vehicles) / len(vehicles)
        lon = sum(o['lon'] for o in vehicles) / len(vehicles)
        peak = max(o['peak'] for o in vehicles)
        risk = sum(o['risk'] for o in vehicles) / len(vehicles)
        last = max(o['t'] for o in vehicles)
    else:  # STALE: keep last known geography, never claim the road is safe
        prev = ep.get('last_record') or {}
        lat = prev.get('location', {}).get('latitude')
        lon = prev.get('location', {}).get('longitude')
        peak, risk, last = 0.0, 0.0, ep.get('last_t', ep['first'])
    ep['last_t'] = last
    evidence_level = ('HIGH' if n_aff >= ELEVATED_MIN_VEHICLES and ratio >= ELEVATED_MIN_RATIO
                      else 'MEDIUM' if n_aff >= 2 else 'LOW' if n_aff else 'NONE')
    rules = sorted({x['rule'] for o in vehicles for x in o['anomalies'] if x['family'] == ep['family']})
    evidence = [{'asset_id': o['asset'], 'observed_at': o['ts'], 'event_id': o['id'], 'geo_cell_id': o['cell'],
                 'location': {'latitude': o['lat'], 'longitude': o['lon']}, 'direction_bucket': o['dir'],
                 'triggered_rules': [x for x in o['anomalies'] if x['family'] == ep['family']],
                 'vehicle_risk_score': o['risk'], 'peak_intensity': o['peak'],
                 'risk_attribution': o['attr'], 'driver_conditions': o['driver'],
                 'monitoring_quality': o['monitoring']} for o in vehicles[:MAX_EVIDENCE]]
    if status == 'STALE':
        explanation = (f'No qualifying {ep["family"]} anomalies in the last {int(WINDOW_S)}s. '
                       'Evidence expired; this does not confirm the area is safe.')
    else:
        explanation = (f'{n_aff} of {n_obs} vehicles observed within H3 cell {ep["anchor"]} and its neighbours '
                       f'reported {ep["family"]} anomalies ({", ".join(rules)}) in the last {int(WINDOW_S)}s '
                       f'(affected ratio {ratio:.0%}). Status {status}: ELEVATED needs >= '
                       f'{ELEVATED_MIN_VEHICLES} vehicles and >= {ELEVATED_MIN_RATIO:.0%}. '
                       'Suspected hazard area only; exact cause not confirmed by telemetry.')
    ring2 = set(ring(ep['anchor'], 2)) - {ep['anchor']}
    adjacent = [other for other in (ep.get('_all_episodes') or {}).values()
                if other['id'] != ep['id'] and other['family'] == ep['family']
                and other['status'] != 'STALE' and other['anchor'] in ring2
                and directions_compatible(ep['dir'], other['dir'])]
    growth = r(n_aff / max((last - ep['first']) / 60.0, 0.5), 2) if n_aff >= 2 else 0.0
    propagation = {
        'adjacent_active_episodes': len(adjacent),
        'adjacent_cells': sorted({o['anchor'] for o in adjacent}),
        'shockwave_detected': bool(status == 'ELEVATED' and adjacent),
        'growth_rate_veh_per_min': growth,
    }
    return {
        'schema_version': '1.0', 'event_type': 'risk_episode', 'episode_id': ep['id'],
        'timestamp': iso(ref), 'processed_at': iso(now),
        'location': {'latitude': r(lat, 6), 'longitude': r(lon, 6)},
        'geo_cell_id': ep['anchor'], 'neighbour_rings': NEIGHBOUR_RINGS,
        'geo_note': 'H3 cell area, not a verified road segment',
        'direction_bucket': ep['dir'], 'anomaly_family': ep['family'],
        'status': status, 'risk_score': r(risk, 2), 'severity': severity_label(peak) if vehicles else 'NONE',
        'evidence_level': evidence_level,
        'unique_affected_vehicles': n_aff, 'total_observed_vehicles': n_obs, 'affected_ratio': r(ratio, 3),
        'risk_attribution': _attribution(best),
        'anomaly_types': rules, 'contributing_assets': sorted(best), 'evidence': evidence,
        'propagation': propagation,
        'explanation': explanation, 'window_seconds': WINDOW_S,
        'thresholds': {'elevated_min_vehicles': ELEVATED_MIN_VEHICLES,
                       'elevated_min_affected_ratio': ELEVATED_MIN_RATIO},
        'first_detected_at': iso(ep['first']), 'last_detected_at': iso(last), 'rule_version': RULE_VERSION}


def tick(state, now):
    ref = _ref(state, now)
    horizon = ref - WINDOW_S - LATENESS_S
    for c, items in list(state.get('obs', {}).items()):
        items[:] = [o for o in items if o['t'] >= horizon]
        if not items:
            del state['obs'][c]
    state['seen'] = {k: v for k, v in state.get('seen', {}).items() if v >= horizon - 120}
    out = []
    for ep in list(state.get('episodes', {}).values()):
        out.extend(_evaluate(ep, state, ref, now))
    return out
