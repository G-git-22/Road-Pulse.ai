import { Fragment, useState } from 'react';
import { Card, Chip, ScoreRing, Sev } from '../components/ui';
import { sortedVehicles } from '../lib/derive';
import { ago, compass, isOnline, kmh, monitoringLabel } from '../lib/format';
import { MIN, reliability, safetyScore, trips } from '../lib/intel';
import { useLive } from '../lib/live';
import { go } from '../lib/nav';

export function Fleet({ now, id }: { now: number; id?: string }) {
  const s = useLive();
  const vehicles = sortedVehicles(s);
  const [open, setOpen] = useState<string | null>(id ?? null);
  const online = vehicles.filter((v) => isOnline(v, now));
  const movingN = online.filter((v) => (v.speed ?? 0) >= 5).length;
  const tr = trips(s, now);
  const totalKm = tr.reduce((a, t) => a + t.distanceKm, 0);
  const types = [...new Set(vehicles.map((v) => v.assetType || 'vehicle'))];
  const rel = vehicles.map((v) => reliability(v.id, s, now));
  const withIssues = rel.filter((r) => r.issues.length).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Fleet</h1>
          <p>Vehicle profiles, driver and device assignment, and data health</p>
        </div>
      </div>
      <div className="stat-grid">
        <div className="stat">
          <div className="k">Vehicles</div>
          <div className="v">{vehicles.length}</div>
          <div className="s">{types.join(', ').replace(/_/g, ' ')}</div>
        </div>
        <div className="stat" data-tone="ok">
          <div className="k">Online</div>
          <div className="v">{online.length}</div>
          <div className="s">reported in last 15 s</div>
        </div>
        <div className="stat">
          <div className="k">Moving · stopped</div>
          <div className="v">
            {movingN} · {online.length - movingN}
          </div>
          <div className="s">at 5 km/h or more</div>
        </div>
        <div className="stat">
          <div className="k">Distance observed</div>
          <div className="v">{totalKm.toFixed(1)} km</div>
          <div className="s">since this console opened</div>
        </div>
        <div className="stat" data-tone={withIssues ? 'med' : 'ok'}>
          <div className="k">Data issues</div>
          <div className="v">{withIssues}</div>
          <div className="s">vehicles with flags, 15 min</div>
        </div>
      </div>

      <Card title="Vehicles" sub="Click a row for the vehicle profile" flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Vehicle</th>
                <th>Status</th>
                <th>Driver</th>
                <th>Trip</th>
                <th className="num">Speed</th>
                <th>Risk</th>
                <th>Score</th>
                <th>Data</th>
                <th className="num">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {vehicles.map((v, i) => {
                const on = isOnline(v, now);
                const r = rel[i];
                const sc = safetyScore(v.id, s, now);
                return (
                  <Fragment key={v.id}>
                    <tr data-click="true" aria-selected={open === v.id} onClick={() => setOpen(open === v.id ? null : v.id)}>
                      <td>
                        <b>{v.id}</b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {(v.assetType || 'vehicle').replace(/_/g, ' ')}
                        </div>
                      </td>
                      <td>
                        <Chip tone={!on ? undefined : (v.speed ?? 0) >= 5 ? 'accent' : 'blue'}>{!on ? 'Offline' : (v.speed ?? 0) >= 5 ? 'Moving' : 'Stopped'}</Chip>
                      </td>
                      <td>{v.driverId ?? '—'}</td>
                      <td className="muted">{v.tripId ?? '—'}</td>
                      <td className="num">{kmh(v.speed)} km/h</td>
                      <td>
                        <Sev severity={v.severity} />
                      </td>
                      <td>
                        <ScoreRing value={sc.score} size={30} />
                      </td>
                      <td>{r.issues.length ? <Chip tone="med">{r.issues.length} flags</Chip> : <Chip tone="ok">Healthy</Chip>}</td>
                      <td className="num muted">{ago(v.lastSeen, now)}</td>
                    </tr>
                    {open === v.id && (
                      <tr>
                        <td colSpan={9} style={{ padding: 0 }}>
                          <div className="expand">
                            <div className="kv">
                              <div>
                                <div className="k">Position</div>
                                <div className="v">{v.lat != null ? `${v.lat.toFixed(5)}, ${v.lon?.toFixed(5)}` : '—'}</div>
                              </div>
                              <div>
                                <div className="k">Heading</div>
                                <div className="v">{compass(v.heading)}</div>
                              </div>
                              <div>
                                <div className="k">Driver camera</div>
                                <div className="v">{monitoringLabel(v.driver?.monitoring)}</div>
                              </div>
                              <div>
                                <div className="k">Readings, 15 min</div>
                                <div className="v">{r.samples}</div>
                              </div>
                              <div>
                                <div className="k">Trips seen</div>
                                <div className="v">{trips(s, now).filter((t) => t.asset === v.id).length}</div>
                              </div>
                              <div>
                                <div className="k">Events, 15 min</div>
                                <div className="v">{s.events.filter((e) => e.asset === v.id && e.t >= now - 15 * MIN).length}</div>
                              </div>
                            </div>
                            <div>
                              <b style={{ fontSize: 13 }}>Telemetry, GPS and sensor reliability</b>
                              {r.issues.length ? (
                                <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--ink-2)' }}>
                                  {r.issues.map((x) => (
                                    <li key={x}>{x}</li>
                                  ))}
                                </ul>
                              ) : (
                                <p style={{ marginTop: 4 }}>No gaps, GPS jumps, frozen readings or sensor disagreement in the last 15 minutes.</p>
                              )}
                              <p className="note" style={{ marginTop: 6 }}>
                                GPS accuracy itself cannot be measured: the telemetry has no HDOP or satellite fields. Device IDs are not forwarded to the console by the server.
                              </p>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button type="button" className="pill-btn" onClick={() => go('map', v.id)}>
                                Show on map
                              </button>
                              <button type="button" className="pill-btn" onClick={() => go('drivers', v.id)}>
                                Driver profile
                              </button>
                              <button type="button" className="pill-btn" onClick={() => go('trips', `${v.id}|${v.tripId}`)}>
                                Current trip
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
