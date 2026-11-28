import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { isOnline, severityTone } from '../lib/format';
import type { Episode, Vehicle } from '../lib/types';

const EPISODE_COLOR: Record<string, string> = { ELEVATED: '#e5484d', WATCH: '#f5a524', STALE: '#8a919c' };
const TRUCK_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="12" height="9" rx="1.5"/><path d="M14 10h4l3 3v3h-7"/><circle cx="6.5" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/></svg>';

export interface HotspotMark {
  key: string;
  lat: number;
  lon: number;
  weight: number;
  label: string;
}

/** Live positions with route trails, hazard areas and optional hotspot heat. */
export function LiveMap({
  vehicles,
  episodes = [],
  hotspotMarks = [],
  trails = {},
  now,
  selected,
  onSelect,
  popup,
  focus,
  labels = false,
  zoomControl = true,
}: {
  vehicles: Vehicle[];
  episodes?: Episode[];
  hotspotMarks?: HotspotMark[];
  trails?: Record<string, [number, number][]>;
  now: number;
  selected?: string | null;
  onSelect?: (id: string) => void;
  /** HTML for the floating card attached to the selected truck */
  popup?: string | null;
  focus?: [number, number] | null;
  labels?: boolean;
  zoomControl?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const markers = useRef(new Map<string, L.Marker & { _html?: string }>());
  const circles = useRef(new Map<string, L.Circle>());
  const heat = useRef(new Map<string, L.CircleMarker>());
  const lines = useRef(new Map<string, L.Polyline>());
  const fitted = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl, attributionControl: true }).setView([12.95, 77.6], 10);
    if (zoomControl) m.zoomControl.setPosition('bottomright');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
      markers.current.clear();
      circles.current.clear();
      heat.current.clear();
      lines.current.clear();
      fitted.current = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // trails
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const keep = new Set(Object.keys(trails));
    for (const [id, pts] of Object.entries(trails)) {
      const sel = id === selected;
      const style = { color: sel ? '#f5a524' : '#6b7280', weight: sel ? 4 : 2.5, opacity: sel ? 0.95 : 0.45, lineCap: 'round' as const, lineJoin: 'round' as const };
      const ln = lines.current.get(id);
      if (ln) {
        ln.setLatLngs(pts);
        ln.setStyle(style);
        if (sel) ln.bringToFront();
      } else lines.current.set(id, L.polyline(pts, style).addTo(m));
    }
    for (const [id, ln] of lines.current)
      if (!keep.has(id)) {
        ln.remove();
        lines.current.delete(id);
      }
  }, [trails, selected]);

  // vehicles
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const live = new Set<string>();
    for (const v of vehicles) {
      if (v.lat == null || v.lon == null) continue;
      live.add(v.id);
      const tone = severityTone(v.severity);
      const sel = v.id === selected;
      const off = !isOnline(v, now);
      const html = `<div class="vm" data-tone="${tone}" data-sel="${sel}" data-off="${off}"><div class="dotv">${TRUCK_SVG}</div>${
        labels || sel ? `<span class="lbl">${v.id.replace('_', '-')}</span>` : ''
      }</div>`;
      let mk = markers.current.get(v.id);
      if (mk) {
        mk.setLatLng([v.lat, v.lon]);
        if (mk._html !== html) {
          mk.setIcon(L.divIcon({ html, className: '', iconSize: [0, 0] }));
          mk._html = html;
        }
      } else {
        mk = L.marker([v.lat, v.lon], { icon: L.divIcon({ html, className: '', iconSize: [0, 0] }), title: v.id, keyboard: true }) as L.Marker & { _html?: string };
        mk._html = html;
        mk.on('click', () => onSelectRef.current?.(v.id));
        mk.addTo(m);
        markers.current.set(v.id, mk);
      }
      mk.setZIndexOffset(sel ? 1000 : tone === 'high' ? 500 : 0);
      if (sel && popup) {
        const tt = mk.getTooltip();
        if (tt) tt.setContent(popup);
        else mk.bindTooltip(popup, { permanent: true, direction: 'left', offset: [-26, 0], className: 'rp-tip', interactive: false }).openTooltip();
      } else if (mk.getTooltip()) mk.unbindTooltip();
    }
    for (const [id, mk] of markers.current)
      if (!live.has(id)) {
        mk.remove();
        markers.current.delete(id);
      }
    if (!fitted.current && live.size) {
      const pts = vehicles.filter((v) => v.lat != null && v.lon != null).map((v) => [v.lat!, v.lon!] as [number, number]);
      if (pts.length === 1) m.setView(pts[0], 13);
      else m.fitBounds(L.latLngBounds(pts).pad(0.35));
      fitted.current = true;
    }
  }, [vehicles, selected, now, popup, labels]);

  // hazard areas
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const keep = new Set<string>();
    for (const e of episodes) {
      if (e.lat == null || e.lon == null || e.status === 'STALE') continue;
      keep.add(e.id);
      const color = EPISODE_COLOR[e.status] || '#8a919c';
      const c = circles.current.get(e.id);
      if (c) c.setStyle({ color, fillColor: color });
      else {
        const circle = L.circle([e.lat, e.lon], { radius: 450, color, weight: 1.5, fillColor: color, fillOpacity: 0.12, dashArray: e.status === 'WATCH' ? '4 4' : undefined }).addTo(m);
        circle.bindTooltip(`Suspected hazard area · ${e.status === 'ELEVATED' ? 'confirmed' : 'watching'}`);
        circles.current.set(e.id, circle);
      }
    }
    for (const [id, c] of circles.current)
      if (!keep.has(id)) {
        c.remove();
        circles.current.delete(id);
      }
  }, [episodes]);

  // hotspots
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const keep = new Set(hotspotMarks.map((h) => h.key));
    const maxW = Math.max(1, ...hotspotMarks.map((h) => h.weight));
    for (const h of hotspotMarks) {
      const r = 8 + 22 * (h.weight / maxW);
      const c = heat.current.get(h.key);
      if (c) c.setRadius(r);
      else {
        const cm = L.circleMarker([h.lat, h.lon], { radius: r, color: '#ef6f97', weight: 1, fillColor: '#ef6f97', fillOpacity: 0.28 }).addTo(m);
        cm.bindTooltip(h.label);
        heat.current.set(h.key, cm);
      }
    }
    for (const [k, c] of heat.current)
      if (!keep.has(k)) {
        c.remove();
        heat.current.delete(k);
      }
  }, [hotspotMarks]);

  useEffect(() => {
    if (focus && map.current) map.current.setView(focus, Math.max(map.current.getZoom(), 13), { animate: true });
  }, [focus?.[0], focus?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className="map" aria-label="Map of live vehicle positions" />;
}
