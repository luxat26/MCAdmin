// =============================================================================
//  Layer 1 Data Repository: NFC Kiosk Check-in Modes & Custom Stations (ADR-001..004)
// =============================================================================

import { fold, nowLocal } from '../../validate.js';
import { FIELDS } from '../../fields.js';
import { db, tx, audit } from '../../db.js';
import { filterKioskParticipantRow, kioskDisplayName } from './kiosk.repo.js';
import { getPaidTotal } from './payments.repo.js';
import { isNothingToPay, parsePriceNumber, withShownPaymentStatus } from '../../domain/payment-status.js';
import { redactOverrideNote } from '../../domain/audit-visibility.js';

const SYSTEM_KIOSK_MODES = [
  {
    id: 'sys-checkin',
    slug: 'checkin',
    name: 'Dorazil',
    icon: '✅',
    isSystem: true,
    requirePaid: false,
    checkField: '',
    checkExpected: ''
  },
  {
    id: 'sys-tshirt',
    slug: 'tshirt',
    name: 'Trička',
    icon: '👕',
    isSystem: true,
    requirePaid: false,
    checkField: 'tshirt_wanted',
    checkExpected: 'Ano'
  }
];

const VALID_FIELD_KEYS = new Set(FIELDS.map((f) => f.key));

/**
 * Normalizes a raw UID or `/kiosk?uid=...` URL into a clean NFC UID string.
 * @param {unknown} rawUid
 * @returns {string}
 */
