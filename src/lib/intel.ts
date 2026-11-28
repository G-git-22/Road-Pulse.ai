/**
 * Browser-side intelligence derived only from data the Condense pipeline already
 * delivers (vehicle readings, scored events, driver alerts, hazard episodes,
 * advisories). Every score here is a heuristic indicator with its inputs shown
 * in the UI, not a calibrated probability.
 */
import { SEVERITY_RANK } from './format';
import type { Advisory, Episode, LiveState, Sample, SafetyEvent } from './types';

export const MIN = 60_000;

export function haversine(a: [number, number], b: [number, number]): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const std = (a: number[]) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
};
const moving = (s: Sample) => (s.speed ?? 0) >= 5;
const full = (s: Sample) => s.lat != null; // samples with every field (not speed-only seeds)

/* ------------------------------------------------------------------ events */

/** Consecutive identical events from the same truck within 5 s count as one occurrence. */
export function groupEvents(events: SafetyEvent[]): SafetyEvent[] {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const last = new Map<string, number>();
  const out: SafetyEvent[] = [];
  for (const e of sorted) {
    const key = `${e.asset}|${e.type}`;
    const prev = last.get(key);
    last.set(key, e.t);
    if (e.kind === 'vehicle' && prev != null && e.t - prev <= 5000) continue;
    out.push(e);
  }
  return out;
}

export const BRAKING = new Set(['harsh_braking', 'emergency_braking_evidence', 'sudden_speed_drop']);
export const AGGRESSIVE = new Set(['harsh_braking', 'emergency_braking_evidence', 'harsh_acceleration', 'harsh_cornering', 'abnormal_rotation', 'sudden_swerve']);
export const LATERAL = new Set(['harsh_cornering', 'abnormal_rotation', 'sudden_swerve']);

/** How many independent signals back an event: Strong / Moderate / Weak. */
export function evidenceStrength(e: SafetyEvent): { level: 'Strong' | 'Moderate' | 'Weak'; signals: string[] } {
  const signals: string[] = [];
  if (e.kind === 'driver') {
    for (const r of e.reasons || []) signals.push(r.replace(/_/g, ' '));
    if (e.monitoring === 'GOOD') signals.push('good camera view');
    if ((e.durationS ?? 0) >= 5) signals.push('persisted ≥ 5 s');
  } else {
    for (const [k, v] of Object.entries(e.values || {})) {
      if (v === true) signals.push(k.replace(/_/g, ' '));
      else if (typeof v === 'number') signals.push(k.replace(/_(mps2|pct|bar|kmh|deg_per_sec|deg)$/, '').replace(/_/g, ' '));
    }
    if (e.driverConditions?.length) signals.push('driver camera agrees');
  }
  const uniq = [...new Set(signals)];
  const level = uniq.length >= 3 ? 'Strong' : uniq.length === 2 ? 'Moderate' : 'Weak';
  return { level, signals: uniq };
}

/* ------------------------------------------------------------------ driver score */

const EVENT_PENALTY: Record<string, number> = { LOW: 2, MEDIUM: 5, HIGH: 10, CRITICAL: 15 };
const DRIVER_PENALTY: Record<string, number> = { possible_fatigue: 12, phone_distraction: 10, visual_distraction: 6, seatbelt_violation: 8 };

export interface Score {
  score: number;
  penalties: { type: string; count: number; points: number }[];
  observedMin: number;
  confidence: 'Low' | 'Medium' | 'High';
  eventsPerHour: number;
}

