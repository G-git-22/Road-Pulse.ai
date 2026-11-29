"""Reproducible SYNTHETIC telemetry scenarios for ROADPULSE, run through the real stage code.

Every generated reading carries ``event_source='roadpulse-scenario-generator'`` and
``data_mode='SIMULATION'`` and uses vehicle ids starting with ``SIM_``, on a test road
far from the live simulator fleet, so it can never be mistaken for live telemetry.

Usage (from the pipeline/ folder):
  python scenarios.py                         # run A-H in memory, print results
  python scenarios.py --report ../docs/scenario-report.md
  python scenarios.py --only C H --post http://localhost:8787/api/sim/ingest
        # replay the stage outputs into the console's separate Simulation view, in real time
"""
import argparse
import json
import math
import os
import sys
import time
import urllib.request
from dataclasses import dataclass, field

from roadpulse import advisory, collective, intelligence, quality
from roadpulse.common import BadEvent, haversine_m, iso

SOURCE = 'roadpulse-scenario-generator'
MODE = 'SIMULATION'
LAT = 13.0000  # synthetic test road (east of Chennai), far from the live fleet near Bengaluru
LON0 = 80.2000
HAZARD_LON = 80.2150  # ~1.6 km east of the start
M_PER_DEG_LON = 111_320 * math.cos(math.radians(LAT))


@dataclass
class Truck:
    n: int
    start: float  # seconds after scenario start
    duration: float
    speed: float = 45.0
    lat: float = LAT
    lon: float = LON0
    brake_at: float | None = None  # longitude where the driver brakes hard
    slow_from: float | None = None  # longitude after which the driver eases to 30 km/h
    attentive: bool = True
    anomaly_kind: str = 'brake'  # 'brake' | 'swerve' | 'surface' | 'grip'

    @property
    def asset(self):
        return f'SIM_TRUCK_{self.n:02d}'


@dataclass
class Scenario:
    key: str
    title: str
    purpose: str
    trucks: list
    tail: float = 60.0
    extra: list = field(default_factory=list)  # (emit_offset_s, raw_event) injected readings
    expect: str = ''


def reading(t, truck, lat, lon, speed, accel=0.1, brake=0.0, pressure=0.0,
            steer_rate=1.0, lat_accel=0.1, vert_accel=0.05, tc=False):
    return {
        'schema_version': '1.0', 'event_type': 'driver_telemetry', 'asset_id': truck.asset, 'asset_type': 'heavy_vehicle',
        'device_id': f'SIM_DMS_{truck.n:02d}', 'driver_id': f'SIM_DRV_{truck.n:02d}', 'trip_id': f'SIM_TRIP_{truck.n:02d}',
        'timestamp': iso(t), 'speed_kmh': round(speed, 2), 'accelerator_position_pct': 0.0 if brake else 30.0,
        'brake_pedal_position_pct': brake, 'brake_pressure_bar': pressure, 'steering_angle_deg': 0.4,
        'steering_rate_deg_per_sec': steer_rate, 'longitudinal_acceleration_mps2': accel, 'lateral_acceleration_mps2': lat_accel,
        'vertical_acceleration_mps2': vert_accel, 'yaw_rate_deg_per_sec': 0.2, 'abs_active': brake >= 60,
        'traction_control_active': tc, 'seatbelt_fastened': True,
        'driver_monitoring': {'eyes_closed': False, 'blink_duration_ms': 150, 'head_pose_yaw_deg': 2.0,
                              'head_pose_pitch_deg': 1.0, 'phone_detected': not truck.attentive, 'face_visibility_pct': 96},
        'location': {'latitude': round(lat, 6), 'longitude': round(lon, 6)},
        'event_source': SOURCE, 'data_mode': MODE,
    }


