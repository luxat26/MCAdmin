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
import { COLUMNS, COLUMN_BY_KEY, COLUMN_KEYS } from '../fields.js';
import { computePaymentColor, PAYMENT_COLOR_VALUES } from '../domain/payment-status.js';
import { matchesColumnFilter, buildColumnFilterMetadata } from '../domain/column-filters.js';
import { normalizeValue, validateRegistration, fold, nowLocal } from '../validate.js';
import { publicUser, actorOf, destroyUserSessions, isRootOwner } from '../auth.js';
import { toCSV, toXLSX } from '../exporters.js';
import { requestSync, runSync, forcePush, sheetsStatus, exportViewToSheet, getExportSheetDefaults } from '../sheets.js';
import { createTransporter } from '../email.js';
import {
  getRegistrationEmailSummaries,
  getRegistrationEmailHistory,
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
import { formsRouter } from './admin/forms.routes.js';
import { statsRouter } from './admin/stats.routes.js';
import { emailRouter } from './admin/email.routes.js';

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

adminRouter.use('/', formsRouter);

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
adminRouter.use('/', statsRouter);
adminRouter.use('/', emailRouter);

export { COLUMNS };
