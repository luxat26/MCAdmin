// =============================================================================
//  Public /kiosk: quick link buttons at the bottom of the card (Registrovna, Linkstream…)
// =============================================================================

const SAFE_URL = /^https?:\/\//i;

/**
 * Renders the organizer-defined quick links as large buttons (empty string when there are none).
 * Links open in a new tab; anything that is not an absolute http(s) URL is skipped.
 * @param {{ label?: string, icon?: string, url?: string }[]|undefined} links
 * @param {(val: unknown) => string} escapeHtml
 * @returns {string}
 */
export function renderKioskLinksHtml(links, escapeHtml) {
  const items = (Array.isArray(links) ? links : []).filter((l) => SAFE_URL.test(String(l?.url ?? '')) && String(l?.label ?? '').trim());
  if (!items.length) return '';
  const buttons = items
    .map((l) => `<a class="lg-btn kiosk-quick-link" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">
        <span aria-hidden="true">${escapeHtml(l.icon || '🔗')}</span><span>${escapeHtml(l.label)}</span>
      </a>`)
    .join('');
  return `<nav class="kiosk-quick-links" aria-label="Užitečné odkazy">${buttons}</nav>`;
}
