// ==========================================================================
//  MCAdmin Core: API, Fetch & Formatting Helpers (Win98 Desktop)
// ==========================================================================

/**
 * Escapes HTML characters in untrusted strings for safe DOM insertion.
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
export function redactUrlQuery(str, { preserveLineCol = false } = {}) {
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

const reportedTroubleKeys = new Set();

/**
 * Sends a non-blocking client trouble report to POST /api/client-error so internal
 * service logs capture browser runtime errors and HTTP 5xx failures.
 * Deduplicated per session to prevent feedback loops.
 *
 * @param {{ message?: string, stack?: string, context?: string, statusCode?: number|null, level?: 'error'|'warn', path?: string }} [payload={}]
 */
export function reportClientTrouble(payload = {}) {
  try {
    if (typeof fetch !== 'function' || typeof window === 'undefined') return;
    const message = redactUrlQuery(payload.message || '').trim();
    if (!message) return;
    const path = redactUrlQuery(payload.path || window.location?.pathname || '').slice(0, 200);
    const dedupKey = `${payload.level || 'error'}|${path}|${message.slice(0, 140)}`;
    if (reportedTroubleKeys.has(dedupKey) || reportedTroubleKeys.size > 40) return;
    reportedTroubleKeys.add(dedupKey);

    fetch('/api/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      keepalive: true,
      body: JSON.stringify({
        level: payload.level || 'error',
        message: message.slice(0, 800),
        stack: redactStack(payload.stack || '').slice(0, 4000),
        context: String(payload.context || 'admin').slice(0, 200),
        statusCode: payload.statusCode ?? null,
        path
      })
    }).catch(() => {});
  } catch {}
}

if (typeof window !== 'undefined' && !window.__mcClientErrorListenerAttached) {
  window.__mcClientErrorListenerAttached = true;
  window.addEventListener('error', (event) => {
    const safeFilename = redactUrlQuery(event?.filename || '');
    reportClientTrouble({
      level: 'error',
      context: 'admin:window.error',
      message: event?.message || 'Nezachycená JS chyba v administraci',
      stack: event?.error?.stack || `${safeFilename}:${event?.lineno || 0}:${event?.colno || 0}`
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    reportClientTrouble({
      level: 'error',
      context: 'admin:unhandledrejection',
      message: reason?.message || String(reason || 'Neošetřené zamítnutí Promise'),
      stack: reason?.stack || ''
    });
  });
}

const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);
const DEFAULT_GET_RETRY_DELAYS_MS = [600, 1500];

/**
 * Standard CSRF-protected and cache-busted fetch wrapper for MCAdmin API endpoints.
 * Automatically appends _t timestamp, sets X-Requested-With (and JSON Content-Type for mutations without FormData),
 * retries transient 502/503/504 responses for idempotent GET/HEAD requests,
 * and handles 401 Unauthorized redirects.
 *
 * @param {string} url
 * @param {RequestInit & { retryDelays?: number[] }} [options={}]
 * @returns {Promise<Response>}
 */
export async function apiFetch(url, options = {}) {
  const { retryDelays, ...fetchOptions } = options;
  const method = String(fetchOptions.method || 'GET').toUpperCase();
  const canRetry = (method === 'GET' || method === 'HEAD') && !String(url).includes('/api/client-error');
  const sendsJson = method !== 'GET' && method !== 'HEAD' && !(typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData);
  const delays = canRetry ? (Array.isArray(retryDelays) ? retryDelays : DEFAULT_GET_RETRY_DELAYS_MS) : [];

  let res = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    const sep = url.includes('?') ? '&' : '?';
    const finalUrl = `${url}${sep}_t=${Date.now()}`;
    const opts = {
      ...fetchOptions,
      headers: {
        'X-Requested-With': 'fetch',
        ...(sendsJson ? { 'Content-Type': 'application/json' } : {}),
        ...(fetchOptions.headers || {})
      }
    };

    res = await fetch(finalUrl, opts);
    if (res.status === 401) {
      if (typeof window !== 'undefined' && window.location) {
        window.location.href = '/?unauthorized=1';
      }
      throw new Error('Nepřihlášen');
    }
    if (canRetry && TRANSIENT_GATEWAY_STATUSES.has(res.status) && attempt < delays.length) {
      if (delays[attempt] > 0) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
      continue;
    }
    break;
  }

  if (res.status >= 500 && !String(url).includes('/api/client-error')) {
    const safeUrl = redactUrlQuery(String(url));
    reportClientTrouble({
      level: 'error',
      context: 'admin:apiFetch',
      statusCode: res.status,
      path: safeUrl,
      message: `API požadavek selhal (${res.status}) na ${method} ${safeUrl}`
    });
  }
  return res;
}