def drive(truck, t0):
    """One reading per second, eastbound; a hard brake is two strong samples then a gentle recovery."""
    out = []
    lon, speed, braked, phase = truck.lon, truck.speed, False, 0
    for i in range(int(truck.duration)):
        t = t0 + truck.start + i
        accel, brake, pressure = 0.1, 0.0, 0.0
        steer_rate, lat_accel, vert_accel, tc = 1.0, 0.1, 0.05, False
        if truck.brake_at is not None and not braked and lon >= truck.brake_at:
            phase = 2
            braked = True
        if phase > 0:
            if truck.anomaly_kind == 'swerve':
                steer_rate, lat_accel = 85.0, 3.8
            elif truck.anomaly_kind == 'surface':
                vert_accel = 5.2
            elif truck.anomaly_kind == 'grip':
                lat_accel, tc = 3.2, True
            else:
                accel, brake, pressure = -4.6, 70.0, 48.0
                speed = max(5.0, speed - 12.0)
            phase -= 1
        elif truck.slow_from is not None and lon >= truck.slow_from and speed > 30:
            accel = -1.2
            speed = max(30.0, speed - 4.0)
        elif speed < truck.speed and (truck.slow_from is None or lon < truck.slow_from):
            accel = 1.0
            speed = min(truck.speed, speed + 3.6)
        out.append((t, reading(t, truck, truck.lat, lon, speed, accel, brake, pressure,
                               steer_rate, lat_accel, vert_accel, tc)))
        lon += (speed / 3.6) / M_PER_DEG_LON
    return out


def build(s: Scenario, t0):
    evs = [x for tr in s.trucks for x in drive(tr, t0)]
    for off, make in s.extra:
        evs.append((t0 + off, make(t0 + off)))
    return sorted(evs, key=lambda x: x[0])


