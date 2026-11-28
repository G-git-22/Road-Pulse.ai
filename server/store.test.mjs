// Console store tests: run with `npm test` (node:test, no extra dependencies).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from './store.mjs';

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
