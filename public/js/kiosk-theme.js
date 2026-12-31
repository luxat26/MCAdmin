// =============================================================================
//  Public /kiosk: Liquid Glass light/dark theme (shared localStorage key with /f/:slug and /lektori)
// =============================================================================

import { kt } from './kiosk-i18n.js';

export const THEME_STORAGE_KEY = 'mc_public_theme';

let buttonLang = 'cs';

/**
 * Describes the theme button (tooltip and screen reader label) in the language of the open card.
 * @param {'cs'|'en'} [lang] keeps the last language when omitted
 */
export function syncKioskThemeButton(lang = buttonLang) {
  buttonLang = lang;
  if (typeof document === 'undefined') return;
  const isDark = document.documentElement?.getAttribute?.('data-theme') === 'dark';
  const label = kt(lang, isDark ? 'lightTheme' : 'darkTheme');
  const btn = document.getElementById('kioskThemeToggleBtn');
  for (const attr of ['title', 'aria-label']) btn?.setAttribute?.(attr, label);
}

/**
 * Applies the Liquid Glass color theme ('light' or 'dark') to the document root and updates the toggle button.
 * @param {string} [theme='light']
 * @returns {'light'|'dark'}
 */
export function applyKioskTheme(theme = 'light') {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (root && typeof root.setAttribute === 'function') {
      if (normalized === 'dark') root.setAttribute('data-theme', 'dark');
      else if (typeof root.removeAttribute === 'function') root.removeAttribute('data-theme');
    }
    const btn = document.getElementById('kioskThemeToggleBtn');
    if (btn) {
      btn.textContent = normalized === 'dark' ? '☀️' : '🌙';
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', normalized === 'dark' ? 'true' : 'false');
      }
    }
    syncKioskThemeButton();
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage errors in restricted environments
    }
  }
  return normalized;
}

/**
 * Toggles between Light Airy Liquid Glass and Deep Aurora Dark Glass themes.
 * @returns {'light'|'dark'}
 */
export function toggleKioskTheme() {
  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement?.getAttribute?.('data-theme') === 'dark';
  return applyKioskTheme(isDark ? 'light' : 'dark');
}
