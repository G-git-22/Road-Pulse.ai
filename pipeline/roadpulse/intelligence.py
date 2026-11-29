"""CTF 2 - Vehicle & Driver Intelligence.

Input : ``validated`` (keyed by asset_id).
Output: ``enriched``     every event (normal and abnormal), re-keyed by geo cell|direction
        ``driver-risks`` driver condition changes, keyed asset_id|driver_id|trip_id
All thresholds are configurable starting values (RP_* env vars), not safety standards.
"""
import math

from .common import (H3_RES, H3_ZONE_RES, RULE_VERSION, cell, cfg, clamp01, direction_bucket, iso, median,
                     r, ring, severity_label, stable_id)

# --- vehicle anomaly thresholds -------------------------------------------------
HARSH_BRAKE = cfg('HARSH_BRAKE_MPS2', -3.5)
BRAKE_PRESSURE_MIN = cfg('BRAKE_PRESSURE_CORROBORATION_BAR', 5.0)
BRAKE_PEDAL_MIN = cfg('BRAKE_PEDAL_CORROBORATION_PCT', 20.0)
SPEED_DROP_DECEL_MIN = cfg('SPEED_DROP_DECEL_CORROBORATION_MPS2', 2.0)
HARSH_ACCEL = cfg('HARSH_ACCEL_MPS2', 3.0)
SWERVE_STEER = cfg('SWERVE_STEER_RATE_DPS', 50.0)
SWERVE_LAT = cfg('SWERVE_LATERAL_MPS2', 2.5)
SURFACE_VERT = cfg('SURFACE_VERTICAL_MPS2', 3.0)
EMERGENCY_DECEL = cfg('EMERGENCY_DECEL_MPS2', -2.5)
ROTATION_MIN_KMH = cfg('ROTATION_MIN_SPEED_KMH', 15.0)
ROTATION_RESIDUAL = cfg('ROTATION_RESIDUAL_DPS', 15.0)
ROTATION_MIN_YAW = cfg('ROTATION_MIN_YAW_DPS', 10.0)
# normalisation ceilings (value at which intensity reaches 1.0)
MAX_DECEL = cfg('NORM_MAX_DECEL_MPS2', 9.0)
MAX_ACCEL = cfg('NORM_MAX_ACCEL_MPS2', 6.0)
MAX_STEER = cfg('NORM_MAX_STEER_RATE_DPS', 250.0)
MAX_LAT = cfg('NORM_MAX_LATERAL_MPS2', 8.0)
MAX_VERT = cfg('NORM_MAX_VERTICAL_MPS2', 10.0)
MAX_YAW_RESIDUAL = cfg('NORM_MAX_YAW_RESIDUAL_DPS', 60.0)
# risk formula weights
W_B, W_S, W_V, W_G = (cfg('WEIGHT_BRAKING', 0.35), cfg('WEIGHT_SWERVING', 0.25),
                      cfg('WEIGHT_VERTICAL', 0.20), cfg('WEIGHT_GRIP', 0.20))