/** 100 minus weighted penalties, normalised per hour observed so short and long shifts compare fairly. */
export function safetyScore(asset: string, s: LiveState, now: number, from?: number, to?: number): Score {
  const buf = s.tele[asset] || [];
  const start = from ?? buf[0]?.t ?? now;
  const end = to ?? now;
  const observedMs = Math.max(0, Math.min(end, buf[buf.length - 1]?.t ?? end) - Math.max(start, buf[0]?.t ?? start));
  const evs = groupEvents(s.events.filter((e) => e.asset === asset && e.t >= start && e.t <= end));
  const byType = new Map<string, { count: number; points: number }>();
  for (const e of evs) {
    const pts = e.kind === 'driver' ? DRIVER_PENALTY[e.type] ?? 6 : EVENT_PENALTY[e.severity] ?? 2;
    const cur = byType.get(e.type) || { count: 0, points: 0 };
    cur.count += 1;
    cur.points += pts;
    byType.set(e.type, cur);
  }
  const total = [...byType.values()].reduce((a, b) => a + b.points, 0);
  const hours = Math.max(observedMs / 3_600_000, 0.25);
  const rate = total / hours;
  const observedMin = observedMs / MIN;
  return {
    // hyperbolic so very busy shifts still spread out instead of all hitting 0
    score: Math.round(100 / (1 + rate / 1000)),
    penalties: [...byType.entries()].map(([type, v]) => ({ type, ...v })).sort((a, b) => b.points - a.points),
    observedMin,
    confidence: observedMin < 10 ? 'Low' : observedMin < 30 ? 'Medium' : 'High',
    eventsPerHour: evs.length / hours,
  };
}

/** Improving / stable / deteriorating: risky-event rate in the first vs second half of what was observed. */
export function scoreTrend(asset: string, s: LiveState, now: number): { label: 'Improving' | 'Stable' | 'Deteriorating' | 'Too early'; first: number; second: number } {
  const buf = s.tele[asset] || [];
  if (!buf.length || now - buf[0].t < 6 * MIN) return { label: 'Too early', first: 0, second: 0 };
  const mid = buf[0].t + (now - buf[0].t) / 2;
  const first = safetyScore(asset, s, now, buf[0].t, mid).score;
  const second = safetyScore(asset, s, now, mid, now).score;
  const label = second - first >= 8 ? 'Improving' : first - second >= 8 ? 'Deteriorating' : 'Stable';
  return { label, first, second };
}

/* ------------------------------------------------------------------ vehicle dynamics */

export interface Dynamics {
  aggressive: number;
  aggressiveLevel: 'Calm' | 'Moderate' | 'Aggressive';
  stability: number;
  brakeStress: number;
  smoothness: number;
  absActivations: Activation[];
  tcActivations: Activation[];
  lateralStd: number;
  jerkRms: number;
  hardBrakes: number;
}
export interface Activation {
  system: 'ABS' | 'Traction control';
  t: number;
  durationS: number;
  speed: number | null;
  accel: number | null;
  lateral: number | null;
}

function activations(buf: Sample[], key: 'abs' | 'tc'): Activation[] {
  const out: Activation[] = [];
  let cur: Activation | null = null;
  let lastT = 0;
  for (const s of buf) {
    if (s[key]) {
      if (cur && s.t - lastT <= 3000) cur.durationS = (s.t - cur.t) / 1000 + 1;
      else {
        cur = { system: key === 'abs' ? 'ABS' : 'Traction control', t: s.t, durationS: 1, speed: s.speed, accel: s.accel, lateral: s.lateral };
        out.push(cur);
      }
      lastT = s.t;
    }
  }
  return out;
}

