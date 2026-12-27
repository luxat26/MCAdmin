// =============================================================================
//  Layer 0 Domain: Audit log visibility by column permissions (ADR-003)
// =============================================================================

import { COLUMN_KEYS, FIELDS } from '../fields.js';

const MASK = '•••';
// Vždy viditelné klíče řádku registrace (stejně jako v projectRegistrations).
const ALWAYS_VISIBLE_KEYS = ['id', 'seq_id', 'form_id', 'internal_note'];
// Provozní pole kiosku – nejsou sloupci s právy, v auditu zůstávají čitelná.
const OPERATIONAL_FIELDS = new Set(['checked_in_at', 'tshirt_picked_up_at', 'nfc_uid', 'kiosk_meal']);
// Zpráva na kartě může obsahovat text z Pošty Live s hodnotami libovolných sloupců (#526).
const CARD_MESSAGE_FIELD = 'kiosk_message';
const LIVE_MAIL_DELETE_ACTIONS = new Set(['live_mail_message_delete', 'live_mail_history_delete']);
// Technické klíče řádku registrace, které nejsou osobními údaji.
const META_KEYS = new Set(['updated_at', 'created_at', 'gdpr_consent']);

const allowedSet = (perms) => new Set([...ALWAYS_VISIBLE_KEYS, ...(perms?.columns || [])]);

const seesAllColumns = (allowed) => COLUMN_KEYS.every((key) => allowed.has(key));

const isFieldVisible = (field, allowed) =>
  allowed.has(field) || OPERATIONAL_FIELDS.has(field) || String(field).startsWith('mode:')
  || (field === CARD_MESSAGE_FIELD && seesAllColumns(allowed));

/**
 * Smí uživatel vidět (a tedy i vrátit) hodnoty pole v audit logu? (ADR-003)
 * @param {string} field
 * @param {{ superadmin?: boolean, columns?: string[] }} perms
 */
export function canSeeAuditField(field, perms) {
  if (perms?.superadmin) return true;
  return isFieldVisible(field, allowedSet(perms));
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Nahradí celé výskyty hodnot (ne části slov) maskou. */
const scrub = (text, values) => {
  if (!text) return text;
  let out = String(text);
  const sorted = [...new Set(values.map((v) => String(v ?? '').trim()).filter((v) => v.length >= 2))]
    .sort((a, b) => b.length - a.length);
  for (const v of sorted) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(v)}(?![\\p{L}\\p{N}])`, 'gu'), MASK);
  }
  return out;
};

/**
 * Zkrátí důvod výjimky ze skenu kiosku („Výjimka: … (hodnota: X).“) na „Výjimka“, pokud vychází
 * ze sloupce, který uživatel nesmí vidět (ADR-003).
 * @param {string} text override_note nebo new_value z auditu
 * @param {Set<string>} allowed povolené sloupce
 * @returns {string}
 */
export function redactOverrideNote(text, allowed) {
  const str = String(text ?? '');
  const label = str.match(/Nesplňuje podmínku „(.+?)“ \(hodnota: /)?.[1];
  const fields = FIELDS.filter((f) => f.label === label);
  const fieldHidden = str.includes('Nesplňuje podmínku') && !(fields.length && fields.every((f) => allowed.has(f.key)));
  const paymentHidden = str.includes('Nemá zaplaceno') && !allowed.has('payment_status');
  return fieldHidden || paymentHidden ? str.replace(/Výjimka: [\s\S]*\./, 'Výjimka') : str;
}

const parseJson = (json) => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};

const narrowSnapshot = (json, allowed) => {
  const rec = parseJson(json);
  if (!rec || typeof rec !== 'object') return null;
  return JSON.stringify(Object.fromEntries(Object.entries(rec).filter(([k]) => allowed.has(k))));
};

const hiddenValuesOf = (rec, allowed) => (rec && typeof rec === 'object'
  ? Object.entries(rec)
    .filter(([k]) => !isFieldVisible(k, allowed) && !META_KEYS.has(k))
    .map(([, v]) => v)
  : []);

/**
 * Skryje hodnoty sloupců registrace, které uživatel nesmí vidět (ADR-003).
 * Superadmin dostane řádky beze změny.
 * @param {object[]} rows řádky audit_log
 * @param {{ superadmin?: boolean, columns?: string[] }} perms
 * @param {Map<number, object>} [recordsById] registrace (nebo snapshot smazání) pro řádky s registration_id
 * @returns {object[]}
 */
export function maskAuditRows(rows, perms, recordsById = new Map()) {
  if (perms?.superadmin) return rows;
  const allowed = allowedSet(perms);
  const canSeeSubjects = seesAllColumns(allowed);
  return rows.map((row) => {
    if (LIVE_MAIL_DELETE_ACTIONS.has(row.action) && !canSeeSubjects) {
      return { ...row, note: String(row.note ?? '').replace(/„[\s\S]*“/, `„${MASK}“`) };
    }
    if (row.action === 'catalog_cascade' && row.old_value) {
      const items = parseJson(row.old_value);
      return Array.isArray(items)
        ? { ...row, old_value: JSON.stringify(items.filter((c) => isFieldVisible(c?.field, allowed))) }
        : { ...row, old_value: null };
    }
    if (row.registration_id == null) return row;
    const out = { ...row };
    const hidden = hiddenValuesOf(recordsById.get(Number(row.registration_id)), allowed);
    if (row.action === 'delete' && row.old_value) {
      hidden.push(...hiddenValuesOf(parseJson(row.old_value), allowed));
      out.old_value = narrowSnapshot(row.old_value, allowed);
    } else if (row.field && !isFieldVisible(row.field, allowed)) {
      hidden.push(row.old_value, row.new_value);
      out.old_value = row.old_value == null ? null : MASK;
      out.new_value = row.new_value == null ? null : MASK;
    }
    if (row.action === 'kiosk_mode_scan') out.new_value = redactOverrideNote(row.new_value, allowed);
    out.note = scrub(row.note, hidden);
    return out;
  });
}

/**
 * Výsledek Time-Travel pro ne-superadmina bez hodnot a jmen (frontend čte jen count).
 * @param {object|null} result
 * @param {{ superadmin?: boolean }} perms
 */
export function redactRevertResult(result, perms) {
  if (perms?.superadmin || !result) return result;
  const pick = (r) => ({ type: r?.type, id: r?.id, ...(r?.seqId != null ? { seqId: r.seqId } : {}) });
  if (Array.isArray(result.results)) {
    return { targetId: result.targetId, count: result.count, skipped: result.skipped };
  }
  return pick(result);
}
