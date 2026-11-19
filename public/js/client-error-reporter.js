// =============================================================================
//  Lightweight Browser Error Reporter (Public Form, Kiosk & Studio)
//  Captures uncaught JS runtime errors & unhandled rejections to /api/client-error
// =============================================================================

const seenErrors = new Set();

/**
 * Sends a single deduplicated client error to POST /api/client-error.
 * @param {{ message?: string, stack?: string, context?: string, level?: 'error'|'warn' }} payload
 */
export function sendClientError(payload = {}) {
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const message = String(payload.message || '').trim();
    if (!message) return;
    const pagePath = String(window.location?.pathname || '/').slice(0, 200);
    const key = `${pagePath}|${message.slice(0, 140)}`;
    if (seenErrors.has(key) || seenErrors.size > 30) return;
    seenErrors.add(key);

    fetch('/api/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        level: payload.level || 'error',
        message: message.slice(0, 800),
        stack: String(payload.stack || '').slice(0, 4000),
        context: String(payload.context || 'public').slice(0, 120),
        path: pagePath
      })
    }).catch(() => {});
  } catch {}
}

if (typeof window !== 'undefined' && !window.__mcClientErrorListenerAttached) {
  window.__mcClientErrorListenerAttached = true;
  window.addEventListener('error', (event) => {
    sendClientError({
      context: 'window.error',
      message: event?.message || 'Nezachycená JS chyba v prohlížeči',
      stack: event?.error?.stack || `${event?.filename || ''}:${event?.lineno || 0}:${event?.colno || 0}`
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    sendClientError({
      context: 'unhandledrejection',
      message: reason?.message || String(reason || 'Neošetřené zamítnutí Promise'),
      stack: reason?.stack || ''
    });
  });
}
