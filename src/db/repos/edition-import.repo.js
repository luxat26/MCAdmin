// =============================================================================
//  Layer 1 Data Repository: Převzetí dat z jiného ročníku (ticket #23, issue #220).
//  Kopíruje řádky vybraných číselníků (ubytování, strava, trička), nastavení polí
//  a pravidla formuláře do existujícího ročníku. Neprázdné části cíle přeskočí.
// =============================================================================

import { db, tx, audit, bumpSheetsSyncRevision } from '../../db.js';
import { FIELDS, columnsForForm } from '../../fields.js';
import { nowLocal } from '../../validate.js';
import { conditionFields } from '../../domain/form-rules.js';
import { checkSystemValue } from '../../domain/catalog-values.js';
import { auditCatalogChange, findCatalog, listColumns } from './catalogs.repo.js';
import { findFormById, updateForm } from './forms.repo.js';
import { getFormRules, saveFormRules } from './form-rules.repo.js';

/** Části, které lze převzít; `catalogs` = skupiny tabulek kopírované vždy spolu (kvůli odkazům). */
export const EDITION_IMPORT_PARTS = {
  accommodation: { label: 'Ubytování', catalogs: [['houses', 'rooms_accommodation']] },
  services: { label: 'Strava a Trička', catalogs: [['diets'], ['tshirts']] },
  fields: { label: 'Nastavení polí' },
  rules: { label: 'Pravidla formuláře' },
};

export class EditionImportError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const customFieldKeys = () => db.prepare('SELECT key FROM custom_fields').all().map((r) => r.key);

function countRows(catalogId) {
  return db.prepare('SELECT COUNT(*) AS n FROM catalog_rows WHERE catalog_id = ?').get(catalogId).n;
}

/** Přemapuje hodnotu odkazu na ID nových řádků; odkaz mimo kopírovanou skupinu se vyprázdní. */
function remapLink(col, value, rowIdMaps) {
  const map = rowIdMaps.get(col.linkCatalogId);
  const mapOne = (v) => (map && map.has(Number(v)) ? map.get(Number(v)) : null);
  if (col.multi) return (Array.isArray(value) ? value : []).map(mapOne).filter((v) => v !== null);
  return value === null || value === undefined || value === '' ? null : mapOne(value);
}

/**
 * Zkopíruje aktivní řádky skupiny tabulek (např. objekty + pokoje). Celá skupina se přeskočí,
 * když v cíli chybí tabulka nebo už má jakýkoli řádek (i archivovaný).
 * @returns {{ copied?: Array<{ name: string, rows: number }>, skipped?: string }}
 */
function copyCatalogGroup(slugs, sourceFormId, targetFormId, actor) {
  const pairs = slugs.map((slug) => ({
    source: findCatalog(slug, { formId: sourceFormId }),
    target: findCatalog(slug, { formId: targetFormId }),
  }));
  const missing = pairs.find((p) => !p.source || !p.target);
  if (missing) return { skipped: 'tabulka v jednom z ročníků chybí' };
  const filled = pairs.find((p) => countRows(p.target.id) > 0);
  if (filled) return { skipped: `„${filled.target.name}“ v cílovém ročníku už má záznamy` };

  const now = nowLocal();
  const insert = db.prepare(`
    INSERT INTO catalog_rows (catalog_id, data, aliases, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const rowIdMaps = new Map(); // source catalog id → Map(source row id → target row id)
  const targetToSourceCatalog = new Map(pairs.map((p) => [p.target.id, p.source.id]));
  const copied = [];

  for (const { source, target } of pairs) {
    const columns = listColumns(target.id);
    const idMap = new Map();
    const rows = db.prepare("SELECT * FROM catalog_rows WHERE catalog_id = ? AND archived_at = '' ORDER BY sort_order, id").all(source.id);
    for (const r of rows) {
      let srcData = {};
      try { srcData = JSON.parse(r.data || '{}'); } catch {}
      const data = {};
      let orphaned = false;
      for (const col of columns) {
        if (!(col.key in srcData)) continue;
        if (col.type === 'link') {
          // Odkaz cílové tabulky míří na cílovou tabulku; řádky zdroje mapujeme přes zdrojové ID.
          const sourceLinkId = targetToSourceCatalog.get(col.linkCatalogId);
          data[col.key] = remapLink({ ...col, linkCatalogId: sourceLinkId }, srcData[col.key], rowIdMaps);
          // Povinný odkaz na nepřevzatý (např. archivovaný) řádek → řádek nekopírovat, aby nevznikl sirotek.
          if (col.required && (col.multi ? !data[col.key].length : data[col.key] === null)) orphaned = true;
        } else {
          const checked = checkSystemValue(col, srcData[col.key]);
          if (!checked.ok) throw new EditionImportError(`${source.name} – „${srcData.name || `#${r.id}`}“ ve zdrojovém ročníku: ${checked.error}`);
          data[col.key] = checked.value;
        }
      }
      if (orphaned) continue;
      const newId = Number(insert.run(target.id, JSON.stringify(data), r.aliases || '{}', r.sort_order, now, now).lastInsertRowid);
      idMap.set(r.id, newId);
    }
    rowIdMaps.set(source.id, idMap);
    auditCatalogChange({
      actor,
      catalog: target,
      note: `převzato ${idMap.size} záznamů z ročníku #${sourceFormId}`,
      after: { sourceFormId, rows: idMap.size },
    });
    copied.push({ name: target.name, rows: idMap.size });
  }
  return { copied };
}

