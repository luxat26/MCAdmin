// =============================================================================
//  Layer 1 Data Repository: podklady pro upomínku k registraci lektorů „Celý MC“
//  (issue #280). Jen čtení; zápis kampaně jde přes recordEmailCampaign.
// =============================================================================

import { db } from '../../db.js';
import { requireCatalog, listRows } from './catalogs.repo.js';
import { listLecturerEmailsByRowIds } from './lecturer-portal.repo.js';

const normalize = (email) => String(email ?? '').trim().toLowerCase();

/**
 * Aktivní (nearchivovaní) lektoři ročníku s e-mailem účtu (null u lektora bez účtu portálu).
 * @param {number} formId
 * @returns {Array<{ rowId: number, name: string, email: string|null, lang: string, stayType: string }>}
 */
export function listEditionLecturers(formId) {
  const catalog = requireCatalog('lecturers', { formId });
  const rows = listRows(catalog.id, { includeArchived: false });
  const emails = listLecturerEmailsByRowIds(rows.map((r) => r.id));
  return rows.map((r) => ({
    rowId: r.id,
    name: String(r.data?.name ?? '').trim(),
    email: emails.get(r.id) || null,
    lang: r.data?.lang === 'en' ? 'en' : 'cs',
    stayType: String(r.data?.stay_type ?? ''),
  }));
}

/** Normalizované e-maily přihlášek ročníku. @param {number} formId @returns {Set<string>} */
export function listRegisteredEmails(formId) {
  const rows = db.prepare("SELECT DISTINCT lower(trim(email)) AS e FROM registrations WHERE form_id = ? AND trim(COALESCE(email, '')) <> ''").all(Number(formId));
  return new Set(rows.map((r) => r.e));
}

/**
 * E-maily, na které už kampaň daného druhu skutečně odešla (simulace se nepočítají).
 * @param {string} kind
 * @returns {Set<string>}
 */
export function listRemindedEmails(kind) {
  const rows = db.prepare(`
    SELECT DISTINCT lower(trim(l.recipient_email)) AS e
    FROM email_logs l JOIN email_campaigns c ON c.id = l.campaign_id
    WHERE c.kind = ? AND l.status = 'sent' AND l.simulated = 0
  `).all(String(kind));
  return new Set(rows.map((r) => r.e));
}

export { normalize as normalizeReminderEmail };
