import express from 'express';
import {
  db,
  tx,
  audit,
  allRegistrations,
  getRegistration,
  getRegistrationBySeq,
  insertRegistration,
  updateRegistrationField,
  deleteRegistration,
  getForm,
  allEmailTemplates
} from '../db.js';
import { COLUMNS, COLUMN_BY_KEY, buildEffectiveField, resolveFieldOptions, isCustomFieldHiddenInForm } from '../fields.js';
import { visiblePaymentColor, withShownPaymentStatus, PAYMENT_COLOR_VALUES } from '../domain/payment-status.js';
import { buildColumnFilterMetadata } from '../domain/column-filters.js';
import { normalizeValue, validateRegistration, nowLocal } from '../validate.js';
import { actorOf } from '../auth.js';
import { toCSV, toXLSX } from '../exporters.js';
import { requestSync, runSync, exportViewToSheet, getExportSheetDefaults } from '../sheets.js';
import { createTransporter } from '../email.js';
import { getRegistrationEmailHistory, getEmailHistoryFilterOptions } from '../db/repos/email-history.repo.js';
import { canSeeAllRegistrationColumns, sanitizeEmailLogRow, sanitizeLiveMailRow } from '../domain/email-history-visibility.js';
import { allLiveMailTemplates, getRegistrationLiveMailHistory, getLiveMailFilterOptions } from '../db/repos/live-mail.repo.js';
import { requireAuth, requireFeedbackAuth, requirePermission } from './admin/middleware.js';
import { systemRouter } from './admin/system.routes.js';
import { kioskRouter } from './admin/kiosk.routes.js';
import { liveMailRouter } from './admin/live-mail.routes.js';
import { feedbackRouter } from './admin/feedback.routes.js';
import { formsRouter } from './admin/forms.routes.js';
import { statsRouter } from './admin/stats.routes.js';
import { emailRouter } from './admin/email.routes.js';
import { usersRouter } from './admin/users.routes.js';
import { syncRouter } from './admin/sync.routes.js';
import { catalogsRouter } from './admin/catalogs.routes.js';
import { lecturerPortalAdminRouter } from './admin/lecturer-portal.routes.js';
import { paymentsRouter } from './admin/payments.routes.js';
import { recomputeAfterEdit } from '../services/payments.service.js';
import { getPaymentSettings } from '../db/repos/payments.repo.js';
import { validateManualVariableSymbol } from '../db/repos/variable-symbol.repo.js';
import { getViewOwnerId } from '../db/repos/views.repo.js';
import { hasForbiddenFilter, restrictViewFilters } from '../domain/view-permissions.js';
import { findCapacityWarnings, getCatalogState } from '../services/catalog-options.service.js';
import { assignSharedPlace } from '../services/shared-room.service.js';
import { withPublicBedLabels } from '../db/repos/catalog-usage.repo.js';
import { queryRegistrations, projectRegistrations, buildMailTargets } from '../services/registrations-query.service.js';
import { broadcastPublicCardUpdate } from '../services/kiosk-events.service.js';
import { jsonObject } from './json-body.js';

export const adminRouter = express.Router();
adminRouter.use('/feedback', requireFeedbackAuth, ...jsonObject({ limit: '6mb' }));
adminRouter.use('/', (req, res, next) => {
  if (req.path === '/feedback' || req.path.startsWith('/feedback/')) {
    return feedbackRouter(req, res, next);
  }
  return next();
});
// Výpis (max 8 MB) jde jako base64 (~10,7 MB) – parser až po ověření relace.
adminRouter.use('/payments', requireAuth, ...jsonObject({ limit: '12mb' }));
adminRouter.use(requireAuth, ...jsonObject({ limit: '200kb' }));

adminRouter.use(
  ['/registrations', '/export', '/column-values', '/stats', '/email', '/live-mail'],
  requirePermission('accessAdmin', 'Nemáte oprávnění k modulu Administrativa.')
);

