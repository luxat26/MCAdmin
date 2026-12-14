import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { db, createForm, deleteForm, deleteRegistration, getRegistration } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = Date.now();

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

// Letters-only random token (payer matching works on a-z tokens only).
function randWord(len = 9) {
  let s = '';
  for (let i = 0; i < len; i += 1) s += String.fromCharCode(97 + Math.floor(Math.random() * 26));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const ipA = Math.floor(Math.random() * 200) + 20;
const ipB = Math.floor(Math.random() * 200) + 20;
let ipCounter = 0;

let admin;
let formId;
let slug;
const createdRegs = [];

function api(method, path, body, cookie = admin) {
  return fetch(`${BASE}/api/admin/payments${path}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function xlsxBase64(rows, docNumber = `D${RUN}`) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Vypis');
  ws.addRow(['Datum účt.', 'Číslo dokladu', 'Text účetního zápisu', 'Částka (dokl.)', 'Měna']);
  for (const r of rows) ws.addRow([r.date || '2026-11-20', r.doc ?? docNumber, r.text, r.amount, r.currency || 'CZK']);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf).toString('base64');
}

async function filePayload(rows, opts = {}) {
  return { fileName: opts.fileName || `vypis-${RUN}.xlsx`, fileBase64: await xlsxBase64(rows, opts.doc), formId, decisions: opts.decisions };
}

const payerText = (r) => `Mission Camp, ${r.last} ${r.first}`;
const rowFor = (r, amount, extra = {}) => ({ text: payerText(r), amount, ...extra });

async function mkReg(price, extra = {}) {
  ipCounter += 1;
  const person = { first: randWord(6), last: randWord(9) };
  const res = await fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.${ipA}.${ipB}.${ipCounter}` },
    body: JSON.stringify({
      slug, gdpr_consent: true, first_name: person.first, last_name: person.last,
      email: `pay.${RUN}.${ipCounter}@test.local`, ticket_type: 'Standard', ...extra,
    }),
  });
  assert.equal(res.status, 200, `register failed: ${await res.clone().text()}`);
  const { internalId } = await res.json();
  createdRegs.push(internalId);
  await patchReg(internalId, 'total_price', String(price));
  return { ...person, id: internalId, price };
}

async function patchReg(id, field, value) {
  const res = await fetch(`${BASE}/api/admin/registrations/${id}`, {
    method: 'PATCH',
    headers: { Cookie: admin, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ field, value }),
  });
  assert.equal(res.status, 200, `PATCH ${field} failed: ${await res.clone().text()}`);
  return res.json();
}

const reg = (id) => getRegistration(id);
const status = (id) => reg(id).payment_status;

async function previewOk(rows, opts) {
  const res = await api('POST', '/preview', await filePayload(rows, opts));
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}
async function applyOk(rows, opts) {
  const res = await api('POST', '/apply', await filePayload(rows, opts));
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}
async function overview() {
  const res = await api('GET', `/overview?formId=${formId}`);
  assert.equal(res.status, 200);
  return res.json();
}
const rowByText = (preview, text) => preview.rows.find((r) => r.text === text);