# context
PREV_MAX_GAP_S = cfg('PREVIOUS_SAMPLE_MAX_GAP_SECONDS', 10.0)
VEHICLE_WINDOW_S = cfg('VEHICLE_MEDIAN_WINDOW_SECONDS', 60.0)
VERT_BASELINE_S = cfg('VERTICAL_BASELINE_WINDOW_SECONDS', 30.0)
RECENT_S = cfg('RECENT_HISTORY_SECONDS', 30.0)
FREQ_S = cfg('ANOMALY_FREQUENCY_WINDOW_SECONDS', 300.0)
FLEET_WINDOW_S = cfg('FLEET_SPEED_WINDOW_SECONDS', 180.0)
FLEET_MIN_VEHICLES = cfg('FLEET_MIN_OTHER_VEHICLES', 2)
CONGESTION_KMH = cfg('CONGESTION_SPEED_KMH', 20.0)
CONGESTION_DISCOUNT = cfg('CONGESTION_BRAKING_DISCOUNT', 0.6)
STREAK_GAP_S = cfg('ANOMALY_STREAK_MAX_GAP_SECONDS', 3.0)
# --- driver monitoring ---------------------------------------------------------
DRIVER_WINDOW_S = cfg('DRIVER_WINDOW_SECONDS', 60.0)
MAX_SAMPLE_GAP_S = cfg('DRIVER_MAX_SAMPLE_GAP_SECONDS', 3.0)
MOVING_KMH = cfg('MOVING_SPEED_KMH', 5.0)
FACE_MIN = cfg('FACE_VISIBILITY_MIN_PCT', 60.0)
PERCLOS_MIN_VALID_S = cfg('PERCLOS_MIN_VALID_SECONDS', 30.0)
PERCLOS_FATIGUE = cfg('PERCLOS_FATIGUE_RATIO', 0.15)
LONG_BLINK_MS = cfg('LONG_BLINK_MS', 400.0)
LONG_BLINK_COUNT = cfg('LONG_BLINK_COUNT', 3)
EYES_CLOSED_SUSTAINED_S = cfg('EYES_CLOSED_SUSTAINED_SECONDS', 2.0)
PHONE_SUSTAINED_S = cfg('PHONE_SUSTAINED_SECONDS', 3.0)
HEAD_YAW_MAX = cfg('HEAD_YAW_DISTRACTION_DEG', 30.0)
HEAD_PITCH_MAX = cfg('HEAD_PITCH_DISTRACTION_DEG', 20.0)
HEAD_SUSTAINED_S = cfg('HEAD_POSE_SUSTAINED_SECONDS', 3.0)
SEATBELT_SUSTAINED_S = cfg('SEATBELT_SUSTAINED_SECONDS', 5.0)
DRIVER_REPEAT_S = cfg('DRIVER_RISK_REPEAT_SECONDS', 30.0)
CORRELATION_S = cfg('DRIVER_CORRELATION_SECONDS', 5.0)

ROAD_RULES = {'road_surface_anomaly', 'possible_traction_loss', 'abnormal_rotation'}
FAMILIES = {'harsh_braking': 'braking', 'emergency_braking_evidence': 'braking',
            'harsh_acceleration': 'acceleration', 'sudden_swerve': 'swerve',
            'road_surface_anomaly': 'surface', 'possible_traction_loss': 'grip',
            'abnormal_rotation': 'grip'}
CAUSAL_CONDITIONS = ('phone_distraction', 'possible_fatigue', 'visual_distraction')


def _anomaly(rule, intensity, values, thresholds, **extra):
    item = {'rule': rule, 'family': FAMILIES[rule], 'intensity': r(clamp01(intensity)),
            'severity': severity_label(clamp01(intensity)), 'values': values, 'thresholds': thresholds}
    item.update(extra)
    return item


