import express from 'express';
import {
  db,
  tx,
  audit,
  allForms,
  getForm,
  createForm,
  updateForm,
  deleteForm,
  allCustomFields,
  createCustomField,
  updateCustomField,
  deleteCustomField,
  getCurrentEditionFormId,
  setCurrentEditionFormId
} from '../../db.js';
import { FIELDS, COLUMNS, columnsForForm } from '../../fields.js';
import { actorOf } from '../../auth.js';
import { config } from '../../config.js';
import { requireSuperadmin } from './middleware.js';
import { requestSync, removeSyncedViewByViewId, updateSyncedViewConfig } from '../../sheets.js';
import { invalidateCatalogState } from '../../services/catalog-options.service.js';
import { broadcastAllPublicCardsUpdate } from '../../services/kiosk-events.service.js';
import { syncRegistrationColumns } from '../../db/migrations.js';
import { listViews, saveView, deleteView } from '../../db/repos/views.repo.js';
import { getFormRules, saveFormRules } from '../../db/repos/form-rules.repo.js';
import { normalizeRules, RuleError } from '../../domain/form-rules.js';
import { CatalogError } from '../../domain/catalog-values.js';
import { canSyncViews, hasForbiddenFilter, restrictViewConfig } from '../../domain/view-permissions.js';
import { importFromEdition, EditionImportError } from '../../db/repos/edition-import.repo.js';

export const formsRouter = express.Router();

// ----------------------------------------------------------- formuláře ----
formsRouter.get('/forms', (_req, res) => {
  const currentId = getCurrentEditionFormId();
  res.json(allForms().map((f) => ({ ...f, is_current_edition: f.id === currentId })));
});

