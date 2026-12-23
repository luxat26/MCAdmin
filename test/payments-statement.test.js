import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ExcelJS from 'exceljs';
import { db, createForm, deleteForm, deleteRegistration, getRegistration, insertRegistration, updateRegistrationField } from '../src/db.js';
import * as repo from '../src/db/repos/payments.repo.js';
import * as matching from '../src/domain/payment-matching.js';

const { parseStatementSheet, isCountablePayment, formatMoney } = matching;
const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = Date.now();
const HEADER = ['Datum účt.', 'Číslo dokladu', 'Text účetního zápisu', 'Částka (dokl.)', 'Měna'];
const TEXT = 'Mission Camp, Vzorova Jana';

const parseCell = (amount, currency = 'CZK') => parseStatementSheet([HEADER, ['2026-11-20', 'D1', TEXT, amount, currency]]);
const amountOf = (amount) => parseCell(amount).rows[0]?.amount ?? null;

describe('čtení výpisu (#380)', () => {
  test('textové částky', () => {
    const cases = {
      '1,700': 1700, '1.700': 1700, '1,700.00': 1700, '1.700,00': 1700, '1 700,50': 1700.5, '1\u00A0700,50': 1700.5, '1\u202F700': 1700,
      "1'700.50": 1700.5, '1\u2019700': 1700, '1,70': 1.7, '1.7': 1.7, '0,500': 0.5, '0.500': 0.5, '1,234,567': 1234567, '1.234.567,89': 1234567.89,
      '1 234,567': 1234.567, '1700,500': 1700.5, '700': 700, '+700': 700, '700 Kč': 700, 'Kč 700': 700, '700,00 CZK': 700, '700,-': 700, '1 700,- Kč': 1700,
      '700,--': 700, '700.-': 700, '-700': -700, '700-': -700, '\u2212700,00': -700, '(700)': -700, '(1 700,00 Kč)': -1700, '-700,-': -700, '700,00- Kč': -700, '- 700': -700,
      1700.5: 1700.5,
    };
    for (const [text, expected] of Object.entries(cases)) assert.equal(amountOf(text), expected, text);
  });

  test('číselné buňky zůstávají beze změny', () => {
    for (const n of [1.7, 1700, 0.5, -300, 1234.567, 0]) assert.equal(amountOf(n), n);
    assert.equal(amountOf({ formula: 'A1', result: 1.7 }), 1.7);
  });

  test('nečitelná částka se ohlásí a řádek nezmizí potichu', () => {
    for (const bad of ['abc', '1,23,4', '12 5', '--5', '-(5)', '5 €/$', '1e3', '12.3.4', '50 %', { formula: 'A1' }, { error: '#N/A' }, true, '', null]) {
      const r = parseCell(bad);
      assert.equal(r.rows.length, 0, JSON.stringify(bad));
      assert.equal(r.problems.length, 1, JSON.stringify(bad));
      assert.match(r.problems[0], /^Řádek 2 \(Mission Camp, Vzorova Jana\)/);
      assert.deepEqual(r.errors, []);
    }
    const r = parseStatementSheet([HEADER, HEADER, [], [null, null, 'Vytištěno dne 1. 1.'], ['2026-11-20', 'D1', TEXT, 5, 'CZK']]);
    assert.deepEqual(r.problems, []);
    assert.equal(r.rows.length, 1);
  });

  test('sloupec měny', () => {
    const currency = (header, value, amount = 40, amountHeader = 'Částka') => parseStatementSheet([
      ['Datum', 'Text', amountHeader, header], ['2026-11-20', TEXT, amount, value],
    ]).rows[0].currency;
    for (const h of ['Měna', 'MĚNA', 'Mena', 'Currency', 'Měna (dokl.)', 'Měna:', 'Kód měny', 'Currency code', 'Měna účtu', 'Dokladová měna']) assert.equal(currency(h, 'EUR'), 'EUR', h);
    for (const h of ['Změna', 'Odměna', 'Výměna', 'Poslední změna', 'Kurz měny', 'Měna protiúčtu', null]) assert.equal(currency(h, 'OK'), 'CZK', String(h));
    for (const v of ['Kč', 'kč', 'czk', ' CZK ', 'Kc', '', null]) assert.equal(currency('Měna', v), 'CZK', String(v));
    for (const v of ['€', 'eur', 'Euro']) assert.equal(currency('Měna', v), 'EUR', v);
    const both = parseStatementSheet([['Datum', 'Text', 'Částka', 'Změna', 'Měna'], ['2026-11-20', TEXT, 40, 'OK', 'EUR']]);
    assert.equal(both.rows[0].currency, 'EUR');
  });

  test('měna napsaná jen u částky nebo v její hlavičce', () => {
    const only = (amount, header = 'Částka') => parseStatementSheet([['Datum', 'Text', header], ['2026-11-20', TEXT, amount]]).rows[0];
    for (const a of ['40 €', '€40', '40 EUR', 'EUR 40,00', '40,- €', { result: 40, numFmt: '#,##0.00 [$€-1]' }, { result: 40, numFmt: '0 "EUR"' }]) {
      const row = only(a);
      assert.deepEqual([row.amount, row.currency], [40, 'EUR'], JSON.stringify(a));
    }
    assert.equal(only(40, 'Částka (EUR)').currency, 'EUR');
    assert.equal(only(40, 'Částka (dokl.)').currency, 'CZK');
    for (const f of ['#,##0.00\\ "Kč"', '#,##0 [$Kč-405]', '_("$"* #,##0.00_)', '0.00']) assert.equal(only({ result: 40, numFmt: f }).currency, 'CZK', f);
    assert.equal(parseCell('40 €', '').rows[0].currency, 'EUR');
    assert.equal(parseCell('40 €', 'CZK').rows[0].currency, 'EUR');
    assert.equal(parseCell({ result: 40, numFmt: '0 "€"' }, 'CZK').rows[0].currency, 'CZK', 'sloupec má přednost před formátem');
  });

  test('součtové řádky se přeskočí, skutečné platby ne', () => {
    const sum = { formula: 'SUM(D2:D3)', result: 3000 };
    const skipped = [
      [null, null, null, sum], ['', ' ', '', 3000], [null, null, null, { formula: 'SUM(D2:D3)' }], [null, null, 'Celkem', 3000], [null, null, 'Suma:', 3000, 'CZK'],
      ['Celkem', null, null, 3000], [null, null, 'Celkem za období 11/2026', 3000], [null, null, 'Kontrolní součet', 3000], ['2026-11-30', 'D1', 'Celkem', sum],
    ];
    for (const row of skipped) {
      const r = parseStatementSheet([HEADER, row]);
      assert.deepEqual([r.rows.length, r.problems.length], [0, 0], JSON.stringify(row));
    }
    const kept = [
      ['2026-11-20', 'D1', 'Mission Camp, Suma Jan', 1000], [null, null, 'Celkem Petr', 1000], [null, 'D1', 'Mission Camp, Sumarova Eva', 1000], [null, 'D1', 'Suma', 1000],
      ['nečitelné', null, null, 1000], ['2026-11-20', null, null, 1000], [null, 'D1', TEXT, { formula: 'SUM(500,500)', result: 1000 }], ['2026-11-20', 'D1', 'Celkem', 1000],
    ];
    for (const row of kept) assert.equal(parseStatementSheet([HEADER, row]).rows.length, 1, JSON.stringify(row));
  });

  test('prázdný první sloupec hlavičky nevadí', () => {
    const header = []; header[1] = 'Text'; header[2] = 'Částka';
    const row = []; row[1] = TEXT; row[2] = 700;
    assert.equal(parseStatementSheet([header, row]).rows[0].amount, 700);
  });

  test('otisk skutečného formátu se nemění, u jinak přečteného řádku se zná i dřívější', () => {
    const real = parseCell(1700).rows[0];
    assert.equal(real.fingerprint, '2026-11-20|D1|jana vzorova|1700.00|CZK|1');
    assert.equal('legacyFingerprint' in real, false);
    assert.equal('legacyFingerprint' in parseCell('1700,00').rows[0], false);
    assert.equal(parseCell('1,700').rows[0].legacyFingerprint, '2026-11-20|D1|jana vzorova|1.70|CZK|1');
    assert.equal(parseCell(1700, 'Kč').rows[0].legacyFingerprint, '2026-11-20|D1|jana vzorova|1700.00|KČ|1');
    assert.equal('legacyFingerprint' in parseCell('40 €').rows[0], false, 'dřív se řádek nenahrál');
  });

  test('započitatelná platba a zápis částky v její měně', () => {
    assert.equal(isCountablePayment({ amount: 1, currency: 'KČ' }), true);
    for (const p of [{ amount: 40, currency: 'EUR' }, { amount: 0, currency: 'CZK' }, { amount: -5, currency: 'CZK' }]) assert.equal(isCountablePayment(p), false);
    assert.equal(formatMoney(1700, 'CZK'), '1 700 Kč');
    assert.equal(formatMoney(1040, 'EUR'), '1 040 EUR');
    assert.equal(formatMoney(-40.5, 'EUR'), '-40,50 EUR');
  });
});

