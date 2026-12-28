// =============================================================================
//  Layer 0 Domain: Audit log visibility by column permissions (ADR-003)
// =============================================================================

import { COLUMN_KEYS, FIELDS } from '../fields.js';
import {
  AUDIT_MASK as MASK, isCatalogChangeVisible, isKnownAuditAction, isRegistrationAction, maskAuditNote,
} from './audit-note-rules.js';

// Vždy viditelné klíče řádku registrace (stejně jako v projectRegistrations).
const ALWAYS_VISIBLE_KEYS = ['id', 'seq_id', 'form_id', 'internal_note'];
// Provozní pole kiosku – nejsou sloupci s právy, v auditu zůstávají čitelná.
const OPERATIONAL_FIELDS = new Set(['checked_in_at', 'tshirt_picked_up_at', 'nfc_uid', 'kiosk_meal']);
// Zpráva na kartě může obsahovat text z Pošty Live s hodnotami libovolných sloupců (#526).
const CARD_MESSAGE_FIELD = 'kiosk_message';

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

/** Akce lektorů nese v autorovi jejich e-mail; vidí ho jen správce číselníků nebo sloupce e-mail. */
export const LECTURER_ACTOR_PREFIX = 'Lektor (';
export const MASKED_LECTURER_ACTOR = `${LECTURER_ACTOR_PREFIX}${MASK})`;

/** @param {{ superadmin?: boolean, columns?: string[], canCatalogs?: boolean }} perms */
export const canSeeLecturerActor = (perms) =>
  Boolean(perms?.superadmin || perms?.canCatalogs || perms?.columns?.includes('email'));

const maskActor = (actor, perms) =>
  (!canSeeLecturerActor(perms) && String(actor ?? '').startsWith(LECTURER_ACTOR_PREFIX) ? MASKED_LECTURER_ACTOR : actor);

const maskValue = (value) => (value == null ? null : MASK);

/** Kaskáda číselníku jen za viditelné sloupce: z ostatních nesmí být poznat hodnota, počet ani účastníci. */
function maskCascade(row, isVisible) {
  const items = parseJson(row.old_value);
  if (Array.isArray(items) && items.length && items.every((c) => isVisible(c?.field))) return row;
  const visible = Array.isArray(items) ? items.filter((c) => isVisible(c?.field)) : [];
  const note = String(row.note ?? '');
  const total = visible.reduce((n, c) => n + (Number(c.count) || 0), 0);
  const catalog = note.match(/^(Číselník „[^“]*“: )(přejmenování|nový zápis možnosti) „/);
  const reason = note.match(/^(?:Vrácení auditu|Návrat v čase k auditu) #\d+: /)?.[0];
  let out = `${catalog?.[1] || reason || ''}${MASK}`;
  if (visible.length && catalog) {
    out = `${catalog[1]}${catalog[2]} „${visible[0].from}“ → „${visible[0].to}“ přepsáno u ${total} hodnot v registracích.`;
  } else if (visible.length && reason) {
    out = `${reason}${total} starých názvů z číselníků přeloženo na aktuální.`;
  }
  return {
    ...row,
    old_value: Array.isArray(items) ? JSON.stringify(visible) : null,
    new_value: row.new_value == null ? null : (visible[0]?.to ?? MASK),
    note: out,
  };
}

/** Změna číselníku, jehož hodnoty se opisují do skrytého sloupce. */
const maskCatalogChange = (row, isVisible) => (isCatalogChangeVisible(row.field, isVisible) ? row : {
  ...row,
  old_value: maskValue(row.old_value),
  new_value: maskValue(row.new_value),
  note: `${String(row.note ?? '').match(/^Číselník „[^“]*“: /)?.[0] || ''}${MASK}`,
});

/** Potvrzovací e-mail: adresa, VS a cena se řídí každá svým sloupcem. */
function maskAutoconfirmNote(note, isVisible) {
  const m = String(note ?? '').match(
    /^(\[Simulace\] Potvrzovací e-mail pro |Potvrzovací e-mail odeslán na )([\s\S]*?)( jen simulován – nic neodesláno)? \(VS: ([^(),]*), ([^()]*) Kč\)( \[Simulace\])?$/
  );
  if (!m) return MASK;
  const pick = (column, value) => (isVisible(column) ? value : MASK);
  return `${m[1]}${pick('email', m[2])}${m[3] || ''} (VS: ${pick('variable_symbol', m[4])}, ${pick('total_price', m[5])} Kč)${m[6] || ''}`;
}

/** Hodnoty a poznámka záznamu o registraci podle viditelnosti jeho pole. */
function maskRegistrationRow(row, { allowed, isVisible, perms, canSeeNotes }) {
  const out = { ...row };
  const fieldHidden = Boolean(row.field) && !isVisible(row.field);
  if (row.action === 'delete' && row.old_value) {
    out.old_value = narrowSnapshot(row.old_value, allowed);
  } else if (fieldHidden || (!row.field && !canSeeNotes)) {
    out.old_value = maskValue(row.old_value);
    out.new_value = maskValue(row.new_value);
  }
  if (row.action === 'kiosk_mode_scan') out.new_value = redactOverrideNote(row.new_value, allowed);
  if (row.action === 'revert' && row.field) {
    if (fieldHidden) {
      const auditRef = String(row.note ?? '').match(/ z auditu #\d+$/)?.[0] || '';
      out.note = `Vrácena změna pole „${row.field}“ na hodnotu „${MASK}“${auditRef}`;
    }
  } else if (!canSeeNotes) {
    out.note = row.action === 'email_autoconfirm' ? maskAutoconfirmNote(row.note, isVisible) : maskAuditNote(row, isVisible, perms);
  }
  return out;
}

/**
 * Skryje v auditu hodnoty sloupců registrace, které uživatel nesmí vidět (ADR-003). Uložený záznam se
 * nemění. Text se nikdy neporovnává s daty účastníka: dřívější hodnoty by zůstaly vidět a šlo by si ověřit
 * tip. Neznámá akce se omezenému správci zamaskuje celá, pravidla známých jsou v audit-note-rules.js.
 * @param {object[]} rows řádky audit_log
 * @param {{ superadmin?: boolean, columns?: string[], canCatalogs?: boolean, canPayments?: boolean }} perms
 * @returns {object[]}
 */
export function maskAuditRows(rows, perms) {
  if (perms?.superadmin) return rows;
  const allowed = allowedSet(perms);
  const canSeeNotes = seesAllColumns(allowed);
  const isVisible = (field) => isFieldVisible(field, allowed);
  const maskRow = (row) => {
    if (row.action === 'catalog_cascade') return maskCascade(row, isVisible);
    if (!canSeeNotes && !isKnownAuditAction(row.action)) {
      return { ...row, old_value: maskValue(row.old_value), new_value: maskValue(row.new_value), note: maskValue(row.note) };
    }
    if (row.registration_id != null || isRegistrationAction(row.action) || row.action === 'email_autoconfirm') {
      return maskRegistrationRow(row, { allowed, isVisible, perms, canSeeNotes });
    }
    if (canSeeNotes) return row;
    if (row.action === 'catalog_change') return maskCatalogChange(row, isVisible);
    if (row.action === 'catalog_attachment_delete' && !perms?.canCatalogs) {
      return { ...row, old_value: maskValue(row.old_value), new_value: maskValue(row.new_value), note: maskAuditNote(row, isVisible, perms) };
    }
    return { ...row, note: maskAuditNote(row, isVisible, perms) };
  };
  return rows.map((row) => ({ ...maskRow(row), actor: maskActor(row.actor, perms) }));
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
