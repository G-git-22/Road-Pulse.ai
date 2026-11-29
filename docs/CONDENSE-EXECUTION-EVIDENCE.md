# Condense End-to-End Execution Evidence

**Captured:** `2026-11-29T07:40:28.3808430Z`  
**Active Cloud Console:** `https://roadpulse-console.onrender.com`  
**Repository:** `https://github.com/G-git-22/Road-Pulse.ai`

---

## 1. End-to-End Data Flow (Verified Live Path vs. Simulation Path)

```mermaid
flowchart LR
  Sim["Condense Library Simulator<br/>Driver Behavior And Safety (5 trucks @ 1 Hz)"]
  TIn["crash-tester_driver-behavior-safety"]
  CTF1["CTF 1: quality.py<br/>RoadPulse CTF1 Quality Gate"]
  TVal["crash-tester_roadpulse-validated"]
  TDLQ["crash-tester_roadpulse-dlq"]
  CTF2["CTF 2: intelligence.py<br/>RoadPulse CTF2 Vehicle Driver Intel"]
  TEnr["crash-tester_roadpulse-enriched"]
  TDrv["crash-tester_roadpulse-driver-risks"]
  CTF3["CTF 3: collective.py<br/>RoadPulse CTF3 Collective Road Intel"]
  TEpi["crash-tester_roadpulse-risk-episodes"]
  CTF4["CTF 4: advisory.py<br/>RoadPulse CTF4 Preventive Advisory"]
  TAdv["crash-tester_roadpulse-advisories"]
  TState["crash-tester_roadpulse-state<br/>(zlib offset-aligned snapshots)"]
  WH["RoadPulse Webhook 2.0<br/>(runtheproject 2.0.0)"]
  Render["Render Console Server<br/>POST /api/condense/ingest"]
  SSE["SSE /api/stream (1 Hz)<br/>React + Leaflet UI"]

  Sim --> TIn --> CTF1
  CTF1 --> TVal
  CTF1 --> TDLQ
  TVal --> CTF2
  CTF2 --> TEnr
  CTF2 --> TDrv
  TEnr --> CTF3 --> TEpi
  TEpi --> CTF4
  TVal --> CTF4
  CTF4 --> TAdv
  CTF1 -.-> TState
  CTF2 -.-> TState
  CTF3 -.-> TState
  CTF4 -.-> TState
  TEnr --> WH
  TDrv --> WH
  TEpi --> WH
  TAdv --> WH
  TDLQ --> WH
  WH --> Render --> SSE
```

---

## 2. Live Cloud Execution Evidence (`GET /api/health` & `/api/snapshot`)

Captured directly from `https://roadpulse-console.onrender.com/api/health` and `/api/snapshot` at `2026-11-29T07:40:28.3808430Z`:

### Correlated Event Trace (Single Telemetry Reading Across Condense Stages)

| Field | Observed Value | Meaning |
|---|---|---|
| `eventId` | `45532842382e0d641a9b159e85897727` | Deterministic SHA-based ID (`asset`, `device`, `trip`, `timestamp`) |
| `asset` | `TRUCK_031` (`mode: LIVE`) | Condense Library Simulator vehicle (`5` active: `TRUCK_031`–`TRUCK_035`) |
| `topic` / `partition` / `offset` | `crash-tester_roadpulse-enriched` / `0` / `118657` | Actual Condense Kafka topic & offset forwarded by `RoadPulse Webhook 2.0` |
| `eventTime` | `1795938028633` | Original simulator telemetry timestamp (ms) |
| `qualityAt` (CTF 1) | `1795938028741` (`+108 ms`) | `quality.py` stamped `quality_processed_at` |
| `intelligenceAt` (CTF 2) | `1795938028939` (`+198 ms` after CTF 1) | `intelligence.py` stamped `intelligence_processed_at` |
| `receivedAt` (Render) | `1795938029659` (`+720 ms` after CTF 2) | Render `/api/condense/ingest` received webhook envelope (`via: "webhook"`) |
| **Total Event-to-Console Delay** | **`1026 ms`** (`delayP50: 742 ms`, `delayP95: 1020 ms`) | End-to-end latency from simulator event time to Render console |

### Topic & Connector Activity Summary

| Topic / Source | Observed Count | Rate | Status |
|---|---|---|---|
| `enriched` | `2775` | `5.0 /s` | Active live flow from CTF 2 |
| `driver-risks` | `219` | `0.4 /s` | Active live flow from CTF 2 |
| `risk-episodes` | `521` | `1.0 /s` | Active live flow from CTF 3 (`WATCH` / `STALE`) |
| `advisories` | `0` | `0.0 /s` | No `ELEVATED` episode in live 5-truck simulator traffic |
| `dlq` | `0` | `0.0 /s` | Zero rejected/malformed events in current window |
| `sources.webhook` | `3515` | — | Active (`RoadPulse Webhook 2.0` → Render `/api/condense/ingest`) |
| `sources.kafka` | `0` (`state: off`) | — | Direct Kafka pull disabled on Render (webhook path active) |
| `sources.simulation` | `0` | — | Remote simulation not yet triggered on Render |
| `rejected` / `duplicates` | `0` / `0` | — | Clean webhook envelopes |

---

## 3. Condense Outputs vs. Browser-Side Derivations

| Computed in Condense (`pipeline/roadpulse/`) | Computed in Browser (`src/lib/intel.ts`) |
|---|---|
| Schema/GPS/watermark validation & DLQ (`quality.py`) | `Driver score` & `attention` heuristic (`driverScore`) |
| 7 vehicle anomaly rules, risk score, driver window, attribution (`intelligence.py`) | `Risk Horizon` 5-min window comparison (`riskHorizon`) |
| H3 res-9 collective episodes, distinct vehicle counts, `WATCH`/`ELEVATED`/`STALE` (`collective.py`) | `hotspots` clustering, `evidenceStrength`, `lifecycle` UI labels |
| Proximity/heading/closing-distance Safety Relay advisories (`advisory.py`) | Dispatcher acknowledgement timestamps (`localStorage`) & 30 s response |

---

## 4. Verification Boundaries & Gaps

1. **Condense Console UI Logs:** Direct screenshots/logs inside `https://console.condense.io` require authenticated workspace login and were not directly captured from this terminal. Node names (`RoadPulse CTF1 Quality Gate`–`CTF4 Preventive Advisory`, `RoadPulse Webhook 2.0`, `RoadPulse Driver Telemetry`) are documented in `docs/ARCHITECTURE.md` and corroborated by the live `crash-tester_roadpulse-*` topic names, `qualityAt`/`intelligenceAt` timestamps, and Kafka partition/offset metadata on Render.
2. **Controlled Simulation Scenarios (B, C, H) on Cloud:** `sources.simulation.count` is `0` on Render and `advisories.count` is `0` in live traffic. Note that `pipeline/scenarios.py --post` runs stages locally and posts directly to `/api/sim/ingest` (bypassing Condense); genuine Condense cloud execution of Scenarios B, C, H requires configuring `RUN_SCENARIOS` on `RoadPulse Webhook 2.0` inside Condense Console.
