import { attributionLabel, clockTime, duration, eventName, fieldName, fieldValue, kmh, monitoringLabel, sentence } from '../lib/format';
import type { SafetyEvent } from '../lib/types';

const DRIVER_EXPLAIN: Record<string, string> = {
  possible_fatigue: 'The camera saw long or repeated eye closures. This is an indicator of tiredness, not a diagnosis.',
  visual_distraction: 'The driver’s head was turned or tilted away from the road for longer than allowed.',
  phone_distraction: 'A phone was detected in the driver’s hand while the vehicle was moving.',
  seatbelt_violation: 'The seatbelt sensor reported unfastened while the vehicle was moving.',
};

const ATTRIBUTION_EXPLAIN: Record<string, string> = {
  DRIVER_RELATED: 'The driver camera showed a risky state at the same time, so this is most likely driver behaviour.',
  ROAD_RELATED: 'The driver looked attentive, so the road surface or traffic is the more likely cause.',
  MIXED: 'Both the driving signals and the driver camera point to a problem.',
  UNKNOWN: 'Driver camera coverage was too low to tell whether the driver or the road caused this.',
};

/** Shows exactly which readings triggered an event and the limits they were compared with. */
export function Evidence({ e }: { e: SafetyEvent }) {
  if (e.kind === 'driver') {
    const detail = (e.detail || {}) as Record<string, unknown>;
    const thresholds = (detail.thresholds || {}) as Record<string, unknown>;
    const measured = Object.entries(detail).filter(([k, v]) => k !== 'thresholds' && k !== 'reasons' && v != null && typeof v !== 'object');
    return (
      <div className="expand">
        <p>{DRIVER_EXPLAIN[e.type] || `${eventName(e.type)} was detected by the driver camera.`}</p>
        <div className="kv">
          <Item k="Started" v={clockTime(e.t)} />
          <Item k={e.active ? 'Ongoing for' : 'Lasted'} v={duration(e.durationS)} />
          <Item k="Speed at start" v={`${kmh(e.speed)} km/h`} />
          <Item k="Camera quality" v={monitoringLabel(e.monitoring)} />
          {e.reasons && e.reasons.length > 0 && <Item k="Why" v={e.reasons.map(sentence).join(', ')} />}
          {e.concurrent && e.concurrent.length > 0 && <Item k="Vehicle events at the same time" v={e.concurrent.map(eventName).join(', ')} />}
        </div>
        {measured.length > 0 && <Readings values={Object.fromEntries(measured)} thresholds={thresholds} />}
      </div>
    );
  }
  return (
    <div className="expand">
      {e.attribution && <p>{ATTRIBUTION_EXPLAIN[e.attribution]}</p>}
      <div className="kv">
        <Item k="Time" v={clockTime(e.t)} />
        <Item k="Speed" v={`${kmh(e.speed)} km/h`} />
        <Item k="Likely cause" v={attributionLabel(e.attribution)} />
        <Item k="Vehicle risk score" v={e.riskScore != null ? e.riskScore.toFixed(1) : '—'} />
        {e.driverConditions && e.driverConditions.length > 0 && <Item k="Driver at that moment" v={e.driverConditions.map(eventName).join(', ')} />}
        {e.traffic && <Item k="Traffic context" v={sentence(e.traffic)} />}
      </div>
      <Readings values={e.values || {}} thresholds={e.thresholds || {}} />
    </div>
  );
}

function Item({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
    </div>
  );
}

export function Readings({ values, thresholds }: { values: Record<string, unknown>; thresholds: Record<string, unknown> }) {
  const keys = [...new Set([...Object.keys(values), ...Object.keys(thresholds)])];
  if (!keys.length) return null;
  return (
    <table className="table" style={{ maxWidth: 620, background: 'var(--card)' }}>
      <caption className="sr-only">Readings compared with the rule limits</caption>
      <thead>
        <tr>
          <th>Reading</th>
          <th className="num">Measured</th>
          <th className="num">Rule limit</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => (
          <tr key={k}>
            <td>{fieldName(k)}</td>
            <td className="num">
              <b>{k in values ? fieldValue(k, values[k]) : '—'}</b>
            </td>
            <td className="num muted">{k in thresholds ? fieldValue(k, thresholds[k]) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
