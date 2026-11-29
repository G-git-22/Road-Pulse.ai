# ROADPULSE AI — Mobility Relevance & Impact Validation

**Document Date:** `2026-11-29`  
**Scope:** Mobility problem definition, stakeholder value, measurable impact formulas, 15-case validation matrix, spatial/data limitations, and strict 25-mark Mobility Relevance & Impact evaluation.

---

## 1. The Real Mobility Problem & Intended Users

Heavy commercial vehicles require significantly longer stopping distances than passenger cars and frequently encounter delayed visibility of downstream hazards (standing water, sudden bottlenecks, stalled vehicles, or road-surface failures). Conventional fleet telematics flags each harsh-braking or swerving event in isolation—blaming the driver while missing the shared environmental hazard—and suffers from **alert fatigue** when uncorroborated warnings are broadcast.

| Stakeholder | Problem Solved | Operational Action Supported |
|---|---|---|
| **Fleet Safety Manager** | Delayed awareness of shared corridor hazards | Uses `ELEVATED` episodes, `operational_guidance`, and `Risk Passport` evidence to alert dispatch and review corridor exposure |
| **Commercial Vehicle Driver** | Approaching a downstream hazard without line-of-sight warning | Targeted `PROXIMITY_POTENTIAL_HAZARD` advisory (`recommended_action`, `warning_lead_time_s`) — **console-displayed only; no in-cab channel claimed** |
| **Fleet Operations Team** | Conflating driver fatigue/distraction with road conditions | Separates `DRIVER_RELATED`, `ROAD_RELATED`, `MIXED`, and `UNKNOWN` attribution |
| **Road-Risk Monitoring Team** | Distinguishing isolated spikes from recurring hotspots | `WATCH` / `ELEVATED` / `STALE` lifecycle + bounded `memory` (historical context never triggers live warnings) |

---

## 2. How ROADPULSE Distinguishes Driver Behaviour vs. Shared Road Hazards

1. **CTF1 (`quality.py`):** Rejects malformed schemas, late (`> 120 s`), future (`> 10 s`), duplicate (`stable_id`), and impossible GPS (`> 200 km/h`) events to `roadpulse-dlq` so bad telemetry cannot create hazards.
2. **CTF2 (`intelligence.py`):** Evaluates 7 rules (`harsh_braking`, `emergency_braking_evidence`, `harsh_acceleration`, `sudden_swerve`, `road_surface_anomaly`, `possible_traction_loss`, `abnormal_rotation`) with brake/speed corroboration, `0.6x` congestion braking discount, 60 s driver-monitoring window, and Welford online z-score outlier detection.
3. **CTF3 (`collective.py`):** Groups by `(H3 res-9 anchor + ring-1, anomaly family, compatible direction)` over `180 s`. Counts **distinct `asset_id`s** (`best` dict), requiring **`>= 3` distinct vehicles** and **`>= 30%` affected ratio** for `ELEVATED`. Emits `operational_guidance`, `fingerprint`, `confidence`, `trajectory`, `counterfactual`, and `memory`.
4. **CTF4 (`advisory.py`):** Evaluates `ELEVATED` episodes against approaching non-contributing vehicles (`<= 1500 m`, fresh `<= 15 s`, speed `>= 5 km/h`, closing `>= 1 m`, relative bearing `<= 60°`, `600 s` cooldown).

---

## 3. Measurable Mobility Impact Metrics & Formulas

| Metric | Source | Formula / Definition | Verification Status |
|---|---|---|---|
| **Warning Lead Time (`warning_lead_time_s`)** | `advisory.py` | `max(0.0, (dist / (speed_kmh / 3.6)) - max(0.0, now - event_time))` | **TESTED LOCALLY** (`test_mobility_validation.py`) |
| **Potential Exposure (`exposure`)** | `advisory.py` | `{nearby_vehicles, excluded_contributors, approaching_eligible}` within `1500 m` | **TESTED LOCALLY** (`test_mobility_validation.py`) |
| **Evidence Confidence (`confidence.category`)** | `collective.py` | Transparent category (`HIGH_CORROBORATED`, `MODERATE_EMERGING`, `LOW_ISOLATED`, `INSUFFICIENT_STALE`) — not a calibrated probability | **TESTED LOCALLY** |
| **Detection Latency (`delayP50`, `delayP95`)** | `server/store.mjs` | `receivedAt - eventTime` across `enriched` records | **VERIFIED IN CLOUD** (`693 ms` P50, `994 ms` P95 on Render) |
| **Console Mobility Summary (`feed.mobilityImpact`)** | `server/store.mjs` | `{elevatedEpisodes, watchEpisodes, staleEpisodes, advisoriesIssued, medianWarningLeadTimeS, totalContributingVehicles}` | **VERIFIED** (`npm test` 17/17; `0` advisories in live Render) |

---

## 4. Verification Separation (15-Case Mobility Suite + Cloud State)

- **TESTED LOCALLY / IN CI (`pipeline/tests/test_mobility_validation.py`):** All 15 cases (single-vehicle non-escalation, multi-vehicle `ELEVATED`, repeated single-vehicle dedupe, unrelated locations, stale expiry, opposite directions, approaching advisory + lead time, receding exclusion, contributor exclusion, 600 s cooldown, lifecycle, `SIMULATION` isolation, historical memory non-triggering, DLQ filtering, insufficient ratio).
- **VERIFIED IN CLOUD (`https://roadpulse-console.onrender.com`):** Live `CTF1`–`CTF3` (`WATCH`/`STALE`) flow (`987` webhook records, `delayP50: 693 ms`, `67 MB` RAM, `401` sim auth).
- **NOT VERIFIED IN CLOUD (`SIMULATED` / `NOT IMPLEMENTED`):** Live `ELEVATED` + `CTF4` advisories (`advisories: 0` on Render), physical in-cab hardware delivery (**NOT IMPLEMENTED**), road-network/OSM map matching (**NOT IMPLEMENTED** — H3 res-9 cells are ~500 m approximations).

---

## 5. Strict Mobility Relevance & Impact Jury Evaluation (25 Marks)

*(Provisional internal assessment framework; not an official Configure 2026 rubric.)*

| Evaluation Dimension | Max | Awarded | Evidence & Remaining Gap |
|---|---:|---:|---|
| Clearly defined real mobility problem & urgency | 4 | **4** | Heavy-vehicle stopping physics, secondary-crash lead time, and isolated-vs-collective attribution clearly grounded |
| Relevance to actual mobility stakeholders | 4 | **4** | Distinct guidance for Fleet Safety Manager, Operations, Monitoring, and Drivers (`operational_guidance`, `recommended_action`) |
| Quality of collective road-risk intelligence | 5 | **5** | Distinct-vehicle counting, `>= 3` & `>= 30%`, direction/H3 clustering, `STALE` non-safety guarantee, counterfactuals |
| Preventive action & real-time usefulness | 4 | **3** | CTF4 proximity/bearing/closing/cooldown verified in CI; **-1** because cloud `advisories: 0` and console-only (no in-cab channel) |
| Measurable & evidence-backed impact | 4 | **4** | `warning_lead_time_s`, `exposure`, `delayP50`/`delayP95`, `mobilityImpact` summary, and 15-case validation suite |
| Practicality, scalability & deployment pathway | 4 | **3** | Runs on Condense + Render Free (`67 MB` RAM); **-1** for H3 cell vs. road-segment limitation and pending Condense `RUN_SCENARIOS` |
| **TOTAL** | **25** | **23** | **23 / 25** (reaches **24/25** once `RUN_SCENARIOS=H,M` runs through Condense on Render) |
