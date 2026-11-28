import type { ReactNode } from 'react';
import { severityLabel, severityTone } from '../lib/format';
import type { Severity } from '../lib/types';

export type Tone = 'ok' | 'low' | 'med' | 'high';
export const TONE_COLOR: Record<Tone, string> = { ok: 'var(--st-ok)', low: 'var(--st-low)', med: 'var(--st-med)', high: 'var(--st-high)' };

/** Severity shapes: circle, triangle, diamond, octagon — never colour alone. */
export function SeverityIcon({ severity, size = 10 }: { severity: Severity | string | undefined; size?: number }) {
  const tone = severityTone(severity);
  const fill = TONE_COLOR[tone];
  const s = size;
  if (tone === 'high') {
    const a = s * 0.29;
    const pts = [
      [a, 0],
      [s - a, 0],
      [s, a],
      [s, s - a],
      [s - a, s],
      [a, s],
      [0, s - a],
      [0, a],
    ]
      .map((p) => p.join(','))
      .join(' ');
    return (
      <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden="true">
        <polygon points={pts} fill={fill} />
      </svg>
    );
  }
  if (tone === 'med')
    return (
      <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden="true">
        <polygon points={`${s / 2},0 ${s},${s / 2} ${s / 2},${s} 0,${s / 2}`} fill={fill} />
      </svg>
    );
  if (tone === 'low')
    return (
      <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden="true">
        <polygon points={`${s / 2},0.5 ${s},${s - 0.5} 0,${s - 0.5}`} fill={fill} />
      </svg>
    );
  return (
    <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden="true">
      <circle cx={s / 2} cy={s / 2} r={s / 2 - 0.5} fill={fill} />
    </svg>
  );
}

export function Sev({ severity, label }: { severity: Severity | string | undefined; label?: string }) {
  return (
    <span className="chip" data-tone={severityTone(severity)}>
      <SeverityIcon severity={severity} />
      {label ?? severityLabel(severity)}
    </span>
  );
}

export function Chip({ tone, children, lg = false }: { tone?: Tone | 'accent' | 'blue' | 'violet'; children: ReactNode; lg?: boolean }) {
  return (
    <span className={lg ? 'chip lg' : 'chip'} data-tone={tone}>
      {children}
    </span>
  );
}

export function IdTag({ id }: { id: string }) {
  return <span className="id-tag">{id.replace('_', '-')}</span>;
}

export function Card({
  title,
  sub,
  right,
  children,
  flush = false,
  className = '',
  style,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <section className={`card ${className}`} style={style}>
      {title != null && (
        <header className="card-head">
          <h2>{title}</h2>
          {sub ? <span className="sub">{sub}</span> : null}
          {right ? <div className="right">{right}</div> : null}
        </header>
      )}
      <div className={flush ? 'card-body flush' : 'card-body'}>{children}</div>
    </section>
  );
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tooltip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const left = Math.min(x + 14, window.innerWidth - 296);
  const top = y + 16 > window.innerHeight - 150 ? y - 130 : y + 16;
  return (
    <div className="tip" style={{ left, top }} role="status">
      {children}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children ? <span>{children}</span> : null}
    </div>
  );
}

/** KPI card with the striped mini-bar strip from the reference design. */
export function Kpi({
  icon,
  label,
  value,
  unit,
  delta,
  foot,
  bars,
  color,
  onClick,
}: {
  icon: string;
  label: string;
  value: ReactNode;
  unit?: string;
  delta?: { text: string; dir: 'good' | 'bad' | 'flat' } | null;
  foot?: ReactNode;
  bars?: number[];
  color: string;
  onClick?: () => void;
}) {
  const max = Math.max(1, ...(bars || [0]));
  return (
    <section className="card kpi" onClick={onClick} style={{ cursor: onClick ? 'pointer' : undefined }}>
      <div className="kpi-top">
        <Icon name={icon} size={16} />
        {label}
      </div>
      <div className="kpi-value">
        <b>{value}</b>
        {unit ? <span className="unit">{unit}</span> : null}
        {delta ? (
          <span className="delta" data-dir={delta.dir}>
            {delta.text}
          </span>
        ) : null}
      </div>
      {bars && (
        <div className="stripes" style={{ color }} aria-hidden="true">
          {bars.map((b, i) => (
            <i key={i} style={{ height: `${Math.max(12, (b / max) * 100)}%`, opacity: b ? 0.35 + 0.65 * (i / bars.length) : 0.15 }} />
          ))}
        </div>
      )}
      <div className="kpi-foot">{foot}</div>
    </section>
  );
}

