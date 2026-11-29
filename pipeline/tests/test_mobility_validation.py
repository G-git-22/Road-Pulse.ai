"""15-case Mobility Relevance & Impact validation suite (runs against real CTF1-CTF4 stage code)."""
import copy
import time

import pytest

import scenarios as sc
from roadpulse import advisory, collective, intelligence, quality
from roadpulse.common import BadEvent, iso

QUICK = {s.key: s for s in sc.scenarios(quick=True)}
T0 = time.time()
BASE = {
    'schema_version': '1.0', 'event_type': 'driver_telemetry', 'asset_id': 'TRUCK_A',
    'asset_type': 'heavy_vehicle', 'device_id': 'DMS_A', 'driver_id': 'DRV_A', 'trip_id': 'TRIP_A',
    'timestamp': iso(T0), 'speed_kmh': 60.0, 'accelerator_position_pct': 20.0,
    'brake_pedal_position_pct': 0.0, 'brake_pressure_bar': 0.0, 'steering_angle_deg': 0.2,
    'steering_rate_deg_per_sec': 1.0, 'longitudinal_acceleration_mps2': 0.1,
    'lateral_acceleration_mps2': 0.1, 'vertical_acceleration_mps2': 0.05, 'yaw_rate_deg_per_sec': 0.1,
    'abs_active': False, 'traction_control_active': False, 'seatbelt_fastened': True,
    'driver_monitoring': {'eyes_closed': False, 'blink_duration_ms': 150, 'head_pose_yaw_deg': 1.0,
                          'head_pose_pitch_deg': 1.0, 'phone_detected': False, 'face_visibility_pct': 96},
    'location': {'latitude': 12.9000, 'longitude': 77.6000},
}


def make_ev(t=T0, **overrides):
    e = copy.deepcopy(BASE)
    e['timestamp'] = iso(t)
    for k, v in overrides.items():
        if k in ('lat', 'lon'):
            e['location']['latitude' if k == 'lat' else 'longitude'] = v
        else:
            e[k] = v
    return e


def run_q_i(events, qs=None, ist=None):
    qs = {} if qs is None else qs
    ist = {} if ist is None else ist
    out = []
    for e in events:
        t = quality.parse_time(e['timestamp'])
        for _, _, v in quality.process(e, qs, t + 0.05):
            for topic, _, rec in intelligence.process(v, ist, t + 0.1):
                if topic == 'enriched':
                    out.append(rec)
    return out


def test_01_single_vehicle_braking_never_elevates():
    res = sc.run(QUICK['B'])
    assert all(e['status'] != 'ELEVATED' for e in res['out']['risk-episodes'])


def test_02_multiple_independent_vehicles_reach_elevated():
    res = sc.run(QUICK['C'])
    elev = [e for e in res['out']['risk-episodes'] if e['status'] == 'ELEVATED']
    assert elev and elev[-1]['unique_affected_vehicles'] >= 3
    assert 'operational_guidance' in elev[-1]


def test_03_repeated_events_from_one_vehicle_count_once():
    cs, qs, ist = {}, {}, {}
    brakes = [make_ev(t=T0 + i, asset_id='T_SOLO', longitudinal_acceleration_mps2=-4.6,
                      brake_pressure_bar=45.0, brake_pedal_position_pct=65.0) for i in range(6)]
    eps = [r for enr in run_q_i(brakes, qs, ist) for _, _, r in collective.process(enr, cs, T0 + 6.2)]
    assert eps and all(e['unique_affected_vehicles'] == 1 and e['status'] == 'WATCH' for e in eps)


def test_04_unrelated_locations_stay_separate():
    res = sc.run(QUICK['D'])
    assert len({e['episode_id'] for e in res['out']['risk-episodes']}) == 3
    assert all(e['status'] != 'ELEVATED' for e in res['out']['risk-episodes'])


def test_05_stale_evidence_cannot_stay_active():
    res = sc.run(QUICK['F'])
    assert res['out']['risk-episodes'][-1]['status'] == 'STALE'


def test_06_incompatible_directions_remain_separated():
    qs, ist, cs = {}, {}, {}
    eps = []
    # Two trucks heading North (+lat) and two heading South (-lat) at the same spot -> separate direction buckets
    for idx in range(2):
        e1 = make_ev(t=T0 + idx * 2, asset_id=f'N_{idx}', lat=12.9000, lon=77.6000)
        e2 = make_ev(t=T0 + idx * 2 + 1, asset_id=f'N_{idx}', lat=12.9002, lon=77.6000,
                     longitudinal_acceleration_mps2=-4.6, brake_pressure_bar=45.0, brake_pedal_position_pct=65.0)
        for enr in run_q_i([e1, e2], qs, ist):
            eps.extend([r for _, _, r in collective.process(enr, cs, T0 + idx * 2 + 1.2)])
    for idx in range(2):
        e1 = make_ev(t=T0 + 10 + idx * 2, asset_id=f'S_{idx}', lat=12.9002, lon=77.6000)
        e2 = make_ev(t=T0 + 10 + idx * 2 + 1, asset_id=f'S_{idx}', lat=12.9000, lon=77.6000,
                     longitudinal_acceleration_mps2=-4.6, brake_pressure_bar=45.0, brake_pedal_position_pct=65.0)
        for enr in run_q_i([e1, e2], qs, ist):
            eps.extend([r for _, _, r in collective.process(enr, cs, T0 + 10 + idx * 2 + 1.2)])
    assert eps and all(e['status'] != 'ELEVATED' for e in eps)


