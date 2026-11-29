# ROADPULSE AI — Five-Minute Hackathon Demo Script

**Target Duration:** `<= 5:00`  
**Live Console:** `https://roadpulse-console.onrender.com`  
**Repository:** `https://github.com/G-git-22/Road-Pulse.ai`  

> **Pre-Recording Requirement:** Before recording, ensure `RUN_SCENARIOS=B,C,H` (and `SCENARIO_WEBHOOK_URL=https://roadpulse-console.onrender.com/api/sim/ingest` with `WEBHOOK_AUTH_HEADER`) is triggered in Condense `RoadPulse Webhook 2.0` (or via `scenarios.py --quick --reset --only B C H --post ... --token ...`), and that Render is redeployed from `main`. Never present local simulation or static screens as live Condense execution.

---

## 1. Screen-by-Screen Sequence & Speaking Script

| Time | Screen / Action | Exact Speaking Script |
|---|---|---|
| **0:00–0:30** | **Live Dashboard** (`https://roadpulse-console.onrender.com`, top card) | *"Traditional fleet telematics treats every harsh-braking or swerve event in isolation, blaming the driver. One truck braking hard is an incident—but when several independent trucks brake hard at the exact same spot within minutes, that's a shared road risk. ROADPULSE AI turns individual telemetry into collective road-risk intelligence in real time."* |
| **0:30–1:00** | **Dashboard → Fleet → Road Risk** overview | *"ROADPULSE combines four capabilities: Driver Intelligence for fatigue and distraction, Collective Risk Detection across H3 cells, a traceable Risk Passport for every suspected hazard, Risk Horizon for emerging trends, and Safety Relay to warn approaching trucks."* |
| **1:00–2:00** | **Condense Workspace** (`https://console.condense.io`: Simulator + `CTF1`–`CTF4` + `RoadPulse Webhook 2.0` + stage `metrics` log) → **Console System tab** (**End-to-end trace**) | *"Everything runs on Condense. The Library Simulator streams 5 trucks at 1 Hz into four Python Custom Transforms—CTF1 Quality Gate, CTF2 Vehicle & Driver Intel, CTF3 Collective Road Intel, and CTF4 Preventive Advisory—then Webhook 2.0 delivers envelopes to Render. On the System tab, we can trace a single reading end-to-end with real Condense timestamps, Kafka partition, and offset."* |
| **2:00–3:00** | Switch console to **Simulation** (purple `SIMULATION` banner) → **Road Risk → Scenario C Episode → Risk Passport** | *"In Simulation mode, Scenario C sends 4 of 5 trucks braking hard at the same spot within a minute. CTF3 groups by H3 cell and direction, counts distinct vehicles, and escalates to ELEVATED once at least 3 trucks and 30% of observed traffic are affected. Opening the Risk Passport shows the exact measured values, thresholds, contributing trucks, and counter-evidence."* |
| **3:00–4:00** | **Safety Relay** tab (**Scenario H** advisory) | *"Once an episode reaches ELEVATED, CTF4 evaluates nearby vehicles. In Scenario H, `SIM_TRUCK_06` is within 1.5 km, moving, closing in, and within 60 degrees of the hazard—while contributing trucks are excluded. Safety Relay displays the advisory with distance and ETA, and tracks dispatcher acknowledgement separately."* |
| **4:00–4:30** | **Road Risk** (**Scenario B** episode) | *"To prevent false alarms, Scenario B has one truck brake hard while four pass normally. CTF3 counts distinct vehicles—never repeated samples from one truck—so the area stays at WATCH (1 of 5, 20%) and never escalates to ELEVATED."* |
| **4:30–5:00** | **Live Dashboard** + **Limitations** | *"Collective intelligence gives fleets earlier warning of shared hazards without blaming drivers for road conditions. Today it runs on H3 areas rather than road segments, uses explainable heuristics, and delivers advisories on the console—ready to scale to richer telemetry and in-cab channels."* |

---

## 2. Backup Plan (If Live Cloud / Internet Unstable)

1. Keep pre-captured API snapshots (`docs/CONDENSE-EXECUTION-EVIDENCE.md`) and a local fallback console (`npm start` at `http://localhost:8787`) ready on a second browser tab, clearly labeled if used.
2. Never crop or hide the purple `SIMULATION` banner when showing Scenarios B, C, or H.

---

## 3. Final Recording Checklist

- [ ] No `.env`, `INGEST_TOKEN`, `KAFKA_PASSWORD`, or personal emails visible on screen or in terminal history.
- [ ] Browser zoomed cleanly (`100%`–`110%`), notifications silenced (Do Not Disturb).
- [ ] Both **Live** (`LIVE` badge) and **Simulation** (purple `SIMULATION` banner) clearly shown and distinguished.
- [ ] Total recording length verified `<= 5:00` before upload.
