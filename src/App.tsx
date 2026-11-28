import { useEffect, useRef, useState } from 'react';
import { feedState } from './lib/derive';
import { ago } from './lib/format';
import { setMode, useClock, useLive } from './lib/live';
import { markRead, useLocal } from './lib/local';
import { go, parse, type Page } from './lib/nav';
import { ask, SUGGESTED, type Answer } from './lib/ask';
import { lifecycle } from './lib/intel';
import { Icon } from './components/ui';
import { useNotifications } from './lib/notes';
import { Dashboard } from './views/Dashboard';
import { MapView } from './views/MapView';
import { Fleet } from './views/Fleet';
import { Drivers } from './views/Drivers';
import { Trips } from './views/Trips';
import { Events } from './views/Events';
import { RoadRisk } from './views/RoadRisk';
import { Relay } from './views/Relay';
import { Analytics } from './views/Analytics';
import { System } from './views/System';

const TABS: { page: Page; label: string }[] = [
  { page: 'dashboard', label: 'Dashboard' },
  { page: 'map', label: 'Live map' },
  { page: 'fleet', label: 'Fleet' },
  { page: 'drivers', label: 'Drivers' },
  { page: 'trips', label: 'Trips' },
  { page: 'events', label: 'Safety events' },
  { page: 'risk', label: 'Road risk' },
  { page: 'relay', label: 'Safety Relay' },
  { page: 'analytics', label: 'Reports' },
  { page: 'system', label: 'System' },
];

export function App() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const s = useLive();
  const clock = useClock();
  const now = clock + s.skew;
  const activeDriver = s.events.some((e) => e.kind === 'driver' && e.active);
  const confirmed = Object.values(s.episodes).some((e) => ['Elevated', 'High'].includes(lifecycle(e, now)));

  useEffect(() => {
    const t = TABS.find((x) => x.page === route.page);
    document.title = `${t?.label ?? 'Dashboard'} · RoadPulse`;
    if (route.page !== 'events') window.scrollTo(0, 0);
  }, [route.page, route.id]);

  return (
    <div className="shell">
      <header className="topnav">
        <a className="logo" href="#/dashboard" aria-label="RoadPulse dashboard">
          <span className="logo-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round">
              <path d="M6 21 10.5 3h3L18 21" />
              <path d="M12 8v2.5M12 14v2.5" stroke="#f5a524" strokeLinecap="round" />
            </svg>
          </span>
          RoadPulse.
        </a>
        <nav className="tabs" aria-label="Main">
          {TABS.map((t) => (
            <button key={t.page} type="button" className="tab" aria-current={route.page === t.page ? 'page' : undefined} onClick={() => go(t.page)}>
              {t.label}
              {((t.page === 'drivers' && activeDriver) || (t.page === 'risk' && confirmed)) && <span className="dot" aria-label="needs attention" />}
            </button>
          ))}
        </nav>
        <div className="nav-right">
          <div className="seg" role="group" aria-label="Data source">
            <button type="button" aria-pressed={s.mode === 'live'} onClick={() => setMode('live')} title="Live data from the Condense pipeline">
              Live
            </button>
            <button type="button" aria-pressed={s.mode === 'sim'} onClick={() => setMode('sim')} title="Labelled synthetic scenarios">
              Simulation
            </button>
          </div>
          <LiveChip now={now} />
          <Notifications now={now} />
        </div>
      </header>
      {s.mode === 'sim' && (
        <div className="sim-banner" role="status">
          <b>SIMULATION</b> Synthetic scenario data (vehicles SIM_*), processed by the ROADPULSE stage code on this machine. It is kept apart from live Condense data.
          <button type="button" className="see-all" onClick={() => setMode('live')}>
            Back to live
          </button>
        </div>
      )}
      {route.page === 'map' ? (
        <MapView now={now} id={route.id} />
      ) : (
        <main className="page">
          {!s.hasSnapshot || !Object.keys(s.vehicles).length ? (
            <Waiting connected={s.connected} sim={s.mode === 'sim'} />
          ) : (
            <>
              {route.page === 'dashboard' && <Dashboard now={now} />}
              {route.page === 'fleet' && <Fleet now={now} id={route.id} />}
              {route.page === 'drivers' && <Drivers now={now} id={route.id} />}
              {route.page === 'trips' && <Trips now={now} id={route.id} />}
              {route.page === 'events' && <Events now={now} focus={route.id} />}
              {route.page === 'risk' && <RoadRisk now={now} id={route.id} />}
              {route.page === 'relay' && <Relay now={now} />}
              {route.page === 'analytics' && <Analytics now={now} />}
              {route.page === 'system' && <System now={now} />}
            </>
          )}
        </main>
      )}
      <Assistant now={now} />
    </div>
  );
}

function Waiting({ connected, sim }: { connected: boolean; sim: boolean }) {
  if (sim && connected)
    return (
      <section className="card" style={{ maxWidth: 760, margin: '40px auto' }}>
        <div className="empty" style={{ padding: 28 }}>
          <strong style={{ fontSize: 18 }}>No simulation running</strong>
          <span>Run a scenario from the pipeline folder. It streams in real time, through the real stage code, into this view only:</span>
          <code className="cmd">cd pipeline; .venv\Scripts\python scenarios.py --only B C H --post http://localhost:8787/api/sim/ingest</code>
          <span>B: one truck brakes (stays individual). C: four trucks brake at one spot (becomes collective). H: a sixth truck approaching gets a Safety Relay advisory.</span>
        </div>
      </section>
    );
  return (
    <section className="card" style={{ maxWidth: 720, margin: '40px auto' }}>
      <div className="empty" style={{ padding: 28 }}>
        <strong style={{ fontSize: 18 }}>{connected ? 'Waiting for the first truck to report' : 'The console server is not reachable'}</strong>
        <span>
          {connected
            ? 'Live data comes from the ROADPULSE pipeline on Condense. If nothing appears within a few seconds, check the System page: the Kafka password must be set in .env, or the Condense webhook must point at /api/condense/ingest.'
            : 'Start it with npm start in the project folder, then reload this page.'}
        </span>
      </div>
    </section>
  );
}

