import { Fragment, useEffect, useMemo, useState } from 'react';
import { EventDetail } from '../components/EventDetail';
import { Card, Chip, Icon, Meter, Seg, Sev } from '../components/ui';
import { sortedVehicles } from '../lib/derive';
import { ago, attributionLabel, clockTime, duration, eventName, SEVERITY_RANK } from '../lib/format';
import { dynamics, evidenceStrength, impactCandidates, nearMissLike } from '../lib/intel';
import { useLive } from '../lib/live';
import { downloadCsv } from '../lib/local';
import { useHold } from '../lib/hold';

type Kind = 'all' | 'vehicle' | 'driver';
type Level = 'all' | 'med' | 'high';

export function Events({ now, focus }: { now: number; focus?: string }) {
  const s = useLive();
  const [kind, setKind] = useState<Kind>('all');
  const [level, setLevel] = useState<Level>('all');
  const [truck, setTruck] = useState('all');
  const [open, setOpen] = useState<string | null>(focus ?? null);
  useEffect(() => {
    if (focus) {
      setOpen(focus);
      requestAnimationFrame(() => document.getElementById(`ev-${focus}`)?.scrollIntoView({ block: 'center' }));
    }
  }, [focus]);
  const vehicles = sortedVehicles(s);
  const liveRows = useMemo(
    () =>
      s.events
        .filter((e) => kind === 'all' || e.kind === kind)
        .filter((e) => level === 'all' || (SEVERITY_RANK[e.severity] ?? 0) >= (level === 'high' ? 3 : 2))
        .filter((e) => truck === 'all' || e.asset === truck)
        .sort((a, b) => b.t - a.t)
        .slice(0, 200),
    [s.events, kind, level, truck],
  );
  const held = useHold(liveRows);
  const rows = held.rows;
  const dyn = vehicles.map((v) => ({ v, d: dynamics(v.id, s, now) }));
  const near = nearMissLike(s).slice(0, 8);
  const impacts = impactCandidates(s).slice(0, 8);
  const acts = dyn.flatMap(({ v, d }) => [...d.absActivations, ...d.tcActivations].map((a) => ({ ...a, asset: v.id }))).sort((a, b) => b.t - a.t).slice(0, 10);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Safety events</h1>
          <p>Driving dynamics, braking, stability and driver alerts, with the readings behind each one</p>
        </div>
      </div>

      <Card title="Vehicle dynamics" sub="Heuristic indicators, last 5–10 minutes · higher stability and smoothness are better" flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Vehicle</th>
                <th>Aggressive driving</th>
                <th>Stability</th>
                <th>Brake stress</th>
                <th>Smoothness</th>
                <th className="num">ABS · traction</th>
              </tr>
            </thead>
            <tbody>
              {dyn.map(({ v, d }) => (
                <tr key={v.id}>
                  <td>
                    <b>{v.id}</b> <span className="muted">{v.driverId}</span>
                  </td>
                  <IndexCell value={d.aggressive} label={d.aggressiveLevel} bad />
                  <IndexCell value={d.stability} label={d.stability >= 70 ? 'Stable' : d.stability >= 40 ? 'Unsettled' : 'Unstable'} />
                  <IndexCell value={d.brakeStress} label={`${d.hardBrakes} hard`} bad />
                  <IndexCell value={d.smoothness} label={d.smoothness >= 70 ? 'Smooth' : d.smoothness >= 40 ? 'Jerky' : 'Very jerky'} />
                  <td className="num">
                    {d.absActivations.length} · {d.tcActivations.length}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="note" style={{ padding: '8px 16px 10px' }}>
          Steering angle, yaw rate, brake pressure and vertical acceleration are not forwarded to the console, so stability and smoothness use longitudinal and lateral
          acceleration, traction control and the pipeline&apos;s rotation events. Brake stress is a usage indicator, not a mechanical diagnosis.
        </p>
      </Card>

      <div className="g-three">
        <Card title="Near-miss-like manoeuvres" sub="Hard braking with sideways movement within 10 s">
          {near.length ? (
            <ul className="timeline">
              {near.map((n) => (
                <li key={n.brake.id}>
                  <span className="when">{clockTime(n.brake.t)}</span>
                  <span className="rail">
                    <i style={{ background: 'var(--st-high)' }} />
                  </span>
                  <span>
                    <b>{n.brake.asset}</b> {eventName(n.brake.type).toLowerCase()} + {eventName(n.with).toLowerCase()} ({n.gapS.toFixed(0)} s apart)
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None seen. These are possible conflict-avoidance patterns, not confirmed near misses.</p>
          )}
        </Card>
        <Card title="ABS & traction control" sub="Activations, last 10 min">
          {acts.length ? (
            <ul className="timeline">
              {acts.map((a, i) => (
                <li key={i}>
                  <span className="when">{clockTime(a.t)}</span>
                  <span className="rail">
                    <i style={{ background: a.system === 'ABS' ? 'var(--st-med)' : 'var(--violet)' }} />
                  </span>
                  <span>
                    <b>{a.asset}</b> {a.system}, {a.durationS.toFixed(0)} s at {Math.round(a.speed ?? 0)} km/h
                    <span className="muted"> · accel {(a.accel ?? 0).toFixed(1)}, lateral {(a.lateral ?? 0).toFixed(1)} m/s²</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No activations seen while this console was open.</p>
          )}
        </Card>
        <Card title="Impact candidates" sub="Sudden multi-axis acceleration jumps">
          {impacts.length ? (
            <ul className="timeline">
              {impacts.map((m, i) => (
                <li key={i}>
                  <span className="when">{clockTime(m.t)}</span>
                  <span className="rail">
                    <i style={{ background: 'var(--st-med)' }} />
                  </span>
                  <span>
                    <b>{m.asset}</b> {m.magnitude.toFixed(1)} m/s² (jump {m.jump.toFixed(1)}) at {Math.round(m.speed ?? 0)} km/h
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None. At about one reading per second, short impacts can be missed.</p>
          )}
        </Card>
      </div>

      <Card
        title="Event log"
        sub={held.hold ? 'Paused while your pointer is on the list' : `${rows.length} shown · click a row for readings, evidence and the 30 s around it`}
        flush
        right={
          <>
            <Seg
              label="Event kind"
              value={kind}
              onChange={setKind}
              options={[
                { value: 'all', label: 'All' },
                { value: 'vehicle', label: 'Driving' },
                { value: 'driver', label: 'Driver' },
              ]}
            />
            <Seg
              label="Minimum severity"
              value={level}
              onChange={setLevel}
              options={[
                { value: 'all', label: 'Any' },
                { value: 'med', label: 'Medium+' },
                { value: 'high', label: 'High' },
              ]}
            />
            <select className="select" aria-label="Truck" value={truck} onChange={(e) => setTruck(e.target.value)}>
              <option value="all">All trucks</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="pill-btn"
              onClick={() =>
                downloadCsv(
                  'roadpulse-events',
                  rows.map((e) => ({
                    time: new Date(e.t).toISOString(),
                    vehicle: e.asset,
                    driver: e.driverId,
                    source: e.kind === 'driver' ? 'driver camera' : 'vehicle sensors',
                    event: eventName(e.type),
                    severity: e.severity,
                    likely_cause: attributionLabel(e.attribution),
                    speed_kmh: e.speed,
                    evidence: evidenceStrength(e).level,
                    duration_s: e.durationS ?? '',
                  })),
                )
              }
            >
              <Icon name="download" size={14} /> CSV
            </button>
          </>
        }
      >
        <div className="table-wrap" {...held.bind}>
          <table className="table">
            <thead>
              <tr>
                <th>Event</th>
                <th>Vehicle</th>
                <th>Severity</th>
                <th>Evidence</th>
                <th>Cause / duration</th>
                <th className="num">Speed</th>
                <th className="num">Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const ev = evidenceStrength(e);
                return (
                  <Fragment key={e.id}>
                    <tr
                      id={`ev-${e.id}`}
                      data-click="true"
                      aria-selected={open === e.id}
                      aria-expanded={open === e.id}
                      tabIndex={0}
                      onClick={() => setOpen(open === e.id ? null : e.id)}
                      onKeyDown={(k) => (k.key === 'Enter' || k.key === ' ') && (k.preventDefault(), setOpen(open === e.id ? null : e.id))}
                    >
                      <td>
                        <b>{eventName(e.type)}</b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {e.kind === 'driver' ? 'Driver camera' : 'Vehicle sensors'}
                        </div>
                      </td>
                      <td>
                        {e.asset} <div className="muted" style={{ fontSize: 12 }}>{e.driverId}</div>
                      </td>
                      <td>
                        <Sev severity={e.severity} />
                      </td>
                      <td>
                        <Chip tone={ev.level === 'Strong' ? 'ok' : ev.level === 'Moderate' ? 'low' : 'med'}>{ev.level}</Chip>
                      </td>
                      <td>
                        {e.kind === 'driver' ? (e.active ? <span className="ongoing">Ongoing · {duration(e.durationS)}</span> : `Lasted ${duration(e.durationS)}`) : attributionLabel(e.attribution)}
                      </td>
                      <td className="num">{e.speed != null ? `${Math.round(e.speed)} km/h` : '—'}</td>
                      <td className="num">
                        {clockTime(e.t)}
                        <div className="muted" style={{ fontSize: 12 }}>
                          {ago(e.t, now)}
                        </div>
                      </td>
                    </tr>
                    {open === e.id && (
                      <tr>
                        <td colSpan={7} style={{ padding: 0 }}>
                          <EventDetail e={e} />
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

function IndexCell({ value, label, bad = false }: { value: number; label: string; bad?: boolean }) {
  const worse = bad ? value : 100 - value;
  const color = worse >= 60 ? 'var(--st-high)' : worse >= 30 ? 'var(--accent)' : 'var(--green)';
  return (
    <td style={{ minWidth: 150 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
        <b>{value}</b>
        <span className="muted">{label}</span>
      </div>
      <Meter value={value} color={color} />
    </td>
  );
}