/**
 * Alias for apiFetch
 */
export const api = apiFetch;

/**
 * Formats a date or ISO string into localized Czech date format (D.M.YYYY [HH:MM]).
 * @param {string|number|Date} val
 * @param {{ includeTime?: boolean } & Intl.DateTimeFormatOptions} [options={}]
 * @returns {string}
 */
export function fmtDate(val, options = {}) {
  if (!val) return '';
  const date = val instanceof Date ? val : new Date(val);
  if (isNaN(date.getTime())) return String(val);

  const includeTime = options.includeTime ?? false;
  if (includeTime) {
    return date.toLocaleString('cs-CZ', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...options
    });
  }

  return date.toLocaleDateString('cs-CZ', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...options
  });
}

export const ROOT_OWNER_EMAIL = 'tomasekluksik@gmail.com';

/**
 * Returns true if the given user object represents the immutable Root Owner (superadmin^2).
 * @param {{ email?: string, isRootOwner?: boolean } | null | undefined} user
 * @returns {boolean}
 */
export function isRootOwnerUser(user) {
  return Boolean(
    user?.isRootOwner ||
    (user?.email && String(user.email).trim().toLowerCase() === ROOT_OWNER_EMAIL)
  );
}

/** Ticket #11: user with a hard-coded pastel pink name tag (appearance only, role unchanged). */
export const PINK_USER_EMAIL = 'homolova.eliska3@gmail.com';

/**
 * Returns true if the given user gets the pastel pink name tag.
 * @param {{ email?: string } | null | undefined} user
 * @returns {boolean}
 */
export function isPinkUser(user) {
  return Boolean(user?.email && String(user.email).trim().toLowerCase() === PINK_USER_EMAIL);
}

/**
 * Populates a window user-badge element and toggles the golden .root-owner-frame
 * or the pastel pink .pink-user-frame class.
 * @param {HTMLElement | null} el
 * @param {{ name?: string, email?: string, isRootOwner?: boolean } | null | undefined} user
 */
export function applyRootOwnerBadge(el, user) {
  if (!el) return;
  const text = user?.name ? `${user.name} (${user.email || ''})` : (user?.email || '');
  el.classList.remove('root-owner-frame');
  el.classList.remove('pink-user-frame');
  if (isRootOwnerUser(user) && text) {
    el.textContent = `👑 ${text}`;
    el.classList.add('root-owner-frame');
  } else if (isPinkUser(user) && text) {
    el.textContent = `🌸 ${text}`;
    el.classList.add('pink-user-frame');
  } else {
    el.textContent = text;
  }
}

/**
 * Returns a Czech role label for the desktop user info window.
 * @param {{ email?: string, isRootOwner?: boolean, role?: string, permissions?: { superadmin?: boolean } } | null | undefined} user
 * @returns {string}
 */
export function formatDesktopUserRoleLabel(user) {
  if (!user) return '';
  if (isRootOwnerUser(user)) return '👑 Hlavní vlastník (Superadmin²)';
  if (user.permissions?.superadmin || user.role === 'superadmin') return '👑 Superadmin';
  return '🛡️ Administrátor';
}

/**
 * Populates and toggles a desktop user info window (#desktopUserWindow / #studioDesktopUserWindow)
 * using applyRootOwnerBadge and formatDesktopUserRoleLabel.
 * @param {{ winEl?: HTMLElement | null, badgeEl?: HTMLElement | null, roleEl?: HTMLElement | null, user?: object | null }} opts
 */
export function applyDesktopUserWindow({ winEl, badgeEl, roleEl, user } = {}) {
  const active = Boolean(user && (!user.status || user.status === 'active'));
  if (winEl) winEl.style.display = active ? 'block' : 'none';
  applyRootOwnerBadge(badgeEl || null, active ? user : null);
  if (roleEl) roleEl.textContent = active ? formatDesktopUserRoleLabel(user) : '';
}
