# Test evidence

Executed on 2026-11-29 on the developer laptop:

- GitHub Actions CI (`https://github.com/G-git-22/Road-Pulse.ai/actions/runs/46259728801`, commit `6d152bc`): **Both `pipeline` (`python -m pytest -q` on Python 3.12, covering CTF1–CTF4 unit tests, Welford z-score, shockwave propagation, zlib state snapshot, counterfactuals, and Scenarios A–M in full & quick form) and `console` (`npm test` 16/16 + `npm run build`) PASSED.**
- `npm test` (console server, `node --test server/*.test.mjs`) → **16 passed** (12 store unit/recovery/eviction/auth tests + 4 HTTP/SSE/`STATE_FILE` persistence integration tests).
- `pipeline> python scenarios.py --report ../docs/scenario-report.md` → A–H **PASS** (see `scenario-report.md`).
- Simulation replay into the running console (`--quick --only B C H --post …`): observed in the UI as described in the demo script.

Scenario tests run the **real stage code** in memory with a simulated clock; they do not go through Kafka or Condense. The live Condense path is evidenced separately by the running deployments, their logs and the console's end-to-end trace.

| # | Required case | Covered by | Result |
|---|---|---|---|
| 1 | Normal driving | Scenario A | Pass: no anomalies, alerts, episodes or rejections |
| 2 | Harsh braking, one vehicle | Scenario B; `test_harsh_braking_needs_corroboration_and_risk_formula` | Pass: detected for that truck only, area stays WATCH |
| 3 | Harsh acceleration | `test_other_vehicle_rules` | Pass |
| 4 | Harsh cornering / sudden steering | `test_other_vehicle_rules` (sudden swerve, abnormal rotation) | Pass |
| 5 | Multiple corroborating vehicles | Scenario C; `test_episode_elevated_watch_and_stale` | Pass: ELEVATED 4 of 5 (80 %) |
| 6 | Unrelated vehicles elsewhere | Scenario D | Pass: 3 separate WATCH episodes |
| 7 | Outside the time window | Scenarios E and F (evidence expires → STALE) | Pass |
| 8 | Outside the distance threshold | Scenario D (~5.5 km apart) | Pass |
| 9 | Duplicate events | Scenario G; `test_duplicate_dropped_and_timestamp_windows`; console `drops duplicate deliveries` | Pass |
| 10 | Invalid GPS | Scenario G (latitude 200); `test_impossible_gps_and_heading` | Pass: DLQ |
| 11 | Missing required fields | Scenario G; `test_missing_field_and_non_object` | Pass: DLQ |
| 12 | Delayed telemetry | Scenario G (300 s late → DLQ); `test_duplicate_dropped_and_timestamp_windows` | Pass |
| 13 | Out-of-order telemetry | console `out-of-order readings…`; quality watermark tests | Pass |
| 14 | Low-quality sensor data | `test_driver_windows_phone_fatigue_and_missing_monitoring` (missing monitoring never treated as attentive) | Pass |
| 15 | Risk escalation | Scenario F (WATCH → ELEVATED) | Pass |
| 16 | Risk decline | Scenario F (ELEVATED → WATCH) | Pass |
| 17 | Risk resolution | Scenarios B, E, F (→ STALE) | Pass |
| 18 | Risk recurrence | Scenario E (second ELEVATED episode, same location, 0 m apart) | Pass |
| 19 | Advisory creation | Scenario H; `test_advisory_for_approaching_vehicle_only` | Pass: SIM_TRUCK_06 at ~1.3 km, ETA ~105 s |
| 20 | Advisory delivery | Console Safety Relay page (shown → acknowledged) | Manual check only; no in-cab channel exists |
| 21 | Advisory acknowledgement | Console Safety Relay page | Manual check only |
| 22 | Subsequent telemetry | Console response column (speed 30 s before/after) | Manual check only; the slowdown in H is scripted, so it proves the measurement, not a real driver response |
| 23 | Backend disconnection and recovery | `kafka disconnection and recovery…` & `burst load…` (`server/store.test.mjs`); `test_runtime_snapshot_zlib_round_trip_and_budget` (`pipeline/tests/test_pipeline.py`); stage runtime state snapshots + commit-after-ack; console SSE auto-reconnect | Pass (store recovery, burst caps, and zlib snapshot round-trip); live broker disconnect not automated |
| 24 | Condense input/output verification | Live: CTF1–4 logs and console end-to-end trace (see `docs/CONDENSE-EXECUTION-EVIDENCE.md`) | Verified live on Render (`enriched` 5/s, `driver-risks`, `risk-episodes`); `advisories: 0` live |

Known gaps: no automated end-to-end test through a live Kafka cluster (needs credentials and would write to shared topics).
