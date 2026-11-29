export type Severity = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface DriverState {
  eyesClosed?: boolean;
  blinkMs?: number | null;
  yaw?: number | null;
  pitch?: number | null;
  phone?: boolean;
  face?: number | null;
  monitoring?: string | null;
  eyeClosureRatio?: number | null;
  coverage?: number | null;
  conditions?: string[];
}

export interface Vehicle {
  id: string;
  driverId?: string;
  tripId?: string;
  assetType?: string;
  t?: number;
  lastSeen?: number;
  lat?: number | null;
  lon?: number | null;
  speed?: number | null;
  heading?: number | null;
  seatbelt?: boolean;
  brakePct?: number | null;
  accel?: number | null;
  lateral?: number | null;
  absActive?: boolean;
  tcActive?: boolean;
  risk: number;
  severity: Severity;
  attribution?: string | null;
  intensities?: Record<string, number> | null;
  traffic?: string | null;
  cell?: string | null;
  anomalies: string[];
  conditions: string[];
  driver: DriverState;
  ingestLagMs?: number | null;
  /** LIVE for Condense data; SIMULATION for labelled scenario data */
  mode?: string;
  source?: string | null;
  eventId?: string;
}

/** [eventTimeMs, speedKmh, riskScore, severityCode] */
export type Point = [number, number | null, number, number];

export interface SafetyEvent {
  id: string;
  kind: 'vehicle' | 'driver';
  type: string;
  family?: string | null;
  severity: Severity;
  intensity?: number | null;
  asset: string;
  driverId?: string;
  t: number;
  lat?: number | null;
  lon?: number | null;
  speed?: number | null;
  attribution?: string | null;
  riskScore?: number;
  values?: Record<string, unknown>;
  thresholds?: Record<string, unknown>;
  driverConditions?: string[];
  traffic?: string | null;
  active?: boolean;
  endedAt?: number | null;
  durationS?: number | null;
  reasons?: string[];
  detail?: Record<string, unknown> | null;
  monitoring?: string;
  eyeClosureRatio?: number | null;
  concurrent?: string[];
  sourceEventId?: string;
  mode?: string;
}

export interface EpisodeEvidence {
  asset: string;
  at: number | null;
  rules: { rule: string; severity: Severity; values: Record<string, unknown>; thresholds: Record<string, unknown> }[];
  attribution?: string;
  driverConditions: string[];
  vehicleRisk: number | null;
}

export interface Episode {
  id: string;
  status: 'WATCH' | 'ELEVATED' | 'STALE' | string;
  severity: Severity;
  evidenceLevel?: string;
  riskScore: number | null;
  family?: string;
  types: string[];
  attribution?: string;
  affected: number | null;
  observed: number | null;
  ratio: number | null;
  assets: string[];
  lat: number | null;
  lon: number | null;
  cell?: string;
  explanation?: string;
  first: number | null;
  last: number | null;
  updated: number;
  windowS: number | null;
  thresholds: Record<string, unknown>;
  propagation?: { adjacent_active_episodes?: number; adjacent_cells?: string[]; shockwave_detected?: boolean; growth_rate_veh_per_min?: number } | null;
  fingerprint?: { pattern_label?: string; families_present?: string[]; cross_family_vehicles?: number; dominant_family?: string } | null;
  confidence?: { category?: string; supporting_observations?: number; contradictory_observations?: number; missing_evidence?: string[]; explanation?: string } | null;
  trajectory?: { stage?: string; affected_trend?: string; affected_delta?: number } | null;
  counterfactual?: { currently_elevated?: boolean; decisive_vehicle?: string | null; would_remain_elevated_without_top?: boolean; vehicles_needed_to_elevate?: number; explanation?: string } | null;
  memory?: { is_recurring_location?: boolean; prior_episode_count?: number; last_elevated_at?: string | null; recurring_families?: string[]; note?: string } | null;
  evidence: EpisodeEvidence[];
}

export interface Advisory {
  id: string;
  asset: string;
  episodeId: string;
  t: number;
  distanceM: number | null;
  etaS: number | null;
  closingM: number | null;
  relBearing: number | null;
  speed: number | null;
  lat?: number | null;
  lon?: number | null;
  hazardTypes: string[];
  hazardSeverity?: Severity;
  explanation?: string;
  priority?: string;
  explanationMessage?: string | null;
  relevanceFactors?: Record<string, unknown> | null;
}

export interface DeadLetter {
  id: string;
  stage?: string;
  errorType?: string;
  error?: string;
  t: number;
  retries?: number;
  source?: { topic?: string; partition?: number; offset?: number };
  asset?: string | null;
}

export interface TopicStat {
  count: number;
  last: number | null;
  rate: number;
}

export interface Feed {
  now: number;
  topics: Record<string, TopicStat>;
  sources: {
    webhook: { last: number | null; count: number };
    kafka: { last: number | null; count: number; state: string; error: string | null };
    simulation?: { last: number | null; count: number };
  };
  delayP50: number | null;
  delayP95: number | null;
  /** [bucketStartMs, p50Ms, p95Ms] */
  delayTrend: [number, number, number][];
  rejected: number;
  duplicates?: number;
  trace?: Trace | null;
}

export interface Trace {
  eventId: string | null;
  asset: string | null;
  mode: string;
  topic: string | null;
  partition: number | null;
  offset: number | null;
  eventTime: number | null;
  qualityAt: number | null;
  intelligenceAt: number | null;
  receivedAt: number;
  via: string;
  anomalies: string[];
  riskScore: number | null;
}

/** One telemetry sample kept in the browser for trips, trails and driver analytics. */
export interface Sample {
  t: number;
  lat: number | null;
  lon: number | null;
  speed: number | null;
  accel: number | null;
  lateral: number | null;
  brake: number | null;
  abs: boolean | null;
  tc: boolean | null;
  belt: boolean | null;
  eyes: boolean | null;
  blink: number | null;
  yaw: number | null;
  pitch: number | null;
  phone: boolean | null;
  face: number | null;
  risk: number | null;
  trip: string | null;
  driver: string | null;
}

export interface LiveState {
  /** which channel this view shows */
  mode: 'live' | 'sim';
  /** Rolling per-vehicle telemetry collected in this browser since it opened. */
  tele: Record<string, Sample[]>;
  /** When this browser started collecting. */
  since: number;
  connected: boolean;
  hasSnapshot: boolean;
  vehicles: Record<string, Vehicle>;
  history: Record<string, Point[]>;
  events: SafetyEvent[];
  episodes: Record<string, Episode>;
  advisories: Advisory[];
  dlq: DeadLetter[];
  feed: Feed | null;
  /** Wall clock offset: serverNow - clientNow */
  skew: number;
}
