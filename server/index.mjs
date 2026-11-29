// RoadPulse console entrypoint: loads optional persisted state, starts HTTP/SSE server and Kafka bridge.
import { createStore } from './store.mjs';
import { createApp } from './app.mjs';
import { startKafkaBridge } from './kafka.mjs';
import { loadStateFile, saveStateFile } from './persist.mjs';

const env = process.env;
const PORT = Number(env.PORT || 8787);
const STATE_FILE = env.STATE_FILE || '';

const store = createStore();
const restored = await loadStateFile(STATE_FILE, store);
if (restored) console.log(`[console] restored state from ${STATE_FILE}`);

const app = createApp({ env, store });
app.server.listen(PORT, () => {
  console.log(`[console] http://localhost:${PORT}`);
  console.log(`[console] webhook endpoint: POST http://localhost:${PORT}/api/condense/ingest`);
  console.log(`[console] Kafka bridge: ${env.KAFKA_PASSWORD ? 'on' : 'off (set KAFKA_PASSWORD in .env to turn it on)'}`);
});

const consumerPromise = startKafkaBridge(store, env);
const persistTimer = STATE_FILE ? setInterval(() => void saveStateFile(STATE_FILE, store), 15_000) : null;

async function shutdown(signal) {
  console.log(`[console] ${signal} received, shutting down...`);
  if (persistTimer) clearInterval(persistTimer);
  await saveStateFile(STATE_FILE, store);
  try {
    const consumer = await consumerPromise;
    if (consumer) await consumer.disconnect();
  } catch (err) {
    console.warn('[console] kafka disconnect warning:', err?.message || err);
  }
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
