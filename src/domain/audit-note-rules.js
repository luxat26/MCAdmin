// =============================================================================
//  Layer 0 Domain: Which audit_log texts may a column-restricted admin read (ADR-003, #350)
//
//  The stored note is never compared with participant data: that would miss earlier values and let
//  an admin confirm a guess. Every known action declares the shape of its note and the columns it
//  is built from; a note of any other shape and every unknown action is masked as a whole.
// =============================================================================

import { FIELDS } from '../fields.js';

export const AUDIT_MASK = '•••';

const NAME = ['first_name', 'last_name'];
const ALL_COLUMNS = 'all';

/**
 * Rule: `[pattern, columns, masked]`. The note stays as stored when all `columns` are visible
 * (`ALL_COLUMNS` = never for a restricted admin), otherwise `masked` replaces it (`$n` = captured safe parts).
 */
const DELETED_SUBJECT = [[/^(Smazána [^„]*#\d+ \(„)[\s\S]*(“(?:, \d+ příjemců)?\))$/, ALL_COLUMNS, `$1${AUDIT_MASK}$2`]];
const PAYMENT_TEXT = [[/^(Platba #\d+ \()[\s\S]*(\) (?:přiřazena ručně|ignorována))$/, [...NAME, 'total_price', 'payment_status'], `$1${AUDIT_MASK}$2`, 'canPayments']];
const LECTURER_NAME = [[/^((?:Odeslání|Aktualizace) lektorského portálu: )[\s\S]*?( \(\d+ workshopů\))?$/, NAME, `$1${AUDIT_MASK}$2`]];
const NAME_PREFIX = `${AUDIT_MASK}: $1`;

/** Actions about one registration: their old/new values follow the visibility of `field`. */
const REGISTRATION_ACTIONS = {
  create: [
    [/^(Vytvořeno v adminu: )[\s\S]*( \([^()]* #\d+\))$/, NAME, `$1${AUDIT_MASK}$2`],
    [/^[\s\S]*( \([^()]* #\d+\))$/, NAME, `${AUDIT_MASK}$1`],
  ],
  delete: [
    [/^Vráceno vytvoření účastníka #\d+ z auditu #\d+ \(smazáno\)$/, []],
    [/^(Hromadné smazání: |Smazání databáze #\d+: |)[\s\S]*( \(#\d+\))$/, NAME, `$1${AUDIT_MASK}$2`],
  ],
  update: [
    [/^Interní poznámka \(lokální, nesynchronizuje se do Sheets\)$/, []],
    [/^Platby: automatický přepočet$/, []],
    [/^Místo ve společné místnosti mezitím dostal jiný účastník\.$/, []],
    [/^Ruční přepnutí (?:check-in|výdeje trička)$/, []],
    [/^[\s\S]*: (NFC UID \([^()]* → [^()]*\)|Osobní vzkaz na kiosek|Prezence Check-in \((?:Dorazil|Zrušeno)\)|Recepční NFC Check-in \([^()]*\)|Kiosk check-in|Výdej trička(?: \(výjimka\))?)$/, NAME, NAME_PREFIX],
  ],
  conflict: [],
  revert: [
    [/^(Obnoven smazaný účastník #\d+ \()[\s\S]*(\) z auditu #\d+[^()]*)$/, NAME, `$1${AUDIT_MASK}$2`],
  ],
  kiosk_meal: [[/^[\s\S]*: (výdej [^:]*)$/, NAME, NAME_PREFIX]],
  kiosk_mode_scan: [[/^[\s\S]*: ([^:]*)$/, NAME, NAME_PREFIX]],
  kiosk_mode_toggle: [[/^Ruční (?:označení|zrušení): /, []]],
  live_mail_message_delete: DELETED_SUBJECT,
};

/** Actions with only configuration, counts and IDs, or with a slot for a hidden text. */
const SYSTEM_RULES = {
  email_history_delete: DELETED_SUBJECT,
  live_mail_history_delete: DELETED_SUBJECT,
  payments_assign: PAYMENT_TEXT,
  payments_ignore: PAYMENT_TEXT,
  lecturer_portal_submit: LECTURER_NAME,
  lecturer_portal_update: LECTURER_NAME,
  catalog_attachment_share: [[/^((?:Nesdíleno|Sdíleno) s účastníky: „)[\s\S]*(“ \(workshop #\d+\))$/, [], `$1${AUDIT_MASK}$2`, 'canCatalogs']],
  catalog_attachment_delete: [[/^(Smazané přílohy: )[\s\S]*$/, [], `$1${AUDIT_MASK}`, 'canCatalogs']],
};

const OPEN_ACTIONS = new Set([
  'backup', 'current_edition_change', 'custom_field_cleanup', 'custom_field_create', 'custom_field_delete',
  'custom_field_update', 'drive_connect', 'email_bulk', 'email_config_update', 'email_history_clear_sim',
  'email_lecturer_reminder', 'email_template_delete', 'email_template_save', 'email_test', 'export', 'export_sheets',
  'force_push', 'form_create', 'form_delete', 'form_rules_update', 'form_update', 'kiosk_links_update',
  'kiosk_mode_create', 'kiosk_mode_delete', 'lecturer_account_deleted', 'lecturer_lookup_link_issued',
  'lecturer_lookup_token_promoted', 'lecturer_portal_schema', 'lecturer_token_rotated', 'live_mail_bulk',
  'live_mail_template_delete', 'live_mail_template_save', 'payments_import', 'payments_release', 'payments_revert',
  'rollback_point', 'seed', 'user_approved', 'user_deleted', 'user_permissions', 'user_signup', 'view_sync_paused',
  'view_sync_stopped',
]);

/** Actions masked by their own code in audit-visibility.js. */
const STRUCTURED_ACTIONS = ['catalog_cascade', 'catalog_change', 'email_autoconfirm'];

/** @returns {boolean} True if somebody decided what a restricted admin may read about the action. */
export const isKnownAuditAction = (action) => Object.hasOwn(REGISTRATION_ACTIONS, action)
  || Object.hasOwn(SYSTEM_RULES, action) || OPEN_ACTIONS.has(action) || STRUCTURED_ACTIONS.includes(action);

/** @returns {boolean} True if old/new values of the action are values of the registration column `field`. */
export const isRegistrationAction = (action) => Object.hasOwn(REGISTRATION_ACTIONS, action);

const workshopFields = () => FIELDS.filter((f) => f.key.startsWith('ws_block')).map((f) => f.key);

/** Columns whose values repeat the rows of a built-in catalog without being filled from it directly. */
const RELATED_COLUMNS = {
  blocks: workshopFields,
  workshops: workshopFields,
  lecturers: () => [...NAME, 'email'],
  rooms: () => [],
  pricing: () => [],
  rooms_accommodation: () => FIELDS.filter((f) => f.key.startsWith('accommodation_')).map((f) => f.key),
};

/** Registration columns that repeat values of the catalog, null = unknown (own catalog without a column). */
function catalogColumns(slug) {
  const direct = FIELDS.filter((f) => f.catalogSource?.catalog === slug).map((f) => f.key);
  const related = Object.hasOwn(RELATED_COLUMNS, slug) ? RELATED_COLUMNS[slug]() : null;
  return direct.length || related ? [...direct, ...(related || [])] : null;
}

/**
 * May a restricted admin read the values of a `catalog_change` entry?
 * @param {string|null} field `catalog:<form>:<slug>`, `catalog:<form>:structure` or `catalogs_live`
 * @param {(key: string) => boolean} isVisible
 */
export function isCatalogChangeVisible(field, isVisible) {
  const key = String(field ?? '');
  if (key === 'catalogs_live' || /^catalog:\d+:structure$/.test(key)) return true;
  const columns = catalogColumns(key.match(/^catalog:\d+:(.+)$/)?.[1]);
  return Boolean(columns) && columns.every(isVisible);
}

/** Any e-mail in a readable note, e.g. in place of a missing name (punctuation after it stays). */
const maskEmails = (text) => text.replace(/[^\s(„<]\S*@\S+?(?=[)“>:;,]*(?:\s|$))/g, AUDIT_MASK);

/**
 * Note of an entry as a restricted admin may read it.
 * @param {{ action: string, note?: string|null }} row
 * @param {(key: string) => boolean} isVisible
 * @param {object} perms
 * @returns {string|null}
 */
export function maskAuditNote({ action, note }, isVisible, perms) {
  if (note == null || note === '') return note;
  const text = String(note);
  const readableText = isVisible('email') ? text : maskEmails(text);
  if (OPEN_ACTIONS.has(action)) return readableText;
  for (const [pattern, columns, masked, permission] of REGISTRATION_ACTIONS[action] || SYSTEM_RULES[action] || []) {
    if (!pattern.test(text)) continue;
    const readable = columns !== ALL_COLUMNS && columns.every(isVisible) && (!permission || perms?.[permission]);
    return readable ? readableText : text.replace(pattern, masked);
  }
  return AUDIT_MASK;
}