export function dynamics(asset: string, s: LiveState, now: number): Dynamics {
  const buf = (s.tele[asset] || []).filter(full);
  const w10 = buf.filter((x) => x.t >= now - 10 * MIN);
  const w5 = buf.filter((x) => x.t >= now - 5 * MIN);
  const evs = groupEvents(s.events.filter((e) => e.asset === asset && e.kind === 'vehicle' && e.t >= now - 10 * MIN));

  // aggressive driving: frequency, intensity and persistence of harsh events (10 min)
  const agg = evs.filter((e) => AGGRESSIVE.has(e.type));
  const minutes = new Set(agg.map((e) => Math.floor(e.t / MIN))).size;
  const aggressive = Math.round(
    100 * (0.5 * Math.min(1, agg.length / 6) + 0.3 * mean(agg.map((e) => e.intensity ?? 0.5)) + 0.2 * Math.min(1, minutes / 5)),
  );

  // stability: lateral variability, traction control, abnormal rotation (5 min)
  const lat = w5.map((x) => x.lateral ?? 0);
  const lateralStd = std(lat);
  const tc5 = activations(w5, 'tc').length;
  const rot = evs.filter((e) => LATERAL.has(e.type) && e.t >= now - 5 * MIN).length;
  const stability = Math.round(100 * (1 - (0.4 * Math.min(1, lateralStd / 1.5) + 0.3 * Math.min(1, tc5 / 3) + 0.3 * Math.min(1, rot / 3))));

  // brake stress: cumulative brake application and repeated hard applications (10 min)
  let cum = 0;
  let hard = 0;
  let inHard = false;
  for (let i = 1; i < w10.length; i++) {
    const dt = Math.min(3, (w10[i].t - w10[i - 1].t) / 1000);
    const b = w10[i].brake ?? 0;
    cum += (b / 100) * dt;
    if (b >= 60 && !inHard) hard += 1;
    inHard = b >= 60;
  }
  const brakeStress = Math.round(100 * (0.5 * Math.min(1, cum / 60) + 0.5 * Math.min(1, hard / 5)));

  // smoothness: jerk of longitudinal and lateral acceleration (5 min)
  const jerks: number[] = [];
  for (let i = 1; i < w5.length; i++) {
    const dt = (w5[i].t - w5[i - 1].t) / 1000;
    if (dt <= 0 || dt > 3) continue;
    const jl = ((w5[i].accel ?? 0) - (w5[i - 1].accel ?? 0)) / dt;
    const jt = ((w5[i].lateral ?? 0) - (w5[i - 1].lateral ?? 0)) / dt;
    jerks.push(Math.hypot(jl, jt));
  }
  const jerkRms = Math.sqrt(mean(jerks.map((j) => j * j)));
  const smoothness = Math.round(100 * Math.exp(-jerkRms / 1.5));

  return {
    aggressive: clamp(aggressive),
    aggressiveLevel: aggressive >= 50 ? 'Aggressive' : aggressive >= 25 ? 'Moderate' : 'Calm',
    stability: clamp(stability),
    brakeStress: clamp(brakeStress),
    smoothness: clamp(smoothness),
    absActivations: activations(w10, 'abs'),
    tcActivations: activations(w10, 'tc'),
    lateralStd,
    jerkRms,
    hardBrakes: hard,
  };
}

/** Intense braking followed or preceded within 10 s by lateral or rotational movement. */
export function nearMissLike(s: LiveState): { brake: SafetyEvent; with: string; gapS: number }[] {
  const out: { brake: SafetyEvent; with: string; gapS: number }[] = [];
  const evs = groupEvents(s.events.filter((e) => e.kind === 'vehicle'));
  for (const b of evs.filter((e) => BRAKING.has(e.type))) {
    const lat = evs.find((e) => e.asset === b.asset && LATERAL.has(e.type) && Math.abs(e.t - b.t) <= 10_000);
    if (lat) {
      out.push({ brake: b, with: lat.type, gapS: Math.abs(lat.t - b.t) / 1000 });
      continue;
    }
    const sample = (s.tele[b.asset] || []).find((x) => Math.abs(x.t - b.t) <= 10_000 && Math.abs(x.lateral ?? 0) >= 2.5);
    if (sample) out.push({ brake: b, with: 'strong lateral movement', gapS: Math.abs(sample.t - b.t) / 1000 });
  }
  return out.sort((a, b) => b.brake.t - a.brake.t);
}