describe('payments API (#189)', () => {
  before(async () => {
    admin = await devLogin('superadmin@test.local');
    slug = `payments-${RUN}`;
    formId = createForm({ slug, title: `Platby ${RUN}` });
  });

  after(() => {
    try {
      const ids = createdRegs.length ? createdRegs.join(',') : '0';
      db.prepare(`DELETE FROM payment_allocations WHERE registration_id IN (${ids})`).run();
      const imports = db.prepare('SELECT id FROM payment_imports WHERE form_id = ?').all(formId).map((r) => r.id);
      for (const id of imports) {
        db.prepare('DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE import_id = ?)').run(id);
        db.prepare('DELETE FROM payments WHERE import_id = ?').run(id);
        db.prepare('DELETE FROM payment_imports WHERE id = ?').run(id);
      }
      for (const id of createdRegs) {
        deleteRegistration(id);
        db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
      }
    } finally {
      deleteForm(formId);
    }
  });

  test('1. oprávnění: bez canPayments 403, superadmin 200', async () => {
    const pepik = await devLogin('pepik@test.local');
    const denied = await api('GET', '/overview', undefined, pepik);
    assert.equal(denied.status, 403);
    const deniedPost = await api('POST', '/recheck', {}, pepik);
    assert.equal(deniedPost.status, 403);
    const ok = await api('GET', '/overview');
    assert.equal(ok.status, 200);
    const body = await ok.json();
    for (const k of ['asOf', 'dueDays', 'underpaid', 'overpaid', 'overdue', 'unmatched', 'manualWarnings', 'imports']) {
      assert.ok(k in body, `overview.${k} chybí`);
    }
  });

  describe('hlavní scénář (soubor 1)', () => {
    const P = {};
    let file1;
    let importId1;

    before(async () => {
      P.exact = await mkReg(1000);
      P.under = await mkReg(1000);
      P.over = await mkReg(1000);
      P.sponsor = await mkReg(1000, { sponsor_support: 'Ano, 1-2 lidem' });
      P.small = await mkReg(1000);
      P.parent = await mkReg(1000);
      P.eur = await mkReg(1000);
      P.unmatchedName = { first: randWord(6), last: randWord(10) };
      P.sponsorOk = P.sponsor;
      file1 = [
        rowFor(P.exact, 1000),
        rowFor(P.under, 600),
        rowFor(P.over, 1300),
        rowFor(P.sponsor, 1300),
        rowFor(P.small, 1005),
        { text: `Mission Camp, ${P.parent.last} ${randWord(6)}`, amount: 1000 },
        rowFor(P.unmatchedName, 321),
        rowFor(P.eur, 40, { currency: 'EUR' }),
      ];
      P.candidateText = file1[5].text;
    });

    test('2. preview nic nezapíše a vrací správné stavy', async () => {
      const before1 = await overview();
      const statusesBefore = [P.exact, P.under, P.over].map((p) => status(p.id));
      const noteBefore = reg(P.under.id).internal_note;
      const pv = await previewOk(file1);
      assert.equal(rowByText(pv, payerText(P.exact)).status, 'auto');
      assert.equal(rowByText(pv, payerText(P.under)).status, 'auto');
      const cand = rowByText(pv, P.candidateText);
      assert.equal(cand.status, 'candidates');
      assert.ok(cand.candidates.some((c) => c.id === P.parent.id), 'rodič má být mezi kandidáty');
      assert.equal(rowByText(pv, payerText(P.unmatchedName)).status, 'unmatched');
      assert.equal(rowByText(pv, payerText(P.eur)).status, 'currency');
      assert.ok(pv.changes.some((c) => c.registrationId === P.exact.id && c.newStatus === 'Zaplaceno'));

      const after1 = await overview();
      assert.equal(after1.imports.length, before1.imports.length);
      assert.equal(after1.unmatched.length, before1.unmatched.length);
      assert.deepEqual([P.exact, P.under, P.over].map((p) => status(p.id)), statusesBefore);
      assert.equal(reg(P.under.id).internal_note, noteBefore);
    });

    test('3. apply: Zaplaceno / Nedoplatek / Přeplatek / sponzor / 5 Kč', async () => {
      const out = await applyOk(file1);
      importId1 = out.importId;
      assert.ok(importId1 > 0);
      assert.equal(status(P.exact.id), 'Zaplaceno');
      assert.equal(reg(P.exact.id).payment_status_auto, 1);
      assert.equal(status(P.under.id), 'Nedoplatek');
      const note = reg(P.under.id).internal_note || '';
      assert.ok(note.includes('[Platby'), `poznámka: ${note}`);
      assert.ok(note.includes('nedoplatek'), `poznámka: ${note}`);
      assert.equal(status(P.over.id), 'Přeplatek');
      assert.equal(status(P.sponsor.id), 'Zaplaceno');
      assert.equal(status(P.small.id), 'Zaplaceno');
      // candidates/unmatched/currency řádky zůstávají v overview.unmatched
      const ov = await overview();
      assert.ok(ov.unmatched.some((u) => u.text === P.candidateText));
      assert.ok(ov.unmatched.some((u) => u.text === payerText(P.unmatchedName)));
      assert.ok(ov.underpaid.some((u) => u.id === P.under.id && u.paid === 600));
      assert.ok(ov.overpaid.some((u) => u.id === P.over.id));
      assert.equal(status(P.parent.id) === 'Zaplaceno', false);
    });

    test('4a. opětovný upload téhož souboru: already_imported, nic se nepočítá dvakrát', async () => {
      const pv = await previewOk(file1);
      assert.equal(pv.totals.alreadyImported, file1.length);
      assert.ok(pv.rows.every((r) => r.status === 'already_imported'));
      const res = await api('POST', '/apply', await filePayload(file1));
      assert.equal(res.status, 400);
      const ov = await overview();
      assert.ok(ov.underpaid.some((u) => u.id === P.under.id && u.paid === 600));
      assert.equal(status(P.under.id), 'Nedoplatek');
    });

    test('5. stejné jméno + částka v jiném souboru: duplicate, nealokuje se', async () => {
      const rows = [rowFor(P.exact, 1000, { date: '2026-11-25', doc: `X${RUN}` })];
      const pv = await previewOk(rows, { doc: `X${RUN}` });
      assert.equal(pv.rows[0].status, 'duplicate');
      assert.deepEqual(pv.rows[0].registrationIds, []);
      const out = await applyOk(rows, { doc: `X${RUN}`, fileName: `dup-${RUN}.xlsx` });
      assert.ok(out.importId);
      const ov = await overview();
      const dup = ov.unmatched.find((u) => u.text === payerText(P.exact));
      assert.ok(dup, 'duplicate platba má být v unmatched');
      assert.equal(dup.state, 'duplicate');
      assert.equal(status(P.exact.id), 'Zaplaceno');
    });

    test('10. recheck vrací overview, revert vrátí Čeká na platbu', async () => {
      const re = await api('POST', '/recheck', { formId });
      assert.equal(re.status, 200);
      const reBody = await re.json();
      assert.ok(Array.isArray(reBody.underpaid) && Array.isArray(reBody.imports));
      assert.equal(status(P.exact.id), 'Zaplaceno');

      const rev = await api('POST', `/imports/${importId1}/revert`, {});
      assert.equal(rev.status, 200, await rev.clone().text());
      assert.equal(status(P.exact.id), 'Čeká na platbu');
      assert.equal(status(P.under.id), 'Čeká na platbu');
      const allocs = db.prepare('SELECT COUNT(*) AS c FROM payment_allocations WHERE registration_id = ?').get(P.exact.id).c;
      assert.equal(allocs, 0);
      const ov = await overview();
      assert.ok(!ov.underpaid.some((u) => u.id === P.under.id));
      const again = await api('POST', `/imports/${importId1}/revert`, {});
      assert.equal(again.status, 400);
    });
  });

  test('4b. dva stejné řádky v jednom souboru se započítají oba', async () => {
    const g = await mkReg(1000);
    const rows = [rowFor(g, 500), rowFor(g, 500)];
    const pv = await previewOk(rows);
    assert.deepEqual(pv.rows.map((r) => r.status), ['auto', 'auto']);
    assert.notEqual(pv.rows[0].fingerprint, pv.rows[1].fingerprint);
    await applyOk(rows, { fileName: `twin-${RUN}.xlsx` });
    assert.equal(status(g.id), 'Zaplaceno');
    const ov = await overview();
    assert.ok(!ov.underpaid.some((u) => u.id === g.id));
  });

  test('6 + 7. rozhodnutí v /apply (pár se splitem, ignore) a alias', async () => {
    const h = await mkReg(600);
    const i = await mkReg(600);
    const payer = { first: randWord(6), last: randWord(10) };
    const ignored = { first: randWord(6), last: randWord(10) };
    const left = { first: randWord(6), last: randWord(10) };
    const rows = [rowFor(payer, 1200), rowFor(ignored, 77), rowFor(left, 55)];
    const pv = await previewOk(rows);
    assert.equal(pv.rows[0].status, 'unmatched');
    const decisions = [
      { fingerprint: pv.rows[0].fingerprint, action: 'assign', allocations: [{ registrationId: h.id }, { registrationId: i.id }] },
      { fingerprint: pv.rows[1].fingerprint, action: 'ignore' },
    ];
    await applyOk(rows, { decisions, fileName: `dec-${RUN}.xlsx` });

    assert.equal(status(h.id), 'Zaplaceno');
    assert.equal(status(i.id), 'Zaplaceno');
    const split = db.prepare('SELECT amount FROM payment_allocations WHERE registration_id IN (?, ?) ORDER BY registration_id').all(h.id, i.id);
    assert.deepEqual(split.map((s) => s.amount), [600, 600]);

    const ov = await overview();
    assert.ok(!ov.unmatched.some((u) => u.text === payerText(ignored)), 'ignorovaná platba nesmí být v unmatched');
    assert.ok(!ov.unmatched.some((u) => u.text === payerText(payer)), 'přiřazená platba nesmí být v unmatched');
    assert.ok(ov.unmatched.some((u) => u.text === payerText(left)), 'neřešená platba zůstává');

    // 7. alias: nový soubor se stejným textem plátce (jiná částka, aby nešlo o duplicate)
    const rows2 = [rowFor(payer, 300, { date: '2026-11-27' })];
    const pv2 = await previewOk(rows2, { doc: `A${RUN}` });
    assert.equal(pv2.rows[0].status, 'alias');
    assert.deepEqual([...pv2.rows[0].registrationIds].sort((a, b) => a - b), [h.id, i.id].sort((a, b) => a - b));
  });

  test('8. ruční stav Zaplaceno se nepřepisuje, vrací se varování', async () => {
    const m = await mkReg(1000);
    await patchReg(m.id, 'payment_status', 'Zaplaceno');
    assert.equal(reg(m.id).payment_status_auto, 0);
    const out = await applyOk([rowFor(m, 600)], { fileName: `manual-${RUN}.xlsx` });
    assert.equal(status(m.id), 'Zaplaceno');
    assert.ok(out.changes.some((c) => c.registrationId === m.id && c.manualLocked === true), 'changes má manualLocked');
    assert.ok(out.warnings.some((w) => w.registrationId === m.id), 'odpověď má varování');
    const ov = await overview();
    assert.ok(ov.manualWarnings.some((w) => w.id === m.id), 'overview.manualWarnings');
  });

  test('9. změna total_price u auto spravované zaplacené registrace -> Nedoplatek', async () => {
    const n = await mkReg(1000);
    await applyOk([rowFor(n, 1000)], { fileName: `price-${RUN}.xlsx` });
    assert.equal(status(n.id), 'Zaplaceno');
    await patchReg(n.id, 'total_price', '1500');
    assert.equal(status(n.id), 'Nedoplatek');
  });

  test('11. nastavení: PUT /settings ukládá a validuje', async () => {
    const orig = await (await api('GET', '/settings')).json();
    try {
      const put = await api('PUT', '/settings', { dueDays: 21 });
      assert.equal(put.status, 200, await put.clone().text());
      assert.equal((await (await api('GET', '/settings')).json()).dueDays, 21);
      assert.equal((await overview()).dueDays, 21);
      for (const bad of [0, 'abc']) {
        const res = await api('PUT', '/settings', { dueDays: bad });
        assert.equal(res.status, 400, `dueDays=${bad}`);
        const body = await res.json();
        assert.ok(body.error);
      }
      assert.equal((await (await api('GET', '/settings')).json()).dueDays, 21);
    } finally {
      await api('PUT', '/settings', { dueDays: orig.dueDays });
    }
  });

  test('12. overview.overdue: neplatič starší než dueDays', async () => {
    const old = await mkReg(1000);
    const fresh = await mkReg(1000);
    const oldDate = new Date(Date.now() - 60 * 86400000).toISOString().replace('T', ' ').slice(0, 19);
    db.prepare('UPDATE registrations SET created_at = ? WHERE id = ?').run(oldDate, old.id);
    const ov = await overview();
    assert.ok(ov.overdue.some((o) => o.id === old.id), 'stará nezaplacená registrace je po splatnosti');
    assert.ok(!ov.overdue.some((o) => o.id === fresh.id), 'čerstvá registrace není po splatnosti');
  });

  test('13. POST /recheck s formId nepřepočítá registraci jiného ročníku', async () => {
    const otherSlug = `payments-other-${RUN}`;
    const otherFormId = createForm({ slug: otherSlug, title: `Platby Jiný ${RUN}` });
    let otherRegId = null;
    try {
      ipCounter += 1;
      const regRes = await fetch(`${BASE}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.${ipA}.${ipB}.${ipCounter}` },
        body: JSON.stringify({
          slug: otherSlug, gdpr_consent: true, first_name: 'Jiny', last_name: 'Rocnik',
          email: `pay.other.${RUN}@test.local`, ticket_type: 'Standard',
        }),
      });
      assert.equal(regRes.status, 200);
      otherRegId = (await regRes.json()).internalId;
      await patchReg(otherRegId, 'total_price', '1000');
      db.prepare("UPDATE registrations SET payment_status = 'Zaplaceno', payment_status_auto = 1 WHERE id = ?").run(otherRegId);

      const recheckRes = await api('POST', '/recheck', { formId });
      assert.equal(recheckRes.status, 200);
      assert.equal(status(otherRegId), 'Zaplaceno', 'registrace jiného ročníku nesmí být přepočítána');
    } finally {
      if (otherRegId) {
        try { deleteRegistration(otherRegId); } catch {}
        try { db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(otherRegId); } catch {}
      }
      try { deleteForm(otherFormId); } catch {}
    }
  });

  test('14. assignPayment a ignorePayment: atomický rollback při chybě a obnova stavu', async () => {
    const regItem = await mkReg(1000);
    const imp = await applyOk([rowFor(regItem, 1000)], { doc: `TX${RUN}`, fileName: `tx-${RUN}.xlsx` });
    const paymentRow = db.prepare('SELECT id, state FROM payments WHERE import_id = ?').get(imp.importId);
    assert.ok(paymentRow?.id);
    assert.equal(status(regItem.id), 'Zaplaceno');

    // Chybná alokace musí vrátit celou tx() zpět včetně deleteAllocationsByPayment
    const badAssign = await api('POST', `/${paymentRow.id}/assign`, { allocations: [{ registrationId: 999999999 }] });
    assert.equal(badAssign.status, 404);
    assert.equal(status(regItem.id), 'Zaplaceno');
    assert.equal(db.prepare('SELECT state FROM payments WHERE id = ?').get(paymentRow.id).state, 'matched');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM payment_allocations WHERE payment_id = ?').get(paymentRow.id).c, 1);

    // ignorePayment v jedné tx() smaže alokaci a přepočte stav registrace
    const ign = await api('POST', `/${paymentRow.id}/ignore`, {});
    assert.equal(ign.status, 200);
    assert.equal(db.prepare('SELECT state FROM payments WHERE id = ?').get(paymentRow.id).state, 'ignored');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM payment_allocations WHERE payment_id = ?').get(paymentRow.id).c, 0);
    assert.equal(status(regItem.id), 'Čeká na platbu');

    // Opětovné assignPayment v jedné tx() obnoví alokaci i stav registrace
    const reAssign = await api('POST', `/${paymentRow.id}/assign`, { allocations: [{ registrationId: regItem.id }] });
    assert.equal(reAssign.status, 200);
    assert.equal(db.prepare('SELECT state FROM payments WHERE id = ?').get(paymentRow.id).state, 'matched');
    assert.equal(status(regItem.id), 'Zaplaceno');
  });
});