def _vehicle_rules(e, prev, ctx, v_comp):
    along = e['longitudinal_acceleration_mps2']
    lat = e['lateral_acceleration_mps2']
    sr = e['steering_rate_deg_per_sec']
    yaw = e['yaw_rate_deg_per_sec']
    speed = e['speed_kmh']
    out = []

    if along < HARSH_BRAKE:
        corroboration = []
        if e['brake_pressure_bar'] >= BRAKE_PRESSURE_MIN:
            corroboration.append('brake_pressure')
        if e['brake_pedal_position_pct'] >= BRAKE_PEDAL_MIN:
            corroboration.append('brake_pedal')
        if ctx['speed_drop_decel_mps2'] is not None and ctx['speed_drop_decel_mps2'] >= SPEED_DROP_DECEL_MIN:
            corroboration.append('speed_reduction')
        if corroboration:
            intensity = clamp01(abs(along) / MAX_DECEL)
            if ctx['traffic_context'] == 'consistent_with_congestion':
                intensity *= CONGESTION_DISCOUNT
            out.append(_anomaly('harsh_braking', intensity,
                                {'longitudinal_acceleration_mps2': along,
                                 'brake_pressure_bar': e['brake_pressure_bar'],
                                 'brake_pedal_position_pct': e['brake_pedal_position_pct'],
                                 'speed_drop_kmh': ctx['speed_drop_kmh'],
                                 'speed_drop_decel_mps2': ctx['speed_drop_decel_mps2']},
                                {'longitudinal_acceleration_mps2': HARSH_BRAKE,
                                 'brake_pressure_bar': BRAKE_PRESSURE_MIN,
                                 'brake_pedal_position_pct': BRAKE_PEDAL_MIN,
                                 'speed_drop_decel_mps2': SPEED_DROP_DECEL_MIN},
                                corroboration=corroboration, traffic_context=ctx['traffic_context']))
        else:
            ctx['uncorroborated_deceleration'] = True
    if e['abs_active'] and along < EMERGENCY_DECEL:
        out.append(_anomaly('emergency_braking_evidence', abs(along) / MAX_DECEL,
                            {'abs_active': True, 'longitudinal_acceleration_mps2': along},
                            {'abs_active': True, 'longitudinal_acceleration_mps2': EMERGENCY_DECEL}))
    if along > HARSH_ACCEL:
        out.append(_anomaly('harsh_acceleration', along / MAX_ACCEL,
                            {'longitudinal_acceleration_mps2': along},
                            {'longitudinal_acceleration_mps2': HARSH_ACCEL}))
    if abs(sr) > SWERVE_STEER and abs(lat) > SWERVE_LAT:
        out.append(_anomaly('sudden_swerve', (clamp01(abs(sr) / MAX_STEER) + clamp01(abs(lat) / MAX_LAT)) / 2,
                            {'steering_rate_deg_per_sec': sr, 'lateral_acceleration_mps2': lat},
                            {'steering_rate_deg_per_sec': SWERVE_STEER, 'lateral_acceleration_mps2': SWERVE_LAT}))
    if abs(v_comp) > SURFACE_VERT:
        out.append(_anomaly('road_surface_anomaly', abs(v_comp) / MAX_VERT,
                            {'vertical_acceleration_mps2': e['vertical_acceleration_mps2'],
                             'gravity_compensated_vertical_mps2': r(v_comp),
                             'vertical_baseline_mps2': ctx['vertical_baseline_mps2']},
                            {'gravity_compensated_vertical_mps2': SURFACE_VERT}))
    if e['traction_control_active']:
        out.append(_anomaly('possible_traction_loss', 0.5 + 0.5 * clamp01(abs(lat) / MAX_LAT),
                            {'traction_control_active': True, 'lateral_acceleration_mps2': lat},
                            {'traction_control_active': True}))
    if speed >= ROTATION_MIN_KMH:
        expected = math.degrees(lat / (speed / 3.6))  # steady-state yaw rate a_lat / v
        residual = abs(yaw - expected)
        if residual > ROTATION_RESIDUAL and abs(yaw) > ROTATION_MIN_YAW:
            out.append(_anomaly('abnormal_rotation', residual / MAX_YAW_RESIDUAL,
                                {'yaw_rate_deg_per_sec': yaw, 'expected_yaw_rate_deg_per_sec': r(expected),
                                 'residual_deg_per_sec': r(residual), 'speed_kmh': speed},
                                {'residual_deg_per_sec': ROTATION_RESIDUAL,
                                 'yaw_rate_deg_per_sec': ROTATION_MIN_YAW, 'speed_kmh': ROTATION_MIN_KMH}))
    return out


def _welford_z(stat, x):
    """Compute online z-score from [count, mean, m2] when >= 20 baseline samples exist."""
    n, mean, m2 = stat
    if n < 20:
        return None
    std = math.sqrt(m2 / (n - 1))
    if std < 0.05:
        return None
    return r((x - mean) / std, 2)


def _welford_update(stat, x):
    """Update Welford online mean and M2 in O(1) space."""
    n, mean, m2 = stat
    n += 1
    delta = x - mean
    mean += delta / n
    m2 += delta * (x - mean)
    stat[0], stat[1], stat[2] = n, mean, m2


