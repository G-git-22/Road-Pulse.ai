# ROADPULSE AI — Collective Road-Risk Intelligence on Condense

One truck braking hard is an incident. Several independent trucks braking hard at the same spot within minutes is a **shared road risk**.
RoadPulse turns individual vehicle telemetry into explainable, collective road-risk intelligence in real time, and warns trucks heading towards the area.

```
Condense Data Simulator (Driver Behavior And Safety)
   │  crash-tester_driver-behavior-safety
   ▼
CTF 1 Quality gate ──────────────► roadpulse-dlq          (schema, ranges, late/future, duplicates, GPS jumps)
   │  roadpulse-validated
   ▼
CTF 2 Vehicle & driver intelligence ► roadpulse-driver-risks (fatigue, phone, eyes off road, seatbelt)
   │  roadpulse-enriched                (7 anomaly rules, risk score, likely cause, H3 cell + direction)
   ▼
CTF 3 Collective road intelligence ─► roadpulse-risk-episodes (WATCH / ELEVATED / STALE across independent trucks)
   ▼
CTF 4 Safety Relay ─────────────────► roadpulse-advisories   (truck ≤ 1.5 km, approaching, heading ≤ 60°)
   │
   ▼   Kafka (direct) or Condense webhook (POST /api/condense/ingest)
RoadPulse console (Node server + React UI, live over server-sent events)
```

All four stages are Python **Condense custom transforms** built from one codebase (`pipeline/`), published as the `roadpulse` app and deployed four times with `RP_STAGE=quality|intelligence|collective|advisory`. State is snapshotted to `roadpulse-state` for restart recovery; offsets are committed only after outputs are acknowledged (at-least-once, idempotent downstream).

## Repository

| Path | What it is |
|---|---|
| `pipeline/roadpulse/` | The four Condense stages: `quality.py`, `intelligence.py`, `collective.py`, `advisory.py`, shared `runtime.py` (Kafka loop, DLQ, retries, state) |
| `pipeline/scenarios.py` | Reproducible **synthetic** scenarios A–H (labelled `SIMULATION`, vehicles `SIM_*`) run through the real stage code |
| `pipeline/tests/` | 43 pytest tests: stage unit tests and scenarios A–H (full and quick versions) |
| `server/` | Console server: Kafka bridge or webhook ingest, live state, SSE stream, separate simulation channel |
| `src/` | Console UI (React + Leaflet): dashboard, live map, fleet, drivers, trips, safety events, road risk, Safety Relay, reports, system |
| `docs/` | Architecture, demo script, test evidence, scenario report, compliance checklist |

## Run it

Requirements: Node 22, Python 3.12.

```powershell
npm install
copy .env.example .env      # then put the Kafka sandbox password in KAFKA_PASSWORD
npm run build
npm start                   # http://localhost:8787
```

Tests:

```powershell
npm test                                    # console server (node:test)
cd pipeline; python -m venv .venv; .venv\Scripts\pip install -r requirements.txt pytest; .venv\Scripts\python -m pytest -q
```

Simulation (never mixed with live data; shown under a purple SIMULATION banner after switching the console to **Simulation**):

```powershell
cd pipeline; .venv\Scripts\python scenarios.py --quick --only B C H --post http://localhost:8787/api/sim/ingest
```

## Data

- **Live:** the Condense Library Data Simulator "Driver Behavior And Safety" (synthetic, provided by Condense), 5 trucks at 1 reading/s.
- **Simulation:** `pipeline/scenarios.py`, deterministic synthetic readings labelled `data_mode=SIMULATION`, `event_source=roadpulse-scenario-generator`.
- No external APIs in the processing path. Map tiles come from OpenStreetMap in the browser only.

## Honest limitations

- Hazard areas are H3 map cells (~500 m with neighbours), **not verified road segments**; episodes are *suspected* hazards. No speed limits or road network are available, so there is no speeding detection and no corridor analysis.
- Driver-monitoring signals are the simulator's precomputed values; there is no camera or computer vision.
- Scores (risk, driver safety, evidence strength, stability, smoothness) are explainable heuristics, not calibrated probabilities.
- The console keeps state in memory; browser-side history (trips, routes, fingerprints) starts when the page opens.
- Advisory "delivery" means shown on the console; there is no in-cab channel.
- Sandbox topics keep 30 minutes of data.

See `docs/` for the architecture, the demo script and the evidence behind each claim.
