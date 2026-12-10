// =============================================================================
//  Public /kiosk: quick link buttons at the bottom of the card (Registrovna, Linkstream…)
// =============================================================================

import { kt } from './kiosk-i18n.js';

const SAFE_URL = /^https?:\/\//i;

/**
 * Renders the organizer-defined quick links as large buttons (empty string when there are none).
 * Links open in a new tab; anything that is not an absolute http(s) URL is skipped.
 * On an English card the links marked `en` (e.g. Linkstream – translations) go first and are highlighted.
 * @param {{ label?: string, icon?: string, url?: string, en?: boolean }[]|undefined} links
 * @param {(val: unknown) => string} escapeHtml
 * @param {{ lang?: 'cs'|'en' }} [options]
 * @returns {string}
 */
export function renderKioskLinksHtml(links, escapeHtml, { lang = 'cs' } = {}) {
  let items = (Array.isArray(links) ? links : []).filter((l) => SAFE_URL.test(String(l?.url ?? '')) && String(l?.label ?? '').trim());
  if (!items.length) return '';
  const highlight = (l) => lang === 'en' && l.en === true;
  if (lang === 'en') items = [...items.filter(highlight), ...items.filter((l) => !highlight(l))];
  const buttons = items
    .map((l) => `<a class="lg-btn kiosk-quick-link${highlight(l) ? ' is-highlight' : ''}" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">
        <span aria-hidden="true">${escapeHtml(l.icon || '🔗')}</span><span>${escapeHtml(l.label)}</span>
      </a>`)
    .join('');
  return `<nav class="kiosk-quick-links" aria-label="${escapeHtml(kt(lang, 'usefulLinks'))}">${buttons}</nav>`;
}
