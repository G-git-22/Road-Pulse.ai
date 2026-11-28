# Five-minute demo script

Before recording: `npm start`, open http://localhost:8787 in **Live** mode, have a terminal ready in `pipeline/`, and the Condense workspace open in another tab.

| Time | Show | Say |
|---|---|---|
| 0:00–0:30 | Dashboard top card ("Collective road-risk intelligence") | One truck braking is an incident; many independent trucks braking at one spot is a road risk. Telemetry from one vehicle can't tell the two apart. |
| 0:30–1:15 | Condense workspace: simulator + CTF1–CTF4 Running, a stage log with `metrics` lines. Then console **System**: pipeline proof table and **End-to-end trace** (event id, Condense stage timestamps, Kafka offset, delay) | Live telemetry enters Condense, four custom transforms process it, the console reads the processed topics. The trace shows one reading's path with real timestamps. |
| 1:15–2:00 | Switch to **Simulation** (purple banner). Run `python scenarios.py --quick --reset --only B --post http://localhost:8787/api/sim/ingest`. Show the braking event and the area staying **WATCH 1 of 5** | A single truck's harsh braking is detected with its readings and thresholds, but it does not become a collective risk. |
| 2:00–3:00 | Run `--quick --reset --only C --post …`. Road risk → episode reaches **Elevated** (4 of 5 trucks). Open the **Risk Passport**: lifecycle, trucks, evidence timeline with values, counter-evidence | Independent trucks corroborate each other. The passport explains why, with every reading and the trucks that passed without trouble. |
| 3:00–3:45 | Run `--quick --reset --only H --post …`. **Safety Relay**: advisory to SIM_TRUCK_06 with distance and ETA; acknowledge it; before/after speed. **Road risk → Risk Horizon** | The engine warns only trucks approaching and heading towards the area. Acknowledgement and observed response are tracked separately; we don't claim causation. |
| 3:45–4:30 | `pipeline> python -m pytest -q` (43 passed) and `npm test` (8 passed); `docs/scenario-report.md` table | Scenarios A–H run the real stage code: normal traffic, isolated vs collective, unrelated locations, recurrence, evolution, bad data, Safety Relay. |
| 4:30–5:00 | Live dashboard | Impact: earlier warning of shared hazards across a fleet. Limits: H3 areas not road segments, no speed limits, heuristic scores, simulator data. |

Scenario C needs about 2 minutes in `--quick` mode; start it during the previous section.
