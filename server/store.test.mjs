// Console store tests: run with `npm test` (node:test, no extra dependencies).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from './store.mjs';
import { allowSimRequest, authorized } from './auth.mjs';

const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();

function enriched(asset, t, { id = `${asset}-${t}`, anomalies = [], conditions = {}, mode } = {}) {
  return {
    topic: 'crash-tester_roadpulse-enriched',
    short_topic: 'enriched',
    partition: 0,
    offset: 1,
    data: {
      asset_id: asset,
      driver_id: `DRV_${asset}`,
      trip_id: `TRIP_${asset}`,
      timestamp: iso(t),
      speed_kmh: 50,
      data_mode: mode,
      location: { latitude: 12.9, longitude: 77.6 },
      roadpulse: {
        event_id: id,
        event_time: t / 1000,
        quality_processed_at: iso(t + 50),
        intelligence_processed_at: iso(t + 120),
        analysis: {
          risk_score: anomalies.length ? 20 : 0,
          severity: anomalies.length ? 'MEDIUM' : 'NONE',
          risk_attribution: anomalies.length ? 'ROAD_RELATED' : null,
          anomalies,
          driver: { conditions, monitoring_quality: 'GOOD' },
        },
        geo: { cell_id: 'c1' },
      },
    },
  };
}

test('rejects records that are not in the webhook envelope format', () => {
  const s = createStore();
  assert.equal(s.ingest(null, 'webhook'), false);
  assert.equal(s.ingest({ topic: 'x' }, 'webhook'), false);
  assert.equal(s.ingest({ short_topic: 'unknown', data: {} }, 'webhook'), false);
  assert.equal(s.snapshot().feed.rejected, 3);
});

test('accepts a valid enriched record and exposes the vehicle and pipeline trace', () => {
  const s = createStore();
  assert.equal(s.ingest(enriched('T1', now), 'kafka'), true);
  const snap = s.snapshot();
  assert.equal(snap.vehicles.length, 1);
  assert.equal(snap.vehicles[0].id, 'T1');
  assert.equal(snap.feed.trace.eventId, `T1-${now}`);
  assert.equal(snap.feed.trace.via, 'kafka');
  assert.ok(snap.feed.trace.intelligenceAt > snap.feed.trace.qualityAt);
});

test('drops duplicate deliveries (at-least-once pipeline) and counts them', () => {
  const s = createStore();
  const rec = enriched('T1', now, { anomalies: [{ rule: 'harsh_braking', severity: 'HIGH', values: {}, thresholds: {} }] });
  s.ingest(rec, 'kafka');
  s.ingest(rec, 'kafka');
  const snap = s.snapshot();
  assert.equal(snap.events.length, 1);
  assert.equal(snap.history.T1.length, 1);
  assert.equal(snap.feed.duplicates, 1);
});

test('out-of-order readings keep the newest position but still enter the history in order', () => {
  const s = createStore();
  s.ingest(enriched('T1', now), 'kafka');
  s.ingest(enriched('T1', now - 5000), 'kafka');
  const snap = s.snapshot();
  assert.equal(snap.vehicles[0].t, now);
  assert.deepEqual(snap.history.T1.map((p) => p[0]), [now - 5000, now]);
});

test('driver alert lifecycle: ACTIVE opens one event, repeats update it, CLEARED closes it', () => {
  const s = createStore();
  const base = { asset_id: 'T1', driver_id: 'D1', trip_id: 'X', condition: 'possible_fatigue', since: iso(now), detail: { reasons: ['prolonged_blinks'] } };
  s.ingest({ short_topic: 'driver-risks', data: { ...base, status: 'ACTIVE', timestamp: iso(now), duration_s: 0 } }, 'kafka');
  s.ingest({ short_topic: 'driver-risks', data: { ...base, status: 'ACTIVE', timestamp: iso(now + 30000), duration_s: 30 } }, 'kafka');
  let ev = s.snapshot().events;
  assert.equal(ev.length, 1);
  assert.equal(ev[0].active, true);
  assert.equal(ev[0].durationS, 30);
  s.ingest({ short_topic: 'driver-risks', data: { ...base, status: 'CLEARED', timestamp: iso(now + 40000), duration_s: 40 } }, 'kafka');
  ev = s.snapshot().events;
  assert.equal(ev[0].active, false);
  assert.equal(ev[0].durationS, 40);
});

test('risk episodes are updated in place by episode id', () => {
  const s = createStore();
  const ep = (status, affected) => ({
    short_topic: 'risk-episodes',
    data: { episode_id: 'E1', status, severity: 'MEDIUM', unique_affected_vehicles: affected, total_observed_vehicles: 5, location: { latitude: 1, longitude: 2 }, evidence: [] },
  });
  s.ingest(ep('WATCH', 1), 'kafka');
  s.ingest(ep('ELEVATED', 3), 'kafka');
  const eps = s.snapshot().episodes;
  assert.equal(eps.length, 1);
  assert.equal(eps[0].status, 'ELEVATED');
  assert.equal(eps[0].affected, 3);
});