def _context(veh, e, t, zone_state, asset):
    hist = veh['hist']
    prev = next((h for h in reversed(hist) if h[0] < t), None)
    if prev is not None and t - prev[0] > PREV_MAX_GAP_S:
        prev = None
    speed = e['speed_kmh']
    ctx = {'previous_speed_kmh': r(prev[1]) if prev else None,
           'speed_drop_kmh': r(prev[1] - speed) if prev else None,
           'sample_gap_s': r(t - prev[0]) if prev else None,
           'speed_drop_decel_mps2': r((prev[1] - speed) / 3.6 / (t - prev[0])) if prev and t > prev[0] else None}
    window = [h[1] for h in hist if h[0] >= t - VEHICLE_WINDOW_S] + [speed]
    ctx['rolling_median_speed_kmh'] = r(median(window))
    recent = [h for h in hist if h[0] >= t - RECENT_S]
    ctx['recent_max_abs_longitudinal_mps2'] = r(max([abs(h[2]) for h in recent] + [abs(e['longitudinal_acceleration_mps2'])]))
    ctx['recent_max_abs_steering_rate_dps'] = r(max([abs(h[5]) for h in recent] + [abs(e['steering_rate_deg_per_sec'])]))
    ctx['recent_max_abs_lateral_mps2'] = r(max([abs(h[3]) for h in recent] + [abs(e['lateral_acceleration_mps2'])]))
    base = [h[4] for h in hist if h[0] >= t - VERT_BASELINE_S]
    ctx['vertical_baseline_mps2'] = r(median(base)) if len(base) >= 5 else 0.0

    # fleet speed in the same zone (H3 res 7 + neighbours), other vehicles only, latest per asset
    zone = cell(e['location']['latitude'], e['location']['longitude'], H3_ZONE_RES)
    latest = {}
    for z in ring(zone, 1):
        for zt, za, zs in zone_state.get(z, []):
            if za != asset and zt >= t - FLEET_WINDOW_S and (za not in latest or zt > latest[za][0]):
                latest[za] = (zt, zs)
    fleet = median([v[1] for v in latest.values()]) if len(latest) >= FLEET_MIN_VEHICLES else None
    ctx['fleet_zone_cell'] = zone
    ctx['fleet_zone_vehicles'] = len(latest)
    ctx['fleet_median_speed_kmh'] = r(fleet)
    ref = prev[1] if prev else speed
    if fleet is None:
        ctx['traffic_context'] = 'no_fleet_context'
    elif fleet < CONGESTION_KMH and ref < CONGESTION_KMH * 1.5:
        ctx['traffic_context'] = 'consistent_with_congestion'
    else:
        ctx['traffic_context'] = 'fleet_flowing'
    return ctx, zone


def _durations(samples):
    """Assign each sample the interval since the previous one; gaps > MAX are missing data."""
    out = []
    for i, s in enumerate(samples):
        gap = s[0] - samples[i - 1][0] if i else 0.0
        out.append(gap if 0 < gap <= MAX_SAMPLE_GAP_S else 0.0)
    return out


def _trailing(samples, durs, predicate):
    total = 0.0
    for s, d in zip(reversed(samples), reversed(durs)):
        if not predicate(s):
            break
        total += d
        if d == 0.0:  # first sample or a missing interval: continuity ends here
            break
    return total


