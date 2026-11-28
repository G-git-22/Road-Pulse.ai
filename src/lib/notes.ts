import { useMemo } from 'react';
import { eventName, severityTone } from './format';
import { useLive } from './live';

export interface Note {
  id: string;
  t: number;
  tone: 'ok' | 'low' | 'med' | 'high';
  title: string;
  sub: string;
  href: string;
}

/** Alerts worth a person's attention from the last 30 minutes, newest first. */
export function useNotifications(now: number): Note[] {
  const s = useLive();
  return useMemo(() => {
    const out: Note[] = [];
    for (const e of s.events) {
      if (e.t < now - 30 * 60_000) continue;
      if (e.kind === 'driver' || e.severity === 'HIGH' || e.severity === 'CRITICAL')
        out.push({
          id: e.id,
          t: e.t,
          tone: severityTone(e.severity),
          title: eventName(e.type),
          sub: `${e.asset} · driver ${e.driverId ?? '—'}${e.kind === 'driver' && e.active ? ' · ongoing' : ''}`,
          href: `#/events/${encodeURIComponent(e.id)}`,
        });
    }
    for (const ep of Object.values(s.episodes)) {
      if (ep.status === 'ELEVATED')
        out.push({ id: `ep|${ep.id}`, t: ep.updated, tone: 'high', title: 'Confirmed road hazard', sub: `${ep.affected} trucks · ${ep.types.map(eventName).join(', ')}`, href: `#/risk/${encodeURIComponent(ep.id)}` });
    }
    for (const a of s.advisories)
      out.push({ id: `adv|${a.id}`, t: a.t, tone: 'med', title: 'Safety advisory issued', sub: `${a.asset} · hazard ${Math.round(a.distanceM ?? 0)} m ahead`, href: '#/relay' });
    // one notification per id, newest first
    const seen = new Set<string>();
    return out
      .sort((a, b) => b.t - a.t)
      .filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)))
      .slice(0, 40);
  }, [s.events, s.episodes, s.advisories, now]);
}
