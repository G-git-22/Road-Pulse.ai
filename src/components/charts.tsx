import { useRef, useState } from 'react';
import { clockTime } from '../lib/format';
import { niceCeil } from './TimeChart';
import { Tooltip } from './ui';

/** Vertical bars per time bucket. The latest bucket is hatched (still filling), like the reference chart. */
export function BarChart({
  data,
  height = 240,
  color = 'var(--pink)',
  label,
  format = (t) => clockTime(t, false),
}: {
  data: { t: number; n: number }[];
  height?: number;
  color?: string;
  label: string;
  format?: (t: number) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const W = 720;
  const H = height;
  const pad = { l: 30, r: 6, t: 10, b: 24 };
  const max = niceCeil(Math.max(4, ...data.map((d) => d.n)));
  const bw = (W - pad.l - pad.r) / Math.max(1, data.length);
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * max));
  const every = Math.ceil(data.length / 8);
  return (
    <div
      className="chart"
      ref={ref}
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        if (!ref.current) return;
        const r = ref.current.getBoundingClientRect();
        const i = Math.floor((((e.clientX - r.left) / r.width) * W - pad.l) / bw);
        if (i >= 0 && i < data.length) setHover({ i, x: e.clientX, y: e.clientY });
        else setHover(null);
      }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} style={{ height: H }} role="img" aria-label={label}>
        <defs>
          <pattern id="hatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
            <rect width="6" height="6" fill={color} opacity="0.25" />
            <line x1="0" y1="0" x2="0" y2="6" stroke={color} strokeWidth="3" />
          </pattern>
        </defs>
        {ticks.map((v) => (
          <g key={v}>
            <line className="gridline" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} />
            <text className="axis" x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--ink-3)">
              {v}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + i * bw + bw * 0.16;
          const w = bw * 0.68;
          const latest = i === data.length - 1;
          const top = y(d.n);
          return (
            <g key={d.t}>
              <rect x={x} y={pad.t} width={w} height={H - pad.t - pad.b} rx={6} fill="var(--card-2)" />
              {d.n > 0 && (
                <rect
                  x={x}
                  y={top}
                  width={w}
                  height={H - pad.b - top}
                  rx={6}
                  fill={latest ? 'url(#hatch)' : color}
                  opacity={hover && hover.i !== i ? 0.45 : latest ? 1 : 0.85}
                />
              )}
              {i % every === 0 && (
                <text x={x + w / 2} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--ink-3)">
                  {format(d.t)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover && data[hover.i] && (
        <Tooltip x={hover.x} y={hover.y}>
          <div className="muted">{format(data[hover.i].t)}{hover.i === data.length - 1 ? ' · still counting' : ''}</div>
          <div>
            <b>{data[hover.i].n}</b> {label}
          </div>
        </Tooltip>
      )}
    </div>
  );
}

/** Tiny inline trend line (no axes) for KPI corners. */
export function Sparkline({ values, color = 'var(--ink)', width = 90, height = 30 }: { values: number[]; color?: string; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${(i / (values.length - 1)) * width},${height - 2 - ((v - min) / (max - min || 1)) * (height - 4)}`).join('');
  return (
    <svg width={width} height={height} aria-hidden="true">
      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