/** Sudden multi-axis acceleration jumps (vertical axis is not streamed to the console). */
export function impactCandidates(s: LiveState, asset?: string): { asset: string; t: number; magnitude: number; jump: number; speed: number | null }[] {
  const out: { asset: string; t: number; magnitude: number; jump: number; speed: number | null }[] = [];
  for (const [id, buf] of Object.entries(s.tele)) {
    if (asset && id !== asset) continue;
    const f = buf.filter(full);
    for (let i = 1; i < f.length; i++) {
      const m = Math.hypot(f[i].accel ?? 0, f[i].lateral ?? 0);
      const p = Math.hypot(f[i - 1].accel ?? 0, f[i - 1].lateral ?? 0);
      const dt = (f[i].t - f[i - 1].t) / 1000;
      if (dt > 0 && dt <= 2 && m >= 4.5 && m - p >= 3) out.push({ asset: id, t: f[i].t, magnitude: m, jump: m - p, speed: f[i].speed });
    }
  }
  return out.sort((a, b) => b.t - a.t);
}

/* ------------------------------------------------------------------ attention */

export interface Attention {
  monitoredS: number;
  eyesClosedShare: number | null;
  recentEyesClosedShare: number | null;
  longBlinks: number;
  phoneMovingS: number;
  headAwayS: number;
  faceAvg: number | null;
  beltCompliance: number | null;
  beltViolations: number;
  longestBeltViolationS: number;
  drowsiness: 'None seen' | 'Possible' | 'Likely pattern';
  level: 'Attentive' | 'Watch' | 'At risk';
}

export function attention(asset: string, s: LiveState, now: number): Attention {
  const buf = (s.tele[asset] || []).filter((x) => x.eyes != null);
  const recent = buf.filter((x) => x.t >= now - MIN);
  const share = (a: Sample[]) => (a.length ? a.filter((x) => x.eyes).length / a.length : null);
  const longBlinks = buf.filter((x) => x.t >= now - 10 * MIN && (x.blink ?? 0) >= 400).length;
  let phoneMovingS = 0;
  let headAwayS = 0;
  let movingN = 0;
  let beltOk = 0;
  let violations = 0;
  let longest = 0;
  let run = 0;
  for (const x of buf) {
    if (moving(x)) {
      movingN += 1;
      if (x.phone) phoneMovingS += 1;
      if (Math.abs(x.yaw ?? 0) > 30 || Math.abs(x.pitch ?? 0) > 20) headAwayS += 1;
      if (x.belt) {
        beltOk += 1;
        run = 0;
      } else if (x.belt === false) {
        if (run === 0) violations += 1;
        run += 1;
        longest = Math.max(longest, run);
      }
    }
  }
  const faces = buf.map((x) => x.face).filter((f): f is number => f != null);
  const ecs = share(buf);
  const recentEcs = share(recent);
  const blinksPerMin = buf.filter((x) => x.t >= now - MIN && (x.blink ?? 0) >= 400).length;
  const drowsiness = (recentEcs ?? 0) >= 0.15 && blinksPerMin >= 3 ? 'Likely pattern' : (recentEcs ?? 0) >= 0.15 || blinksPerMin >= 3 ? 'Possible' : 'None seen';
  const active = s.events.filter((e) => e.asset === asset && e.kind === 'driver' && e.active).length;
  return {
    monitoredS: buf.length,
    eyesClosedShare: ecs,
    recentEyesClosedShare: recentEcs,
    longBlinks,
    phoneMovingS,
    headAwayS,
    faceAvg: faces.length ? mean(faces) : null,
    beltCompliance: movingN ? beltOk / movingN : null,
    beltViolations: violations,
    longestBeltViolationS: longest,
    drowsiness,
    level: active >= 2 || drowsiness === 'Likely pattern' ? 'At risk' : active || drowsiness === 'Possible' ? 'Watch' : 'Attentive',
  };
}

/* ------------------------------------------------------------------ fingerprint */

export interface Fingerprint {
  metric: string;
  unit: string;
  baseline: number | null;
  current: number | null;
  change: number | null;
}

