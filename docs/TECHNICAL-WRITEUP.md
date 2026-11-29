# ROADPULSE AI — Technical Write-Up

**One truck braking hard is an incident. Several independent trucks braking hard at the same spot within minutes is a shared road risk.**

ROADPULSE AI is a real-time, four-stage streaming telemetry platform built on **Condense** (Zeliot) that transforms individual commercial-vehicle telemetry into explainable, collective road-risk intelligence and preventive Safety Relay advisories for approaching vehicles.

---

## 1. Problem Statement & Motivation

Conventional fleet telematics treats every harsh-braking, swerve, or traction-loss event in isolation, attributing it solely to the driver. In reality, when multiple independent trucks experience sudden deceleration, vertical shock, or grip loss at the same location within a short window, the root cause is often a shared road hazard (standing water, debris, pothole, sudden bottleneck, or blind-curve obstruction) rather than isolated driver error.

ROADPULSE solves two problems simultaneously:
1. **Attribution & False-Positive Reduction**: Separates driver-state risk (fatigue, distraction, seatbelt) from corroborated road-surface or traffic-shock hazards using multi-signal vehicle rules and fleet-speed context.
2. **Collective Corroboration & Preventive Relay**: Aggregates anomalies across *distinct* vehicles in spatial-directional H3 cells, escalates suspected hazards only when independent corroboration crosses threshold, and warns approaching trucks before they reach the hazard zone.

---

## 2. System Architecture & Condense Pipeline

The processing pipeline is implemented as a single Python codebase (`pipeline/roadpulse/`) packaged as the published Condense custom transform `roadpulse` (`crashtester-roadpulse`) and deployed four times in the **Crash Tester** workspace using `RP_STAGE`:

```
Condense Library Simulator ("Driver Behavior And Safety", 5 trucks @ 1 Hz)
   │  crash-tester_driver-behavior-safety
   ▼
CTF 1 — Quality Gate (RP_STAGE=quality) ─────────► crash-tester_roadpulse-dlq
   │  crash-tester_roadpulse-validated
   ▼
CTF 2 — Vehicle & Driver Intel (RP_STAGE=intelligence) ► crash-tester_roadpulse-driver-risks
   │  crash-tester_roadpulse-enriched
   ▼
CTF 3 — Collective Road Intel (RP_STAGE=collective) ───► crash-tester_roadpulse-risk-episodes
   ▼
CTF 4 — Preventive Safety Relay (RP_STAGE=advisory) ───► crash-tester_roadpulse-advisories
   │
   ▼  Kafka Bridge (server/kafka.mjs) OR Condense Webhook (POST /api/condense/ingest)
RoadPulse Console (Node.js server + React/Leaflet UI, live SSE deltas @ 1 Hz)
```

### Stage 1: Quality Gate (`quality.py`)
- Enforces strict Pydantic schema validation (types, physical bounds, no `NaN`).
- Rejects future timestamps (`> 10 s`) and late telemetry (`> 120 s`), tracks per-vehicle watermarks, and drops duplicate deliveries using a deterministic event ID (`asset`, `device`, `trip`, `timestamp`).
- Detects impossible GPS jumps (`> 200 km/h` implied speed) and computes travel heading from consecutive coordinates.
- Routes invalid records to `roadpulse-dlq` with stage name, error reason, retry count, source partition/offset, and original payload.

### Stage 2: Vehicle & Driver Intelligence (`intelligence.py`)
- Evaluates **seven vehicle anomaly rules** with explicit measured values and thresholds: harsh braking, emergency braking, harsh acceleration, sudden swerve, road-surface anomaly, possible traction loss, and abnormal rotation.
- Cross-checks corroborating signals (brake pedal, brake pressure, speed drop) and fleet-speed context to discount normal congestion braking.
- Computes an explainable heuristic risk score:
  $$\text{risk} = 100 \times (0.35\,\text{braking} + 0.25\,\text{swerve} + 0.20\,\text{vertical} + 0.20\,\text{grip})$$
- Maintains a 60-second sliding driver-monitoring window (PERCLOS-style eye closure, prolonged blinks, phone use, head pose, seatbelt) with coverage-based monitoring quality (`missing` monitoring is never treated as attentive).
- Assigns explainable attribution: `DRIVER`, `ROAD`, `MIXED`, or `UNKNOWN`.

