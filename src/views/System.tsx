import { TimeChart } from '../components/TimeChart';
import { Card, Chip } from '../components/ui';
import { feedState, sortedVehicles } from '../lib/derive';
import { ago, clockTime, ms, sentence } from '../lib/format';
import { MIN, reliability } from '../lib/intel';
import { useLive } from '../lib/live';

const TOPICS: [string, string, string][] = [
  ['validated', 'CTF 1 Quality gate', 'Readings that passed schema, range, timestamp, duplicate and GPS checks'],
  ['enriched', 'CTF 2 Vehicle & driver', 'Readings with anomalies, risk score, driver state and likely cause'],
  ['driver-risks', 'CTF 2 Vehicle & driver', 'Driver alerts started, repeated and cleared'],
  ['risk-episodes', 'CTF 3 Collective road', 'Hazard areas across independent trucks'],
  ['advisories', 'CTF 4 Advisory engine', 'Warnings for trucks heading towards a confirmed hazard'],
  ['dlq', 'All stages', 'Records a stage could not process, with the reason'],
];

export function System({ now }: { now: number }) {
  const s = useLive();
  const f = s.feed;
  const fs = feedState(s, now);
  const kafka = f?.sources.kafka;
  const webhook = f?.sources.webhook;
  const rel = sortedVehicles(s).map((v) => reliability(v.id, s, now));
  const total = f ? Object.values(f.topics).reduce((a, t) => a + t.count, 0) : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>System</h1>
          <p>Pipeline proof, stream health and data quality, from Condense to this screen</p>
        </div>
      </div>
      <div className="stat-grid">
        <div className="stat" data-tone={fs.state === 'live' ? 'ok' : 'high'}>
          <div className="k">Live data</div>
          <div className="v">{fs.state === 'live' ? 'Flowing' : fs.state === 'stale' ? 'Delayed' : fs.state === 'waiting' ? 'Waiting' : 'Stopped'}</div>
          <div className="s">last record {ago(fs.last, now)}</div>
        </div>
        <div className="stat" data-tone={s.connected ? 'ok' : 'high'}>
          <div className="k">Browser ↔ console</div>
          <div className="v">{s.connected ? 'Connected' : 'Reconnecting'}</div>
          <div className="s">server-sent events, every 1 s</div>
        </div>
        {(kafka && (kafka.state !== 'off' || kafka.count > 0)) && (
          <div className="stat" data-tone={kafka.state === 'connected' ? 'ok' : 'high'}>
            <div className="k">Condense Kafka</div>
            <div className="v">{sentence(kafka.state)}</div>
            <div className="s">{kafka.count.toLocaleString()} records</div>
          </div>
        )}
        <div className="stat">
          <div className="k">Condense webhook</div>
          <div className="v">{webhook?.count ? 'Receiving' : 'Idle'}</div>
          <div className="s">{webhook?.count ?? 0} records · POST /api/condense/ingest</div>
        </div>
        <div className="stat" data-tone={(f?.delayP50 ?? 0) > 3000 ? 'high' : 'ok'}>
          <div className="k">Truck → screen delay</div>
          <div className="v">{ms(f?.delayP50)}</div>
          <div className="s">median · slowest 5% {ms(f?.delayP95)}</div>
        </div>
        <div className="stat" data-tone={f?.rejected ? 'med' : 'ok'}>
          <div className="k">Rejected at console</div>
          <div className="v">{f?.rejected ?? 0}</div>
          <div className="s">malformed webhook requests</div>
        </div>
        <div className="stat">
          <div className="k">Duplicates dropped</div>
          <div className="v">{f?.duplicates ?? 0}</div>
          <div className="s">re-deliveries, same event id</div>
        </div>
      </div>
      {kafka?.error && <div className="notice" data-tone="down">Kafka: {kafka.error}</div>}
      <TraceCard now={now} />

      <div className="g-main">
        <Card title="Pipeline proof" sub={`${total.toLocaleString()} records received from the ROADPULSE output topics`} flush>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Topic</th>
                  <th>Produced by</th>
                  <th className="num">Per second</th>
                  <th className="num">Received</th>
                  <th className="num">Last</th>
                </tr>
              </thead>
              <tbody>
                {TOPICS.map(([name, stage, what]) => {
                  const t = f?.topics[name];
                  return (
                    <tr key={name}>
                      <td>
                        <b>{name}</b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {what}
                        </div>
                      </td>
                      <td className="muted">{stage}</td>
                      <td className="num">{(t?.rate ?? 0).toFixed(1)}</td>
                      <td className="num">{(t?.count ?? 0).toLocaleString()}</td>
                      <td className="num muted">{ago(t?.last, now)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="note" style={{ padding: '8px 16px 10px' }}>
            In direct mode the console reads enriched readings (which already contain everything validated has), so validated shows 0 here. Per-stage processing time and consumer
            lag are in each Condense stage&apos;s logs, not in these topics.
          </p>
        </Card>
        <Card title="Freshness" sub="Truck reading → this console, per 30 s">
          <TimeChart
            points={(f?.delayTrend || []).map(([t, p50]) => [t + 15000, p50 / 1000])}
            band={(f?.delayTrend || []).map(([t, , p95]) => [t + 15000, p95 / 1000])}
            from={now - 15 * MIN}
            to={now}
            height={200}
            yLabel="s (median; grey: slowest 5%)"
            format={(v) => v.toFixed(1)}
            yMaxFloor={1}
            color="var(--green)"
            gapMs={90_000}
          />
        </Card>
      </div>

      <Card title="Telemetry quality by vehicle" sub="Last 15 min, from readings this browser received" flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Vehicle</th>
                <th className="num">Readings</th>
                <th className="num">Gaps &gt; 3 s</th>
                <th className="num">GPS jumps</th>
                <th>Frozen</th>
                <th className="num">No camera</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rel.map((r) => (
                <tr key={r.asset}>
                  <td>
                    <b>{r.asset}</b>
                  </td>
                  <td className="num">{r.samples}</td>
                  <td className="num">{r.gaps}</td>
                  <td className="num">{r.gpsJumps}</td>
                  <td>{r.gpsFrozen || r.frozenSpeed ? <Chip tone="med">{[r.gpsFrozen && 'GPS', r.frozenSpeed && 'speed'].filter(Boolean).join(', ')}</Chip> : <span className="muted">no</span>}</td>
                  <td className="num">{r.missingMonitoring}</td>
                  <td>{r.issues.length ? <Chip tone="med">{r.issues[0]}</Chip> : <Chip tone="ok">Healthy</Chip>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Rejected by the pipeline" sub="Dead-letter records, newest first" flush>
        {s.dlq.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>Stage</th>
                <th>Problem</th>
                <th>Vehicle</th>
                <th className="num">Time</th>
              </tr>
            </thead>
            <tbody>
              {[...s.dlq].reverse().map((d) => (
                <tr key={d.id}>
                  <td>{sentence(d.stage)}</td>
                  <td>
                    <b>{d.errorType}</b> <span className="muted">{d.error}</span>
                  </td>
                  <td>{d.asset || '—'}</td>
                  <td className="num muted">{clockTime(d.t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <strong>Nothing rejected.</strong>
            <span>Malformed, late, duplicate or physically impossible readings would appear here with the reason.</span>
          </div>
        )}
      </Card>
    </>
  );
}

/** The newest scored reading, followed from the truck through each stage to this console. */
function TraceCard({ now }: { now: number }) {
  const s = useLive();
  const tr = s.feed?.trace;
  if (!tr) return null;
  const hops: [string, string, number | null][] = [
    ['Truck reading', 'event timestamp', tr.eventTime],
    [s.mode === 'sim' ? 'CTF 1 quality gate (local)' : 'CTF 1 quality gate on Condense', 'quality_processed_at', tr.qualityAt],
    [s.mode === 'sim' ? 'CTF 2 intelligence (local)' : 'CTF 2 intelligence on Condense', 'intelligence_processed_at', tr.intelligenceAt],
    [`Console received via ${tr.via}`, 'received_at', tr.receivedAt],
  ];
  return (
    <Card title="End-to-end trace" sub={`Latest scored reading · ${ago(tr.receivedAt, now)}`}>
      <div className="kv" style={{ marginBottom: 12 }}>
        <div>
          <div className="k">Event id</div>
          <div className="v" style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all' }}>{tr.eventId}</div>
        </div>
        <div>
          <div className="k">Vehicle</div>
          <div className="v">{tr.asset}</div>
        </div>
        <div>
          <div className="k">Kafka position</div>
          <div className="v">{tr.topic ? `${tr.topic.replace('crash-tester_roadpulse-', '')} · p${tr.partition} · offset ${tr.offset}` : '—'}</div>
        </div>
        <div>
          <div className="k">Result</div>
          <div className="v">{tr.anomalies.length ? tr.anomalies.join(', ').replace(/_/g, ' ') : 'normal'} · risk {tr.riskScore ?? 0}</div>
        </div>
        <div>
          <div className="k">Data</div>
          <div className="v">{tr.mode === 'SIMULATION' ? <Chip tone="violet">Simulation</Chip> : <Chip tone="ok">Live</Chip>}</div>
        </div>
      </div>
      <ul className="timeline">
        {hops.map(([label, field, t], i) => (
          <li key={label}>
            <span className="when">{t ? clockTime(t) : '—'}</span>
            <span className="rail">
              <i style={{ background: i === hops.length - 1 ? 'var(--green)' : 'var(--blue)' }} />
            </span>
            <span>
              <b>{label}</b> <span className="muted">· {field}</span>
              {i > 0 && t && hops[i - 1][2] ? <span className="muted"> · +{ms(t - (hops[i - 1][2] as number))}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
