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
