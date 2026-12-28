// =============================================================================
//  Lightweight Browser Error Reporter (Public Form, Kiosk & Studio)
//  Captures uncaught JS runtime errors & unhandled rejections to /api/client-error
// =============================================================================

const seenErrors = new Set();

const SCHEME_RE = /^https?:\/\//i;
const FILE_EXT_RE = /\.(?:html?|m?js|css|json)$/i;
const PATH_CHAR_RE = /^[\w./-]+$/;

function isUrlBase(base) {
  if (!base) return false;
  if (SCHEME_RE.test(base) || base.startsWith('/')) return true;
  return PATH_CHAR_RE.test(base) && FILE_EXT_RE.test(base);
}

function findUrlStart(beforeQ) {
  const lower = beforeQ.toLowerCase();
  const httpIdx = Math.max(lower.lastIndexOf('https://'), lower.lastIndexOf('http://'));
  if (httpIdx >= 0) return httpIdx;
  for (let i = beforeQ.length - 1; i >= 0; i -= 1) {
    if ('(\'"<[{@=:,;'.includes(beforeQ[i])) return i + 1;
  }
  return 0;
}

function isStackFrameLine(line) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('at ')) return true;
  const at = trimmed.indexOf('@');
  if (at < 0 || /\s/.test(trimmed.slice(0, at))) return false;
  const rest = trimmed.slice(at + 1);
  if (SCHEME_RE.test(rest) || rest.startsWith('/')) return true;
  const q = rest.indexOf('?');
  const colon = rest.indexOf(':');
  const stop = q >= 0 && (colon < 0 || q < colon) ? q : colon;
  const base = stop >= 0 ? rest.slice(0, stop) : rest;
  return PATH_CHAR_RE.test(base) && FILE_EXT_RE.test(base);
}

/**
 * Strips query parameters from URLs in linear O(n) time.
 * Keeps `:line:col` only when `preserveLineCol` is true (stack frames).
 * @param {unknown} str
 * @param {{ preserveLineCol?: boolean }} [opts]
 * @returns {string}
 */
function redactUrlQuery(str, { preserveLineCol = false } = {}) {
  const text = String(str ?? '');
  if (!text.includes('?')) return text;
  return text.replace(/[^\s#]+/g, (chunk) => {
    const q = chunk.indexOf('?');
    if (q <= 0 || q === chunk.length - 1) return chunk;
    const start = findUrlStart(chunk.slice(0, q));
    let end = chunk.length;
    while (end > q + 1 && ')]\'">},.;'.includes(chunk[end - 1])) end -= 1;
    const body = chunk.slice(start, end);
    const relQ = body.indexOf('?');
    if (relQ <= 0 || relQ === body.length - 1) return chunk;
    const base = body.slice(0, relQ);
    if (!isUrlBase(base)) return chunk;
    const lineCol = preserveLineCol ? (/:\d+:\d+$/.exec(body)?.[0] || '') : '';
    return chunk.slice(0, start) + base + lineCol + chunk.slice(end);
  });
}

function redactStack(stack) {
  const text = String(stack ?? '');
  if (!text.includes('?')) return text;
  return text.split('\n')
    .map((line) => redactUrlQuery(line, { preserveLineCol: isStackFrameLine(line) }))
    .join('\n');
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
        stack: redactStack(payload.stack || '').slice(0, 4000),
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
