// =============================================================================
//  Layer 1 Data Repository: výdej jídla na kiosku (issue #224, ADR-001, ADR-003)
// =============================================================================

import { nowLocal } from '../../validate.js';
import { normalizeScannedUid } from '../../domain/nfc-uid.js';
import { db, tx, audit } from '../../db.js';
import {
  parseMealEntitlements, normalizeMealChoice, mealLabel, MEAL_DISH_FIELDS
} from '../../domain/kiosk-meals.js';
import { kioskDisplayName } from './kiosk.repo.js';

/** Údaje pro výdejní okénko; každý jde ven jen s právem na svůj sloupec (ADR-003). */
const MEAL_INFO_FIELDS = ['diet', 'allergies', 'meals', 'sobotar_meals'];

function mealInfoFor(row, day, type, allowedColumns) {
  const allowed = new Set(Array.isArray(allowedColumns) ? allowedColumns : []);
  const info = {};
  for (const key of MEAL_INFO_FIELDS) {
    if (allowed.has(key)) info[key] = String(row[key] ?? '').trim();
  }
  const dishField = MEAL_DISH_FIELDS[`${day}:${type}`];
  if (dishField && allowed.has(dishField)) info.dish = String(row[dishField] ?? '').trim();
  return info;
}

/**
 * Pípnutí na výdeji jídla: ověří nárok, zabrání dvojímu výdeji a zapíše výdej v tx().
 * @param {{ nfcUid: string, day: string, type: string, force?: boolean, actor?: string, allowedColumns?: string[] }} options
 * @returns {object} status ok | already_done | ineligible | not_found (+ warning u nečitelného nároku)
 */
export function scanMeal({ nfcUid, day, type, force = false, actor = 'Admin', allowedColumns = [] } = {}) {
  const cleanUid = normalizeScannedUid(nfcUid);
  if (!cleanUid) throw Object.assign(new Error('Chybí NFC UID kód k ověření.'), { status: 400 });
  const choice = normalizeMealChoice(day, type);
  const label = mealLabel(choice.day, choice.type);

  return tx(() => {
    const row = db
      .prepare("SELECT * FROM registrations WHERE LOWER(nfc_uid) = LOWER(?) AND nfc_uid != '' LIMIT 1")
      .get(cleanUid);
    if (!row) {
      return { status: 'not_found', nfcUid: cleanUid, mealDay: choice.day, mealType: choice.type, message: `Visačka "${cleanUid}" není spárována s žádným účastníkem.` };
    }

    const fullName = `${row.first_name || ''} ${row.last_name || ''}`.trim() || `Účastník #${row.seq_id || row.id}`;
    const displayName = kioskDisplayName(row, allowedColumns);
    const base = {
      nfcUid: row.nfc_uid,
      fullName: displayName,
      mealDay: choice.day,
      mealType: choice.type,
      mealLabel: label,
      meal: mealInfoFor(row, choice.day, choice.type, allowedColumns)
    };

    const existing = db
      .prepare('SELECT scanned_at FROM kiosk_meal_logs WHERE registration_id = ? AND meal_day = ? AND meal_type = ?')
      .get(row.id, choice.day, choice.type);
    if (existing) {
      return { ...base, status: 'already_done', scannedAt: existing.scanned_at, message: `${label} už vydáno (${existing.scanned_at}).` };
    }

    const entitlement = parseMealEntitlements(row);
    const entitled = (entitlement.byDay[choice.day] || []).includes(choice.type);
    if (entitlement.known && !entitled && !force) {
      return { ...base, status: 'ineligible', reason: `Nemá objednáno: ${label}.`, message: `${displayName} nemá objednáno: ${label}.` };
    }

    const now = nowLocal();
    const note = !entitlement.known ? 'nárok neověřen' : (!entitled ? 'výjimka' : '');
    db.prepare(`
      INSERT INTO kiosk_meal_logs (registration_id, meal_day, meal_type, scanned_at, scanned_by, override_note)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(row.id, choice.day, choice.type, now, actor, note);
    audit({
      actor,
      action: 'kiosk_meal',
      registrationId: row.id,
      field: 'kiosk_meal',
      oldValue: '',
      newValue: `${choice.day}:${choice.type}`,
      note: `${fullName}: výdej ${label}${note ? ` (${note})` : ''}`
    });
    return {
      ...base,
      status: 'ok',
      scannedAt: now,
      warning: entitlement.known ? '' : 'Nárok nelze z registrace ověřit – zkontrolujte ručně.',
      message: `Vydat: ${label}`
    };
  });
}

/**
 * Počet vydaných porcí pro den + jídlo v ročníku.
 * @param {{ formId?: number|string|null, day: string, type: string }} options
 * @returns {{ issued: number }}
 */
export function countIssuedMeals({ formId = null, day, type } = {}) {
  const choice = normalizeMealChoice(day, type);
  const numForm = Number(formId);
  const row = Number.isInteger(numForm) && numForm > 0
    ? db.prepare(`
        SELECT COUNT(*) AS n FROM kiosk_meal_logs l JOIN registrations r ON r.id = l.registration_id
        WHERE l.meal_day = ? AND l.meal_type = ? AND r.form_id = ?
      `).get(choice.day, choice.type, numForm)
    : db.prepare('SELECT COUNT(*) AS n FROM kiosk_meal_logs WHERE meal_day = ? AND meal_type = ?').get(choice.day, choice.type);
  return { issued: Number(row?.n || 0) };
}
