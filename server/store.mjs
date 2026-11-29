// In-memory live state built from Condense ROADPULSE output records.
// Every record arrives in the Condense webhook envelope:
//   { source, topic, short_topic, partition, offset, key, received_at, data }
// whether it came through the webhook (push) or the Kafka bridge (pull).

const HISTORY_MS = 15 * 60 * 1000; // per-vehicle trace kept for the charts
const VEHICLE_IDLE_MS = 30 * 60 * 1000; // evict inactive vehicles when fleet exceeds MAX_VEHICLES
const MAX_VEHICLES = 100;
const MAX_EVENTS = 600;
const MAX_ADVISORIES = 200;
const MAX_DLQ = 100;
const RATE_WINDOW_MS = 10_000;
const KNOWN_TOPICS = ['validated', 'enriched', 'driver-risks', 'risk-episodes', 'advisories', 'dlq'];

export const SEV_CODE = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };
const DRIVER_SEVERITY = {
  possible_fatigue: 'HIGH',
  phone_distraction: 'HIGH',
  visual_distraction: 'MEDIUM',
  seatbelt_violation: 'MEDIUM',
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const timeOf = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

export function createStore(nowFn = Date.now) {
  const vehicles = new Map(); // asset -> state
  const history = new Map(); // asset -> [[t, speed, risk, severityCode]]
  const events = new Map(); // id -> safety event (insertion ordered)
  const driverOpen = new Map(); // asset|condition -> event id
  const episodes = new Map();
  const advisories = new Map();
  const dlq = new Map();
  const topics = Object.fromEntries(KNOWN_TOPICS.map((t) => [t, { count: 0, last: null, arrivals: [] }]));
  const delays = []; // [receivedMs, delayMs] for enriched records
  const sources = {
    webhook: { last: null, count: 0 },
    kafka: { last: null, count: 0, state: 'off', error: null },
    simulation: { last: null, count: 0 },
  };
  const seenIds = new Map(); // dedupe replays (pipeline is at-least-once)
  let rejected = 0;
  let duplicates = 0;
  let lastTrace = null; // newest enriched record's path through the pipeline

  let pending = emptyDelta();
  function emptyDelta() {
    return { vehicles: new Set(), points: {}, events: new Set(), episodes: new Set(), advisories: new Set(), dlq: new Set() };
  }

  function seen(id) {
    if (seenIds.has(id)) {
      duplicates += 1;
      return true;
    }
    seenIds.set(id, Date.now());
    if (seenIds.size > 20000) {
      const cut = Date.now() - HISTORY_MS;
      for (const [k, t] of seenIds) if (t < cut) seenIds.delete(k);
    }
    return false;
  }

  function shortTopic(env) {
    if (env.short_topic && topics[env.short_topic]) return env.short_topic;
    const t = String(env.topic || '');
    return KNOWN_TOPICS.find((k) => t.endsWith(k)) || null;
  }

  function ingest(env, via) {
    if (!env || typeof env !== 'object' || !env.data || typeof env.data !== 'object') {
      rejected += 1;
      return false;
    }
    const topic = shortTopic(env);
    if (!topic) {
      rejected += 1;
      return false;
    }
    const now = nowFn();
    const src = sources[via] || sources.webhook;
    src.last = now;
    src.count += 1;
    const stat = topics[topic];
    stat.count += 1;
    stat.last = now;
    stat.arrivals.push(now);
    const d = env.data;
    if (topic === 'validated') onTelemetry(d, false, now);
    else if (topic === 'enriched') {
      onTelemetry(d, true, now);
      const rp = d.roadpulse || {};
      lastTrace = {
        eventId: rp.event_id || null,
        asset: d.asset_id || null,
        mode: d.data_mode || env.data_mode || 'LIVE',
        topic: env.topic || null,
        partition: env.partition ?? null,
        offset: env.offset ?? null,
        eventTime: rp.event_time ? Math.round(rp.event_time * 1000) : timeOf(d.timestamp),
        qualityAt: timeOf(rp.quality_processed_at),
        intelligenceAt: timeOf(rp.intelligence_processed_at),
        receivedAt: now,
        via,
        anomalies: (rp.analysis?.anomalies || []).map((x) => x.rule),
        riskScore: num(rp.analysis?.risk_score),
      };
    }
    else if (topic === 'driver-risks') onDriverRisk(d, now);
    else if (topic === 'risk-episodes') onEpisode(d);
    else if (topic === 'advisories') onAdvisory(d);
    else if (topic === 'dlq') onDlq(d, now);
    return true;
  }

  function evictInactiveVehicles(now) {
    if (vehicles.size <= MAX_VEHICLES) return;
    const cutoff = now - VEHICLE_IDLE_MS;
    for (const [id, v] of vehicles) {
      const seenAt = v.lastSeen ?? v.t ?? 0;
      if (seenAt < cutoff) {
        vehicles.delete(id);
        history.delete(id);
        pending.vehicles.delete(id);
        delete pending.points[id];
        for (const k of driverOpen.keys()) {
          if (k.startsWith(`${id}|`)) driverOpen.delete(k);
        }
      }
    }
  }

  function vehicleFor(asset, now = Date.now()) {
    let v = vehicles.get(asset);
    if (!v) {
      evictInactiveVehicles(now);
      v = { id: asset, risk: 0, severity: 'NONE', anomalies: [], conditions: [], driver: {} };
      vehicles.set(asset, v);
      history.set(asset, []);
    }
    return v;
  }

  function onTelemetry(d, enriched, now) {
    const asset = d.asset_id;
    if (!asset) return;
    const rp = d.roadpulse || {};
    const eventId = rp.event_id || `${asset}|${d.timestamp}`;
    if (seen(`${enriched ? 'e' : 'v'}|${eventId}`)) return;
    const t = rp.event_time ? Math.round(rp.event_time * 1000) : timeOf(d.timestamp);
    if (t == null) return;
    const v = vehicleFor(asset, now);
    const newest = !v.t || t >= v.t;
    if (newest) {
      const dm = d.driver_monitoring || null;
      const loc = d.location || {};
      Object.assign(v, {
        driverId: d.driver_id,
        tripId: d.trip_id,
        assetType: d.asset_type,
        t,
        lastSeen: now,
        lat: num(loc.latitude),
        lon: num(loc.longitude),
        speed: num(d.speed_kmh),
        heading: num(rp.heading_deg) ?? v.heading ?? null,
        seatbelt: d.seatbelt_fastened,
        brakePct: num(d.brake_pedal_position_pct),
        accel: num(d.longitudinal_acceleration_mps2),
        lateral: num(d.lateral_acceleration_mps2),
        absActive: !!d.abs_active,
        tcActive: !!d.traction_control_active,
        mode: d.data_mode || 'LIVE',
        source: d.event_source || null,
        eventId,
      });
      if (dm) {
        v.driver = {
          ...v.driver,
          eyesClosed: !!dm.eyes_closed,
          blinkMs: num(dm.blink_duration_ms),
          yaw: num(dm.head_pose_yaw_deg),
          pitch: num(dm.head_pose_pitch_deg),
          phone: !!dm.phone_detected,
          face: num(dm.face_visibility_pct),
        };
      }
      pending.vehicles.add(asset);
    }
    if (!enriched) return;

    const a = rp.analysis || {};
    const drv = a.driver || {};
    const risk = num(a.risk_score) ?? 0;
    const severity = a.severity || 'NONE';
    if (newest) {
      Object.assign(v, {
        risk,
        severity,
        attribution: a.risk_attribution || null,
        intensities: a.intensities || null,
        traffic: a.context?.traffic_context || null,
        cell: rp.geo?.cell_id || null,
        anomalies: (a.anomalies || []).map((x) => x.rule),
        ingestLagMs: num(rp.ingest_lag_ms),
      });
      v.driver = {
        ...v.driver,
        monitoring: drv.monitoring_quality || null,
        eyeClosureRatio: num(drv.eye_closure_ratio),
        coverage: num(drv.coverage_ratio),
        conditions: Object.keys(drv.conditions || {}),
      };
    }

    const pts = history.get(asset);
    const point = [t, num(d.speed_kmh), risk, SEV_CODE[severity] ?? 0];
    pts.push(point);
    if (pts.length > 1 && pts[pts.length - 2][0] > t) pts.sort((p, q) => p[0] - q[0]);
    while (pts.length && pts[0][0] < pts[pts.length - 1][0] - HISTORY_MS) pts.shift();
    (pending.points[asset] ||= []).push(point);

    delays.push([now, now - t]);
    while (delays.length && delays[0][0] < now - HISTORY_MS) delays.shift();

    for (const an of a.anomalies || []) {
      const id = `${eventId}|${an.rule}`;
      if (events.has(id)) continue;
      addEvent({
        id,
        kind: 'vehicle',
        type: an.rule,
        family: an.family || null,
        severity: an.severity || severity,
        intensity: num(an.intensity),
        asset,
        driverId: d.driver_id,
        t,
        lat: num(d.location?.latitude),
        lon: num(d.location?.longitude),
        speed: num(d.speed_kmh),
        attribution: a.risk_attribution || null,
        riskScore: risk,
        values: an.values || {},
        thresholds: an.thresholds || {},
        driverConditions: Object.keys(drv.conditions || {}),
        traffic: a.context?.traffic_context || null,
        sourceEventId: eventId,
        mode: d.data_mode || 'LIVE',
      });
    }
  }

  function onDriverRisk(d, now) {
    const asset = d.asset_id;
    if (!asset || !d.condition) return;
    const key = `${asset}|${d.condition}`;
    const t = timeOf(d.timestamp);
    const since = timeOf(d.since) ?? t;
    const v = vehicleFor(asset, now);
    if (d.status === 'CLEARED') {
      const id = driverOpen.get(key);
      if (id && events.has(id)) {
        const ev = events.get(id);
        ev.active = false;
        ev.endedAt = t;
        ev.durationS = num(d.duration_s) ?? ev.durationS;
        pending.events.add(id);
      }
      driverOpen.delete(key);
      v.conditions = v.conditions.filter((c) => c !== d.condition);
    } else {
      let id = driverOpen.get(key);
      if (!id || !events.has(id)) {
        id = `drv|${key}|${since}`;
        driverOpen.set(key, id);
        addEvent({
          id,
          kind: 'driver',
          type: d.condition,
          severity: DRIVER_SEVERITY[d.condition] || 'MEDIUM',
          asset,
          driverId: d.driver_id,
          t: since,
          lat: num(d.location?.latitude),
          lon: num(d.location?.longitude),
          speed: num(d.speed_kmh),
          active: true,
          durationS: num(d.duration_s),
          reasons: d.detail?.reasons || [],
          detail: d.detail || {},
          monitoring: d.monitoring_quality,
          eyeClosureRatio: num(d.eye_closure_ratio),
          concurrent: d.concurrent_vehicle_anomalies || [],
        });
      } else {
        const ev = events.get(id);
        ev.durationS = num(d.duration_s) ?? ev.durationS;
        if (d.detail) {
          ev.detail = d.detail;
          ev.reasons = d.detail.reasons || ev.reasons;
        }
        pending.events.add(id);
      }
      if (!v.conditions.includes(d.condition)) v.conditions = [...v.conditions, d.condition];
    }
    pending.vehicles.add(asset);
  }

  function onEpisode(d) {
    if (!d.episode_id) return;
    episodes.set(d.episode_id, {
      id: d.episode_id,
      status: d.status,
      severity: d.severity,
      evidenceLevel: d.evidence_level,
      riskScore: num(d.risk_score),
      family: d.anomaly_family,
      types: d.anomaly_types || [],
      attribution: d.risk_attribution,
      affected: num(d.unique_affected_vehicles),
      observed: num(d.total_observed_vehicles),
      ratio: num(d.affected_ratio),
      assets: d.contributing_assets || [],
      lat: num(d.location?.latitude),
      lon: num(d.location?.longitude),
      cell: d.geo_cell_id,
      explanation: d.explanation,
      first: timeOf(d.first_detected_at),
      last: timeOf(d.last_detected_at),
      updated: timeOf(d.processed_at) ?? Date.now(),
      windowS: num(d.window_seconds),
      thresholds: d.thresholds || {},
      propagation: d.propagation || null,
      fingerprint: d.fingerprint || null,
      confidence: d.confidence || null,
      trajectory: d.trajectory || null,
      counterfactual: d.counterfactual || null,
      memory: d.memory || null,
      evidence: (d.evidence || []).slice(-12).map((e) => ({
        asset: e.asset_id,
        at: timeOf(e.observed_at),
        rules: (e.triggered_rules || []).map((r) => ({ rule: r.rule, severity: r.severity, values: r.values, thresholds: r.thresholds })),
        attribution: e.risk_attribution,
        driverConditions: e.driver_conditions || [],
        vehicleRisk: num(e.vehicle_risk_score),
      })),
    });
    pending.episodes.add(d.episode_id);
    if (episodes.size > 300) {
      const old = [...episodes.values()].sort((a, b) => a.updated - b.updated);
      for (const e of old.slice(0, episodes.size - 300)) episodes.delete(e.id);
    }
  }

  function onAdvisory(d) {
    const id = d.advisory_id || `${d.asset_id}|${d.episode_id}|${d.issued_at}`;
    if (advisories.has(id)) return;
    advisories.set(id, {
      id,
      asset: d.asset_id,
      episodeId: d.episode_id,
      t: timeOf(d.issued_at) ?? timeOf(d.timestamp) ?? Date.now(),
      distanceM: num(d.distance_m),
      etaS: num(d.eta_seconds),
      closingM: num(d.closing_m),
      relBearing: num(d.relative_bearing_deg),
      speed: num(d.vehicle?.speed_kmh),
      lat: num(d.vehicle?.location?.latitude),
      lon: num(d.vehicle?.location?.longitude),
      hazardTypes: d.hazard?.anomaly_types || [],
      hazardSeverity: d.hazard?.severity,
      explanation: d.hazard?.explanation,
      priority: d.priority || 'STANDARD',
      recommendedAction: d.recommended_action || null,
      warningLeadTimeS: num(d.warning_lead_time_s) ?? num(d.eta_seconds),
      exposure: d.exposure || null,
      explanationMessage: d.explanation_message || null,
      relevanceFactors: d.relevance_factors || null,
    });
    pending.advisories.add(id);
    trim(advisories, MAX_ADVISORIES);
  }

  function onDlq(d, now) {
    const id = d.id || `${now}|${dlq.size}`;
    if (dlq.has(id)) return;
    dlq.set(id, {
      id,
      stage: d.processing_stage,
      errorType: d.error_type,
      error: d.error_description,
      t: timeOf(d.failure_timestamp) ?? now,
      retries: d.retry_count,
      source: d.source,
      asset: d.original_payload?.asset_id || null,
    });
    pending.dlq.add(id);
    trim(dlq, MAX_DLQ);
  }

  function addEvent(ev) {
    events.set(ev.id, ev);
    pending.events.add(ev.id);
    trim(events, MAX_EVENTS);
  }

  function trim(map, max) {
    while (map.size > max) map.delete(map.keys().next().value);
  }

  function feed() {
    const now = nowFn();
    const perTopic = {};
    for (const [name, s] of Object.entries(topics)) {
      while (s.arrivals.length && s.arrivals[0] < now - RATE_WINDOW_MS) s.arrivals.shift();
      perTopic[name] = { count: s.count, last: s.last, rate: s.arrivals.length / (RATE_WINDOW_MS / 1000) };
    }
    const recent = delays.filter(([r]) => r >= now - 60_000).map(([, ms]) => ms).sort((a, b) => a - b);
    const pct = (p) => (recent.length ? recent[Math.min(recent.length - 1, Math.floor(p * recent.length))] : null);
    const buckets = new Map();
    for (const [r, ms] of delays) {
      const b = Math.floor(r / 30000) * 30000;
      if (!buckets.has(b)) buckets.set(b, []);
      buckets.get(b).push(ms);
    }
    const delayTrend = [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([b, arr]) => {
        arr.sort((x, y) => x - y);
        return [b, arr[Math.floor(arr.length / 2)], arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))]];
      });
    return {
      now,
      topics: perTopic,
      sources: { webhook: { ...sources.webhook }, kafka: { ...sources.kafka }, simulation: { ...sources.simulation } },
      delayP50: pct(0.5),
      delayP95: pct(0.95),
      delayTrend,
      rejected,
      duplicates,
      trace: lastTrace,
      mobilityImpact: (() => {
        const epList = [...episodes.values()];
        const elev = epList.filter((e) => e.status === 'ELEVATED');
        const leads = [...advisories.values()].map((a) => a.warningLeadTimeS ?? a.etaS).filter((x) => x != null).sort((a, b) => a - b);
        const contributors = new Set(elev.flatMap((e) => e.assets || []));
        return {
          elevatedEpisodes: elev.length,
          watchEpisodes: epList.filter((e) => e.status === 'WATCH').length,
          staleEpisodes: epList.filter((e) => e.status === 'STALE').length,
          advisoriesIssued: advisories.size,
          medianWarningLeadTimeS: leads.length ? leads[Math.floor(leads.length / 2)] : null,
          totalContributingVehicles: contributors.size,
          note: 'Console advisory count reflects dashboard visibility only, not physical in-cab delivery.',
        };
      })(),
    };
  }

  function setKafkaState(state, error = null) {
    sources.kafka.state = state;
    sources.kafka.error = error;
  }

  function snapshot() {
    return {
      type: 'snapshot',
      vehicles: [...vehicles.values()],
      history: Object.fromEntries(history),
      events: [...events.values()],
      episodes: [...episodes.values()],
      advisories: [...advisories.values()],
      dlq: [...dlq.values()],
      feed: feed(),
    };
  }

  function takeDelta() {
    const p = pending;
    pending = emptyDelta();
    return {
      type: 'update',
      vehicles: [...p.vehicles].map((id) => vehicles.get(id)).filter(Boolean),
      points: p.points,
      events: [...p.events].map((id) => events.get(id)).filter(Boolean),
      episodes: [...p.episodes].map((id) => episodes.get(id)).filter(Boolean),
      advisories: [...p.advisories].map((id) => advisories.get(id)).filter(Boolean),
      dlq: [...p.dlq].map((id) => dlq.get(id)).filter(Boolean),
      feed: feed(),
    };
  }

  function exportState() {
    return {
      version: 1,
      savedAt: nowFn(),
      vehicles: [...vehicles.entries()],
      history: [...history.entries()],
      events: [...events.entries()],
      driverOpen: [...driverOpen.entries()],
      episodes: [...episodes.entries()],
      advisories: [...advisories.entries()],
      dlq: [...dlq.entries()],
      seenIds: [...seenIds.entries()],
    };
  }

  function importState(saved) {
    if (!saved || saved.version !== 1) return false;
    for (const [k, v] of saved.vehicles || []) if (!vehicles.has(k)) vehicles.set(k, v);
    for (const [k, v] of saved.history || []) if (!history.has(k)) history.set(k, v);
    for (const [k, v] of saved.events || []) if (!events.has(k)) events.set(k, v);
    for (const [k, v] of saved.driverOpen || []) if (!driverOpen.has(k)) driverOpen.set(k, v);
    for (const [k, v] of saved.episodes || []) if (!episodes.has(k)) episodes.set(k, v);
    for (const [k, v] of saved.advisories || []) if (!advisories.has(k)) advisories.set(k, v);
    for (const [k, v] of saved.dlq || []) if (!dlq.has(k)) dlq.set(k, v);
    for (const [k, v] of saved.seenIds || []) if (!seenIds.has(k)) seenIds.set(k, v);
    return true;
  }

  return { ingest, snapshot, takeDelta, setKafkaState, exportState, importState };
}