# ------------------------------------------------------------------ scenarios
def scenarios(quick=False):
    """quick=True: trucks start ~500 m before the hazard so a scenario plays out in about two minutes."""
    start = HAZARD_LON - (500 if quick else 1660) / M_PER_DEG_LON
    st = 8 if quick else 20  # seconds between trucks
    road = dict(duration=90 if quick else 260, lon=start)
    wave2 = 300 if quick else 600
    poor = Truck(1, 0, 60)

    def bad(change):
        def make(t):
            e = reading(t, poor, LAT, LON0 + 0.002, 45.0)
            change(e, t)
            return e
        return make

    def missing(e, t):
        del e['speed_kmh']

    def gps(e, t):
        e['location']['latitude'] = 200.0

    def future(e, t):
        e['timestamp'] = iso(t + 60)

    def late(e, t):
        e['timestamp'] = iso(t - 300)

    return [
        Scenario('A', 'Normal traffic', 'Five trucks drive normally; nothing should be flagged.',
                 [Truck(i, (i - 1) * st, **road) for i in range(1, 6)],
                 expect='No driving anomalies, no driver alerts, no risk episodes, no advisories, no rejections.'),
        Scenario('B', 'Individual harsh braking', 'One of five trucks brakes hard; others pass normally.',
                 [Truck(i, (i - 1) * st, brake_at=HAZARD_LON if i == 2 else None, **road) for i in range(1, 6)],
                 expect='Harsh braking detected for SIM_TRUCK_02 only; the area stays WATCH (1 truck) and never becomes ELEVATED.'),
        Scenario('C', 'Collective road risk', 'Four of five trucks brake hard at the same spot within ~1 minute.',
                 [Truck(i, (i - 1) * st, brake_at=HAZARD_LON if i <= 4 else None, **road) for i in range(1, 6)],
                 expect='A braking episode reaches ELEVATED with >= 3 independent trucks and an affected ratio >= 30%.'),
        Scenario('D', 'Unrelated incidents', 'Three trucks brake on three roads ~5.5 km apart.',
                 [Truck(i, 0, lat=LAT + 0.05 * (i - 1), brake_at=HAZARD_LON, **road) for i in range(1, 4)],
                 expect='Three separate WATCH episodes, none ELEVATED: distance keeps them apart.'),
        Scenario('E', 'Recurring risk', 'A collective braking pattern at the same spot, then again 10 minutes later.',
                 [Truck(i, (i - 1) * st, brake_at=HAZARD_LON if i <= 4 else None, **road) for i in range(1, 6)]
                 + [Truck(i + 5, wave2 + (i - 1) * st, brake_at=HAZARD_LON if i <= 3 else None, **road) for i in range(1, 5)],
                 tail=120,
                 expect='Two separate ELEVATED episodes within 500 m of each other (recurrence), the first resolving to STALE in between.'),
        Scenario('F', 'Risk evolution', 'Evidence accumulates, peaks and then expires.',
                 [Truck(i, (i - 1) * (st + 5), brake_at=HAZARD_LON if i <= 3 else None, **road) for i in range(1, 5)],
                 tail=300,
                 expect='The episode goes WATCH -> ELEVATED -> STALE in that order.'),
        Scenario('G', 'Poor data quality', 'One clean truck plus missing fields, invalid GPS, future, late, duplicate and jumping readings.',
                 [poor],
                 extra=[(30.2, bad(missing)), (31.2, bad(gps)), (32.2, bad(future)), (33.2, bad(late))],
                 expect='Missing field, invalid GPS, future and late readings go to the dead-letter queue with a reason; '
                        'the exact duplicate is dropped silently; the GPS jump is rejected; clean readings pass.'),
        Scenario('H', 'Safety Relay', 'Collective braking makes an area ELEVATED; a sixth truck approaches from the west.',
                 [Truck(i, (i - 1) * st, brake_at=HAZARD_LON if i <= 4 else None, **road) for i in range(1, 6)]
                 + [Truck(6, 45 if quick else 150, 110 if quick else 200, lon=HAZARD_LON - (1450 if quick else 2400) / M_PER_DEG_LON,
                          slow_from=HAZARD_LON - 0.006)],
                 expect='SIM_TRUCK_06 receives a PROXIMITY_POTENTIAL_HAZARD advisory within 1.5 km, approaching and heading towards the area. '
                        'Its later slowdown is part of the synthetic script, shown only as an observation.'),
        Scenario('I', 'Mixed-signal collective hazard', 'Independent trucks report braking, swerve, surface, and grip anomalies in the same H3 area.',
                 [Truck(1, 0, brake_at=HAZARD_LON, anomaly_kind='brake', **road),
                  Truck(2, st, brake_at=HAZARD_LON, anomaly_kind='brake', **road),
                  Truck(3, 2 * st, brake_at=HAZARD_LON, anomaly_kind='brake', **road),
                  Truck(4, 2 * st + 2, brake_at=HAZARD_LON, anomaly_kind='swerve', **road),
                  Truck(5, 3 * st, brake_at=HAZARD_LON, anomaly_kind='grip', **road)],
                 expect='ELEVATED braking episode with MULTI_SIGNAL_INSTABILITY fingerprint and HIGH_CORROBORATED confidence.'),
        Scenario('J', 'Escalating road risk', 'Staggered braking observations develop, peak at ELEVATED, and decay.',
                 [Truck(i, (i - 1) * (st + 5), brake_at=HAZARD_LON if i <= 4 else None, **road) for i in range(1, 5)],
                 tail=300,
                 expect='Trajectory progresses through EMERGING/DEVELOPING -> ELEVATED -> DECAYING/RESOLVED.'),
        Scenario('K', 'Counter-evidence suppression', 'Two trucks brake hard while eight pass normally (20% < 30% threshold).',
                 [Truck(i, (i - 1) * 4, brake_at=HAZARD_LON if i <= 2 else None, **road) for i in range(1, 11)],
                 expect='Episode stays WATCH with contradictory_observations >= 8 and counterfactual showing ELEVATED is not met.'),
        Scenario('L', 'Recurring hazard memory', 'An ELEVATED hazard expires, then one truck brakes at the same spot later.',
                 [Truck(i, (i - 1) * st, brake_at=HAZARD_LON if i <= 3 else None, **road) for i in range(1, 5)]
                 + [Truck(11, wave2, brake_at=HAZARD_LON, **road)],
                 tail=120,
                 expect='Later WATCH episode records is_recurring_location=True from Road Risk Memory without triggering ELEVATED or advisories.'),
        Scenario('M', 'Selective Safety Relay', 'Approaching vehicle receives advisory while receding vehicle and contributors do not.',
                 [Truck(i, (i - 1) * st, brake_at=HAZARD_LON if i <= 4 else None, **road) for i in range(1, 6)]
                 + [Truck(6, 45 if quick else 150, 110 if quick else 200, lon=HAZARD_LON - (1450 if quick else 2400) / M_PER_DEG_LON,
                          slow_from=HAZARD_LON - 0.006),
                    Truck(7, 45 if quick else 150, 90, lon=HAZARD_LON + 400 / M_PER_DEG_LON)],
                 expect='Only SIM_TRUCK_06 receives an advisory; receding SIM_TRUCK_07 and contributors are excluded.'),
    ]