formsRouter.post('/forms', async (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases) {
    return res.status(403).json({ error: 'Nemáte oprávnění vytvářet nové formuláře.' });
  }
  const title = String(req.body?.title || '').trim().slice(0, 80);
  if (!title) return res.status(400).json({ error: 'Zadejte název formuláře.' });
  const slug = String(req.body?.slug || title)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  const description = String(req.body?.description || '').trim().slice(0, 200);
  const sheetTab = String(req.body?.sheetTab || req.body?.sheet_tab || title).trim().slice(0, 30);
  const layoutMode = 'steps';
  const fieldsConfig = req.body?.fieldsConfig || {};
  const cloneCatalogsFrom = req.body?.cloneCatalogsFrom ?? null;

  let formId;
  try {
    formId = createForm({
      slug,
      title,
      description,
      sheetTab,
      layoutMode,
      fieldsConfig,
      cloneCatalogsFrom,
      actor: actorOf(req.user),
    });
  } catch (e) {
    if (e instanceof CatalogError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
  const created = getForm(formId);
  audit({ actor: actorOf(req.user), action: 'form_create', note: `Nový formulář #${formId}: ${created.title} (List: ${created.sheet_tab})` });
  // List v Google Sheets nezakládáme – nový ročník se syncuje až s vlastní tabulkou (#230).
  res.json({ ok: true, form: created });
});

formsRouter.patch('/forms/:id', async (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases && !req.perms.canManageStudio) {
    return res.status(403).json({ error: 'Nemáte oprávnění upravovat nastavení formulářů.' });
  }
  const id = Number(req.params.id);
  const body = req.body || {};
  const prev = getForm(id);
  if (!prev) return res.status(404).json({ error: 'Formulář nenalezen.' });
  // Odkaz na Google tabulku posílá osobní údaje mimo MCAdmin → jen superadmin (#230).
  if (body.sheetSpreadsheet !== undefined && !req.perms.superadmin) {
    return res.status(403).json({ error: 'Google tabulku ročníku může nastavit jen superadmin.' });
  }
  if (id !== 1 && config.sheetId && String(body.sheetSpreadsheet ?? '').includes(config.sheetId)) {
    return res.status(400).json({ error: 'Výchozí tabulku (GOOGLE_SHEET_ID) používá ročník #1 – založte pro tento ročník novou.' });
  }

  try {
    const f = updateForm(id, {
      title: body.title,
      description: body.description,
      slug: body.slug,
      sheetTab: body.sheetTab ?? body.sheet_tab,
      isActive: body.isActive !== undefined ? body.isActive : body.is_active,
      layoutMode: 'steps',
      fieldsConfig: body.fieldsConfig ?? body.fields_config,
      eventStart: body.eventStart,
      eventEnd: body.eventEnd,
      sheetSpreadsheet: body.sheetSpreadsheet,
    });
    invalidateCatalogState(id);
    const spreadsheetChanged = (f.sheet_spreadsheet_id || '') !== (prev.sheet_spreadsheet_id || '');
    if (spreadsheetChanged || f.sheet_tab !== prev.sheet_tab) requestSync(500);
    const sheetNote = spreadsheetChanged ? `, Google tabulka: ${f.sheet_spreadsheet_id || 'odpojena'}` : '';
    audit({ actor: actorOf(req.user), action: 'form_update', note: `Upraven formulář #${id}: ${f.title} (List: ${f.sheet_tab}, Stav: ${f.is_active ? 'Otevřeno' : 'Uzavřeno'}${f.event_start ? `, Akce: ${f.event_start} – ${f.event_end}` : ''}${sheetNote})` });
    res.json({ ok: true, form: f });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Podmíněná logika formuláře (issue #121). Platí jen pro veřejný formulář; úpravy v adminu ji obcházejí.
formsRouter.put('/forms/:id/rules', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases && !req.perms.canManageStudio) {
    return res.status(403).json({ error: 'Nemáte oprávnění upravovat podmínky formulářů.' });
  }
  const id = Number(req.params.id);
  const form = getForm(id);
  if (!form) return res.status(404).json({ error: 'Formulář nenalezen.' });
  let rules;
  try {
    rules = normalizeRules(req.body?.rules, { fieldKeys: columnsForForm(FIELDS, form.fieldsConfig).map((f) => f.key) });
  } catch (e) {
    if (e instanceof RuleError) return res.status(400).json({ error: e.message });
    throw e;
  }
  const previous = getFormRules(id);
  tx(() => {
    saveFormRules(id, rules);
    audit({
      actor: actorOf(req.user),
      action: 'form_rules_update',
      oldValue: JSON.stringify(previous),
      newValue: JSON.stringify(rules),
      note: `Podmínky formuláře #${id}: ${form.title} (${rules.length} pravidel)`,
    });
  });
  res.json({ ok: true, rules });
});

// Převzetí ubytování, stravy, triček, nastavení polí a pravidel z jiného ročníku (ticket #23, issue #220).
formsRouter.post('/forms/:id/import-from', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases) {
    return res.status(403).json({ error: 'Nemáte oprávnění spravovat databáze.' });
  }
  const targetFormId = Number(req.params.id);
  try {
    const result = importFromEdition({
      sourceFormId: req.body?.sourceFormId,
      targetFormId,
      parts: req.body?.parts,
      actor: actorOf(req.user),
    });
    invalidateCatalogState(targetFormId);
    if (result.copied.length) {
      requestSync();
      broadcastAllPublicCardsUpdate();
    }
    res.json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof EditionImportError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

formsRouter.delete('/forms/:id', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases) {
    return res.status(403).json({ error: 'Nemáte oprávnění mazat databáze a formuláře.' });
  }
  const id = Number(req.params.id);
  try {
    const deleted = deleteForm(id, { actor: actorOf(req.user) });
    invalidateCatalogState(id);
    res.json({ ok: true, deleted, forms: allForms() });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

formsRouter.put('/forms/:id/current-edition', requireSuperadmin, (req, res) => {
  const id = Number(req.params.id);
  const form = Number.isInteger(id) && id > 0 ? getForm(id) : null;
  if (!form) return res.status(404).json({ error: 'Databáze/formulář neexistuje.' });
  setCurrentEditionFormId(id, actorOf(req.user));
  res.json({ ok: true, currentEditionFormId: id });
});

// -------------------------------------------------------- vlastní pole ----
formsRouter.get('/custom-fields', (_req, res) => {
  res.json({ customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
});

formsRouter.post('/custom-fields', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageStudio) {
    return res.status(403).json({ error: 'Nemáte oprávnění přidávat vlastní otázky.' });
  }
  try {
    const formId = Number(req.query.formId || req.body?.formId || getCurrentEditionFormId());
    if (!getForm(formId)) return res.status(404).json({ error: 'Formulář nenalezen.' });
    const key = createCustomField({ ...(req.body || {}), formId });
    invalidateCatalogState();
    audit({ actor: actorOf(req.user), action: 'custom_field_create', field: key, note: `Přidána vlastní otázka: ${req.body?.label || key} (${req.body?.type || 'text'})` });
    requestSync();
    res.json({ ok: true, key, customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

formsRouter.patch('/custom-fields/:key', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageStudio) {
    return res.status(403).json({ error: 'Nemáte oprávnění upravovat vlastní otázky.' });
  }
  try {
    const formId = Number(req.query.formId || req.body?.formId || getCurrentEditionFormId());
    if (!getForm(formId)) return res.status(404).json({ error: 'Formulář nenalezen.' });
    const updated = updateCustomField(req.params.key, { ...(req.body || {}), formId });
    invalidateCatalogState();
    audit({ actor: actorOf(req.user), action: 'custom_field_update', field: req.params.key, note: `Upraveno vlastní pole: ${req.params.key}` });
    requestSync();
    res.json({ ok: true, customField: updated, customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});

formsRouter.delete('/custom-fields/:key', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageStudio) {
    return res.status(403).json({ error: 'Nemáte oprávnění mazat vlastní otázky.' });
  }
  try {
    const formId = Number(req.query.formId || req.body?.formId || getCurrentEditionFormId());
    if (!getForm(formId)) return res.status(404).json({ error: 'Formulář nenalezen.' });
    const actor = actorOf(req.user);
    const result = tx(() => {
      const deleted = deleteCustomField(req.params.key, { formId, actor });
      const scope = deleted.removed
        ? `definice odstraněna${deleted.columnDropped ? ', prázdný sloupec smazán' : ', sloupec s daty ponechán'}`
        : 'jiné databáze ji dál používají';
      audit({ actor, action: 'custom_field_delete', field: req.params.key, note: `Smazána vlastní otázka: ${req.params.key} z formuláře #${formId} (${scope})` });
      return deleted;
    });
    invalidateCatalogState();
    requestSync();
    res.json({ ok: true, ...result, customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
  } catch (e) {
    if (!e.status) syncRegistrationColumns(db); // the rollback restored the question, reload the in-memory fields too
    res.status(e.status || 400).json({ error: e.message });
  }
});

// ----------------------------------------------------------- pohledy ----
formsRouter.get('/views', (req, res) => {
  res.json(listViews(req.user.id));
});

formsRouter.post('/views', (req, res) => {
  const name = String(req.body?.name ?? '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Zadejte název pohledu.' });
  // Uložený pohled (a jeho list) bez zahozeného filtru by ukázal všechny (#485).
  if (hasForbiddenFilter(req.body?.config?.filters, req.perms)) {
    return res.status(403).json({ error: 'Pohled filtruje podle smazané otázky nebo údaje, ke kterému nemáte přístup. Zrušte tento filtr a uložte ho znovu.' });
  }
  const cfg = restrictViewConfig(req.body?.config, req.perms);

  // Pokud je s tímto pohledem propojený list v Google Sheets, aktualizujeme jeho pravidla a spustíme sync
  const { viewId, updatedSync } = tx(() => {
    const id = saveView(req.user.id, name, cfg);
    const updated = canSyncViews(req.perms)
      && updateSyncedViewConfig({ viewId: id, userId: req.user.id, cfg, allowedColumns: req.perms.columns });
    return { viewId: id, updatedSync: updated };
  });
  if (updatedSync) requestSync(500);

  res.json({ ok: true, id: viewId });
});

formsRouter.delete('/views/:id', (req, res) => {
  const id = Number(req.params.id);
  const deleted = tx(() => {
    if (!deleteView(id, req.user.id)) return false;
    removeSyncedViewByViewId(id);
    return true;
  });
  if (!deleted) return res.status(404).json({ error: 'Pohled nenalezen.' });
  res.json({ ok: true });
});
