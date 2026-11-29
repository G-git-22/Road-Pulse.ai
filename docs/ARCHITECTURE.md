# Architecture

## Condense resources (workspace "Crash Tester", Hackathon cluster)

| Resource | Type | Purpose |
|---|---|---|
| RoadPulse Driver Telemetry | Library Data Simulator: Driver Behavior And Safety, 1000 ms | Live input, 5 trucks |
| `roadpulse` v1.0.0 | Published custom Transform (Python, image `crashtester-roadpulse`) | One codebase for all stages |
| RoadPulse CTF1 Quality Gate | Deployment, `RP_STAGE=quality` | Validation, dedupe, GPS checks, DLQ |
| RoadPulse CTF2 Vehicle Driver Intel | Deployment, `RP_STAGE=intelligence` | Anomalies, risk, driver state, attribution |
| RoadPulse CTF3 Collective Road Intel | Deployment, `RP_STAGE=collective` | Multi-vehicle episodes |
| RoadPulse CTF4 Preventive Advisory | Deployment, `RP_STAGE=advisory` | Safety Relay advisories |
| RoadPulse Webhook | Team connector (`runtheproject` 2.0.0) | Forwards output topics in batched HTTP POSTs & runs cloud scenarios A–H |

6 connectors in total (limit 10). Topics (8 of 10): `crash-tester_driver-behavior-safety` and `crash-tester_roadpulse-{validated,enriched,driver-risks,risk-episodes,advisories,dlq,state}`. All topics: 2 partitions, RF 1, 30-minute retention (sandbox defaults).

## Stage logic (pipeline/roadpulse)

- **CTF 1 quality** — Pydantic schema (strict types, ranges, no NaN), future (>10 s) and late (>120 s) rejection, per-vehicle watermark, duplicate drop by stable id (asset, device, trip, timestamp), impossible GPS movement (>200 km/h implied), heading from consecutive positions. Bad records → `dlq` with stage, error, retry count, source partition/offset and original payload.
- **CTF 2 intelligence** — seven rules (harsh braking, emergency braking, harsh acceleration, sudden swerve, road-surface anomaly, possible traction loss, abnormal rotation), each with its measured values and thresholds; corroboration (brake pedal / pressure / speed drop); fleet-speed context to discount congestion braking; risk = 100 × (0.35 braking + 0.25 swerve + 0.20 vertical + 0.20 grip); 60 s driver window (PERCLOS-style eye closure, long blinks, phone, head pose, seatbelt) with coverage-based monitoring quality; attribution DRIVER / ROAD / MIXED / UNKNOWN.
- **CTF 3 collective** — episodes per (H3 res-9 anchor cell + ring 1, anomaly family, compatible direction) over a 180 s window; counts **distinct vehicles**, not samples; ELEVATED needs ≥ 3 affected vehicles and ≥ 30 % of observed vehicles; STALE when evidence expires (never claims "safe"); heartbeat every 30 s; full evidence with values, thresholds, attribution and driver state per vehicle.
- **CTF 4 advisory** — for ELEVATED episodes: vehicle within 1.5 km, fresh position (≤ 15 s), moving, distance decreasing, relative bearing ≤ 60°, 10-minute cool-down, ETA; not sent to vehicles already in the evidence.
- **Runtime** — at-least-once: publish → flush/ack → state snapshot → commit; bounded retries with backoff; metrics every 30 s (throughput, processing p50/p95, event-to-stage delay, consumer lag).

## Console

- `server/kafka.mjs` reads the output topics with the sandbox user, or `POST /api/condense/ingest` accepts the Condense webhook envelope `{topic, short_topic, partition, offset, key, received_at, data}`. Both paths feed the same store.
- `server/store.mjs` keeps live state, drops duplicate deliveries by event id, orders out-of-order readings, tracks per-topic rates, truck-to-console delay and the latest end-to-end trace.
- `/api/stream` (SSE, 1 s deltas) and `/api/snapshot`; `?mode=sim` selects the separate simulation store fed by `POST /api/sim/ingest` (localhost only).
- `src/lib/intel.ts` derives browser-side indicators (driver score, attention, fingerprint, trips, dynamics, hotspots, Risk Horizon, lifecycle, evidence strength) from the delivered records only.

See `docs/CONDENSE-EXECUTION-EVIDENCE.md` for timestamped live Render + Condense trace evidence (`qualityAt`, `intelligenceAt`, Kafka partition/offset, and topic rates).
