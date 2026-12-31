// =============================================================================
//  Layer 1 Data Repository: Forms / Databases (formuláře a databáze)
// =============================================================================

import { db, tx, audit, kvGet, kvSet, bumpSheetsSyncRevision } from '../../db.js';
import { nowLocal } from '../../validate.js';
import { cloneCatalogStructure, seedFormCatalogStructure } from './catalog-clone.repo.js';
import { releaseCatalogAttachments } from './catalog-attachments.repo.js';
import { deleteRegistration } from './registrations.repo.js';
import { CatalogError } from '../../domain/catalog-values.js';
import { normalizeEventDates } from '../../domain/edition-days.js';
import { parseSpreadsheetId } from '../../domain/sheet-targets.js';

function hydrateForm(f) {
  if (!f) return null;
  let fieldsConfig = {};
  try {
    fieldsConfig = typeof f.fields_config === 'string' ? JSON.parse(f.fields_config || '{}') : (f.fields_config || {});
  } catch {}
  const count = Number(f.registration_count ?? f.reg_count ?? 0);
  return {
    ...f,
    is_active: f.is_active ? 1 : 0,
    layout_mode: f.layout_mode || 'single',
    registration_count: count,
    reg_count: count,
    fieldsConfig,
  };
}

function parseFieldsConfig(raw) {
  if (raw && typeof raw === 'object') return { ...raw };
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const customFieldKeys = () => db.prepare('SELECT key FROM custom_fields').all().map((r) => r.key);

function makeSlug(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Vrátí seznam všech formulářů (databází) včetně počtu jejich registrací.
 * @returns {object[]}
 */
export function listForms() {
  const forms = db.prepare(`
    SELECT f.*, COUNT(r.id) AS registration_count
    FROM forms f
    LEFT JOIN registrations r ON r.form_id = f.id
    GROUP BY f.id
    ORDER BY f.id ASC
  `).all();
  return forms.map(hydrateForm);
}

/**
 * Vyhledá formulář podle ID.
 * @param {number|string} id
 * @returns {object|null}
 */
export function findFormById(id) {
  const row = db.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM registrations r WHERE r.form_id = f.id) AS registration_count
    FROM forms f
    WHERE f.id = ?
  `).get(id) ?? null;
  return hydrateForm(row);
}

/**
 * Vyhledá formulář podle URL slugu.
 * @param {string} slug
 * @returns {object|null}
 */
export function findFormBySlug(slug) {
  const row = db.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM registrations r WHERE r.form_id = f.id) AS registration_count
    FROM forms f
    WHERE f.slug = ?
  `).get(slug) ?? null;
  return hydrateForm(row);
}

/**
 * Vrátí ID aktuálního ročníku (pro lektorský portál a /api/program) z kv `current_edition_form_id`.
 * Ověří, že formulář existuje, jinak vrátí MIN(id) nebo 1.
 * @returns {number}
 */
export function getCurrentEditionFormId() {
  const raw = Number(kvGet('current_edition_form_id', 1));
  if (Number.isInteger(raw) && raw > 0) {
    const row = db.prepare('SELECT id FROM forms WHERE id = ?').get(raw);
    if (row) return Number(row.id);
  }
  const fallback = db.prepare('SELECT MIN(id) AS id FROM forms').get()?.id;
  return Number(fallback) || 1;
}

/**
 * Nastaví aktuální ročník (`current_edition_form_id`) v tx() a zapíše audit.
 * @param {number|string} formId
 * @param {string} [actor='Systém']
 * @returns {number}
 */
export function setCurrentEditionFormId(formId, actor = 'Systém') {
  const numId = Number(formId);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw new Error('Neplatné ID formuláře.');
  }
  const target = findFormById(numId);
  if (!target) {
    throw new Error('Databáze/formulář neexistuje.');
  }
  return tx(() => {
    const prevId = getCurrentEditionFormId();
    kvSet('current_edition_form_id', numId);
    audit({
      actor,
      action: 'current_edition_change',
      field: 'current_edition_form_id',
      oldValue: String(prevId),
      newValue: String(numId),
      note: `Aktuální ročník nastaven na #${numId}: ${target.title}`,
    });
    return numId;
  });
}

/**
 * Vytvoří nový formulář (databázi) s unikátním slugem a názvem listu Google Sheets.
 * Současně v tx() založí čistou strukturu číselníků nebo ji naklonuje ze `cloneCatalogsFrom`.
 * @param {object} [opts={}]
 * @param {string} [opts.slug]
 * @param {string} opts.title
 * @param {string} [opts.description='']
 * @param {string} [opts.sheetTab='']
 * @param {string} [opts.layoutMode='steps']
 * @param {object|string} [opts.fieldsConfig={}]
 * @param {number|null} [opts.cloneCatalogsFrom=null]
 * @param {string} [opts.actor='Systém']
 * @returns {number} ID nově vytvořeného formuláře
 */
