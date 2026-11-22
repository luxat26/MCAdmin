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
  allForms,
  getForm,
  createForm,
  updateForm,
  deleteForm,
  allCustomFields,
  createCustomField,
  deleteCustomField,
  kvGet,
  kvSet,
  getEmailConfig,
  saveEmailConfig,
  allEmailTemplates,
  getEmailTemplate,
  saveEmailTemplate,
  deleteEmailTemplate
} from '../db.js';
import { COLUMNS, COLUMN_BY_KEY, COLUMN_KEYS, FIELDS } from '../fields.js';
import { computePaymentColor, PAYMENT_COLOR_VALUES } from '../domain/payment-status.js';
import { matchesColumnFilter, buildColumnFilterMetadata } from '../domain/column-filters.js';
import { normalizeValue, validateRegistration, fold, nowLocal } from '../validate.js';
import { publicUser, actorOf, destroyUserSessions, isRootOwner } from '../auth.js';
import { toCSV, toXLSX } from '../exporters.js';
import { requestSync, runSync, forcePush, sheetsStatus, ensureCustomTab, exportViewToSheet, getExportSheetDefaults, removeSyncedViewByViewId } from '../sheets.js';
import { computeStats } from '../stats.js';
import { compileEmail, sendEmail, sendBulkEmails, createTransporter, verifySmtp } from '../email.js';
import {
  getRegistrationEmailSummaries,
  getRegistrationEmailHistory,
  listEmailCampaigns,
  getEmailCampaignDetail,
  deleteEmailCampaign,
  clearSimulatedEmailCampaigns,
  getSentRegistrationMap,
  getEmailHistoryFilterOptions,
  filterRowsByEmailHistory
} from '../db/repos/email-history.repo.js';
import {
  allLiveMailTemplates,
  getRegistrationLiveMailSummaries,
  getRegistrationLiveMailHistory,
  getLiveMailFilterOptions,
  filterRowsByLiveMailHistory
} from '../db/repos/live-mail.repo.js';
import { requireAuth, requireFeedbackAuth, requirePermission, requireSuperadmin } from './admin/middleware.js';
import { systemRouter } from './admin/system.routes.js';
import { kioskRouter } from './admin/kiosk.routes.js';
import { liveMailRouter } from './admin/live-mail.routes.js';
import { feedbackRouter } from './admin/feedback.routes.js';

export const adminRouter = express.Router();
adminRouter.use('/feedback', requireFeedbackAuth, express.json({ limit: '6mb' }));
adminRouter.use('/', (req, res, next) => {
  if (req.path === '/feedback' || req.path.startsWith('/feedback/')) {
    return feedbackRouter(req, res, next);
  }
  return next();
});
adminRouter.use(requireAuth, express.json({ limit: '200kb' }));

// ------------------------------------------------- dotaz nad registracemi ----
/**
 * Vrátí registrace omezené na sloupce, které uživatel smí vidět.
 * Filtry/hledání/řazení nad nepovolenými sloupci se tiše ignorují.
 * Vyhledávání je inteligentně váhováno, aby shody ve jméně a e-mailu měly přednost.
 */
function queryRegistrations(perms, params) {
  const allowed = new Set(perms.columns);
  let cols = String(params.columns ?? '')
    .split(',')
    .filter((k) => allowed.has(k));
  if (!cols.length) cols = [...perms.columns];

  let filters = {};
  try {
    filters = typeof params.filters === 'string' ? JSON.parse(params.filters || '{}') : params.filters ?? {};
  } catch {}

  const formId = params.formId || params.form_id;
  let rows = allRegistrations(formId);

  if (params.ids) {
    const idList = String(params.ids).split(',').map((id) => Number(id.trim())).filter((n) => Number.isFinite(n) && n > 0);
    if (idList.length > 0) {
      const idSet = new Set(idList);
      rows = rows.filter((r) => idSet.has(Number(r.id)));
    }
  }

  for (const [key, f] of Object.entries(filters)) {
    if (!f) continue;
    if (key === '_payment_color') {
      if (!allowed.has('payment_status')) continue;
      const vals = Array.isArray(f) ? f : (Array.isArray(f.values) ? f.values : []);
      if (vals.length) {
        const colorSet = new Set(vals.map((v) => String(v ?? '').trim().toLowerCase()));
        rows = rows.filter((r) => colorSet.has(computePaymentColor(r)));
      }
      continue;
    }
    if (key === '_email_history') {
      if (!perms?.canEmail && !perms?.superadmin) continue;
      const mode = f.mode === 'sent' ? 'sent' : 'not_sent';
      const vals = Array.isArray(f) ? f : (Array.isArray(f.values) ? f.values : []);
      if (vals.length) {
        rows = filterRowsByEmailHistory(rows, { mode, values: vals });
      }
      continue;
    }
    if (key === '_live_mail_history') {
      if (!perms?.canLiveMail && !perms?.superadmin) continue;
      const mode = f.mode === 'sent' ? 'sent' : 'not_sent';
      const vals = Array.isArray(f) ? f : (Array.isArray(f.values) ? f.values : []);
      if (vals.length) {
        rows = filterRowsByLiveMailHistory(rows, { mode, values: vals });
      }
      continue;
    }
    if (!allowed.has(key)) continue;
    rows = rows.filter((r) => matchesColumnFilter(r, key, f));
  }

  const qtext = String(params.q ?? '').trim();
  if (qtext) {
    const needle = fold(qtext);
    const scored = [];

    for (const r of rows) {
      let score = 0;
      if (String(r.seq_id || r.id) === qtext || String(r.id) === qtext) {
        score = 1000;
      } else {
        const fn = fold(r.first_name || '');
        const ln = fold(r.last_name || '');
        const em = fold(r.email || '');
        const ph = fold(r.phone || '');
        const ci = fold(r.city || '');

        // Priorita 1: Jméno a příjmení
        if (fn === needle || ln === needle) score = Math.max(score, 600);
        else if (fn.startsWith(needle) || ln.startsWith(needle)) score = Math.max(score, 450);
        else if (`${fn} ${ln}`.includes(needle)) score = Math.max(score, 300);
        // Priorita 2: E-mail
        else if (em.startsWith(needle)) score = Math.max(score, 250);
        else if (em.includes(needle)) score = Math.max(score, 180);
        // Priorita 3: Město a telefon
        else if (ci.startsWith(needle)) score = Math.max(score, 120);
        else if (ci.includes(needle) || ph.includes(needle)) score = Math.max(score, 70);
        else {
          // Ostatní povolené sloupce (pouze nižší skóre)
          for (const k of perms.columns) {
            if (['first_name', 'last_name', 'email', 'phone', 'city'].includes(k)) continue;
            if (fold(r[k] || '').includes(needle)) {
              score = Math.max(score, 15);
              break;
            }
          }
          if (score === 0 && fold(r.internal_note || '').includes(needle)) {
            score = 15;
          }
        }
      }
      if (score > 0) scored.push({ r, score });
    }

    if (!params.sort || params.sort === 'id') {
      // Při vyhledávání bez explicitního řazení řadíme podle relevance (skóre sestupně)
      scored.sort((a, b) => b.score - a.score || (a.r.seq_id || a.r.id) - (b.r.seq_id || b.r.id));
      rows = scored.map((s) => s.r);
    } else {
      rows = scored.map((s) => s.r);
    }
  }

  const sort = params.sort === 'id' || allowed.has(params.sort) ? params.sort : (qtext ? '' : 'id');
  if (sort) {
    const dir = params.dir === 'desc' ? -1 : 1;
    const colMeta = COLUMN_BY_KEY[sort];
    const coll = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });

    rows.sort((a, b) => {
      const aSeq = a.seq_id || a.id;
      const bSeq = b.seq_id || b.id;
      if (sort === 'id') return (aSeq - bSeq) * dir;
      const va = a[sort] ?? '';
      const vb = b[sort] ?? '';

      // Datum chronologicky
      if (colMeta?.type === 'date' || colMeta?.type === 'datetime') {
        if (!va && !vb) return 0;
        if (!va) return 1;
        if (!vb) return -1;
        return va.localeCompare(vb) * dir;
      }

      // PSČ číselně
      if (colMeta?.type === 'zip') {
        const na = parseInt(String(va).replace(/\s/g, ''), 10) || 0;
        const nb = parseInt(String(vb).replace(/\s/g, ''), 10) || 0;
        return (na - nb || aSeq - bSeq) * dir;
      }

      // Standardní textové info abecedně dle české lokalizace
      const c = coll.compare(String(va), String(vb));
      return (c || aSeq - bSeq) * dir;
    });
  }

  return { cols, rows };
}