function normalizeScannedUid(rawUid) {
  const str = String(rawUid ?? '').trim();
  if (!str) return '';
  const match = str.match(/[?&]uid=([^&#\s]+)/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  return str;
}

/**
 * Checks whether a participant owes nothing: payment_status says paid, or the registration is free.
 * @param {object} row
 * @returns {boolean}
 */
function isParticipantPaid(row) {
  if (isNothingToPay(row)) return true;
  const status = fold(String(row?.payment_status ?? '').trim());
  if (!status) return false;
  if (status.includes('preplat')) return true;
  if (status.includes('nezaplac') || status.includes('ceka') || status.includes('nedoplat')) return false;
  return status.includes('zaplac') || status.includes('uhraz') || status === 'paid' || status === 'ano';
}

/**
 * Extracts a field value from a registration row (including extra_json fallback).
 * @param {object} row
 * @param {string} fieldKey
 * @returns {string}
 */
function readParticipantFieldValue(row, fieldKey) {
  if (!fieldKey) return '';
  if (Object.prototype.hasOwnProperty.call(row, fieldKey) && row[fieldKey] !== undefined && row[fieldKey] !== null) {
    return String(row[fieldKey]).trim();
  }
  if (row?.extra_json) {
    try {
      const extra = JSON.parse(row.extra_json);
      if (extra && extra[fieldKey] !== undefined && extra[fieldKey] !== null) {
        return String(extra[fieldKey]).trim();
      }
    } catch {}
  }
  return '';
}

/**
 * Evaluates whether a participant's field value satisfies a custom mode's expectation.
 * @param {string} actualValue
 * @param {string} expectedValue
 * @returns {boolean}
 */
function matchesFieldExpectation(actualValue, expectedValue) {
  const normActual = fold(String(actualValue ?? '').trim());
  const normExpected = fold(String(expectedValue ?? '').trim());
  if (normExpected) {
    return normActual === normExpected || normActual.includes(normExpected);
  }
  if (!normActual) return false;
  return normActual !== 'ne' && normActual !== 'no' && normActual !== '0' && normActual !== 'false' && normActual !== '-';
}

/**
 * Converts a user-provided Czech mode name into a clean unique URL slug.
 * @param {string} name
 * @returns {string}
 */
function slugifyModeName(name) {
  const base = fold(String(name ?? ''))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `mod-${Date.now()}`;
}

/**
 * Lists built-in system modes and all custom organizer modes with completion counts.
 * @param {{ formId?: number|string|null }} [options={}]
 * @returns {object[]}
 */
export function listKioskModes({ formId = null } = {}) {
  const hasForm = formId && formId !== 'all';
  const formNum = hasForm ? Number(formId) : null;

  const checkinCount = hasForm
    ? db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE form_id = ? AND checked_in_at != ''").get(formNum).n
    : db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE checked_in_at != ''").get().n;

  const tshirtCount = hasForm
    ? db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE form_id = ? AND tshirt_picked_up_at != ''").get(formNum).n
    : db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE tshirt_picked_up_at != ''").get().n;

  const builtIn = [
    { ...SYSTEM_KIOSK_MODES[0], completedCount: checkinCount },
    { ...SYSTEM_KIOSK_MODES[1], completedCount: tshirtCount }
  ];

  const customRows = db.prepare('SELECT * FROM kiosk_modes ORDER BY id ASC').all();
  const countStmt = hasForm
    ? db.prepare(
        `SELECT COUNT(*) AS n FROM kiosk_mode_logs l
         JOIN registrations r ON r.id = l.registration_id
         WHERE l.mode_id = ? AND r.form_id = ?`
      )
    : db.prepare('SELECT COUNT(*) AS n FROM kiosk_mode_logs WHERE mode_id = ?');

  const custom = customRows.map((m) => ({
    id: m.id,
    slug: m.slug,
    name: m.name,
    icon: m.icon || '📌',
    isSystem: false,
    requirePaid: Boolean(m.require_paid),
    checkField: m.check_field || '',
    checkExpected: m.check_expected || '',
    createdBy: m.created_by || '',
    createdAt: m.created_at || '',
    completedCount: hasForm ? countStmt.get(m.id, formNum).n : countStmt.get(m.id).n
  }));

  return [...builtIn, ...custom];
}

/**
 * Creates a new custom organizer scan mode inside tx() with audit logging.
 * @param {{ name: string, icon?: string, requirePaid?: boolean, checkField?: string, checkExpected?: string, actor?: string }} options
 * @returns {object}
 */
export function createKioskMode({
  name,
  icon = '📌',
  requirePaid = false,
  checkField = '',
  checkExpected = '',
  actor = 'Admin'
} = {}) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName || cleanName.length < 2) {
    const err = new Error('Název režimu musí mít alespoň 2 znaky.');
    err.status = 400;
    throw err;
  }
  if (cleanName.length > 60) {
    const err = new Error('Název režimu může mít maximálně 60 znaků.');
    err.status = 400;
    throw err;
  }

  const cleanField = String(checkField ?? '').trim();
  if (cleanField && !VALID_FIELD_KEYS.has(cleanField)) {
    const err = new Error(`Neznámý sloupec pro ověření: ${cleanField}`);
    err.status = 400;
    throw err;
  }

  const cleanIcon = String(icon ?? '📌').trim().slice(0, 8) || '📌';
  const cleanExpected = String(checkExpected ?? '').trim().slice(0, 80);

  return tx(() => {
    let slug = slugifyModeName(cleanName);
    if (slug === 'checkin' || slug === 'tshirt' || slug === 'meal') slug = `${slug}-custom`;
    let candidate = slug;
    let suffix = 2;
    while (db.prepare('SELECT 1 FROM kiosk_modes WHERE slug = ?').get(candidate)) {
      candidate = `${slug}-${suffix++}`;
    }

    const now = nowLocal();
    const info = db
      .prepare(
        `INSERT INTO kiosk_modes (slug, name, icon, require_paid, check_field, check_expected, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(candidate, cleanName, cleanIcon, requirePaid ? 1 : 0, cleanField, cleanExpected, actor, now);

    const created = db.prepare('SELECT * FROM kiosk_modes WHERE id = ?').get(info.lastInsertRowid);
    audit({
      actor,
      action: 'kiosk_mode_create',
      registrationId: null,
      field: 'kiosk_mode',
      oldValue: '',
      newValue: JSON.stringify({ slug: candidate, name: cleanName, requirePaid: Boolean(requirePaid), checkField: cleanField }),
      note: `Vytvořen vlastní Kiosk režim: ${cleanName}`
    });
    return {
      id: created.id,
      slug: created.slug,
      name: created.name,
      icon: created.icon,
      isSystem: false,
      requirePaid: Boolean(created.require_paid),
      checkField: created.check_field,
      checkExpected: created.check_expected,
      createdBy: created.created_by,
      createdAt: created.created_at,
      completedCount: 0
    };
  });
}

/**
 * Deletes a custom organizer scan mode (and cascades its logs) inside tx().
 * @param {number} modeId
 * @param {string} [actor='Admin']
 * @returns {{ deleted: boolean, id: number }}
 */
export function deleteKioskMode(modeId, actor = 'Admin') {
  const numId = Number(modeId);
  if (!Number.isInteger(numId) || numId <= 0) {
    const err = new Error('Neplatné ID režimu (vestavěné režimy nelze smazat).');
    err.status = 400;
    throw err;
  }
  return tx(() => {
    const existing = db.prepare('SELECT * FROM kiosk_modes WHERE id = ?').get(numId);
    if (!existing) {
      const err = new Error('Vlastní režim nebyl nalezen.');
      err.status = 404;
      throw err;
    }
    db.prepare('DELETE FROM kiosk_modes WHERE id = ?').run(numId);
    audit({
      actor,
      action: 'kiosk_mode_delete',
      registrationId: null,
      field: 'kiosk_mode',
      oldValue: JSON.stringify(existing),
      newValue: '',
      note: `Smazán vlastní Kiosk režim: ${existing.name}`
    });
    return { deleted: true, id: numId };
  });
}

/**
 * Returns all completed mode slugs and timestamps for a single participant.
 * @param {number} registrationId
 * @param {string[]} [allowedColumns=[]] permitted columns; exception notes based on others are shortened (ADR-003)
 * @returns {object[]}
 */
export function getParticipantModeLogs(registrationId, allowedColumns = []) {
  const allowed = new Set(allowedColumns);
  const numId = Number(registrationId);
  const row = db.prepare('SELECT id, checked_in_at, tshirt_picked_up_at FROM registrations WHERE id = ?').get(numId);
  if (!row) return [];

  const logs = db
    .prepare(
      `SELECT m.id, m.slug, m.name, m.icon, l.scanned_at, l.scanned_by, l.override_note
       FROM kiosk_mode_logs l
       JOIN kiosk_modes m ON m.id = l.mode_id
       WHERE l.registration_id = ?
       ORDER BY m.id ASC`
    )
    .all(numId);

  return [
    { slug: 'checkin', name: 'Dorazil', icon: '✅', isSystem: true, scannedAt: row.checked_in_at || '', completed: Boolean(row.checked_in_at) },
    { slug: 'tshirt', name: 'Trička', icon: '👕', isSystem: true, scannedAt: row.tshirt_picked_up_at || '', completed: Boolean(row.tshirt_picked_up_at) },
    ...logs.map((l) => ({
      id: l.id,
      slug: l.slug,
      name: l.name,
      icon: l.icon || '📌',
      isSystem: false,
      scannedAt: l.scanned_at || '',
      scannedBy: l.scanned_by || '',
      overrideNote: redactOverrideNote(l.override_note, allowed),
      completed: true
    }))
  ];
}

/**
 * Scans an NFC UID in the given mode ('checkin', 'tshirt', or custom slug) with eligibility & duplicate checks.
 * @param {{ modeSlug: string, nfcUid: string, force?: boolean, actor?: string, allowedColumns?: string[] }} options
 * @returns {object}
 */
export function scanKioskMode({
  modeSlug,
  nfcUid,
  force = false,
  actor = 'Admin',
  allowedColumns = []
} = {}) {
  const allowed = new Set(allowedColumns);
  const cleanSlug = String(modeSlug ?? '').trim().toLowerCase();
  const cleanUid = normalizeScannedUid(nfcUid);
  if (!cleanUid) {
    const err = new Error('Chybí NFC UID kód k ověření.');
    err.status = 400;
    throw err;
  }

  return tx(() => {
    const row = db
      .prepare("SELECT * FROM registrations WHERE LOWER(nfc_uid) = LOWER(?) AND nfc_uid != '' LIMIT 1")
      .get(cleanUid);

    if (!row) {
      return {
        status: 'not_found',
        modeSlug: cleanSlug,
        nfcUid: cleanUid,
        message: `Visačka "${cleanUid}" není spárována s žádným účastníkem.`
      };
    }

    const paid = isParticipantPaid(row);
    const paymentStatus = String(withShownPaymentStatus(row).payment_status || '').trim() || 'Nezadáno';
    const price = parsePriceNumber(row.total_price);
    const amountDue = paid || price === null ? 0 : Math.max(0, price - getPaidTotal(row.id));
    const fullName = `${row.first_name || ''} ${row.last_name || ''}`.trim() || `Účastník #${row.seq_id || row.id}`;
    // Values below leave the server only with the permission for their column (ADR-003).
    const displayName = kioskDisplayName(row, allowedColumns);
    const canSeePayment = allowed.has('payment_status');
    const visibleValue = (key) => (allowed.has(key) ? String(row[key] || '').trim() : null);
    const now = nowLocal();

    const basePayload = {
      modeSlug: cleanSlug,
      nfcUid: row.nfc_uid,
      fullName: displayName,
      paid: canSeePayment ? paid : null,
      paymentStatus: canSeePayment ? paymentStatus : null,
      amountDue: canSeePayment && allowed.has('total_price') ? amountDue : null,
      tshirtWanted: visibleValue('tshirt_wanted'),
      tshirtSize: visibleValue('tshirt_size'),
      tshirtColor: visibleValue('tshirt_color'),
      participant: filterKioskParticipantRow(row, allowedColumns)
    };

    // 1. Built-in: Dorazil (Check-in)
    if (cleanSlug === 'checkin') {
      if (row.checked_in_at) {
        return {
          ...basePayload,
          status: 'already_done',
          scannedAt: row.checked_in_at,
          message: `${displayName} už byl odbaven (Dorazil v ${row.checked_in_at}).`
        };
      }
      db.prepare('UPDATE registrations SET checked_in_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id);
      audit({ actor, action: 'update', registrationId: row.id, field: 'checked_in_at', oldValue: '', newValue: now, note: `${fullName}: Kiosk check-in` });
      const updated = db.prepare('SELECT * FROM registrations WHERE id = ?').get(row.id);
      return {
        ...basePayload,
        participant: filterKioskParticipantRow(updated, allowedColumns),
        status: 'ok',
        scannedAt: now,
        message: `Příchod potvrzen: ${displayName}`
      };
    }

    // 2. Built-in: Výdej trička
    if (cleanSlug === 'tshirt') {
      if (row.tshirt_picked_up_at) {
        return {
          ...basePayload,
          status: 'already_done',
          scannedAt: row.tshirt_picked_up_at,
          message: `${displayName} už tričko převzal (${row.tshirt_picked_up_at}).`
        };
      }
      const wantedNorm = fold(row.tshirt_wanted || '');
      const hasTshirt = wantedNorm === 'ano' || Boolean(row.tshirt_size);
      if (!hasTshirt && !force) {
        return {
          ...basePayload,
          status: 'ineligible',
          reason: 'Účastník nemá objednané tričko.',
          message: `${displayName} nemá v registraci objednané tričko.`
        };
      }
      db.prepare('UPDATE registrations SET tshirt_picked_up_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id);
      audit({ actor, action: 'update', registrationId: row.id, field: 'tshirt_picked_up_at', oldValue: '', newValue: now, note: `${fullName}: Výdej trička${force ? ' (výjimka)' : ''}` });
      const updated = db.prepare('SELECT * FROM registrations WHERE id = ?').get(row.id);
      const specFields = ['tshirt_size', 'tshirt_color'];
      const spec = specFields.map(visibleValue).filter(Boolean).join(' – ')
        || (specFields.every((key) => allowed.has(key)) ? 'Tričko (výjimka)' : '');
      return {
        ...basePayload,
        participant: filterKioskParticipantRow(updated, allowedColumns),
        status: 'ok',
        scannedAt: now,
        override: Boolean(force && !hasTshirt),
        message: spec ? `Vydat tričko: ${spec}` : 'Vydat tričko'
      };
    }

    // 3. Custom organizer mode
    const mode = db.prepare('SELECT * FROM kiosk_modes WHERE slug = ?').get(cleanSlug);
    if (!mode) {
      const err = new Error(`Neznámý režim skenování: ${cleanSlug}`);
      err.status = 404;
      throw err;
    }

    const existingLog = db
      .prepare('SELECT * FROM kiosk_mode_logs WHERE mode_id = ? AND registration_id = ?')
      .get(mode.id, row.id);

    if (existingLog) {
      return {
        ...basePayload,
        modeName: mode.name,
        modeIcon: mode.icon,
        status: 'already_done',
        scannedAt: existingLog.scanned_at,
        message: `${displayName} už má „${mode.name}“ převzato (${existingLog.scanned_at}).`
      };
    }

    const fieldValue = mode.check_field ? readParticipantFieldValue(row, mode.check_field) : '';
    const visibleFieldValue = !mode.check_field || allowed.has(mode.check_field) ? fieldValue : null;
    const reasons = [];
    const visibleReasons = new Set();
    const addReason = (text, column) => {
      reasons.push(text);
      visibleReasons.add(allowed.has(column) ? text : 'Nesplňuje podmínky režimu.');
    };
    if (mode.require_paid && !paid) {
      addReason(`Nemá zaplaceno (stav: ${paymentStatus}).`, 'payment_status');
    }
    if (mode.check_field && !matchesFieldExpectation(fieldValue, mode.check_expected)) {
      const fieldMeta = FIELDS.find((f) => f.key === mode.check_field);
      const fieldLabel = fieldMeta?.label || mode.check_field;
      addReason(`Nesplňuje podmínku „${fieldLabel}“ (hodnota: ${fieldValue || 'prázdné'}).`, mode.check_field);
    }

    if (reasons.length > 0 && !force) {
      const reason = [...visibleReasons].join(' ');
      return {
        ...basePayload,
        modeName: mode.name,
        modeIcon: mode.icon,
        fieldValue: visibleFieldValue,
        status: 'ineligible',
        reason,
        message: `${displayName}: ${reason}`
      };
    }

    const overrideNote = force && reasons.length > 0 ? `Výjimka: ${reasons.join(' ')}` : '';
    db.prepare(
      `INSERT INTO kiosk_mode_logs (mode_id, registration_id, scanned_at, scanned_by, override_note)
       VALUES (?, ?, ?, ?, ?)`
    ).run(mode.id, row.id, now, actor, overrideNote);
    audit({ actor, action: 'kiosk_mode_scan', registrationId: row.id, field: `mode:${mode.slug}`, oldValue: '', newValue: overrideNote ? `${now} (${overrideNote})` : now, note: `${fullName}: ${mode.name}` });

    return {
      ...basePayload,
      modeName: mode.name,
      modeIcon: mode.icon,
      fieldValue: visibleFieldValue,
      status: 'ok',
      scannedAt: now,
      override: Boolean(overrideNote),
      message: `${mode.name} potvrzeno: ${displayName}`
    };
  });
}

/**
 * Manually toggles a mode ('checkin', 'tshirt', or custom slug) for a participant from the detail editor.
 * @param {{ participantId: number, modeSlug: string, completed: boolean, actor?: string, allowedColumns?: string[] }} options
 * @returns {object}
 */
export function toggleParticipantMode({
  participantId,
  modeSlug,
  completed,
  actor = 'Admin',
  allowedColumns = null
} = {}) {
  const numId = Number(participantId);
  const cleanSlug = String(modeSlug ?? '').trim().toLowerCase();
  const markDone = Boolean(completed);

  return tx(() => {
    const existing = db.prepare('SELECT * FROM registrations WHERE id = ?').get(numId);
    if (!existing) {
      const err = new Error('Účastník nebyl nalezen.');
      err.status = 404;
      throw err;
    }

    const now = nowLocal();

    if (cleanSlug === 'checkin') {
      const nextVal = markDone ? (existing.checked_in_at || now) : '';
      db.prepare('UPDATE registrations SET checked_in_at = ?, updated_at = ? WHERE id = ?').run(nextVal, now, numId);
      audit({ actor, action: 'update', registrationId: numId, field: 'checked_in_at', oldValue: existing.checked_in_at || '', newValue: nextVal, note: 'Ruční přepnutí check-in' });
    } else if (cleanSlug === 'tshirt') {
      const nextVal = markDone ? (existing.tshirt_picked_up_at || now) : '';
      db.prepare('UPDATE registrations SET tshirt_picked_up_at = ?, updated_at = ? WHERE id = ?').run(nextVal, now, numId);
      audit({ actor, action: 'update', registrationId: numId, field: 'tshirt_picked_up_at', oldValue: existing.tshirt_picked_up_at || '', newValue: nextVal, note: 'Ruční přepnutí výdeje trička' });
    } else {
      const mode = db.prepare('SELECT * FROM kiosk_modes WHERE slug = ?').get(cleanSlug);
      if (!mode) {
        const err = new Error(`Neznámý režim: ${cleanSlug}`);
        err.status = 404;
        throw err;
      }
      if (markDone) {
        db.prepare(
          `INSERT OR IGNORE INTO kiosk_mode_logs (mode_id, registration_id, scanned_at, scanned_by, override_note)
           VALUES (?, ?, ?, ?, ?)`
        ).run(mode.id, numId, now, actor, 'Ruční označení');
        audit({ actor, action: 'kiosk_mode_toggle', registrationId: numId, field: `mode:${mode.slug}`, oldValue: '', newValue: now, note: `Ruční označení: ${mode.name}` });
      } else {
        db.prepare('DELETE FROM kiosk_mode_logs WHERE mode_id = ? AND registration_id = ?').run(mode.id, numId);
        audit({ actor, action: 'kiosk_mode_toggle', registrationId: numId, field: `mode:${mode.slug}`, oldValue: 'completed', newValue: '', note: `Ruční zrušení: ${mode.name}` });
      }
    }

    const updated = db.prepare('SELECT * FROM registrations WHERE id = ?').get(numId);
    return {
      participant: filterKioskParticipantRow(updated, allowedColumns),
      modeLogs: getParticipantModeLogs(numId, allowedColumns ?? [])
    };
  });
}
