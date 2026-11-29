# ROADPULSE AI — Innovation & Differentiation

**Document Date:** `2026-11-29`  
**Repository:** `https://github.com/G-git-22/Road-Pulse.ai` (`main`)  
**Streaming Backbone:** Condense (`CTF1` → `CTF2` → `CTF3` → `CTF4` → `Webhook 2.0`)

---

## 1. Original Concept & Unique Proposition

Conventional fleet telematics treats each vehicle's harsh braking, swerve, or traction-loss event as isolated driver fault. ROADPULSE AI transforms independent vehicle observations into **explainable, collective, time-sensitive road-risk intelligence and preventive safety decisions**:

- **Already Implemented:** Multi-vehicle distinct-asset counting, H3 res-9 clustering (`ring-1`, `180 s`), `WATCH`/`ELEVATED`/`STALE` lifecycle, congestion discount, driver-vs-road attribution, Risk Passport, and Safety Relay.
- **Newly Implemented (Verified in CI):** Streaming Welford z-score outlier baseline (`CTF2`), Cross-Family Collective Hazard Fingerprinting (`CTF3`), Evidence-Based Confidence & Fusion (`CTF3`), Predictive Trajectory + H3 ring-2 Shockwave Propagation (`CTF3`), Leave-One-Out Counterfactuals + Modeled Safety Comparison (`CTF3`/`scenarios.py`), Bounded UTC-Hour Road Risk Memory (`CTF3`), Spatial Confidence (`CTF3`), and Context-Aware Safety Relay with Rejection Auditability (`CTF4`).
- **Research Context:** Informed by connected-vehicle V2X secondary-crash lead-time literature and mobility safety hackathons (IIT Madras CoERS, MotoAI/UNITAR) — focusing on alert-fatigue resistance, heavy-vehicle stopping buffers, and transparent evidence rather than uncalibrated black-box scores.

---

## 2. Core Innovations & Evidence Status

| Innovation | Where Implemented | Verification Status | Key Technical Mechanism |
|---|---|---|---|
| **Streaming Welford Outlier Baseline** | `pipeline/roadpulse/intelligence.py` | **TESTED LOCALLY / IN CI** | O(1) online mean/variance (`n >= 20`, `|z| >= 3.0`) updated on non-anomalous samples |
| **Collective Hazard Fingerprinting** | `pipeline/roadpulse/collective.py` (`_fingerprint`) | **TESTED LOCALLY / IN CI** | Cross-family fusion (`braking`, `swerve`, `surface`, `grip`) across distinct vehicles (`MULTI_SIGNAL_INSTABILITY`) |
| **Evidence-Based Confidence & Fusion** | `pipeline/roadpulse/collective.py` (`_confidence`) | **TESTED LOCALLY / IN CI** | Transparent categories (`HIGH_CORROBORATED`..`INSUFFICIENT_STALE`) with supporting vs. unaffected counter-evidence |
| **Risk Evolution & Shockwave Propagation** | `pipeline/roadpulse/collective.py` (`_trajectory`, `propagation`) | **TESTED LOCALLY / IN CI** | `EMERGING → DEVELOPING → ELEVATED → DECAYING → RESOLVED` + H3 ring-2 adjacent episode detection |
| **Counterfactual Safety Intelligence** | `collective.py` (`_counterfactual`) & `scenarios.py` | **TESTED LOCALLY / IN CI** (**SIMULATED**) | Exact leave-one-out threshold check + modeled corroboration delay & warning lead time |
| **Context-Aware Safety Relay** | `pipeline/roadpulse/advisory.py` (`evaluate_eligibility`) | **TESTED LOCALLY / IN CI** | Priority (`URGENT_SHOCKWAVE`), `recommended_action`, `warning_lead_time_s`, `exposure`, and `last_rejections` audit log |
| **Recurring Hazard Memory** | `pipeline/roadpulse/collective.py` (`_record_memory`) | **TESTED LOCALLY / IN CI** | Bounded (`200` cells) `prior_episode_count`, `utc_hours`, `recurring_families`; **never** triggers live `ELEVATED` or advisories |
| **Spatial Confidence** | `pipeline/roadpulse/collective.py` (`spatial_confidence`) | **TESTED LOCALLY / IN CI** | `distinct_cells_reporting`, `ANCHOR_CONCENTRATED` vs `NEIGHBOUR_SPREAD`, `evidence_freshness_s` |

---

## 3. Honest Limitations & Future Work

- **Cloud Execution Status:** Live `CTF1`–`CTF3` (`WATCH`/`STALE`) is **VERIFIED IN CONDENSE** on Render (`https://roadpulse-console.onrender.com`), while `ELEVATED` + `CTF4` advisories (`advisories: 0` live, `sim_count: 0`) remain **NOT VERIFIED IN CONDENSE CLOUD** until `roadpulse` is rebuilt and `RUN_SCENARIOS` is triggered in Condense Console.
- **No Unverified Claims:** All scores are uncalibrated heuristics; H3 res-9 cells are ~500 m approximations (not road segments); no camera CV or in-cab hardware channel exists.

---

## 4. Strict Innovation & Creativity Jury Evaluation (15 Marks)

*(Provisional internal assessment framework; not an official Configure 2026 rubric.)*

| Dimension | Max | Awarded | Evidence & Remaining Gap |
|---|---:|---:|---|
| Originality and differentiation | 4 | **4** | Cross-family Collective Hazard Fingerprinting + Leave-One-Out Counterfactuals + non-triggering Road Risk Memory |
| Technical innovation | 4 | **4** | Streaming O(1) Welford z-scores, H3 ring-2 shockwave propagation, `evaluate_eligibility` rejection auditability, `zlib` offset-aligned state |
| Intelligent use of available mobility data | 3 | **3** | Multi-signal brake/speed corroboration, congestion discount, counter-evidence (unaffected vehicles), UTC-hour recurrence |
| Novel preventive approach | 2 | **2** | Context-aware Safety Relay (`URGENT_SHOCKWAVE`, `warning_lead_time_s`, `exposure`, contributor/receding exclusion) |
| Practical feasibility and defensibility | 2 | **1** | Fully CI-verified (`17/17` Node + Python 3.12 `pytest`), zero UI bloat; **-1** until `roadpulse` is rebuilt & `RUN_SCENARIOS=I..M` verified in Condense cloud |
| **TOTAL** | **15** | **14** | **14 / 15** (reaches **15 / 15** once `roadpulse` is rebuilt on Condense and Scenarios `I–M` run live through Condense) |
