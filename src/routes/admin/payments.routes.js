// =============================================================================
//  Layer 3 Router: /api/admin/payments – import výpisů a párování plateb (issue #189)
//  Přístup: oprávnění canPayments (viz admin.js) + viditelné sloupce (ADR-003).
// =============================================================================

import express from 'express';
import { actorOf } from '../../auth.js';
import { getPaymentSettings, savePaymentSettings } from '../../db/repos/payments.repo.js';
import {
  PaymentsError, previewStatementImport, applyStatementImport, recheckAll, getPaymentsOverview,
  searchRegistrationsForPayment, assignPayment, ignorePayment, revertImport,
} from '../../services/payments.service.js';

export const paymentsRouter = express.Router();

const REQUIRED_COLUMNS = ['first_name', 'last_name', 'total_price', 'payment_status'];
const MAX_FILE_BYTES = 8 * 1024 * 1024;

paymentsRouter.use((req, res, next) => {
  const cols = req.perms?.columns || [];
  if (!req.perms?.superadmin && !REQUIRED_COLUMNS.every((c) => cols.includes(c))) {
    return res.status(403).json({ error: 'Pro modul Platby potřebujete vidět sloupce jméno, příjmení, cena a stav platby.' });
  }
  return next();
});

/** Obalí handler: PaymentsError i chyby validace nastavení -> { error } s kódem 400/404. */
const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    const status = err instanceof PaymentsError ? err.status : 400;
    res.status(status).json({ error: err?.message || 'Operace se nezdařila.' });
  }
};

function decodeFile(body) {
  const fileName = String(body?.fileName || '').trim();
  if (!/\.xlsx$/i.test(fileName)) throw new PaymentsError('Podporován je pouze soubor .xlsx.');
  const b64 = String(body?.fileBase64 || '');
  if (!b64) throw new PaymentsError('Chybí obsah souboru.');
  if (Math.floor(b64.length * 0.75) > MAX_FILE_BYTES + 4) throw new PaymentsError('Soubor je příliš velký (max 8 MB).');
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0) throw new PaymentsError('Soubor je prázdný.');
  if (buffer.length > MAX_FILE_BYTES) throw new PaymentsError('Soubor je příliš velký (max 8 MB).');
  return { fileName, buffer };
}

paymentsRouter.get('/overview', handle((req) => getPaymentsOverview({ formId: req.query.formId, perms: req.perms })));

paymentsRouter.post('/preview', handle((req) => {
  const file = decodeFile(req.body);
  return previewStatementImport({ ...file, formId: req.body?.formId, perms: req.perms });
}));

paymentsRouter.post('/apply', handle((req) => {
  const file = decodeFile(req.body);
  return applyStatementImport({ ...file, formId: req.body?.formId, decisions: req.body?.decisions, stateHash: req.body?.stateHash, actor: actorOf(req.user), perms: req.perms });
}));

paymentsRouter.post('/recheck', handle((req) => recheckAll({ formId: req.body?.formId, actor: actorOf(req.user), perms: req.perms })));

paymentsRouter.get('/registrations', handle((req) => ({
  registrations: searchRegistrationsForPayment({ q: String(req.query.q || ''), formId: req.query.formId }),
})));

paymentsRouter.get('/settings', handle(() => getPaymentSettings()));
paymentsRouter.put('/settings', handle((req) => savePaymentSettings({ dueDays: req.body?.dueDays })));

paymentsRouter.post('/imports/:importId/revert', handle((req) => revertImport(req.params.importId, actorOf(req.user), req.perms)));
paymentsRouter.post('/:paymentId/assign', handle((req) => assignPayment(req.params.paymentId, req.body?.allocations, actorOf(req.user), req.perms)));
paymentsRouter.post('/:paymentId/ignore', handle((req) => ignorePayment(req.params.paymentId, actorOf(req.user), req.perms)));
