// #381: práva v platbách (ADR-003), variabilní symbol, bezplatné registrace, stavy plateb po návratu v historii.
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ExcelJS from 'exceljs';
import { db, tx, createForm, deleteForm, deleteRegistration, getRegistration, insertRegistration, updateRegistrationField, kvGet, kvSet } from '../src/db.js';
import * as repo from '../src/db/repos/payments.repo.js';
import { recordEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { getVariableSymbol } from '../src/db/repos/variable-symbol.repo.js';
import { createKioskMode, deleteKioskMode, scanKioskMode } from '../src/db/repos/kiosk-modes.repo.js';
import { compileEmail } from '../src/email.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import * as matching from '../src/domain/payment-matching.js';
import { isNothingToPay, visiblePaymentColor, withShownPaymentStatus } from '../src/domain/payment-status.js';
import { renderCardHtml } from '../public/js/kiosk-card.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = Date.now();
const [PAID, PENDING, UNDERPAID, OVERPAID] = ['Zaplaceno', 'Čeká na platbu', 'Nedoplatek', 'Přeplatek'];
const SUPPORT = 'Ano, 1-2 lidem';
const REQUIRED = ['first_name', 'last_name', 'total_price', 'payment_status'];

const forms = [];
const regs = [];
const users = [];
let seq = 0;
let superCookie;

const word = (len) => Array.from({ length: len }, (_, i) => String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26))).join('');
const payer = (p) => `Mission Camp, ${p.last} ${p.first}`;
const status = (r) => getRegistration(r.id).payment_status;
const isAuto = (r) => getRegistration(r.id).payment_status_auto;
const paid = (r) => repo.getPaidTotal(r.id);
const mails = () => db.prepare('SELECT COUNT(*) AS n FROM email_logs').get().n;

function mkForm(label) {
  const id = createForm({ slug: `pay-rs-${label}-${RUN}`, title: `Práva ${label} ${RUN}` });
  forms.push(id);
  return id;
}
function mkReg(formId, extra = {}, options = {}) {
  seq += 1;
  const p = { first: word(7), last: word(10) };
  const id = insertRegistration({
    first_name: p.first, last_name: p.last, email: `rs.${RUN}.${seq}@test.local`, ticket_type: 'Standard', total_price: '1000', ...extra,
  }, { formId, ...options });
  regs.push(id);
  return { ...p, id };
}
async function login(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }),
  });
  await res.text();
  assert.equal(res.status, 200, email);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}
async function mkAdmin(name, columns, { canEmail = 0, canPayments = 1 } = {}) {
  const email = `${name}.${RUN}@test.local`;
  users.push(Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_email, can_payments, can_edit, access_admin, is_test, created_at)
    VALUES (?, ?, 'admin', 'active', ?, ?, ?, 1, 1, 1, datetime('now'))
  `).run(email, name, JSON.stringify(columns), canEmail, canPayments).lastInsertRowid));
  return login(email);
}
async function call(method, url, body, cookie = superCookie) {
  const res = await fetch(`${BASE}/api/admin${url}`, {
    method, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
async function ok(...args) {
  const r = await call(...args);
  assert.equal(r.status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(r.body)}`);
  return r.body;
}
async function file(rows) {
  const ws = new ExcelJS.Workbook().addWorksheet('Vypis');
  ws.addRow(['Datum účt.', 'Číslo dokladu', 'Text účetního zápisu', 'Částka (dokl.)', 'Měna']);
  for (const r of rows) ws.addRow([r.date || '2026-11-20', `D${RUN}`, r.text, r.amount, 'CZK']);
  return { fileName: `rs-${RUN}.xlsx`, fileBase64: Buffer.from(await ws.workbook.xlsx.writeBuffer()).toString('base64') };
}
const apply = async (formId, rows, cookie, decisions) => ok('POST', '/payments/apply', { ...await file(rows), formId, decisions }, cookie);
const preview = async (formId, rows, cookie) => ok('POST', '/payments/preview', { ...await file(rows), formId }, cookie);
const overview = (formId, cookie) => ok('GET', `/payments/overview${formId ? `?formId=${formId}` : ''}`, undefined, cookie);
const patch = (r, field, value) => ok('PATCH', `/registrations/${r.id}`, { field, value });
const lastAudit = () => db.prepare('SELECT MAX(id) AS id FROM audit_log').get().id;
const rollbackAfter = (marker) => {
  const { id } = db.prepare("SELECT MIN(id) AS id FROM audit_log WHERE id > ? AND action IN ('update', 'delete', 'create')").get(marker);
  return ok('POST', `/audit/${id}/rollback-to`, {});
};