adminRouter.get('/registrations', (req, res) => {
  if (req.query.sync === '1' && (req.perms.canSync || req.perms.superadmin)) {
    runSync({ force: false }).catch(() => {}); // sync nemění DB, seznam na frontu běhů nečeká (#370)
  }
  const { cols, rows } = queryRegistrations(req.perms, req.query);
  const rawPageSize = String(req.query.pageSize || '').trim().toLowerCase();
  const isAllPageSize = rawPageSize === 'all' || Number(rawPageSize) >= 10000;
  const pageSize = isAllPageSize
    ? Math.max(1, rows.length || 1)
    : Math.min(500, Math.max(5, Number(rawPageSize) || 50));
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
  const formId = req.query.formId || req.query.form_id;
  const grandTotal = formId && formId !== 'all'
    ? db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE form_id = ?').get(Number(formId)).n
    : db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n;
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);
  res.json({
    columns: cols,
    total: rows.length,
    grandTotal,
    page,
    pages,
    pageSize,
    rows: projectRegistrations(req.query.print === '1' ? withPublicBedLabels(pageRows) : pageRows, cols, req.perms),
    ...(req.query.mailTargets === '1' ? { mailTargets: buildMailTargets(req.perms, rows, formId) } : {}),
  });
});

adminRouter.get('/export', async (req, res) => {
  if (!req.perms.canExport) return res.status(403).json({ error: 'Nemáte právo exportovat data.' });
  const { cols, rows } = queryRegistrations(req.perms, req.query);
  const exportRows = rows.map((r) => ({ ...r, id: r.seq_id || r.id }));
  // ID je pořadí v ročníku: přes všechny ročníky ho rozliší až sloupec Ročník.
  const formId = req.query.formId || req.query.form_id;
  const editionColumns = !formId || formId === 'all' ? [{ key: 'form_id', label: 'Ročník' }] : [];
  const columns = [{ key: 'id', label: 'ID' }, ...editionColumns, ...cols.map((k) => COLUMN_BY_KEY[k])];
  const stamp = nowLocal().replace(/[: ]/g, '-');
  audit({ actor: actorOf(req.user), action: 'export', note: `${req.query.format === 'xlsx' ? 'XLSX' : 'CSV'}: ${exportRows.length} řádků, sloupce: ${cols.join(', ')}` });
  if (req.query.format === 'xlsx') {
    const buf = await toXLSX(columns, exportRows);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="registrace-${stamp}.xlsx"`);
    return res.send(buf);
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="registrace-${stamp}.csv"`);
  res.send(toCSV(columns, exportRows));
});