test('simulation labels are preserved on vehicles and events', () => {
  const s = createStore();
  s.ingest(enriched('SIM_TRUCK_01', now, { mode: 'SIMULATION', anomalies: [{ rule: 'harsh_braking', severity: 'HIGH', values: {}, thresholds: {} }] }), 'simulation');
  const snap = s.snapshot();
  assert.equal(snap.vehicles[0].mode, 'SIMULATION');
  assert.equal(snap.events[0].mode, 'SIMULATION');
  assert.equal(snap.feed.sources.simulation.count, 1);
});

test('takeDelta only returns what changed since the last call', () => {
  const s = createStore();
  s.ingest(enriched('T1', now), 'kafka');
  assert.equal(s.takeDelta().vehicles.length, 1);
  assert.equal(s.takeDelta().vehicles.length, 0);
});

test('kafka disconnection and recovery preserves state, clears errors, and deduplicates replays', () => {
  const s = createStore();
  s.setKafkaState('connecting');
  assert.equal(s.snapshot().feed.sources.kafka.state, 'connecting');

  s.setKafkaState('connected');
  const first = enriched('T1', now, {
    id: 'evt-1',
    anomalies: [{ rule: 'harsh_braking', severity: 'HIGH', values: {}, thresholds: {} }],
  });
  assert.equal(s.ingest(first, 'kafka'), true);

  // Simulate broker disconnect & crash, then recovery
  s.setKafkaState('disconnected');
  assert.equal(s.snapshot().feed.sources.kafka.state, 'disconnected');
  s.setKafkaState('error', 'Broker transport failure');
  assert.equal(s.snapshot().feed.sources.kafka.state, 'error');
  assert.equal(s.snapshot().feed.sources.kafka.error, 'Broker transport failure');

  // Reconnect clears error and preserves prior state while deduplicating replayed offsets
  s.setKafkaState('connected');
  assert.equal(s.snapshot().feed.sources.kafka.state, 'connected');
  assert.equal(s.snapshot().feed.sources.kafka.error, null);
  assert.equal(s.ingest(first, 'kafka'), true); // re-delivered after reconnect -> deduped
  assert.equal(s.ingest(enriched('T1', now + 1000, { id: 'evt-2' }), 'kafka'), true);

  const snap = s.snapshot();
  assert.equal(snap.vehicles.length, 1);
  assert.equal(snap.events.length, 1);
  assert.equal(snap.feed.duplicates, 1);
  assert.equal(snap.history.T1.length, 2);
});

test('burst load stays bounded within store caps across many vehicles', () => {
  const s = createStore();
  const anomaly = [{ rule: 'harsh_braking', severity: 'HIGH', values: {}, thresholds: {} }];
  for (let i = 0; i < 800; i += 1) {
    const asset = `T_${i % 40}`;
    const t = now + i * 100;
    s.ingest(enriched(asset, t, { id: `burst-${i}`, anomalies: anomaly }), 'kafka');
  }
  for (let i = 0; i < 250; i += 1) {
    s.ingest({ short_topic: 'advisories', data: { advisory_id: `ADV_${i}`, asset_id: `T_${i % 40}`, timestamp: iso(now + i) } }, 'kafka');
  }
  for (let i = 0; i < 150; i += 1) {
    s.ingest({ short_topic: 'dlq', data: { reason: 'bad_gps', received_at: iso(now + i), raw: {} } }, 'kafka');
  }
  const snap = s.snapshot();
  assert.equal(snap.vehicles.length, 40);
  assert.equal(snap.events.length, 600); // MAX_EVENTS cap
  assert.equal(snap.advisories.length, 200); // MAX_ADVISORIES cap
  assert.equal(snap.dlq.length, 100); // MAX_DLQ cap
  assert.equal(s.takeDelta().vehicles.length, 40);
});

