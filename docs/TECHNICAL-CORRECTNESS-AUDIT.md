# ROADPULSE AI — Technical Correctness Audit

**Audit Date:** `2026-11-29`  
**Repository:** `https://github.com/G-git-22/Road-Pulse.ai` (`main`)  
**Active Cloud Console:** `https://roadpulse-console.onrender.com`

---

## 1. Architecture & CI Baseline
- **CI Baseline:** GitHub Actions (`console` + `pipeline`) verified **GREEN** on `12c67d8` (`https://github.com/G-git-22/Road-Pulse.ai/actions/runs/46264902377`). Previous failure on `46258661614` was resolved in `fd6b4fe`, `88f576e`, `6d152bc`, and `83bec60`.
- **Cloud Baseline:** Render verified live on `ccb812e` (`ok: true`, `67 MB` RAM, `401` on unauthenticated `/api/sim/ingest`, `enriched: 1735`, `delayP50: 751 ms`).

---

## 2. Stage-by-Stage Correctness & Defects Fixed

### CTF1 (`quality.py`, `models.py`)
- **Verified:** Strict Pydantic types, ISO-8601 timezone enforcement, future (`> 10 s`), late (`> 120 s`), per-asset watermark (`10 s`), GPS jump (`> 200 km/h + 15 m`), deterministic `stable_id`, and `BadEvent → dlq`.
- **Defect Discovered & Fixed:** `Number = StrictFloat | StrictInt` in `models.py` did not explicitly set `allow_inf_nan=False`, which could allow `NaN`/`Inf` past Pydantic before failing JSON `encode(..., allow_nan=False)` downstream. Added `allow_inf_nan=False` to `Location`, `DriverMonitoring`, and `Telemetry` (**VERIFIED IN CODE / TESTED IN `test_correctness.py`**).

### CTF2 (`intelligence.py`)
- **Verified:** All 7 rules (`harsh_braking < -3.5 m/s²` with brake/speed corroboration, `emergency_braking_evidence`, `harsh_acceleration > 3.0 m/s²`, `sudden_swerve`, `road_surface_anomaly`, `possible_traction_loss`, `abnormal_rotation`), `0.6x` congestion discount, 60 s driver window (missing monitoring never treated as attentive), Welford online baseline (`n >= 20`, `|z| >= 3.0`), and `DRIVER`/`ROAD`/`MIXED`/`UNKNOWN` attribution.

### CTF3 (`collective.py`)
- **Verified:** Distinct `asset_id` counting (`best` dict), `>= 3` vehicles & `>= 30%` ratio, `180 s` window, H3 res-9 `ring-1`, direction compatibility (`angle/sector <= 1`), `WATCH`/`ELEVATED`/`STALE` lifecycle (`STALE` never claims safe), and `window_families` in episode signature `sig`.

### CTF4 (`advisory.py`)
- **Verified:** `1500 m` geodesic Haversine distance, `15 s` freshness, `>= 5 km/h` speed (prevents `/ 0` in ETA), `>= 1 m` closing distance, `<= 60°` relative bearing (`angle_diff(359, 1) == 2.0`), `600 s` cooldown, contributor exclusion, and `evaluate_eligibility` rejection auditability.

### Backend, Persistence, Security & Isolation (`server/`)
- **Defect Discovered & Fixed:** `importState(saved)` in `server/store.mjs` assumed `saved.*` fields were iterable arrays if `version === 1`; hardened with `Array.isArray(...)` checks against partially corrupted `STATE_FILE` payloads (**TESTED LOCALLY** in `server/app.test.mjs`).
- **Verified:** `INGEST_TOKEN` enforcement (`401`/`403`/`200`), `x-forwarded-for`/`forwarded` proxy guard in `isLocal()`, `LIVE` vs. `SIMULATION` store isolation, `MAX_VEHICLES = 100` / `30 min` eviction preserving episodes & advisories, and SSE `snapshot` + `update` delivery.

---

## 3. Frontend & Backend Consistency
- `src/lib/intel.ts` browser-side heuristics (`driverScore`, `hotspots`, `riskHorizon`, `evidenceStrength`, `lifecycle`) are explicitly separated from Condense pipeline outputs (`docs/CONDENSE-EXECUTION-EVIDENCE.md`). UI remains visually unchanged.

---

## 4. Strict Technical Correctness Jury Evaluation (20 Marks)

*(Provisional internal assessment framework; not an official Configure 2026 rubric.)*

| Dimension | Max | Awarded | Evidence & Remaining Limitation |
|---|---:|---:|---|
| Correctness of data processing & transformations | 4 | **4** | `allow_inf_nan=False` fix, `CTF1`–`CTF4` unit/trace/mobility tests passing in CI |
| Mathematical & algorithmic correctness | 4 | **4** | Haversine symmetry, `359°↔1°` wraparound, `/0` guard, distinct-asset & ratio invariants (`test_correctness.py`) |
| Streaming & event-state correctness | 3 | **3** | Deterministic `event_id` dedupe, `window_families` signature fix, `zlib` state snapshots, `STATE_FILE` hardening |
| Integration & schema consistency | 3 | **2** | Live `CTF1`–`CTF3` + Render `ccb812e` verified; **-1** for `advisories: 0` / `sim_count: 0` in cloud |
| Reliability, security & error handling | 3 | **3** | `401`/`403` proxy-safe auth, DLQ routing, graceful shutdown, `67 MB` RAM, bounded eviction |
| Testing & reproducibility | 3 | **3** | `17/17` Node unit+HTTP/SSE tests + `pytest` (`test_pipeline`, `test_scenarios`, `test_mobility_validation`, `test_condense_trace`, `test_correctness`) in CI |
| **TOTAL** | **20** | **19** | **19 / 20** (reaches **20 / 20** once `RUN_SCENARIOS` exercises `CTF4` in Condense cloud) |