/** Driver's own baseline (everything older than 5 min) vs the last 5 minutes. */
export function fingerprint(asset: string, s: LiveState, now: number): Fingerprint[] {
  const buf = (s.tele[asset] || []).filter(full);
  const base = buf.filter((x) => x.t < now - 5 * MIN);
  const cur = buf.filter((x) => x.t >= now - 5 * MIN);
  const enough = base.length >= 60 && cur.length >= 30;
  const m = (a: Sample[]) => ({
    speed: mean(a.filter(moving).map((x) => x.speed ?? 0)),
    hardBrake: (100 * a.filter((x) => (x.brake ?? 0) >= 50).length) / Math.max(1, a.length),
    accel: mean(a.filter((x) => (x.accel ?? 0) > 0).map((x) => x.accel ?? 0)),
    lateral: std(a.map((x) => x.lateral ?? 0)),
    events: (s.events.filter((e) => e.asset === asset && e.kind === 'vehicle' && e.t >= (a[0]?.t ?? now) && e.t <= (a[a.length - 1]?.t ?? now)).length / Math.max(1, a.length)) * 600,
  });
  const b = m(base);
  const c = m(cur);
  const rows: [string, string, keyof typeof b, number][] = [
    ['Average moving speed', 'km/h', 'speed', 0],
    ['Time on hard brake', '%', 'hardBrake', 1],
    ['Average acceleration', 'm/s²', 'accel', 2],
    ['Side-to-side variability', 'm/s²', 'lateral', 2],
    ['Driving events per 10 min', '', 'events', 1],
  ];
  return rows.map(([metric, unit, k]) => ({
    metric,
    unit,
    baseline: enough ? b[k] : null,
    current: cur.length ? c[k] : null,
    change: enough && b[k] > 0.01 ? (c[k] - b[k]) / b[k] : null,
  }));
}

/* ------------------------------------------------------------------ trips */

export interface Trip {
  id: string;
  asset: string;
  driver: string | null;
  start: number;
  end: number;
  distanceKm: number;
  avgSpeed: number;
  maxSpeed: number;
  events: SafetyEvent[];
  score: number;
  samples: Sample[];
}

export function trips(s: LiveState, now: number): Trip[] {
  const out: Trip[] = [];
  for (const [asset, buf] of Object.entries(s.tele)) {
    const groups = new Map<string, Sample[]>();
    for (const x of buf) {
      const k = x.trip || 'unknown';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(x);
    }
    for (const [id, samples] of groups) {
      if (!samples.length) continue;
      let dist = 0;
      const pos = samples.filter(full);
      for (let i = 1; i < pos.length; i++) {
        const d = haversine([pos[i - 1].lat!, pos[i - 1].lon!], [pos[i].lat!, pos[i].lon!]);
        const dt = (pos[i].t - pos[i - 1].t) / 1000;
        if (dt > 0 && dt <= 30 && d / dt <= 55) dist += d; // skip GPS jumps (> ~200 km/h)
      }
      const speeds = samples.map((x) => x.speed).filter((v): v is number => v != null);
      const start = samples[0].t;
      const end = samples[samples.length - 1].t;
      out.push({
        id,
        asset,
        driver: samples[samples.length - 1].driver,
        start,
        end,
        distanceKm: dist / 1000,
        avgSpeed: mean(speeds.filter((v) => v >= 5)),
        maxSpeed: speeds.length ? Math.max(...speeds) : 0,
        events: groupEvents(s.events.filter((e) => e.asset === asset && e.t >= start && e.t <= end + 2000)),
        score: safetyScore(asset, s, now, start, end).score,
        samples,
      });
    }
  }
  return out.sort((a, b) => b.end - a.end);
}

export function windowAround(s: LiveState, asset: string, t: number, beforeS = 30, afterS = 30): Sample[] {
  return (s.tele[asset] || []).filter((x) => x.t >= t - beforeS * 1000 && x.t <= t + afterS * 1000);
}

/* ------------------------------------------------------------------ data quality */

export interface Reliability {
  asset: string;
  samples: number;
  gaps: number;
  gpsJumps: number;
  gpsFrozen: boolean;
  stale: boolean;
  frozenSpeed: boolean;
  speedJumps: number;
  accelMismatch: number;
  missingMonitoring: number;
  issues: string[];
}

