import type { Severity, Vehicle } from './types';

const EVENT_NAMES: Record<string, string> = {
  harsh_braking: 'Harsh braking',
  emergency_braking_evidence: 'Emergency braking',
  harsh_acceleration: 'Harsh acceleration',
  harsh_cornering: 'Harsh cornering',
  abnormal_rotation: 'Abnormal rotation',
  possible_traction_loss: 'Possible traction loss',
  road_surface_impact: 'Road surface impact',
  vertical_shock: 'Road surface impact',
  sudden_swerve: 'Sudden swerve',
  sudden_speed_drop: 'Sudden slowdown',
  possible_fatigue: 'Possible fatigue',
  visual_distraction: 'Eyes off road',
  phone_distraction: 'Phone use',
  seatbelt_violation: 'Seatbelt unfastened',
};

export function eventName(type: string): string {
  return EVENT_NAMES[type] || sentence(type);
}

export function sentence(s: string | null | undefined): string {
  if (!s) return '';
  const t = s.replace(/[_-]+/g, ' ').toLowerCase().trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const FIELD_NAMES: Record<string, string> = {
  longitudinal_acceleration_mps2: 'Longitudinal accel.',
  lateral_acceleration_mps2: 'Lateral accel.',
  vertical_acceleration_mps2: 'Vertical accel.',
  brake_pedal_position_pct: 'Brake pedal',
  brake_pressure_bar: 'Brake pressure',
  speed_drop_decel_mps2: 'Deceleration from speed',
  speed_drop_kmh: 'Speed drop',
  abs_active: 'ABS active',
  traction_control_active: 'Traction control',
  yaw_rate_deg_per_sec: 'Yaw rate',
  expected_yaw_rate_deg_per_sec: 'Expected yaw rate',
  residual_deg_per_sec: 'Yaw mismatch',
  speed_kmh: 'Speed',
  steering_rate_deg_per_sec: 'Steering rate',
  eye_closure_ratio: 'Eyes closed (share of time)',
  eyes_closed_sustained_s: 'Eyes closed continuously',
  long_blink_count: 'Long blinks',
  long_blink_ms: 'Long blink length',
  long_blinks_in_window: 'Long blinks in last minute',
  head_pose_yaw_deg: 'Head turned',
  head_pose_pitch_deg: 'Head tilted',
};
const UNITS: [RegExp, string][] = [
  [/_mps2$/, 'm/s²'],
  [/_pct$/, '%'],
  [/_bar$/, 'bar'],
  [/_kmh$/, 'km/h'],
  [/_deg_per_sec$/, '°/s'],
  [/_deg$/, '°'],
  [/_ms$/, 'ms'],
  [/_s$/, 's'],
];

export function fieldName(key: string): string {
  return FIELD_NAMES[key] || sentence(key);
}

export function fieldValue(key: string, v: unknown): string {
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v !== 'number') return v == null ? '—' : String(v);
  if (key === 'eye_closure_ratio') return `${Math.round(v * 100)}%`;
  const unit = UNITS.find(([re]) => re.test(key))?.[1] ?? '';
  const n = Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
  return unit ? `${n} ${unit}` : n;
}

export const SEVERITY_RANK: Record<string, number> = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

export function severityLabel(s: Severity | string | undefined): string {
  switch (s) {
    case 'LOW':
      return 'Low';
    case 'MEDIUM':
      return 'Medium';
    case 'HIGH':
      return 'High';
    case 'CRITICAL':
      return 'Critical';
    default:
      return 'Normal';
  }
}

export function severityTone(s: Severity | string | undefined): 'ok' | 'low' | 'med' | 'high' {
  const r = SEVERITY_RANK[s || 'NONE'] ?? 0;
  return r >= 3 ? 'high' : r === 2 ? 'med' : r === 1 ? 'low' : 'ok';
}

export function ago(t: number | null | undefined, now: number): string {
  if (!t) return '—';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return `${h} h ago`;
}

export function clockTime(t: number | null | undefined, withSeconds = true): string {
  if (!t) return '—';
  return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: withSeconds ? '2-digit' : undefined });
}

export function duration(s: number | null | undefined): string {
  if (s == null) return '—';
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s % 60)} s`;
}

export function kmh(v: number | null | undefined): string {
  return v == null ? '—' : `${Math.round(v)}`;
}

export function ms(v: number | null | undefined): string {
  if (v == null) return '—';
  return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export function compass(deg: number | null | undefined): string {
  if (deg == null) return '—';
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

export function attributionLabel(a: string | null | undefined): string {
  switch (a) {
    case 'DRIVER_RELATED':
      return 'Driver behaviour';
    case 'ROAD_RELATED':
      return 'Road or vehicle';
    case 'MIXED':
      return 'Driver and road';
    case 'UNKNOWN':
      return 'Unclear';
    default:
      return '—';
  }
}

export function monitoringLabel(q: string | null | undefined): string {
  switch (q) {
    case 'GOOD':
      return 'Good';
    case 'DEGRADED':
      return 'Partial';
    case 'POOR':
      return 'Poor';
    case 'MISSING':
      return 'Warming up';
    default:
      return q ? sentence(q) : '—';
  }
}

/** A vehicle is "online" when it reported within the last 15 s. */
export function isOnline(v: Vehicle, now: number): boolean {
  return !!v.lastSeen && now - v.lastSeen < 15000;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