def finish_g(s, evs):
    """Add the exact duplicate and the GPS jump to scenario G (they depend on the clean readings)."""
    clean = [e for _, e in evs if e and e.get('asset_id') == 'SIM_TRUCK_01' and isinstance(e.get('speed_kmh'), (int, float))
             and e['location']['latitude'] == LAT]
    out = [(t, e) for t, e in evs if e is not None]
    if len(clean) > 45:
        t_dup = quality.parse_time(clean[20]['timestamp'])
        out.append((t_dup + 0.5, json.loads(json.dumps(clean[20]))))  # exact duplicate
        jump = json.loads(json.dumps(clean[45]))
        jump['location']['longitude'] += 0.2
        jump['timestamp'] = iso(quality.parse_time(clean[45]['timestamp']) + 0.5)
        out.append((quality.parse_time(jump['timestamp']), jump))
    return sorted(out, key=lambda x: x[0])


# ------------------------------------------------------------------ runner
def run(s: Scenario, t0=None):
    t0 = time.time() if t0 is None else t0
    evs = build(s, t0)
    if s.key == 'G':
        evs = finish_g(s, evs)
    qs, ist, cs, ads = {}, {}, {}, {}
    out = {'validated': [], 'enriched': [], 'driver-risks': [], 'risk-episodes': [], 'advisories': [], 'dlq': []}
    trace = []  # (emit_time, topic, record) in processing order
    duplicates = 0
    next_tick = t0

    def emit(now, topic, rec):
        out[topic].append(rec)
        trace.append((now, topic, rec))

    def ticks(until):
        nonlocal next_tick
        while next_tick <= until:
            for topic, _, rec in intelligence.tick(ist, next_tick):
                emit(next_tick, topic, rec)
            for _, _, ep in collective.tick(cs, next_tick):
                emit(next_tick, 'risk-episodes', ep)
                for _, _, adv in advisory.process(ep, ads, next_tick):
                    emit(next_tick, 'advisories', adv)
            advisory.tick(ads, next_tick)
            next_tick += 5.0

    for emit_t, e in evs:
        ticks(emit_t)
        now = emit_t + 0.05
        try:
            res = quality.process(e, qs, now)
        except BadEvent as exc:
            emit(now, 'dlq', {'event_type': 'dead_letter', 'processing_stage': 'quality', 'error_type': 'BadEvent',
                              'error_description': str(exc), 'failure_timestamp': iso(now), 'retry_count': 0,
                              'original_payload': e, 'data_mode': MODE})
            continue
        if not res:
            duplicates += 1
        for _, _, v in res:
            emit(now, 'validated', v)
            for _, _, adv in advisory.process(v, ads, now + 0.15):
                emit(now + 0.15, 'advisories', adv)
            for topic, _, rec in intelligence.process(v, ist, now + 0.05):
                emit(now + 0.05, topic, rec)
                if topic == 'enriched':
                    for _, _, ep in collective.process(rec, cs, now + 0.1):
                        emit(now + 0.1, 'risk-episodes', ep)
                        for _, _, adv in advisory.process(ep, ads, now + 0.15):
                            emit(now + 0.15, 'advisories', adv)
    ticks(evs[-1][0] + s.tail)
    return {'scenario': s, 't0': t0, 'inputs': len(evs), 'out': out, 'trace': trace, 'duplicates': duplicates}


