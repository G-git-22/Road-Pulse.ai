import { LiveMap } from '../components/LiveMap';
import { Card, Chip, Meter, ProgressRow, Sev } from '../components/ui';
import { sortedVehicles } from '../lib/derive';
import { ago, attributionLabel, clockTime, eventName, fieldName } from '../lib/format';
import { episodeStrength, hotspots, lifecycle, riskHorizon, type Lifecycle } from '../lib/intel';
import { useLive } from '../lib/live';
import { go } from '../lib/nav';
import { downloadJson } from '../lib/local';
import { useHold } from '../lib/hold';
import type { Episode } from '../lib/types';

const STAGES: Lifecycle[] = ['Emerging', 'Watch', 'Elevated', 'High', 'Declining', 'Resolved'];
const LC_TONE: Record<Lifecycle, 'ok' | 'low' | 'med' | 'high' | 'blue' | undefined> = {
  Emerging: 'blue',
  Watch: 'low',
  Elevated: 'med',
  High: 'high',
  Declining: 'ok',
  Resolved: undefined,
};
const PRIORITY: Record<Lifecycle, number> = { High: 0, Elevated: 1, Emerging: 2, Watch: 3, Declining: 4, Resolved: 5 };
const TREND_TONE = { Emerging: 'violet', Increasing: 'high', Stable: 'blue', Declining: 'ok', Quiet: undefined } as const;