export function reliability(asset: string, s: LiveState, now: number): Reliability {
  const buf = (s.tele[asset] || []).filter(full).filter((x) => x.t >= now - 15 * MIN);
  let gaps = 0;
  let gpsJumps = 0;
  let speedJumps = 0;
  let mismatch = 0;
  let frozenRun = 0;
  let gpsFrozenRun = 0;
  let frozenSpeed = false;
  let gpsFrozen = false;
  for (let i = 1; i < buf.length; i++) {
    const a = buf[i - 1];
    const b = buf[i];
    const dt = (b.t - a.t) / 1000;
    if (dt > 3) gaps += 1;
    if (dt <= 0) continue;
    const d = haversine([a.lat!, a.lon!], [b.lat!, b.lon!]);
    if (d / dt > 55) gpsJumps += 1;
    gpsFrozenRun = d < 0.5 && (b.speed ?? 0) > 10 ? gpsFrozenRun + 1 : 0;
    if (gpsFrozenRun >= 15) gpsFrozen = true;
    frozenRun = b.speed === a.speed && (b.speed ?? 0) > 0 ? frozenRun + 1 : 0;
    if (frozenRun >= 20) frozenSpeed = true;
    if (Math.abs((b.speed ?? 0) - (a.speed ?? 0)) > 40 && dt <= 2) speedJumps += 1;
    if (dt <= 2) {
      const implied = ((b.speed ?? 0) - (a.speed ?? 0)) / 3.6 / dt;
      if (Math.abs(implied - (b.accel ?? 0)) > 4) mismatch += 1;
    }
  }
  const missingMonitoring = buf.filter((x) => x.eyes == null).length;
  const last = s.vehicles[asset]?.lastSeen ?? 0;
  const stale = now - last > 15000;
  const issues: string[] = [];
  if (stale) issues.push('No update for over 15 s');
  if (gaps) issues.push(`${gaps} gaps over 3 s`);
  if (gpsJumps) issues.push(`${gpsJumps} impossible GPS jumps`);
  if (gpsFrozen) issues.push('GPS position frozen while moving');
  if (frozenSpeed) issues.push('Speed reading frozen');
  if (speedJumps) issues.push(`${speedJumps} sudden speed jumps`);
  if (buf.length > 20 && mismatch / buf.length > 0.2) issues.push('Speed and accelerometer disagree');
  if (missingMonitoring) issues.push(`${missingMonitoring} readings without driver camera`);
  return { asset, samples: buf.length, gaps, gpsJumps, gpsFrozen, stale, frozenSpeed, speedJumps, accelMismatch: mismatch, missingMonitoring, issues };
}

/* ------------------------------------------------------------------ road risk */

export interface Hotspot {
  key: string;
  lat: number;
  lon: number;
  events: number;
  vehicles: string[];
  severity: number;
  types: [string, number][];
  windows: number;
  rank: number;
  last: number;
}

/** Repeated driving events per ~1 km grid square, ranked by count, independent vehicles and severity. */
export function hotspots(s: LiveState): Hotspot[] {
  const cells = new Map<string, { lat: number[]; lon: number[]; evs: SafetyEvent[] }>();
  for (const e of groupEvents(s.events.filter((x) => x.kind === 'vehicle' && x.lat != null && x.lon != null))) {
    const key = `${e.lat!.toFixed(2)},${e.lon!.toFixed(2)}`;
    if (!cells.has(key)) cells.set(key, { lat: [], lon: [], evs: [] });
    const c = cells.get(key)!;
    c.lat.push(e.lat!);
    c.lon.push(e.lon!);
    c.evs.push(e);
  }
  const out: Hotspot[] = [];
  for (const [key, c] of cells) {
    const vehicles = [...new Set(c.evs.map((e) => e.asset))];
    const severity = c.evs.reduce((a, e) => a + (SEVERITY_RANK[e.severity] ?? 0), 0);
    const types = new Map<string, number>();
    for (const e of c.evs) types.set(e.type, (types.get(e.type) || 0) + 1);
    const windows = new Set(c.evs.map((e) => Math.floor(e.t / (5 * MIN)))).size;
    out.push({
      key,
      lat: mean(c.lat),
      lon: mean(c.lon),
      events: c.evs.length,
      vehicles,
      severity,
      types: [...types.entries()].sort((a, b) => b[1] - a[1]),
      windows,
      rank: c.evs.length + 3 * vehicles.length + severity,
      last: Math.max(...c.evs.map((e) => e.t)),
    });
  }
  return out.sort((a, b) => b.rank - a.rank);
}