# ------------------------------------------------------------------ checks
def statuses(eps):
    seq = {}
    for ep in eps:
        seq.setdefault(ep['episode_id'], [])
        if not seq[ep['episode_id']] or seq[ep['episode_id']][-1] != ep['status']:
            seq[ep['episode_id']].append(ep['status'])
    return seq


def anomalies(res):
    return [(e['asset_id'], a['rule']) for e in res['out']['enriched'] for a in e['roadpulse']['analysis']['anomalies']]


def counterfactual_safety_comparison(res):
    """Compare isolated detection vs collective ELEVATED corroboration and Safety Relay lead time (modeled)."""
    anomalous_times = [e['roadpulse']['event_time'] for e in res['out']['enriched'] if e['roadpulse']['analysis']['anomalies']]
    first_anom = min(anomalous_times) if anomalous_times else None
    elev = [e for e in res['out']['risk-episodes'] if e['status'] == 'ELEVATED']
    elev_t = quality.parse_time(elev[0]['timestamp']) if elev else None
    advs = res['out']['advisories']
    leads = [a['warning_lead_time_s'] for a in advs if a.get('warning_lead_time_s') is not None]
    return {
        'mode': 'MODELED_SIMULATION',
        'first_anomaly_at': iso(first_anom) if first_anom else None,
        'collective_elevated_at': elev[0]['timestamp'] if elev else None,
        'corroboration_delay_s': round(elev_t - first_anom, 2) if (elev_t and first_anom) else None,
        'advisories_generated': len(advs),
        'max_warning_lead_time_s': max(leads) if leads else None,
        'note': 'Simulated counterfactual comparison only; does not represent real-world crash reduction.',
    }