adminRouter.get('/column-values', (req, res) => {
  const formId = req.query.formId || req.query.form_id;
  const isSpecificForm = Boolean(formId && formId !== 'all' && Number(formId) > 0);
  const form = isSpecificForm ? getForm(Number(formId)) : null;
  const catalogState = form ? getCatalogState(form.id, form.fieldsConfig) : null;
  const rows = allRegistrations(formId).map(withShownPaymentStatus);
  const coll = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
  const result = {};

  for (const key of req.perms.columns) {
    const col = COLUMN_BY_KEY[key];
    if (!col) continue;
    const counts = new Map();

    // Předdefinované možnosti pro select / bool jen pro konkrétní formulář (při 'all' jen reálné hodnoty z DB)
    let hasPresetOptions = false;
    if (col.type === 'bool') {
      counts.set('Ano', 0);
      counts.set('Ne', 0);
      hasPresetOptions = true;
    } else if (form) {
      const ov = form.fieldsConfig?.[key] || null;
      const effType = ov?.type && String(ov.type).trim() ? String(ov.type).trim() : col.type;
      if (effType === 'select') {
        const opts = resolveFieldOptions(col, ov, catalogState);
        if (Array.isArray(opts) && opts.length) {
          hasPresetOptions = true;
          for (const opt of opts) {
            counts.set(String(opt), 0);
          }
        }
      }
    }

    for (const r of rows) {
      const val = String(r[key] ?? '').trim();
      if (!val) continue;
      counts.set(val, (counts.get(val) || 0) + 1);
    }

    let entries = Array.from(counts.entries()).map(([value, count]) => ({ value, count }));
    if (!hasPresetOptions && col.type !== 'bool') {
      // U textových sloupců (např. město, organizace) seřadíme podle četnosti sestupně a abecedně
      entries.sort((a, b) => b.count - a.count || coll.compare(a.value, b.value));
      entries = entries.slice(0, 120);
    }
    result[key] = entries;
  }

  if (req.perms.columns.includes('payment_status')) {
    const colorCounts = new Map(PAYMENT_COLOR_VALUES.map((c) => [c, 0]));
    const { dueDays } = getPaymentSettings();
    const nowMs = Date.now();
    for (const r of rows) {
      const c = visiblePaymentColor(r, req.perms.columns, nowMs, dueDays);
      colorCounts.set(c, (colorCounts.get(c) || 0) + 1);
    }
    result._payment_color = PAYMENT_COLOR_VALUES.map((value) => ({
      value,
      count: colorCounts.get(value) || 0,
    }));
  }

  if (req.perms.canEmail || req.perms.superadmin) {
    result._email_history = getEmailHistoryFilterOptions(allEmailTemplates(), {
      includeSubjects: canSeeAllRegistrationColumns(req.perms),
    });
  }

  if (req.perms.canLiveMail || req.perms.superadmin) {
    result._live_mail_history = getLiveMailFilterOptions(allLiveMailTemplates(), {
      includeSubjects: canSeeAllRegistrationColumns(req.perms),
    });
  }

  result._meta = buildColumnFilterMetadata(rows, req.perms.columns);

  res.json(result);
});

adminRouter.get('/export/sheets-info', (req, res) => {
  if (!req.perms.canExport && !req.perms.superadmin) {
    return res.status(403).json({ error: 'Nemáte právo exportovat data.' });
  }
  res.json(getExportSheetDefaults());
});

