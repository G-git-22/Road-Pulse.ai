"""Local unit/integration tests. Synthetic events live only in this file, never in Kafka."""
import copy
import json
import math
import time

import pytest

from roadpulse import advisory, collective, intelligence, quality
from roadpulse.common import BadEvent, iso

T0 = time.time()
BASE = {
    'schema_version': '1.0', 'event_type': 'driver_telemetry', 'asset_id': 'TRUCK_031',
    'asset_type': 'heavy_vehicle', 'device_id': 'DMS_031', 'driver_id': 'DRV_314', 'trip_id': 'TRIP_9081',
    'timestamp': iso(T0), 'speed_kmh': 76.87, 'accelerator_position_pct': 35.43,
    'brake_pedal_position_pct': 0, 'brake_pressure_bar': 0, 'steering_angle_deg': 1.29,
    'steering_rate_deg_per_sec': 2.3, 'longitudinal_acceleration_mps2': 0.09,
    'lateral_acceleration_mps2': 0.29, 'vertical_acceleration_mps2': -0.13, 'yaw_rate_deg_per_sec': -0.33,
    'abs_active': False, 'traction_control_active': False, 'seatbelt_fastened': True,
    'driver_monitoring': {'eyes_closed': False, 'blink_duration_ms': 172, 'head_pose_yaw_deg': -7.68,
                          'head_pose_pitch_deg': -4.19, 'phone_detected': False, 'face_visibility_pct': 97},
    'location': {'latitude': 12.9285, 'longitude': 77.633117},
}


def ev(t=T0, **changes):
    e = copy.deepcopy(BASE)
    e['timestamp'] = iso(t)
    for k, v in changes.items():
        if k in ('lat', 'lon'):
            e['location']['latitude' if k == 'lat' else 'longitude'] = v
        elif k.startswith('dm_'):
            e['driver_monitoring'][k[3:]] = v
        else:
            e[k] = v
    return e


def through_quality(events, qs=None, now=None):
    qs = {} if qs is None else qs
    out = []
    for e in events:
        res = quality.process(e, qs, now or (quality.parse_time(e['timestamp']) + 0.05))
        out.extend(rec for topic, _, rec in res if topic == 'validated')
    return out


def through_intel(validated, st=None):
    st = {} if st is None else st
    enriched, risks = [], []
    for v in validated:
        for topic, _, rec in intelligence.process(v, st, v['roadpulse']['event_time'] + 0.1):
            (enriched if topic == 'enriched' else risks).append(rec)
    return enriched, risks


# ---------------------------------------------------------------- quality gate
def test_valid_event_preserves_all_original_fields():
    [rec] = through_quality([ev()])
    for k, v in BASE.items():
        if k != 'timestamp':
            assert rec[k] == v
    rp = rec['roadpulse']
    assert rp['event_id'] and rp['heading_deg'] is None and rp['monitoring_present']


@pytest.mark.parametrize('bad, msg', [
    (dict(lat=98.0), 'latitude'), (dict(lon=-181.0), 'longitude'), (dict(speed_kmh=-1.0), 'speed_kmh'),
    (dict(brake_pressure_bar=-0.5), 'brake_pressure_bar'), (dict(accelerator_position_pct=101), 'accelerator'),
    (dict(brake_pedal_position_pct=-3), 'brake_pedal'), (dict(speed_kmh='70'), 'speed_kmh'),
    (dict(abs_active='false'), 'abs_active'), (dict(dm_face_visibility_pct=140), 'face_visibility'),
    (dict(speed_kmh=float('nan')), 'speed_kmh'), (dict(event_type='other'), 'event_type'),
    (dict(timestamp='yesterday'), 'timestamp')])
def test_schema_violations_go_to_dlq(bad, msg):
    with pytest.raises(BadEvent, match=msg):
        quality.process(ev(**bad), {}, T0)


def test_missing_field_and_non_object():
    e = ev()
    del e['trip_id']
    with pytest.raises(BadEvent, match='trip_id'):
        quality.process(e, {}, T0)
    with pytest.raises(BadEvent):
        quality.process([1, 2], {}, T0)


def test_duplicate_dropped_and_timestamp_windows():
    st = {}
    assert quality.process(ev(), st, T0)
    assert quality.process(ev(), st, T0) == []
    with pytest.raises(BadEvent, match='future'):
        quality.process(ev(T0 + 60), {}, T0)
    with pytest.raises(BadEvent, match='late event'):
        quality.process(ev(T0 - 600), {}, T0)
    st2 = {}
    quality.process(ev(T0), st2, T0)
    with pytest.raises(BadEvent, match='watermark'):
        quality.process(ev(T0 - 30), st2, T0)
    [rec] = through_quality([ev(T0 - 3)], st2, T0)  # within lateness allowance
    assert rec['roadpulse']['out_of_order'] is True


