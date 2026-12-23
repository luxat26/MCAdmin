import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { db, createForm, deleteForm, deleteRegistration, getRegistration, insertRegistration, updateRegistrationField } from '../src/db.js';
import * as repo from '../src/db/repos/payments.repo.js';
import { compileEmail } from '../src/email.js';
import { assignPayment } from '../src/services/payments.service.js';
import { revertAuditWithCatalogs, rollbackAuditWithCatalogs } from '../src/services/catalog-migration.service.js';
import { registerPublicCardSseClient } from '../src/services/kiosk-events.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = Date.now();
const PAID = 'Zaplaceno';
const PENDING = 'Čeká na platbu';
const OVERPAID = 'Přeplatek';
const SUPPORT = 'Ano, 1-2 lidem';

let admin;
let formA;
let formB;
let seq = 0;
const forms = [];
const regs = [];

function word(len = 9) {
  let s = '';
  for (let i = 0; i < len; i += 1) s += String.fromCharCode(97 + Math.floor(Math.random() * 26));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const person = () => ({ first: word(7), last: word(10) });
const payer = (p) => `Mission Camp, ${p.last} ${p.first}`;

function mkForm(label) {
  const id = createForm({ slug: `pay-ed-${label}-${RUN}`, title: `Ročník ${label} ${RUN}` });
  forms.push(id);
  return id;
}

function mkReg(formId, { p = person(), price = 1000, ...extra } = {}) {
  seq += 1;
  const id = insertRegistration({
    first_name: p.first, last_name: p.last, email: `ed.${RUN}.${seq}@test.local`, ticket_type: 'Standard', total_price: String(price), ...extra,
  }, { formId });
  regs.push(id);
  return { ...p, id };
}

function call(method, url, body) {
  return fetch(`${BASE}/api/admin${url}`, {
    method,
    headers: { Cookie: admin, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function ok(method, url, body) {
  const res = await call(method, url, body);
  const text = await res.text();
  assert.equal(res.status, 200, `${method} ${url}: ${text}`);
  return JSON.parse(text);
}
async function fails(status, method, url, body) {
  const res = await call(method, url, body);
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data));
  assert.ok(data.error);
  return data.error;
}

async function file(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Vypis');
  ws.addRow(['Datum účt.', 'Číslo dokladu', 'Text účetního zápisu', 'Částka (dokl.)', 'Měna']);
  for (const r of rows) ws.addRow([r.date || '2026-11-20', r.doc || `D${RUN}`, r.text, r.amount, 'CZK']);
  return { fileName: `ed-${RUN}.xlsx`, fileBase64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') };
}
const preview = async (formId, rows) => ok('POST', '/payments/preview', { ...await file(rows), formId });
const apply = async (formId, rows, decisions) => ok('POST', '/payments/apply', { ...await file(rows), formId, decisions });
const overview = (formId) => ok('GET', `/payments/overview${formId ? `?formId=${formId}` : ''}`);
const status = (r) => getRegistration(r.id).payment_status;
const paidOf = (r) => repo.getPaidTotal(r.id);
const pending = (ov, text) => ov.unmatched.find((u) => u.text === text);
const patch = (r, body) => ok('PATCH', `/registrations/${r.id}`, body);

/** Runs the action with the participant card open and returns the received stream. */
function cardStream(uid, action) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}/api/kiosk/card-events?uid=${encodeURIComponent(uid)}`, (res) => {
      let buf = '';
      let started = false;
      res.on('error', () => {});
      res.on('data', (chunk) => {
        buf += chunk;
        if (started || !buf.includes('event: connected')) return;
        started = true;
        action().then(() => setTimeout(() => { req.destroy(); resolve(buf); }, 150), (err) => { req.destroy(); reject(err); });
      });
    });
    req.on('error', (err) => { if (err.code !== 'ECONNRESET') reject(err); });
  });
}
const deleteEntry = (r) => db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete' ORDER BY id DESC").get(r.id).id;
const pings = (stream) => stream.split('event: card_updated').length - 1;

describe('platby po ročnících (#379)', () => {
  before(async () => {
    const res = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    await res.arrayBuffer();
    assert.equal(res.status, 200);
    admin = (res.headers.get('set-cookie') || '').split(';')[0];
    formA = mkForm('A');
    formB = mkForm('B');
  });

  after(() => {
    const importIds = db.prepare(`SELECT id FROM payment_imports WHERE file_name LIKE 'ed-${RUN}%'`).all().map((r) => r.id);
    for (const id of importIds) {
      repo.deletePaymentsByImport(id);
      db.prepare('DELETE FROM payment_imports WHERE id = ?').run(id);
    }
    for (const id of regs) {
      if (getRegistration(id)) deleteRegistration(id);
      db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
      db.prepare('DELETE FROM audit_log WHERE registration_id = ?').run(id);
    }
    for (const id of forms) { try { deleteForm(id); } catch {} }
  });

  test('nespárované platby, importy a datum výpisu jen vlastního ročníku', async () => {
    const text = payer(person());
    const before1 = await overview(formB);
    const { importId } = await apply(formA, [{ text, amount: 700, date: '2098-01-05' }]);
    const a = await overview(formA);
    const b = await overview(formB);
    assert.ok(pending(a, text));
    assert.ok(a.imports.some((i) => i.id === importId));
    assert.equal(a.asOf, '2098-01-05');
    assert.equal(pending(b, text), undefined);
    assert.ok(!b.imports.some((i) => i.id === importId));
    assert.equal(b.asOf, before1.asOf);
    assert.equal(b.lastImportAt, before1.lastImportAt);
    const all = await overview();
    assert.ok(pending(all, text));
    assert.ok(all.imports.some((i) => i.id === importId));
  });

  test('zapamatovaný plátce platí jen ve svém ročníku a novější z jiného ho nepřebije', async () => {
    const text = payer(person());
    const a = mkReg(formA);
    const b = mkReg(formB);
    const assignAs = async (formId, r, row) => {
      const { rows } = await preview(formId, [row]);
      await apply(formId, [row], [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: r.id }] }]);
    };
    await assignAs(formB, b, { text, amount: 100, date: '2026-10-01' });
    await assignAs(formA, a, { text, amount: 200, date: '2026-10-02' });
    const inB = (await preview(formB, [{ text, amount: 300, date: '2026-10-03' }])).rows[0];
    assert.equal(inB.status, 'alias');
    assert.deepEqual(inB.registrationIds, [b.id]);
    const formC = mkForm('C');
    mkReg(formC);
    assert.equal((await preview(formC, [{ text, amount: 300, date: '2026-10-03' }])).rows[0].status, 'unmatched');
  });

  test('prázdný plátce a ignorovaná platba nevyvolají „možná dvojí platba“', async () => {
    await apply(formA, [{ text: '123/456', amount: 432, date: '2026-09-01' }]);
    assert.equal((await preview(formA, [{ text: '789', amount: 432, date: '2026-09-02' }])).rows[0].status, 'unmatched');

    const r = mkReg(formA);
    const row = { text: payer(r), amount: 1000, date: '2026-09-03' };
    const { rows } = await preview(formA, [row]);
    await apply(formA, [row], [{ fingerprint: rows[0].fingerprint, action: 'ignore' }]);
    assert.equal((await preview(formA, [{ ...row, date: '2026-09-04' }])).rows[0].status, 'auto');
  });

  test('stejný výpis ve dvou ročnících: každý si vezme své lidi a nic se nezapočte dvakrát', async () => {
    const a = mkReg(formA);
    const b = mkReg(formB);
    const nobody = person();
    const rows = [a, b, nobody].map((p) => ({ text: payer(p), amount: 1000 }));
    await apply(formA, rows);
    assert.equal(status(a), PAID);
    assert.ok(pending(await overview(formA), payer(b)));

    const pv = await preview(formB, rows);
    assert.deepEqual(pv.rows.map((r) => r.status), ['other_edition', 'auto', 'unmatched']);
    assert.equal(pv.rows[0].countedIn, `Ročník A ${RUN}`);
    assert.equal(pv.totals.otherEdition, 1);
    const { importId, inserted } = await apply(formB, rows);
    assert.equal(inserted, 2);
    assert.equal(paidOf(a), 1000);
    assert.equal(paidOf(b), 1000);
    assert.equal(status(b), PAID);

    // Ročník A o platbě dál ví, ale podruhé ji započítat nejde.
    const left = pending(await overview(formA), payer(b));
    assert.equal(left.countedIn, `Ročník B ${RUN}`);
    const message = await fails(409, 'POST', `/payments/${left.id}/assign`, { allocations: [{ registrationId: a.id }] });
    assert.match(message, /započtená v jiném ročníku/);
    assert.equal(paidOf(a), 1000);

    // Ignorování nepatřící platby v A se ročníku B netýká.
    const nobodyA = pending(await overview(formA), payer(nobody));
    await ok('POST', `/payments/${nobodyA.id}/ignore`, {});
    assert.ok(pending(await overview(formB), payer(nobody)));

    // Opakované nahrání nic nepřidá, vrácení importu v B platbu v A uvolní.
    assert.deepEqual((await preview(formB, rows)).rows.map((r) => r.status), ['other_edition', 'already_imported', 'already_imported']);
    await fails(400, 'POST', '/payments/apply', { ...await file(rows), formId: formB });
    await ok('POST', `/payments/imports/${importId}/revert`, {});
    assert.equal(paidOf(b), 0);
    assert.equal(pending(await overview(formA), payer(b)).countedIn, undefined);
  });

  test('tatáž platba z jiného exportu se v druhém ročníku označí, jiné datum je nová platba', async () => {
    const p = person();
    mkReg(formA, { p });
    const b = mkReg(formB, { p });
    await apply(formA, [{ text: payer(p), amount: 1000, date: '2026-08-01', doc: 'X1' }]);
    const again = await preview(formB, [{ text: payer(p), amount: 1000, date: '2026-08-01', doc: 'X2' }]);
    assert.equal(again.rows[0].status, 'duplicate');
    const later = await preview(formB, [{ text: payer(p), amount: 1000, date: '2026-08-20', doc: 'X3' }]);
    assert.equal(later.rows[0].status, 'auto');
    assert.deepEqual(later.rows[0].registrationIds, [b.id]);
    // Ve stejném ročníku varuje i jiné datum (beze změny).
    assert.equal((await preview(formA, [{ text: payer(p), amount: 1000, date: '2026-08-20', doc: 'X3' }])).rows[0].status, 'duplicate');
  });

  test('platba smazaného člověka se v druhém ročníku jen označí', async () => {
    const p = person();
    const a = mkReg(formA, { p });
    const b = mkReg(formB, { p });
    const row = { text: payer(p), amount: 1000, date: '2026-07-01' };
    await apply(formA, [row]);
    deleteRegistration(a.id);
    const { rows } = await preview(formB, [row]);
    assert.equal(rows[0].status, 'duplicate');
    await apply(formB, [row], [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: b.id }] }]);
    assert.equal(paidOf(b), 1000);
  });

  describe('obnova smazaného člověka, jehož platba mezitím platí někomu jinému', () => {
    let day = 0;
    /** Paid in A, deleted, the same row then assigned to somebody in B. */
    async function paidElsewhere() {
      day += 1;
      const p = person();
      const a = mkReg(formA, { p });
      const b = mkReg(formB, { p });
      const row = { text: payer(p), amount: 1000, date: `2025-01-${String(day).padStart(2, '0')}` };
      await apply(formA, [row]);
      assert.equal(status(a), PAID);
      await ok('DELETE', `/registrations/${a.id}`);
      const { rows } = await preview(formB, [row]);
      const { importId } = await apply(formB, [row], [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: b.id }] }]);
      return { a, b, row, importId };
    }

    for (const [name, url] of [['vrácení jedné akce', 'revert'], ['hromadný návrat', 'rollback-to']]) {
      test(`${name}: platba zůstane, kde je, a v původním ročníku čeká na rozhodnutí`, async () => {
        const { a, b, row, importId } = await paidElsewhere();
        await ok('POST', `/audit/${deleteEntry(a)}/${url}`, {});
        assert.deepEqual([paidOf(a), paidOf(b)], [0, 1000]);
        // Hromadný návrat vrací i stavy, k platbám je dorovná až „Zkontrolovat“.
        if (url === 'rollback-to') await ok('POST', '/payments/recheck', { formId: formB });
        assert.deepEqual([status(a), status(b)], [PENDING, PAID]);
        const waiting = pending(await overview(formA), row.text);
        assert.equal(waiting.state, 'duplicate');
        assert.equal(waiting.countedIn, `Ročník B ${RUN}`);
        assert.equal(pending(await overview(formB), row.text), undefined);
        await fails(409, 'POST', `/payments/${waiting.id}/assign`, { allocations: [{ registrationId: a.id }] });

        // Po vrácení importu v B ji jde v A znovu přiřadit.
        await ok('POST', `/payments/imports/${importId}/revert`, {});
        await ok('POST', `/payments/${waiting.id}/assign`, { allocations: [{ registrationId: a.id }] });
        assert.deepEqual([paidOf(a), paidOf(b)], [1000, 0]);
        assert.equal(status(a), PAID);
      });
    }

    test('hromadný návrat obnoví oba: platí pozdější rozhodnutí', async () => {
      const { a, b } = await paidElsewhere();
      await ok('DELETE', `/registrations/${b.id}`);
      await ok('POST', `/audit/${deleteEntry(a)}/rollback-to`, {});
      assert.deepEqual([paidOf(a), paidOf(b)], [0, 1000]);
      assert.deepEqual([status(a), status(b)], [PENDING, PAID]);
    });

    test('platba rozdělená mezi dva smazané se nevrátí ani s druhým z nich', async () => {
      const [a1, a2, b] = [mkReg(formA), mkReg(formA), mkReg(formB)];
      const row = { text: payer(person()), amount: 2000, date: '2025-02-01' };
      const assignIn = async (formId, list) => {
        const { rows } = await preview(formId, [row]);
        await apply(formId, [row], [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: list.map((r) => ({ registrationId: r.id })) }]);
      };
      await assignIn(formA, [a1, a2]);
      await ok('DELETE', `/registrations/${a1.id}`);
      await ok('DELETE', `/registrations/${a2.id}`);
      await assignIn(formB, [b]);
      for (const r of [a1, a2]) await ok('POST', `/audit/${deleteEntry(r)}/revert`, {});
      assert.deepEqual([paidOf(a1), paidOf(a2), paidOf(b)], [0, 0, 2000]);
    });

    test('bez jiného započtení se platba s člověkem vrátí', async () => {
      const { a, b } = await paidElsewhere();
      await ok('DELETE', `/registrations/${b.id}`);
      await ok('POST', `/audit/${deleteEntry(a)}/revert`, {});
      assert.equal(paidOf(a), 1000);
      assert.equal(status(a), PAID);
      await ok('POST', `/audit/${deleteEntry(b)}/revert`, {});
      assert.deepEqual([paidOf(a), paidOf(b)], [1000, 0]);
    });
  });

  test('výpis bez nových řádků posune datum ročníku, tentýž soubor podruhé už ne', async () => {
    const [f1, f2] = [mkForm('D1'), mkForm('D2')];
    const r = mkReg(f1);
    const rows = [{ text: payer(r), amount: 1000, date: '2097-05-05' }];
    await apply(f1, rows);
    await fails(400, 'POST', '/payments/apply', { ...await file(rows), formId: f1 });
    const out = await apply(f2, rows);
    assert.equal(out.inserted, 0);
    assert.equal((await overview(f2)).asOf, '2097-05-05');
    assert.equal(paidOf(r), 1000);
    await fails(400, 'POST', '/payments/apply', { ...await file(rows), formId: f2 });
    await ok('POST', `/payments/imports/${out.importId}/revert`, {});
    assert.notEqual((await overview(f2)).asOf, '2097-05-05');
    assert.equal(paidOf(r), 1000);
  });

  test('datum výpisu v e-mailu je z ročníku účastníka', async () => {
    const [f1, f2] = [mkForm('M1'), mkForm('M2')];
    await apply(f1, [{ text: payer(person()), amount: 11, date: '2096-03-04' }]);
    await apply(f2, [{ text: payer(person()), amount: 12, date: '2096-05-06' }]);
    const asOf = async (formId) => (await compileEmail({ template: { subject: 'x', body: '{{payments_as_of}}' }, registration: getRegistration(mkReg(formId).id) })).text;
    assert.equal(await asOf(f1), '4. 3. 2096');
    assert.equal(await asOf(f2), '6. 5. 2096');
  });

  test('platba přiřazená přes hranici ročníků nepřebije zapamatovaného plátce', async () => {
    const [a, b] = [mkReg(formA), mkReg(formB)];
    const text = payer(person());
    const row = { text, amount: 21, date: '2025-03-01' };
    const { rows } = await preview(formA, [row]);
    const { importId } = await apply(formA, [row], [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: a.id }] }]);
    const cross = repo.insertPayment({ importId, text, payerKey: rows[0].payerKey, amount: 22, fingerprint: `cross-alias-${RUN}`, state: 'matched', method: 'manual' });
    repo.insertAllocation(cross, b.id, 22);
    const next = (await preview(formA, [{ text, amount: 23, date: '2025-03-02' }])).rows[0];
    assert.equal(next.status, 'alias');
    assert.deepEqual(next.registrationIds, [a.id]);
  });

  test('ruční přiřazení: cizí ročník, duplicity, neplatná čísla a částky nic nezapíšou', async () => {
    const a = mkReg(formA);
    const a2 = mkReg(formA);
    const b = mkReg(formB);
    const text = payer(person());
    const row = { text, amount: 900, date: '2026-06-01' };
    await apply(formA, [row]);
    const { id } = pending(await overview(formA), text);
    const assign = (code, allocations) => fails(code, 'POST', `/payments/${id}/assign`, { allocations });
    assert.match(await assign(409, [{ registrationId: b.id }]), /jiného ročníku/);
    assert.match(await assign(400, [{ registrationId: a.id, amount: 450 }, { registrationId: String(a.id), amount: 450 }]), /vícekrát/);
    for (const bad of ['abc', '', null, undefined, true, 1.5, -1, [a.id], {}]) await assign(400, [{ registrationId: bad }]);
    await assign(400, [null]);
    await assign(400, []);
    await assign(404, [{ registrationId: 999999999 }]);
    await assign(400, [{ registrationId: a.id, amount: 900 }, { registrationId: a2.id, amount: 900 }]);
    assert.equal(repo.listAllocationsByPayment(id).length, 0);
    assert.equal(repo.getPayment(id).state, 'unmatched');

    // Chybné rozhodnutí v importu vrátí zpět celý import.
    const row2 = { text: payer(person()), amount: 901, date: '2026-06-02' };
    const { rows } = await preview(formA, [row2]);
    const importsBefore = (await overview(formA)).imports.length;
    await fails(409, 'POST', '/payments/apply', {
      ...await file([row2]), formId: formA, decisions: [{ fingerprint: rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: b.id }] }],
    });
    assert.equal((await overview(formA)).imports.length, importsBefore);

    await ok('POST', `/payments/${id}/assign`, { allocations: [{ registrationId: a.id, amount: 450 }, { registrationId: a2.id, amount: 450 }] });
    assert.equal(paidOf(a), 450);
  });

  test('bez ročníku: přehled a kontrola za vše, import si ročník vyžádá', async () => {
    const row = { text: payer(person()), amount: 50, date: '2026-05-01' };
    for (const formId of [null, 'all', 'NaN']) {
      assert.match(await fails(400, 'POST', '/payments/preview', { ...await file([row]), formId }), /Vyberte ročník/);
      assert.match(await fails(400, 'POST', '/payments/apply', { ...await file([row]), formId }), /Vyberte ročník/);
    }
    await fails(404, 'POST', '/payments/preview', { ...await file([row]), formId: 99999999 });
    assert.ok(Array.isArray((await ok('POST', '/payments/recheck', { formId: null })).imports));

    // Návrhy v přehledu za vše jsou jen z ročníku výpisu.
    const p = person();
    const a = mkReg(formA, { p, price: 1000 });
    const b = mkReg(formB, { p, price: 1000 });
    const text = `Mission Camp, ${p.last} ${word(8)}`;
    await apply(formA, [{ text, amount: 1000, date: '2026-05-02' }]);
    const ids = pending(await overview(), text).candidates.map((c) => c.id);
    assert.ok(ids.includes(a.id) && !ids.includes(b.id));
  });

  test('starší data: import bez ročníku a ze smazaného ročníku zůstává dostupný všude', async () => {
    const b = mkReg(formB);
    const gone = mkForm('Zrušený');
    for (const formId of [null, gone]) {
      const importId = repo.insertImport({ fileName: `ed-${RUN}-old.xlsx`, statementDate: '2026-01-01', rowCount: 1, formId, actor: 'test' });
      const text = payer(person());
      const paymentId = repo.insertPayment({ importId, text, payerKey: `k${RUN}${importId}`, amount: 10, fingerprint: `old-${RUN}-${importId}` });
      if (formId) {
        assert.equal(pending(await overview(formB), text), undefined);
        deleteForm(formId);
      }
      for (const ov of [await overview(formA), await overview(formB), await overview()]) {
        assert.ok(pending(ov, text));
        assert.ok(ov.imports.some((i) => i.id === importId));
      }
      await ok('POST', `/payments/${paymentId}/assign`, { allocations: [{ registrationId: b.id }] });
      assert.equal((await ok('POST', `/payments/imports/${importId}/revert`, {})).warnings.length, 0);
    }

    // Platba dříve přiřazená přes hranici ročníků: import vidí oba.
    const importId = repo.insertImport({ fileName: `ed-${RUN}-cross.xlsx`, statementDate: '2026-01-02', rowCount: 1, formId: formA, actor: 'test' });
    const paymentId = repo.insertPayment({ importId, text: 'x', payerKey: `c${RUN}`, amount: 1000, fingerprint: `cross-${RUN}`, state: 'matched', method: 'manual' });
    repo.insertAllocation(paymentId, b.id, 1000);
    for (const formId of [formA, formB]) assert.ok((await overview(formId)).imports.some((i) => i.id === importId));
  });

  describe('změna finanční podpory', () => {
    const autoEntries = (r) => db.prepare("SELECT * FROM audit_log WHERE registration_id = ? AND field = 'payment_status' ORDER BY id").all(r.id);
    const lastAudit = (r, field) => db.prepare('SELECT id FROM audit_log WHERE registration_id = ? AND field = ? ORDER BY id DESC').get(r.id, field).id;
    async function overpaid() {
      const r = mkReg(formA, { sponsor_support: 'Ne' });
      await apply(formA, [{ text: payer(r), amount: 1500, date: '2026-04-01' }]);
      assert.equal(status(r), OVERPAID);
      return r;
    }

    test('buňka i celý formulář přepočtou stav se záznamem v auditu a bez e-mailu', async () => {
      const mails = () => db.prepare('SELECT COUNT(*) AS n FROM email_logs').get().n;
      const mailsBefore = mails();
      const r = await overpaid();
      const auditBefore = autoEntries(r).length;
      const out = await patch(r, { field: 'sponsor_support', value: SUPPORT });
      assert.equal(out.registration.payment_status, PAID);
      const entries = autoEntries(r);
      assert.equal(entries.length, auditBefore + 1);
      assert.deepEqual([entries.at(-1).old_value, entries.at(-1).new_value, entries.at(-1).note], [OVERPAID, PAID, 'Platby: automatický přepočet']);
      await patch(r, { data: { sponsor_support: 'Ne', city: 'Brno' } });
      assert.equal(status(r), OVERPAID);
      assert.equal(mails(), mailsBefore);
    });

    test('ruční stav a člověk bez platby zůstanou beze změny', async () => {
      const manual = await overpaid();
      await patch(manual, { field: 'payment_status', value: 'Nedoplatek' });
      await patch(manual, { field: 'sponsor_support', value: SUPPORT });
      assert.equal(status(manual), 'Nedoplatek');
      const unpaid = mkReg(formA, { payment_status: '' });
      await patch(unpaid, { field: 'sponsor_support', value: SUPPORT });
      assert.equal(status(unpaid), '');
    });

    test('vrácení jedné změny v historii', async () => {
      const r = await overpaid();
      await patch(r, { field: 'sponsor_support', value: SUPPORT });
      await ok('POST', `/audit/${lastAudit(r, 'sponsor_support')}/revert`, {});
      assert.equal(status(r), OVERPAID);
      await patch(r, { field: 'total_price', value: '1500' });
      assert.equal(status(r), PAID);
      await ok('POST', `/audit/${lastAudit(r, 'total_price')}/revert`, {});
      assert.equal(status(r), OVERPAID);
    });

    test('hromadný návrat: stav sedí a dál se přepočítává', async () => {
      const r = await overpaid();
      const marker = lastAudit(r, 'payment_status');
      await patch(r, { field: 'sponsor_support', value: SUPPORT });
      assert.equal(status(r), PAID);
      const first = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND field = 'sponsor_support' AND id > ?").get(r.id, marker).id;
      await ok('POST', `/audit/${first}/rollback-to`, {});
      assert.equal(status(r), OVERPAID);
      assert.equal(getRegistration(r.id).payment_status_auto, 1);
      await patch(r, { field: 'sponsor_support', value: SUPPORT });
      assert.equal(status(r), PAID);
    });

    test('obnova smazané registrace dorovná stav, když se platba mezitím vrátila', async () => {
      const r = mkReg(formA);
      const { importId } = await apply(formA, [{ text: payer(r), amount: 1000, date: '2026-04-02' }]);
      await ok('DELETE', `/registrations/${r.id}`);
      await ok('POST', `/payments/imports/${importId}/revert`, {});
      const entry = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete'").get(r.id);
      await ok('POST', `/audit/${entry.id}/revert`, {});
      assert.equal(status(r), PENDING);
    });
  });

  test('karta v kiosku dostane jedno upozornění bez údajů o platbě, po chybě žádné', async () => {
    const r = mkReg(formA, { sponsor_support: 'Ne' });
    const uid = `ED-${RUN}`;
    updateRegistrationField(r.id, 'nfc_uid', uid);
    const rows = [600, 700].map((amount) => ({ text: payer(r), amount, date: '2026-03-01' }));
    const stream = await cardStream(uid, () => apply(formA, rows));
    assert.equal(pings(stream), 1);
    const data = stream.split('event: card_updated\ndata: ')[1].split('\n')[0];
    assert.deepEqual(Object.keys(JSON.parse(data)), ['ts']);
    assert.equal(pings(await cardStream(uid, () => patch(r, { field: 'sponsor_support', value: SUPPORT }))), 1);
    assert.equal(pings(await cardStream(uid, () => ok('POST', '/payments/recheck', { formId: formA }))), 0);

    const { id } = db.prepare('SELECT payment_id AS id FROM payment_allocations WHERE registration_id = ?').get(r.id);
    assert.equal(pings(await cardStream(uid, () => fails(404, 'POST', `/payments/${id}/assign`, { allocations: [{ registrationId: r.id }, { registrationId: 999999999 }] }))), 0);
    assert.equal(pings(await cardStream(uid, () => ok('POST', `/payments/${id}/ignore`, {}))), 1);
    const revertId = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND field = 'sponsor_support' ORDER BY id DESC").get(r.id).id;
    assert.equal(pings(await cardStream(uid, () => ok('POST', `/audit/${revertId}/revert`, {}))), 1);
  });

  test('karta dostane upozornění až po potvrzení transakce', async () => {
    const r = mkReg(formA, { sponsor_support: 'Ne' });
    const uid = `EDTX-${RUN}`;
    updateRegistrationField(r.id, 'nfc_uid', uid);
    const text = payer(person());
    await apply(formA, [{ text, amount: 1500, date: '2025-04-01' }]);
    const { id } = pending(await overview(formA), text);

    // Druhé spojení vidí jen potvrzená data.
    const other = new DatabaseSync(db.prepare('PRAGMA database_list').all().find((d) => d.name === 'main').file, { readOnly: true });
    const seen = [];
    let close = () => {};
    const res = {
      setHeader() {}, flushHeaders() {},
      write: (frame) => { if (frame.includes('card_updated')) seen.push(other.prepare('SELECT payment_status AS s FROM registrations WHERE id = ?').get(r.id)?.s); },
    };
    try {
      registerPublicCardSseClient(uid, { on: (event, fn) => { if (event === 'close') close = fn; } }, res);
      assignPayment(id, [{ registrationId: r.id }], 'test');
      assert.deepEqual(seen, [OVERPAID]);
      const change = async () => {
        await patch(r, { field: 'sponsor_support', value: SUPPORT });
        assert.equal(status(r), PAID);
        seen.length = 0;
        return db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND field = 'sponsor_support' AND action = 'update' ORDER BY id DESC").get(r.id).id;
      };
      revertAuditWithCatalogs(await change(), 'test');
      assert.deepEqual(seen, [OVERPAID]);
      rollbackAuditWithCatalogs(await change(), 'test');
      assert.deepEqual(seen, [OVERPAID]);
    } finally {
      close();
      other.close();
    }
  });

  test('UI: žádné formId=NaN a náhled se zapisuje do ročníku, ve kterém vznikl', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'payments.js'), 'utf8').replace(/\r\n/g, '\n');
    const fn = src.match(/function formIdParam\(\) \{[\s\S]*?\n\}/)[0];
    const param = (currentFormId) => vm.runInNewContext(`${fn}\nformIdParam()`, { adminState: { currentFormId } });
    for (const v of ['all', null, undefined, NaN, '', 0]) assert.equal(param(v), null);
    assert.equal(param(3), 3);
    assert.equal(param('3'), 3);
    assert.match(src, /body: \{ \.\.\.file, decisions: payload \}/);
    assert.doesNotMatch(fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'payments-assign.js'), 'utf8'), /currentFormId/);
  });
});