// ------------------------------------------------------------- HTTP + UI ----

let admin;
let seq = 0;
const forms = [];
const regs = [];

function word(len = 9) {
  let s = '';
  for (let i = 0; i < len; i += 1) s += String.fromCharCode(97 + Math.floor(Math.random() * 26));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const payer = (p) => `Mission Camp, ${p.last} ${p.first}`;
function mkForm(label) {
  const id = createForm({ slug: `pay-st-${label}-${RUN}`, title: `Výpis ${label} ${RUN}` });
  forms.push(id);
  return id;
}
function mkReg(formId, price = 1000) {
  seq += 1;
  const p = { first: word(7), last: word(10) };
  const id = insertRegistration({ first_name: p.first, last_name: p.last, email: `st.${RUN}.${seq}@test.local`, ticket_type: 'Standard', total_price: String(price) }, { formId });
  regs.push(id);
  return { ...p, id };
}
async function call(method, url, body) {
  const res = await fetch(`${BASE}/api/admin/payments${url}`, {
    method, headers: { Cookie: admin, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
async function ok(method, url, body) {
  const r = await call(method, url, body);
  assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`);
  return r.body;
}
async function file(rows, header = HEADER, format = () => {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Vypis');
  ws.addRow(header);
  for (const r of rows) ws.addRow(r);
  format(ws);
  return { fileName: `st-${RUN}.xlsx`, fileBase64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') };
}
const row = (p, amount, currency = 'CZK', doc = `D${RUN}`) => ['2026-11-20', doc, payer(p), amount, currency];
const paid = (r) => repo.getPaidTotal(r.id);
const status = (r) => getRegistration(r.id).payment_status || '';
const overview = (formId) => ok('GET', `/overview?formId=${formId}`);

/** Stores a payment the way it was stored before #380. */
function storeOld(formId, r, { amount, currency = 'CZK', fingerprint, state = 'unmatched', assign = false }) {
  const importId = repo.insertImport({ fileName: 'old.xlsx', docNumber: 'OLD', statementDate: '2026-11-20', rowCount: 1, formId });
  const id = repo.insertPayment({
    importId, bookingDate: '2026-11-20', docNumber: `D${RUN}`, text: payer(r), payerKey: matching.normalizePayerText(payer(r)), amount, currency,
    fingerprint: fingerprint || `old-${RUN}-${importId}`, state: assign ? 'matched' : state, method: assign ? 'manual' : '',
  });
  if (assign) repo.insertAllocation(id, r.id, amount);
  return { id, importId };
}

describe('import výpisu přes API (#380)', () => {
  before(async () => {
    const res = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    await res.text();
    admin = (res.headers.get('set-cookie') || '').split(';')[0];
  });

  after(() => {
    try {
      for (const formId of forms) {
        for (const { id } of db.prepare('SELECT id FROM payment_imports WHERE form_id = ?').all(formId)) {
          repo.deletePaymentsByImport(id);
          db.prepare('DELETE FROM payment_imports WHERE id = ?').run(id);
        }
      }
      for (const id of regs) {
        if (getRegistration(id)) deleteRegistration(id);
        db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
      }
    } finally {
      for (const id of forms) deleteForm(id);
    }
  });

  test('AC: anglické částky, sloupec „Změna“ a řádek =SUM()', async () => {
    const formId = mkForm('ac');
    const people = [mkReg(formId, 1700), mkReg(formId, 1700), mkReg(formId, 1700)];
    const amounts = ['1,700', '1,700.00', '1.700,00'];
    const f = await file([...people.map((p, i) => row(p, amounts[i], 'OK')), [null, null, null, { formula: 'SUM(D2:D4)', result: 5100 }]], [...HEADER.slice(0, 4), 'Změna']);
    const pv = await ok('POST', '/preview', { ...f, formId });
    assert.deepEqual(pv.rows.map((r) => [r.amount, r.currency, r.status]), amounts.map(() => [1700, 'CZK', 'auto']));
    const out = await ok('POST', '/apply', { ...f, formId, stateHash: pv.stateHash });
    assert.equal(out.inserted, 3);
    assert.deepEqual(people.map((p) => [paid(p), status(p)]), people.map(() => [1700, 'Zaplaceno']));
  });

  test('cizí měna a vratka: vidět, ale nezapočítat ani nepřiřadit, a to ani dříve uložené', async () => {
    const formId = mkForm('eur');
    const [eur, refund, zero, formatted, old, oldRefund] = Array.from({ length: 6 }, () => mkReg(formId, 40));
    const f = await file([row(eur, 40, 'EUR'), row(refund, 40), row(refund, -40), row(zero, 0), row(formatted, 40, null)], HEADER, (ws) => { ws.getCell('D6').numFmt = '#,##0.00 [$€-1]'; });
    const pv = await ok('POST', '/preview', { ...f, formId });
    assert.deepEqual(pv.rows.map((r) => r.status), ['currency', 'auto', 'nonpositive', 'nonpositive', 'currency']);
    assert.deepEqual([pv.totals.currency, pv.totals.nonpositive], [2, 2]);
    for (const i of [0, 2, 3]) {
      for (const amount of [undefined, 40]) {
        const r = await call('POST', '/apply', { ...f, formId, decisions: [{ fingerprint: pv.rows[i].fingerprint, action: 'assign', allocations: [{ registrationId: eur.id, amount }] }] });
        assert.equal(r.status, 400);
      }
    }
    assert.equal((await overview(formId)).imports.length, 0, 'odmítnutý zápis neuloží nic');
    await ok('POST', '/apply', { ...f, formId });
    assert.equal(paid(refund), 40, 'vratka součet nesníží');

    const stored = [storeOld(formId, old, { amount: 40, currency: 'EUR' }), storeOld(formId, oldRefund, { amount: -40, state: 'duplicate' })];
    const { unmatched } = await overview(formId);
    assert.equal(unmatched.length, 6);
    for (const p of unmatched) {
      for (const allocations of [[{ registrationId: old.id }], [{ registrationId: old.id, amount: p.amount }], [{ registrationId: old.id, amount: 20 }, { registrationId: eur.id, amount: 20 }]]) {
        const r = await call('POST', `/${p.id}/assign`, { allocations });
        assert.equal(r.status, 400);
        assert.match(r.body.error, /nejde přiřadit/);
      }
    }
    assert.deepEqual([paid(eur), paid(old), paid(oldRefund)], [0, 0, 0]);
    await ok('POST', `/${stored[0].id}/ignore`);
    assert.equal((await overview(formId)).unmatched.length, 5);
  });

  test('dřív započtené euro zůstane, „Zkontrolovat“ ho nemění a vrácení importu ho uvolní', async () => {
    const formId = mkForm('old');
    const r = mkReg(formId, 1000);
    const { importId } = storeOld(formId, r, { amount: 40, currency: 'EUR', assign: true });
    await ok('POST', '/recheck', { formId });
    assert.deepEqual([paid(r), status(r)], [40, 'Nedoplatek']);
    await ok('POST', `/imports/${importId}/revert`);
    assert.equal(paid(r), 0);
  });

  test('výpis nahraný před opravou se nenahraje podruhé a rozdíl se ohlásí', async () => {
    const formId = mkForm('fp');
    const other = mkForm('fp2');
    const r = mkReg(formId, 1700);
    const f = await file([row(r, '1,700'), row(r, '1,70')]);
    const [first, second] = parseStatementSheet([HEADER, row(r, '1,700'), row(r, '1,70')]).rows;
    storeOld(formId, r, { amount: 1.7, fingerprint: first.legacyFingerprint });
    storeOld(formId, r, { amount: 1.7, fingerprint: second.legacyFingerprint });
    const pv = await ok('POST', '/preview', { ...f, formId });
    assert.deepEqual(pv.rows.map((x) => x.status), ['already_imported', 'already_imported']);
    assert.equal(pv.problems.length, 1);
    assert.match(pv.problems[0], /dříve nahráno jako 2 Kč, ve výpisu je 1 700 Kč/);
    assert.equal((await call('POST', '/apply', { ...f, formId })).status, 400);
    // Druhý ročník si řádky uloží jako své a po druhé je už zná.
    assert.equal((await ok('POST', '/apply', { ...f, formId: other })).inserted, 2);
    assert.deepEqual((await ok('POST', '/preview', { ...f, formId: other })).rows.map((x) => x.status), ['already_imported', 'already_imported']);
  });

  test('vrácené změny odpovídají uloženým, i s rozhodnutími', async () => {
    const formId = mkForm('chg');
    const [auto, cancelled, manual] = [mkReg(formId), mkReg(formId), mkReg(formId)];
    const stranger = { first: word(6), last: word(11) };
    const f = await file([row(auto, 1000), row(cancelled, 1000), row(stranger, 600)]);
    const pv = await ok('POST', '/preview', { ...f, formId });
    const noteBefore = getRegistration(cancelled.id).internal_note;
    const out = await ok('POST', '/apply', { ...f, formId, stateHash: pv.stateHash, decisions: [
      { fingerprint: pv.rows[1].fingerprint, action: 'ignore' },
      { fingerprint: pv.rows[2].fingerprint, action: 'assign', allocations: [{ registrationId: manual.id, amount: 600 }] },
    ] });
    assert.deepEqual(out.changes.map((c) => [c.registrationId, c.paidBefore, c.paidAfter, c.newStatus]), [[auto.id, 0, 1000, 'Zaplaceno'], [manual.id, 0, 600, 'Nedoplatek']]);
    for (const c of out.changes) assert.deepEqual([paid({ id: c.registrationId }), status({ id: c.registrationId })], [c.paidAfter, c.newStatus]);
    assert.equal(getRegistration(cancelled.id).internal_note, noteBefore);
  });

  test('změna dat mezi náhledem a zápisem: 409 a nic se nezapíše', async () => {
    const formId = mkForm('race');
    const [a, b] = [mkReg(formId), mkReg(formId)];
    const f = await file([row(a, 1000), row(b, 1000)]);
    const preview = () => ok('POST', '/preview', { ...f, formId });
    const refused = async (stateHash, extra) => {
      const r = await call('POST', '/apply', { ...f, formId, stateHash, ...extra });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.deepEqual([paid(a), paid(b)], [0, 0]);
    };
    let pv = await preview();
    updateRegistrationField(a.id, 'total_price', '1500');
    await refused(pv.stateHash);
    pv = await preview();
    deleteRegistration(b.id);
    await refused(pv.stateHash);
    pv = await preview();
    const out = await ok('POST', '/apply', { ...f, formId, stateHash: pv.stateHash });
    assert.deepEqual(out.changes.map((c) => [c.registrationId, c.newStatus]), [[a.id, 'Nedoplatek']]);
    // Jiný správce tentýž řádek mezitím nahrál: rozhodnutí o něm se tiše nezahodí.
    const g = await file([row(a, 1000), row({ first: word(5), last: word(8) }, 5)]);
    const r = await call('POST', '/apply', { ...g, formId, decisions: [{ fingerprint: pv.rows[0].fingerprint, action: 'ignore' }] });
    assert.equal(r.status, 409);
  });

  test('nečitelná částka je v náhledu a zbytek výpisu jde zapsat', async () => {
    const formId = mkForm('bad');
    const [good, bad] = [mkReg(formId), mkReg(formId)];
    const f = await file([row(good, 1000), row(bad, 'tisíc')]);
    const pv = await ok('POST', '/preview', { ...f, formId });
    assert.deepEqual([pv.errors.length, pv.problems.length], [0, 1]);
    assert.deepEqual([(await ok('POST', '/apply', { ...f, formId })).unreadable, paid(good)], [1, 1000]);
    const none = await call('POST', '/apply', { ...await file([row(bad, 'tisíc')]), formId });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /čitelnou částkou/);
  });
});

describe('zobrazení plateb (#380)', () => {
  const load = (name, extra = {}) => {
    const src = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', name), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
    const els = {};
    const context = {
      window: {}, adminState: { currentFormId: 1, payments: { decisions: {} } }, escapeHtml: String, formatDiff: String, showActionToast() {}, ...matching, ...extra,
      document: { getElementById: (id) => (els[id] ||= { innerHTML: '', dataset: { ready: '1' }, addEventListener() {} }), querySelector: () => null, activeElement: null },
    };
    vm.runInNewContext(src, context);
    return { context, els };
  };
  const rows = [
    { fingerprint: 'e', id: 1, text: 'A', amount: 40, currency: 'EUR', status: 'currency', state: 'unmatched' },
    { fingerprint: 'n', id: 2, text: 'B', amount: -40, currency: 'CZK', status: 'nonpositive', state: 'unmatched' },
    { fingerprint: 'c', id: 3, text: 'C', amount: 40, currency: 'CZK', status: 'unmatched', state: 'unmatched' },
  ];
  const check = (html) => {
    assert.match(html, /40 EUR/);
    assert.doesNotMatch(html, /Kč EUR/);
    assert.equal(html.split('data-pay-action="assign"').length - 1, 1, 'přiřadit jde jen platba v korunách');
    assert.match(html, /jiná měna/);
    assert.match(html, /záporná nebo nulová částka/);
  };

  test('náhled: měna, tlačítka a ohlášené řádky', () => {
    const { context, els } = load('payments.js');
    context.adminState.payments.preview = { fileName: 'x', statementDate: '', totals: { rows: 3, nonpositive: 1 }, errors: [], problems: ['Řádek 9: potíž'], rows, changes: [] };
    context.renderPreview();
    check(els.payPreview.innerHTML);
    assert.match(els.payPreview.innerHTML, /pay-error">Řádek 9: potíž/);
    assert.doesNotMatch(els.payPreview.innerHTML, /disabled/);
  });

  test('přehled nespárovaných', () => {
    const { context, els } = load('payments-sections.js');
    context.adminState.payments.overview = { unmatched: rows };
    context.renderOverviewSections();
    check(els.payOverview.innerHTML);
  });

  test('zápis posílá otisk náhledu a po 409 ukáže nový náhled s platnými rozhodnutími', async () => {
    const calls = [];
    const fresh = { fileName: 'x', stateHash: 'new', totals: {}, rows: [rows[2]], changes: [] };
    const { context } = load('payments.js', {
      apiFetch: async (url, opts) => {
        calls.push([url.split('/').pop(), JSON.parse(opts.body)]);
        return url.endsWith('/apply') ? { ok: false, status: 409, json: async () => ({ error: 'změna' }) } : { ok: true, status: 200, json: async () => fresh };
      },
    });
    Object.assign(context.adminState.payments, { file: { fileName: 'x', formId: 1, stateHash: 'old' }, preview: {}, decisions: { c: { action: 'ignore' }, gone: { action: 'ignore' } } });
    await context.applyImport();
    assert.deepEqual(calls.map((c) => c[0]), ['apply', 'preview']);
    assert.equal(calls[0][1].stateHash, 'old');
    assert.equal(context.adminState.payments.file.stateHash, 'new');
    assert.deepEqual(Object.keys(context.adminState.payments.decisions), ['c']);
  });
});
