// RoadPulse console HTTP/SSE app factory: testable independently of process startup.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { allowSimRequest, authorized } from './auth.mjs';

const DEFAULT_DIST = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const MAX_BODY = 5 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

function sendJson(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('payload too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createApp({
  env = process.env,
  store = createStore(),
  sim = createStore(),
  distDir = DEFAULT_DIST,
  deltaIntervalMs = 1000,
} = {}) {
  let simStore = sim;
  const clients = new Set(); // { res, mode }
  const startedAt = Date.now();
  const storeFor = (mode) => (mode === 'sim' ? simStore : store);

  async function handleIngest(req, res, target = store, via = 'webhook') {
    if (target === store && !authorized(req, env)) return sendJson(res, 401, { error: 'Missing or wrong ingest token' });
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.status ? err.message : 'Body is not valid JSON' });
    }
    const items = Array.isArray(payload) ? payload : [payload];
    let accepted = 0;
    for (const item of items) {
      if (item && item.event === 'roadpulse_webhook_connected') {
        accepted += 1;
        continue;
      }
      if (target.ingest(item, via)) accepted += 1;
    }
    if (!accepted) return sendJson(res, 422, { error: 'No record in the Condense webhook envelope format (needs topic and data)' });
    sendJson(res, 200, { accepted });
  }

  function handleStream(req, res, mode) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 2000\n');
    res.write(`data: ${JSON.stringify(storeFor(mode).snapshot())}\n\n`);
    const client = { res, mode };
    clients.add(client);
    req.on('close', () => clients.delete(client));
  }

  const timer = setInterval(() => {
    const lines = { live: `data: ${JSON.stringify(store.takeDelta())}\n\n`, sim: `data: ${JSON.stringify(simStore.takeDelta())}\n\n` };
    for (const c of clients) c.res.write(lines[c.mode]);
  }, deltaIntervalMs);

  async function serveStatic(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    let file = join(distDir, path);
    if (!file.startsWith(distDir)) return sendJson(res, 403, { error: 'Forbidden' });
    try {
      const s = await stat(file);
      if (s.isDirectory()) file = join(file, 'index.html');
    } catch {
      file = join(distDir, 'index.html');
    }
    try {
      const body = await readFile(file);
      const long = file.includes(`${join(distDir, 'assets')}`);
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] || 'application/octet-stream',
        'cache-control': long ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('The UI is not built yet. Run "npm run build" first, or use "npm run dev" for development.');
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const mode = url.searchParams.get('mode') === 'sim' ? 'sim' : 'live';
      if (path === '/api/condense/ingest' && req.method === 'POST') return await handleIngest(req, res);
      if (path === '/api/sim/ingest' && req.method === 'POST') {
        if (!allowSimRequest(req, res, sendJson, env)) return;
        return await handleIngest(req, res, simStore, 'simulation');
      }
      if (path === '/api/sim/reset' && req.method === 'POST') {
        if (!allowSimRequest(req, res, sendJson, env)) return;
        simStore = createStore();
        const snap = `data: ${JSON.stringify(simStore.snapshot())}\n\n`;
        for (const c of clients) if (c.mode === 'sim') c.res.write(snap);
        return sendJson(res, 200, { reset: true });
      }
      if (path === '/api/stream' && req.method === 'GET') return handleStream(req, res, mode);
      if (path === '/api/snapshot' && req.method === 'GET') return sendJson(res, 200, storeFor(mode).snapshot());
      if (path === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          commit: env.RENDER_GIT_COMMIT || env.GIT_COMMIT || null,
          uptimeS: Math.round((Date.now() - startedAt) / 1000),
          memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
          feed: store.snapshot().feed,
        });
      }
      if (path.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown API route' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
      return await serveStatic(req, res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
    }
  });

  function close() {
    clearInterval(timer);
    for (const c of clients) c.res.end();
    clients.clear();
    return new Promise((resolveClose) => server.close(() => resolveClose()));
  }

  return { server, store, getSim: () => simStore, close };
}
