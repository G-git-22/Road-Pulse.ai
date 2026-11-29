# Condense Operational Alerts Specification & Runbook

**Workspace:** `Crash Tester` (Hackathon cluster — `https://console.condense.io`)  
**Baseline Reference:** `docs/CONDENSE-EXECUTION-EVIDENCE.md` (captured `2026-11-29T07:40:28Z`: `enriched` `5.0/s`, `delayP50 = 742 ms`, `delayP95 = 1020 ms`, `dlq = 0`)  
**Status Summary:** **Pending manual configuration in Condense Console UI.** No alerts are currently active; do not treat these recommendations as live until enabled in `https://console.condense.io`.

---

## 1. Deployed Condense Nodes Covered

1. `RoadPulse Driver Telemetry` — Library Data Simulator (`Driver Behavior And Safety`, 1000 ms, 5 trucks)
2. `RoadPulse CTF1 Quality Gate` — Python custom transform (`RP_STAGE=quality`)
3. `RoadPulse CTF2 Vehicle Driver Intel` — Python custom transform (`RP_STAGE=intelligence`)
4. `RoadPulse CTF3 Collective Road Intel` — Python custom transform (`RP_STAGE=collective`)
5. `RoadPulse CTF4 Preventive Advisory` — Python custom transform (`RP_STAGE=advisory`)
6. `RoadPulse Webhook` (`RoadPulse Webhook 2.0`, `runtheproject` 2.0.0)

---

## 2. Operational Alert Matrix (Baseline-Calibrated)

| Alert Name | Monitored Component | Trigger Condition | Threshold | Notification Destination | Test Result | Configuration Status |
|---|---|---|---|---|---|---|
| `rp-node-down-or-crash` | All 6 nodes (`Driver Telemetry`, `CTF1`–`CTF4`, `RoadPulse Webhook`) | Node state transitions away from `Running` / container restart loop | `status != Running` for `>= 60 s` | Team email / Slack webhook configured in Condense Alerts | Not tested (requires Condense UI) | **Pending manual setup** |
| `rp-throughput-stall` | `RoadPulse CTF1 Quality Gate`, `RoadPulse CTF2 Vehicle Driver Intel` | Input/output message rate drops to zero while simulator is active (baseline: `5.0 msg/s`) | `0 msg/s` for `>= 120 s` | Team email / Slack webhook | Not tested (requires Condense UI) | **Pending manual setup** |
| `rp-webhook-delivery-failure` | `RoadPulse Webhook` (`runtheproject` 2.0.0) | HTTP POST to Render `/api/condense/ingest` returns non-2xx (`401`/`403`/`5xx`) or times out | `>= 3` failed deliveries in `60 s` | Team email / Slack webhook | Not tested (requires Condense UI) | **Pending manual setup** |
| `rp-dlq-spike` | `crash-tester_roadpulse-dlq` (CTF1 `quality.py`) | Bad/missing/late/GPS-jump records routed to DLQ (baseline: `0`) | `> 5` DLQ records in `60 s` (or `> 5%` of input rate) | Team email / Slack webhook | Not tested (requires Condense UI) | **Pending manual setup** |
| `rp-stage-latency-high` | `CTF1`–`CTF4` (`metrics` `p95` processing / e2e delay; baseline: `delayP95 = 1020 ms`) | Processing or end-to-end delay exceeds 3× baseline | `p95 > 3000 ms` for `>= 180 s` | Team email / Slack webhook | Not tested (requires Condense UI) | **Pending manual setup** |
| `rp-consumer-lag-backlog` | `CTF1`–`CTF4` consumer groups (`crash-tester_roadpulse-*`) | Uncommitted offset lag grows continuously (`metrics` `lag`) | `lag > 500` messages for `>= 120 s` | Team email / Slack webhook | Not tested (requires Condense UI) | **Pending manual setup** |
| `rp-safety-pipeline-failure` | `RoadPulse CTF3 Collective Road Intel` & `RoadPulse CTF4 Preventive Advisory` | Unhandled stage exception, `checkpoint` failure (`state_bytes` > `900 KB` or commit error), or `advisories` delivery error | `>= 1` `ERROR` / `checkpoint` failure in `60 s` | Team email / Slack webhook (high priority) | Not tested (requires Condense UI) | **Pending manual setup** |

---

## 3. Manual Configuration Steps in Condense Console

1. Sign in to `https://console.condense.io` and open workspace **`Crash Tester`**.
2. Go to **Alerts / Notification Channels** and add your destination (email or Slack/Teams webhook — never commit channel URLs or tokens to Git).
3. For each of the 6 nodes (`RoadPulse Driver Telemetry`, `CTF1`–`CTF4`, `RoadPulse Webhook`), open the node's **Monitoring / Alerts** tab and create the node-level rules from Section 2 (`status != Running` for `>= 60 s`, `0 msg/s` for `>= 120 s`, `p95 > 3000 ms`, `lag > 500`, and webhook HTTP error count).
4. For `rp-dlq-spike` and `rp-safety-pipeline-failure`, attach log/topic conditions on `crash-tester_roadpulse-dlq` and `CTF3`/`CTF4` error logs.
5. **Safe Controlled Verification:**
   - **DLQ test:** Send one malformed payload (missing `speed_kmh` or `latitude: 200.0`) or temporarily lower the DLQ alert threshold to `> 0` in `60 s`, verify the notification arrives at the destination, then restore `> 5`.
   - **Webhook failure test:** Temporarily point `WEBHOOK_URL` to a non-existent path or pause `RoadPulse Webhook` for `60 s`, verify the alert fires, and restore immediately.
6. Update **Test result** and **Configuration status** in Section 2 once verified.
