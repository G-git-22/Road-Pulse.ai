/**
 * Natural-language safety questions answered with deterministic templates over
 * live data only. No language model, so nothing is invented: unknown questions
 * get the list of questions this assistant can answer.
 */
import { attention, dynamics, groupEvents, hotspots, MIN, riskHorizon, safetyScore, trips } from './intel';
import { eventName } from './format';
import type { LiveState } from './types';

export interface Answer {
  text: string;
  rows?: [string, string][];
}

export const SUGGESTED = [
  'Which driver has the lowest safety score?',
  'Is any driver showing fatigue?',
  'How many safety events in the last 15 minutes?',
  'Which truck is driving most aggressively?',
  'Where are the hotspots?',
  'What risk is emerging?',
  'Who is not wearing a seatbelt?',
  'How far has each truck driven?',
  'Is the data live?',
];

export function ask(q: string, s: LiveState, now: number): Answer {
  const t = q.toLowerCase();
  const ids = Object.keys(s.vehicles).sort();
  if (!ids.length) return { text: 'No trucks have reported yet, so there is nothing to answer from.' };
  const mentioned = ids.find((id) => t.includes(id.toLowerCase()) || t.includes(id.toLowerCase().replace('_', ' ')) || t.includes(id.slice(-3)));

  if (/score|safest|worst|best|lowest|highest/.test(t)) {
    const rows = ids.map((id) => [id, safetyScore(id, s, now)] as const).sort((a, b) => a[1].score - b[1].score);
    const [worst] = rows;
    return {
      text: `${worst[0]} (driver ${s.vehicles[worst[0]].driverId}) has the lowest safety score: ${worst[1].score}/100, mostly from ${
        worst[1].penalties[0] ? eventName(worst[1].penalties[0].type).toLowerCase() : 'no penalties'
      }.`,
      rows: rows.map(([id, sc]) => [`${id} · ${s.vehicles[id].driverId ?? ''}`, `${sc.score}/100`]),
    };
  }
  if (/fatigue|drows|sleep|tired|eyes/.test(t)) {
    const list = ids.map((id) => [id, attention(id, s, now)] as const).filter(([, a]) => a.drowsiness !== 'None seen');
    const active = s.events.filter((e) => e.type === 'possible_fatigue' && e.active);
    if (!list.length && !active.length) return { text: 'No driver shows drowsiness indicators right now.' };
    return {
      text: `${active.length} ongoing fatigue alert${active.length === 1 ? '' : 's'}. These are indicators from the driver camera, not a diagnosis.`,
      rows: list.map(([id, a]) => [id, `${a.drowsiness} · eyes closed ${Math.round((a.recentEyesClosedShare ?? 0) * 100)}% of last minute`]),
    };
  }
  if (/seat ?belt|belt/.test(t)) {
    const rows = ids.map((id) => [id, attention(id, s, now)] as const);
    const off = ids.filter((id) => s.vehicles[id].seatbelt === false);
    return {
      text: off.length ? `Unfastened right now: ${off.join(', ')}.` : 'Every driver has the seatbelt fastened right now.',
      rows: rows.map(([id, a]) => [id, a.beltCompliance == null ? 'not enough data' : `${Math.round(a.beltCompliance * 100)}% compliant while moving`]),
    };
  }
  if (/aggress|harsh|dangerous|risky truck/.test(t)) {
    const rows = ids.map((id) => [id, dynamics(id, s, now)] as const).sort((a, b) => b[1].aggressive - a[1].aggressive);
    return {
      text: `${rows[0][0]} has the highest aggressive-driving index: ${rows[0][1].aggressive}/100 (${rows[0][1].aggressiveLevel.toLowerCase()}).`,
      rows: rows.map(([id, d]) => [id, `${d.aggressive}/100 · ${d.aggressiveLevel}`]),
    };
  }
  if (/hotspot|where|location|place/.test(t)) {
    const h = hotspots(s).slice(0, 5);
    if (!h.length) return { text: 'No location has repeated driving events yet.' };
    return {
      text: `The top hotspot near ${h[0].lat.toFixed(3)}, ${h[0].lon.toFixed(3)} has ${h[0].events} events from ${h[0].vehicles.length} truck(s).`,
      rows: h.map((x) => [`${x.lat.toFixed(3)}, ${x.lon.toFixed(3)}`, `${x.events} events · ${x.vehicles.length} trucks`]),
    };
  }
  if (/emerg|trend|horizon|increas/.test(t)) {
    const r = riskHorizon(s, now).filter((x) => x.trend !== 'Quiet');
    const up = r.filter((x) => x.trend === 'Emerging' || x.trend === 'Increasing');
    return {
      text: up.length ? `${up.map((x) => eventName(x.type).toLowerCase()).join(', ')} ${up.length === 1 ? 'is' : 'are'} rising compared with the previous 5 minutes.` : 'Nothing is rising compared with the previous 5 minutes.',
      rows: r.map((x) => [eventName(x.type), `${x.previous} → ${x.current} · ${x.trend}`]),
    };
  }
  if (/how many|count|number of|events/.test(t)) {
    const recent = groupEvents(s.events.filter((e) => e.t >= now - 15 * MIN && (!mentioned || e.asset === mentioned)));
    const by = new Map<string, number>();
    for (const e of recent) by.set(eventName(e.type), (by.get(eventName(e.type)) || 0) + 1);
    return {
      text: `${recent.length} safety events in the last 15 minutes${mentioned ? ` for ${mentioned}` : ' across the fleet'}.`,
      rows: [...by.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)]),
    };
  }
  if (/distance|far|km|trip/.test(t)) {
    const tr = trips(s, now);
    return {
      text: `Distances are measured from GPS since this console started collecting.`,
      rows: tr.filter((x) => !mentioned || x.asset === mentioned).map((x) => [`${x.asset} · ${x.id}`, `${x.distanceKm.toFixed(1)} km`]),
    };
  }
  if (/live|data|delay|connect|feed/.test(t)) {
    const f = s.feed;
    const last = Math.max(f?.sources.kafka.last || 0, f?.sources.webhook.last || 0);
    return {
      text: last && now - last < 10000 ? `Yes. The last record arrived ${Math.round((now - last) / 1000)} s ago; typical delay is ${Math.round(f?.delayP50 ?? 0)} ms.` : 'No live data is arriving right now.',
    };
  }
  if (mentioned) {
    const v = s.vehicles[mentioned];
    const sc = safetyScore(mentioned, s, now);
    return {
      text: `${mentioned} (driver ${v.driverId}) is at ${Math.round(v.speed ?? 0)} km/h with safety score ${sc.score}/100.`,
      rows: sc.penalties.map((p) => [eventName(p.type), `${p.count}× · −${p.points}`]),
    };
  }
  return { text: 'I can answer these questions from the live data:', rows: SUGGESTED.map((x) => [x, '']) };
}
