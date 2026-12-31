// =============================================================================
//  Layer 2 Service: Real-Time SSE Event Broadcaster for NFC Kiosk & Prezence
// =============================================================================

const sseClients = new Set();
const liveMailSseClients = new Set();

// Úklid klienta (heartbeat + odregistrace) pro případ, že spadne zápis při broadcastu (#362).
const cleanups = new WeakMap();
const dropClient = (res) => cleanups.get(res)?.();

/** Opens an SSE stream with a 25 s heartbeat; `remove` runs once, whichever side closes first. */
function openSseStream(req, res, { add, remove }) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
  add();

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
    cleanups.delete(res);
    remove();
  };
  cleanups.set(res, cleanup);

  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on?.('close', cleanup);
  res.on?.('error', cleanup);
}

function attachSetSseClient(clients, req, res) {
  openSseStream(req, res, { add: () => clients.add(res), remove: () => clients.delete(res) });
}

function broadcastSetEvent(clients, eventName, payload = {}) {
  if (clients.size === 0) return 0;
  const frame = `event: ${eventName}\ndata: ${JSON.stringify({ ...payload, ts: Date.now() })}\n\n`;
  let sent = 0;
  for (const res of Array.from(clients)) {
    try {
      res.write(frame);
      sent++;
    } catch {
      clients.delete(res);
      dropClient(res);
    }
  }
  return sent;
}

/**
 * Registers an Express HTTP response as a Server-Sent Events subscriber for Kiosk live updates.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export function registerKioskSseClient(req, res) {
  attachSetSseClient(sseClients, req, res);
}

/**
 * Broadcasts a kiosk state change event to all connected admin clients (< 100ms live refresh).
 * @param {{ type?: string, participantId?: number|null, modeSlug?: string|null }} [payload={}]
 * @returns {number} Number of notified clients
 */
export function broadcastKioskChange(payload = {}) {
  return broadcastSetEvent(sseClients, 'kiosk_change', payload);
}

/**
 * Returns the current count of connected SSE clients (for diagnostics & tests).
 * @returns {number}
 */
export function getKioskSseClientCount() {
  return sseClients.size;
}

/**
 * Registers an Express HTTP response as an SSE subscriber for Admin Live Mail updates.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export function registerLiveMailSseClient(req, res) {
  attachSetSseClient(liveMailSseClients, req, res);
}

/**
 * Broadcasts a PII-free Live Mail state change event to connected Live Mail admin clients.
 * @param {{ type?: string, registrationId?: number|null, campaignId?: number|null, campaignIds?: number[], updatedCount?: number }} [payload={}]
 * @returns {number} Number of notified clients
 */
export function broadcastLiveMailChange(payload = {}) {
  return broadcastSetEvent(liveMailSseClients, 'live_mail_change', payload);
}

/**
 * Returns the current count of connected Live Mail SSE clients (for diagnostics & tests).
 * @returns {number}
 */
export function getLiveMailSseClientCount() {
  return liveMailSseClients.size;
}

const publicCardClients = new Map();
const MAX_PUBLIC_SSE_PER_UID = 20;
const MAX_PUBLIC_SSE_TOTAL = 2000;

function normalizePublicCardUid(uid) {
  return String(uid ?? '').trim().toLowerCase();
}

/**
 * Registers a public `/kiosk?uid=...` SSE subscriber for live inbox updates (zero PII transmitted).
 * @param {string} uid
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {boolean} false when the limit of open streams is reached (nothing was sent yet)
 */
export function registerPublicCardSseClient(uid, req, res) {
  const normUid = normalizePublicCardUid(uid);
  if (!normUid) return false;
  if ((publicCardClients.get(normUid)?.size || 0) >= MAX_PUBLIC_SSE_PER_UID || getPublicCardSseClientCount() >= MAX_PUBLIC_SSE_TOTAL) return false;

  openSseStream(req, res, {
    add: () => {
      if (!publicCardClients.has(normUid)) publicCardClients.set(normUid, new Set());
      publicCardClients.get(normUid).add(res);
    },
    remove: () => {
      const bucket = publicCardClients.get(normUid);
      bucket?.delete(res);
      if (bucket?.size === 0) publicCardClients.delete(normUid);
    },
  });
  return true;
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
        dropClient(res);
      }
    }
    if (bucket.size === 0) publicCardClients.delete(normUid);
  }

  return sent;
}

/**
 * Broadcasts a PII-free `card_updated` ping to all open public participant cards.
 * @returns {number}
 */
export function broadcastAllPublicCardsUpdate() {
  return publicCardClients.size === 0 ? 0 : broadcastPublicCardUpdate([...publicCardClients.keys()]);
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

/**
 * Closes all active SSE client streams (Kiosk, Live Mail, and Public Card) during graceful shutdown.
 * @returns {number} Number of closed SSE response streams
 */
export function closeAllSseClients() {
  let closed = 0;
  const sets = [sseClients, liveMailSseClients, ...publicCardClients.values()];
  for (const clients of sets) {
    for (const res of Array.from(clients)) {
      try {
        res.end();
        closed++;
      } catch {}
    }
  }
  sseClients.clear();
  liveMailSseClients.clear();
  publicCardClients.clear();
  return closed;
}
