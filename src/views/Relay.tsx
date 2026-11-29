import { useEffect } from 'react';
import { Card, Chip, Icon } from '../components/ui';
import { ago, clockTime, eventName } from '../lib/format';
import { advisoryResponse, MIN } from '../lib/intel';
import { useLive } from '../lib/live';
import { acknowledge, markSeen, useLocal } from '../lib/local';
import { go } from '../lib/nav';

const EXPIRE_MS = 10 * MIN;

export function Relay({ now }: { now: number }) {
  const s = useLive();
  const local = useLocal();
  const list = [...s.advisories].sort((a, b) => b.t - a.t);
  useEffect(() => markSeen(list.map((a) => a.id)), [list.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const acked = list.filter((a) => local.acks[a.id]);
  const lat = acked.map((a) => (local.acks[a.id] - (local.seen[a.id] ?? a.t)) / 1000).filter((x) => x >= 0);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Safety Relay</h1>
          <p>Preventive advisories for trucks heading towards a confirmed hazard, and what happened after</p>
        </div>
      </div>
      <div className="stat-grid">
        <div className="stat">
          <div className="k">Advisories issued</div>
          <div className="v">{list.length}</div>
          <div className="s">by the pipeline&apos;s advisory engine</div>
        </div>
        <div className="stat">
          <div className="k">Acknowledged</div>
          <div className="v">{acked.length}</div>
          <div className="s">by a dispatcher in this console</div>
        </div>
        <div className="stat">
          <div className="k">Median time to acknowledge</div>
          <div className="v">{lat.length ? `${Math.round(lat.sort((a, b) => a - b)[Math.floor(lat.length / 2)])} s` : '—'}</div>
          <div className="s">from first shown</div>
        </div>
        <div className="stat">
          <div className="k">Rules</div>
          <div className="v" style={{ fontSize: 14 }}>
            ≤ 1.5 km, heading ≤ 60°
          </div>
          <div className="s">moving, getting closer, 10 min cool-down</div>
        </div>
      </div>
      <Card title="Advisories" sub="Lifecycle: issued → shown to dispatcher → acknowledged, or expired after 10 min" flush>
        {list.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Truck</th>
                  <th>Hazard ahead</th>
                  <th className="num">Distance · ETA</th>
                  <th>Status</th>
                  <th>Response (30 s before → after)</th>
                  <th className="num">Issued</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((a) => {
                  const r = advisoryResponse(a, s);
                  const status = local.acks[a.id] ? 'Acknowledged' : now - a.t > EXPIRE_MS ? 'Expired' : local.seen[a.id] ? 'Shown' : 'Issued';
                  return (
                    <tr key={a.id}>
                      <td>
                        <b>{a.asset}</b>
                      </td>
                      <td>
                        <button type="button" className="see-all" style={{ color: 'var(--ink)' }} onClick={() => go('risk', a.episodeId)}>
                          {a.hazardTypes.map(eventName).join(', ') || 'Hazard'}
                        </button>
                        {a.priority && a.priority !== 'STANDARD' && (
                          <div style={{ marginTop: 4 }}>
                            <Chip tone={a.priority === 'URGENT_SHOCKWAVE' ? 'high' : 'med'}>{a.priority}</Chip>
                          </div>
                        )}
                        {a.explanationMessage && <div className="muted" style={{ fontSize: 12, marginTop: 4, maxWidth: '42ch' }}>{a.explanationMessage}</div>}
                      </td>
                      <td className="num">
                        {a.distanceM != null ? `${Math.round(a.distanceM)} m` : '—'} · {a.etaS != null ? `${Math.round(a.etaS)} s` : '—'}
                      </td>
                      <td>
                        <Chip tone={status === 'Acknowledged' ? 'ok' : status === 'Expired' ? undefined : 'accent'}>{status}</Chip>
                      </td>
                      <td>
                        {r.ready ? (
                          <>
                            {Math.round(r.before ?? 0)} → <b>{Math.round(r.after ?? 0)}</b> km/h{' '}
                            <span className="muted">
                              ({(r.change ?? 0) >= 0 ? '+' : ''}
                              {Math.round(r.change ?? 0)}) · {r.eventsAfter} events in next minute
                            </span>
                          </>
                        ) : (
                          <span className="muted">Waiting for 30 s after</span>
                        )}
                      </td>
                      <td className="num muted">
                        {clockTime(a.t)}
                        <div style={{ fontSize: 12 }}>{ago(a.t, now)}</div>
                      </td>
                      <td>
                        {!local.acks[a.id] && status !== 'Expired' && (
                          <button type="button" className="pill-btn dark" onClick={() => acknowledge(a.id)}>
                            <Icon name="check" size={14} /> Acknowledge
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <strong>No advisories issued yet.</strong>
            <span>
              The advisory engine warns a moving truck within 1.5 km of a confirmed hazard area that is heading towards it and getting closer. An area is confirmed when at least 3
              trucks, and 30% of those passing, hit trouble there within 3 minutes.
            </span>
          </div>
        )}
      </Card>
      <p className="note">
        Delivery to the driver&apos;s cab is not connected: there is no in-vehicle channel in this setup, so &ldquo;delivered&rdquo; means shown on this console. Speed changes after
        an advisory are observations only; they do not prove the advisory caused them.
      </p>
    </>
  );
}
