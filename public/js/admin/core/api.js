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

/**
 * Standard CSRF-protected and cache-busted fetch wrapper for MCAdmin API endpoints.
 * Automatically appends _t timestamp, sets X-Requested-With and Content-Type headers,
 * and handles 401 Unauthorized redirects.
 *
 * @param {string} url
 * @param {RequestInit} [options={}]
 * @returns {Promise<Response>}
 */
export async function apiFetch(url, options = {}) {
  const sep = url.includes('?') ? '&' : '?';
  const finalUrl = `${url}${sep}_t=${Date.now()}`;
  const opts = {
    ...options,
    headers: {
      'X-Requested-With': 'fetch',
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  };

  const res = await fetch(finalUrl, opts);
  if (res.status === 401) {
    if (typeof window !== 'undefined' && window.location) {
      window.location.href = '/admin?unauthorized=1';
    }
    throw new Error('Nepřihlášen');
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
