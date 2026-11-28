import { useEffect, useMemo, useState } from 'react';
import { LiveMap } from '../components/LiveMap';
import { TimeChart } from '../components/TimeChart';
import { Card, Chip, Icon, ScoreRing, Seg, SeverityIcon } from '../components/ui';
import { clockTime, eventName, kmh } from '../lib/format';
import { MIN, trips } from '../lib/intel';
import { useLive } from '../lib/live';
import { downloadCsv } from '../lib/local';
import { go } from '../lib/nav';
import { useHold } from '../lib/hold';
import type { Vehicle } from '../lib/types';

export function Trips({ now, id }: { now: number; id?: string }) {
  const s = useLive();
  const liveAll = useMemo(() => trips(s, now), [s, now]);
  const held = useHold(liveAll);
  const all = held.rows;
  const cur = all.find((t) => `${t.asset}|${t.id}` === id) || all[0];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Trips</h1>
          <p>Each trip as observed by this console: route, distance, speed and safety events</p>
        </div>
        <div className="right">
          <button
            type="button"
            className="pill-btn"
            onClick={() =>
              downloadCsv(
                'roadpulse-trips',
                all.map((t) => ({
                  trip: t.id,
                  vehicle: t.asset,
                  driver: t.driver,
                  start: new Date(t.start).toISOString(),
                  end: new Date(t.end).toISOString(),
                  minutes: ((t.end - t.start) / MIN).toFixed(1),
                  distance_km: t.distanceKm.toFixed(2),
                  avg_speed_kmh: t.avgSpeed.toFixed(1),
                  max_speed_kmh: t.maxSpeed.toFixed(1),
                  events: t.events.length,
                  safety_score: t.score,
                })),
              )
            }
          >
            <Icon name="download" size={14} /> Export trips (CSV)
          </button>
        </div>
      </div>
      <Card title="Trips" sub={`${all.length} seen · only time this console was open is counted`} flush>
        <div className="table-wrap" {...held.bind}>
          <table className="table">
            <thead>
              <tr>
                <th>Trip</th>
                <th>Vehicle</th>
                <th>Driver</th>
                <th className="num">Observed</th>
                <th className="num">Distance</th>
                <th className="num">Avg · max speed</th>
                <th className="num">Events</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              {all.map((t) => (
                <tr key={`${t.asset}|${t.id}`} data-click="true" aria-selected={cur && t.asset === cur.asset && t.id === cur.id} onClick={() => go('trips', `${t.asset}|${t.id}`)}>
                  <td style={{ fontWeight: 600 }}>{t.id}</td>
                  <td>{t.asset}</td>
                  <td>{t.driver}</td>
                  <td className="num">{Math.round((t.end - t.start) / MIN)} min</td>
                  <td className="num">{t.distanceKm.toFixed(1)} km</td>
                  <td className="num">
                    {Math.round(t.avgSpeed)} · {Math.round(t.maxSpeed)} km/h
                  </td>
                  <td className="num">{t.events.length}</td>
                  <td>
                    <ScoreRing value={t.score} size={30} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {cur && <TripDetail key={`${cur.asset}|${cur.id}`} trip={cur} now={now} />}
    </>
  );
}

function TripDetail({ trip, now }: { trip: ReturnType<typeof trips>[number]; now: number }) {
  const pos = trip.samples.filter((x) => x.lat != null);
  const [mode, setMode] = useState<'live' | 'replay'>('live');
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<'1' | '5' | '20'>('5');
  useEffect(() => {
    if (!playing) return;
    const h = setInterval(() => setI((x) => (x + 1 >= pos.length ? (setPlaying(false), x) : x + 1)), 1000 / Number(speed));
    return () => clearInterval(h);
  }, [playing, speed, pos.length]);

  const at = mode === 'replay' ? pos[Math.min(i, pos.length - 1)] : pos[pos.length - 1];
  const until = at?.t ?? now;
  const ghost: Vehicle | null = at
    ? { id: trip.asset, lat: at.lat, lon: at.lon, speed: at.speed, risk: at.risk ?? 0, severity: 'NONE', anomalies: [], conditions: [], driver: {}, lastSeen: mode === 'replay' ? now : at.t }
    : null;
  const route = pos.filter((x) => mode === 'live' || x.t <= until).map((x) => [x.lat!, x.lon!] as [number, number]);
  const evs = trip.events.filter((e) => mode === 'live' || e.t <= until).sort((a, b) => b.t - a.t);

  return (
    <div className="g-main">
      <Card
        title={`${trip.id} · ${trip.asset}`}
        sub={mode === 'replay' ? `Replay at ${clockTime(until)} · separate from live data` : 'Route so far'}
        right={
          <Seg
            label="Mode"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setPlaying(false);
              setI(0);
            }}
            options={[
              { value: 'live', label: 'Live' },
              { value: 'replay', label: 'Replay' },
            ]}
          />
        }
      >
        <div style={{ height: 340, borderRadius: 14, overflow: 'hidden', border: '1px solid var(--line)' }}>
          <LiveMap vehicles={ghost ? [ghost] : []} trails={{ [trip.asset]: route }} now={now} selected={trip.asset} />
        </div>
        {mode === 'replay' && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12 }}>
            <button type="button" className="icon-btn" aria-label={playing ? 'Pause replay' : 'Play replay'} onClick={() => setPlaying(!playing)}>
              <Icon name={playing ? 'pause' : 'play'} size={15} />
            </button>
            <input type="range" min={0} max={Math.max(0, pos.length - 1)} value={Math.min(i, pos.length - 1)} onChange={(e) => setI(Number(e.target.value))} style={{ flex: 1 }} aria-label="Replay position" />
            <Seg
              label="Replay speed"
              value={speed}
              onChange={setSpeed}
              options={[
                { value: '1', label: '1×' },
                { value: '5', label: '5×' },
                { value: '20', label: '20×' },
              ]}
            />
            <span className="muted" style={{ fontSize: 12, width: 90, textAlign: 'right' }}>
              {at ? `${kmh(at.speed)} km/h` : ''}
            </span>
          </div>
        )}
        <div style={{ marginTop: 14 }}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
            Speed, km/h
          </div>
          <TimeChart points={trip.samples.map((x) => [x.t, x.speed])} from={trip.start} to={Math.max(trip.end, trip.start + MIN)} height={130} yLabel="km/h" yMaxFloor={60} color="var(--accent)" area />
        </div>
      </Card>
      <Card title="Trip safety report" sub={`${trip.events.length} events`}>
        <div className="stat-grid" style={{ marginBottom: 12 }}>
          <div className="stat">
            <div className="k">Distance</div>
            <div className="v">{trip.distanceKm.toFixed(1)} km</div>
          </div>
          <div className="stat">
            <div className="k">Duration</div>
            <div className="v">{Math.round((trip.end - trip.start) / MIN)} min</div>
          </div>
          <div className="stat" data-tone={trip.score >= 80 ? 'ok' : trip.score >= 60 ? undefined : 'high'}>
            <div className="k">Score</div>
            <div className="v">{trip.score}</div>
          </div>
        </div>
        {evs.length ? (
          <ul className="timeline">
            {evs.slice(0, 14).map((e) => (
              <li key={e.id}>
                <span className="when">{clockTime(e.t)}</span>
                <span className="rail">
                  <SeverityIcon severity={e.severity} size={10} />
                </span>
                <button type="button" className="see-all" style={{ color: 'var(--ink)', textAlign: 'left' }} onClick={() => go('events', e.id)}>
                  {eventName(e.type)} <Chip tone={e.kind === 'driver' ? 'violet' : 'blue'}>{e.kind === 'driver' ? 'driver' : 'driving'}</Chip>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No safety events on this trip{mode === 'replay' ? ' up to this point' : ''}.</p>
        )}
      </Card>
    </div>
  );
}