export interface HorizonRow {
  type: string;
  current: number;
  previous: number;
  vehicles: number;
  avgSeverity: number;
  trend: 'Emerging' | 'Increasing' | 'Stable' | 'Declining' | 'Quiet';
}

/** Last 5 minutes vs the 5 minutes before, per event type. */
export function riskHorizon(s: LiveState, now: number, windowMs = 5 * MIN): HorizonRow[] {
  const evs = groupEvents(s.events);
  const cur = evs.filter((e) => e.t >= now - windowMs);
  const prev = evs.filter((e) => e.t >= now - 2 * windowMs && e.t < now - windowMs);
  const types = new Set([...cur, ...prev].map((e) => e.type));
  return [...types]
    .map((type) => {
      const c = cur.filter((e) => e.type === type);
      const p = prev.filter((e) => e.type === type).length;
      const n = c.length;
      const trend: HorizonRow['trend'] = n === 0 && p === 0 ? 'Quiet' : p === 0 && n >= 2 ? 'Emerging' : n > p * 1.3 ? 'Increasing' : n < p * 0.7 ? 'Declining' : 'Stable';
      return {
        type,
        current: n,
        previous: p,
        vehicles: new Set(c.map((e) => e.asset)).size,
        avgSeverity: mean(c.map((e) => SEVERITY_RANK[e.severity] ?? 0)),
        trend,
      };
    })
    .sort((a, b) => b.current - a.current);
}

/** Minute-by-minute event counts for charts. */
export function perMinute(events: SafetyEvent[], now: number, minutes: number): { t: number; n: number }[] {
  const startMin = Math.floor(now / MIN) - minutes + 1;
  const buckets = Array.from({ length: minutes }, (_, i) => ({ t: (startMin + i) * MIN, n: 0 }));
  for (const e of groupEvents(events)) {
    const i = Math.floor(e.t / MIN) - startMin;
    if (i >= 0 && i < minutes) buckets[i].n += 1;
  }
  return buckets;
}

export type Lifecycle = 'Emerging' | 'Watch' | 'Elevated' | 'High' | 'Declining' | 'Resolved';

/** Lifecycle shown to people, derived from the pipeline's WATCH/ELEVATED/STALE plus timing. */
export function lifecycle(e: Episode, now: number): Lifecycle {
  if (e.status === 'STALE' || now - (e.updated || 0) > 5 * MIN) return 'Resolved';
  const last = e.last ?? e.updated;
  if (now - last > 90_000) return 'Declining';
  if (e.status === 'ELEVATED') return SEVERITY_RANK[e.severity] >= 3 ? 'High' : 'Elevated';
  if (e.first != null && now - e.first < 2 * MIN) return 'Emerging';
  return 'Watch';
}

/** 0–100 heuristic evidence index: independent vehicles, variety, severity, repetition and data quality. */
export function episodeStrength(e: Episode): { score: number; parts: [string, number][] } {
  const parts: [string, number][] = [
    ['Independent trucks', 35 * Math.min(1, (e.affected ?? 0) / 3)],
    ['Kinds of events', 15 * Math.min(1, e.types.length / 3)],
    ['Severity', 20 * Math.min(1, (SEVERITY_RANK[e.severity] ?? 0) / 3)],
    ['Repeated observations', 15 * Math.min(1, e.evidence.length / 5)],
    ['Clear cause', 15 * (e.evidence.length ? e.evidence.filter((x) => x.attribution && x.attribution !== 'UNKNOWN').length / e.evidence.length : 0)],
  ];
  return { score: Math.round(parts.reduce((a, [, v]) => a + v, 0)), parts: parts.map(([k, v]) => [k, Math.round(v)]) };
}

