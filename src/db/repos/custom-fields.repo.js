// =============================================================================
//  Layer 1 Data Repository: Custom Registration Fields (vlastní pole formuláře)
// =============================================================================

import { db, tx, audit, allRegistrations, kvGet, kvSet, bumpSheetsSyncRevision } from '../../db.js';
import { COLUMN_KEYS, FIELDS, RESERVED_FIELD_KEYS } from '../../fields.js';
import { removeFieldFromRules, removeFieldFromView } from '../../domain/field-references.js';
import { buildFieldGroups } from '../../domain/form-rules.js';
import { fold, normalizeFormInput, nowLocal } from '../../validate.js';
import { syncRegistrationColumns } from '../migrations.js';
import { findCatalog, listColumns } from './catalogs.repo.js';
import { getCurrentEditionFormId } from './forms.repo.js';
import { getFormRules, saveFormRules } from './form-rules.repo.js';

const VALID_CUSTOM_TYPES = ['text', 'textarea', 'select', 'bool', 'number', 'date', 'email', 'tel'];
const VALID_CUSTOM_GROUPS = ['personal', 'address', 'event', 'logistics', 'emergency', 'other'];

function parseStoredCatalogSource(raw) {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === 'object' && parsed.catalog) {
      return {
        catalog: String(parsed.catalog),
        column: String(parsed.column || 'name'),
      };
    }
  } catch {}
  return null;
}

function normalizeCustomCatalogSource(raw, formId = null) {
  if (raw === null || raw === undefined || raw === '' || raw === false) return null;
  if (typeof raw !== 'object') throw new Error('Zvolená tabulka číselníku neexistuje.');
  const targetFormId = Number(formId) > 0 ? Number(formId) : getCurrentEditionFormId();
  const cat = findCatalog(String(raw.catalog || '').trim(), { formId: targetFormId });
  if (!cat) throw new Error('Zvolená tabulka číselníku neexistuje.');
  const textCols = listColumns(cat.id).filter((c) => c.type === 'text' || c.type === 'select');
  if (!textCols.length) {
    throw new Error(`Tabulka „${cat.name}“ nemá žádný textový ani výběrový sloupec pro možnosti formuláře.`);
  }
  const wantedCol = String(raw.column || '').trim();
  const col = wantedCol
    ? textCols.find((c) => c.key === wantedCol)
    : (textCols.find((c) => c.key === 'name') || textCols[0]);
  if (!col) {
    throw new Error(`Sloupec „${wantedCol}“ v tabulce „${cat.name}“ neexistuje nebo není typu Text/Výběr.`);
  }
  return { catalog: cat.slug, column: col.key };
}

function normalizeOptionsList(options) {
  if (Array.isArray(options)) {
    return options.map((o) => String(o).trim()).filter(Boolean);
  }
  const raw = String(options || '');
  const parts = raw.includes('\n') ? raw.split('\n') : raw.split(',');
  return parts.map((o) => o.trim()).filter(Boolean);
}

function hydrateCustomFieldRow(r) {
  let options = [];
  try { options = JSON.parse(r.options || '[]'); } catch {}
  return {
    ...r,
    required: !!r.required,
    sensitive: !!r.sensitive,
    options: Array.isArray(options) ? options : [],
    catalogSource: parseStoredCatalogSource(r.catalog_source),
  };
}

// Vlastní otázka patří ročníku, ve kterém vznikla; ostatní ji mají ve fieldsConfig jako smazanou (#196).
const HIDDEN_IN_FORM = { deleted: true, enabled: false };

function readFormConfigs() {
  return db.prepare('SELECT id, fields_config FROM forms ORDER BY id ASC').all().map((f) => {
    let cfg = {};
    try { cfg = JSON.parse(f.fields_config || '{}') || {}; } catch {}
    return { id: Number(f.id), cfg };
  });
}

function writeFormConfig(formId, cfg) {
  db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify(cfg), formId);
}

/** Klíče sloupců uložené v právech všech uživatelů (i sloupců, které už neexistují). */
function readGrantedColumnKeys() {
  const keys = new Set();
  for (const u of db.prepare('SELECT columns FROM users').all()) {
    try { for (const k of JSON.parse(u.columns || '[]')) keys.add(k); } catch {}
  }
  return keys;
}

const notFound = (message) => Object.assign(new Error(message), { status: 404 });

const parseJson = (raw) => { try { return JSON.parse(raw); } catch { return null; } };