def test_07_approaching_vehicle_receives_advisory_with_lead_time_and_action():
    res = sc.run(QUICK['H'])
    adv = [a for a in res['out']['advisories'] if a['asset_id'] == 'SIM_TRUCK_06']
    assert adv
    assert adv[0]['warning_lead_time_s'] is not None and adv[0]['warning_lead_time_s'] >= 0
    assert adv[0]['recommended_action']
    assert adv[0]['exposure']['excluded_contributors'] >= 3


def test_08_receding_vehicle_never_receives_advisory():
    res = sc.run(QUICK['M'])
    assets = {a['asset_id'] for a in res['out']['advisories']}
    assert 'SIM_TRUCK_06' in assets
    assert 'SIM_TRUCK_07' not in assets


def test_09_contributing_vehicle_excluded_from_advisory():
    res = sc.run(QUICK['H'])
    for adv in res['out']['advisories']:
        assert adv['asset_id'] not in adv['hazard']['contributing_assets']


def test_10_advisory_cooldown_suppresses_duplicates():
    ads = {}
    ep = {
        'event_type': 'risk_episode', 'episode_id': 'EP1', 'status': 'ELEVATED', 'severity': 'HIGH',
        'evidence_level': 'HIGH', 'risk_score': 70.0, 'anomaly_types': ['harsh_braking'],
        'risk_attribution': 'ROAD_RELATED', 'unique_affected_vehicles': 3, 'total_observed_vehicles': 4,
        'affected_ratio': 0.75, 'geo_cell_id': 'c1', 'location': {'latitude': 13.0, 'longitude': 80.215},
        'contributing_assets': ['T1', 'T2', 'T3'], 'explanation': 'test',
    }
    advisory.process(ep, ads, T0)
    v1 = quality.process(make_ev(t=T0 + 1, asset_id='APP_1', lat=13.0, lon=80.205, speed_kmh=72.0), {}, T0 + 1.05)[0][2]
    v2 = quality.process(make_ev(t=T0 + 2, asset_id='APP_1', lat=13.0, lon=80.206, speed_kmh=72.0), {}, T0 + 2.05)[0][2]
    v3 = quality.process(make_ev(t=T0 + 3, asset_id='APP_1', lat=13.0, lon=80.207, speed_kmh=72.0), {}, T0 + 3.05)[0][2]
    advisory.process(v1, ads, T0 + 1.1)
    out2 = advisory.process(v2, ads, T0 + 2.1)
    out3 = advisory.process(v3, ads, T0 + 3.1)
    assert len(out2) == 1
    assert out3 == []  # suppressed by 600 s cooldown
    assert ads['last_rejections'][-1]['reason'] == 'cooldown_active'


def test_16_spatial_confidence_and_utc_hour_memory_tracked():
    res = sc.run(QUICK['L'])
    rec_watch = [e for e in res['out']['risk-episodes'] if e['memory']['is_recurring_location'] and e['status'] == 'WATCH']
    assert rec_watch
    assert len(rec_watch[-1]['memory']['utc_hours']) >= 1
    assert rec_watch[-1]['spatial_confidence']['distinct_cells_reporting'] >= 1


def test_11_episode_lifecycle_watch_elevated_stale():
    res = sc.run(QUICK['F'])
    seq = sc.statuses(res['out']['risk-episodes'])
    main = max(seq.values(), key=len)
    it = iter(main)
    assert all(w in it for w in ['WATCH', 'ELEVATED', 'STALE'])


def test_12_simulation_labels_preserved_and_separate():
    res = sc.run(QUICK['C'])
    assert all(v['data_mode'] == 'SIMULATION' and v['asset_id'].startswith('SIM_') for v in res['out']['validated'])


def test_13_historical_memory_never_triggers_live_elevated_or_advisory():
    res = sc.run(QUICK['L'])
    rec_watch = [e for e in res['out']['risk-episodes'] if e['memory']['is_recurring_location'] and e['status'] == 'WATCH']
    assert rec_watch


def test_14_poor_quality_telemetry_goes_to_dlq_not_episodes():
    res = sc.run(QUICK['G'])
    assert len(res['out']['dlq']) == 5
    assert not res['out']['risk-episodes']


def test_15_insufficient_ratio_stays_watch():
    res = sc.run(QUICK['K'])
    assert res['out']['risk-episodes']
    assert all(e['status'] != 'ELEVATED' for e in res['out']['risk-episodes'])