def check(res):
    s, o = res['scenario'], res['out']
    eps = o['risk-episodes']
    seq = statuses(eps)
    elevated = [e for e in eps if e['status'] == 'ELEVATED']
    an = anomalies(res)
    k = s.key
    if k == 'A':
        ok = not an and not o['driver-risks'] and not eps and not o['advisories'] and not o['dlq']
        actual = f'{len(an)} anomalies, {len(o["driver-risks"])} driver alerts, {len(seq)} episodes, {len(o["dlq"])} rejected'
    elif k == 'B':
        braking = {a for a, r in an if r == 'harsh_braking'}
        ok = braking == {'SIM_TRUCK_02'} and bool(seq) and not elevated
        actual = f'harsh braking from {sorted(braking)}; episode states {list(seq.values())}'
    elif k == 'C':
        best = max(elevated, key=lambda e: e['unique_affected_vehicles'], default=None)
        ok = bool(best) and best['unique_affected_vehicles'] >= 3 and best['affected_ratio'] >= 0.3
        actual = (f"ELEVATED with {best['unique_affected_vehicles']} of {best['total_observed_vehicles']} trucks "
                  f"(ratio {best['affected_ratio']:.0%}), attribution {best['risk_attribution']}") if best else f'no ELEVATED; states {list(seq.values())}'
    elif k == 'D':
        ok = len(seq) == 3 and not elevated
        actual = f'{len(seq)} separate episodes, {len({e["episode_id"] for e in elevated})} ELEVATED'
    elif k == 'E':
        el_ids = list(dict.fromkeys(e['episode_id'] for e in elevated))
        locs = {e['episode_id']: (e['location']['latitude'], e['location']['longitude']) for e in elevated}
        near = len(el_ids) >= 2 and haversine_m(*locs[el_ids[0]], *locs[el_ids[1]]) <= 500
        stale_between = 'STALE' in seq.get(el_ids[0], []) if el_ids else False
        ok = near and stale_between
        actual = f'{len(el_ids)} ELEVATED episodes; first went {seq.get(el_ids[0]) if el_ids else "-"}; ' + (
            f'{haversine_m(*locs[el_ids[0]], *locs[el_ids[1]]):.0f} m apart' if len(el_ids) >= 2 else '')
    elif k == 'F':
        main = max(seq.values(), key=len) if seq else []
        def ordered(xs, want):
            it = iter(xs)
            return all(w in it for w in want)
        ok = ordered(main, ['WATCH', 'ELEVATED', 'STALE'])
        actual = f'state sequence {main}'
    elif k == 'G':
        reasons = [d['error_description'].split(':')[0] for d in o['dlq']]
        clean = len([v for v in o['validated'] if v['asset_id'] == 'SIM_TRUCK_01'])
        want = ['schema', 'schema', 'timestamp', 'late event', 'impossible GPS movement']
        ok = res['duplicates'] == 1 and len(o['dlq']) == 5 and all(any(r.startswith(w) for r in reasons) for w in want)
        actual = f'{len(o["dlq"])} rejected ({"; ".join(sorted(set(reasons)))}), {res["duplicates"]} duplicate dropped, {clean} clean readings passed'
    elif k == 'H':
        adv = [a for a in o['advisories'] if a['asset_id'] == 'SIM_TRUCK_06']
        ok = bool(adv) and adv[0]['distance_m'] <= 1500 and adv[0]['closing_m'] > 0
        actual = (f"advisory to SIM_TRUCK_06 at {adv[0]['distance_m']:.0f} m, ETA {adv[0]['eta_seconds']:.0f} s, "
                  f"relative bearing {adv[0]['relative_bearing_deg']}°") if adv else f'no advisory; episode states {list(seq.values())}'
    elif k == 'I':
        best = max(elevated, key=lambda e: e['fingerprint']['cross_family_vehicles'], default=None)
        ok = (bool(best) and best['fingerprint']['pattern_label'] == 'MULTI_SIGNAL_INSTABILITY'
              and best['confidence']['category'] == 'HIGH_CORROBORATED')
        actual = (f"{best['fingerprint']['pattern_label']} ({best['fingerprint']['families_present']}), "
                  f"confidence {best['confidence']['category']}") if best else 'no ELEVATED mixed-signal episode'
    elif k == 'J':
        stages = [e['trajectory']['stage'] for e in eps]
        ok = 'ELEVATED' in stages and ('DEVELOPING' in stages or 'EMERGING' in stages) and ('DECAYING' in stages or 'RESOLVED' in stages)
        actual = f'trajectory stages {list(dict.fromkeys(stages))}'
    elif k == 'K':
        max_contra = max((e['confidence']['contradictory_observations'] for e in eps), default=0)
        ok = bool(eps) and not elevated and max_contra >= 8
        actual = f'no ELEVATED; max contradictory observations {max_contra}'
    elif k == 'L':
        rec_eps = [e for e in eps if e['memory']['is_recurring_location'] and e['status'] == 'WATCH']
        ok = bool(rec_eps) and not o['advisories'] or (bool(rec_eps) and all(e['status'] != 'ELEVATED' for e in rec_eps))
        actual = f'{len(rec_eps)} recurring WATCH episode(s), prior count {rec_eps[-1]["memory"]["prior_episode_count"] if rec_eps else 0}'
    elif k == 'M':
        adv_assets = {a['asset_id'] for a in o['advisories']}
        ok = 'SIM_TRUCK_06' in adv_assets and 'SIM_TRUCK_07' not in adv_assets
        actual = f'advised {sorted(adv_assets)} (SIM_TRUCK_07 excluded)'
    else:
        ok, actual = False, 'unknown scenario'
    return ok, actual