/**
 * Rozhodovala otázka o tom, které řádky zapíše list bez známého vlastníka (export z doby před #345)?
 * Filtrem, nebo hledáním, které účastníka našlo jen v ní, i když se do listu neexportuje.
 */
function decidesOwnerlessRows(sv, key) {
  if (!sv || sv.ownerUserId || sv.viewId) return false;
  if (Object.hasOwn(sv.filters || {}, key)) return true;
  const exported = sv.allowedColumns || sv.columns || [];
  const needle = fold(sv.q).trim();
  if (!needle || exported.includes(key)) return false;
  return allRegistrations(Number(sv.formId) || 1).some((r) =>
    fold(r[key]).includes(needle) && !exported.some((k) => fold(r[k]).includes(needle)));
}

/**
 * Odstraní smazanou otázku z práv, pravidel všech ročníků, uložených pohledů a listů Sheets (#357).
 * List bez vlastníka, jehož řádky otázka určovala, zůstane pozastavený do nového exportu.
 * Nečitelný JSON nechá být. Volat uvnitř tx(); audit nese jen ID a pravidla, ne filtry pohledů (ADR-003).
 * @param {string} key
 * @param {string} actor
 * @param {Map<number, object|undefined>} overrides nastavení otázky v ročnících před smazáním
 */
function removeCustomFieldReferences(key, actor, overrides) {
  const removed = { users: [], rules: [], views: [], sheets: [] };
  for (const u of db.prepare('SELECT id, columns FROM users ORDER BY id').all()) {
    const cols = parseJson(u.columns);
    if (!Array.isArray(cols) || !cols.includes(key)) continue;
    db.prepare('UPDATE users SET columns = ? WHERE id = ?').run(JSON.stringify(cols.filter((k) => k !== key)), u.id);
    removed.users.push(u.id);
  }
  for (const { id } of db.prepare('SELECT id FROM forms ORDER BY id').all()) {
    const rules = getFormRules(id);
    const override = { [key]: overrides.get(Number(id)) };
    const next = removeFieldFromRules(rules, key, {
      emptyValue: normalizeFormInput({}, override)[key],
      group: buildFieldGroups(FIELDS, override)[key],
    });
    if (next === rules) continue;
    saveFormRules(id, next);
    removed.rules.push({ formId: Number(id), rules });
  }
  for (const v of db.prepare('SELECT id, config FROM saved_views ORDER BY id').all()) {
    const cfg = parseJson(v.config);
    const next = removeFieldFromView(cfg, key, { sortKey: 'sortBy', dirKey: 'sortDir' });
    if (next === cfg) continue;
    db.prepare('UPDATE saved_views SET config = ? WHERE id = ?').run(JSON.stringify(next), v.id);
    removed.views.push(v.id);
  }
  const synced = kvGet('synced_view_sheets', []);
  if (Array.isArray(synced)) {
    const next = synced.map((sv) => {
      const cleaned = removeFieldFromView(sv, key, { sortKey: 'sort', dirKey: 'dir' });
      return decidesOwnerlessRows(sv, key) ? { ...cleaned, needsNewExport: true } : cleaned;
    });
    removed.sheets = synced.filter((sv, i) => sv !== next[i]).map((sv) => String(sv.tabName || ''));
    if (removed.sheets.length) kvSet('synced_view_sheets', next);
  }
  if (!Object.values(removed).some((list) => list.length)) return;
  audit({
    actor,
    action: 'custom_field_cleanup',
    field: key,
    oldValue: JSON.stringify(removed),
    note: `Úklid po smazané otázce ${key}: práva uživatelů ${removed.users.length}, pravidla ročníků ${removed.rules.length}, uložené pohledy ${removed.views.length}, listy Google Sheets ${removed.sheets.length}`,
  });
}

const resolveFormId = (formId) => (Number(formId) > 0 ? Number(formId) : getCurrentEditionFormId());

/**
 * Vrátí seznam všech vlastních polí definovaných v databázi.
 * @returns {object[]}
 */
export function listCustomFields() {
  return db.prepare('SELECT * FROM custom_fields ORDER BY id ASC').all().map(hydrateCustomFieldRow);
}