/** Progress row with a knob, like the reference's "shipment by country". */
export function ProgressRow({ name, value, pct, color, onClick }: { name: ReactNode; value: ReactNode; pct: number; color: string; onClick?: () => void }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <button type="button" className="prog-row" onClick={onClick}>
      <span className="name">{name}</span>
      <span className="val">{value}</span>
      <span className="track" style={{ color }} aria-hidden="true">
        <i style={{ width: `${p}%`, background: `linear-gradient(90deg, color-mix(in srgb, ${color} 35%, white), ${color})` }} />
        <b style={{ left: `${p}%` }} />
      </span>
    </button>
  );
}

export function ScoreRing({ value, size = 44, color }: { value: number; size?: number; color?: string }) {
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const col = color || (value >= 80 ? 'var(--st-ok)' : value >= 60 ? 'var(--accent)' : 'var(--st-high)');
  return (
    <span className="score-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line-2)" strokeWidth={4} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={col}
          strokeWidth={4}
          strokeLinecap="round"
          strokeDasharray={`${(c * Math.max(0, Math.min(100, value))) / 100} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span>{Math.round(value)}</span>
    </span>
  );
}

/** Half-dial gauge with tick marks, as in the reference's battery / load cards. */
export function Arc({ value, color, height = 54 }: { value: number; color: string; height?: number }) {
  const W = 200;
  const H = 70;
  const cx = W / 2;
  const cy = H + 30;
  const r = 92;
  const p = Math.max(0, Math.min(100, value)) / 100;
  const a0 = Math.PI * 1.18;
  const a1 = Math.PI * 1.82;
  const at = (f: number) => {
    const a = a0 + (a1 - a0) * f;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const [sx, sy] = at(0);
  const [ex, ey] = at(1);
  const [px, py] = at(p);
  const ticks = Array.from({ length: 21 }, (_, i) => i / 20);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height }} aria-hidden="true" preserveAspectRatio="xMidYMax meet">
      {ticks.map((f) => {
        const a = a0 + (a1 - a0) * f;
        const r1 = r + 6;
        const r2 = r + 11;
        return <line key={f} x1={cx + r1 * Math.cos(a)} y1={cy + r1 * Math.sin(a)} x2={cx + r2 * Math.cos(a)} y2={cy + r2 * Math.sin(a)} stroke="var(--line)" strokeWidth={1.5} />;
      })}
      <path d={`M${sx},${sy} A${r},${r} 0 0 1 ${ex},${ey}`} fill="none" stroke="var(--line-2)" strokeWidth={5} strokeLinecap="round" />
      <path d={`M${sx},${sy} A${r},${r} 0 0 1 ${px},${py}`} fill="none" stroke={color} strokeWidth={5} strokeLinecap="round" />
      <circle cx={px} cy={py} r={6} fill="#fff" stroke={color} strokeWidth={3} />
    </svg>
  );
}

/** "Status performance overview" style split bar. */
export function SegBar({ parts }: { parts: { label: string; value: number; color: string }[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div className="segbar">
      {(shown.length ? shown : parts.slice(0, 1)).map((p) => (
        <div key={p.label} style={{ flex: Math.max(p.value / total, 0.12) }}>
          <b>{Math.round((p.value / total) * 100)}%</b>
          <i style={{ background: p.color, opacity: p.value ? 1 : 0.25 }} />
          <span>
            {p.label} · {p.value}
          </span>
        </div>
      ))}
    </div>
  );
}

export function Meter({ value, color }: { value: number; color: string }) {
  return (
    <span className="meter" aria-hidden="true">
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color }} />
    </span>
  );
}

const paths: Record<string, ReactNode> = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </>
  ),
  map: (
    <>
      <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z" />
      <path d="M9 4v14M15 6v14" />
    </>
  ),
  truck: (
    <>
      <rect x="2" y="7" width="12" height="9" rx="1.5" />
      <path d="M14 10h4l3 3v3h-7" />
      <circle cx="6.5" cy="18" r="1.8" />
      <circle cx="17" cy="18" r="1.8" />
    </>
  ),
  driver: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </>
  ),
  route: (
    <>
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="5" r="2" />
      <path d="M8 19h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3 2.5 20h19L12 3Z" />
      <path d="M12 10v4M12 17v.5" />
    </>
  ),
  risk: (
    <>
      <path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  relay: (
    <>
      <path d="M5 12a7 7 0 0 1 14 0" />
      <path d="M8.5 12a3.5 3.5 0 0 1 7 0" />
      <path d="M12 12v9" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </>
  ),
  system: (
    <>
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
      <path d="M7 7h.01M7 17h.01" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>
  ),
  spark: (
    <>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />
    </>
  ),
  left: <path d="M15 5 8 12l7 7" />,
  right: <path d="M9 5l7 7-7 7" />,
  down: <path d="M5 9l7 7 7-7" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  download: (
    <>
      <path d="M12 4v11M7 10l5 5 5-5" />
      <path d="M4 20h16" />
    </>
  ),
  print: (
    <>
      <path d="M7 9V3h10v6" />
      <rect x="3" y="9" width="18" height="8" rx="2" />
      <path d="M7 14h10v7H7z" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  phone: (
    <>
      <rect x="7" y="2" width="10" height="20" rx="2" />
      <path d="M11 18h2" />
    </>
  ),
  belt: (
    <>
      <path d="M6 3l12 18M4 13h16" />
    </>
  ),
  gauge: (
    <>
      <path d="M4 18a8 8 0 1 1 16 0" />
      <path d="M12 18l4-6" />
    </>
  ),
  brake: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z" />
    </>
  ),
  dots: (
    <>
      <circle cx="12" cy="5" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="12" cy="19" r="1" />
    </>
  ),
  play: <path d="M7 4v16l13-8L7 4Z" />,
  pause: <path d="M8 4v16M16 4v16" />,
  ask: (
    <>
      <path d="M4 5h16v11H9l-5 4V5Z" />
      <path d="M9 10h6" />
    </>
  ),
  check: <path d="M5 12l5 5 9-10" />,
};

export function Icon({ name, size = 18, stroke = 1.8 }: { name: string; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

/** Side view of a white semi-truck, drawn for the vehicle card. */
export function TruckArt({ width = 200 }: { width?: number }) {
  return (
    <svg width={width} viewBox="0 0 220 120" aria-hidden="true">
      <defs>
        <linearGradient id="cab" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#dfe3ea" />
        </linearGradient>
        <linearGradient id="glass" x1="0" x2="1">
          <stop offset="0" stopColor="#3b4758" />
          <stop offset="1" stopColor="#77869a" />
        </linearGradient>
      </defs>
      <ellipse cx="120" cy="108" rx="96" ry="6" fill="#000" opacity="0.08" />
      <rect x="10" y="48" width="96" height="50" rx="4" fill="url(#cab)" stroke="#cfd5de" />
      <path d="M106 98V30c0-8 6-14 14-14h34c10 0 18 5 23 14l20 34c2 4 3 8 3 12v22Z" fill="url(#cab)" stroke="#cfd5de" />
      <path d="M150 24h12c7 0 13 4 16 10l13 24h-41Z" fill="url(#glass)" />
      <rect x="120" y="26" width="24" height="26" rx="3" fill="url(#glass)" opacity="0.85" />
      <rect x="196" y="70" width="8" height="12" rx="2" fill="#f5a524" />
      <rect x="112" y="80" width="88" height="6" rx="2" fill="#c7ced8" />
      <path d="M118 60h26" stroke="#cfd5de" strokeWidth="2" />
      {[44, 76, 150, 182].map((x) => (
        <g key={x}>
          <circle cx={x} cy="98" r="13" fill="#1f2937" />
          <circle cx={x} cy="98" r="6" fill="#9aa3af" />
        </g>
      ))}
    </svg>
  );
}