# ------------------------------------------------------------------ console replay
def _auth_headers(token=''):
    """Build JSON request headers, attaching Bearer auth when an ingest token is set."""
    headers = {'content-type': 'application/json'}
    if token:
        headers['Authorization'] = token if token.startswith('Bearer ') else f'Bearer {token}'
    return headers


def post(res, url, speed=1.0, token=''):
    """Replay stage outputs into the console's Simulation view, paced like the real run."""
    t0 = res['t0']
    start = time.time()
    sent = 0
    headers = _auth_headers(token)
    for emit_t, topic, rec in res['trace']:
        if topic == 'validated':
            continue  # the console reads enriched, like the live Kafka bridge
        wait = (emit_t - t0) / speed - (time.time() - start)
        if wait > 0:
            time.sleep(wait)
        env = {'source': SOURCE, 'data_mode': MODE, 'topic': f'scenario-{res["scenario"].key}-{topic}', 'short_topic': topic,
               'received_at': iso(time.time()), 'data': rec}
        req = urllib.request.Request(url, data=json.dumps(env).encode(), headers=headers)
        urllib.request.urlopen(req, timeout=5).read()
        sent += 1
    return sent


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--only', nargs='*', help='scenario letters to run (default: all)')
    ap.add_argument('--report', help='write a markdown report to this path')
    ap.add_argument('--post', help='console simulation ingest URL, e.g. http://localhost:8787/api/sim/ingest')
    ap.add_argument('--token', default=os.environ.get('INGEST_TOKEN', ''), help='Authorization token for remote INGEST_TOKEN-protected servers (defaults to INGEST_TOKEN env var)')
    ap.add_argument('--speed', type=float, default=1.0, help='replay speed for --post (1 = real time)')
    ap.add_argument('--quick', action='store_true', help='short versions (~2 min each) for live demos')
    ap.add_argument('--reset', action='store_true', help='clear the console simulation view before each scenario')
    args = ap.parse_args()
    chosen = [s for s in scenarios(args.quick) if not args.only or s.key in args.only]
    rows, results = [], []
    t0 = time.time()
    for s in chosen:
        res = run(s, t0)
        ok, actual = check(res)
        results.append(res)
        rows.append((s, res, ok, actual))
        print(f'[{"PASS" if ok else "FAIL"}] {s.key} {s.title}: {actual}')
    if args.report:
        lines = ['# Scenario validation report', '', f'Generated {iso(time.time())} by `pipeline/scenarios.py` running the real ROADPULSE stage code '
                 '(quality → intelligence → collective → advisory) in memory with a simulated clock.', '',
                 'All readings are **SYNTHETIC** (`data_mode=SIMULATION`, vehicle ids `SIM_*`, test road near 13.00 N, 80.20 E). '
                 'Nothing here was sent to Kafka or Condense.', '',
                 '| # | Scenario | Input | Expected | Actual | Result |', '|---|---|---|---|---|---|']
        for s, res, ok, actual in rows:
            lines.append(f'| {s.key} | {s.title} | {res["inputs"]} readings, {len(s.trucks)} trucks | {s.expect} | {actual} | {"PASS" if ok else "FAIL"} |')
        lines += ['', 'Known limitation: the scenarios run the stage code locally; on Condense the same code runs as four deployed custom transforms.', '']
        open(args.report, 'w', encoding='utf-8').write('\n'.join(lines))
        print('report written to', args.report)
    if args.post:
        for res in results:
            if args.reset:
                reset = args.post.rsplit('/', 1)[0] + '/reset'
                req = urllib.request.Request(reset, data=b'{}', headers=_auth_headers(args.token), method='POST')
                urllib.request.urlopen(req, timeout=5).read()
            print(f'replaying scenario {res["scenario"].key} into {args.post} ...')
            res2 = run(res['scenario'])  # fresh timestamps so the console sees them as current
            print('  sent', post(res2, args.post, args.speed, args.token), 'records')
    sys.exit(0 if all(ok for _, _, ok, _ in rows) else 1)


if __name__ == '__main__':
    main()