function LiveChip({ now }: { now: number }) {
  const s = useLive();
  const f = feedState(s, now);
  const rate = s.feed ? Object.values(s.feed.topics).reduce((a, t) => a + t.rate, 0) : 0;
  const text = f.state === 'live' ? (s.mode === 'sim' ? 'Simulating' : 'Live') : f.state === 'stale' ? 'Delayed' : f.state === 'waiting' ? 'Waiting' : s.connected ? 'No data' : 'Offline';
  return (
    <button type="button" className="live-chip" data-state={f.state} onClick={() => go('system')} title="Data feed status">
      <i aria-hidden="true" />
      {text}
      <small>{f.state === 'live' ? `${rate.toFixed(1)} msg/s` : f.last ? ago(f.last, now) : ''}</small>
    </button>
  );
}

function Notifications({ now }: { now: number }) {
  const [open, setOpen] = useState(false);
  const notes = useNotifications(now);
  const local = useLocal();
  const unread = notes.filter((n) => !local.read[n.id]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button type="button" className="icon-btn" aria-label={`Notifications, ${unread.length} unread`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="bell" />
        {unread.length > 0 && <span className="badge">{unread.length > 9 ? '9+' : unread.length}</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Notifications">
          <header className="card-head">
            <h3>Notifications</h3>
            <span className="sub">{unread.length} unread</span>
            <div className="right">
              <button type="button" className="see-all" onClick={() => markRead(notes.map((n) => n.id))}>
                Mark all read
              </button>
            </div>
          </header>
          {notes.length ? (
            <ul className="alert-list">
              {notes.map((n) => (
                <li key={n.id}>
                  <a
                    className="alert"
                    data-unread={!local.read[n.id]}
                    href={n.href}
                    onClick={() => {
                      markRead([n.id]);
                      setOpen(false);
                    }}
                    style={{ textDecoration: 'none' }}
                  >
                    <span className="alert-ico" data-tone={n.tone}>
                      <Icon name="alert" size={16} />
                    </span>
                    <span style={{ minWidth: 0 }}>
                      <div className="alert-title">{n.title}</div>
                      <div className="alert-sub">{n.sub}</div>
                    </span>
                    <span className="time-pill">{ago(n.t, now)}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <strong>You are all caught up.</strong>
              <span>Driver alerts, high-severity events, confirmed hazards and advisories from the last 30 minutes appear here.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Assistant({ now }: { now: number }) {
  const s = useLive();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [log, setLog] = useState<{ q: string; a: Answer }[]>([]);
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
  }, [log]);
  const submit = (text: string) => {
    if (!text.trim()) return;
    setLog((l) => [...l, { q: text, a: ask(text, s, now) }]);
    setQ('');
  };
  return (
    <div className="assistant">
      {open && (
        <div className="assistant-panel" role="dialog" aria-label="Safety assistant">
          <header className="card-head" style={{ borderBottom: '1px solid var(--line-2)', paddingBottom: 10 }}>
            <h3>Safety assistant</h3>
            <span className="sub">Answers only from live data</span>
            <div className="right">
              <button type="button" className="kebab" aria-label="Close" onClick={() => setOpen(false)}>
                <Icon name="close" size={16} />
              </button>
            </div>
          </header>
          <div className="assistant-log" ref={logRef}>
            {!log.length && <div className="bubble a">Ask about drivers, trucks, events, hotspots or the data feed. I only answer from what the pipeline has sent.</div>}
            {log.map((m, i) => (
              <div key={i} style={{ display: 'contents' }}>
                <div className="bubble q">{m.q}</div>
                <div className="bubble a">
                  {m.a.text}
                  {m.a.rows && m.a.rows.length > 0 && (
                    <table>
                      <tbody>
                        {m.a.rows.map(([k, v], j) => (
                          <tr key={j}>
                            <td>
                              {v === '' ? (
                                <button type="button" className="see-all" onClick={() => submit(k)}>
                                  {k}
                                </button>
                              ) : (
                                k
                              )}
                            </td>
                            <td>{v}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            ))}
          </div>
          {!log.length && (
            <div className="suggest">
              {SUGGESTED.slice(0, 5).map((x) => (
                <button key={x} type="button" onClick={() => submit(x)}>
                  {x}
                </button>
              ))}
            </div>
          )}
          <form
            className="assistant-form"
            onSubmit={(e) => {
              e.preventDefault();
              submit(q);
            }}
          >
            <label className="sr-only" htmlFor="ask">
              Question
            </label>
            <input id="ask" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Which driver has the lowest score?" autoComplete="off" />
            <button type="submit" className="pill-btn dark" style={{ height: 38 }}>
              Ask
            </button>
          </form>
        </div>
      )}
      <button type="button" className="assistant-fab" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="spark" size={16} />
        Ask RoadPulse
      </button>
    </div>
  );
}
