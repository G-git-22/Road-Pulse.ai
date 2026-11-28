import { evidenceStrength, windowAround } from '../lib/intel';
import { useLive } from '../lib/live';
import type { SafetyEvent } from '../lib/types';
import { Evidence } from './Evidence';
import { TimeChart } from './TimeChart';
import { Chip } from './ui';

/** Readings behind an event, evidence strength, and the 30 s before and after it. */
export function EventDetail({ e }: { e: SafetyEvent }) {
  const s = useLive();
  const ev = evidenceStrength(e);
  const win = windowAround(s, e.asset, e.t, 30, 30);
  const full = win.filter((x) => x.accel != null);
  return (
    <div>
      <Evidence e={e} />
      <div className="expand" style={{ paddingTop: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <b style={{ fontSize: 13 }}>Evidence strength</b>
          <Chip tone={ev.level === 'Strong' ? 'ok' : ev.level === 'Moderate' ? 'low' : 'med'}>{ev.level}</Chip>
          <span className="muted" style={{ fontSize: 12 }}>
            {ev.signals.length ? `Backed by: ${ev.signals.join(', ')}` : 'Single signal'}
          </span>
        </div>
        {win.length > 3 ? (
          <div className="g-two">
            <div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                Speed, 30 s before and after (line at the event)
              </div>
              <WindowChart pts={win.map((x) => [x.t, x.speed])} t={e.t} unit="km/h" />
            </div>
            <div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                Forward acceleration (m/s²)
              </div>
              {full.length > 3 ? (
                <WindowChart pts={full.map((x) => [x.t, x.accel])} t={e.t} unit="m/s²" signed />
              ) : (
                <span className="muted" style={{ fontSize: 12 }}>
                  Collected only for events seen after this page opened.
                </span>
              )}
            </div>
          </div>
        ) : (
          <span className="note">The before-and-after window is available for events that happen while this console is open.</span>
        )}
      </div>
    </div>
  );
}

function WindowChart({ pts, t, unit, signed = false }: { pts: [number, number | null][]; t: number; unit: string; signed?: boolean }) {
  const vals = pts.map((p) => p[1] ?? 0);
  const lo = signed ? Math.min(0, ...vals) : 0;
  return (
    <div style={{ position: 'relative' }}>
      <TimeChart points={pts} from={t - 30_000} to={t + 30_000} height={110} yLabel={unit} yMin={Math.floor(lo)} yMaxFloor={signed ? 1 : 20} format={(v) => v.toFixed(signed ? 1 : 0)} color="var(--blue)" />
      <div style={{ position: 'absolute', top: 10, bottom: 22, left: `${((38 + (640 - 48) / 2) / 640) * 100}%`, borderLeft: '2px solid var(--st-high)', opacity: 0.6 }} aria-hidden="true" />
    </div>
  );
}
