// #479: E-mail účastníkovi má vždy uloženou cenu/platby/QR; opravy VS, 2. návratu, ceny 0->'', měn výpisu a 0 Kč testů.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import ExcelJS from 'exceljs';
import {
  db, createForm, deleteForm, insertRegistration, deleteRegistration, getRegistration,
  updateRegistrationField, kvGet, kvSet, saveEmailConfig,
} from '../src/db.js';
import { config } from '../src/config.js';
import { compileEmail, sendAutoConfirmEmail } from '../src/email.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import { emailRouter } from '../src/routes/admin/email.routes.js';
import { deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import * as payments from '../src/db/repos/payments.repo.js';
import { getVariableSymbol } from '../src/db/repos/variable-symbol.repo.js';
import { parseStatementSheet } from '../src/domain/payment-matching.js';
import { parsePriceNumber } from '../src/domain/payment-status.js';
import { runSync } from '../src/sheets.js';
import { PRIMARY, syncedView, withSheets } from './helpers/fake-sheets.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = `${process.pid}${Date.now()}`.replace(/\d/g, (d) => 'abcdefghij'[d]);
const NUM = `${process.pid}${String(Date.now()).slice(-4)}`;
const RELAY_SECRET = 'fake-relay-secret-479-test';
const ENV_KEYS = ['EMAIL_RELAY_URL', 'EMAIL_RELAY_SECRET', 'EMAIL_RELAY_FORMS_URL', 'EMAIL_RELAY_FORMS_SECRET', 'RAILWAY_PUBLIC_DOMAIN'];
const [PAID, PENDING, UNDERPAID] = ['Zaplaceno', 'Čeká na platbu', 'Nedoplatek'];

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const word = (len = 8) => Array.from({ length: len }, (_, i) => String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26))).join('');

async function login(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function startRelay(t) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, account: 'relay@test.local', remainingQuota: 99 }));
    });
  });
  const port = await listen(server);
  t.after(() => server.close());
  return { received, url: `http://127.0.0.1:${port}/exec` };
}

async function startEmailRouter(t) {
  const state = { perms: {} };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { email: 'mail479@test.local', name: 'Mailer' }; req.perms = state.perms; next(); });
  app.use(emailRouter);
  const server = http.createServer(app);
  const port = await listen(server);
  t.after(() => server.close());
  const req = async (method, path, body, perms) => {
    state.perms = perms;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  return req;
}

function withEmailEnv(t, relayUrl) {
  const storedConfig = kvGet('email_config', null);
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.EMAIL_RELAY_URL = relayUrl;
  process.env.EMAIL_RELAY_SECRET = RELAY_SECRET;
  process.env.RAILWAY_PUBLIC_DOMAIN = 'fake.test.local';
  t.after(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
    if (storedConfig) kvSet('email_config', storedConfig);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  });
}

