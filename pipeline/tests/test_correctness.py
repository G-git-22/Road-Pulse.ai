"""Mathematical, boundary, property-invariant, and schema correctness tests for CTF1-CTF4."""
import copy
import math
import time

import pytest

from roadpulse import advisory, collective, intelligence, quality
from roadpulse.common import BadEvent, angle_diff, bearing_deg, haversine_m, iso

T0 = time.time()
BASE = {
    'schema_version': '1.0', 'event_type': 'driver_telemetry', 'asset_id': 'TRUCK_C1',
    'asset_type': 'heavy_vehicle', 'device_id': 'DMS_C1', 'driver_id': 'DRV_C1', 'trip_id': 'TRIP_C1',
    'timestamp': iso(T0), 'speed_kmh': 60.0, 'accelerator_position_pct': 20.0,
    'brake_pedal_position_pct': 0.0, 'brake_pressure_bar': 0.0, 'steering_angle_deg': 0.0,
    'steering_rate_deg_per_sec': 0.0, 'longitudinal_acceleration_mps2': 0.0,
    'lateral_acceleration_mps2': 0.0, 'vertical_acceleration_mps2': 0.0, 'yaw_rate_deg_per_sec': 0.0,
    'abs_active': False, 'traction_control_active': False, 'seatbelt_fastened': True,
    'driver_monitoring': {'eyes_closed': False, 'blink_duration_ms': 150, 'head_pose_yaw_deg': 0.0,
                          'head_pose_pitch_deg': 0.0, 'phone_detected': False, 'face_visibility_pct': 98},
    'location': {'latitude': 13.0000, 'longitude': 80.2000},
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


def test_ctf1_rejects_nan_and_inf_as_bad_event():
    for bad_val in (float('nan'), float('inf'), float('-inf')):
        e = make_ev(speed_kmh=bad_val)
        with pytest.raises(BadEvent):
            quality.process(e, {}, T0 + 0.05)
        e_loc = make_ev(lat=bad_val)
        with pytest.raises(BadEvent):
            quality.process(e_loc, {}, T0 + 0.05)


def test_geodesic_and_bearing_mathematical_invariants():
    assert haversine_m(13.0, 80.2, 13.0, 80.2) == 0.0
    d_ab = haversine_m(12.9, 77.6, 13.1, 80.2)
    d_ba = haversine_m(13.1, 80.2, 12.9, 77.6)
    assert d_ab == pytest.approx(d_ba, rel=1e-12)
    # 180 / -180 antimeridian wraparound
    assert haversine_m(0.0, 179.99, 0.0, -179.99) < 3000.0
    assert angle_diff(359.0, 1.0) == pytest.approx(2.0)
    assert angle_diff(1.0, 359.0) == pytest.approx(2.0)
    b = bearing_deg(13.0, 80.2, 13.0, 80.2)
    assert 0.0 <= b < 360.0


def test_ctf4_boundary_rejections_have_exact_traceable_reasons():
    ads = {}
    ep = {
        'event_type': 'risk_episode', 'episode_id': 'EP_BND', 'status': 'ELEVATED', 'severity': 'HIGH',
        'evidence_level': 'HIGH', 'risk_score': 70.0, 'anomaly_types': ['harsh_braking'],
        'risk_attribution': 'ROAD_RELATED', 'unique_affected_vehicles': 3, 'total_observed_vehicles': 4,
        'affected_ratio': 0.75, 'geo_cell_id': 'c1', 'location': {'latitude': 13.0, 'longitude': 80.2150},
        'contributing_assets': ['T1', 'T2', 'T3'], 'explanation': 'test',
    }
    advisory.process(ep, ads, T0)

    # Stationary (< 5 km/h) -> rejected as 'stationary'
    v_stat = quality.process(make_ev(t=T0 + 1, asset_id='V_STAT', lon=80.2100, speed_kmh=4.9), {}, T0 + 1.05)[0][2]
    assert advisory.process(v_stat, ads, T0 + 1.1) == []
    assert ads['last_rejections'][-1]['reason'] == 'stationary'

    # Outside radius (> 1500 m) -> rejected as 'outside_radius'
    v_far = quality.process(make_ev(t=T0 + 2, asset_id='V_FAR', lon=80.1950, speed_kmh=60.0), {}, T0 + 2.05)[0][2]
    assert advisory.process(v_far, ads, T0 + 2.1) == []
    assert ads['last_rejections'][-1]['reason'] == 'outside_radius'

    # Stale position (> 15 s) -> rejected as 'stale_position'
    v_stale = quality.process(make_ev(t=T0 - 20, asset_id='V_STALE', lon=80.2100, speed_kmh=60.0), {}, T0 - 19.95)[0][2]
    assert advisory.process(v_stale, ads, T0 + 3.0) == []
    assert ads['last_rejections'][-1]['reason'] == 'stale_position'


def test_collective_invariant_affected_never_exceeds_observed_and_dedupes_replays():
    qs, ist, cs = {}, {}, {}
    events = [make_ev(t=T0 + i, asset_id=f'T_{i}', longitudinal_acceleration_mps2=-4.6,
                      brake_pressure_bar=45.0, brake_pedal_position_pct=65.0) for i in range(3)]
    eps = []
    for e in events:
        t = quality.parse_time(e['timestamp'])
        v = quality.process(e, qs, t + 0.05)[0][2]
        enr = [rec for top, _, rec in intelligence.process(v, ist, t + 0.1) if top == 'enriched'][0]
        eps.extend([rec for _, _, rec in collective.process(enr, cs, t + 0.15)])
        # Replaying the exact same enriched record must produce zero extra episodes
        assert collective.process(enr, cs, t + 0.16) == []
    assert all(e['unique_affected_vehicles'] <= e['total_observed_vehicles'] for e in eps)
