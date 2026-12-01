import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { compileEmail } from '../src/email.js';
import { db, insertRegistration, deleteRegistration, getEmailTemplate } from '../src/db.js';
import * as repo from '../src/db/repos/payments.repo.js';
import { recordEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { getPaymentsOverview } from '../src/services/payments.service.js';
import { seedPaymentTemplates } from '../src/db/migrations-payments.js';

const RUN = Date.now();
const created = [];
let importId;
let paymentSeq = 0;

function mkReg(extra = {}, createdAt) {
  const id = insertRegistration({
    first_name: `Plat${RUN}`, last_name: 'Testovic', email: `pe.${RUN}.${created.length}@test.local`,
    ticket_type: 'Standard', total_price: '1000', ...extra,
  }, createdAt ? { createdAt } : {});
  created.push(id);
  return id;
}

function pay(regId, amount) {
  paymentSeq += 1;
  const paymentId = repo.insertPayment({
    importId, rowNumber: paymentSeq, bookingDate: '2026-11-20', docNumber: 'X', text: 'test', payerKey: `k${RUN}${paymentSeq}`,
    amount, currency: 'CZK', fingerprint: `fp-${RUN}-${paymentSeq}`, state: 'matched', method: 'manual',
  });
  repo.insertAllocation(paymentId, regId, amount);
}

const tpl = { subject: 'x', body: '{{paid_amount}}|{{amount_due}}|{{overpayment}}|{{payments_as_of}}|{{amount}}' };

describe('payments e-mail variables', () => {
  before(() => {
    importId = repo.insertImport({ fileName: `pe-${RUN}.xlsx`, docNumber: 'D', statementDate: '2099-11-20', rowCount: 0, formId: 1, actor: 'test' });
  });
  after(() => {
    repo.markImportReverted(importId);
    db.prepare('DELETE FROM email_logs WHERE recipient_email LIKE ?').run('pe.%@test.local');
    for (const id of created) {
      db.prepare('DELETE FROM payment_allocations WHERE registration_id = ?').run(id);
      deleteRegistration(id);
    }
    db.prepare('DELETE FROM payments WHERE import_id = ?').run(importId);
    db.prepare('DELETE FROM payment_imports WHERE id = ?').run(importId);
  });

  test('registrace bez plateb: amount_due == amount, QR beze změny', async () => {
    const id = mkReg();
    const out = await compileEmail({ template: tpl, registration: db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) });
    assert.equal(out.text, '0|1000|0|20. 11. 2099|1000');
    assert.match(out.spayd, /AM:1000(\.00)?\*/);
  });

  test('nedoplatek: QR na zbývající částku, přeplatek 0', async () => {
    const id = mkReg();
    pay(id, 400);
    const out = await compileEmail({ template: tpl, registration: db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) });
    assert.equal(out.text, '400|600|0|20. 11. 2099|1000');
    assert.match(out.spayd, /AM:600(\.00)?\*/);
  });

  test('přeplatek a plně zaplaceno: bez QR', async () => {
    const id = mkReg();
    pay(id, 1200);
    const out = await compileEmail({ template: tpl, registration: db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) });
    assert.equal(out.text, '1200|0|200|20. 11. 2099|1000');
    assert.equal(out.spayd, '');
    assert.equal(out.qrDataUrl, null);
  });

  test('bez práva na total_price proměnné nejsou dostupné', async () => {
    const id = mkReg();
    pay(id, 400);
    const out = await compileEmail({
      template: { subject: 'x', body: '[{{paid_amount}}]' },
      registration: db.prepare('SELECT * FROM registrations WHERE id = ?').get(id),
      allowedColumns: ['first_name'],
    });
    assert.ok(!out.text.includes('400'));
  });

  test('VS používá rok z created_at', async () => {
    const id = mkReg({}, '2026-12-31 23:30:00');
    const row = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
    const out = await compileEmail({ template: tpl, registration: row });
    assert.ok(out.vs.startsWith('2026'));
    const none = await compileEmail({ template: tpl, registration: { ...row, created_at: '' } });
    assert.ok(none.vs.startsWith(String(new Date().getFullYear())));
  });

  test('migrace 018 vložila systémové šablony a je idempotentní', () => {
    for (const key of ['payment_underpaid', 'payment_overpaid', 'payment_overdue']) {
      const t = getEmailTemplate(key);
      assert.ok(t, key);
      assert.equal(Number(t.is_system), 1);
    }
    const before = db.prepare("SELECT count(*) AS c FROM email_templates WHERE key LIKE 'payment_%'").get().c;
    seedPaymentTemplates(db);
    assert.equal(db.prepare("SELECT count(*) AS c FROM email_templates WHERE key LIKE 'payment_%'").get().c, before);
  });

  test('přehled: lastMailAt / mailEligible / templateKeys', () => {
    const id = mkReg({ payment_status: 'Nedoplatek' });
    pay(id, 300);
    let ov = getPaymentsOverview({});
    assert.deepEqual(ov.templateKeys, { underpaid: 'payment_underpaid', overpaid: 'payment_overpaid', overdue: 'payment_overdue' });
    let item = ov.underpaid.find((i) => i.id === id);
    assert.ok(item);
    assert.equal(item.lastMailAt, '');
    assert.equal(item.mailEligible, true);

    recordEmailCampaign({
      kind: 'bulk', templateKey: 'payment_underpaid', simulated: false,
      items: [{ registrationId: id, recipientEmail: `pe.${RUN}.x@test.local`, templateKey: 'payment_underpaid', status: 'sent' }],
    });
    ov = getPaymentsOverview({});
    item = ov.underpaid.find((i) => i.id === id);
    assert.ok(item.lastMailAt);
    assert.equal(item.mailEligible, false);
  });
});