const project = (rows, cols, perms) => {
  const canSeePaymentColor = Boolean(perms?.columns?.includes('payment_status'));
  const canSeeEmailHistory = Boolean(perms?.canEmail || perms?.superadmin);
  const canSeeLiveMail = Boolean(perms?.canLiveMail || perms?.superadmin);
  const emailSummaries = canSeeEmailHistory ? getRegistrationEmailSummaries() : null;
  const liveMailSummaries = canSeeLiveMail ? getRegistrationLiveMailSummaries() : null;
  return rows.map((r) => {
    const emailInfo = emailSummaries ? emailSummaries.get(Number(r.id)) : null;
    const liveMailInfo = liveMailSummaries ? liveMailSummaries.get(Number(r.id)) : null;
    return Object.fromEntries([
      ['id', r.id],
      ['seq_id', r.seq_id || r.id],
      ['form_id', r.form_id || 1],
      ['internal_note', r.internal_note ?? ''],
      ...(canSeePaymentColor ? [['payment_color', computePaymentColor(r)]] : []),
      ...(canSeeEmailHistory ? [
        ['email_count', emailInfo?.count || 0],
        ['email_preview', emailInfo?.preview || []],
      ] : []),
      ...(canSeeLiveMail ? [
        ['live_mail_count', liveMailInfo?.count || 0],
        ['live_mail_preview', liveMailInfo?.preview || []],
        ['has_nfc', Boolean(String(r.nfc_uid || '').trim())],
      ] : []),
      ...cols.map((k) => [k, r[k]]),
    ]);
  });
};

adminRouter.use(
  ['/registrations', '/export', '/column-values', '/stats', '/email', '/live-mail'],
  requirePermission('accessAdmin', 'Nemáte oprávnění k modulu Administrativa.')
);