/** Vlastní nastavení cíle = cokoli kromě skrytí cizích vlastních otázek (#196). */
function hasOwnFieldsConfig(cfg) {
  const custom = new Set(customFieldKeys());
  return Object.entries(cfg || {}).some(([key, v]) => !(custom.has(key) && v?.deleted));
}

function copyFieldsConfig(source, target, actor) {
  if (hasOwnFieldsConfig(target.fieldsConfig)) return { skipped: 'cílový ročník už má vlastní nastavení polí' };
  const next = structuredClone(source.fieldsConfig || {});
  // Vlastní otázky, které zdroj nezná, zůstávají v cíli skryté (#196).
  for (const key of customFieldKeys()) {
    if (!(key in next)) next[key] = target.fieldsConfig?.[key] || { deleted: true, enabled: false };
  }
  // Napojení na tabulku, kterou cíl nemá, se nepřevezme: pole se vrátí ke svému výchozímu zdroji.
  for (const [key, cfg] of Object.entries(next)) {
    const slug = cfg?.catalogSource?.catalog;
    if (!slug || findCatalog(slug, { formId: target.id })) continue;
    const { catalogSource: _missing, ...rest } = cfg;
    next[key] = rest;
  }
  updateForm(target.id, { fieldsConfig: next });
  audit({
    actor,
    action: 'form_update',
    field: 'fields_config',
    note: `Nastavení polí formuláře #${target.id} převzato z ročníku #${source.id}`,
  });
  return { copied: [{ name: 'Nastavení polí', rows: Object.keys(source.fieldsConfig || {}).length }] };
}

function copyRules(source, target, actor) {
  if (getFormRules(target.id).length) return { skipped: 'cílový ročník už má vlastní pravidla' };
  // Pravidlo na otázku, kterou cíl nepoužívá, by tam nešlo ani uložit.
  const known = new Set(columnsForForm(FIELDS, findFormById(target.id).fieldsConfig).map((f) => f.key));
  const rules = getFormRules(source.id).filter((rule) => [
    ...conditionFields(rule.when),
    ...rule.then.flatMap((a) => [a.field, ...(a.fields || [])]),
  ].every((key) => !key || known.has(key)));
  saveFormRules(target.id, rules);
  audit({
    actor,
    action: 'form_rules_update',
    oldValue: '[]',
    newValue: JSON.stringify(rules),
    note: `Podmínky formuláře #${target.id} převzaty z ročníku #${source.id} (${rules.length} pravidel)`,
  });
  return { copied: [{ name: 'Pravidla formuláře', rows: rules.length }] };
}

/**
 * Převezme vybrané části ze `sourceFormId` do `targetFormId` v jedné transakci.
 * @param {{ sourceFormId: number, targetFormId: number, parts: string[], actor?: string }} options
 * @returns {{ copied: Array<{ part: string, name: string, rows: number }>, skipped: Array<{ part: string, reason: string }> }}
 */
export function importFromEdition({ sourceFormId, targetFormId, parts, actor = 'Systém' }) {
  const numSource = Number(sourceFormId);
  const numTarget = Number(targetFormId);
  if (!Number.isInteger(numSource) || !Number.isInteger(numTarget) || numSource <= 0 || numTarget <= 0) {
    throw new EditionImportError('Neplatný zdrojový nebo cílový ročník.');
  }
  if (numSource === numTarget) throw new EditionImportError('Zdrojový a cílový ročník musí být různé.');
  const wanted = [...new Set(Array.isArray(parts) ? parts : [])].filter((p) => p in EDITION_IMPORT_PARTS)
    .sort((a, b) => (a === 'rules') - (b === 'rules')); // pravidla až po nastavení polí, podle kterého se kontrolují
  if (!wanted.length) throw new EditionImportError('Vyberte, co se má převzít.');

  return tx(() => {
    const source = findFormById(numSource);
    const target = findFormById(numTarget);
    if (!source || !target) throw new EditionImportError('Ročník nebyl nalezen.', 404);

    const result = { copied: [], skipped: [] };
    const collect = (part, out) => {
      for (const c of out.copied || []) result.copied.push({ part, ...c });
      if (out.skipped) result.skipped.push({ part, label: EDITION_IMPORT_PARTS[part].label, reason: out.skipped });
    };
    for (const part of wanted) {
      if (part === 'fields') collect(part, copyFieldsConfig(source, target, actor));
      else if (part === 'rules') collect(part, copyRules(source, target, actor));
      else {
        for (const group of EDITION_IMPORT_PARTS[part].catalogs) {
          collect(part, copyCatalogGroup(group, numSource, numTarget, actor));
        }
      }
    }
    if (result.copied.length) bumpSheetsSyncRevision();
    return result;
  });
}