/**
 * Vytvoří nové vlastní pole a přidá sloupec do registrations. Běžné pole hned přidělí adminům s právem
 * tvorby/úprav; citlivé vidí jen superadmin, dokud sloupec někomu nepřidělí ručně (ADR-003, #458).
 * @param {object} [opts={}]
 * @param {string} opts.label
 * @param {string} [opts.key]
 * @param {string} [opts.type='text']
 * @param {boolean} [opts.required=false]
 * @param {string} [opts.group='other']
 * @param {string[]|string} [opts.options=[]]
 * @param {string} [opts.placeholder='']
 * @param {string} [opts.formLabel='']
 * @param {boolean} [opts.sensitive=false]
 * @param {{ catalog: string, column?: string }|null} [opts.catalogSource=null]
 * @returns {string} Vygenerovaný nebo normalizovaný klíč sloupce
 */
export function createCustomField({
  label,
  key,
  type = 'text',
  required = false,
  group = 'other',
  options = [],
  placeholder = '',
  formLabel = '',
  sensitive = false,
  catalogSource = null,
  formId = null,
} = {}) {
  const cleanLabel = String(label || '').trim().slice(0, 80);
  if (!cleanLabel) throw new Error('Zadejte název otázky/pole.');

  return tx(() => {
    let baseKey = String(key || cleanLabel)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);

    if (!baseKey || !/^[a-z]/.test(baseKey)) baseKey = 'custom_' + (baseKey || 'pole');
    if (!baseKey.startsWith('custom_') && (COLUMN_KEYS.includes(baseKey) || RESERVED_FIELD_KEYS.has(baseKey))) {
      baseKey = 'custom_' + baseKey;
    }
    // Fyzicky ponechaný sloupec smazané otázky (s daty minulého ročníku) se nesmí znovu použít.
    const physicalCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name));
    // Citlivá otázka nesmí převzít ani klíč, který někomu zůstal v právech po smazané otázce (#458).
    const grantedKeys = sensitive ? readGrantedColumnKeys() : new Set();
    let finalKey = baseKey;
    let suffix = 2;
    while (COLUMN_KEYS.includes(finalKey) || physicalCols.has(finalKey) || grantedKeys.has(finalKey)) {
      finalKey = `${baseKey}_${suffix++}`;
    }

    const finalType = VALID_CUSTOM_TYPES.includes(type) ? type : 'text';
    const finalGroup = VALID_CUSTOM_GROUPS.includes(group) ? group : 'other';
    const optsArray = normalizeOptionsList(options);
    const normSource = finalType === 'select' ? normalizeCustomCatalogSource(catalogSource, formId) : null;

    db.prepare(`
      INSERT INTO custom_fields (key, label, type, required, group_name, options, catalog_source, placeholder, form_label, sensitive, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      finalKey,
      cleanLabel,
      finalType,
      required ? 1 : 0,
      finalGroup,
      JSON.stringify(optsArray),
      normSource ? JSON.stringify(normSource) : '',
      String(placeholder || '').trim().slice(0, 120),
      String(formLabel || cleanLabel).trim().slice(0, 140),
      sensitive ? 1 : 0,
      nowLocal()
    );

    const ownerFormId = resolveFormId(formId);
    for (const f of readFormConfigs()) {
      if (f.id === ownerFormId) {
        // Stará konfigurace stejného klíče (smazáno a znovu vytvořeno) nesmí novou otázku skrýt ani přejmenovat.
        if (finalKey in f.cfg) {
          const { [finalKey]: _stale, ...rest } = f.cfg;
          writeFormConfig(f.id, rest);
        }
        continue;
      }
      writeFormConfig(f.id, { ...f.cfg, [finalKey]: { ...(f.cfg[finalKey] || {}), ...HIDDEN_IN_FORM } });
    }

    syncRegistrationColumns(db);

    // Automaticky přidáme nový sloupec i aktivním adminům, kteří mají povolené úpravy/tvorbu (citlivý nikomu)
    try {
      const users = sensitive ? [] : db.prepare("SELECT id, columns FROM users WHERE role = 'admin' AND (can_create = 1 OR can_edit = 1)").all();
      for (const u of users) {
        let cols = [];
        try { cols = JSON.parse(u.columns || '[]'); } catch {}
        if (Array.isArray(cols) && !cols.includes(finalKey)) {
          cols.push(finalKey);
          db.prepare('UPDATE users SET columns = ? WHERE id = ?').run(JSON.stringify(cols), u.id);
        }
      }
    } catch {}

    bumpSheetsSyncRevision();
    return finalKey;
  });
}

/**
 * Upraví typ, ruční možnosti nebo napojení na číselník vlastního pole, které ročník `formId` používá.
 * @param {string} key
 * @param {{ type?: string, options?: string[]|string, catalogSource?: { catalog: string, column?: string }|null, formId?: number|null }} [updates={}]
 * @returns {object} Aktualizované hydratované vlastní pole
 */
export function updateCustomField(key, { type, options, catalogSource, formId = null } = {}) {
  return tx(() => {
    const existing = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get(key);
    if (!existing) throw notFound('Toto vlastní pole neexistuje.');
    const targetFormId = resolveFormId(formId);
    if (readFormConfigs().find((f) => f.id === targetFormId)?.cfg[key]?.deleted) {
      throw notFound('Tuto otázku vybraný ročník nepoužívá.');
    }

    const nextType = VALID_CUSTOM_TYPES.includes(type) ? type : existing.type;
    let existingOptions = [];
    try { existingOptions = JSON.parse(existing.options || '[]'); } catch {}
    const nextOptions = options !== undefined ? normalizeOptionsList(options) : existingOptions;
    const nextSource = nextType !== 'select'
      ? null
      : (catalogSource !== undefined ? normalizeCustomCatalogSource(catalogSource, formId) : parseStoredCatalogSource(existing.catalog_source));

    db.prepare('UPDATE custom_fields SET type = ?, options = ?, catalog_source = ? WHERE key = ?').run(
      nextType,
      JSON.stringify(nextOptions),
      nextSource ? JSON.stringify(nextSource) : '',
      key
    );

    syncRegistrationColumns(db);
    bumpSheetsSyncRevision();
    const updated = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get(key);
    return hydrateCustomFieldRow(updated);
  });
}

/**
 * Odebere vlastní otázku z jednoho formuláře (ročníku). Definici smaže, až ji nepoužívá žádný
 * formulář; sloupec v `registrations` fyzicky odstraní jen tehdy, když je ve všech registracích prázdný (#196).
 * S definicí zmizí i odkazy na otázku v právech, pravidlech, pohledech a listech Sheets (#357).
 * @param {string} key
 * @param {{ formId?: number|null, actor?: string }} [opts={}]
 * @returns {{ removed: boolean, columnDropped: boolean }}
 */
export function deleteCustomField(key, { formId = null, actor = 'Systém' } = {}) {
  return tx(() => {
    const existing = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get(key);
    if (!existing) throw notFound('Toto vlastní pole neexistuje (standardní pole nelze smazat, pouze vypnout ve formuláři).');
    const targetFormId = resolveFormId(formId);
    const forms = readFormConfigs();
    const overrides = new Map(forms.map((f) => [f.id, f.cfg[key]]));
    const target = forms.find((f) => f.id === targetFormId);
    if (target) {
      target.cfg = { ...target.cfg, [key]: { ...(target.cfg[key] || {}), ...HIDDEN_IN_FORM } };
      writeFormConfig(target.id, target.cfg);
    }
    if (forms.some((f) => !f.cfg[key]?.deleted)) {
      bumpSheetsSyncRevision();
      return { removed: false, columnDropped: false };
    }

    db.prepare('DELETE FROM custom_fields WHERE key = ?').run(key);
    for (const f of forms) {
      if (!(key in f.cfg)) continue;
      const { [key]: _removed, ...rest } = f.cfg;
      writeFormConfig(f.id, rest);
    }
    removeCustomFieldReferences(key, actor, overrides);
    let columnDropped = false;
    if (/^[a-z_][a-z0-9_]*$/.test(key)) {
      const hasData = db.prepare(`SELECT 1 FROM registrations WHERE TRIM("${key}") != '' LIMIT 1`).get();
      // Smazané registrace (koš / Time-Travel, ADR-002) mají hodnotu jen ve snapshotu audit_log.
      const hasDeletedData = db.prepare(`
        SELECT 1 FROM audit_log a JOIN deleted_registrations d ON d.id = a.registration_id
        WHERE a.action = 'delete' AND json_valid(a.old_value)
          AND TRIM(COALESCE(json_extract(a.old_value, ?), '')) != '' LIMIT 1
      `).get(`$."${key}"`);
      // Auditní historie úprav sloupce (Time-Travel revert) potřebuje, aby sloupec dál existoval.
      const hasFieldHistory = db.prepare('SELECT 1 FROM audit_log WHERE field = ? AND registration_id IS NOT NULL LIMIT 1').get(key);
      if (!hasData && !hasDeletedData && !hasFieldHistory) {
        db.exec(`ALTER TABLE registrations DROP COLUMN "${key}"`);
        columnDropped = true;
      }
    }
    syncRegistrationColumns(db);
    bumpSheetsSyncRevision();
    return { removed: true, columnDropped };
  });
}
