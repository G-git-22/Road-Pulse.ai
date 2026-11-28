/** Things this console records itself (kept in the browser): read state of alerts and advisory acknowledgements. */
import { useSyncExternalStore } from 'react';

type Store = { read: Record<string, number>; acks: Record<string, number>; seen: Record<string, number> };
const KEY = 'roadpulse-console-v1';

function load(): Store {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { read: v.read || {}, acks: v.acks || {}, seen: v.seen || {} };
  } catch {
    return { read: {}, acks: {}, seen: {} };
  }
}
let store = load();
const subs = new Set<() => void>();
function save(next: Store) {
  store = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked: keep in memory */
  }
  subs.forEach((f) => f());
}

export function useLocal(): Store {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => store,
  );
}
export function markRead(ids: string[]) {
  const read = { ...store.read };
  for (const id of ids) read[id] = read[id] || Date.now();
  save({ ...store, read });
}
export function acknowledge(id: string) {
  save({ ...store, acks: { ...store.acks, [id]: Date.now() } });
}
/** First time this console displayed an advisory = when it was delivered to the operator screen. */
export function markSeen(ids: string[]) {
  const fresh = ids.filter((id) => !store.seen[id]);
  if (!fresh.length) return;
  const seen = { ...store.seen };
  for (const id of fresh) seen[id] = Date.now();
  save({ ...store, seen });
}

export function downloadCsv(name: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadJson(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
