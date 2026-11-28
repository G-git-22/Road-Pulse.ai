import { isOnline, ms } from '../lib/format';
import { useLive } from '../lib/live';
import { go } from '../lib/nav';

/** First-screen explainer: what RoadPulse does and the live path from truck to screen. */
export function HowItWorks({ now }: { now: number }) {
  const s = useLive();
  const f = s.feed;
  const sim = s.mode === 'sim';
  const t = (k: string) => f?.topics[k];
  const vehicles = Object.values(s.vehicles);
  const online = vehicles.filter((v) => isOnline(v, now)).length;
  const where = sim ? 'Stage code · this machine' : 'Condense custom transform';
  const steps = [
    { k: sim ? 'Scenario generator' : 'Condense data simulator', b: 'Truck telemetry', v: `${online} of ${vehicles.length} trucks reporting`, on: online > 0, condense: !sim },
    { k: `CTF 1 · ${where}`, b: 'Quality gate', v: `${s.dlq.length} rejected · duplicates dropped`, on: (t('enriched')?.rate ?? 0) > 0, condense: !sim },
    { k: `CTF 2 · ${where}`, b: 'Vehicle & driver intelligence', v: `${(t('enriched')?.rate ?? 0).toFixed(1)} scored/s · ${t('driver-risks')?.count ?? 0} driver alerts`, on: (t('enriched')?.rate ?? 0) > 0, condense: !sim },
    { k: `CTF 3 · ${where}`, b: 'Collective road risk', v: `${t('risk-episodes')?.count ?? 0} episode updates`, on: (t('risk-episodes')?.rate ?? 0) > 0, condense: !sim },
    { k: `CTF 4 · ${where}`, b: 'Safety Relay advisories', v: `${t('advisories')?.count ?? 0} advisories`, on: (t('advisories')?.count ?? 0) > 0, condense: !sim },
    { k: 'RoadPulse console', b: 'This screen', v: f?.delayP50 != null ? `${ms(f.delayP50)} from truck to screen` : 'waiting for data', on: !!f?.delayP50, condense: false },
  ];
  return (
    <section className="card" style={{ padding: '16px 18px', gap: 12 }}>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 520px', minWidth: 0 }}>
          <h1 style={{ fontSize: 19, fontWeight: 650, letterSpacing: '-0.02em' }}>Collective road-risk intelligence, in real time</h1>
          <p className="muted" style={{ marginTop: 4, maxWidth: '86ch' }}>
            One truck braking hard is an incident. Several independent trucks braking at the same spot within minutes is a shared road risk. RoadPulse
            detects each truck&apos;s events, corroborates them across vehicles, explains the evidence and warns trucks heading towards the area.
          </p>
        </div>
        <button type="button" className="pill-btn" onClick={() => go('system')}>
          See pipeline proof
        </button>
      </div>
      <div className="flow" aria-label="Processing path">
        {steps.map((x) => (
          <div key={x.b} className="flow-step" data-condense={x.condense} data-on={x.on}>
            <span className="k">{x.k}</span>
            <b>
              <span className="dotlive" aria-hidden="true" />
              {x.b}
            </b>
            <span className="v">{x.v}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
