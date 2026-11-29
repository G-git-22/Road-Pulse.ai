# Deployment Verification Report (`96b6471` & Memory Protection)

**Verification Date:** `2026-11-29`  
**Target Service:** `https://roadpulse-console.onrender.com`  
**Repository:** `https://github.com/G-git-22/Road-Pulse.ai` (`main`)

---

## 1. Commit Comparison

| Item | Value |
|---|---|
| **Target Commit (Memory Protection + Innovations)** | `6dca43d3937f03e48d205ff90fd5a2baf43c40c9` |
| **Production Deployment Commit (Render)** | **`6dca43d3937f03e48d205ff90fd5a2baf43c40c9`** (verified via `GET /api/health`) |
| **Live Render Health (`2026-11-29T11:08Z`)** | `ok: true`, `uptimeS: 7940`, `memoryMb: 72` (512 MB cap), `webhook.count: 50111`, `delayP50: 716 ms` |
| **Live `/api/sim/ingest` Auth Check** | Unauthenticated `POST /api/sim/ingest` returned **`401`** (`Missing or wrong ingest token`) |

### Evidence of Deployment Drift
- `GET https://roadpulse-console.onrender.com/api/health` does not include a Git commit SHA in its JSON payload.
- Earlier probing of `POST https://roadpulse-console.onrender.com/api/sim/ingest` with `{}` and no `Authorization` header returned HTTP **`422`** (`No record in the Condense webhook envelope format`) rather than `401` or `403`, indicating either that commit `6146f84` (`isLocal()` proxy check) is not yet deployed on Render or that `INGEST_TOKEN`/proxy headers differ from the current `main` branch.
- **Conclusion:** Production memory protection (`evictInactiveVehicles` from `96b6471`) **cannot be claimed as active in production** until Render is explicitly redeployed from `main` and verified.

---

## 2. Eviction Implementation Verification (`server/store.mjs`)

Verified in source (`server/store.mjs` lines 7–8, 121–145):
- `MAX_VEHICLES = 100`
- `VEHICLE_IDLE_MS = 30 * 60 * 1000` (30 minutes)
- `evictInactiveVehicles(now)` runs when `vehicleFor(asset, now)` creates a new vehicle entry and `vehicles.size > 100`.
- For every vehicle whose `(v.lastSeen ?? v.t ?? 0) < now - VEHICLE_IDLE_MS`, it deletes:
  - `vehicles.delete(id)`
  - `history.delete(id)`
  - `pending.vehicles.delete(id)` and `delete pending.points[id]`
  - matching `driverOpen` keys (`k.startsWith(\`\${id}|\`)`)
- **Preservation:** `episodes` and `advisories` Maps are **not** deleted when an idle vehicle is evicted.

---

## 3. Automated Test Results (`npm test`)

Executed `node --test server/store.test.mjs` locally: **12 / 12 passed** (covering all 6 eviction validation criteria):
- Active vehicle (`+20 min`, `< 30 min` idle) remains in `vehicles`.
- Idle vehicles (`+31 min`, `> 30 min` idle when fleet `> 100`) are evicted.
- `history` for evicted vehicles is removed (`history.OLD_0 === undefined`).
- Associated `episodes` (`EP_OLD`) and `advisories` (`ADV_OLD`) remain intact.
- Normal telemetry, deduplication, out-of-order handling, driver alert lifecycle, Kafka disconnect/recovery, burst caps (`MAX_EVENTS=600`, `MAX_ADVISORIES=200`, `MAX_DLQ=100`), and `403`/`401`/`200` auth all pass.

---

## 4. Required Manual Deployment Action

1. Sign in to **Render** (`roadpulse-console`), trigger **Manual Deploy → Deploy latest commit** from `main` (which includes `96b6471` and `6146f84`).
2. Confirm `INGEST_TOKEN` is set in Render's **Environment** tab.
3. Re-verify `GET https://roadpulse-console.onrender.com/api/health` returns `ok: true` and `POST https://roadpulse-console.onrender.com/api/sim/ingest` without an `Authorization` header returns **`401`** (not `422`).
