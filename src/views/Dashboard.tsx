import { useMemo, useState } from 'react';
import { BarChart } from '../components/charts';
import { HowItWorks } from '../components/HowItWorks';
import { LiveMap } from '../components/LiveMap';
import { Card, Chip, Icon, Kpi, ProgressRow, ScoreRing, Seg, Sev } from '../components/ui';
import { activeEpisodes, sortedVehicles } from '../lib/derive';
import { ago, eventName, isOnline, kmh, severityTone } from '../lib/format';
import { groupEvents, insights, MIN, perMinute, safetyScore } from '../lib/intel';
import { useLive } from '../lib/live';
import { go } from '../lib/nav';
import { useNotifications } from '../lib/notes';

const SCORE_COLORS = ['#f5a524', '#34b36b', '#8b7cf6', '#ef6f97', '#5b8def'];

export function Dashboard({ now }: { now: number }) {
  const s = useLive();
  const [range, setRange] = useState<'15' | '30' | '60'>('30');
  const vehicles = sortedVehicles(s);
  const online = vehicles.filter((v) => isOnline(v, now));
  const minutes = Number(range);

  const ev15 = groupEvents(s.events.filter((e) => e.t >= now - 15 * MIN));
  const evPrev = groupEvents(s.events.filter((e) => e.t >= now - 30 * MIN && e.t < now - 15 * MIN));
  const driverActive = s.events.filter((e) => e.kind === 'driver' && e.active);
  const scores = useMemo(() => vehicles.map((v) => ({ v, sc: safetyScore(v.id, s, now) })).sort((a, b) => a.sc.score - b.sc.score), [vehicles, s, now]);
  const fleetScore = scores.length ? Math.round(scores.reduce((a, x) => a + x.sc.score, 0) / scores.length) : 0;
  const hazards = activeEpisodes(s, now);

  const perMin = perMinute(s.events, now, minutes);
  const driving = groupEvents(s.events.filter((e) => e.t >= now - minutes * MIN));
  const drvShare = driving.length ? Math.round((100 * driving.filter((e) => e.kind === 'vehicle').length) / driving.length) : 0;
  const onlineBars = Array.from({ length: 24 }, (_, i) => {
    const t0 = now - (24 - i) * MIN;
    return Object.values(s.tele).filter((b) => b.some((x) => x.t >= t0 && x.t < t0 + MIN)).length;
  });
  const driverBars = perMinute(s.events.filter((e) => e.kind === 'driver'), now, 24).map((x) => x.n);
  const riskBars = Array.from({ length: 24 }, (_, i) => {
    const t0 = now - (24 - i) * MIN;
    const vals = Object.values(s.history).flatMap((h) => h.filter((p) => p[0] >= t0 && p[0] < t0 + MIN).map((p) => p[2]));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  });

  const top = scores[0]?.v;
  const [pick, setPick] = useState<string | null>(null);
  const tracked = (pick && s.vehicles[pick]) || top;
  const notes = useNotifications(now).slice(0, 4);
  const ins = insights(s, now);
  const [ii, setIi] = useState(0);
  const insight = ins[ii % ins.length];
  const delta = ev15.length - evPrev.length;

  return (
    <>
      <HowItWorks now={now} />
      <div className="g-kpi">
        <Kpi
          icon="truck"
          label="Active vehicles"
          value={online.length}
          unit={`/ ${vehicles.length}`}
          delta={online.length === vehicles.length ? { text: 'all reporting', dir: 'good' } : { text: `${vehicles.length - online.length} silent`, dir: 'bad' }}
          bars={onlineBars}
          color="#f5a524"
          foot="Trucks sending data, per minute"
          onClick={() => go('fleet')}
        />
        <Kpi
          icon="alert"
          label="Safety events · 15 min"
          value={ev15.length}
          delta={evPrev.length ? { text: `${delta >= 0 ? '+' : ''}${delta} vs prior 15 min`, dir: delta > 0 ? 'bad' : delta < 0 ? 'good' : 'flat' } : null}
          bars={perMinute(s.events, now, 24).map((x) => x.n)}
          color="#8b7cf6"
          foot="Grouped events per minute"
          onClick={() => go('events')}
        />
        <Kpi
          icon="gauge"
          label="Fleet safety score"
          value={fleetScore}
          unit="/ 100"
          delta={{ text: fleetScore >= 80 ? 'good' : fleetScore >= 60 ? 'fair' : 'needs review', dir: fleetScore >= 80 ? 'good' : fleetScore >= 60 ? 'flat' : 'bad' }}
          bars={riskBars}
          color="#ef6f97"
          foot="Average driver score · bars: fleet risk per minute"
          onClick={() => go('drivers')}
        />
        <Kpi
          icon="driver"
          label="Driver alerts now"
          value={driverActive.length}
          delta={driverActive.length ? { text: [...new Set(driverActive.map((e) => eventName(e.type).toLowerCase()))].slice(0, 2).join(', '), dir: 'bad' } : { text: 'none', dir: 'good' }}
          bars={driverBars}
          color="#5b8def"
          foot="Driver-camera alerts started per minute"
          onClick={() => go('drivers')}
        />
      </div>

      <div className="g-main">
        <Card
          title="Safety events over time"
          right={
            <>
              <span className="legend" aria-label="Share of events">
                <span>
                  <i style={{ background: 'var(--pink)' }} />
                  Driving: {drvShare}%
                </span>
                <span>
                  <i style={{ background: '#f9c6d6' }} />
                  Driver camera: {100 - drvShare}%
                </span>
              </span>
              <Seg
                label="Time range"
                value={range}
                onChange={setRange}
                options={[
                  { value: '15', label: '15 min' },
                  { value: '30', label: '30 min' },
                  { value: '60', label: '1 h' },
                ]}
              />
            </>
          }
        >
          <BarChart data={perMin} label="safety events" height={260} />
        </Card>
        <Card
          title="Live tracking"
          right={
            <button type="button" className="see-all" onClick={() => go('map', tracked?.id)}>
              Open map <Icon name="right" size={14} />
            </button>
          }
        >
          <div style={{ height: 210, borderRadius: 14, overflow: 'hidden', border: '1px solid var(--line)' }}>
            <LiveMap vehicles={vehicles} episodes={hazards} now={now} selected={tracked?.id} onSelect={setPick} zoomControl={false} focus={tracked?.lat != null ? [tracked.lat, tracked.lon!] : null} />
          </div>
          {tracked && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 14 }}>
              <span className="alert-ico" style={{ background: 'var(--brand)', color: '#fff' }}>
                <Icon name="truck" size={16} />
              </span>
              <span style={{ minWidth: 0 }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {pick ? 'Selected truck' : 'Lowest safety score'}
                </div>
                <b>
                  {tracked.id} · {kmh(tracked.speed)} km/h
                </b>
              </span>
              <span style={{ marginLeft: 'auto' }}>
                <Sev severity={tracked.severity} />
              </span>
            </div>
          )}
        </Card>
      </div>

      <div className="g-three">
        <Card
          title="Driver safety scores"
          right={
            <button type="button" className="see-all" onClick={() => go('drivers')}>
              All drivers
            </button>
          }
        >
          <div className="prog-list">
            {scores.map(({ v, sc }, i) => (
              <ProgressRow
                key={v.id}
                onClick={() => go('drivers', v.id)}
                name={
                  <>
                    <ScoreRing value={sc.score} size={26} />
                    {v.driverId} <span className="muted" style={{ fontWeight: 500 }}>· {v.id}</span>
                  </>
                }
                value={`${sc.score}`}
                pct={sc.score}
                color={SCORE_COLORS[i % SCORE_COLORS.length]}
              />
            ))}
          </div>
        </Card>
        <Card
          title="Alert feed"
          right={
            <button type="button" className="see-all" onClick={() => go('events')}>
              All events
            </button>
          }
          flush
        >
          {notes.length ? (
            <ul className="alert-list" style={{ padding: '0 12px' }}>
              {notes.map((n) => (
                <li key={n.id}>
                  <a className="alert" href={n.href} style={{ textDecoration: 'none' }}>
                    <span className="alert-ico" data-tone={n.tone}>
                      <Icon name={n.title.includes('advisory') ? 'relay' : n.title.includes('hazard') ? 'risk' : 'alert'} size={16} />
                    </span>
                    <span style={{ minWidth: 0 }}>
                      <div className="alert-title">{n.title}</div>
                      <div className="alert-sub">{n.sub}</div>
                    </span>
                    <span className="time-pill">{ago(n.t, now)}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <strong>No alerts in the last 30 minutes.</strong>
            </div>
          )}
        </Card>
        <section className="card">
          <div className="reco">
            <div className="reco-top">
              <Chip tone={insight.tone === 'ok' ? 'ok' : insight.tone === 'high' ? 'high' : 'low'}>
                <Icon name="spark" size={12} /> {insight.tone === 'ok' ? 'All clear' : insight.tone === 'high' ? 'Act now' : 'Worth a look'}
              </Chip>
              <span>Updated just now</span>
            </div>
            <div className="orb" data-tone={insight.tone} aria-hidden="true" />
            <div>
              <h3>{insight.title}</h3>
              <p style={{ marginTop: 6 }}>{insight.body}</p>
            </div>
            {ins.length > 1 && (
              <div className="reco-nav" role="group" aria-label="Recommendations">
                {ins.slice(0, 6).map((_, i) => (
                  <button key={i} type="button" aria-label={`Recommendation ${i + 1}`} aria-pressed={i === ii % ins.length} onClick={() => setIi(i)} />
                ))}
              </div>
            )}
            {insight.link ? (
              <button type="button" className="go" onClick={() => (window.location.hash = insight.link!.slice(1))}>
                {insight.action}
              </button>
            ) : (
              <button type="button" className="go" onClick={() => go('map')}>
                Open live map
              </button>
            )}
          </div>
        </section>
      </div>

      <div className="g-two">
        <Card title="Who needs attention" sub="Ongoing driver alerts and high-severity events" flush>
          <AttentionTable now={now} />
        </Card>
        <Card title="Road risk right now" sub={`${hazards.length} suspected hazard areas`} right={<button type="button" className="see-all" onClick={() => go('risk')}>Open Road risk</button>}>
          <div className="stat-grid">
            <div className="stat" data-tone={hazards.some((h) => h.status === 'ELEVATED') ? 'high' : undefined}>
              <div className="k">Confirmed</div>
              <div className="v">{hazards.filter((h) => h.status === 'ELEVATED').length}</div>
              <div className="s">≥ 3 trucks, ≥ 30%</div>
            </div>
            <div className="stat">
              <div className="k">Watching</div>
              <div className="v">{hazards.filter((h) => h.status === 'WATCH').length}</div>
              <div className="s">single-truck reports</div>
            </div>
            <div className="stat">
              <div className="k">Advisories · 30 min</div>
              <div className="v">{s.advisories.filter((a) => a.t >= now - 30 * MIN).length}</div>
              <div className="s">trucks warned ahead</div>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}

function AttentionTable({ now }: { now: number }) {
  const s = useLive();
  const rows = s.events
    .filter((e) => (e.kind === 'driver' && e.active) || (e.t >= now - 15 * MIN && (e.severity === 'HIGH' || e.severity === 'CRITICAL')))
    .sort((a, b) => b.t - a.t)
    .slice(0, 6);
  if (!rows.length) return <div className="empty"><strong>Nobody needs attention right now.</strong></div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Event</th>
            <th>Truck</th>
            <th>Severity</th>
            <th className="num">When</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id} data-click="true" onClick={() => go('events', e.id)}>
              <td style={{ fontWeight: 600 }}>
                {eventName(e.type)}
                {e.kind === 'driver' && e.active && <span className="ongoing"> · ongoing</span>}
              </td>
              <td>
                {e.asset} <span className="muted">{e.driverId}</span>
              </td>
              <td>
                <Chip tone={severityTone(e.severity)}>{e.severity.toLowerCase()}</Chip>
              </td>
              <td className="num muted">{ago(e.t, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
