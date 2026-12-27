// =============================================================================
//  Lightweight Browser Error Reporter (Public Form, Kiosk & Studio)
//  Captures uncaught JS runtime errors & unhandled rejections to /api/client-error
// =============================================================================

const seenErrors = new Set();

/**
 * Strips query parameters from URLs while preserving `:line:col` stack suffixes and normal `?` prose.
 * @param {unknown} str
 * @returns {string}
 */
function redactUrlQuery(str) {
  return String(str ?? '').replace(
    /((?:https?:\/\/|\/|[\w.-]+\.(?:html?|m?js|css))[^\s?#)'"]*)\?[^\s#)'"]*?(?=:\d+(?::\d+)?(?:[\s)'"]|$)|[\s#)'"]|$)/g,
    '$1'
  );
}

/**
 * Sends a single deduplicated client error to POST /api/client-error.
 * @param {{ message?: string, stack?: string, context?: string, level?: 'error'|'warn' }} payload
 */
function sendClientError(payload = {}) {
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    const message = redactUrlQuery(payload.message || '').trim();
    if (!message) return;
    const pagePath = redactUrlQuery(window.location?.pathname || '/').slice(0, 200);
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
        stack: redactUrlQuery(payload.stack || '').slice(0, 4000),
        context: String(payload.context || 'public').slice(0, 120),
        path: pagePath
      })
    }).catch(() => {});
  } catch {}
}

if (typeof window !== 'undefined' && !window.__mcClientErrorListenerAttached) {
  window.__mcClientErrorListenerAttached = true;
  window.addEventListener('error', (event) => {
    const safeFilename = redactUrlQuery(event?.filename || '');
    sendClientError({
      context: 'window.error',
      message: event?.message || 'Nezachycená JS chyba v prohlížeči',
      stack: event?.error?.stack || `${safeFilename}:${event?.lineno || 0}:${event?.colno || 0}`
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
