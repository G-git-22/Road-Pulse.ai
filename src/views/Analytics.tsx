import { useMemo, useState } from 'react';
import { BarChart } from '../components/charts';
import { Card, Icon, ProgressRow, Seg, SegBar } from '../components/ui';
import { sortedVehicles } from '../lib/derive';
import { attributionLabel, eventName } from '../lib/format';
import { attention, dynamics, groupEvents, lifecycle, MIN, perMinute, safetyScore, trips } from '../lib/intel';
import { useLive } from '../lib/live';
import { downloadCsv } from '../lib/local';

export function Analytics({ now }: { now: number }) {
  const s = useLive();
  const [range, setRange] = useState<'15' | '30' | '60'>('60');
  const minutes = Number(range);
  const evs = useMemo(() => groupEvents(s.events.filter((e) => e.t >= now - minutes * MIN)), [s.events, now, minutes]);
  const vehicles = sortedVehicles(s);
  const count = (key: (e: (typeof evs)[number]) => string) => {
    const m = new Map<string, number>();
    for (const e of evs) m.set(key(e), (m.get(key(e)) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const byType = count((e) => eventName(e.type));
  const byTruck = count((e) => e.asset);
  const sev = { LOW: 0, MEDIUM: 0, HIGH: 0 } as Record<string, number>;
  for (const e of evs) sev[e.severity === 'CRITICAL' ? 'HIGH' : e.severity] = (sev[e.severity] || 0) + 1;
  const maxType = Math.max(1, ...byType.map((x) => x[1]));
  const maxTruck = Math.max(1, ...byTruck.map((x) => x[1]));

  const exports: [string, () => void][] = [
    [
      'Events',
      () =>
        downloadCsv(
          'roadpulse-events',
          evs.map((e) => ({ time: new Date(e.t).toISOString(), vehicle: e.asset, driver: e.driverId, event: eventName(e.type), severity: e.severity, likely_cause: attributionLabel(e.attribution), speed_kmh: e.speed })),
        ),
    ],
    [
      'Drivers',
      () =>
        downloadCsv(
          'roadpulse-drivers',
          vehicles.map((v) => {
            const sc = safetyScore(v.id, s, now);
            const a = attention(v.id, s, now);
            const d = dynamics(v.id, s, now);
            return {
              driver: v.driverId,
              vehicle: v.id,
              safety_score: sc.score,
              observed_min: sc.observedMin.toFixed(1),
              events_per_hour: sc.eventsPerHour.toFixed(1),
              attention: a.level,
              drowsiness: a.drowsiness,
              seatbelt_compliance_pct: a.beltCompliance == null ? '' : Math.round(a.beltCompliance * 100),
              phone_moving_s: a.phoneMovingS,
              aggressive_index: d.aggressive,
              smoothness: d.smoothness,
            };
          }),
        ),
    ],
    [
      'Trips',
      () =>
        downloadCsv(
          'roadpulse-trips',
          trips(s, now).map((t) => ({ trip: t.id, vehicle: t.asset, driver: t.driver, minutes: ((t.end - t.start) / MIN).toFixed(1), distance_km: t.distanceKm.toFixed(2), events: t.events.length, score: t.score })),
        ),
    ],
    [
      'Risk episodes',
      () =>
        downloadCsv(
          'roadpulse-episodes',
          Object.values(s.episodes).map((e) => ({
            episode: e.id,
            lifecycle: lifecycle(e, now),
            hazard: e.types.join(' '),
            severity: e.severity,
            affected: e.affected,
            observed: e.observed,
            lat: e.lat,
            lon: e.lon,
            first: e.first ? new Date(e.first).toISOString() : '',
            last: e.last ? new Date(e.last).toISOString() : '',
          })),
        ),
    ],
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Reports</h1>
          <p>Fleet analytics for the selected period, with downloadable data</p>
        </div>
        <div className="right no-print">
          <Seg
            label="Period"
            value={range}
            onChange={setRange}
            options={[
              { value: '15', label: '15 min' },
              { value: '30', label: '30 min' },
              { value: '60', label: '1 h' },
            ]}
          />
          {exports.map(([label, fn]) => (
            <button key={label} type="button" className="pill-btn" onClick={fn}>
              <Icon name="download" size={14} /> {label}
            </button>
          ))}
          <button type="button" className="pill-btn dark" onClick={() => window.print()}>
            <Icon name="print" size={14} /> Save as PDF
          </button>
        </div>
      </div>

      <div className="g-main">
        <Card title="Events per minute" sub={`${evs.length} events in the last ${minutes} minutes`}>
          <BarChart data={perMinute(s.events, now, minutes)} label="events" height={240} color="var(--violet)" />
        </Card>
        <Card title="Severity distribution">
          <SegBar
            parts={[
              { label: 'Low', value: sev.LOW || 0, color: 'var(--st-low)' },
              { label: 'Medium', value: sev.MEDIUM || 0, color: 'var(--st-med)' },
              { label: 'High', value: sev.HIGH || 0, color: 'var(--st-high)' },
            ]}
          />
          <div style={{ marginTop: 22 }} className="prog-list">
            {count((e) => (e.kind === 'driver' ? 'Driver camera' : attributionLabel(e.attribution))).map(([k, n]) => (
              <ProgressRow key={k} name={k} value={n} pct={(n / Math.max(1, evs.length)) * 100} color="var(--blue)" />
            ))}
          </div>
        </Card>
      </div>

      <div className="g-two">
        <Card title="Events by type">
          <div className="prog-list">
            {byType.slice(0, 10).map(([k, n]) => (
              <ProgressRow key={k} name={k} value={n} pct={(n / maxType) * 100} color="var(--pink)" />
            ))}
          </div>
        </Card>
        <Card title="Events by vehicle">
          <div className="prog-list">
            {byTruck.map(([k, n]) => (
              <ProgressRow key={k} name={`${k} · ${s.vehicles[k]?.driverId ?? ''}`} value={n} pct={(n / maxTruck) * 100} color="var(--accent)" />
            ))}
          </div>
        </Card>
      </div>
      <p className="note">
        Reports cover what this console has received since it opened (events go back up to the server&apos;s last 600). Long-term history needs a database, which this setup does not
        have.
      </p>
    </>
  );
}