export function RoadRisk({ now, id }: { now: number; id?: string }) {
  const s = useLive();
  const liveEps = Object.values(s.episodes)
    .map((e) => ({ e, lc: lifecycle(e, now), st: episodeStrength(e) }))
    .sort((a, b) => PRIORITY[a.lc] - PRIORITY[b.lc] || b.e.updated - a.e.updated);
  const held = useHold(liveEps);
  const eps = held.rows;
  const active = liveEps.filter((x) => x.lc !== 'Resolved');
  const hs = hotspots(s);
  const horizon = riskHorizon(s, now);
  const sel = id ? s.episodes[id] : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Road risk</h1>
          <p>Collective road-risk episodes, hotspots and emerging risk across independent trucks</p>
        </div>
      </div>

      {sel && <Passport e={sel} now={now} />}

      <div className="g-main">
        <Card title="Risk map" sub="Circles: hazard areas (dashed = watching) · pink: hotspots">
          <div style={{ height: 380, borderRadius: 14, overflow: 'hidden', border: '1px solid var(--line)' }}>
            <LiveMap
              vehicles={sortedVehicles(s)}
              episodes={active.map((x) => x.e)}
              hotspotMarks={hs.slice(0, 25).map((h) => ({ key: h.key, lat: h.lat, lon: h.lon, weight: h.rank, label: `${h.events} events · ${h.vehicles.length} trucks` }))}
              now={now}
              labels
              focus={sel && sel.lat != null ? [sel.lat, sel.lon!] : null}
            />
          </div>
        </Card>
        <Card title="Risk Horizon" sub="Last 5 min vs the 5 min before">
          {horizon.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Risk</th>
                  <th className="num">Before → now</th>
                  <th>Trend</th>
                </tr>
              </thead>
              <tbody>
                {horizon.slice(0, 9).map((h) => (
                  <tr key={h.type}>
                    <td>
                      <b>{eventName(h.type)}</b>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {h.vehicles} truck{h.vehicles === 1 ? '' : 's'} now
                      </div>
                    </td>
                    <td className="num">
                      {h.previous} → <b>{h.current}</b>
                    </td>
                    <td>
                      <Chip tone={TREND_TONE[h.trend]}>{h.trend}</Chip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No events in the last 10 minutes.</p>
          )}
          <p className="note" style={{ marginTop: 8 }}>
            Compares how often each risk occurred. It shows direction of change, not a forecast.
          </p>
        </Card>
      </div>

      <Card title="Risk episodes" sub={held.hold ? 'Paused while your pointer is on the list' : `${active.length} active · ${liveEps.length - active.length} resolved · click for the Risk Passport`} flush>
        {eps.length ? (
          <div className="table-wrap" {...held.bind}>
            <table className="table">
              <thead>
                <tr>
                  <th>Hazard</th>
                  <th>Lifecycle</th>
                  <th>Trucks affected</th>
                  <th>Evidence strength</th>
                  <th>Likely cause</th>
                  <th className="num">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {eps.slice(0, 60).map(({ e, lc, st }) => (
                  <tr key={e.id} data-click="true" aria-selected={id === e.id} onClick={() => go('risk', e.id)}>
                    <td>
                      <b>{e.types.map(eventName).join(', ') || e.family}</b>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {e.lat?.toFixed(3)}, {e.lon?.toFixed(3)}
                      </div>
                    </td>
                    <td>
                      <Chip tone={LC_TONE[lc]}>{lc}</Chip>
                    </td>
                    <td>
                      <div className="dots" aria-label={`${e.affected} of ${e.observed}`}>
                        {Array.from({ length: Math.min(10, Math.max(e.observed ?? 0, e.affected ?? 0)) }, (_, i) => (
                          <i key={i} data-on={i < (e.affected ?? 0)} />
                        ))}
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {e.affected} of {e.observed}
                      </span>
                    </td>
                    <td style={{ minWidth: 140 }}>
                      <div style={{ fontSize: 12, marginBottom: 3 }}>
                        <b>{st.score}</b>/100
                      </div>
                      <Meter value={st.score} color={st.score >= 60 ? 'var(--st-high)' : st.score >= 35 ? 'var(--accent)' : 'var(--ink-4)'} />
                    </td>
                    <td>{attributionLabel(e.attribution)}</td>
                    <td className="num muted">{ago(e.last ?? e.updated, now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <strong>No risk episodes yet.</strong>
            <span>An episode opens when a truck reports a braking, grip, steering or road-surface problem.</span>
          </div>
        )}
      </Card>

      <Card title="Hotspots" sub="Locations (~1 km squares) ranked by events, independent trucks and severity" flush>
        {hs.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Location</th>
                  <th>Most common</th>
                  <th className="num">Events</th>
                  <th className="num">Trucks</th>
                  <th className="num">Recurrence</th>
                  <th className="num">Last</th>
                </tr>
              </thead>
              <tbody>
                {hs.slice(0, 12).map((h, i) => (
                  <tr key={h.key}>
                    <td className="muted">{i + 1}</td>
                    <td>
                      {h.lat.toFixed(3)}, {h.lon.toFixed(3)}
                    </td>
                    <td>{h.types.slice(0, 2).map(([t, n]) => `${eventName(t)} (${n})`).join(', ')}</td>
                    <td className="num">{h.events}</td>
                    <td className="num">{h.vehicles.length}</td>
                    <td className="num">
                      {h.windows > 1 ? <Chip tone="med">{h.windows} periods</Chip> : <span className="muted">once</span>}
                    </td>
                    <td className="num muted">{ago(h.last, now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <strong>No hotspots yet.</strong>
          </div>
        )}
        <p className="note" style={{ padding: '8px 16px 10px' }}>
          Recurrence counts separate 5-minute periods with events in the same square. Traffic exposure is not available, so busy roads naturally rank higher.
        </p>
      </Card>
    </>
  );
}

/** Risk Passport: everything known about one episode, traceable to the evidence. */
function Passport({ e, now }: { e: Episode; now: number }) {
  const s = useLive();
  const lc = lifecycle(e, now);
  const st = episodeStrength(e);
  const advisories = s.advisories.filter((a) => a.episodeId === e.id);
  const unaffected = Math.max(0, (e.observed ?? 0) - (e.affected ?? 0));
  const driverLinked = e.evidence.filter((x) => x.attribution === 'DRIVER_RELATED').length;
  const unclear = e.evidence.filter((x) => !x.attribution || x.attribution === 'UNKNOWN').length;
  return (
    <section className="card" style={{ borderColor: 'var(--ink)' }}>
      <header className="card-head">
        <h2>Risk Passport</h2>
        <span className="sub">Episode {e.id.slice(0, 10)}</span>
        <div className="right">
          <Sev severity={e.severity} />
          <button
            type="button"
            className="pill-btn"
            onClick={() =>
              downloadJson(`risk-passport-${e.id.slice(0, 10)}`, {
                exported_at: new Date().toISOString(),
                data_mode: s.mode === 'sim' ? 'SIMULATION' : 'LIVE',
                lifecycle: lc,
                evidence_strength: st,
                counter_evidence: { trucks_passed_without_trouble: unaffected, reports_with_driver_alert: driverLinked, reports_with_unclear_cause: unclear },
                advisories,
                episode: e,
              })
            }
          >
            Export
          </button>
          <button type="button" className="pill-btn" onClick={() => go('risk')}>
            Close
          </button>
        </div>
      </header>
      <div className="card-body stack" style={{ gap: 16 }}>
        <div className="lifecycle" aria-label={`Lifecycle: ${lc}`}>
          {STAGES.map((x) => (
            <span key={x} data-on={x === lc} data-past={STAGES.indexOf(x) < STAGES.indexOf(lc)}>
              {x}
            </span>
          ))}
        </div>
        {e.explanation && <p style={{ maxWidth: '80ch' }}>{e.explanation}</p>}
        {(e.fingerprint || e.confidence || e.trajectory || e.counterfactual || e.memory) && (
          <div className="stat-grid">
            {e.fingerprint && (
              <div className="stat">
                <div className="k">Hazard fingerprint</div>
                <div className="v" style={{ fontSize: 14 }}>{e.fingerprint.pattern_label}</div>
                <div className="s">{(e.fingerprint.families_present || []).join(' + ')} · {e.fingerprint.cross_family_vehicles} trucks</div>
              </div>
            )}
            {e.confidence && (
              <div className="stat">
                <div className="k">Confidence &amp; fusion</div>
                <div className="v" style={{ fontSize: 14 }}>{e.confidence.category}</div>
                <div className="s">{e.confidence.supporting_observations} supporting vs {e.confidence.contradictory_observations} unaffected</div>
              </div>
            )}
            {e.trajectory && (
              <div className="stat">
                <div className="k">Risk trajectory</div>
                <div className="v" style={{ fontSize: 14 }}>{e.trajectory.stage}</div>
                <div className="s">trend {e.trajectory.affected_trend}{e.propagation?.shockwave_detected ? ' · shockwave' : ''}</div>
              </div>
            )}
            {e.counterfactual && (
              <div className="stat">
                <div className="k">Counterfactual</div>
                <div className="v" style={{ fontSize: 14 }}>{e.counterfactual.decisive_vehicle ? `Decisive: ${e.counterfactual.decisive_vehicle}` : 'Not decisive'}</div>
                <div className="s">{e.counterfactual.explanation}</div>
              </div>
            )}
            {e.memory && (
              <div className="stat">
                <div className="k">Road risk memory</div>
                <div className="v" style={{ fontSize: 14 }}>{e.memory.is_recurring_location ? `Recurring (${e.memory.prior_episode_count} prior)` : 'First observed'}</div>
                <div className="s">historical context only (never triggers alerts)</div>
              </div>
            )}
          </div>
        )}
        <div className="g-two">
          <div className="stack" style={{ gap: 10 }}>
            <div className="stat-grid">
              <div className="stat">
                <div className="k">Trucks affected</div>
                <div className="v">
                  {e.affected} / {e.observed}
                </div>
                <div className="s">{Math.round((e.ratio ?? 0) * 100)}% of trucks that passed</div>
              </div>
              <div className="stat">
                <div className="k">First · last seen</div>
                <div className="v" style={{ fontSize: 15 }}>
                  {clockTime(e.first, false)} · {clockTime(e.last, false)}
                </div>
                <div className="s">window {e.windowS} s</div>
              </div>
              <div className="stat">
                <div className="k">Evidence strength</div>
                <div className="v">{st.score}/100</div>
                <div className="s">heuristic, not a probability</div>
              </div>
            </div>
            <div className="prog-list">
              {st.parts.map(([k, v]) => (
                <ProgressRow key={k} name={k} value={`${v}`} pct={v * (100 / 35)} color="var(--violet)" />
              ))}
            </div>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            <b style={{ fontSize: 13 }}>Counter-evidence and data quality</b>
            <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--ink-2)', fontSize: 13 }}>
              <li>{unaffected} truck{unaffected === 1 ? '' : 's'} passed the area without trouble.</li>
              <li>{driverLinked} report{driverLinked === 1 ? '' : 's'} coincided with a driver-camera alert, which points to the driver rather than the road.</li>
              <li>{unclear} report{unclear === 1 ? '' : 's'} had too little camera coverage to judge the cause.</li>
              <li>Location is a ~500 m map cell, not a verified road segment.</li>
            </ul>
            <b style={{ fontSize: 13 }}>Safety responses</b>
            <p className="muted" style={{ fontSize: 13 }}>
              {advisories.length ? `${advisories.length} advisory${advisories.length === 1 ? '' : 'ies'} sent to approaching trucks.` : 'No advisories yet: one is sent only once the area is confirmed and a truck approaches.'}
            </p>
          </div>
        </div>
        <div>
          <b style={{ fontSize: 13 }}>Evidence timeline</b>
          <ul className="timeline" style={{ marginTop: 8 }}>
            {[...e.evidence].reverse().map((x, i) => (
              <li key={i}>
                <span className="when">{clockTime(x.at)}</span>
                <span className="rail">
                  <i style={{ background: 'var(--ink-2)' }} />
                </span>
                <span>
                  <b>{x.asset}</b> ·{' '}
                  {x.rules
                    .map(
                      (r) =>
                        `${eventName(r.rule)} (${Object.entries(r.values || {})
                          .filter(([, v]) => typeof v === 'number')
                          .slice(0, 2)
                          .map(([k, v]) => `${fieldName(k)} ${(v as number).toFixed(2)}`)
                          .join(', ')})`,
                    )
                    .join('; ')}
                  <span className="muted"> · {attributionLabel(x.attribution).toLowerCase()}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
