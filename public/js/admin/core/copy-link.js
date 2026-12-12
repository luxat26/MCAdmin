// =============================================================================
//  Core: kopírování odkazu jako klikacího textu
//  Do schránky jde HTML odkaz („📝 Přihláška – Mission Camp 2027“) a pro místa
//  bez formátování (SMS, chat) i holá adresa. Po vložení do Gmailu / Outlooku
//  příjemce dlouhou adresu nevidí.
// =============================================================================

import { escapeHtml } from './api.js';

/** Záložní kopírování přes událost `copy` (funguje i bez Clipboard API). @returns {boolean} */
function copyViaEvent(html, url) {
  let filled = false;
  const onCopy = (e) => {
    e.clipboardData.setData('text/html', html);
    e.clipboardData.setData('text/plain', url);
    e.preventDefault();
    filled = true;
  };
  document.addEventListener('copy', onCopy);
  try {
    document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', onCopy);
  }
  return filled;
}

/**
 * Zkopíruje odkaz s textem; bez podpory HTML schránky zkopíruje jen adresu.
 * @param {string} url
 * @param {string} label text odkazu
 * @returns {Promise<'rich'|'plain'>} co se podařilo zkopírovat
 */
export async function copyLinkWithLabel(url, label) {
  const html = `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
  if (copyViaEvent(html, url)) return 'rich';
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([url], { type: 'text/plain' }),
      })]);
      return 'rich';
    } catch { /* prohlížeč HTML schránku odmítl → holá adresa */ }
  }
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const temp = document.createElement('input');
    temp.value = url;
    document.body.appendChild(temp);
    temp.select();
    document.execCommand('copy');
    document.body.removeChild(temp);
  }
  return 'plain';
}

/** Hláška po zkopírování podle toho, co schránka přijala. @param {'rich'|'plain'} result @param {string} what */
export const copyLinkToast = (result, what) => (result === 'rich'
  ? `${what} zkopírován – v e-mailu se vloží jako klikací text`
  : `${what} zkopírován`);
