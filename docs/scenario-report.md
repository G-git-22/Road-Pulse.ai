# Scenario validation report

Generated 2026-11-28T20:45:32.465Z by `pipeline/scenarios.py` running the real ROADPULSE stage code (quality → intelligence → collective → advisory) in memory with a simulated clock.

All readings are **SYNTHETIC** (`data_mode=SIMULATION`, vehicle ids `SIM_*`, test road near 13.00 N, 80.20 E). Nothing here was sent to Kafka or Condense.

| # | Scenario | Input | Expected | Actual | Result |
|---|---|---|---|---|---|
| A | Normal traffic | 1300 readings, 5 trucks | No driving anomalies, no driver alerts, no risk episodes, no advisories, no rejections. | 0 anomalies, 0 driver alerts, 0 episodes, 0 rejected | PASS |
| B | Individual harsh braking | 1300 readings, 5 trucks | Harsh braking detected for SIM_TRUCK_02 only; the area stays WATCH (1 truck) and never becomes ELEVATED. | harsh braking from ['SIM_TRUCK_02']; episode states [['WATCH', 'STALE']] | PASS |
| C | Collective road risk | 1300 readings, 5 trucks | A braking episode reaches ELEVATED with >= 3 independent trucks and an affected ratio >= 30%. | ELEVATED with 4 of 5 trucks (ratio 80%), attribution ROAD_RELATED | PASS |
| D | Unrelated incidents | 780 readings, 3 trucks | Three separate WATCH episodes, none ELEVATED: distance keeps them apart. | 3 separate episodes, 0 ELEVATED | PASS |
| E | Recurring risk | 2340 readings, 9 trucks | Two separate ELEVATED episodes within 500 m of each other (recurrence), the first resolving to STALE in between. | 2 ELEVATED episodes; first went ['WATCH', 'ELEVATED', 'WATCH', 'STALE']; 0 m apart | PASS |
| F | Risk evolution | 1040 readings, 4 trucks | The episode goes WATCH -> ELEVATED -> STALE in that order. | state sequence ['WATCH', 'ELEVATED', 'WATCH', 'STALE'] | PASS |
| G | Poor data quality | 66 readings, 1 trucks | Missing field, invalid GPS, future and late readings go to the dead-letter queue with a reason; the exact duplicate is dropped silently; the GPS jump is rejected; clean readings pass. | 5 rejected (impossible GPS movement; late event; schema; timestamp 2026-11-28T20), 1 duplicate dropped, 60 clean readings passed | PASS |
| H | Safety Relay | 1500 readings, 6 trucks | SIM_TRUCK_06 receives a PROXIMITY_POTENTIAL_HAZARD advisory within 1.5 km, approaching and heading towards the area. Its later slowdown is part of the synthetic script, shown only as an observation. | advisory to SIM_TRUCK_06 at 1488 m, ETA 119 s, relative bearing 0.0° | PASS |

Known limitation: the scenarios run the stage code locally; on Condense the same code runs as four deployed custom transforms.
