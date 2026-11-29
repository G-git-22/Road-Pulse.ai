"""CTF 3 - Collective Road Intelligence (spatio-temporal cluster tracking).

Input : ``enriched`` (all observations, normal and abnormal; keyed by H3 cell|direction).
Output: ``risk-episodes`` keyed by episode_id.
An episode is a *suspected* hazard area. Telemetry alone never confirms an exact
hazard (pothole, oil, obstruction) and H3 cells are not verified road segments.
"""
from datetime import datetime, timezone

from .common import (RULE_VERSION, cfg, directions_compatible, iso, r, ring, severity_label,
                     stable_id)

WINDOW_S = cfg('EPISODE_WINDOW_SECONDS', 180.0)
LATENESS_S = cfg('EPISODE_LATENESS_SECONDS', 10.0)
ELEVATED_MIN_VEHICLES = cfg('ELEVATED_MIN_VEHICLES', 3)
ELEVATED_MIN_RATIO = cfg('ELEVATED_MIN_AFFECTED_RATIO', 0.30)
NEIGHBOUR_RINGS = cfg('EPISODE_NEIGHBOUR_RINGS', 1)
REPEAT_S = cfg('EPISODE_HEARTBEAT_SECONDS', 30.0)
MAX_EVIDENCE = cfg('EPISODE_MAX_EVIDENCE', 20)
MAX_MEMORY_CELLS = cfg('MAX_MEMORY_CELLS', 200)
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
    window_families = tuple(sorted({f for o in window for f in o['families']}))
    sig = (status, n_aff, n_obs, tuple(sorted(best)), window_families)
    if sig == ep['sig'] and (status == 'STALE' or (ep['emitted_at'] and ref - ep['emitted_at'] < REPEAT_S)):
        return []
    prev_aff = ep.get('prev_aff', 0)
    prev_status = ep.get('status', 'NEW')
    record = _record(ep, status, best, observed, n_aff, n_obs, ratio, ref, now, window, state, prev_aff, prev_status)
    ep.update(status=status, sig=sig, emitted_at=ref, prev_aff=n_aff)
    if status == 'ELEVATED':
        ep['was_elevated'] = True
    if status == 'STALE':
        if ep.get('was_elevated'):
            _record_memory(state, ep['anchor'], ep['family'], ref)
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


def _record_memory(state, anchor, family, ref):
    """Record historical ELEVATED episodes per H3 cell (context only; never triggers live risk)."""
    mem = state.setdefault('memory', {})
    entry = mem.setdefault(anchor, {'prior_episode_count': 0, 'last_elevated_at': None, 'families': [], 'utc_hours': []})
    entry['prior_episode_count'] += 1
    entry['last_elevated_at'] = iso(ref)
    hr = datetime.fromtimestamp(ref, timezone.utc).hour
    if hr not in entry['utc_hours']:
        entry['utc_hours'] = sorted(entry['utc_hours'] + [hr])[:24]
    if family not in entry['families']:
        entry['families'] = sorted(entry['families'] + [family])
    if len(mem) > MAX_MEMORY_CELLS:
        oldest = min(mem, key=lambda k: mem[k].get('last_elevated_at') or '')
        mem.pop(oldest, None)


def _fingerprint(window, anchor_family):
    """Build cross-family behavioural fingerprint across independent vehicles in the window."""
    by_family = {}
    cross_assets = set()
    for o in window:
        for f in o.get('families', []):
            by_family.setdefault(f, set()).add(o['asset'])
            cross_assets.add(o['asset'])
    families_present = sorted(by_family)
    dominant = max(families_present, key=lambda f: (len(by_family[f]), f == anchor_family)) if families_present else anchor_family
    if len(families_present) >= 2 and len(cross_assets) >= 2:
        pattern = 'MULTI_SIGNAL_INSTABILITY'
    elif 'surface' in families_present or 'grip' in families_present:
        pattern = 'SURFACE_AND_GRIP' if len(families_present) >= 2 else f'CORROBORATED_{dominant.upper()}'
    elif len(cross_assets) >= ELEVATED_MIN_VEHICLES:
        pattern = f'CORROBORATED_{dominant.upper()}'
    else:
        pattern = 'SINGLE_FAMILY_SIGNAL'
    return {
        'pattern_label': pattern,
        'families_present': families_present,
        'cross_family_vehicles': len(cross_assets),
        'dominant_family': dominant,
        'family_vehicle_counts': {f: len(by_family[f]) for f in families_present},
    }


def _confidence(status, n_aff, n_obs, ratio, fp):
    """Transparent evidence-based confidence category (no uncalibrated probabilities)."""
    unaffected = max(0, n_obs - n_aff)
    missing = []
    if n_aff < ELEVATED_MIN_VEHICLES:
        missing.append(f'need >= {ELEVATED_MIN_VEHICLES} distinct affected vehicles (have {n_aff})')
    if ratio < ELEVATED_MIN_RATIO:
        missing.append(f'affected ratio {ratio:.0%} below {ELEVATED_MIN_RATIO:.0%} threshold')
    if len(fp['families_present']) < 2:
        missing.append('single anomaly family only (no cross-family corroboration)')
    if status == 'STALE':
        cat = 'INSUFFICIENT_STALE'
    elif n_aff >= ELEVATED_MIN_VEHICLES and ratio >= ELEVATED_MIN_RATIO and (len(fp['families_present']) >= 2 or n_aff >= 4):
        cat = 'HIGH_CORROBORATED'
    elif n_aff >= 2:
        cat = 'MODERATE_EMERGING'
    else:
        cat = 'LOW_ISOLATED'
    return {
        'category': cat,
        'supporting_observations': n_aff,
        'contradictory_observations': unaffected,
        'independent_families': len(fp['families_present']),
        'missing_evidence': missing,
        'explanation': f'{n_aff} affected vs {unaffected} unaffected vehicles across {len(fp["families_present"])} anomaly family/families ({cat}).',
    }