def test_impossible_gps_and_heading():
    st = {}
    quality.process(ev(T0), st, T0)
    with pytest.raises(BadEvent, match='impossible GPS'):
        quality.process(ev(T0 + 1, lat=12.95), st, T0 + 1)  # ~2.4 km in 1 s
    [rec] = through_quality([ev(T0 + 1, lat=12.9287)], st, T0 + 1)  # ~22 m north
    assert rec['roadpulse']['heading_reliable'] and abs(rec['roadpulse']['heading_deg']) < 1


# ---------------------------------------------------------------- intelligence
def drive(n, start=T0 - 40, **changes):
    return [ev(start + i, lat=12.9285 + i * 0.0002, **changes) for i in range(n)]


def test_harsh_braking_needs_corroboration_and_risk_formula():
    events = drive(10)
    events.append(ev(T0 - 30, lat=12.9285 + 10 * 0.0002, longitudinal_acceleration_mps2=-6.3,
                     brake_pressure_bar=42.0, brake_pedal_position_pct=70, speed_kmh=60.0))
    enriched, _ = through_intel(through_quality(events))
    a = enriched[-1]['roadpulse']['analysis']
    hb = next(x for x in a['anomalies'] if x['rule'] == 'harsh_braking')
    assert set(hb['corroboration']) >= {'brake_pressure', 'brake_pedal', 'speed_reduction'}
    assert hb['values']['longitudinal_acceleration_mps2'] == -6.3 and hb['thresholds']
    assert a['context']['speed_drop_kmh'] == pytest.approx(76.87 - 60.0, abs=1e-3)
    assert a['risk_score'] == pytest.approx(100 * 0.35 * a['intensities']['B'], abs=0.02)
    assert a['risk_attribution'] == 'ROAD_RELATED'
    uncorroborated = through_intel(through_quality([ev(longitudinal_acceleration_mps2=-4.0)]))[0][0]
    assert not uncorroborated['roadpulse']['analysis']['anomalies']
    assert uncorroborated['roadpulse']['analysis']['context']['uncorroborated_deceleration']


def test_other_vehicle_rules():
    events = drive(8)
    t = T0 - 32
    events += [ev(t, lat=12.9302, steering_rate_deg_per_sec=-120.0, lateral_acceleration_mps2=4.2),
               ev(t + 1, lat=12.9304, vertical_acceleration_mps2=5.4),
               ev(t + 2, lat=12.9306, traction_control_active=True, lateral_acceleration_mps2=1.0),
               ev(t + 3, lat=12.9308, abs_active=True, longitudinal_acceleration_mps2=-3.0),
               ev(t + 4, lat=12.9310, yaw_rate_deg_per_sec=35.0, lateral_acceleration_mps2=0.2),
               ev(t + 5, lat=12.9312, longitudinal_acceleration_mps2=3.8)]
    enriched, _ = through_intel(through_quality(events))
    rules = [[x['rule'] for x in e['roadpulse']['analysis']['anomalies']] for e in enriched[-6:]]
    assert rules == [['sudden_swerve'], ['road_surface_anomaly'], ['possible_traction_loss'],
                     ['emergency_braking_evidence'], ['abnormal_rotation'], ['harsh_acceleration']]
    surface = enriched[-5]['roadpulse']['analysis']
    assert surface['risk_attribution'] == 'ROAD_RELATED' and surface['intensities']['V'] > 0


def test_driver_windows_phone_fatigue_and_missing_monitoring():
    events = drive(45, dm_eyes_closed=False)
    for i, e in enumerate(events):
        if i >= 30:
            e['driver_monitoring']['phone_detected'] = True
        if i % 4 == 0:
            e['driver_monitoring']['eyes_closed'] = True
            e['driver_monitoring']['blink_duration_ms'] = 520
    enriched, risks = through_intel(through_quality(events))
    d = enriched[-1]['roadpulse']['analysis']['driver']
    assert d['eye_closure_ratio'] == pytest.approx(0.25, abs=0.05)
    assert {'possible_fatigue', 'phone_distraction'} <= set(d['conditions'])
    assert {r['condition'] for r in risks if r['status'] == 'ACTIVE'} >= {'possible_fatigue', 'phone_distraction'}
    # missing monitoring is never "attentive"
    no_dm = drive(5)
    for e in no_dm:
        e.pop('driver_monitoring')
    no_dm[-1]['longitudinal_acceleration_mps2'] = -6.0
    no_dm[-1]['brake_pressure_bar'] = 40.0
    e2, _ = through_intel(through_quality(no_dm))
    a = e2[-1]['roadpulse']['analysis']
    assert a['driver']['monitoring_quality'] == 'MISSING' and a['risk_attribution'] == 'UNKNOWN'