export function createForm({
  slug, title, description = '', sheetTab = '', layoutMode = 'steps', fieldsConfig = {},
  cloneCatalogsFrom = null, actor = 'Systém',
} = {}) {
  return tx(() => {
    const baseSlug = makeSlug(slug || title) || `form-${Date.now()}`;
    let finalSlug = baseSlug;
    let slugSuffix = 2;
    while (db.prepare('SELECT 1 FROM forms WHERE slug = ?').get(finalSlug)) {
      finalSlug = `${baseSlug}-${slugSuffix++}`;
    }

    const baseTab = (sheetTab || title).trim().slice(0, 26) || `List ${Date.now()}`;
    let finalTab = baseTab;
    let tabSuffix = 2;
    while (db.prepare('SELECT 1 FROM forms WHERE sheet_tab = ?').get(finalTab)) {
      finalTab = `${baseTab} (${tabSuffix++})`;
    }

    const finalLayout = 'steps';
    // Nový ročník začíná bez vlastních otázek jiných ročníků (#196).
    const cfgObj = parseFieldsConfig(fieldsConfig);
    for (const key of customFieldKeys()) {
      if (!(key in cfgObj)) cfgObj[key] = { deleted: true, enabled: false };
    }
    const finalCfg = JSON.stringify(cfgObj);
    const r = db.prepare(`
      INSERT INTO forms (slug, title, description, sheet_tab, is_active, layout_mode, fields_config, created_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    `).run(finalSlug, title, description, finalTab, finalLayout, finalCfg, nowLocal());
    const newId = Number(r.lastInsertRowid);

    if (cloneCatalogsFrom !== null && cloneCatalogsFrom !== undefined && cloneCatalogsFrom !== '') {
      const sourceId = Number(cloneCatalogsFrom);
      if (sourceId === newId || !findFormById(sourceId)) {
        throw new CatalogError('Zdrojový ročník pro převzetí číselníků neexistuje.', 404);
      }
      cloneCatalogStructure({ sourceFormId: sourceId, targetFormId: newId, actor });
    } else {
      seedFormCatalogStructure(newId, actor);
    }

    bumpSheetsSyncRevision();
    return newId;
  });
}

/**
 * Aktualizuje nastavení existujícího formuláře (databáze).
 * @param {number|string} id
 * @param {object} [patch={}]
 * @param {string} [patch.title]
 * @param {string} [patch.description]
 * @param {string} [patch.slug]
 * @param {string} [patch.sheetTab]
 * @param {boolean|number} [patch.isActive]
 * @param {string} [patch.layoutMode]
 * @param {object|string} [patch.fieldsConfig]
 * @param {string} [patch.eventStart] začátek akce (ISO datum, #198); mění se jen spolu s `eventEnd`
 * @param {string} [patch.eventEnd] konec akce (ISO datum)
 * @param {string} [patch.sheetSpreadsheet] odkaz nebo ID Google tabulky ročníku (#230); '' = nesyncovat
 * @returns {object|null}
 */
export function updateForm(id, { title, description, slug, sheetTab, isActive, layoutMode, fieldsConfig, eventStart, eventEnd, sheetSpreadsheet } = {}) {
  return tx(() => {
    const f = findFormById(id);
    if (!f) return null;
    const dates = eventStart !== undefined || eventEnd !== undefined
      ? normalizeEventDates(eventStart, eventEnd)
      : { eventStart: f.event_start || '', eventEnd: f.event_end || '' };
    const nextSpreadsheetId = sheetSpreadsheet !== undefined ? parseSpreadsheetId(sheetSpreadsheet) : (f.sheet_spreadsheet_id || '');
    // Dva ročníky v jedné tabulce by si navzájem mazaly listy Účastníci/Workshopy (#230).
    if (nextSpreadsheetId && db.prepare('SELECT 1 FROM forms WHERE sheet_spreadsheet_id = ? AND id != ?').get(nextSpreadsheetId, id)) {
      throw new Error('Tuto Google tabulku už používá jiný ročník.');
    }
    const nextLayout = 'steps';
    let nextCfg = f.fields_config || '{}';
    if (fieldsConfig !== undefined) {
      // Starší konfigurace (např. otevřené Studio) nesmí znovu zapnout cizí vlastní otázku (#196).
      const incoming = parseFieldsConfig(fieldsConfig);
      const prevCfg = f.fieldsConfig || {};
      for (const key of customFieldKeys()) {
        if (!(key in incoming) && prevCfg[key]?.deleted) incoming[key] = prevCfg[key];
      }
      nextCfg = JSON.stringify(incoming);
    }

    let nextSlug = f.slug;
    if (slug !== undefined && String(slug).trim() !== '') {
      const clean = makeSlug(slug);
      if (!clean) throw new Error('URL kód musí obsahovat aspoň jedno písmeno bez diakritiky nebo číslici.');
      if (clean !== f.slug) {
        const taken = db.prepare('SELECT 1 FROM forms WHERE slug = ? AND id != ?').get(clean, id);
        if (taken) throw new Error('Tento URL identifikátor (slug) už používá jiný formulář.');
        nextSlug = clean;
      }
    }

    let nextTab = f.sheet_tab;
    if (sheetTab !== undefined && String(sheetTab).trim() !== '') {
      const cleanTab = String(sheetTab).trim().slice(0, 30);
      if (cleanTab !== f.sheet_tab) {
        const takenTab = db.prepare('SELECT 1 FROM forms WHERE sheet_tab = ? AND id != ?').get(cleanTab, id);
        if (takenTab) throw new Error('Tento název listu Google Sheets už používá jiná databáze.');
        nextTab = cleanTab;
      }
    }

    db.prepare(`
      UPDATE forms
      SET title = ?, description = ?, slug = ?, sheet_tab = ?, is_active = ?, layout_mode = ?, fields_config = ?,
          event_start = ?, event_end = ?, sheet_spreadsheet_id = ?
      WHERE id = ?
    `).run(
      title !== undefined && String(title).trim() !== '' ? String(title).trim() : f.title,
      description ?? f.description,
      nextSlug,
      nextTab,
      isActive !== undefined ? (isActive ? 1 : 0) : f.is_active,
      nextLayout,
      nextCfg,
      dates.eventStart,
      dates.eventEnd,
      nextSpreadsheetId,
      id
    );
    bumpSheetsSyncRevision();
    return findFormById(id);
  });
}