def _trajectory(status, n_aff, prev_aff, ref, last):
    """Compute explainable episode trajectory stage and trend."""
    delta = n_aff - prev_aff
    trend = 'INCREASING' if delta > 0 else 'DECREASING' if delta < 0 else 'STABLE'
    if status == 'STALE':
        stage = 'RESOLVED'
    elif delta < 0 or (ref - last) > WINDOW_S * 0.5:
        stage = 'DECAYING'
    elif status == 'ELEVATED':
        stage = 'ELEVATED'
    elif n_aff >= 2 or delta > 0:
        stage = 'DEVELOPING'
    else:
        stage = 'EMERGING'
    return {'stage': stage, 'affected_trend': trend, 'affected_delta': delta}


def _counterfactual(status, vehicles, n_aff, n_obs):
    """Compute exact leave-one-out counterfactual from collective-risk thresholds."""
    currently_elevated = status == 'ELEVATED'
    if not vehicles:
        return {
            'currently_elevated': False,
            'decisive_vehicle': None,
            'would_remain_elevated_without_top': False,
            'vehicles_needed_to_elevate': ELEVATED_MIN_VEHICLES,
            'explanation': f'No active affected vehicles; {ELEVATED_MIN_VEHICLES} independent vehicles needed for ELEVATED.',
        }
    top = vehicles[0]['asset']
    rem_aff = max(0, n_aff - 1)
    rem_ratio = rem_aff / n_obs if n_obs else 0.0
    rem_elevated = rem_aff >= ELEVATED_MIN_VEHICLES and rem_ratio >= ELEVATED_MIN_RATIO
    decisive = top if (currently_elevated and not rem_elevated) else None
    need = max(0, ELEVATED_MIN_VEHICLES - n_aff)
    if currently_elevated and not rem_elevated:
        expl = f'Without {top}, the episode would drop from ELEVATED to WATCH ({rem_aff} of {n_obs}, {rem_ratio:.0%}).'
    elif currently_elevated:
        expl = f'Removing {top} leaves {rem_aff} of {n_obs} ({rem_ratio:.0%}); episode would remain ELEVATED.'
    else:
        expl = f'Episode is {status} ({n_aff} of {n_obs}); needs {need} more affected vehicle(s) and >= {ELEVATED_MIN_RATIO:.0%} ratio for ELEVATED.'
    return {
        'currently_elevated': currently_elevated,
        'decisive_vehicle': decisive,
        'would_remain_elevated_without_top': rem_elevated,
        'vehicles_needed_to_elevate': need,
        'explanation': expl,
    }


def _record(ep, status, best, observed, n_aff, n_obs, ratio, ref, now, window, state, prev_aff, prev_status):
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
    adjacent = [other for other in state.get('episodes', {}).values()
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
    fp = _fingerprint(window, ep['family'])
    conf = _confidence(status, n_aff, n_obs, ratio, fp)
    traj = _trajectory(status, n_aff, prev_aff, ref, last)
    cf = _counterfactual(status, vehicles, n_aff, n_obs)
    mem_entry = state.get('memory', {}).get(ep['anchor'])
    memory = {
        'is_recurring_location': bool(mem_entry and mem_entry.get('prior_episode_count', 0) >= 1),
        'prior_episode_count': mem_entry['prior_episode_count'] if mem_entry else 0,
        'last_elevated_at': mem_entry['last_elevated_at'] if mem_entry else None,
        'recurring_families': mem_entry['families'] if mem_entry else [],
        'utc_hours': mem_entry.get('utc_hours', []) if mem_entry else [],
        'note': 'Historical context only; never triggers live ELEVATED or advisories.',
    }
    cells_reporting = sorted({o['cell'] for o in vehicles})
    spatial_confidence = {
        'distinct_cells_reporting': len(cells_reporting),
        'concentration': 'ANCHOR_CONCENTRATED' if len(cells_reporting) <= 1 else 'NEIGHBOUR_SPREAD',
        'evidence_freshness_s': r(max(0.0, ref - last), 1) if vehicles else None,
    }
    attr = _attribution(best)
    if status == 'STALE':
        guidance = 'Evidence expired after 180 s without new anomalies; do not assume the area is safe.'
    elif status == 'ELEVATED' and attr == 'DRIVER_RELATED':
        guidance = 'Multiple vehicles showed concurrent driver-state flags; review driver coaching and corridor conditions.'
    elif status == 'ELEVATED':
        guidance = 'Corroborated suspected road hazard; warn approaching non-contributing vehicles and alert fleet dispatch.'
    else:
        guidance = 'Insufficient independent corroboration for fleet-wide warning; continue monitoring.'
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
        'risk_attribution': attr,
        'operational_guidance': guidance,
        'anomaly_types': rules, 'contributing_assets': sorted(best), 'evidence': evidence,
        'propagation': propagation, 'fingerprint': fp, 'confidence': conf,
        'trajectory': traj, 'counterfactual': cf, 'memory': memory,
        'spatial_confidence': spatial_confidence,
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