def test_seatbelt_and_attribution_driver_related():
    events = drive(10, seatbelt_fastened=False)
    for e in events:
        e['driver_monitoring']['phone_detected'] = True
    events[-1]['steering_rate_deg_per_sec'] = 90.0
    events[-1]['lateral_acceleration_mps2'] = 3.4
    enriched, _ = through_intel(through_quality(events))
    a = enriched[-1]['roadpulse']['analysis']
    assert 'seatbelt_violation' in a['driver']['conditions']
    assert a['risk_attribution'] == 'DRIVER_RELATED' and a['driver']['correlations']


# ---------------------------------------------------------------- collective + advisory
def fleet(n_braking, n_normal, t, extra_repeats=0):
    """Vehicles moving north through the same H3 area; some brake hard."""
    out = []
    for v in range(n_braking + n_normal):
        for i in range(4):
            e = ev(t + i, asset_id=f'TRUCK_{v:03d}', device_id=f'DMS_{v:03d}', lat=12.9285 + i * 0.00015,
                   lon=77.633117 + v * 0.00003)
            if v < n_braking and i == 3:
                e.update(longitudinal_acceleration_mps2=-6.5, brake_pressure_bar=45.0, speed_kmh=50.0)
            out.append(e)
        if v < n_braking:
            for k in range(extra_repeats):
                e = ev(t + 4 + k, asset_id=f'TRUCK_{v:03d}', device_id=f'DMS_{v:03d}',
                       lat=12.9285 + (4 + k) * 0.00015, lon=77.633117 + v * 0.00003,
                       longitudinal_acceleration_mps2=-6.0, brake_pressure_bar=40.0, speed_kmh=40.0)
                out.append(e)
    return sorted(out, key=lambda e: e['timestamp'])


def run_collective(enriched, cs=None):
    cs = {} if cs is None else cs
    eps = []
    for e in enriched:
        eps += [rec for _, _, rec in collective.process(e, cs, e['roadpulse']['event_time'] + 0.2)]
    return eps, cs


def test_episode_elevated_watch_and_stale():
    t = T0 - 60
    enriched, _ = through_intel(through_quality(fleet(3, 2, t, extra_repeats=3)))
    eps, cs = run_collective(enriched)
    last = eps[-1]
    assert last['status'] == 'ELEVATED' and last['unique_affected_vehicles'] == 3
    assert last['total_observed_vehicles'] == 5 and last['affected_ratio'] == pytest.approx(0.6)
    assert last['contributing_assets'] == ['TRUCK_000', 'TRUCK_001', 'TRUCK_002']
    assert last['evidence'][0]['triggered_rules'][0]['thresholds'] and last['rule_version']
    assert last['evidence_level'] == 'HIGH' and last['risk_attribution'] == 'ROAD_RELATED'
    json.dumps(cs)  # state must be snapshot-able
    stale = [rec for _, _, rec in collective.tick(cs, t + 400)]
    assert stale and stale[-1]['status'] == 'STALE' and 'does not confirm' in stale[-1]['explanation']
    assert collective.tick(cs, t + 410) == [] and not cs['episodes']
    # one vehicle repeating anomalies stays WATCH
    e1, _ = through_intel(through_quality(fleet(1, 3, t, extra_repeats=5)))
    eps1, _ = run_collective(e1)
    assert {e['status'] for e in eps1} == {'WATCH'} and eps1[-1]['unique_affected_vehicles'] == 1


