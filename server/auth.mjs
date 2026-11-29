// Request authorization helpers for Condense webhook and remote simulation ingest.
export const isLocal = (req) =>
  !req?.headers?.['x-forwarded-for'] &&
  !req?.headers?.forwarded &&
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req?.socket?.remoteAddress);

export function authorized(req, env = process.env) {
  const token = env.INGEST_TOKEN;
  if (!token) return true;
  const header = String(req?.headers?.authorization || req?.headers?.['x-webhook-token'] || '');
  return header === token || header === `Bearer ${token}`;
}

export function allowSimRequest(req, res, sendJson, env = process.env) {
  if (isLocal(req)) return true;
  if (!env.INGEST_TOKEN) {
    sendJson(res, 403, { error: 'Remote simulation requires INGEST_TOKEN to be configured on the server' });
    return false;
  }
  if (!authorized(req, env)) {
    sendJson(res, 401, { error: 'Missing or wrong ingest token' });
    return false;
  }
  return true;
}