/* ------------------------------------------------------------------ safety relay */

export function advisoryResponse(a: Advisory, s: LiveState): { before: number | null; after: number | null; change: number | null; eventsAfter: number; ready: boolean } {
  const buf = s.tele[a.asset] || [];
  const before = buf.filter((x) => x.t >= a.t - 30_000 && x.t < a.t).map((x) => x.speed ?? 0);
  const after = buf.filter((x) => x.t >= a.t && x.t <= a.t + 30_000).map((x) => x.speed ?? 0);
  const eventsAfter = s.events.filter((e) => e.asset === a.asset && e.t >= a.t && e.t <= a.t + 60_000).length;
  const b = before.length ? mean(before) : null;
  const af = after.length >= 10 ? mean(after) : null;
  return { before: b, after: af, change: b != null && af != null ? af - b : null, eventsAfter, ready: af != null };
}

/* ------------------------------------------------------------------ insights */

export interface Insight {
  tone: 'high' | 'med' | 'low' | 'ok';
  title: string;
  body: string;
  action?: string;
  link?: string;
}

export function insights(s: LiveState, now: number): Insight[] {
  const out: Insight[] = [];
  for (const e of s.events.filter((x) => x.kind === 'driver' && x.active).sort((a, b) => a.t - b.t)) {
    out.push({
      tone: e.severity === 'HIGH' ? 'high' : 'med',
      title: `${e.asset}: ${e.type.replace(/_/g, ' ')} for ${Math.round(e.durationS ?? (now - e.t) / 1000)} s`,
      body: `The driver camera has flagged driver ${e.driverId} since ${new Date(e.t).toLocaleTimeString()}. This is an indicator, not a diagnosis.`,
      action: 'Contact the driver',
      link: `#/drivers/${encodeURIComponent(e.asset)}`,
    });
  }
  for (const id of Object.keys(s.vehicles)) {
    const d = dynamics(id, s, now);
    if (d.aggressiveLevel === 'Aggressive')
      out.push({
        tone: 'med',
        title: `${id} is driving aggressively`,
        body: `Aggressive-driving index ${d.aggressive}/100 from repeated harsh events in the last 10 minutes.`,
        action: 'Review recent events',
        link: `#/events`,
      });
  }
  for (const h of riskHorizon(s, now).filter((r) => r.trend === 'Emerging' || (r.trend === 'Increasing' && r.current >= 3)).slice(0, 2)) {
    out.push({
      tone: 'low',
      title: `${h.type.replace(/_/g, ' ')} is ${h.trend.toLowerCase()}`,
      body: `${h.current} occurrences in the last 5 minutes (previously ${h.previous}) across ${h.vehicles} truck${h.vehicles === 1 ? '' : 's'}.`,
      action: 'Open Risk Horizon',
      link: '#/risk',
    });
  }
  const elevated = Object.values(s.episodes).filter((e) => lifecycle(e, now) === 'Elevated' || lifecycle(e, now) === 'High');
  for (const e of elevated.slice(0, 2))
    out.push({
      tone: 'high',
      title: `Confirmed hazard: ${e.types.join(', ').replace(/_/g, ' ')}`,
      body: `${e.affected} of ${e.observed} trucks hit trouble in the same area. Trucks heading there get a Safety Relay advisory.`,
      action: 'Open Risk Passport',
      link: `#/risk/${encodeURIComponent(e.id)}`,
    });
  if (!out.length)
    out.push({ tone: 'ok', title: 'Fleet is operating normally', body: 'No ongoing driver alerts, aggressive drivers or emerging risks right now.' });
  return out;
}
