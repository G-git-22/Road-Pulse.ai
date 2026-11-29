"""Condense pipeline event-level traceability, topic routing, and backward-compatibility tests."""
import copy
import time

import scenarios as sc
from roadpulse import advisory, collective, intelligence, quality
from roadpulse.common import BadEvent, iso
from roadpulse.runtime import DLQ, INPUTS, STATE_TOPIC

QUICK = {s.key: s for s in sc.scenarios(quick=True)}
T0 = time.time()


def _sample(t=T0, asset='TRUCK_TRACE_1', lat=13.0000, lon=80.2150, accel=-4.6, brake=70.0, pressure=48.0):
    return {
        'schema_version': '1.0', 'event_type': 'driver_telemetry', 'asset_id': asset,
        'asset_type': 'heavy_vehicle', 'device_id': f'DMS_{asset}', 'driver_id': f'DRV_{asset}',
        'trip_id': f'TRIP_{asset}', 'timestamp': iso(t), 'speed_kmh': 60.0,
        'accelerator_position_pct': 0.0 if brake else 30.0, 'brake_pedal_position_pct': brake,
        'brake_pressure_bar': pressure, 'steering_angle_deg': 0.4, 'steering_rate_deg_per_sec': 1.0,
        'longitudinal_acceleration_mps2': accel, 'lateral_acceleration_mps2': 0.1,
        'vertical_acceleration_mps2': 0.05, 'yaw_rate_deg_per_sec': 0.2,
        'abs_active': brake >= 60, 'traction_control_active': False, 'seatbelt_fastened': True,
        'driver_monitoring': {'eyes_closed': False, 'blink_duration_ms': 150, 'head_pose_yaw_deg': 2.0,
                              'head_pose_pitch_deg': 1.0, 'phone_detected': False, 'face_visibility_pct': 96},
        'location': {'latitude': lat, 'longitude': lon},
        'event_source': 'condense-trace-test', 'data_mode': 'SIMULATION',
    }


def test_condense_stage_topic_routing_and_state_topic():
    assert set(INPUTS) == {'quality', 'intelligence', 'collective', 'advisory'}
    assert STATE_TOPIC.endswith('state')
    assert DLQ == 'dlq'


def test_end_to_end_event_id_traceability_across_ctf1_to_ctf4():
    qs, ist, cs, ads = {}, {}, {}, {}
    event_ids = {}

    # 3 independent trucks brake at the same spot -> CTF1 -> CTF2 -> CTF3 (ELEVATED) -> CTF4
    elevated_ep = None
    for idx in range(3):
        asset = f'TRUCK_TRACE_{idx}'
        raw = _sample(t=T0 + idx, asset=asset)
        [(t1, k1, v)] = quality.process(raw, qs, T0 + idx + 0.05)
        assert t1 == 'validated' and k1 == asset
        eid = v['roadpulse']['event_id']
        event_ids[asset] = eid
        assert v['roadpulse']['quality_processed_at']

        outs2 = intelligence.process(v, ist, T0 + idx + 0.10)
        enr = [(t2, k2, r2) for t2, k2, r2 in outs2 if t2 == 'enriched']
        assert len(enr) == 1
        t2, k2, rec2 = enr[0]
        assert t2 == 'enriched' and '|' in k2
        assert rec2['roadpulse']['event_id'] == eid
        assert rec2['roadpulse']['intelligence_processed_at']

        for t3, k3, rec3 in collective.process(rec2, cs, T0 + idx + 0.15):
            assert t3 == 'risk-episodes' and k3 == rec3['episode_id']
            if rec3['status'] == 'ELEVATED':
                elevated_ep = rec3

    assert elevated_ep is not None
    evidence_ids = {ev['event_id'] for ev in elevated_ep['evidence']}
    assert evidence_ids == set(event_ids.values())
    assert elevated_ep['processed_at']

    advisory.process(elevated_ep, ads, T0 + 3.0)
    app1 = quality.process(_sample(t=T0 + 3.1, asset='TRUCK_APP', lon=80.20500, accel=0.1, brake=0.0, pressure=0.0), qs, T0 + 3.15)[0][2]
    app2 = quality.process(_sample(t=T0 + 4.1, asset='TRUCK_APP', lon=80.20515, accel=0.1, brake=0.0, pressure=0.0), qs, T0 + 4.15)[0][2]
    advisory.process(app1, ads, T0 + 3.2)
    advs = advisory.process(app2, ads, T0 + 4.2)
    assert len(advs) == 1
    t4, k4, adv = advs[0]
    assert t4 == 'advisories' and k4 == 'TRUCK_APP'
    assert adv['hazard']['episode_id'] == elevated_ep['episode_id']
    assert adv['issued_at']


def test_ctf1_preserves_original_fields_and_rejects_bad_payload_cleanly():
    raw = _sample(t=T0)
    raw['custom_passthrough'] = 'keep-me'
    [(_, _, v)] = quality.process(raw, {}, T0 + 0.05)
    assert v['custom_passthrough'] == 'keep-me'
    bad = copy.deepcopy(raw)
    del bad['speed_kmh']
    try:
        quality.process(bad, {}, T0 + 0.05)
        assert False, 'expected BadEvent'
    except BadEvent as exc:
        assert 'speed_kmh' in str(exc)


def test_scenario_h_preserves_backward_compatible_advisory_contract():
    res = sc.run(QUICK['H'])
    adv = [a for a in res['out']['advisories'] if a['asset_id'] == 'SIM_TRUCK_06'][0]
    for required in ('schema_version', 'event_type', 'advisory_id', 'asset_id', 'episode_id',
                     'distance_m', 'closing_m', 'eta_seconds', 'hazard'):
        assert required in adv