def _driver(drv, e, t, speed):
    m = e.get('driver_monitoring')
    face = m['face_visibility_pct'] if m else None
    valid = bool(m) and face >= FACE_MIN
    moving = speed >= MOVING_KMH
    drv['s'].append([t, valid, bool(m and m['eyes_closed']), m['blink_duration_ms'] if m else None,
                     m['head_pose_yaw_deg'] if m else None, m['head_pose_pitch_deg'] if m else None,
                     bool(m and m['phone_detected']), moving, e['seatbelt_fastened']])
    drv['s'].sort(key=lambda s: s[0])
    drv['s'] = [s for s in drv['s'] if s[0] >= t - DRIVER_WINDOW_S]
    samples = drv['s']
    durs = _durations(samples)
    valid_dur = sum(d for s, d in zip(samples, durs) if s[1])
    closed_dur = sum(d for s, d in zip(samples, durs) if s[1] and s[2])
    span = max(samples[-1][0] - samples[0][0], 0.0)
    # continuity of valid monitoring over the time actually observed in this window
    coverage = valid_dur / span if span > 0 else (1.0 if valid else 0.0)
    gaps = [b[0] - a[0] for a, b in zip(samples, samples[1:])]
    perclos = closed_dur / valid_dur if valid_dur >= PERCLOS_MIN_VALID_S else None
    long_blinks = sum(1 for s in samples if s[1] and s[3] is not None and s[3] >= LONG_BLINK_MS)
    eyes_trailing = _trailing(samples, durs, lambda s: s[1] and s[2] and s[7])
    phone_trailing = _trailing(samples, durs, lambda s: s[1] and s[6] and s[7])
    head_trailing = _trailing(samples, durs, lambda s: s[1] and s[7] and (
        abs(s[4]) > HEAD_YAW_MAX or abs(s[5]) > HEAD_PITCH_MAX))
    belt_trailing = _trailing(samples, durs, lambda s: s[7] and not s[8])

    quality = ('MISSING' if valid_dur == 0 else 'GOOD' if coverage >= 0.8
               else 'DEGRADED' if coverage >= 0.5 else 'POOR')
    conditions = {}
    fatigue_reasons = []
    if perclos is not None and perclos >= PERCLOS_FATIGUE:
        fatigue_reasons.append('perclos')
    if long_blinks >= LONG_BLINK_COUNT:
        fatigue_reasons.append('prolonged_blinks')
    if eyes_trailing >= EYES_CLOSED_SUSTAINED_S:
        fatigue_reasons.append('sustained_eye_closure')
    if fatigue_reasons:
        conditions['possible_fatigue'] = {'reasons': fatigue_reasons, 'eye_closure_ratio': r(perclos),
                                          'long_blinks_in_window': long_blinks,
                                          'eyes_closed_sustained_s': r(eyes_trailing),
                                          'thresholds': {'eye_closure_ratio': PERCLOS_FATIGUE,
                                                         'long_blink_ms': LONG_BLINK_MS,
                                                         'long_blink_count': LONG_BLINK_COUNT,
                                                         'eyes_closed_sustained_s': EYES_CLOSED_SUSTAINED_S}}
    if phone_trailing >= PHONE_SUSTAINED_S:
        conditions['phone_distraction'] = {'sustained_s': r(phone_trailing),
                                           'thresholds': {'sustained_s': PHONE_SUSTAINED_S, 'moving_kmh': MOVING_KMH}}
    if head_trailing >= HEAD_SUSTAINED_S:
        conditions['visual_distraction'] = {'sustained_s': r(head_trailing),
                                            'head_pose_yaw_deg': m['head_pose_yaw_deg'] if m else None,
                                            'head_pose_pitch_deg': m['head_pose_pitch_deg'] if m else None,
                                            'thresholds': {'yaw_deg': HEAD_YAW_MAX, 'pitch_deg': HEAD_PITCH_MAX,
                                                           'sustained_s': HEAD_SUSTAINED_S}}
    if belt_trailing >= SEATBELT_SUSTAINED_S:
        conditions['seatbelt_violation'] = {'sustained_s': r(belt_trailing),
                                            'thresholds': {'sustained_s': SEATBELT_SUSTAINED_S,
                                                           'moving_kmh': MOVING_KMH}}
    summary = {'monitoring_quality': quality, 'valid_observation_s': r(valid_dur),
               'window_span_s': r(span), 'coverage_ratio': r(coverage),
               'median_sample_interval_s': r(median(gaps)) if gaps else None,
               'eye_closure_ratio': r(perclos),
               'eye_closure_ratio_note': None if perclos is not None else
               f'needs >= {PERCLOS_MIN_VALID_S}s of valid observations in {DRIVER_WINDOW_S}s window',
               'face_visibility_pct': face, 'conditions': conditions}
    return summary


def _attribution(anomalies, driver):
    if not anomalies:
        return None
    rules = {a['rule'] for a in anomalies}
    road = bool(rules & ROAD_RULES)
    ambiguous = bool(rules - ROAD_RULES)
    causal = any(c in driver['conditions'] for c in CAUSAL_CONDITIONS)
    if causal:
        return 'MIXED' if road else 'DRIVER_RELATED'
    if road and not ambiguous:
        return 'ROAD_RELATED'
    # Ambiguous manoeuvres (braking, swerving) with an observed, attentive driver point to an
    # external cause; without usable monitoring we cannot tell.
    if driver['monitoring_quality'] in ('GOOD', 'DEGRADED'):
        return 'ROAD_RELATED'
    return 'UNKNOWN'


