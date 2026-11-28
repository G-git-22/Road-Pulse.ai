import { Card, Chip, Meter, ProgressRow, ScoreRing } from '../components/ui';
import { TimeChart } from '../components/TimeChart';
import { sortedVehicles } from '../lib/derive';
import { eventName } from '../lib/format';
import { attention, fingerprint, MIN, safetyScore, scoreTrend } from '../lib/intel';
import { useLive } from '../lib/live';
import { go } from '../lib/nav';

const LEVEL_TONE = { Attentive: 'ok', Watch: 'low', 'At risk': 'high' } as const;

export function Drivers({ now, id }: { now: number; id?: string }) {
  const s = useLive();
  const vehicles = sortedVehicles(s);
  const rows = vehicles.map((v) => ({ v, sc: safetyScore(v.id, s, now), att: attention(v.id, s, now) }));
  const cur = rows.find((r) => r.v.id === id) || [...rows].sort((a, b) => a.sc.score - b.sc.score)[0];
  if (!cur) return null;
  const { v, sc, att } = cur;
  const trend = scoreTrend(v.id, s, now);
  const fp = fingerprint(v.id, s, now);
  const driverEvents = s.events.filter((e) => e.asset === v.id && e.kind === 'driver').sort((a, b) => b.t - a.t);
  const ecSeries = (s.tele[v.id] || [])
    .filter((x) => x.eyes != null && x.t >= now - 16 * MIN)
    .reduce<[number, number][]>((acc, x, i, arr) => {
      if (i % 5) return acc;
      const win = arr.filter((y) => y.t > x.t - 60_000 && y.t <= x.t);
      acc.push([x.t, (100 * win.filter((y) => y.eyes).length) / Math.max(1, win.length)]);
      return acc;
    }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Drivers</h1>
          <p>Safety scores, attention and how each driver compares with their own normal</p>
        </div>
      </div>
      <div className="g-side">
        <Card title="Drivers" sub={`${rows.length} on shift`} flush>
          <ul className="alert-list" style={{ padding: '0 10px' }}>
            {rows.map((r) => (
              <li key={r.v.id}>
                <button type="button" className="alert" aria-current={r.v.id === v.id} style={r.v.id === v.id ? { borderColor: 'var(--ink)', background: 'var(--card-2)' } : undefined} onClick={() => go('drivers', r.v.id)}>
                  <ScoreRing value={r.sc.score} size={34} />
                  <span style={{ minWidth: 0 }}>
                    <div className="alert-title">{r.v.driverId ?? 'Unknown'}</div>
                    <div className="alert-sub">
                      {r.v.id} · {r.sc.penalties.length ? eventName(r.sc.penalties[0].type).toLowerCase() : 'no penalties'}
                    </div>
                  </span>
                  <Chip tone={LEVEL_TONE[r.att.level]}>{r.att.level}</Chip>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <div className="stack">
          <section className="card" style={{ padding: 18, display: 'flex', flexDirection: 'row', gap: 20, alignItems: 'center', flexWrap: 'wrap' }}>
            <ScoreRing value={sc.score} size={84} />
            <div style={{ minWidth: 220 }}>
              <div className="muted" style={{ fontSize: 12 }}>
                Driver safety score
              </div>
              <div style={{ fontSize: 24, fontWeight: 650, letterSpacing: '-0.02em' }}>{v.driverId}</div>
              <div className="muted" style={{ fontSize: 13 }}>
                Driving {v.id} · trip {v.tripId} · observed {Math.round(sc.observedMin)} min
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginLeft: 'auto' }}>
              <Chip tone={trend.label === 'Improving' ? 'ok' : trend.label === 'Deteriorating' ? 'high' : 'blue'} lg>
                {trend.label === 'Too early' ? 'Trend: too early' : `${trend.label} (${trend.first} → ${trend.second})`}
              </Chip>
              <Chip tone={sc.confidence === 'High' ? 'ok' : sc.confidence === 'Medium' ? 'low' : 'med'} lg>
                {sc.confidence} confidence
              </Chip>
              <Chip tone={LEVEL_TONE[att.level]} lg>
                {att.level}
              </Chip>
            </div>
          </section>

          <div className="g-two">
            <Card title="Why this score" sub="100 minus weighted penalties, per hour observed">
              {sc.penalties.length ? (
                <div className="prog-list">
                  {sc.penalties.map((p) => (
                    <ProgressRow key={p.type} name={`${eventName(p.type)} × ${p.count}`} value={`−${p.points}`} pct={Math.min(100, (p.points / Math.max(...sc.penalties.map((x) => x.points))) * 100)} color="var(--pink)" />
                  ))}
                </div>
              ) : (
                <p className="muted">No penalties while observed.</p>
              )}
              <p className="note" style={{ marginTop: 12 }}>
                Penalties: low 2, medium 5, high 10 per driving event; fatigue 12, phone 10, seatbelt 8, eyes off road 6. Repeats within 5 s count once. A heuristic indicator, not an
                insurance-grade score.
              </p>
            </Card>
            <Card title="Attention intelligence" sub="From the driver camera">
              <div className="stat-grid">
                <div className="stat" data-tone={(att.recentEyesClosedShare ?? 0) >= 0.15 ? 'high' : undefined}>
                  <div className="k">Eyes closed, last min</div>
                  <div className="v">{att.recentEyesClosedShare == null ? '—' : `${Math.round(att.recentEyesClosedShare * 100)}%`}</div>
                  <div className="s">alert level 15%</div>
                </div>
                <div className="stat" data-tone={att.drowsiness !== 'None seen' ? 'high' : 'ok'}>
                  <div className="k">Drowsiness indicator</div>
                  <div className="v" style={{ fontSize: 15 }}>
                    {att.drowsiness}
                  </div>
                  <div className="s">{att.longBlinks} long blinks · 10 min</div>
                </div>
                <div className="stat" data-tone={att.phoneMovingS ? 'high' : undefined}>
                  <div className="k">Phone while moving</div>
                  <div className="v">{att.phoneMovingS} s</div>
                  <div className="s">this session</div>
                </div>
                <div className="stat" data-tone={att.headAwayS > 10 ? 'med' : undefined}>
                  <div className="k">Head off road</div>
                  <div className="v">{att.headAwayS} s</div>
                  <div className="s">turned &gt; 30° or tilted &gt; 20°</div>
                </div>
                <div className="stat" data-tone={att.beltCompliance != null && att.beltCompliance < 0.95 ? 'high' : 'ok'}>
                  <div className="k">Seatbelt compliance</div>
                  <div className="v">{att.beltCompliance == null ? '—' : `${Math.round(att.beltCompliance * 100)}%`}</div>
                  <div className="s">
                    {att.beltViolations} violations · longest {att.longestBeltViolationS} s
                  </div>
                </div>
                <div className="stat">
                  <div className="k">Face visible</div>
                  <div className="v">{att.faceAvg == null ? '—' : `${Math.round(att.faceAvg)}%`}</div>
                  <div className="s">camera view quality</div>
                </div>
              </div>
            </Card>
          </div>

          <div className="g-two">
            <Card title="Eyes closed over time" sub="Share of the previous minute, %">
              <TimeChart points={ecSeries} from={now - 15 * MIN} to={now} height={150} yLabel="% eyes closed" yMaxFloor={30} color="var(--violet)" area emptyText="Builds up while this page is open" />
            </Card>
            <Card title="Behaviour fingerprint" sub="Last 5 min vs this driver's own baseline">
              <table className="table">
                <thead>
                  <tr>
                    <th>Measure</th>
                    <th className="num">Baseline</th>
                    <th className="num">Now</th>
                    <th className="num">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {fp.map((r) => (
                    <tr key={r.metric}>
                      <td>{r.metric}</td>
                      <td className="num muted">{r.baseline == null ? '—' : `${r.baseline.toFixed(1)} ${r.unit}`}</td>
                      <td className="num">{r.current == null ? '—' : `${r.current.toFixed(1)} ${r.unit}`}</td>
                      <td className="num">
                        {r.change == null ? (
                          <span className="muted">—</span>
                        ) : (
                          <Chip tone={Math.abs(r.change) >= 0.5 ? 'med' : 'ok'}>
                            {r.change >= 0 ? '+' : ''}
                            {Math.round(r.change * 100)}%
                          </Chip>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="note" style={{ marginTop: 8 }}>
                The baseline needs at least a minute of full readings older than 5 minutes. Changes of 50% or more are flagged.
              </p>
            </Card>
          </div>

          <Card title="Driver alerts" sub={`${driverEvents.length} recorded`} flush>
            {driverEvents.length ? (
              <table className="table">
                <thead>
                  <tr>
                    <th>Alert</th>
                    <th>Status</th>
                    <th>Duration</th>
                    <th className="num">Started</th>
                  </tr>
                </thead>
                <tbody>
                  {driverEvents.slice(0, 12).map((e) => (
                    <tr key={e.id} data-click="true" onClick={() => go('events', e.id)}>
                      <td style={{ fontWeight: 600 }}>{eventName(e.type)}</td>
                      <td>{e.active ? <Chip tone="high">Ongoing</Chip> : <Chip>Ended</Chip>}</td>
                      <td style={{ width: 180 }}>
                        <Meter value={Math.min(100, ((e.durationS ?? 0) / 120) * 100)} color={e.active ? 'var(--st-high)' : 'var(--ink-3)'} />
                        <span className="muted" style={{ fontSize: 12 }}>
                          {Math.round(e.durationS ?? 0)} s
                        </span>
                      </td>
                      <td className="num muted">{new Date(e.t).toLocaleTimeString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty">
                <strong>No driver alerts for {v.driverId}.</strong>
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
