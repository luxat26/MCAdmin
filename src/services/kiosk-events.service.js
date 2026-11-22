// =============================================================================
//  Layer 2 Service: Real-Time SSE Event Broadcaster for NFC Kiosk & Prezence
// =============================================================================

const sseClients = new Set();

/**
 * Registers an Express HTTP response as a Server-Sent Events subscriber for Kiosk live updates.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export function registerKioskSseClient(req, res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const cleanup = () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  };

  req.on('close', cleanup);
  req.on('aborted', cleanup);
}

/**
 * Broadcasts a kiosk state change event to all connected admin clients (< 100ms live refresh).
 * @param {{ type?: string, participantId?: number|null, modeSlug?: string|null }} [payload={}]
 * @returns {number} Number of notified clients
 */
export function broadcastKioskChange(payload = {}) {
  if (sseClients.size === 0) return 0;
  const frame = `event: kiosk_change\ndata: ${JSON.stringify({ ...payload, ts: Date.now() })}\n\n`;
  let sent = 0;
  for (const res of Array.from(sseClients)) {
    try {
      res.write(frame);
      sent++;
    } catch {
      sseClients.delete(res);
    }
  }
  return sent;
}

/**
 * Returns the current count of connected SSE clients (for diagnostics & tests).
 * @returns {number}
 */
export function getKioskSseClientCount() {
  return sseClients.size;
}

const publicCardClients = new Map();

function normalizePublicCardUid(uid) {
  return String(uid ?? '').trim().toLowerCase();
}

/**
 * Registers a public `/kiosk?uid=...` SSE subscriber for live inbox updates (zero PII transmitted).
 * @param {string} uid
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export function registerPublicCardSseClient(uid, req, res) {
  const normUid = normalizePublicCardUid(uid);
  if (!normUid) return;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

  let bucket = publicCardClients.get(normUid);
  if (!bucket) {
    bucket = new Set();
    publicCardClients.set(normUid, bucket);
  }
  bucket.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const cleanup = () => {
    clearInterval(heartbeat);
    const set = publicCardClients.get(normUid);
    if (set) {
      set.delete(res);
      if (set.size === 0) publicCardClients.delete(normUid);
    }
  };

  req.on('close', cleanup);
  req.on('aborted', cleanup);
}

/**
 * Broadcasts a PII-free `card_updated` ping to open participant cards matching the given NFC UIDs.
 * @param {string|string[]} [uids=[]]
 * @returns {number}
 */
export function broadcastPublicCardUpdate(uids = []) {
  const list = Array.isArray(uids) ? uids : [uids];
  const uniqueNormUids = [...new Set(list.map(normalizePublicCardUid).filter(Boolean))];
  if (!uniqueNormUids.length || publicCardClients.size === 0) return 0;

  const frame = `event: card_updated\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`;
  let sent = 0;

  for (const normUid of uniqueNormUids) {
    const bucket = publicCardClients.get(normUid);
    if (!bucket || bucket.size === 0) continue;
    for (const res of Array.from(bucket)) {
      try {
        res.write(frame);
        sent++;
      } catch {
        bucket.delete(res);
      }
    }
    if (bucket.size === 0) publicCardClients.delete(normUid);
  }

  return sent;
}

/**
 * Returns the total number of active public card SSE clients (for diagnostics & tests).
 * @returns {number}
 */
export function getPublicCardSseClientCount() {
  let count = 0;
  for (const bucket of publicCardClients.values()) {
    count += bucket.size;
  }
  return count;
}