### Stage 3: Collective Road Intelligence (`collective.py`)
- Groups anomalous readings by `(H3 resolution-9 anchor cell + ring-1 neighbors, anomaly family, compatible heading)` over a **180-second** sliding window.
- Counts **distinct affected vehicles** rather than raw sample counts, preventing one vehicle from self-escalating an episode.
- Transitions episodes through `WATCH` → `ELEVATED` (when `>= 3` distinct affected vehicles and `>= 30%` of observed vehicles in the area) → `STALE` (when evidence expires — never claiming the road is "safe").
- Emits 30-second heartbeats and attaches full traceable evidence (`event_id`, rules, values, thresholds, attribution, driver state) to each episode.

### Stage 4: Preventive Safety Relay (`advisory.py`)
- Monitors `ELEVATED` episodes and evaluates nearby vehicles for preventive warning eligibility:
  - Distance `<= 1.5 km`
  - Fresh position (`<= 15 s`), moving, distance actively decreasing (`closing_m > 0`)
  - Relative bearing `<= 60°` toward the hazard
  - Not already in the episode's `contributing_assets`
  - Subject to a 10-minute per-vehicle/episode cool-down
- Publishes actionable advisories with distance and estimated time to arrival (ETA) to `roadpulse-advisories`.

### Runtime Reliability (`runtime.py`)
- Implements at-least-once semantics: `publish → flush/ack → state snapshot (roadpulse-state) → commit offsets`, with bounded retries and exponential backoff.
- Emits 30-second operational metrics (throughput, processing p50/p95, event-to-stage delay, consumer lag).

---

## 3. Console Server & Live UI

- **Dual Ingest (`server/index.mjs`, `server/kafka.mjs`, `server/store.mjs`)**: Supports both direct Kafka consumption (SCRAM-SHA-512) and Condense webhook pushes (`POST /api/condense/ingest`), normalizing both into a single idempotent in-memory store with deduplication by `event_id`, out-of-order history insertion, bounded collections (`MAX_EVENTS = 600`, `MAX_ADVISORIES = 200`, `MAX_DLQ = 100`), and 1-second Server-Sent Events (SSE) deltas (`/api/stream`).
- **Isolated Simulation Channel**: `?mode=sim` separates synthetic scenario replays (`data_mode=SIMULATION`, `SIM_*` vehicles, `/api/sim/ingest`, `/api/sim/reset`) from live Condense traffic, protected by `INGEST_TOKEN` Bearer authentication for remote deployments.
- **Interactive Console (`src/`)**: React + TypeScript + Leaflet dashboard providing live fleet tracking, H3 hazard episodes, Safety Relay advisories, driver-risk timelines, per-event explainability/traceability, and system health telemetry.

---

## 4. Verification & Reproducibility

- **Pipeline Unit & Scenario Tests**: `pipeline/tests/test_pipeline.py` and `pipeline/tests/test_scenarios.py` execute deterministic scenarios A–H (normal driving, single-truck harsh braking, multi-truck escalation, spatial/temporal separation, recurrence, malformed/late/duplicate DLQ handling, and approaching-truck advisories) directly through the real stage code.
- **Console Server Tests (`npm test`)**: `server/store.test.mjs` verifies envelope validation, deduplication, out-of-order handling, driver alert lifecycles, episode updates, simulation isolation, SSE delta tracking, Kafka disconnection/recovery, and burst-load store bounds (10/10 tests passing).
- **Build Verification (`npm run build`)**: TypeScript typechecking (`tsc -b`) and Vite production bundling (`vite build`) pass cleanly.

---

## 5. Honest Limitations

- **Spatial Granularity**: Hazard areas are H3 resolution-9 cells (~500 m with ring-1 neighbors), not verified road-network segments; episodes represent *suspected* hazards. No road-network graph or speed-limit database is integrated.
- **Sensing & Scoring**: Driver-monitoring signals come from the simulator's precomputed fields (no camera/CV), and all composite scores are explainable heuristics rather than calibrated probabilities.
- **In-Memory Console & Delivery**: Console state lives in memory (history starts on startup/page load; Condense sandbox topics retain 30 minutes). Advisory "delivery" means display and acknowledgement on the Safety Relay console; no physical in-cab hardware channel is attached.