test('#479 část A: e-mail od správce bez práva na cenu má vždy uloženou cenu, platby a QR', async (t) => {
  const relay = await startRelay(t);
  withEmailEnv(t, relay.url);
  saveEmailConfig({
    simulationMode: false, sendMethod: 'relay', autoConfirmEnabled: true,
    ticketPricing: { Standard: 811, Student: 522, VIP: 1533 }, defaultAmount: 844, relays: {},
  });

  const regId = insertRegistration({
    form_id: 1, first_name: `Cena${RUN}`, last_name: `Test${RUN}`, email: `price479-${RUN}@test.local`,
    ticket_type: 'Student', total_price: '1477', payment_status: UNDERPAID,
  });
  const importId = payments.insertImport({ fileName: `p479-${RUN}.xlsx`, docNumber: 'D479', statementDate: '2099-11-20', rowCount: 0, formId: 1, actor: 'test' });
  const paymentId = payments.insertPayment({
    importId, rowNumber: 1, bookingDate: '2099-11-20', docNumber: 'X', text: 'test', payerKey: `p479-${RUN}`,
    amount: 300, currency: 'CZK', fingerprint: `p479-${RUN}`, state: 'matched', method: 'manual',
  });
  payments.insertAllocation(paymentId, regId, 300);
  const campIds = [];

  t.after(() => {
    for (const cid of campIds) { try { deleteEmailCampaign(cid, 'test-479'); } catch {} }
    db.prepare('DELETE FROM payment_allocations WHERE payment_id = ?').run(paymentId);
    db.prepare('DELETE FROM payments WHERE id = ?').run(paymentId);
    db.prepare('DELETE FROM payment_imports WHERE id = ?').run(importId);
    try { deleteRegistration(regId); } catch {}
  });

  const call = await startEmailRouter(t);
  const restricted = { superadmin: false, canEmail: true, columns: ['email'] };
  const body = 'Cena={{total_price}} A={{amount}} P={{paid_amount}} D={{amount_due}} O={{overpayment}} ASOF={{payments_as_of}} {{qr_code}}';
  const expected = await compileEmail({ template: { subject: 'Platba', body }, registration: getRegistration(regId) });

  await t.test('hromadné/jednotlivé rozeslání a upomínka pošlou účastníkovi stejnou částku i QR jako superadmin', async () => {
    for (const payload of [
      { recipientIds: [regId], customSubject: 'Platba', customBody: body },
      { recipientIds: [regId], templateKey: 'payment_underpaid', customSubject: 'Platba', customBody: body },
    ]) {
      const res = await call('POST', '/email/send-bulk', payload, restricted);
      assert.equal(res.status, 200);
      assert.equal(res.data.sent, 1);
      campIds.push(res.data.campaignId);
      const sent = relay.received.at(-1);
      assert.ok(sent.text.includes('Cena=1477 A=1477 P=300 D=1177 O=0 '), sent.text);
      assert.match(sent.text, /ASOF=\S+/, 'payments_as_of musí být vyplněné');
      assert.equal(sent.text.includes('ASOF={{'), false, 'payments_as_of nesmí zůstat jako placeholder');
      assert.ok(sent.html.includes(`src="${expected.qrDataUrl}"`), 'QR musí odpovídat neomezenému e-mailu');
    }
  });

  await t.test('náhled, test i historie dál skryjí cenu, platbu a QR', async () => {
    const prev = await call('POST', '/email/preview', { registrationId: regId, customSubject: 'Platba', customBody: body }, restricted);
    assert.equal(prev.status, 200);
    assert.equal(prev.data.preview.amount, null);
    assert.equal(prev.data.preview.qrDataUrl, null);
    assert.equal(prev.data.preview.text.includes('O=0 '), false, 'preview nesmí odhalit overpayment');
    assert.equal(/ASOF=[^\s{]/.test(prev.data.preview.text), false, 'preview nesmí odhalit payments_as_of');
    for (const secret of ['1477', '1177', '300']) {
      assert.equal(JSON.stringify(prev.data).includes(secret), false, `preview unikl ${secret}`);
    }

    const tst = await call('POST', '/email/test', { registrationId: regId, targetEmail: `own479-${RUN}@test.local`, customSubject: 'Platba', customBody: body }, restricted);
    assert.equal(tst.status, 200);
    const sentTest = relay.received.at(-1);
    assert.equal(sentTest.text.includes('O=0 '), false, 'test nesmí odhalit overpayment');
    assert.equal(/ASOF=[^\s{]/.test(sentTest.text), false, 'test nesmí odhalit payments_as_of');
    for (const secret of ['1477', '1177', '300']) {
      assert.equal(JSON.stringify([tst.data, sentTest]).includes(secret), false, `test unikl ${secret}`);
    }

    const cid = campIds[0];
    const hist = await call('GET', '/email/history', undefined, restricted);
    const detail = await call('GET', `/email/history/${cid}`, undefined, restricted);
    for (const secret of ['1477', '1177', '300']) {
      assert.equal(JSON.stringify([hist.data, detail.data]).includes(secret), false, `historie unikla ${secret}`);
    }
  });

  await t.test('sendAutoConfirmEmail počítá uloženou cenu a QR; Pošta Live drží ADR-003 slepotu', async () => {
    const autoRes = await sendAutoConfirmEmail(getRegistration(regId));
    assert.equal(autoRes.ok, true);
    const lastHist = db.prepare('SELECT campaign_id FROM email_logs WHERE registration_id = ? ORDER BY id DESC LIMIT 1').get(regId);
    if (lastHist?.campaign_id) campIds.push(lastHist.campaign_id);
    const sentAuto = relay.received.at(-1);
    assert.ok(sentAuto.text.includes('1477'), sentAuto.text);
    assert.ok(sentAuto.html.includes(`src="${expected.qrDataUrl}"`), 'auto-confirm QR musí odpovídat neomezenému e-mailu');

    const freeCompiled = await compileEmail({
      template: { subject: 'Zdarma', body },
      registration: { ...getRegistration(regId), id: 0, total_price: '0' },
      allowedColumns: ['email'],
      toParticipant: true,
    });
    assert.ok(freeCompiled.text.includes('Cena=0 A=0 P=0 D=0 O=0 '), freeCompiled.text);
    assert.equal(freeCompiled.qrDataUrl, null);

    const live = compileLiveMessage({
      template: { subject: 'Info', body: 'Cena={{total_price}}' },
      registration: getRegistration(regId),
      allowedColumns: ['first_name'],
    });
    assert.equal(live.body.includes('1477'), false);
  });
});

test('#479 část B: ruční variabilní symbol, 2. návrat, cena 0→"", měny výpisu', async (t) => {
  const superCookie = await login('superadmin@test.local');
  const forms = [];
  const regs = [];
  const mkForm = (label) => {
    const id = createForm({ slug: `f479-${label}-${RUN}`, title: `F479 ${label}` });
    forms.push(id);
    return id;
  };
  const mkReg = (formId, extra = {}, options = {}) => {
    const id = insertRegistration({
      first_name: word(), last_name: word(), email: `r479-${Math.random()}@test.local`,
      ticket_type: 'Standard', total_price: '1000', ...extra,
    }, { formId, ...options });
    regs.push(id);
    return id;
  };
  const api = async (method, url, body) => {
    const res = await fetch(`${BASE}/api/admin${url}`, {
      method,
      headers: { Cookie: superCookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };

  t.after(() => {
    try {
      for (const formId of forms) {
        for (const { id } of db.prepare('SELECT id FROM payment_imports WHERE form_id = ?').all(formId)) {
          payments.deletePaymentsByImport(id);
          payments.saveSkippedRows(id, []);
          db.prepare('DELETE FROM payment_imports WHERE id = ?').run(id);
        }
      }
      for (const id of regs) {
        if (getRegistration(id)) deleteRegistration(id);
        db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
        db.prepare('DELETE FROM audit_log WHERE registration_id = ?').run(id);
      }
    } finally {
      for (const id of forms) deleteForm(id);
    }
  });

  await t.test('ruční variabilní symbol odmítne kolizi, úvodní nuly, cizí rok+seq, rezervovaný tvar i neplatný formát', async () => {
    const f1 = mkForm('vs1');
    const a = mkReg(1, {}, { createdAt: '2038-05-06 10:00:00', seqId: Number(NUM.slice(-5)) });
    const aSym = getVariableSymbol(getRegistration(a));
    const b = mkReg(f1);
    const c = mkReg(f1);
    const bOwnSym = getVariableSymbol(getRegistration(b));

    assert.equal((await api('PATCH', `/registrations/${b}`, { field: 'variable_symbol', value: '7788001' })).status, 200);
    // Stejný symbol s úvodními nulami nebo bez
    assert.equal((await api('PATCH', `/registrations/${c}`, { field: 'variable_symbol', value: '7788001' })).status, 400);
    assert.equal((await api('PATCH', `/registrations/${c}`, { field: 'variable_symbol', value: '007788001' })).status, 400);
    // Tvar rok + pořadové číslo jiné osoby
    assert.equal((await api('PATCH', `/registrations/${c}`, { field: 'variable_symbol', value: aSym })).status, 400);
    // Rezervovaný systémový tvar 9xxxxxxxxx
    assert.equal((await api('PATCH', `/registrations/${c}`, { field: 'variable_symbol', value: `9${String(b).padStart(9, '0')}` })).status, 400);
    // Neplatné formáty
    for (const bad of ['abc', '0', '000', '12345678901', '12-34']) {
      assert.equal((await api('PATCH', `/registrations/${c}`, { field: 'variable_symbol', value: bad })).status, 400, bad);
    }
    // POST /registrations s kolidujícím VS
    const postDup = await api('POST', '/registrations', {
      formId: f1, data: { first_name: 'Dup', last_name: 'Vs', email: `dup-${RUN}@test.local`, variable_symbol: '7788001' },
    });
    assert.equal(postDup.status, 400);

    // Vlastní symbol a vymazání na "" projde
    assert.equal((await api('PATCH', `/registrations/${a}`, { field: 'variable_symbol', value: aSym })).status, 200);
    assert.equal((await api('PATCH', `/registrations/${b}`, { field: 'variable_symbol', value: '' })).status, 200);
    assert.equal(getVariableSymbol(getRegistration(b)), bOwnSym);
  });

  await t.test('druhý hromadný návrat zachová payment_status_auto = 1 a vrácení importu vrátí stav', async () => {
    const f = mkForm('rb2');
    const person = mkReg(f, { payment_status: PENDING });
    const row = getRegistration(person);
    const ws = new ExcelJS.Workbook().addWorksheet('Vypis');
    ws.addRow(['Datum účt.', 'Číslo dokladu', 'Text účetního zápisu', 'Částka (dokl.)', 'Měna']);
    ws.addRow(['2026-11-20', `DRB${RUN}`, `Mission Camp, ${row.last_name} ${row.first_name}`, 1000, 'CZK']);
    const fileBase64 = Buffer.from(await ws.workbook.xlsx.writeBuffer()).toString('base64');

    const imp = await api('POST', '/payments/apply', { fileName: `rb2-${RUN}.xlsx`, fileBase64, formId: f });
    assert.equal(imp.status, 200);
    assert.equal(getRegistration(person).payment_status, PAID);
    assert.equal(getRegistration(person).payment_status_auto, 1);

    for (let round = 1; round <= 2; round += 1) {
      const marker = db.prepare('SELECT MAX(id) AS id FROM audit_log').get().id;
      await api('PATCH', `/registrations/${person}`, { field: 'payment_status', value: UNDERPAID });
      assert.equal(getRegistration(person).payment_status_auto, 0);
      const firstAfter = db.prepare("SELECT MIN(id) AS id FROM audit_log WHERE id > ? AND action = 'update'").get(marker).id;
      assert.equal((await api('POST', `/audit/${firstAfter}/rollback-to`, {})).status, 200);
      assert.equal(getRegistration(person).payment_status, PAID, `kolo ${round}`);
      assert.equal(getRegistration(person).payment_status_auto, 1, `kolo ${round}: musí zůstat automatický`);
    }

    assert.equal((await api('POST', `/payments/imports/${imp.body.importId}/revert`, {})).status, 200);
    assert.equal(getRegistration(person).payment_status, PENDING, 'po vrácení importu musí spadnout na Čeká na platbu');
  });

  await t.test('změna ceny z 0 na prázdnou vrátí stav na Čeká na platbu', async () => {
    const f = mkForm('price0');
    const r1 = mkReg(f, { total_price: '1000', payment_status: PENDING });
    await api('PATCH', `/registrations/${r1}`, { field: 'total_price', value: '0' });
    assert.equal(getRegistration(r1).payment_status, '');
    await api('PATCH', `/registrations/${r1}`, { field: 'total_price', value: '' });
    assert.equal(getRegistration(r1).payment_status, PENDING);

    const r2 = mkReg(f, { total_price: '0', payment_status: '' });
    await api('PATCH', `/registrations/${r2}`, { field: 'total_price', value: '' });
    assert.equal(getRegistration(r2).payment_status, PENDING);

    const r3 = mkReg(f, { total_price: '0', payment_status: UNDERPAID });
    await api('PATCH', `/registrations/${r3}`, { field: 'total_price', value: '' });
    assert.equal(getRegistration(r3).payment_status, UNDERPAID, 'ruční stav se nesmí přepsat');
  });

  await t.test('výpis: Měna vedle Cizí měna a Měna účtu vedle Měna platby', () => {
    const read = (headers, values) => parseStatementSheet([['Datum', 'Text', 'Částka', ...headers], ['2026-11-20', 'Vzorova Jana', 40, ...values]]).rows[0].currency;
    assert.equal(read(['Měna', 'Cizí měna'], ['CZK', 'EUR']), 'EUR');
    assert.equal(read(['Měna', 'Cizí měna'], ['CZK', '']), 'CZK');
    assert.equal(read(['Měna účtu', 'Měna platby'], ['CZK', 'EUR']), 'EUR');
    assert.equal(read(['Měna účtu', 'Měna platby'], ['CZK', 'CZK']), 'CZK');
    assert.equal(read(['Původní měna', 'Měna'], ['EUR', 'CZK']), 'CZK');
  });
});

test('#479 část B: přihlášky za 0 Kč v stats.routes.js, sheets.js a sheets-views.js', async () => {
  const superCookie = await login('superadmin@test.local');
  const superUser = db.prepare("SELECT id FROM users WHERE email = 'superadmin@test.local'").get();
  await withSheets(async ({ fake, cleanups }) => {
    config.disableSheetsSync = false;
    const freeId = insertRegistration({
      form_id: 1, first_name: `Free${RUN}`, last_name: 'Zero', email: `free-${RUN}@test.local`,
      total_price: '0', payment_status: PENDING,
    });
    const paidId = insertRegistration({
      form_id: 1, first_name: `Pay${RUN}`, last_name: 'Pending', email: `pay-${RUN}@test.local`,
      total_price: '900', payment_status: PENDING,
    });
    const tabName = `Pohled479_${RUN}`;
    const viewTabSeed = fake.add(PRIMARY, tabName);
    const sv = { ...syncedView(superUser.id, PRIMARY, tabName, ['first_name', 'total_price', 'payment_status']), sheetId: viewTabSeed.sheetId };
    cleanups.push(() => {
      try { deleteRegistration(freeId); } catch {}
      try { deleteRegistration(paidId); } catch {}
    });

    // stats.routes.js
    const statsRes = await fetch(`${BASE}/api/admin/stats?formId=1`, { headers: { Cookie: superCookie } });
    assert.equal(statsRes.status, 200);
    const { stats } = await statsRes.json();
    const pendingEntry = (stats.mc_finance?.paymentStatuses || []).find((x) => x.label === PENDING);
    const allForm1 = db.prepare('SELECT total_price, payment_status FROM registrations WHERE form_id = 1').all();
    const expectedPending = allForm1.filter((r) => r.payment_status === PENDING && parsePriceNumber(r.total_price) !== 0).length;
    assert.equal(pendingEntry?.count || 0, expectedPending, '0 Kč registrace se ve statistice nemá počítat jako Čeká na platbu');

    // sheets.js + sheets-views.js
    kvSet('synced_view_sheets', [...kvGet('synced_view_sheets', []), sv]);
    await runSync({ force: true });
    const tabs = fake.files.get(PRIMARY) || [];
    const mainTab = tabs.find((tab) => tab.title !== 'Workshopy' && tab.title !== sv.tabName);
    assert.ok(mainTab, 'hlavní list registrací existuje');
    const hdr = mainTab.rows[0];
    const nameCol = hdr.indexOf('Jméno');
    const statusCol = hdr.indexOf('Stav platby');
    assert.ok(nameCol >= 0 && statusCol >= 0);
    assert.equal(mainTab.rows.find((r) => r[nameCol] === `Free${RUN}`)?.[statusCol] || '', '', 'sheets.js: 0 Kč bez stavu Čeká na platbu');
    assert.equal(mainTab.rows.find((r) => r[nameCol] === `Pay${RUN}`)?.[statusCol], PENDING);

    const viewTab = tabs.find((tab) => tab.title === sv.tabName);
    assert.ok(viewTab, 'list pohledu existuje');
    const vHdr = viewTab.rows[0];
    const vName = vHdr.indexOf('Jméno');
    const vStatus = vHdr.indexOf('Stav platby');
    assert.equal(viewTab.rows.find((r) => r[vName] === `Free${RUN}`)?.[vStatus] || '', '', 'sheets-views.js: 0 Kč bez stavu Čeká na platbu');
    assert.equal(viewTab.rows.find((r) => r[vName] === `Pay${RUN}`)?.[vStatus], PENDING);
  });
});
