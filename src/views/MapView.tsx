import { useMemo, useState } from 'react';
import { Sparkline } from '../components/charts';
import { LiveMap } from '../components/LiveMap';
import { Arc, Chip, Icon, SegBar, TruckArt } from '../components/ui';
import { activeEpisodes, sortedVehicles } from '../lib/derive';
import { ago, compass, eventName, isOnline, kmh, severityTone } from '../lib/format';
import { attention, groupEvents, haversine, hotspots, MIN, perMinute, safetyScore, trips } from '../lib/intel';
import { useLive } from '../lib/live';
import { go } from '../lib/nav';

type Layer = 'trails' | 'hazards' | 'hotspots' | 'labels';

export function MapView({ now, id }: { now: number; id?: string }) {
  const s = useLive();
  const vehicles = sortedVehicles(s);
  const [layers, setLayers] = useState<Record<Layer, boolean>>({ trails: true, hazards: true, hotspots: false, labels: true });
  const current = (id && s.vehicles[id]) || vehicles[0];
  const idx = current ? vehicles.findIndex((v) => v.id === current.id) : -1;
  const step = (d: number) => vehicles.length && go('map', vehicles[(idx + d + vehicles.length) % vehicles.length].id);

  const trails = useMemo(() => {
    if (!layers.trails) return {};
    const out: Record<string, [number, number][]> = {};
    for (const [vid, buf] of Object.entries(s.tele)) {
      const pts = buf.filter((x) => x.lat != null && x.t >= now - 20 * MIN).map((x) => [x.lat!, x.lon!] as [number, number]);
      if (pts.length > 1) out[vid] = pts;
    }
    return out;
  }, [s.tele, layers.trails, now]);
  const hazards = layers.hazards ? activeEpisodes(s, now) : [];
  const heat = useMemo(
    () => (layers.hotspots ? hotspots(s).slice(0, 25).map((h) => ({ key: h.key, lat: h.lat, lon: h.lon, weight: h.rank, label: `${h.events} events · ${h.vehicles.length} trucks` })) : []),
    [s, layers.hotspots],
  );

  const sc = current ? safetyScore(current.id, s, now) : null;
  const att = current ? attention(current.id, s, now) : null;
  const trip = current ? trips(s, now).find((t) => t.asset === current.id && t.id === current.tripId) : undefined;
  const latest = current ? s.events.filter((e) => e.asset === current.id).sort((a, b) => b.t - a.t)[0] : undefined;
  const nearest = current && current.lat != null
    ? activeEpisodes(s, now)
        .filter((e) => e.lat != null)
        .map((e) => ({ e, d: haversine([current.lat!, current.lon!], [e.lat!, e.lon!]) }))
        .sort((a, b) => a.d - b.d)[0]
    : undefined;
  const online = current ? isOnline(current, now) : false;
  const status = !online ? 'Offline' : (current?.speed ?? 0) >= 5 ? 'Moving' : 'Stopped';

  const popup = current
    ? `<div class="pop"><div class="pop-head"><b>${current.id.replace('_', '-')}</b><small>Driver ${current.driverId ?? '—'} · ${kmh(current.speed)} km/h ${compass(current.heading)}</small></div>
       <div class="pop-row"><b>Latest</b> · ${latest ? `${eventName(latest.type)}, ${ago(latest.t, now)}` : 'no events yet'}</div>
       <div class="pop-row"><b>Nearest hazard</b> · ${nearest ? `${nearest.d < 1000 ? `${Math.round(nearest.d)} m` : `${(nearest.d / 1000).toFixed(1)} km`} (${nearest.e.status === 'ELEVATED' ? 'confirmed' : 'watching'})` : 'none active'}</div></div>`
    : null;

  const fleetTone = { ok: 0, low: 0, med: 0, high: 0 } as Record<string, number>;
  for (const v of vehicles) fleetTone[severityTone(v.severity)] += 1;
  const minuteEvents = perMinute(s.events, now, 20).map((x) => x.n);

  const toggle = (k: Layer) => setLayers((l) => ({ ...l, [k]: !l[k] }));
  return (
    <div className="mapstage">
      <LiveMap
        vehicles={vehicles}
        episodes={hazards}
        hotspotMarks={heat}
        trails={trails}
        now={now}
        selected={current?.id}
        onSelect={(v) => go('map', v)}
        popup={popup}
        labels={layers.labels}
        focus={current?.lat != null ? [current.lat, current.lon!] : null}
      />
      <div className="float-tools" role="group" aria-label="Map layers">
        {(
          [
            ['trails', 'route', 'Routes'],
            ['hazards', 'risk', 'Hazards'],
            ['hotspots', 'spark', 'Hotspots'],
            ['labels', 'truck', 'Labels'],
          ] as [Layer, string, string][]
        ).map(([k, icon, label]) => (
          <button key={k} type="button" aria-pressed={layers[k]} onClick={() => toggle(k)}>
            <Icon name={icon} size={15} />
            {label}
          </button>
        ))}
      </div>

      {current && sc && att && (
        <div className="tray">
          <section className="card veh-card">
            <div className="veh-card-head">
              <span className="veh-id">{current.id.replace('_', '-')}</span>
              <Chip tone={status === 'Moving' ? 'accent' : status === 'Stopped' ? 'blue' : undefined} lg>
                {status}
              </Chip>
              <div className="arrows">
                <button type="button" aria-label="Previous truck" onClick={() => step(-1)}>
                  <Icon name="left" size={15} />
                </button>
                <button type="button" aria-label="Next truck" onClick={() => step(1)}>
                  <Icon name="right" size={15} />
                </button>
              </div>
            </div>
            <div className="facts">
              <div>
                <span className="k">Driver</span>
                <span className="v">{current.driverId ?? '—'}</span>
              </div>
              <div>
                <span className="k">Trip</span>
                <span className="v">{current.tripId ?? '—'}</span>
              </div>
              <div>
                <span className="k">Type</span>
                <span className="v">{(current.assetType ?? 'vehicle').replace(/_/g, ' ')}</span>
              </div>
              <div>
                <span className="k">Speed</span>
                <span className="v">
                  {kmh(current.speed)} km/h · {compass(current.heading)}
                </span>
              </div>
              <div>
                <span className="k">Trip so far</span>
                <span className="v">{trip ? `${trip.distanceKm.toFixed(1)} km · ${Math.round((trip.end - trip.start) / MIN)} min` : '—'}</span>
              </div>
              <div>
                <span className="k">Updated</span>
                <span className="v">{ago(current.lastSeen, now)}</span>
              </div>
            </div>
            <div className="truck-art">
              <TruckArt width={190} />
            </div>
          </section>

          <div className="tray-col">
            <div className="tray-2x2">
              <section className="card mini">
                <div className="k">
                  Safety score <small>{sc.confidence} confidence</small>
                </div>
                <div className="big">
                  {sc.score}
                  <small>/100</small>
                </div>
                <Arc value={sc.score} color={sc.score >= 80 ? 'var(--green)' : sc.score >= 60 ? 'var(--accent)' : 'var(--st-high)'} height={46} />
              </section>
              <section className="card mini">
                <div className="k">
                  Risk now <small>0–100</small>
                </div>
                <div className="big">
                  {Math.round(current.risk)}
                  <small>%</small>
                </div>
                <Arc value={current.risk} color={current.risk >= 40 ? 'var(--st-high)' : current.risk >= 15 ? 'var(--accent)' : 'var(--green)'} height={46} />
              </section>
              <button type="button" className="card mini" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => go('drivers', current.id)}>
                <span className="k">
                  Driver attention <Icon name="right" size={14} />
                </span>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{att.level}</span>
                <span className="muted" style={{ fontSize: 12 }}>
                  Eyes closed {att.recentEyesClosedShare == null ? '—' : `${Math.round(att.recentEyesClosedShare * 100)}%`} of last minute ·{' '}
                  {current.driver?.phone ? 'phone in hand' : 'no phone'} · belt {current.seatbelt === false ? 'off' : 'on'}
                </span>
              </button>
              <button type="button" className="card mini" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => go('trips', `${current.id}|${current.tripId}`)}>
                <span className="k">
                  Events this trip <Icon name="right" size={14} />
                </span>
                <span style={{ fontWeight: 600, fontSize: 15 }}>{trip ? trip.events.length : 0}</span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {trip && trip.events.length ? [...new Set(trip.events.map((e) => eventName(e.type)))].slice(0, 2).join(', ') : 'Clean so far'}
                </span>
              </button>
            </div>
          </div>

          <div className="tray-col">
            <div className="tray-2x2">
              <section className="card mini">
                <div className="k">Active vehicles</div>
                <div style={{ display: 'flex', alignItems: 'end', justifyContent: 'space-between' }}>
                  <span className="big">
                    {vehicles.filter((v) => isOnline(v, now)).length}
                    <small>/{vehicles.length}</small>
                  </span>
                  <span style={{ display: 'flex', gap: 2, alignItems: 'end', height: 26 }} aria-hidden="true">
                    {vehicles.map((v) => (
                      <i key={v.id} style={{ width: 3, borderRadius: 2, height: `${30 + Math.min(70, v.speed ?? 0)}%`, background: isOnline(v, now) ? 'var(--ink)' : 'var(--line)' }} />
                    ))}
                  </span>
                </div>
              </section>
              <section className="card mini">
                <div className="k">Events · 15 min</div>
                <div style={{ display: 'flex', alignItems: 'end', justifyContent: 'space-between' }}>
                  <span className="big">{groupEvents(s.events.filter((e) => e.t >= now - 15 * MIN)).length}</span>
                  <Sparkline values={minuteEvents} width={70} height={28} />
                </div>
              </section>
            </div>
            <section className="card mini">
              <div className="k">Fleet status overview</div>
              <SegBar
                parts={[
                  { label: 'Normal', value: fleetTone.ok, color: 'var(--st-ok)' },
                  { label: 'Low', value: fleetTone.low, color: 'var(--st-low)' },
                  { label: 'Medium', value: fleetTone.med, color: 'var(--st-med)' },
                  { label: 'High', value: fleetTone.high, color: 'var(--st-high)' },
                ]}
              />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
