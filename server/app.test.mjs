// HTTP, SSE, authentication, and persistence integration tests for RoadPulse console server.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from './app.mjs';
import { createStore } from './store.mjs';
import { loadStateFile, saveStateFile } from './persist.mjs';

const iso = (ms) => new Date(ms).toISOString();

function sampleEnvelope(asset, t, mode = 'LIVE') {
  return {
    source: 'condense-roadpulse',
    topic: 'crash-tester_roadpulse-enriched',
    short_topic: 'enriched',
    partition: 0,
    offset: 42,
    received_at: iso(t + 100),
    data: {
      asset_id: asset,
      driver_id: `DRV_${asset}`,
      trip_id: `TRIP_${asset}`,
      timestamp: iso(t),
      speed_kmh: 55,
      data_mode: mode,
      location: { latitude: 12.9, longitude: 77.6 },
      roadpulse: {
        event_id: `${asset}-${t}`,
        event_time: t / 1000,
        quality_processed_at: iso(t + 40),
        intelligence_processed_at: iso(t + 90),
        analysis: {
          risk_score: 0,
          severity: 'NONE',
          risk_attribution: null,
          anomalies: [],
          driver: { conditions: {}, monitoring_quality: 'GOOD' },
        },
        geo: { cell_id: 'c1' },
      },
    },
  };
}

async function startTestServer(env = {}) {
  const app = createApp({ env, deltaIntervalMs: 50 });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return { app, base: `http://127.0.0.1:${port}` };
}

test('HTTP /api/health, /api/condense/ingest auth, validation (400/422), and heartbeat', async () => {
  const { app, base } = await startTestServer({ INGEST_TOKEN: 'secret-tok', RENDER_GIT_COMMIT: 'abc1234' });
  try {
    const h = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.commit, 'abc1234');
    assert.equal(typeof h.uptimeS, 'number');
    assert.equal(typeof h.memoryMb, 'number');

    // Missing token -> 401
    const r401 = await fetch(`${base}/api/condense/ingest`, { method: 'POST', body: '{}' });
    assert.equal(r401.status, 401);

    // Invalid JSON -> 400
    const r400 = await fetch(`${base}/api/condense/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-tok' },
      body: '{bad',
    });
    assert.equal(r400.status, 400);

    // Invalid envelope -> 422
    const r422 = await fetch(`${base}/api/condense/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-tok' },
      body: '{}',
    });
    assert.equal(r422.status, 422);

    // Heartbeat -> 200
    const hb = await fetch(`${base}/api/condense/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-tok' },
      body: JSON.stringify({ event: 'roadpulse_webhook_connected' }),
    });
    assert.equal(hb.status, 200);
    assert.equal((await hb.json()).accepted, 1);

    // Valid telemetry -> 200 and visible in live snapshot
    const ok = await fetch(`${base}/api/condense/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-tok' },
      body: JSON.stringify(sampleEnvelope('TRUCK_1', Date.now())),
    });
    assert.equal(ok.status, 200);
    const snap = await fetch(`${base}/api/snapshot`).then((r) => r.json());
    assert.equal(snap.vehicles.length, 1);
    assert.equal(snap.vehicles[0].id, 'TRUCK_1');
  } finally {
    await app.close();
  }
});

test('HTTP /api/sim/ingest, /api/sim/reset, proxy 403/401 enforcement, and live/sim isolation', async () => {
  const { app, base } = await startTestServer({ INGEST_TOKEN: 'sim-tok' });
  try {
    // Proxied request without token -> 401
    const proxied401 = await fetch(`${base}/api/sim/ingest`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.5' },
      body: JSON.stringify(sampleEnvelope('SIM_1', Date.now(), 'SIMULATION')),
    });
    assert.equal(proxied401.status, 401);

    // Valid Bearer token -> 200, isolated from live snapshot
    const simOk = await fetch(`${base}/api/sim/ingest`, {
      method: 'POST',
      headers: { authorization: 'Bearer sim-tok', 'x-forwarded-for': '203.0.113.5' },
      body: JSON.stringify(sampleEnvelope('SIM_1', Date.now(), 'SIMULATION')),
    });
    assert.equal(simOk.status, 200);

    const liveSnap = await fetch(`${base}/api/snapshot`).then((r) => r.json());
    const simSnap = await fetch(`${base}/api/snapshot?mode=sim`).then((r) => r.json());
    assert.equal(liveSnap.vehicles.length, 0);
    assert.equal(simSnap.vehicles.length, 1);

    // Reset clears sim store
    const rst = await fetch(`${base}/api/sim/reset`, {
      method: 'POST',
      headers: { authorization: 'Bearer sim-tok', 'x-forwarded-for': '203.0.113.5' },
    });
    assert.equal(rst.status, 200);
    const simAfter = await fetch(`${base}/api/snapshot?mode=sim`).then((r) => r.json());
    assert.equal(simAfter.vehicles.length, 0);
  } finally {
    await app.close();
  }
});

test('SSE /api/stream delivers initial snapshot and subsequent live delta', async () => {
  const { app, base } = await startTestServer({});
  const ac = new AbortController();
  try {
    const res = await fetch(`${base}/api/stream`, { signal: ac.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    // First chunk contains retry + initial snapshot
    const first = await reader.read();
    const text1 = decoder.decode(first.value);
    assert.match(text1, /"type":"snapshot"/);

    // Ingest an event and read until delta arrives
    await fetch(`${base}/api/condense/ingest`, {
      method: 'POST',
      body: JSON.stringify(sampleEnvelope('TRUCK_SSE', Date.now())),
    });
    let buf = '';
    for (let i = 0; i < 10; i += 1) {
      const next = await reader.read();
      buf += decoder.decode(next.value);
      if (buf.includes('TRUCK_SSE')) break;
    }
    assert.match(buf, /"type":"update"/);
    assert.match(buf, /TRUCK_SSE/);
  } finally {
    ac.abort();
    await app.close();
  }
});

test('atomic STATE_FILE persistence restores state across restarts without duplicates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rp-state-'));
  const file = join(dir, 'state.json');
  try {
    const s1 = createStore();
    const env = sampleEnvelope('TRUCK_P1', Date.now());
    s1.ingest(env, 'webhook');
    assert.equal(await saveStateFile(file, s1), true);

    const s2 = createStore();
    assert.equal(await loadStateFile(file, s2), true);
    assert.equal(s2.snapshot().vehicles.length, 1);

    // Re-delivering the same event after restart is deduplicated
    s2.ingest(env, 'webhook');
    assert.equal(s2.snapshot().feed.duplicates, 1);

    // Corrupted JSON or malformed version-1 entries fail safely without throwing
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, '{corrupt', 'utf8');
    assert.equal(await loadStateFile(file, createStore()), false);
    await writeFile(file, JSON.stringify({ version: 1, vehicles: 'not-an-array' }), 'utf8');
    assert.equal(await loadStateFile(file, createStore()), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