test('evicts inactive vehicles and history after 30 minutes when fleet exceeds 100 while preserving active vehicles, episodes, and advisories', () => {
  let clock = now;
  const s = createStore(() => clock);
  for (let i = 0; i < 100; i += 1) {
    s.ingest(enriched(`OLD_${i}`, clock, { id: `old-${i}` }), 'kafka');
  }
  // Attach an active driver-risk, an episode, and an advisory to OLD_0 before it goes idle
  s.ingest({ short_topic: 'driver-risks', data: { asset_id: 'OLD_0', driver_id: 'D0', trip_id: 'T0', condition: 'possible_fatigue', status: 'ACTIVE', timestamp: iso(clock), since: iso(clock), duration_s: 0 } }, 'kafka');
  s.ingest({ short_topic: 'risk-episodes', data: { episode_id: 'EP_OLD', status: 'ELEVATED', severity: 'HIGH', unique_affected_vehicles: 3, total_observed_vehicles: 5, location: { latitude: 12.9, longitude: 77.6 }, contributing_assets: ['OLD_0'], evidence: [] } }, 'kafka');
  s.ingest({ short_topic: 'advisories', data: { advisory_id: 'ADV_OLD', asset_id: 'OLD_0', episode_id: 'EP_OLD', timestamp: iso(clock) } }, 'kafka');

  // Keep ACTIVE_1 updated at +20 min (< 30 min idle threshold)
  clock += 20 * 60 * 1000;
  s.ingest(enriched('ACTIVE_1', clock, { id: 'active-1' }), 'kafka');
  assert.equal(s.snapshot().vehicles.length, 101);

  // Advance +11 min (total +31 min for OLD_*, +11 min for ACTIVE_1) and ingest FRESH_1 -> OLD_* evicted, ACTIVE_1 + FRESH_1 kept
  clock += 11 * 60 * 1000;
  s.ingest(enriched('FRESH_1', clock, { id: 'fresh-1' }), 'kafka');
  const snap = s.snapshot();
  assert.deepEqual(snap.vehicles.map((v) => v.id).sort(), ['ACTIVE_1', 'FRESH_1']);
  assert.equal(snap.history.OLD_0, undefined);
  assert.equal(snap.episodes.find((e) => e.id === 'EP_OLD')?.status, 'ELEVATED');
  assert.equal(snap.advisories.length, 1);
  assert.equal(snap.advisories[0].id, 'ADV_OLD');
});

test('authorized and allowSimRequest enforce INGEST_TOKEN on remote requests (403, 401, 200)', () => {
  const sendJson = (res, code, body) => {
    res.code = code;
    res.body = body;
  };
  const localReq = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };
  const remoteNoAuth = { socket: { remoteAddress: '10.0.0.5' }, headers: {} };
  const remoteBearer = { socket: { remoteAddress: '10.0.0.5' }, headers: { authorization: 'Bearer tok-99' } };
  const remoteHeader = { socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-webhook-token': 'tok-99' } };

  // Local simulation always allowed even without INGEST_TOKEN
  assert.equal(allowSimRequest(localReq, {}, sendJson, {}), true);

  // Proxied loopback request (e.g., behind Render reverse proxy) is treated as remote
  const proxiedReq = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.10' } };
  const resProxied403 = {};
  assert.equal(allowSimRequest(proxiedReq, resProxied403, sendJson, {}), false);
  assert.equal(resProxied403.code, 403);
  const resProxied401 = {};
  assert.equal(allowSimRequest(proxiedReq, resProxied401, sendJson, { INGEST_TOKEN: 'tok-99' }), false);
  assert.equal(resProxied401.code, 401);

  // Remote simulation without INGEST_TOKEN configured -> 403
  const res403 = {};
  assert.equal(allowSimRequest(remoteNoAuth, res403, sendJson, {}), false);
  assert.equal(res403.code, 403);

  // Remote simulation with INGEST_TOKEN configured but missing/wrong header -> 401
  const res401 = {};
  assert.equal(allowSimRequest(remoteNoAuth, res401, sendJson, { INGEST_TOKEN: 'tok-99' }), false);
  assert.equal(res401.code, 401);
  assert.equal(authorized({ headers: { authorization: 'Bearer wrong' } }, { INGEST_TOKEN: 'tok-99' }), false);

  // Valid Bearer or x-webhook-token -> 200 (allowed)
  assert.equal(allowSimRequest(remoteBearer, {}, sendJson, { INGEST_TOKEN: 'tok-99' }), true);
  assert.equal(allowSimRequest(remoteHeader, {}, sendJson, { INGEST_TOKEN: 'tok-99' }), true);
  assert.equal(authorized(remoteBearer, { INGEST_TOKEN: 'tok-99' }), true);
});

test('mobilityImpact summarizes elevated episodes, contributing vehicles, and warning lead times', () => {
  const s = createStore();
  s.ingest({
    short_topic: 'risk-episodes',
    data: {
      episode_id: 'EP_M1', status: 'ELEVATED', severity: 'HIGH', unique_affected_vehicles: 3,
      total_observed_vehicles: 4, location: { latitude: 13.0, longitude: 80.215 },
      contributing_assets: ['T1', 'T2', 'T3'], evidence: [],
    },
  }, 'kafka');
  s.ingest({
    short_topic: 'advisories',
    data: {
      advisory_id: 'ADV_M1', asset_id: 'T6', episode_id: 'EP_M1', timestamp: iso(now),
      distance_m: 1200, eta_seconds: 60, warning_lead_time_s: 58.5,
      recommended_action: 'REDUCE_SPEED_EARLY_AND_INCREASE_FOLLOWING_DISTANCE',
    },
  }, 'kafka');
  const mi = s.snapshot().feed.mobilityImpact;
  assert.equal(mi.elevatedEpisodes, 1);
  assert.equal(mi.advisoriesIssued, 1);
  assert.equal(mi.totalContributingVehicles, 3);
  assert.equal(mi.medianWarningLeadTimeS, 58.5);
});
