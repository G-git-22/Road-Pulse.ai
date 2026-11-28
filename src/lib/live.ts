import { useSyncExternalStore } from 'react';
import type { Advisory, DeadLetter, Episode, Feed, LiveState, Point, Sample, SafetyEvent, Vehicle } from './types';

const HISTORY_MS = 15 * 60 * 1000;
const TELE_MS = 45 * 60 * 1000;
const MAX_EVENTS = 600;

const initialMode = (): 'live' | 'sim' => (localStorage.getItem('roadpulse-mode') === 'sim' ? 'sim' : 'live');

function empty(mode: 'live' | 'sim'): LiveState {
  return {
    mode,
    connected: false,
    hasSnapshot: false,
    vehicles: {},
    history: {},
    tele: {},
    since: Date.now(),
    events: [],
    episodes: {},
    advisories: [],
    dlq: [],
    feed: null,
    skew: 0,
  };
}

let state: LiveState = {
  mode: initialMode(),
  connected: false,
  hasSnapshot: false,
  vehicles: {},
  history: {},
  tele: {},
  since: Date.now(),
  events: [],
  episodes: {},
  advisories: [],
  dlq: [],
  feed: null,
  skew: 0,
};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

interface Snapshot {
  type: 'snapshot';
  vehicles: Vehicle[];
  history: Record<string, Point[]>;
  events: SafetyEvent[];
  episodes: Episode[];
  advisories: Advisory[];
  dlq: DeadLetter[];
  feed: Feed;
}
interface Update {
  type: 'update';
  vehicles: Vehicle[];
  points: Record<string, Point[]>;
  events: SafetyEvent[];
  episodes: Episode[];
  advisories: Advisory[];
  dlq: DeadLetter[];
  feed: Feed;
}

function mergeById<T extends { id: string }>(list: T[], incoming: T[], max: number): T[] {
  if (!incoming.length) return list;
  const map = new Map(list.map((x) => [x.id, x]));
  for (const x of incoming) map.set(x.id, x);
  const out = [...map.values()];
  return out.length > max ? out.slice(out.length - max) : out;
}

function toSample(v: Vehicle): Sample {
  const d = v.driver || {};
  return {
    t: v.t ?? 0,
    lat: v.lat ?? null,
    lon: v.lon ?? null,
    speed: v.speed ?? null,
    accel: v.accel ?? null,
    lateral: v.lateral ?? null,
    brake: v.brakePct ?? null,
    abs: v.absActive ?? null,
    tc: v.tcActive ?? null,
    belt: v.seatbelt ?? null,
    eyes: d.eyesClosed ?? null,
    blink: d.blinkMs ?? null,
    yaw: d.yaw ?? null,
    pitch: d.pitch ?? null,
    phone: d.phone ?? null,
    face: d.face ?? null,
    risk: v.risk ?? null,
    trip: v.tripId ?? null,
    driver: v.driverId ?? null,
  };
}

/** Speed-only samples recovered from the server's 15-minute history, so charts are not empty on load. */
function seed(history: Record<string, Point[]>, vehicles: Vehicle[]): Record<string, Sample[]> {
  const out: Record<string, Sample[]> = {};
  for (const v of vehicles) {
    const pts = history[v.id] || [];
    out[v.id] = pts.map((p) => ({
      t: p[0],
      lat: null,
      lon: null,
      speed: p[1],
      accel: null,
      lateral: null,
      brake: null,
      abs: null,
      tc: null,
      belt: null,
      eyes: null,
      blink: null,
      yaw: null,
      pitch: null,
      phone: null,
      face: null,
      risk: p[2],
      trip: v.tripId ?? null,
      driver: v.driverId ?? null,
    }));
    if (v.t) out[v.id].push(toSample(v));
  }
  return out;
}

function apply(msg: Snapshot | Update) {
  const skew = msg.feed ? msg.feed.now - Date.now() : state.skew;
  if (msg.type === 'snapshot') {
    state = {
      mode: state.mode,
      connected: true,
      hasSnapshot: true,
      vehicles: Object.fromEntries(msg.vehicles.map((v) => [v.id, v])),
      history: msg.history,
      tele: seed(msg.history, msg.vehicles),
      since: Date.now() + skew,
      events: msg.events,
      episodes: Object.fromEntries(msg.episodes.map((e) => [e.id, e])),
      advisories: msg.advisories,
      dlq: msg.dlq,
      feed: msg.feed,
      skew,
    };
    return emit();
  }
  let vehicles = state.vehicles;
  let tele = state.tele;
  if (msg.vehicles.length) {
    vehicles = { ...state.vehicles };
    tele = { ...state.tele };
    for (const v of msg.vehicles) {
      vehicles[v.id] = v;
      const buf = tele[v.id] || [];
      const last = buf[buf.length - 1];
      if (v.t && (!last || v.t > last.t)) {
        const next = buf.concat(toSample(v));
        while (next.length && next[0].t < v.t - TELE_MS) next.shift();
        tele[v.id] = next;
      } else if (v.t && last && v.t === last.t && last.lat == null) {
        // replace a speed-only seed sample with the full reading
        tele[v.id] = [...buf.slice(0, -1), toSample(v)];
      }
    }
  }
  let history = state.history;
  const assets = Object.keys(msg.points);
  if (assets.length) {
    history = { ...state.history };
    for (const a of assets) {
      const merged = [...(history[a] || []), ...msg.points[a]];
      merged.sort((p, q) => p[0] - q[0]);
      const newest = merged[merged.length - 1][0];
      history[a] = merged.filter((p) => p[0] >= newest - HISTORY_MS);
    }
  }
  const episodes = msg.episodes.length ? { ...state.episodes } : state.episodes;
  for (const e of msg.episodes) episodes[e.id] = e;
  state = {
    ...state,
    connected: true,
    vehicles,
    history,
    tele,
    events: mergeById(state.events, msg.events, MAX_EVENTS),
    episodes,
    advisories: mergeById(state.advisories, msg.advisories, 200),
    dlq: mergeById(state.dlq, msg.dlq, 100),
    feed: msg.feed,
    skew,
  };
  emit();
}

let source: EventSource | null = null;
function connect() {
  if (source) return;
  source = new EventSource(state.mode === 'sim' ? '/api/stream?mode=sim' : '/api/stream');
  source.onmessage = (e) => {
    try {
      apply(JSON.parse(e.data));
    } catch (err) {
      console.error('Bad stream message', err);
    }
  };
  source.onerror = () => {
    if (state.connected) {
      state = { ...state, connected: false };
      emit();
    }
  };
}

function subscribe(fn: () => void) {
  connect();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Switch between live Condense data and the labelled simulation channel. */
export function setMode(mode: 'live' | 'sim') {
  if (mode === state.mode) return;
  localStorage.setItem('roadpulse-mode', mode);
  source?.close();
  source = null;
  state = empty(mode);
  emit();
  connect();
}

export function useLive(): LiveState {
  return useSyncExternalStore(subscribe, () => state);
}

/** Re-render on a timer so "x s ago" labels stay current. */
let clock = Date.now();
const clockListeners = new Set<() => void>();
setInterval(() => {
  clock = Date.now();
  clockListeners.forEach((l) => l());
}, 1000);
export function useClock(): number {
  return useSyncExternalStore(
    (fn) => {
      clockListeners.add(fn);
      return () => clockListeners.delete(fn);
    },
    () => clock,
  );
}
