import { useMemo, useRef, useState } from 'react';
import { clockTime } from '../lib/format';
import { Tooltip } from './ui';

/** Single-series time chart with a recessive grid, one y-axis and a hover crosshair. */
export function TimeChart({
  points,
  from,
  to,
  height = 160,
  yLabel,
  format = (v) => v.toFixed(0),
  yMin = 0,
  yMaxFloor = 1,
  color = 'var(--ink-2)',
  area = false,
  band,
  emptyText = 'No readings yet',
  gapMs = 15000,
}: {
  points: [number, number | null][];
  from: number;
  to: number;
  height?: number;
  yLabel: string;
  format?: (v: number) => string;
  yMin?: number;
  yMaxFloor?: number;
  color?: string;
  area?: boolean;
  /** optional second, lighter line (e.g. p95) drawn under the main one */
  band?: [number, number | null][];
  emptyText?: string;
  /** readings further apart than this are drawn as a break in the line */
  gapMs?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const W = 640;
  const H = height;
  const pad = { l: 38, r: 10, t: 10, b: 22 };
  const visible = useMemo(() => points.filter((p) => p[0] >= from && p[0] <= to && p[1] != null) as [number, number][], [points, from, to]);
  const bandVisible = useMemo(
    () => (band || []).filter((p) => p[0] >= from && p[0] <= to && p[1] != null) as [number, number][],
    [band, from, to],
  );
  const yMaxRaw = Math.max(yMaxFloor, ...visible.map((p) => p[1]), ...bandVisible.map((p) => p[1]));
  const yMax = niceCeil(yMaxRaw);
  const x = (t: number) => pad.l + ((t - from) / (to - from)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);
  const ticksY = [0, 0.5, 1].map((f) => yMin + f * (yMax - yMin));
  const ticksX = timeTicks(from, to, 4);

  const path = (pts: [number, number][]) => {
    let d = '';
    let prev: number | null = null;
    for (const [t, v] of pts) {
      const gap = prev != null && t - prev > gapMs; // break the line across gaps
      d += `${d && !gap ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
      prev = t;
    }
    return d;
  };

  function onMove(e: React.PointerEvent) {
    if (!ref.current || !visible.length) return;
    const r = ref.current.getBoundingClientRect();
    const t = from + ((e.clientX - r.left) / r.width * W - pad.l) / (W - pad.l - pad.r) * (to - from);
    let best = 0;
    for (let i = 1; i < visible.length; i++) if (Math.abs(visible[i][0] - t) < Math.abs(visible[best][0] - t)) best = i;
    setHover({ i: best, x: e.clientX, y: e.clientY });
  }

  const h = hover && visible[hover.i];
  return (
    <div className="chart" ref={ref} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }} role="img" aria-label={yLabel}>
        <g>
          {ticksY.map((v) => (
            <line key={v} className="gridline" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} />
          ))}
        </g>
        <g className="axis">
          {ticksY.map((v) => (
            <text key={v} x={pad.l - 6} y={y(v) + 4} textAnchor="end">
              {format(v)}
            </text>
          ))}
          {ticksX.map((t) => (
            <text key={t} x={x(t)} y={H - 4} textAnchor="middle">
              {clockTime(t, false)}
            </text>
          ))}
        </g>
        {bandVisible.length > 1 && <path d={path(bandVisible)} fill="none" stroke="var(--line)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {area && visible.length > 1 && (
          <path
            d={`${path(visible)}L${x(visible[visible.length - 1][0])},${y(yMin)}L${x(visible[0][0])},${y(yMin)}Z`}
            fill={color}
            opacity={0.08}
          />
        )}
        {visible.length > 1 && <path d={path(visible)} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />}
        {h && (
          <>
            <line x1={x(h[0])} x2={x(h[0])} y1={pad.t} y2={H - pad.b} stroke="var(--ink-3)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <circle cx={x(h[0])} cy={y(h[1])} r={4} fill={color} stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </>
        )}
      </svg>
      {!visible.length && (
        <div className="muted" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontSize: 13 }}>
          {emptyText}
        </div>
      )}
      {h && hover && (
        <Tooltip x={hover.x} y={hover.y}>
          <div className="tip-muted">{clockTime(h[0])}</div>
          <div>
            <b>{format(h[1])}</b> {yLabel}
          </div>
        </Tooltip>
      )}
    </div>
  );
}

export function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  const n = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  return n * p;
}

export function timeTicks(from: number, to: number, count: number): number[] {
  const span = to - from;
  const steps = [30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3];
  const step = steps.find((s) => span / s <= count) || steps[steps.length - 1];
  const out: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push(t);
  return out;
}