/**
 * Smaže formulář (kromě výchozí databáze #1 a aktuálního ročníku) včetně všech jeho registrací,
 * číselníků, příloh řádků a schématu lektorského portálu v kv. Každá registrace dostane
 * snapshot v audit logu a tombstone (ADR-002), vše v jedné tx() (ADR-001).
 * @param {number|string} id
 * @param {{ actor?: string }} [opts]
 * @returns {object} Smazaný záznam formuláře
 */
export function deleteForm(id, { actor = 'Systém' } = {}) {
  const numId = Number(id);
  if (numId === 1) {
    throw new Error('Výchozí hlavní databázi (#1) nelze smazat — můžete ji ale přejmenovat.');
  }
  return tx(() => {
    const f = findFormById(numId);
    if (!f) throw new Error('Databáze/formulář neexistuje.');
    if (numId === getCurrentEditionFormId()) {
      throw new Error('Aktuální ročník nelze smazat — nejdřív přepněte aktuální ročník na jinou databázi.');
    }
    const catalogRowIds = db.prepare('SELECT r.id FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE c.form_id = ?').all(numId).map((r) => r.id);
    db.prepare('DELETE FROM lecturer_accounts WHERE form_id = ?').run(numId);
    db.prepare('DELETE FROM catalog_columns WHERE catalog_id IN (SELECT id FROM catalogs WHERE form_id = ?)').run(numId);
    db.prepare('DELETE FROM catalogs WHERE form_id = ?').run(numId);
    releaseCatalogAttachments({ ownerRowIds: catalogRowIds, actor });
    db.prepare('DELETE FROM kv WHERE key = ?').run(`lecturer_portal_schema:${numId}`);
    db.prepare('DELETE FROM kv WHERE key = ?').run(`kiosk_links:${numId}`);
    const regs = db.prepare('SELECT * FROM registrations WHERE form_id = ?').all(numId);
    for (const rec of regs) {
      deleteRegistration(rec.id);
      audit({
        actor,
        action: 'delete',
        registrationId: rec.id,
        oldValue: JSON.stringify(rec),
        note: `Smazání databáze #${numId}: ${rec.first_name} ${rec.last_name} (#${rec.seq_id || rec.id})`,
      });
    }
    // Čísla smazaných přihlášek, listy pohledů a uložené pohledy bez ročníku nemají význam (#359).
    db.prepare('DELETE FROM kv WHERE key = ?').run(`deleted_seq_form_${numId}`);
    const synced = kvGet('synced_view_sheets', []);
    const keptViews = synced.filter((sv) => Number(sv?.formId) !== numId);
    if (keptViews.length !== synced.length) kvSet('synced_view_sheets', keptViews);
    db.prepare("DELETE FROM saved_views WHERE json_valid(config) AND CAST(json_extract(config, '$.formId') AS TEXT) = ?").run(String(numId));
    db.prepare('DELETE FROM forms WHERE id = ?').run(numId);
    audit({ actor, action: 'form_delete', note: `Smazána databáze/formulář #${numId}: ${f.title} (${regs.length} záznamů)` });
    bumpSheetsSyncRevision();
    return f;
  });
}