describe('platby: práva, symboly, bezplatné registrace a návraty (#381)', () => {
  before(async () => { superCookie = await login('superadmin@test.local'); });

  after(() => {
    try {
      for (const formId of forms) {
        for (const { id } of db.prepare('SELECT id FROM payment_imports WHERE form_id = ?').all(formId)) {
          repo.deletePaymentsByImport(id);
          repo.saveSkippedRows(id, []);
          db.prepare('DELETE FROM payment_imports WHERE id = ?').run(id);
        }
      }
      db.prepare('DELETE FROM email_logs WHERE recipient_email LIKE ?').run(`rs.${RUN}.%`);
      for (const id of regs) {
        if (getRegistration(id)) deleteRegistration(id);
        db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
        db.prepare('DELETE FROM audit_log WHERE registration_id = ?').run(id);
      }
      for (const id of users) db.prepare('DELETE FROM users WHERE id = ?').run(id);
    } finally {
      for (const id of forms) deleteForm(id);
    }
  });

  describe('práva v modulu Platby', () => {
    let formId;
    let old;
    let plain;
    let full;
    before(async () => {
      formId = mkForm('prava');
      old = mkReg(formId, { payment_status: PENDING }, { createdAt: '2020-02-03 04:05:06' });
      plain = await mkAdmin('plain', REQUIRED);
      full = await mkAdmin('full', [...REQUIRED, 'created_at', 'sponsor_support'], { canEmail: 1 });
    });

    test('AC: bez data registrace a bez e-mailů není v žádné odpovědi datum ani historie pošty', async () => {
      const under = mkReg(formId, {}, { createdAt: '2020-02-03 04:05:06' });
      const manual = mkReg(formId, { payment_status: UNDERPAID }, { createdAt: '2020-02-03 04:05:06' });
      const rows = [{ text: payer(under), amount: 400 }, { text: payer(manual), amount: 1000 }];
      const answers = [await preview(formId, rows, plain), await apply(formId, rows, plain)];
      recordEmailCampaign({
        kind: 'bulk', templateKey: 'payment_underpaid', simulated: false,
        items: [{ registrationId: under.id, recipientEmail: `rs.${RUN}.x@test.local`, templateKey: 'payment_underpaid', status: 'sent' }],
      });
      const ov = await overview(formId, plain);
      answers.push(ov, await ok('POST', '/payments/recheck', { formId }, plain), await ok('GET', `/payments/registrations?formId=${formId}`, undefined, plain));
      assert.doesNotMatch(JSON.stringify(answers), /2020-02-03|lastMailAt|mailEligible|templateKeys/);
      const people = [...ov.underpaid, ...ov.overpaid, ...ov.manualWarnings];
      assert.ok(people.some((i) => i.id === under.id) && people.some((i) => i.id === manual.id));
      assert.ok(people.every((i) => !('createdAt' in i)));
      assert.equal('overdue' in ov, false, 'ze sekce po splatnosti by šlo datum zjistit měněním splatnosti');

      const all = await overview(formId, full);
      assert.ok(all.overdue.some((i) => i.id === old.id && i.createdAt.startsWith('2020-02-03')));
      const mailed = all.underpaid.find((i) => i.id === under.id);
      assert.ok(mailed.lastMailAt && mailed.mailEligible === false);
      const { warnings: _w, ...recheck } = await ok('POST', '/payments/recheck', { formId }, full);
      assert.deepEqual(recheck, await overview(formId), 'správce se všemi právy vidí totéž co superadmin');
    });

    test('každé právo odemkne jen svůj údaj', async () => {
      const dates = await overview(formId, await mkAdmin('dates', [...REQUIRED, 'created_at']));
      assert.ok(dates.overdue.length && dates.overdue.every((i) => i.createdAt && !('lastMailAt' in i)));
      const mail = await overview(formId, await mkAdmin('mail', REQUIRED, { canEmail: 1 }));
      assert.ok(mail.templateKeys && !('overdue' in mail) && mail.underpaid.every((i) => 'lastMailAt' in i && !('createdAt' in i)));
    });

    test('podpora ostatních není v poznámce, náhledu ani upozorněních toho, kdo ji nesmí vidět', async () => {
      const [supporter, other, manual] = [mkReg(formId, { sponsor_support: SUPPORT }), mkReg(formId, { sponsor_support: 'Ne' }),
        mkReg(formId, { sponsor_support: SUPPORT, payment_status: UNDERPAID })];
      const rows = [supporter, other, manual].map((r) => ({ text: payer(r), amount: 1500 }));
      const asPlain = await preview(formId, rows, plain);
      const statusOf = (pv, r) => pv.changes.find((c) => c.registrationId === r.id).newStatus;
      assert.equal(statusOf(asPlain, supporter), statusOf(asPlain, other));
      const asSuper = await preview(formId, rows);
      assert.deepEqual([statusOf(asSuper, supporter), statusOf(asSuper, other)], [PAID, OVERPAID]);
      assert.equal(asPlain.stateHash, asSuper.stateHash, 'zápis hlídá skutečný stav');

      const out = await ok('POST', '/payments/apply', { ...await file(rows), formId, stateHash: asPlain.stateHash }, plain);
      assert.deepEqual([status(supporter), status(other)], [PAID, OVERPAID]);
      assert.equal(out.warnings.find((w) => w.registrationId === manual.id).computedStatus, OVERPAID);
      const warned = async (cookie) => (await overview(formId, cookie)).manualWarnings.find((w) => w.id === manual.id).computedStatus;
      assert.deepEqual([await warned(plain), await warned()], [OVERPAID, PAID]);
      const note = (r) => getRegistration(r.id).internal_note;
      assert.equal(note(supporter), note(other));
      assert.match(note(supporter), /přeplatek 500 Kč$/);
    });

    test('okno Platby bez práv nemá sekci po splatnosti, sloupec e-mailu ani tlačítko Do Pošty', () => {
      const src = fs.readFileSync(path.join(process.cwd(), 'public/js/admin/windows/payments-sections.js'), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
      const box = { innerHTML: '' };
      const context = { adminState: { payments: {} }, escapeHtml: String, ...matching, document: { getElementById: () => box } };
      vm.runInNewContext(src, context);
      const item = { id: 1, name: 'A', price: 1000, paid: 400, diff: -600 };
      const payment = (id, state, extra) => ({ id, text: `T${id}`, amount: 5, currency: 'CZK', state, ...extra });
      const unmatched = [payment(1, 'unmatched'), payment(2, 'duplicate'), payment(3, 'deleted'), payment(4, 'deleted', { isPartlyAssigned: true })];
      context.adminState.payments.overview = { underpaid: [item], unmatched, imports: [{ id: 1, rowCount: 0, missingRows: 2 }] };
      context.renderOverviewSections();
      assert.doesNotMatch(box.innerHTML, /Po splatnosti|Poslední e-mail|Do Pošty|>(unmatched|duplicate|deleted)</);
      for (const label of ['nespárováno', 'možná dvojí platba', 'přiřazeno smazané registraci', 'chybí 2']) assert.ok(box.innerHTML.includes(label), label);
      assert.equal(box.innerHTML.split('data-pay-action="ignore"').length - 1, 3, 'rozdělenou platbu nejde ignorovat i s tím, kdo zůstal');
      context.adminState.payments.overview = { underpaid: [{ ...item, lastMailAt: '', mailEligible: true }], overdue: [], templateKeys: {} };
      context.adminState.currentUser = { permissions: { canEmail: true } };
      context.renderOverviewSections();
      assert.match(box.innerHTML, /Po splatnosti \(0\)[\s\S]*Poslední e-mail/);
      assert.match(box.innerHTML, /Do Pošty/);
    });
  });

  test('barva platby se počítá jen z viditelných sloupců', async () => {
    const formId = mkForm('barva');
    const dated = { createdAt: '2020-01-01 00:00:00' };
    const people = [mkReg(formId, { payment_status: PENDING }, dated), mkReg(formId, { payment_status: PENDING }),
      mkReg(formId, { payment_status: PENDING, total_price: '0' }, dated), mkReg(formId, { payment_status: PAID }, dated)];
    const colors = async (cookie) => {
      const { rows } = await ok('GET', `/registrations?formId=${formId}&pageSize=all`, undefined, cookie);
      const list = people.map((p) => rows.find((r) => r.id === p.id).payment_color);
      for (const [i, p] of people.entries()) assert.equal((await ok('GET', `/registrations/${p.id}`, undefined, cookie)).payment_color, list[i]);
      const counts = (await ok('GET', `/column-values?formId=${formId}`, undefined, cookie))._payment_color;
      for (const { value, count } of counts) {
        assert.equal(count, list.filter((c) => c === value).length);
        const filters = encodeURIComponent(JSON.stringify({ _payment_color: { values: [value] } }));
        assert.equal((await ok('GET', `/registrations?formId=${formId}&filters=${filters}`, undefined, cookie)).total, count);
      }
      return list;
    };
    assert.deepEqual(await colors(), ['red', 'orange', 'green', 'green']);
    assert.deepEqual(await colors(await mkAdmin('c-all', ['payment_status', 'total_price', 'created_at'])), ['red', 'orange', 'green', 'green']);
    assert.deepEqual(await colors(await mkAdmin('c-status', ['payment_status'])), ['orange', 'orange', 'orange', 'green']);
    assert.deepEqual(await colors(await mkAdmin('c-price', ['payment_status', 'total_price'])), ['orange', 'orange', 'green', 'green']);
    assert.deepEqual(await colors(await mkAdmin('c-date', ['payment_status', 'created_at'])), ['red', 'orange', 'red', 'green']);
    assert.equal(visiblePaymentColor({ payment_status: PAID, total_price: '0' }, []), 'orange');
  });

  describe('variabilní symbol', () => {
    const symbol = (r) => getVariableSymbol(getRegistration(r.id));
    const at = (year) => ({ createdAt: `${year}-05-06 10:00:00` });

    test('AC: stejné číslo ve dvou ročnících má jiný symbol, v hlavním ročníku zůstává dřívější', async () => {
      const unsaved = { seq_id: 1, created_at: '2026-05-06 10:00:00' };
      assert.notEqual(getVariableSymbol({ ...unsaved, form_id: 1 }), getVariableSymbol({ ...unsaved, form_id: 2 }));
      const [f2, f3] = [mkForm('vs2'), mkForm('vs3')];
      const people = [mkReg(1, {}, { ...at(2031), seqId: 1 }), mkReg(f2, {}, at(2031)), mkReg(f3, {}, at(2031))];
      assert.deepEqual(people.map((p) => getRegistration(p.id).seq_id), [1, 1, 1]);
      assert.equal(new Set(people.map(symbol)).size, 3);
      assert.equal(symbol(people[0]), '2031001');
      const out = await compileEmail({ template: { subject: 'x', body: '{{variable_symbol}}' }, registration: { ...getRegistration(people[1].id), total_price: '900' } });
      assert.equal(out.text, symbol(people[1]));
      assert.ok(out.spayd.includes(`*X-VS:${symbol(people[1])}*`));
      assert.equal(compileLiveMessage({ template: { body: '{{variable_symbol}}' }, registration: getRegistration(people[1].id) }).body, symbol(people[1]));
    });

    test('vysoká, chybějící i opakovaná čísla: nejvýš 10 číslic a každý symbol jiný', () => {
      const f2 = mkForm('vs-many');
      const list = [999, 1000, 12345, 999999, 1000000, 123456789].map((seqId) => mkReg(1, {}, { ...at(2032), seqId }));
      list.push(...[999, 1000, 1000000].map((seqId) => mkReg(f2, {}, { ...at(2032), seqId })));
      assert.deepEqual(list.slice(0, 4).map(symbol), ['2032999', '20321000', '203212345', '2032999999']);
      const hasIndex = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'registrations' AND sql LIKE '%UNIQUE%seq_id%'").get();
      const rollback = new Error('rollback');
      try {
        tx(() => {
          // Starší data bez UNIQUE indexu.
          if (hasIndex) db.exec(`DROP INDEX ${/INDEX\s+(?:IF NOT EXISTS\s+)?"?(\w+)/i.exec(hasIndex.sql)[1]}`);
          const set = db.prepare('UPDATE registrations SET seq_id = ?, created_at = ? WHERE id = ?');
          set.run(999, '2032-09-09 00:00:00', list[1].id);
          set.run(0, '2032-09-09 00:00:00', list[2].id);
          set.run(999, '', list[3].id);
          const symbols = list.map(symbol);
          assert.equal(symbols[0], '2032999', 'symbol zůstane dřív založené registraci');
          assert.equal(new Set(symbols).size, list.length);
          for (const s of symbols) assert.match(s, /^[1-9]\d{6,9}$/);
          throw rollback;
        });
      } catch (err) {
        if (err !== rollback) throw err;
      }
    });

    test('uložený symbol platí, je-li použitelný a jen jeho', () => {
      const f2 = mkForm('vs-stored');
      const [a, b, c] = [mkReg(1, {}, { ...at(2033), seqId: 41 }), mkReg(f2), mkReg(f2)];
      const withStored = (r, value) => { updateRegistrationField(r.id, 'variable_symbol', value); return symbol(r); };
      const own = symbol(b);
      assert.equal(withStored(b, ' 7770001 '), '7770001');
      assert.equal(withStored(c, '7770001'), symbol({ id: c.id }));
      assert.notEqual(symbol(c), '7770001');
      assert.notEqual(withStored(c, '007770001'), '007770001', 'banka úvodní nuly nerozliší');
      for (const bad of ['abc', '12345678901', '12-34', '0', '2033041', `9${String(a.id).padStart(9, '0')}`]) assert.equal(withStored(b, bad), own, bad);
      assert.equal(symbol(a), '2033041');
      assert.equal(withStored(a, '2033041'), '2033041');
    });

    test('v čase se nemění a uložený symbol neuvidí správce bez práva na sloupec', async (t) => {
      const [main, other] = [mkReg(1, {}, at(2034)), mkReg(mkForm('vs-time'))];
      const undated = { form_id: 1, seq_id: 55, id: main.id, created_at: '' };
      const before1 = [symbol(main), symbol(other), getVariableSymbol(undated)];
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2041-01-02T00:00:00Z') });
      assert.deepEqual([symbol(main), symbol(other), getVariableSymbol(undated)], before1);
      t.mock.timers.reset();

      updateRegistrationField(other.id, 'variable_symbol', '5550001');
      const compile = async (options) => (await compileEmail({ template: { subject: 'x', body: '{{variable_symbol}}' }, registration: getRegistration(other.id), ...options }));
      const hidden = await compile({ allowedColumns: ['first_name', 'total_price', 'payment_status'] });
      assert.doesNotMatch(JSON.stringify([hidden.text, hidden.spayd, hidden.vs]), /5550001/);
      assert.equal((await compile({ allowedColumns: ['first_name', 'variable_symbol'] })).text, '5550001');
      assert.equal((await compile({ allowedColumns: ['first_name'], toParticipant: true })).text, '5550001', 'účastník dostane správný');
    });
  });

  describe('bezplatné registrace', () => {
    const card = async (r) => {
      const uid = `RS-${RUN}-${r.id}`;
      updateRegistrationField(r.id, 'nfc_uid', uid);
      const res = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uid)}`);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      return renderCardHtml(body.card || body.participant || body);
    };

    test('AC: po zlevnění na 0 stav zmizí, po zdražení se vrátí', async () => {
      const r = mkReg(mkForm('zdarma'), { payment_status: PENDING });
      assert.match(await card(r), /kiosk-badge-unpaid/);
      await patch(r, 'total_price', '0');
      assert.equal(status(r), '');
      assert.doesNotMatch(await card(r), /kiosk-badge-unpaid|Čeká na platbu|Platba:/);
      await patch(r, 'total_price', '500');
      assert.deepEqual([status(r), isAuto(r)], [PENDING, 1]);
      assert.match(await card(r), /kiosk-badge-unpaid/);
    });

    test('dříve uložený stav se ukáže správně i bez přepisu, „Zkontrolovat“ ho opraví', async () => {
      const formId = mkForm('zdarma2');
      const free = mkReg(formId, { payment_status: PENDING, total_price: '0 Kč' }, { createdAt: '2020-01-01 00:00:00' });
      const [unknown, waiting] = [mkReg(formId, { payment_status: PENDING, total_price: '' }), mkReg(formId, { payment_status: PENDING })];
      const manual = mkReg(formId, { payment_status: UNDERPAID, total_price: '0' });
      const filters = encodeURIComponent(JSON.stringify({ payment_status: { values: [PENDING] } }));
      const waitingIds = async () => (await ok('GET', `/registrations?formId=${formId}&filters=${filters}`)).rows.map((x) => x.id).sort();
      const check = async () => {
        assert.deepEqual(await waitingIds(), [unknown.id, waiting.id].sort(), 'příjemci pošty vybraní podle stavu');
        assert.doesNotMatch(await card(free), /kiosk-badge-unpaid/);
        assert.match(await card(unknown), /Čeká na platbu/);
        assert.match(await card(manual), /Nedoplatek/);
        const ov = await overview(formId);
        assert.ok(!ov.overdue.some((i) => i.id === free.id));
        const found = (await ok('GET', `/payments/registrations?formId=${formId}`)).registrations;
        assert.equal(found.find((i) => i.id === free.id).status, '');
        assert.equal((await ok('GET', `/column-values?formId=${formId}`)).payment_status.find((v) => v.value === PENDING).count, 2);
        assert.equal((await ok('GET', `/registrations/${free.id}`)).payment_status, '');
      };
      await check();
      assert.equal(status(free), PENDING, 'zobrazení nic nepřepisuje');
      const text = async (r) => (await compileEmail({ template: { subject: 'x', body: '[{{payment_status}}]' }, registration: getRegistration(r.id) })).text;
      assert.deepEqual([await text(free), await text(waiting)], ['[]', `[${PENDING}]`]);

      await ok('POST', '/payments/recheck', { formId });
      assert.deepEqual([free, unknown, waiting, manual].map(status), ['', PENDING, PENDING, UNDERPAID]);
      await check();
    });

    test('stanoviště „jen zaplacení“ bezplatnou registraci pustí', async () => {
      assert.equal(isNothingToPay({ payment_status: PENDING, total_price: '0' }), true);
      for (const row of [{ total_price: '' }, { total_price: 'zdarma' }, { total_price: '5' }, { total_price: '0', payment_status: UNDERPAID }]) {
        assert.equal(isNothingToPay(row), false);
        assert.equal(withShownPaymentStatus(row), row);
      }
      const formId = mkForm('stanice');
      const mode = createKioskMode({ name: `Zaplaceno ${RUN}`, icon: '💰', requirePaid: true, actor: 'test' });
      try {
        const scan = (extra) => {
          const r = mkReg(formId, { payment_status: PENDING, ...extra });
          updateRegistrationField(r.id, 'nfc_uid', `ST-${RUN}-${r.id}`);
          return scanKioskMode({ modeSlug: mode.slug, nfcUid: `ST-${RUN}-${r.id}`, actor: 'test', allowedColumns: REQUIRED });
        };
        const free = scan({ total_price: '0' });
        assert.deepEqual([free.status, free.paid, free.amountDue], ['ok', true, 0]);
        assert.doesNotMatch(JSON.stringify(free), /Čeká na platbu/);
        for (const total_price of ['', '900']) assert.notEqual(scan({ total_price }).status, 'ok');
      } finally {
        deleteKioskMode(mode.id, 'test');
      }
    });
  });

  describe('platby smazaných, návraty a chybějící řádky', () => {
    test('platba smazané registrace čeká na rozhodnutí ve svém ročníku a jde znovu přiřadit', async () => {
      const [f1, f2] = [mkForm('smaz1'), mkForm('smaz2')];
      const [gone, next] = [mkReg(f1), mkReg(f1)];
      const text = `Mission Camp, ${word(9)}`;
      await apply(f1, [{ text, amount: 1000 }], superCookie, []);
      const { id } = (await overview(f1)).unmatched[0];
      await ok('POST', `/payments/${id}/assign`, { allocations: [{ registrationId: gone.id }] });
      assert.equal((await overview(f1)).unmatched.length, 0);
      await ok('DELETE', `/registrations/${gone.id}`);
      const [item] = (await overview(f1)).unmatched;
      assert.deepEqual([item.id, item.state, item.formId], [id, 'deleted', f1]);
      assert.ok(!JSON.stringify(item).includes(gone.last));
      assert.equal((await overview(f2)).unmatched.length, 0);
      await ok('POST', `/payments/${id}/assign`, { allocations: [{ registrationId: next.id }] });
      assert.deepEqual([paid(next), status(next), (await overview(f1)).unmatched.length], [1000, PAID, 0]);
      const { id: entry } = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete'").get(gone.id);
      await ok('POST', `/audit/${entry}/revert`, {});
      assert.deepEqual([paid(gone), paid(next)], [0, 1000]);
    });

    test('rozdělená platba: zbylý člověk o svou část nepřijde a je mezi návrhy', async () => {
      const formId = mkForm('smaz3');
      const [stays, gone] = [mkReg(formId), mkReg(formId)];
      await apply(formId, [{ text: `Mission Camp, ${word(9)}`, amount: 2000 }]);
      const { id } = (await overview(formId)).unmatched[0];
      await ok('POST', `/payments/${id}/assign`, { allocations: [{ registrationId: stays.id }, { registrationId: gone.id }] });
      await ok('DELETE', `/registrations/${gone.id}`);
      const [item] = (await overview(formId)).unmatched;
      assert.deepEqual([item.state, item.isPartlyAssigned, item.candidates[0].id, item.candidates[0].paid], ['deleted', true, stays.id, 0]);
      assert.deepEqual([paid(stays), status(stays)], [1000, PAID]);
    });

    test('smazaný ročník nezaplaví ostatní svými platbami', async () => {
      const [formId, other] = [mkForm('smaz4'), mkForm('smaz5')];
      const r = mkReg(formId);
      const { importId } = await apply(formId, [{ text: payer(r), amount: 1000 }]);
      deleteForm(formId);
      forms.splice(forms.indexOf(formId), 1);
      assert.equal((await overview(other)).unmatched.filter((p) => p.importId === importId).length, 0);
      repo.deletePaymentsByImport(importId);
      db.prepare('DELETE FROM payment_imports WHERE id = ?').run(importId);
    });

    test('hromadný návrat: stavy odpovídají platbám, ruční zůstanou a nic se neodešle', async () => {
      const formId = mkForm('navrat');
      const [a, b, manual, autoThenManual] = Array.from({ length: 4 }, () => mkReg(formId, { payment_status: PENDING }));
      await patch(manual, 'payment_status', UNDERPAID);
      await apply(formId, [{ text: payer(autoThenManual), amount: 1000, date: '2026-11-01' }]);
      const marker = lastAudit();
      const mailsBefore = mails();
      await apply(formId, [{ text: payer(a), amount: 1000 }, { text: payer(b), amount: 400 }, { text: payer(manual), amount: 1000 }]);
      await patch(manual, 'payment_status', PAID);
      await patch(autoThenManual, 'payment_status', UNDERPAID);
      await rollbackAfter(marker);
      assert.deepEqual([a, b, manual, autoThenManual].map(status), [PAID, UNDERPAID, UNDERPAID, PAID]);
      assert.deepEqual([a, b, manual, autoThenManual].map(isAuto), [1, 1, 0, 1], 'automatický stav zůstane automatický, ruční ruční');
      assert.deepEqual([paid(a), paid(b)], [1000, 400]);
      assert.equal(mails(), mailsBefore);
      const states = [a, b, manual, autoThenManual].map(status);
      await ok('POST', '/payments/recheck', { formId });
      assert.deepEqual([a, b, manual, autoThenManual].map(status), states);
    });

    test('uvolnění platby po obnově se zapíše do auditu', async () => {
      const [f1, f2] = [mkForm('uvol1'), mkForm('uvol2')];
      const [a, b] = [mkReg(f1), mkReg(f2)];
      const row = { text: payer(a), amount: 1000 };
      await apply(f1, [row]);
      const original = db.prepare('SELECT payment_id AS id FROM payment_allocations WHERE registration_id = ?').get(a.id).id;
      await ok('DELETE', `/registrations/${a.id}`);
      const { rows } = await preview(f2, [row]);
      await apply(f2, [row], superCookie, [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: b.id }] }]);
      const other = db.prepare('SELECT payment_id AS id FROM payment_allocations WHERE registration_id = ?').get(b.id).id;
      const releases = () => db.prepare("SELECT * FROM audit_log WHERE action = 'payments_release' AND note LIKE ?").all(`Platba #${original} %`);
      assert.equal(releases().length, 0);
      const { id } = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete'").get(a.id);
      await ok('POST', `/audit/${id}/revert`, {});
      const [entry, ...rest] = releases();
      assert.equal(rest.length, 0);
      assert.ok(entry.note.includes(`platba #${other}`) && entry.actor);
    });

    test('import bez nových řádků ohlásí, že platba z druhého ročníku zmizela, dokud se výpis nenahraje znovu', async () => {
      const [f1, f2] = [mkForm('chyb1'), mkForm('chyb2')];
      const r = mkReg(f1);
      const rows = [{ text: payer(r), amount: 1000, date: '2095-01-01' }];
      const first = await apply(f1, rows);
      const second = await apply(f2, rows);
      const missing = async (formId) => { const ov = await overview(formId); return [ov.missingRows, ov.imports.find((i) => i.id === second.importId)?.missingRows]; };
      assert.equal(second.inserted, 0);
      assert.deepEqual(await missing(f2), [0, 0]);
      await ok('POST', `/payments/imports/${first.importId}/revert`, {});
      assert.deepEqual(await missing(f2), [1, 1]);
      assert.equal((await overview(f1)).missingRows, 0);
      assert.equal((await apply(f2, rows)).inserted, 1);
      assert.deepEqual(await missing(f2), [0, 0]);
      await ok('POST', `/payments/imports/${second.importId}/revert`, {});
      assert.equal(kvGet('payment_skipped_rows', {})[second.importId], undefined);
    });
  });

  test('výpis: nejednoznačná hlavička částky a sloučené hlavičky měny', () => {
    const read = (header, row) => matching.parseStatementSheet([header, row]).rows[0].currency;
    const amount = (h, currency) => read(['Datum', 'Text', h, 'Měna'], ['2026-11-20', 'Vzorova Jana', 40, currency]);
    for (const h of ['Částka v Kč (EUR)', 'Částka CZK/EUR', 'Částka EUR / Kč']) {
      assert.equal(amount(h, ''), 'CZK', h);
      assert.equal(amount(h, 'EUR'), 'EUR', h);
    }
    assert.equal(amount('Částka (EUR)', ''), 'EUR');
    assert.equal(amount('Částka EUR/USD', ''), 'EUR', 'cizí měna se nikdy nepočítá jako koruny');
    const combined = (h, value) => read(['Datum', 'Text', 'Částka', h], ['2026-11-20', 'Vzorova Jana', 40, value]);
    for (const h of ['Měna / Kurz', 'Kurz / Měna', 'Měna a kurz']) {
      for (const v of ['EUR', 'EUR / 25,30', '25,30 EUR', '1 EUR = 25,30 CZK']) assert.equal(combined(h, v), 'EUR', `${h}: ${v}`);
      for (const v of ['CZK', 'CZK / 1', '1,000 Kč', '']) assert.equal(combined(h, v), 'CZK', `${h}: ${v}`);
    }
    const two = (foreign, account, headers = ['Cizí měna', 'Měna účtu']) => read(['Datum', 'Text', 'Částka', ...headers], ['2026-11-20', 'Vzorova Jana', 40, foreign, account]);
    assert.deepEqual([two('EUR', 'CZK'), two('', 'CZK'), two('CZK', 'CZK'), two('CZK', 'EUR', ['Měna účtu', 'Cizí měna'])], ['EUR', 'CZK', 'CZK', 'EUR']);
    assert.equal(two('EUR', 'CZK', ['Původní měna', 'Měna']), 'CZK', 'přesný sloupec Měna má přednost');
  });

  test('dřív jinak přečtený řádek: hláška říká, co udělat', async () => {
    const formId = mkForm('rada');
    const r = mkReg(formId);
    const [row] = matching.parseStatementSheet([['Datum', 'Doklad', 'Text', 'Částka', 'Měna'], ['2026-11-20', `D${RUN}`, payer(r), '1,700', 'CZK']]).rows;
    const importId = repo.insertImport({ fileName: 'old.xlsx', docNumber: 'OLD', statementDate: '2026-11-20', rowCount: 1, formId });
    repo.insertPayment({ importId, bookingDate: '2026-11-20', docNumber: row.docNumber, text: row.text, payerKey: row.payerKey, amount: 1.7, fingerprint: row.legacyFingerprint });
    const { problems } = await preview(formId, [{ text: payer(r), amount: '1,700' }]);
    assert.match(problems[0], /dříve nahráno jako 2 Kč, ve výpisu je 1 700 Kč\. Vraťte původní import a nahrajte výpis znovu\.$/);
  });
});
