# ROADPULSE AI — Reproducible Condense Platform Validation Guide

Use this procedure to independently verify that Condense performs real-time streaming, transformation, routing, and delivery for ROADPULSE AI without modifying production offsets or topics.

---

## 1. Verify Live Condense → Render Streaming (Read-Only)

```powershell
Invoke-RestMethod -Uri https://roadpulse-console.onrender.com/api/health | ConvertTo-Json -Depth 5
```

Confirm:
- `ok: true` and `commit` matches `main`.
- `feed.sources.webhook.count > 0` (live deliveries from `RoadPulse Webhook 2.0`).
- `feed.topics.enriched.rate` (~`5/s`), `driver-risks`, and `risk-episodes` are actively updating.
- `feed.trace` contains real Condense Kafka metadata (`topic: "crash-tester_roadpulse-enriched"`, `partition`, `offset`, `eventTime`, `qualityAt`, `intelligenceAt`, `receivedAt`).

---

## 2. Verify Remote Simulation Auth Protection (Read-Only)

```powershell
# Expect HTTP 401 when INGEST_TOKEN is omitted:
Invoke-WebRequest -Uri https://roadpulse-console.onrender.com/api/sim/ingest -Method Post -ContentType 'application/json' -Body '{}'
```

---

## 3. Run Automated Traceability, Pipeline & Console Tests (Isolated)

```powershell
# Console unit + HTTP/SSE/persistence integration tests (17 tests) and production build:
npm test
npm run build

# Python pipeline unit, scenario (A-M), mobility (15 cases), and Condense trace tests:
cd pipeline
python -m pytest -q
```

---

## 4. Trigger Controlled Cloud Scenarios Through Condense (Manual Console Step)

1. Sign in to `https://console.condense.io` → **Applications → `roadpulse`** → rebuild & redeploy `CTF1`–`CTF4` from `main`.
2. Open **`RoadPulse Webhook 2.0`** → set:
   - `RUN_SCENARIOS=B,C,H,I,J,K,L,M`
   - `SCENARIO_WEBHOOK_URL=https://roadpulse-console.onrender.com/api/sim/ingest`
   - `WEBHOOK_AUTH_HEADER=Bearer <INGEST_TOKEN>`
3. Verify `GET https://roadpulse-console.onrender.com/api/snapshot?mode=sim` shows `ELEVATED` episodes and `advisories.length > 0` without affecting `LIVE` data.
4. Enable and verify the 7 operational alerts in `docs/CONDENSE-ALERTS.md`.