adminRouter.post('/export/sheets', async (req, res) => {
  if (!req.perms.canExport && !req.perms.superadmin) {
    return res.status(403).json({ error: 'Nemáte právo exportovat data.' });
  }
  try {
    const body = req.body || {};
    // List se dál plní stejným dotazem: filtr, který nejde vyhodnotit, by ho rovnou pozastavil (#344, #485).
    if (hasForbiddenFilter(body.filters, req.perms)) {
      return res.status(403).json({ error: 'Pohled filtruje podle smazané otázky nebo údaje, ke kterému nemáte přístup. Zrušte tento filtr a export opakujte.' });
    }
    const formId = Number(body.formId) || 1;
    const { cols, rows } = queryRegistrations(req.perms, { ...body, formId, ids: undefined });
    const exportRows = rows.map((r) => ({ ...r, id: r.seq_id || r.id }));
    const columns = [{ key: 'id', label: 'ID' }, ...cols.map((k) => COLUMN_BY_KEY[k]).filter(Boolean)];

    const out = await exportViewToSheet({
      sheetUrl: body.sheetUrl,
      tabName: body.tabName,
      columns,
      rows: exportRows,
      viewConfig: {
        viewId: getViewOwnerId(body.viewId) === req.user.id ? body.viewId : null,
        ownerUserId: req.user.id,
        allowedColumns: [...req.perms.columns],
        formId,
        filters: restrictViewFilters(body.filters, req.perms),
        q: body.q || '',
        sort: body.sort || 'id',
        dir: body.dir || 'asc',
      },
    });

    audit({
      actor: actorOf(req.user),
      action: 'export_sheets',
      note: `Export pohledu do Google Sheets (list „${out.tabName}“, ${out.rowsCount} řádků, jednosměrná synchronizace MCAdmin → Sheets, sloupce: ${cols.join(', ')})`,
    });

    res.json(out);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

adminRouter.get('/registrations/:id', (req, res) => {
  const id = Number(req.params.id);
  const formId = Number(req.query.formId || req.query.form_id || 0);
  let rec = null;
  if (formId > 0) {
    rec = getRegistrationBySeq(formId, id);
  }
  if (!rec) {
    rec = getRegistration(id);
    if (formId > 0 && rec && Number(rec.form_id || 1) !== formId) rec = null;
  }
  if (!rec) return res.status(404).json({ error: 'Registrace nenalezena.' });
  rec = withShownPaymentStatus(rec);
  const projected = {
    id: rec.id,
    seq_id: rec.seq_id || rec.id,
    form_id: rec.form_id || 1,
    internal_note: rec.internal_note ?? '',
  };
  if (req.perms.columns.includes('payment_status')) {
    projected.payment_color = visiblePaymentColor(rec, req.perms.columns, Date.now(), getPaymentSettings().dueDays);
  }
  if (req.perms.canEmail || req.perms.superadmin) {
    projected.email_history = getRegistrationEmailHistory(rec.id)
      .map((r) => sanitizeEmailLogRow(r, { kind: r.kind, perms: req.perms, reg: rec }));
  }
  if (req.perms.canLiveMail || req.perms.superadmin) {
    projected.live_mail_history = getRegistrationLiveMailHistory(rec.id)
      .map((r) => sanitizeLiveMailRow(r, { perms: req.perms, reg: rec }));
  }
  for (const k of req.perms.columns) projected[k] = rec[k] ?? '';
  res.json(projected);
});

adminRouter.post('/registrations', (req, res) => {
  if (!req.perms.canCreate && !req.perms.superadmin) {
    return res.status(403).json({ error: 'Nemáte oprávnění vytvářet nové registrace.' });
  }
  const input = req.body?.data || req.body || {};
  const formId = Number(req.body?.formId ?? req.body?.form_id ?? input.form_id ?? 1);
  const form = getForm(formId);
  if (!form) return res.status(404).json({ error: 'Ročník nebyl nalezen.' });
  const catalogState = getCatalogState(form.id, form?.fieldsConfig);
  const v = validateRegistration(input, form?.fieldsConfig, {
    catalogState,
    allowedKeys: req.perms.superadmin ? null : req.perms.columns,
  });
  if (!v.ok) return res.status(400).json({ error: 'Formulář obsahuje chyby', errors: v.errors });
  const warnings = findCapacityWarnings(form.id, v.data, null, form.fieldsConfig);
  const outcome = tx(() => {
    if (v.data.variable_symbol) {
      const vsCheck = validateManualVariableSymbol(v.data.variable_symbol, 0);
      if (!vsCheck.ok) return { error: vsCheck.error };
      v.data.variable_symbol = vsCheck.value;
    }
    warnings.push(...assignSharedPlace(form.id, v.data, null, form.fieldsConfig));
    const newId = insertRegistration(v.data, { gdpr: 'Ano', formId: form.id });
    if (typeof input.internal_note === 'string' && input.internal_note.trim()) {
      const cleanNote = input.internal_note.trim().slice(0, 2000);
      updateRegistrationField(newId, 'internal_note', cleanNote);
    }
    const createdReg = getRegistration(newId);
    const createdSeqId = createdReg?.seq_id || newId;
    audit({
      actor: actorOf(req.user),
      action: 'create',
      registrationId: newId,
      note: `Vytvořeno v adminu: ${v.data.first_name} ${v.data.last_name} (${form.title} #${createdSeqId})`,
    });
    return { id: newId, reg: createdReg, seqId: createdSeqId };
  });
  if (outcome.error) {
    return res.status(400).json({ error: outcome.error, errors: { variable_symbol: outcome.error } });
  }
  const { id, reg, seqId } = outcome;
  requestSync();
  const [registration] = projectRegistrations([reg], req.perms.columns, req.perms);
  res.json({ ok: true, id, seq_id: seqId, registration, warnings });
});

adminRouter.patch('/registrations/:id', (req, res) => {
  if (!req.perms.canEdit && !req.perms.superadmin) return res.status(403).json({ error: 'Nemáte právo upravovat registrace.' });
  const id = Number(req.params.id);
  if (!getRegistration(id)) return res.status(404).json({ error: 'Registrace nenalezena.' });

  // Podpora jak jedné buňky { field, value }, tak celého formuláře { data: { first_name: '...', ... } }
  const updates = {};
  let hasInternalNoteUpdate = false;
  let nextInternalNote = '';

  if (req.body?.data && typeof req.body.data === 'object' && !Array.isArray(req.body.data)) {
    for (const [k, v] of Object.entries(req.body.data)) {
      if (k === 'internal_note') {
        if (typeof v === 'object' && v !== null) return res.status(400).json({ error: 'Neplatná hodnota poznámky.' });
        hasInternalNoteUpdate = true;
        nextInternalNote = String(v ?? '').trim().slice(0, 2000);
      } else if (req.perms.columns.includes(k)) {
        updates[k] = v;
      }
    }
  } else if (typeof req.body?.field === 'string' && req.body.field) {
    if (req.body.field === 'internal_note') {
      if (typeof req.body.value === 'object' && req.body.value !== null) return res.status(400).json({ error: 'Neplatná hodnota poznámky.' });
      hasInternalNoteUpdate = true;
      nextInternalNote = String(req.body.value ?? '').trim().slice(0, 2000);
    } else {
      if (!req.perms.columns.includes(req.body.field)) return res.status(403).json({ error: 'K tomuto sloupci nemáte přístup.' });
      updates[req.body.field] = req.body.value;
    }
  }

  const normalized = {};
  const warnings = [];
  let syncedFieldChanged = false;
  // Čtení i všechny zápisy v jedné tx(): souběžná úprava nebo smazání nesmí projít mezi nimi (ADR-001).
  const patchOutcome = tx(() => {
    const rec = withShownPaymentStatus(getRegistration(id));
    if (!rec) return { status: 404, body: { error: 'Registrace nenalezena.' } };
    const errors = {};
    const formId = rec.form_id || 1;
    const recForm = getForm(formId);
    const fCfg = recForm?.fieldsConfig || {};
    const catalogState = getCatalogState(formId, fCfg);
    for (const [key, val] of Object.entries(updates)) {
      const col = COLUMN_BY_KEY[key];
      if (!col || col.readonly) continue;
      const ov = fCfg[key];
      const effectiveCol = buildEffectiveField(col, ov, catalogState);
      const n = normalizeValue(effectiveCol, val);
      if (!n.ok) errors[key] = n.error;
      else normalized[key] = n.value;
    }

    if (Object.keys(errors).length) return { status: 400, body: { error: 'Neplatná data', errors } };
    warnings.push(...findCapacityWarnings(rec.form_id || 1, normalized, rec, fCfg));

    if (normalized.variable_symbol !== undefined && normalized.variable_symbol !== (rec.variable_symbol ?? '')) {
      const vsCheck = validateManualVariableSymbol(normalized.variable_symbol, id);
      if (!vsCheck.ok) return { status: 400, body: { error: vsCheck.error, errors: { variable_symbol: vsCheck.error } } };
      normalized.variable_symbol = vsCheck.value;
    }
    if (req.perms.columns.includes('accommodation_bed')) warnings.push(...assignSharedPlace(formId, normalized, rec, fCfg));
    for (const [k, v] of Object.entries(normalized)) {
      if (v !== rec[k]) {
        updateRegistrationField(id, k, v);
        audit({ actor: actorOf(req.user), action: 'update', registrationId: id, field: k, oldValue: rec[k], newValue: v });
        syncedFieldChanged = true;
      }
    }
    if (hasInternalNoteUpdate && nextInternalNote !== (rec.internal_note ?? '')) {
      updateRegistrationField(id, 'internal_note', nextInternalNote);
      audit({
        actor: actorOf(req.user),
        action: 'update',
        registrationId: id,
        field: 'internal_note',
        oldValue: rec.internal_note ?? '',
        newValue: nextInternalNote,
        note: 'Interní poznámka (lokální, nesynchronizuje se do Sheets)',
      });
    }
    recomputeAfterEdit(id, Object.keys(normalized).filter((k) => normalized[k] !== rec[k]), actorOf(req.user));
    return { ok: true };
  });
  if (patchOutcome.body) return res.status(patchOutcome.status).json(patchOutcome.body);

  if (syncedFieldChanged) {
    requestSync();
  }
  const updated = getRegistration(id);
  if (syncedFieldChanged && updated?.nfc_uid) {
    broadcastPublicCardUpdate([updated.nfc_uid]);
  }
  const returnedValue = req.body?.field === 'internal_note'
    ? nextInternalNote
    : (req.body?.field ? normalized[req.body.field] : undefined);
  const [registration] = projectRegistrations([updated], req.perms.columns, req.perms);
  res.json({ ok: true, registration, value: returnedValue, warnings });
});

adminRouter.delete('/registrations/:id', (req, res) => {
  if (!req.perms.canDelete && !req.perms.superadmin) return res.status(403).json({ error: 'Nemáte právo mazat registrace.' });
  const id = Number(req.params.id);
  const deleted = tx(() => {
    const rec = deleteRegistration(id);
    if (!rec) return false;
    audit({ actor: actorOf(req.user), action: 'delete', registrationId: id, oldValue: JSON.stringify(rec), note: `${rec.first_name} ${rec.last_name} (#${rec.seq_id || rec.id})` });
    return true;
  });
  if (!deleted) return res.status(404).json({ error: 'Registrace nenalezena.' });
  requestSync();
  res.json({ ok: true });
});

adminRouter.post('/registrations/batch-delete', (req, res) => {
  if (!req.perms.canDelete && !req.perms.superadmin) {
    return res.status(403).json({ error: 'Nemáte právo mazat registrace.' });
  }
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
  if (!ids.length) {
    return res.status(400).json({ error: 'Nebyli vybráni žádní účastníci ke smazání.' });
  }

  let deletedCount = 0;
  tx(() => {
    for (const id of ids) {
      const rec = getRegistration(id);
      if (rec) {
        deleteRegistration(id);
        audit({
          actor: actorOf(req.user),
          action: 'delete',
          registrationId: id,
          oldValue: JSON.stringify(rec),
          note: `Hromadné smazání: ${rec.first_name} ${rec.last_name} (#${rec.seq_id || rec.id})`
        });
        deletedCount++;
      }
    }
  });

  requestSync();
  res.json({ ok: true, count: deletedCount });
});

adminRouter.get('/forms/:id/field-options', (req, res) => {
  const form = getForm(Number(req.params.id));
  if (!form) return res.status(404).json({ error: 'Formulář nenalezen.' });
  const catalogState = getCatalogState(form.id, form.fieldsConfig);
  const fieldOptions = {};
  for (const key of req.perms.columns) {
    const col = COLUMN_BY_KEY[key];
    if (!col) continue;
    const ov = form.fieldsConfig?.[key] || null;
    const eff = buildEffectiveField(col, ov, catalogState);
    fieldOptions[key] = {
      options: eff.options,
      optionsFromCatalog: eff.optionsFromCatalog,
      ...(isCustomFieldHiddenInForm(col, ov) ? { hidden: true } : {}),
    };
  }
  res.json({ formId: form.id, fieldOptions });
});

adminRouter.use('/', formsRouter);

adminRouter.use('/users', usersRouter);
adminRouter.use('/catalogs', catalogsRouter);
adminRouter.use('/lecturer-portal', lecturerPortalAdminRouter);
adminRouter.use('/payments', requirePermission('canPayments', 'Nemáte oprávnění k modulu Platby.'), paymentsRouter);
adminRouter.use('/', syncRouter);

// Backups & Audit routes (sub-router)
adminRouter.use('/', systemRouter);
adminRouter.use('/', kioskRouter);
adminRouter.use('/', liveMailRouter);
adminRouter.use('/', statsRouter);
adminRouter.use('/', emailRouter);

export { COLUMNS };