adminRouter.get('/registrations', async (req, res) => {
  if (req.query.sync === '1') {
    await runSync().catch(() => {});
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
  res.json({
    columns: cols,
    total: rows.length,
    grandTotal,
    page,
    pages,
    pageSize,
    rows: project(rows.slice((page - 1) * pageSize, page * pageSize), cols, req.perms),
  });
});

adminRouter.get('/export', async (req, res) => {
  if (!req.perms.canExport) return res.status(403).json({ error: 'Nemáte právo exportovat data.' });
  const { cols, rows } = queryRegistrations(req.perms, req.query);
  const exportRows = rows.map((r) => ({ ...r, id: r.seq_id || r.id }));
  const columns = [{ key: 'id', label: 'ID' }, ...cols.map((k) => COLUMN_BY_KEY[k])];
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
  const rows = allRegistrations(formId);
  const coll = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
  const result = {};

  for (const key of req.perms.columns) {
    const col = COLUMN_BY_KEY[key];
    if (!col) continue;
    const counts = new Map();

    // Předdefinované možnosti pro select / bool, aby šly vybrat i když v DB zatím nejsou
    if (col.type === 'bool') {
      counts.set('Ano', 0);
      counts.set('Ne', 0);
    } else if (Array.isArray(col.options)) {
      for (const opt of col.options) {
        counts.set(String(opt), 0);
      }
    }

    for (const r of rows) {
      const val = String(r[key] ?? '').trim();
      if (!val) continue;
      counts.set(val, (counts.get(val) || 0) + 1);
    }

    let entries = Array.from(counts.entries()).map(([value, count]) => ({ value, count }));
    if (!col.options && col.type !== 'bool') {
      // U textových sloupců (např. město, organizace) seřadíme podle četnosti sestupně a abecedně
      entries.sort((a, b) => b.count - a.count || coll.compare(a.value, b.value));
      entries = entries.slice(0, 120);
    }
    result[key] = entries;
  }

  if (req.perms.columns.includes('payment_status')) {
    const colorCounts = new Map(PAYMENT_COLOR_VALUES.map((c) => [c, 0]));
    for (const r of rows) {
      const c = computePaymentColor(r);
      colorCounts.set(c, (colorCounts.get(c) || 0) + 1);
    }
    result._payment_color = PAYMENT_COLOR_VALUES.map((value) => ({
      value,
      count: colorCounts.get(value) || 0,
    }));
  }

  if (req.perms.canEmail || req.perms.superadmin) {
    result._email_history = getEmailHistoryFilterOptions(allEmailTemplates());
  }

  if (req.perms.canLiveMail || req.perms.superadmin) {
    result._live_mail_history = getLiveMailFilterOptions(allLiveMailTemplates());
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
    const { cols, rows } = queryRegistrations(req.perms, body);
    const exportRows = rows.map((r) => ({ ...r, id: r.seq_id || r.id }));
    const columns = [{ key: 'id', label: 'ID' }, ...cols.map((k) => COLUMN_BY_KEY[k]).filter(Boolean)];

    const out = await exportViewToSheet({
      sheetUrl: body.sheetUrl,
      tabName: body.tabName,
      columns,
      rows: exportRows,
      viewConfig: {
        viewId: body.viewId || null,
        formId: body.formId || 1,
        filters: body.filters || {},
        q: body.q || '',
        sort: body.sort || 'id',
        dir: body.dir || 'asc',
      },
    });

    audit({
      actor: actorOf(req.user),
      action: 'export_sheets',
      note: `Export pohledu do Google Sheets (list „${out.tabName}“, ${out.rowsCount} řádků, 2-way sync aktivní, sloupce: ${cols.join(', ')})`,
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
  }
  if (!rec) return res.status(404).json({ error: 'Registrace nenalezena.' });
  const projected = {
    id: rec.id,
    seq_id: rec.seq_id || rec.id,
    form_id: rec.form_id || 1,
    internal_note: rec.internal_note ?? '',
  };
  if (req.perms.columns.includes('payment_status')) {
    projected.payment_color = computePaymentColor(rec);
  }
  if (req.perms.canEmail || req.perms.superadmin) {
    projected.email_history = getRegistrationEmailHistory(rec.id);
  }
  if (req.perms.canLiveMail || req.perms.superadmin) {
    projected.live_mail_history = getRegistrationLiveMailHistory(rec.id);
  }
  for (const k of req.perms.columns) projected[k] = rec[k] ?? '';
  res.json(projected);
});

adminRouter.post('/registrations', (req, res) => {
  if (!req.perms.canCreate && !req.perms.superadmin) {
    return res.status(403).json({ error: 'Nemáte oprávnění vytvářet nové registrace.' });
  }
  const input = req.body?.data || req.body || {};
  const formId = Number(req.body?.formId || req.body?.form_id || input.form_id || 1);
  const form = getForm(formId) || getForm(1);
  const v = validateRegistration(input, form?.fieldsConfig);
  if (!v.ok) return res.status(400).json({ error: 'Formulář obsahuje chyby', errors: v.errors });
  const { id, reg, seqId } = tx(() => {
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
  requestSync();
  res.json({ ok: true, id, seq_id: seqId, registration: reg });
});

adminRouter.patch('/registrations/:id', (req, res) => {
  if (!req.perms.canEdit && !req.perms.superadmin) return res.status(403).json({ error: 'Nemáte právo upravovat registrace.' });
  const id = Number(req.params.id);
  const rec = getRegistration(id);
  if (!rec) return res.status(404).json({ error: 'Registrace nenalezena.' });

  // Podpora jak jedné buňky { field, value }, tak celého formuláře { data: { first_name: '...', ... } }
  const updates = {};
  let hasInternalNoteUpdate = false;
  let nextInternalNote = rec.internal_note ?? '';

  if (req.body?.data && typeof req.body.data === 'object') {
    for (const [k, v] of Object.entries(req.body.data)) {
      if (k === 'internal_note') {
        hasInternalNoteUpdate = true;
        nextInternalNote = String(v ?? '').trim().slice(0, 2000);
      } else if (req.perms.columns.includes(k)) {
        updates[k] = v;
      }
    }
  } else if (req.body?.field) {
    if (req.body.field === 'internal_note') {
      hasInternalNoteUpdate = true;
      nextInternalNote = String(req.body.value ?? '').trim().slice(0, 2000);
    } else {
      if (!req.perms.columns.includes(req.body.field)) return res.status(403).json({ error: 'K tomuto sloupci nemáte přístup.' });
      updates[req.body.field] = req.body.value;
    }
  }

  const errors = {};
  const normalized = {};
  const recForm = getForm(rec.form_id || 1);
  const fCfg = recForm?.fieldsConfig || {};
  for (const [key, val] of Object.entries(updates)) {
    const col = COLUMN_BY_KEY[key];
    if (!col || col.readonly) continue;
    const ov = fCfg[key];
    const effectiveCol = ov && ov.required !== undefined ? { ...col, required: !!ov.required } : col;
    const n = normalizeValue(effectiveCol, val);
    if (!n.ok) errors[key] = n.error;
    else normalized[key] = n.value;
  }

  if (Object.keys(errors).length) return res.status(400).json({ error: 'Neplatná data', errors });

  let syncedFieldChanged = false;
  tx(() => {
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
  });

  if (syncedFieldChanged) {
    requestSync();
  }
  const updated = getRegistration(id);
  const returnedValue = req.body?.field === 'internal_note'
    ? nextInternalNote
    : (req.body?.field ? normalized[req.body.field] : undefined);
  res.json({ ok: true, registration: updated, value: returnedValue });
});

adminRouter.delete('/registrations/:id', (req, res) => {
  if (!req.perms.canDelete && !req.perms.superadmin) return res.status(403).json({ error: 'Nemáte právo mazat registrace.' });
  const id = Number(req.params.id);
  const rec = getRegistration(id);
  if (!rec) return res.status(404).json({ error: 'Registrace nenalezena.' });
  deleteRegistration(id);
  audit({ actor: actorOf(req.user), action: 'delete', registrationId: id, oldValue: JSON.stringify(rec), note: `${rec.first_name} ${rec.last_name} (#${rec.seq_id || rec.id})` });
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

// ----------------------------------------------------------- formuláře ----
adminRouter.get('/forms', (_req, res) => {
  res.json(allForms());
});

adminRouter.post('/forms', async (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases && !req.perms.canCreate) {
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

  const formId = createForm({ slug, title, description, sheetTab, layoutMode, fieldsConfig });
  const created = getForm(formId);
  audit({ actor: actorOf(req.user), action: 'form_create', note: `Nový formulář #${formId}: ${created.title} (List: ${created.sheet_tab})` });

  // Vytvoříme záložku i v Google Sheets pokud jsou propojené
  try {
    await ensureCustomTab(created.sheet_tab);
  } catch (e) {
    console.warn('ensureCustomTab notice:', e.message);
  }

  res.json({ ok: true, form: created });
});

adminRouter.patch('/forms/:id', async (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases && !req.perms.canManageStudio && !req.perms.canCreate && !req.perms.canEdit) {
    return res.status(403).json({ error: 'Nemáte oprávnění upravovat nastavení formulářů.' });
  }
  const id = Number(req.params.id);
  const body = req.body || {};
  const prev = getForm(id);
  if (!prev) return res.status(404).json({ error: 'Formulář nenalezen.' });

  try {
    const f = updateForm(id, {
      title: body.title,
      description: body.description,
      slug: body.slug,
      sheetTab: body.sheetTab ?? body.sheet_tab,
      isActive: body.isActive !== undefined ? body.isActive : body.is_active,
      layoutMode: 'steps',
      fieldsConfig: body.fieldsConfig ?? body.fields_config,
    });
    if (f.sheet_tab && f.sheet_tab !== prev.sheet_tab) {
      try {
        await ensureCustomTab(f.sheet_tab);
        requestSync();
      } catch {}
    }
    audit({ actor: actorOf(req.user), action: 'form_update', note: `Upraven formulář #${id}: ${f.title} (List: ${f.sheet_tab}, Stav: ${f.is_active ? 'Otevřeno' : 'Uzavřeno'})` });
    res.json({ ok: true, form: f });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

adminRouter.delete('/forms/:id', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageDatabases && !req.perms.canDelete) {
    return res.status(403).json({ error: 'Nemáte oprávnění mazat databáze a formuláře.' });
  }
  try {
    const deleted = deleteForm(Number(req.params.id));
    audit({ actor: actorOf(req.user), action: 'form_delete', note: `Smazána databáze/formulář #${deleted.id}: ${deleted.title} (${deleted.reg_count || 0} záznamů)` });
    res.json({ ok: true, deleted, forms: allForms() });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// -------------------------------------------------------- vlastní pole ----
adminRouter.get('/custom-fields', (_req, res) => {
  res.json({ customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
});

adminRouter.post('/custom-fields', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageStudio && !req.perms.canCreate && !req.perms.canEdit) {
    return res.status(403).json({ error: 'Nemáte oprávnění přidávat vlastní otázky.' });
  }
  try {
    const key = createCustomField(req.body || {});
    audit({ actor: actorOf(req.user), action: 'custom_field_create', field: key, note: `Přidána vlastní otázka: ${req.body?.label || key} (${req.body?.type || 'text'})` });
    requestSync();
    res.json({ ok: true, key, customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

adminRouter.delete('/custom-fields/:key', (req, res) => {
  if (!req.perms.superadmin && !req.perms.canManageStudio && !req.perms.canCreate && !req.perms.canEdit) {
    return res.status(403).json({ error: 'Nemáte oprávnění mazat vlastní otázky.' });
  }
  try {
    deleteCustomField(req.params.key);
    audit({ actor: actorOf(req.user), action: 'custom_field_delete', field: req.params.key, note: `Smazána vlastní otázka: ${req.params.key}` });
    res.json({ ok: true, customFields: allCustomFields(), fields: FIELDS, columns: COLUMNS });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ----------------------------------------------------------- pohledy ----
adminRouter.get('/views', (req, res) => {
  const views = db.prepare('SELECT id, name, config FROM saved_views WHERE user_id = ? ORDER BY name').all(req.user.id);
  res.json(views.map((v) => ({ ...v, config: JSON.parse(v.config) })));
});

adminRouter.post('/views', (req, res) => {
  const name = String(req.body?.name ?? '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Zadejte název pohledu.' });
  const cfg = req.body?.config ?? {};
  const existing = db.prepare('SELECT id FROM saved_views WHERE user_id = ? AND name = ?').get(req.user.id, name);
  let viewId;
  if (existing) {
    db.prepare('UPDATE saved_views SET config = ? WHERE id = ?').run(JSON.stringify(cfg), existing.id);
    viewId = existing.id;
  } else {
    const info = db.prepare('INSERT INTO saved_views (user_id, name, config, created_at) VALUES (?, ?, ?, ?)').run(req.user.id, name, JSON.stringify(cfg), nowLocal());
    viewId = Number(info.lastInsertRowid);
  }

  // Pokud je s tímto pohledem propojený list v Google Sheets, aktualizujeme jeho pravidla a spustíme sync
  const syncedViews = kvGet('synced_view_sheets', []);
  let updatedSync = false;
  for (const sv of syncedViews) {
    if (Number(sv.viewId) === Number(viewId) || String(sv.tabName || '').toLowerCase() === name.toLowerCase()) {
      sv.viewId = viewId;
      if (cfg.formId) sv.formId = Number(cfg.formId);
      if (Array.isArray(cfg.columns) && cfg.columns.length) sv.columns = cfg.columns;
      if (cfg.filters !== undefined) sv.filters = cfg.filters;
      if (cfg.q !== undefined) sv.q = cfg.q;
      if (cfg.sortBy) sv.sort = cfg.sortBy;
      if (cfg.sortDir) sv.dir = cfg.sortDir;
      updatedSync = true;
    }
  }
  if (updatedSync) {
    kvSet('synced_view_sheets', syncedViews);
    requestSync(500);
  }

  res.json({ ok: true, id: viewId });
});

adminRouter.delete('/views/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM saved_views WHERE id = ? AND user_id = ?').run(id, req.user.id);
  removeSyncedViewByViewId(id);
  res.json({ ok: true });
});

// ======================================================= SERVIS: USERS ====
const su = express.Router();
su.use(requirePermission('canService', 'Přístup ke správě uživatelů vyžaduje servisní oprávnění.'));
adminRouter.use('/users', su);

function getUserMutationDenialReason(actorUser, actorPerms, targetUser, requestedRole) {
  if (isRootOwner(targetUser)) {
    return 'Hlavní vlastník systému (Root Owner) je chráněný a nelze jej upravovat ani smazat.';
  }
  const actorIsRoot = isRootOwner(actorUser);
  if (!actorIsRoot && (targetUser.role === 'superadmin' || requestedRole === 'superadmin')) {
    return 'Pouze hlavní vlastník systému (tomasekluksik@gmail.com) smí přidělovat roli superadmina nebo spravovat účty superadminů.';
  }
  if (!actorPerms.superadmin && (targetUser.role === 'superadmin' || requestedRole === 'superadmin')) {
    return 'Pouze hlavní vlastník systému smí spravovat účty superadminů.';
  }
  return null;
}

su.get('/', (_req, res) => {
  const users = db.prepare("SELECT * FROM users ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, email").all();
  res.json(users.map(publicUser));
});

su.patch('/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  const b = req.body ?? {};
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, b.role);
  if (deniedReason) return res.status(403).json({ error: deniedReason });
  const self = id === req.user.id;
  const role = ['admin', 'superadmin'].includes(b.role) ? b.role : u.role;
  const status = ['pending', 'active', 'disabled'].includes(b.status) ? b.status : u.status;
  if (self && (role !== u.role || status !== u.status)) return res.status(400).json({ error: 'Vlastní roli ani stav nelze měnit.' });
  const columns = Array.isArray(b.columns) ? b.columns.filter((k) => COLUMN_KEYS.includes(k)) : JSON.parse(u.columns);
  const nextService = b.canService === undefined ? (u.can_service || 0) : (b.canService ? 1 : 0);
  const next = {
    role,
    status,
    columns: JSON.stringify(columns),
    access_admin: b.accessAdmin === undefined ? (u.access_admin ?? 1) : (b.accessAdmin ? 1 : 0),
    access_databases: b.accessDatabases === undefined ? (u.access_databases ?? 1) : (b.accessDatabases ? 1 : 0),
    access_studio: b.accessStudio === undefined ? (u.access_studio ?? 1) : (b.accessStudio ? 1 : 0),
    access_kiosk: b.accessKiosk === undefined ? (u.access_kiosk ?? 1) : (b.accessKiosk ? 1 : 0),
    can_manage_databases: b.canManageDatabases === undefined ? (u.can_manage_databases ?? 0) : (b.canManageDatabases ? 1 : 0),
    can_manage_studio: b.canManageStudio === undefined ? (u.can_manage_studio ?? 0) : (b.canManageStudio ? 1 : 0),
    can_edit_kiosk: b.canEditKiosk === undefined ? (u.can_edit_kiosk ?? 0) : (b.canEditKiosk ? 1 : 0),
    can_export: b.canExport === undefined ? u.can_export : b.canExport ? 1 : 0,
    can_edit: b.canEdit === undefined ? u.can_edit : b.canEdit ? 1 : 0,
    can_delete: b.canDelete === undefined ? u.can_delete : b.canDelete ? 1 : 0,
    can_create: b.canCreate === undefined ? (u.can_create || 0) : b.canCreate ? 1 : 0,
    can_sync: b.canSync !== undefined ? (b.canSync ? 1 : 0) : (b.canService !== undefined ? nextService : (u.can_sync || 0)),
    can_backups: b.canBackups !== undefined ? (b.canBackups ? 1 : 0) : (b.canService !== undefined ? nextService : (u.can_backups || 0)),
    can_audit: b.canAudit !== undefined ? (b.canAudit ? 1 : 0) : (b.canService !== undefined ? nextService : (u.can_audit || 0)),
    can_stats: b.canStats === undefined ? (u.can_stats || 0) : (b.canStats ? 1 : 0),
    can_email: b.canEmail === undefined ? (u.can_email || 0) : (b.canEmail ? 1 : 0),
    can_live_mail: b.canLiveMail === undefined ? (u.can_live_mail || 0) : (b.canLiveMail ? 1 : 0),
    can_service: nextService,
  };
  tx(() => {
    db.prepare(`
      UPDATE users SET
        role = ?, status = ?, columns = ?,
        access_admin = ?, access_databases = ?, access_studio = ?, access_kiosk = ?,
        can_manage_databases = ?, can_manage_studio = ?, can_edit_kiosk = ?,
        can_export = ?, can_edit = ?, can_delete = ?,
        can_create = ?, can_sync = ?, can_backups = ?, can_audit = ?, can_stats = ?, can_email = ?, can_live_mail = ?, can_service = ?
      WHERE id = ?
    `).run(
      next.role, next.status, next.columns,
      next.access_admin, next.access_databases, next.access_studio, next.access_kiosk,
      next.can_manage_databases, next.can_manage_studio, next.can_edit_kiosk,
      next.can_export, next.can_edit, next.can_delete,
      next.can_create, next.can_sync, next.can_backups, next.can_audit, next.can_stats, next.can_email, next.can_live_mail, next.can_service,
      id
    );
    if (status !== 'active') destroyUserSessions(id);
    const changes = Object.keys(next).filter((k) => String(next[k]) !== String(u[k]));
    if (changes.length) {
      audit({
        actor: actorOf(req.user),
        action: 'user_permissions',
        note: `${u.email}: ` + changes.map((k) => `${k}: ${u[k]} → ${next[k]}`).join('; '),
      });
    }
  });
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
});

su.post('/:id/approve', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  const b = req.body ?? {};
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, b.role);
  if (deniedReason) return res.status(403).json({ error: deniedReason });
  const role = ['admin', 'superadmin'].includes(b.role) ? b.role : 'admin';
  const columns = Array.isArray(b.columns) && b.columns.length
    ? b.columns.filter((k) => COLUMN_KEYS.includes(k))
    : [...COLUMN_KEYS];
  const accessAdmin = b.accessAdmin !== undefined ? (b.accessAdmin ? 1 : 0) : 1;
  const accessDatabases = b.accessDatabases !== undefined ? (b.accessDatabases ? 1 : 0) : 1;
  const accessStudio = b.accessStudio !== undefined ? (b.accessStudio ? 1 : 0) : 1;
  const accessKiosk = b.accessKiosk !== undefined ? (b.accessKiosk ? 1 : 0) : 1;
  const canManageDatabases = b.canManageDatabases ? 1 : 0;
  const canManageStudio = b.canManageStudio ? 1 : 0;
  const canEditKiosk = b.canEditKiosk ? 1 : 0;
  const canExport = b.canExport !== undefined ? (b.canExport ? 1 : 0) : 1;
  const canEdit = b.canEdit !== undefined ? (b.canEdit ? 1 : 0) : 1;
  const canDelete = b.canDelete ? 1 : 0;
  const canCreate = b.canCreate !== undefined ? (b.canCreate ? 1 : 0) : 1;
  const canService = b.canService ? 1 : 0;
  const canSync = b.canSync !== undefined ? (b.canSync ? 1 : 0) : canService;
  const canBackups = b.canBackups !== undefined ? (b.canBackups ? 1 : 0) : canService;
  const canAudit = b.canAudit !== undefined ? (b.canAudit ? 1 : 0) : canService;
  const canStats = b.canStats ? 1 : 0;
  const canEmail = b.canEmail ? 1 : 0;
  const canLiveMail = b.canLiveMail ? 1 : 0;

  tx(() => {
    db.prepare(`
      UPDATE users SET
        status = 'active', role = ?, columns = ?,
        access_admin = ?, access_databases = ?, access_studio = ?, access_kiosk = ?,
        can_manage_databases = ?, can_manage_studio = ?, can_edit_kiosk = ?,
        can_export = ?, can_edit = ?, can_delete = ?,
        can_create = ?, can_sync = ?, can_backups = ?, can_audit = ?, can_stats = ?, can_email = ?, can_live_mail = ?, can_service = ?
      WHERE id = ?
    `).run(
      role, JSON.stringify(columns),
      accessAdmin, accessDatabases, accessStudio, accessKiosk,
      canManageDatabases, canManageStudio, canEditKiosk,
      canExport, canEdit, canDelete,
      canCreate, canSync, canBackups, canAudit, canStats, canEmail, canLiveMail, canService,
      id
    );

    audit({ actor: actorOf(req.user), action: 'user_approved', note: `Schválen uživatel ${u.email} (${role}, ${columns.length} sloupců)` });
  });
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
});

su.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, null);
  if (deniedReason) return res.status(403).json({ error: deniedReason });
  if (id === req.user.id) return res.status(400).json({ error: 'Nelze smazat vlastní účet.' });
  tx(() => {
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    destroyUserSessions(id);
    audit({ actor: actorOf(req.user), action: 'user_deleted', note: `Smazán účet ${u.email}` });
  });
  res.json({ ok: true });
});

// ======================================================= MODULÁRNÍ OPRÁVNĚNÍ ====
// Sync routes (přístup mají ti co mají canSync nebo superadmin)
adminRouter.get('/sync/status', (req, res) => {
  if (!req.perms?.canSync && !req.perms?.superadmin) return res.status(403).json({ error: 'Nemáte oprávnění k zobrazení synchronizace.' });
  res.json(sheetsStatus());
});

adminRouter.post('/sync/run', async (req, res) => {
  if (!req.perms?.canSync && !req.perms?.superadmin) return res.status(403).json({ error: 'Nemáte oprávnění spustit synchronizaci.' });
  try {
    const r = await runSync();
    res.json({ ok: true, result: r, status: sheetsStatus() });
  } catch (e) {
    res.status(500).json({ error: e.message, status: sheetsStatus() });
  }
});

adminRouter.post('/sync/force-push', async (req, res) => {
  if (!req.perms?.canSync && !req.perms?.superadmin) return res.status(403).json({ error: 'Nemáte oprávnění k přepsání Sheets.' });
  try {
    await forcePush(actorOf(req.user));
    res.json({ ok: true, status: sheetsStatus() });
  } catch (e) {
    res.status(500).json({ error: e.message, status: sheetsStatus() });
  }
});

adminRouter.get('/sync/issues', (req, res) => {
  if (!req.perms?.canSync && !req.perms?.superadmin) return res.status(403).json({ error: 'Nemáte oprávnění k chybám synchronizace.' });
  const resolved = req.query.resolved === '1' ? 1 : 0;
  res.json(db.prepare('SELECT * FROM sync_issues WHERE resolved = ? ORDER BY id DESC LIMIT 500').all(resolved));
});

adminRouter.post('/sync/issues/:id/resolve', (req, res) => {
  if (!req.perms?.canSync && !req.perms?.superadmin) return res.status(403).json({ error: 'Nemáte oprávnění.' });
  db.prepare('UPDATE sync_issues SET resolved = 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

adminRouter.post('/sync/issues/resolve-all', (req, res) => {
  if (!req.perms?.canSync && !req.perms?.superadmin) return res.status(403).json({ error: 'Nemáte oprávnění.' });
  db.prepare('UPDATE sync_issues SET resolved = 1 WHERE resolved = 0').run();
  res.json({ ok: true });
});

// Backups & Audit routes (sub-router)
adminRouter.use('/', systemRouter);
adminRouter.use('/', kioskRouter);
adminRouter.use('/', liveMailRouter);

// ========================================================= STATISTIKY ====
adminRouter.get('/stats', requirePermission('canStats', 'Nemáte oprávnění k prohlížení statistik.'), (req, res) => {
  const formIdParam = req.query.formId || req.query.form_id;
  const formId = formIdParam && formIdParam !== 'all' ? Number(formIdParam) : null;

  // Načteme záznamy pro daný formulář nebo celou databázi
  const records = formId ? allRegistrations(formId) : allRegistrations();

  const stats = computeStats({
    records,
    allowedColumns: req.perms.columns,
    customQuery: {
      groupBy: req.query.groupBy,
      ageMin: req.query.ageMin,
      ageMax: req.query.ageMax,
      gender: req.query.gender,
      city: req.query.city,
      search: req.query.q || req.query.search,
    }
  });

  const forms = allForms();
  res.json({
    ok: true,
    formId: formId || 'all',
    forms,
    stats
  });
});

// ========================================================= POŠTA A E-MAILY ====
const requireEmailPerm = requirePermission('canEmail', 'Nemáte oprávnění k odesílání e-mailů ani správě pošty.');

// Konfigurace e-mailu (heslo je maskováno pro bezpečný přenos)
adminRouter.get('/email/config', requireEmailPerm, (req, res) => {
  const cfg = getEmailConfig();
  res.json({
    ok: true,
    config: {
      ...cfg,
      smtpPass: cfg.smtpPass ? '********' : '',
      hasSmtpPass: Boolean(cfg.smtpPass)
    }
  });
});

// Bezpečné zobrazení hesla aplikace (pouze pro superadmina)
adminRouter.get('/email/reveal-pass', requireEmailPerm, (req, res) => {
  if (!req.perms?.superadmin) {
    return res.status(403).json({ error: 'Pouze superadmin smí zobrazit heslo aplikace.' });
  }
  const cfg = getEmailConfig();
  res.json({
    ok: true,
    smtpUser: cfg.smtpUser || '',
    smtpPass: cfg.smtpPass || ''
  });
});

// Uložení konfigurace e-mailu
adminRouter.post('/email/config', requireEmailPerm, (req, res) => {
  const cur = getEmailConfig();
  const body = req.body || {};

  // Pouze superadmin smí konfigurovat SMTP server
  if (!req.perms?.superadmin && (body.smtpHost !== undefined || body.smtpPort !== undefined || body.smtpUser !== undefined || body.smtpPass !== undefined)) {
    return res.status(403).json({ error: 'Pouze superadmin smí měnit nastavení SMTP serveru.' });
  }

  const update = { ...body };
  // Ochrana hesla: Pokud je heslo prázdné nebo maskované (hvězdičky/tečky), ponecháme stávající uložené heslo!
  const rawPass = typeof update.smtpPass === 'string' ? update.smtpPass.trim() : '';
  if (!rawPass || rawPass === '********' || rawPass === '••••••••••••••••' || rawPass === '••••••••') {
    update.smtpPass = cur.smtpPass;
  }

  const saved = saveEmailConfig(update);
  audit({
    actor: actorOf(req.user),
    action: 'email_config_update',
    note: 'Úprava konfigurace e-mailového modulu (trvalé uložení)'
  });

  res.json({
    ok: true,
    config: {
      ...saved,
      smtpPass: saved.smtpPass ? '********' : '',
      hasSmtpPass: Boolean(saved.smtpPass)
    }
  });
});

// Seznam šablon
adminRouter.get('/email/templates', requireEmailPerm, (req, res) => {
  res.json({ ok: true, templates: allEmailTemplates() });
});

// Uložení šablony
adminRouter.post('/email/templates', requireEmailPerm, (req, res) => {
  const { id, key, name, subject, body } = req.body || {};
  if (!name || !subject) {
    return res.status(400).json({ error: 'Název i předmět šablony jsou povinné.' });
  }
  const tpl = saveEmailTemplate({ id, key, name, subject, body: body || '' });
  audit({
    actor: actorOf(req.user),
    action: 'email_template_save',
    note: `Uložení e-mailové šablony: ${tpl.name} (#${tpl.id})`
  });
  res.json({ ok: true, template: tpl });
});

// Smazání šablony
adminRouter.delete('/email/templates/:id', requireEmailPerm, (req, res) => {
  const id = Number(req.params.id);
  try {
    const deleted = deleteEmailTemplate(id);
    audit({
      actor: actorOf(req.user),
      action: 'email_template_delete',
      note: `Smazání e-mailové šablony: ${deleted.name} (#${deleted.id})`
    });
    res.json({ ok: true, deleted: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Náhled e-mailu pro danou šablonu a účastníka
adminRouter.post('/email/preview', requireEmailPerm, async (req, res) => {
  const { templateId, templateKey, customSubject, customBody, registrationId } = req.body || {};
  let tpl = null;
  if (templateId || templateKey) {
    tpl = getEmailTemplate(templateId || templateKey);
  }
  if (!tpl) {
    tpl = {
      subject: customSubject || 'Zpráva z MC 2026',
      body: customBody || ''
    };
  } else if (customSubject !== undefined || customBody !== undefined) {
    tpl = {
      ...tpl,
      subject: customSubject ?? tpl.subject,
      body: customBody ?? tpl.body
    };
  }

  let registration = null;
  if (registrationId) {
    registration = getRegistration(registrationId);
  }
  if (!registration) {
    registration = {
      id: 999,
      seq_id: 1042,
      form_id: 1,
      first_name: 'Jan',
      last_name: 'Novák',
      email: 'jan.novak@example.cz',
      phone: '+420 777 123 456',
      city: 'Brno',
      ticket_type: 'Standard',
      diet: 'Bez laktózy',
      created_at: nowLocal()
    };
  }

  try {
    const compiled = await compileEmail({
      template: tpl,
      registration,
      config: getEmailConfig(),
      allowedColumns: req.perms?.columns || []
    });
    res.json({ ok: true, preview: compiled });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Zkušební testovací e-mail na zadanou adresu (např. administrátora)
adminRouter.post('/email/test', requireEmailPerm, async (req, res) => {
  const { targetEmail, templateId, templateKey, customSubject, customBody, registrationId } = req.body || {};
  const to = String(targetEmail || req.user.email || '').trim();
  if (!to || !to.includes('@')) {
    return res.status(400).json({ error: 'Zadejte platnou cílovou e-mailovou adresu pro test.' });
  }

  let tpl = null;
  if (templateId || templateKey) {
    tpl = getEmailTemplate(templateId || templateKey);
  }
  if (!tpl) {
    tpl = {
      subject: customSubject || 'Zkušební testovací e-mail – MC 2026',
      body: customBody || 'Toto je zkušební e-mail z administrativního systému MC 2026.'
    };
  } else if (customSubject !== undefined || customBody !== undefined) {
    tpl = {
      ...tpl,
      subject: customSubject ?? tpl.subject,
      body: customBody ?? tpl.body
    };
  }

  let registration = null;
  if (registrationId) {
    registration = getRegistration(registrationId);
  }
  if (!registration) {
    registration = {
      id: 999,
      seq_id: 1042,
      form_id: 1,
      first_name: 'Jan',
      last_name: 'Novák (TEST)',
      email: to,
      phone: '+420 777 123 456',
      city: 'Brno',
      ticket_type: 'Standard',
      diet: 'Standard',
      created_at: nowLocal()
    };
  }

  try {
    const cfg = getEmailConfig();
    const compiled = await compileEmail({
      template: tpl,
      registration,
      config: cfg,
      allowedColumns: req.perms?.columns || []
    });

    const sendRes = await sendEmail({
      to,
      subject: `[TEST] ${compiled.subject}`,
      html: compiled.html,
      text: compiled.text,
      config: cfg
    });

    audit({
      actor: actorOf(req.user),
      action: 'email_test',
      note: `Testovací e-mail odeslán na ${to}${sendRes.simulated ? ' [Simulace]' : ''}`
    });

    res.json({
      ok: true,
      messageId: sendRes.messageId,
      simulated: sendRes.simulated,
      to
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ověření spojení se SMTP serverem
adminRouter.post('/email/verify-smtp', requireEmailPerm, async (req, res) => {
  try {
    let cfg = getEmailConfig();
    if (req.body && (req.body.smtpHost || req.body.smtpUser !== undefined)) {
      const rawPass = typeof req.body.smtpPass === 'string' ? req.body.smtpPass.trim() : '';
      const effectivePass = (!rawPass || rawPass === '********' || rawPass === '••••••••••••••••' || rawPass === '••••••••')
        ? cfg.smtpPass
        : req.body.smtpPass;

      cfg = {
        ...cfg,
        smtpHost: req.body.smtpHost !== undefined ? req.body.smtpHost : cfg.smtpHost,
        smtpPort: req.body.smtpPort !== undefined ? Number(req.body.smtpPort) : cfg.smtpPort,
        smtpUser: req.body.smtpUser !== undefined ? req.body.smtpUser : cfg.smtpUser,
        smtpPass: effectivePass,
        simulationMode: req.body.simulationMode !== undefined ? Boolean(req.body.simulationMode) : cfg.simulationMode
      };
    }
    const result = await verifySmtp(cfg);
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Hromadné rozeslání vybraným příjemcům
adminRouter.post('/email/send-bulk', requireEmailPerm, async (req, res) => {
  if (!req.perms?.superadmin && !req.perms?.columns.includes('email')) {
    return res.status(403).json({ error: 'Nemáte oprávnění k prohlížení a používání e-mailových adres.' });
  }

  const { recipientIds, templateId, templateKey, customSubject, customBody, skipAlreadySent } = req.body || {};
  if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
    return res.status(400).json({ error: 'Nebyli vybráni žádní příjemci.' });
  }

  const recipients = [];
  for (const id of recipientIds) {
    const r = getRegistration(id);
    if (r && r.email && r.email.trim()) {
      recipients.push(r);
    }
  }

  if (recipients.length === 0) {
    return res.status(400).json({ error: 'Žádný z vybraných účastníků nemá platnou e-mailovou adresu.' });
  }

  let template = null;
  if (templateId || templateKey) {
    template = getEmailTemplate(templateId || templateKey);
  }

  try {
    const result = await sendBulkEmails({
      recipients,
      template,
      customSubject,
      customBody,
      actor: actorOf(req.user),
      skipAlreadySent: Boolean(skipAlreadySent),
      allowedColumns: req.perms?.columns || []
    });

    res.json({
      ok: true,
      ...result
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Historie rozeslaných e-mailů a kampaní
adminRouter.get('/email/history', requireEmailPerm, (_req, res) => {
  res.json({
    ok: true,
    campaigns: listEmailCampaigns(),
    sentMap: getSentRegistrationMap(),
  });
});

adminRouter.post('/email/history/clear-simulated', requireEmailPerm, (req, res) => {
  const deletedCount = clearSimulatedEmailCampaigns(actorOf(req.user));
  res.json({ ok: true, deletedCount });
});

adminRouter.get('/email/history/:id', requireEmailPerm, (req, res) => {
  const detail = getEmailCampaignDetail(Number(req.params.id));
  if (!detail) return res.status(404).json({ error: 'E-mailová kampaň nenalezena.' });
  res.json({ ok: true, ...detail });
});

adminRouter.delete('/email/history/:id', requireEmailPerm, (req, res) => {
  const ok = deleteEmailCampaign(Number(req.params.id), actorOf(req.user));
  if (!ok) return res.status(404).json({ error: 'E-mailová kampaň nenalezena.' });
  res.json({ ok: true });
});

export { COLUMNS };