def process(event, state, now, meta=None):
    rp = event['roadpulse']
    t = rp['event_time']
    asset = event['asset_id']
    veh = state.setdefault('veh', {}).setdefault(asset, {'hist': [], 'seen': {}, 'anoms': [], 'streak': {}})
    if rp['event_id'] in veh['seen']:
        return []  # replay after restart: idempotent
    veh['seen'][rp['event_id']] = t
    zones = state.setdefault('zone', {})
    ctx, zone = _context(veh, event, t, zones, asset)
    v_comp = event['vertical_acceleration_mps2'] - ctx['vertical_baseline_mps2']
    anomalies = _vehicle_rules(event, None, ctx, v_comp)

    B = max([a['intensity'] for a in anomalies if a['family'] == 'braking'] + [0.0])
    S = max([a['intensity'] for a in anomalies if a['family'] == 'swerve'] + [0.0])
    V = max([a['intensity'] for a in anomalies if a['family'] == 'surface'] + [0.0])
    G = max([a['intensity'] for a in anomalies if a['family'] == 'grip'] + [0.0])
    risk = 100 * (W_B * B + W_S * S + W_V * V + W_G * G)
    peak = max([a['intensity'] for a in anomalies] + [0.0])

    # frequency and duration of abnormal events
    for a in anomalies:
        veh['anoms'].append([t, a['rule']])
        st = veh['streak'].get(a['rule'])
        veh['streak'][a['rule']] = [st[0], t] if st and t - st[1] <= STREAK_GAP_S else [t, t]
    veh['anoms'] = [x for x in veh['anoms'] if x[0] >= t - FREQ_S]
    freq = {}
    for _, rule in veh['anoms']:
        freq[rule] = freq.get(rule, 0) + 1
    for a in anomalies:
        st = veh['streak'][a['rule']]
        a['occurrences_in_window'] = freq[a['rule']]
        a['current_streak_s'] = r(st[1] - st[0])
    ctx['anomaly_frequency'] = {'window_s': FREQ_S, 'counts': freq}

    # driver-level window: asset + driver + trip
    dkey = f"{asset}|{event['driver_id']}|{event['trip_id']}"
    drv = state.setdefault('drv', {}).setdefault(dkey, {'s': [], 'active': {}, 'emitted': {}})
    driver = _driver(drv, event, t, event['speed_kmh'])
    correlations = []
    for cond in CAUSAL_CONDITIONS:
        if cond in driver['conditions']:
            for a in anomalies:
                if a['family'] in ('braking', 'swerve', 'grip'):
                    correlations.append({'condition': cond, 'anomaly': a['rule'],
                                         'note': f'{cond} was active when {a["rule"]} occurred'})
    driver['correlations'] = correlations
    attribution = _attribution(anomalies, driver)

    # update rolling vehicle, adaptive Welford baseline (on non-anomalous samples), and zone history
    welford = veh.setdefault('welford', {'along': [0, 0.0, 0.0], 'vert': [0, 0.0, 0.0], 'lat': [0, 0.0, 0.0]})
    z_along = _welford_z(welford['along'], event['longitudinal_acceleration_mps2'])
    z_vert = _welford_z(welford['vert'], v_comp)
    z_lat = _welford_z(welford['lat'], event['lateral_acceleration_mps2'])
    zs = [abs(z) for z in (z_along, z_vert, z_lat) if z is not None]
    ctx['adaptive_baseline'] = {
        'sample_count': welford['along'][0],
        'longitudinal_z': z_along,
        'vertical_z': z_vert,
        'lateral_z': z_lat,
        'statistical_outlier': bool(zs and max(zs) >= 3.0),
    }
    if not anomalies:
        _welford_update(welford['along'], event['longitudinal_acceleration_mps2'])
        _welford_update(welford['vert'], v_comp)
        _welford_update(welford['lat'], event['lateral_acceleration_mps2'])

    veh['hist'].append([t, event['speed_kmh'], event['longitudinal_acceleration_mps2'],
                        event['lateral_acceleration_mps2'], event['vertical_acceleration_mps2'],
                        event['steering_rate_deg_per_sec'], event['yaw_rate_deg_per_sec']])
    veh['hist'].sort(key=lambda h: h[0])
    zones.setdefault(zone, []).append([t, asset, event['speed_kmh']])

    lat, lon = event['location']['latitude'], event['location']['longitude']
    geo_cell = cell(lat, lon)
    dbucket = direction_bucket(rp['heading_deg'])
    record = dict(event)
    record['roadpulse'] = dict(rp)
    record['roadpulse'].update({
        'analysis': {
            'rule_version': RULE_VERSION,
            'anomalies': anomalies,
            'intensities': {'B': r(B), 'S': r(S), 'V': r(V), 'G': r(G)},
            'risk_score': r(risk, 2),
            'peak_intensity': r(peak),
            'severity': severity_label(max(peak, risk / 100)) if anomalies else 'NONE',
            'weights': {'B': W_B, 'S': W_S, 'V': W_V, 'G': W_G},
            'context': ctx,
            'driver': driver,
            'risk_attribution': attribution,
        },
        'geo': {'cell_id': geo_cell, 'h3_resolution': H3_RES,
                'direction_bucket': dbucket, 'heading_deg': rp['heading_deg'],
                'note': 'H3 cell is a geographic area, not a verified road segment'},
        'intelligence_processed_at': iso(now),
    })
    outputs = [('enriched', f'{geo_cell}|{"x" if dbucket is None else dbucket}', record)]
    outputs.extend(_driver_outputs(drv, dkey, event, t, now, driver, anomalies))
    return outputs