def test_advisory_for_approaching_vehicle_only():
    t = T0 - 20
    enriched, _ = through_intel(through_quality(fleet(3, 1, t)))
    eps, _ = run_collective(enriched)
    hazard = next(e for e in reversed(eps) if e['status'] == 'ELEVATED')
    st = {}
    now = T0
    assert advisory.process(hazard, st, now) == []
    hlat = hazard['location']['latitude']
    approaching = [ev(now - 1 + i, asset_id='TRUCK_900', device_id='D900', lat=hlat - 0.009 + i * 0.0003)
                   for i in range(2)]
    receding = [ev(now - 1 + i, asset_id='TRUCK_901', device_id='D901', lat=hlat + 0.002 + i * 0.0003)
                for i in range(2)]
    qs, out = {}, []
    for e in approaching + receding:
        for rec in through_quality([e], qs, now):
            out += advisory.process(rec, st, now)
    assert [o[2]['asset_id'] for o in out] == ['TRUCK_900']
    adv = out[0][2]
    assert 900 < adv['distance_m'] < 1100 and adv['eta_seconds'] == pytest.approx(
        adv['distance_m'] / (76.87 / 3.6), rel=1e-3)
    assert adv['advisory_type'] == 'PROXIMITY_POTENTIAL_HAZARD' and adv['relative_bearing_deg'] < 5
    again = through_quality([ev(now + 1, asset_id='TRUCK_900', device_id='D900', lat=hlat - 0.0084)], qs, now + 1)
    assert advisory.process(again[0], st, now + 1) == []  # deduplicated by asset_id + episode_id


def test_haversine_sanity():
    from roadpulse.common import haversine_m
    assert haversine_m(0, 0, 0, 1) == pytest.approx(2 * math.pi * 6371008.8 / 360, rel=1e-6)


def test_runtime_snapshot_zlib_round_trip_and_budget(monkeypatch):
    from roadpulse import runtime

    state = {
        'episodes': {'ep-1': {'status': 'ELEVATED', 'affected': ['T1', 'T2', 'T3']}},
        'seen_ids': {'evt-1': 1700000000.0},
    }
    blob = runtime.encode_snapshot(state, saved_at_ns=123456789)
    restored = runtime.decode_snapshot(blob)
    assert restored['saved_at'] == 123456789
    assert restored['state'] == state

    monkeypatch.setattr(runtime, 'MAX_STATE_BYTES', 10)
    with pytest.raises(RuntimeError, match='exceeds budget'):
        runtime.encode_snapshot(state)


def test_welford_adaptive_baseline_detects_statistical_outlier():
    ist = {}
    t0 = 1700000000.0
    for i in range(25):
        v = quality.process(make_event(t=t0 + i, longitudinal_acceleration_mps2=0.1 if i % 2 == 0 else -0.1), {}, t0 + i + 0.1)[0][2]
        out = intelligence.process(v, ist, t0 + i + 0.2)
    v_spike = quality.process(make_event(t=t0 + 25, longitudinal_acceleration_mps2=-4.5, brake_pressure_bar=40.0, brake_pedal_position_pct=60.0), {}, t0 + 25.1)[0][2]
    enriched = [rec for topic, _, rec in intelligence.process(v_spike, ist, t0 + 25.2) if topic == 'enriched'][0]
    ab = enriched['roadpulse']['analysis']['context']['adaptive_baseline']
    assert ab['sample_count'] == 25
    assert ab['statistical_outlier'] is True
    assert abs(ab['longitudinal_z']) >= 3.0


def test_collective_shockwave_propagation_across_adjacent_cells():
    cs = {}
    t0 = 1700000000.0
    # Adjacent cell (~350m away, within ring-2) has an active braking episode
    v_adj = quality.process(make_event(asset_id='T_ADJ', t=t0, lat=12.903, lon=77.600, longitudinal_acceleration_mps2=-4.6, brake_pressure_bar=40.0, brake_pedal_position_pct=60.0), {}, t0 + 0.1)[0][2]
    enr_adj = [rec for topic, _, rec in intelligence.process(v_adj, {}, t0 + 0.2) if topic == 'enriched'][0]
    collective.process(enr_adj, cs, t0 + 0.3)

    # Anchor cell reaches ELEVATED with 3 distinct vehicles -> propagation.shockwave_detected is True
    eps = []
    ist = {}
    for idx in range(3):
        ev = quality.process(make_event(asset_id=f'T_{idx}', t=t0 + 1 + idx, lat=12.900, lon=77.600, longitudinal_acceleration_mps2=-4.6, brake_pressure_bar=40.0, brake_pedal_position_pct=60.0), {}, t0 + 1 + idx + 0.1)[0][2]
        enr = [rec for topic, _, rec in intelligence.process(ev, ist, t0 + 1 + idx + 0.2) if topic == 'enriched'][0]
        eps.extend([rec for _, _, rec in collective.process(enr, cs, t0 + 1 + idx + 0.3)])
    elevated = [e for e in eps if e['status'] == 'ELEVATED']
    assert elevated
    assert elevated[-1]['propagation']['shockwave_detected'] is True
    assert elevated[-1]['propagation']['adjacent_active_episodes'] >= 1
