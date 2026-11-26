// =============================================================================
//  Layer 1 Data Repository: Forms / Databases (formuláře a databáze)
// =============================================================================

import { db, tx, bumpSheetsSyncRevision } from '../../db.js';
import { nowLocal } from '../../validate.js';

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
 * Vytvoří nový formulář (databázi) s unikátním slugem a názvem listu Google Sheets.
 * @param {object} [opts={}]
 * @param {string} [opts.slug]
 * @param {string} opts.title
 * @param {string} [opts.description='']
 * @param {string} [opts.sheetTab='']
 * @param {string} [opts.layoutMode='steps']
 * @param {object|string} [opts.fieldsConfig={}]
 * @returns {number} ID nově vytvořeného formuláře
 */
export function createForm({ slug, title, description = '', sheetTab = '', layoutMode = 'steps', fieldsConfig = {} } = {}) {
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
    const finalCfg = typeof fieldsConfig === 'string' ? fieldsConfig : JSON.stringify(fieldsConfig || {});
    const r = db.prepare(`
      INSERT INTO forms (slug, title, description, sheet_tab, is_active, layout_mode, fields_config, created_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    `).run(finalSlug, title, description, finalTab, finalLayout, finalCfg, nowLocal());
    bumpSheetsSyncRevision();
    return Number(r.lastInsertRowid);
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
 * @returns {object|null}
 */
export function updateForm(id, { title, description, slug, sheetTab, isActive, layoutMode, fieldsConfig } = {}) {
  return tx(() => {
    const f = findFormById(id);
    if (!f) return null;
    const nextLayout = 'steps';
    const nextCfg = fieldsConfig !== undefined
      ? (typeof fieldsConfig === 'string' ? fieldsConfig : JSON.stringify(fieldsConfig || {}))
      : f.fields_config || '{}';

    let nextSlug = f.slug;
    if (slug !== undefined && String(slug).trim() !== '') {
      const clean = makeSlug(slug);
      if (clean && clean !== f.slug) {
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
      SET title = ?, description = ?, slug = ?, sheet_tab = ?, is_active = ?, layout_mode = ?, fields_config = ?
      WHERE id = ?
    `).run(
      title !== undefined && String(title).trim() !== '' ? String(title).trim() : f.title,
      description ?? f.description,
      nextSlug,
      nextTab,
      isActive !== undefined ? (isActive ? 1 : 0) : f.is_active,
      nextLayout,
      nextCfg,
      id
    );
    bumpSheetsSyncRevision();
    return findFormById(id);
  });
}

/**
 * Smaže formulář (kromě výchozí databáze #1) včetně všech jeho registrací.
 * @param {number|string} id
 * @returns {object} Smazaný záznam formuláře
 */
export function deleteForm(id) {
  const numId = Number(id);
  if (numId === 1) {
    throw new Error('Výchozí hlavní databázi (#1) nelze smazat — můžete ji ale přejmenovat.');
  }
  const f = findFormById(numId);
  if (!f) throw new Error('Databáze/formulář neexistuje.');
  tx(() => {
    db.prepare('DELETE FROM registrations WHERE form_id = ?').run(numId);
    db.prepare('DELETE FROM forms WHERE id = ?').run(numId);
    bumpSheetsSyncRevision();
  });
  return f;
}