def _driver_outputs(drv, dkey, event, t, now, driver, anomalies):
    out = []
    active = driver['conditions']
    for cond, detail in active.items():
        since = drv['active'].get(cond, t)
        drv['active'][cond] = since
        last = drv['emitted'].get(cond)
        if last is None or t - last >= DRIVER_REPEAT_S:
            drv['emitted'][cond] = t
            out.append(_driver_record(dkey, event, cond, 'ACTIVE', since, t, now, detail, driver, anomalies))
    for cond in [c for c in drv['active'] if c not in active]:
        since = drv['active'].pop(cond)
        drv['emitted'].pop(cond, None)
        out.append(_driver_record(dkey, event, cond, 'CLEARED', since, t, now, None, driver, anomalies))
    return out


def _driver_record(dkey, event, cond, status, since, t, now, detail, driver, anomalies):
    return ('driver-risks', dkey, {
        'schema_version': '1.0', 'event_type': 'driver_risk',
        'id': stable_id(dkey, cond, status, since, t),
        'asset_id': event['asset_id'], 'driver_id': event['driver_id'], 'trip_id': event['trip_id'],
        'condition': cond, 'status': status, 'since': iso(since), 'timestamp': event['timestamp'],
        'duration_s': r(t - since), 'detail': detail,
        'monitoring_quality': driver['monitoring_quality'], 'eye_closure_ratio': driver['eye_closure_ratio'],
        'speed_kmh': event['speed_kmh'], 'location': event['location'],
        'concurrent_vehicle_anomalies': [a['rule'] for a in anomalies],
        'correlations': driver['correlations'], 'rule_version': RULE_VERSION, 'processed_at': iso(now)})


def tick(state, now):
    keep = max(VEHICLE_WINDOW_S, VERT_BASELINE_S, FREQ_S, RECENT_S) + 10
    for asset, veh in list(state.get('veh', {}).items()):
        veh['hist'] = [h for h in veh['hist'] if h[0] >= now - VEHICLE_WINDOW_S - 10]
        veh['seen'] = {k: v for k, v in veh['seen'].items() if v >= now - 300}
        veh['anoms'] = [a for a in veh['anoms'] if a[0] >= now - FREQ_S]
        veh['streak'] = {k: v for k, v in veh['streak'].items() if v[1] >= now - keep}
        if not veh['hist'] and not veh['seen']:
            del state['veh'][asset]
    for z, items in list(state.get('zone', {}).items()):
        items[:] = [i for i in items if i[0] >= now - FLEET_WINDOW_S]
        if not items:
            del state['zone'][z]
    for k, drv in list(state.get('drv', {}).items()):
        drv['s'] = [s for s in drv['s'] if s[0] >= now - DRIVER_WINDOW_S]
        if not drv['s'] and not drv['active']:
            del state['drv'][k]
    return []
