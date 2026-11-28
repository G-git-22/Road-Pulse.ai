import { SEVERITY_RANK } from './format';
import type { Episode, LiveState, SafetyEvent, Vehicle } from './types';

export const RECENT_MS = 15 * 60 * 1000;

export function feedState(s: LiveState, now: number): { state: 'live' | 'stale' | 'down' | 'waiting'; last: number | null } {
  if (!s.connected) return { state: 'down', last: null };
  const f = s.feed;
  const last = Math.max(f?.sources.webhook.last || 0, f?.sources.kafka.last || 0, f?.sources.simulation?.last || 0) || null;
  if (!last) return { state: 'waiting', last };
  const age = now - last;
  return { state: age < 10_000 ? 'live' : age < 60_000 ? 'stale' : 'down', last };
}

export function sortedVehicles(s: LiveState): Vehicle[] {
  return Object.values(s.vehicles).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export function recentEvents(s: LiveState, now: number, windowMs = RECENT_MS): SafetyEvent[] {
  return s.events.filter((e) => e.t >= now - windowMs || (e.kind === 'driver' && e.active)).sort((a, b) => b.t - a.t);
}

/** Events worth a person's attention: driver alerts and medium-or-worse vehicle events. */
export function attention(s: LiveState, now: number): SafetyEvent[] {
  return recentEvents(s, now).filter((e) => e.kind === 'driver' || (SEVERITY_RANK[e.severity] ?? 0) >= 2);
}

export function activeEpisodes(s: LiveState, now: number): Episode[] {
  return Object.values(s.episodes)
    .filter((e) => e.status !== 'STALE' && now - (e.updated || 0) < 10 * 60 * 1000)
    .sort((a, b) => (b.status === 'ELEVATED' ? 1 : 0) - (a.status === 'ELEVATED' ? 1 : 0) || (b.riskScore ?? 0) - (a.riskScore ?? 0));
}

export function countBy<T>(items: T[], key: (x: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const x of items) m.set(key(x), (m.get(key(x)) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}
