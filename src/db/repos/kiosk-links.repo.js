// =============================================================================
//  Layer 1 Data Repository: Kiosk quick links per edition (kv `kiosk_links:<formId>`)
// =============================================================================

import { db, tx, audit, kvGet, kvSet } from '../../db.js';
import { normalizeKioskLinks } from '../../domain/kiosk-links.js';

const keyForForm = (formId) => `kiosk_links:${Number(formId)}`;

/**
 * Returns the stored quick links of an edition (empty list when none or unreadable).
 * @param {number|string} formId
 * @returns {{ label: string, icon: string, url: string, en?: true }[]}
 */
export function getKioskLinks(formId) {
  const stored = kvGet(keyForForm(formId), []);
  try {
    return normalizeKioskLinks(stored);
  } catch {
    return [];
  }
}

/**
 * Replaces the quick links of an edition inside tx() with an audit record.
 * @param {number|string} formId
 * @param {unknown} rawLinks
 * @param {string} [actor='Admin']
 * @returns {{ label: string, icon: string, url: string, en?: true }[]}
 */
export function saveKioskLinks(formId, rawLinks, actor = 'Admin') {
  const numId = Number(formId);
  const links = normalizeKioskLinks(rawLinks);
  return tx(() => {
    if (!Number.isInteger(numId) || !db.prepare('SELECT 1 FROM forms WHERE id = ?').get(numId)) {
      const err = new Error('Ročník (databáze) nebyl nalezen.');
      err.status = 404;
      throw err;
    }
    const previous = getKioskLinks(numId);
    kvSet(keyForForm(numId), links);
    audit({
      actor,
      action: 'kiosk_links_update',
      registrationId: null,
      field: keyForForm(numId),
      oldValue: JSON.stringify(previous),
      newValue: JSON.stringify(links),
      note: `Rychlé odkazy kiosku upraveny (${links.length})`
    });
    return links;
  });
}
