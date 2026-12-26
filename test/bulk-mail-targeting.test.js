import test from 'node:test';
import assert from 'node:assert/strict';
import { insertRegistration, deleteRegistration, updateRegistrationField, db } from '../src/db.js';
import { assertRecipientCount } from '../src/domain/recipient-count.js';
import { buildMailTargets } from '../src/services/registrations-query.service.js';
import { adminState } from '../public/js/admin/core/index.js';
import { loadRegistrations } from '../public/js/admin/windows/registrations-grid.js';
import { toggleOnlySelectedFilter } from '../public/js/admin/windows/registrations-selection.js';
import { triggerBulkSend, sendTestEmailDirect, renderEmailPreview, updateEmailRecipientTargets } from '../public/js/admin/windows/email.js';
import { triggerLiveMailBulkSend, updateLiveMailRecipientTargets } from '../public/js/admin/windows/live-mail.js';
import { emailHistoryState } from '../public/js/admin/windows/email-history.js';

// #420: „Vyfiltrovaní“ = všechny odpovídající registrace přes všechny stránky, číslo na tlačítku = počet oslovených.
const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const WINDOWS = {
  'Pošta': { prefix: 'email', send: triggerBulkSend, update: updateEmailRecipientTargets, url: '/api/admin/email/send-bulk', needsEmail: true },
  'Pošta Live': { prefix: 'liveMail', send: triggerLiveMailBulkSend, update: updateLiveMailRecipientTargets, url: '/api/admin/live-mail/send-bulk', needsEmail: false },
};

/** Minimal DOM and a fake API over 120 registrations (every 10th without e-mail; filter/search q=x matches 1–80). */
function setup(t, { mode = 'filtered', respond } = {}) {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const make = (id) => ({
    id, value: '', textContent: '', innerHTML: '', checked: false, disabled: false, dataset: {}, style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, appendChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], focus() {}, remove() {},
  });
  const el = (id) => elements.get(id) || elements.set(id, make(id)).get(id);
  const env = { mode, el, calls: [], confirms: [], accept: true, sentIds: [], rows: Array.from({ length: 120 }, (_, i) => ({ id: i + 1, email: (i + 1) % 10 ? `u${i + 1}@test.local` : '' })) };
  globalThis.document = {
    body: make('body'), createElement: () => make('created'), getElementById: el, querySelectorAll: () => [],
    querySelector: (sel) => (/TargetMode/.test(sel) ? { value: env.mode } : null),
  };
  globalThis.window = {};
  globalThis.confirm = (text) => { env.confirms.push(text); return env.accept; };
  t.mock.method(globalThis, 'setTimeout', () => 0);

  globalThis.fetch = async (rawUrl, opts = {}) => {
    const url = new URL(String(rawUrl), 'http://test.local');
    const body = opts.body ? JSON.parse(opts.body) : null;
    env.calls.push({ path: url.pathname, query: url.searchParams, body });
    const custom = await respond?.(url, body, env);
    if (custom) return { ok: custom.status < 400, status: custom.status, json: async () => custom.body };
    const reply = (json, status = 200) => ({ ok: status < 400, status, json: async () => json });
    if (url.pathname === '/api/admin/registrations') {
      const matched = url.searchParams.get('q') ? env.rows.filter((r) => r.id <= 80) : env.rows;
      const size = Number(url.searchParams.get('pageSize'));
      return reply({
        rows: matched.slice(0, size), columns: ['email'], total: matched.length, grandTotal: env.rows.length, page: 1, pages: 1,
        mailTargets: {
          matchedIds: matched.map((r) => r.id), allIds: env.rows.map((r) => r.id),
          emailIds: env.rows.filter((r) => r.email).map((r) => r.id), nfcIds: [1, 2, 100],
        },
      });
    }
    if (url.pathname.endsWith('/send-bulk')) {
      const isMail = url.pathname.includes('/email/');
      const ids = body.recipientIds.filter((id) => env.rows.some((r) => r.id === id && (!isMail || r.email)))
        .filter((id) => !body.skipAlreadySent || !env.sentIds.includes(id));
      try { assertRecipientCount(body.expectedCount, ids.length); } catch (err) { return reply({ error: err.message, code: err.code, count: err.count }, err.status); }
      env.delivered = ids;
      return reply({ ok: true, sent: ids.length, total: ids.length, skipped: 0, simulated: true });
    }
    return reply({});
  };
  Object.assign(adminState, {
    currentUser: { permissions: { superadmin: true } }, currentFormId: 1, availableColumns: ['email'], selectedColumns: ['email'],
    currentPage: 1, currentPageSize: 50, columnFilters: {}, selectedRegistrationIds: new Set(), onlySelectedFilterActive: false, mailTargets: null,
  });
  t.after(() => {
    globalThis.fetch = realFetch;
    emailHistoryState.sentMap = { byTemplate: {}, bySubject: {} };
    for (const key of ['document', 'window', 'confirm']) delete globalThis[key];
  });
  env.posts = (path) => env.calls.filter((c) => c.path === path && c.body);
  env.count = (prefix) => Number(el(`${prefix}SendCountBadge`).textContent);
  return env;
}

for (const [name, w] of Object.entries(WINDOWS)) {
  test(`#420 ${name}: Vyfiltrovaní míří na všechny stránky a tlačítko ukazuje skutečný počet`, async (t) => {
    const env = setup(t);
    env.el('searchInput').value = 'x';
    await loadRegistrations();
    const expected = env.rows.filter((r) => r.id <= 80 && (!w.needsEmail || r.email)).map((r) => r.id);
    assert.equal(adminState.currentRegistrations.length, 50);
    assert.equal(env.count(w.prefix), expected.length);
    assert.equal(Number(env.el(`${w.prefix}TargetFilteredCount`).textContent), expected.length);
    assert.equal(env.el(`${w.prefix}SendBulkBtn`).textContent, '', 'text tlačítka se nepřepisuje celý (vnořené spany)');
    await w.send();
    assert.deepEqual(env.delivered, expected);
    assert.deepEqual(env.confirms, []);
    if (!w.needsEmail) assert.equal(env.el('liveMailNfcSummaryHint').textContent, '(z toho s NFC: 2)');
  });

  test(`#420 ${name}: Celá databáze ignoruje filtr, bez ročníku neposílá formId`, async (t) => {
    const env = setup(t, { mode: 'all' });
    adminState.currentFormId = 'all';
    env.el('searchInput').value = 'x';
    await loadRegistrations();
    assert.equal(env.count(w.prefix), w.needsEmail ? 108 : 120);
    env.calls.length = 0;
    await w.send();
    assert.equal(env.delivered.length, w.needsEmail ? 108 : 120);
    assert.equal(env.calls[0].query.get('formId'), null);
  });

  test(`#420 ${name}: „jen vybrané“ zužuje Vyfiltrované na výběr`, async (t) => {
    const env = setup(t);
    await loadRegistrations();
    adminState.selectedRegistrationIds = new Set([3, 100, 101]);
    toggleOnlySelectedFilter();
    const expected = w.needsEmail ? [3, 101] : [3, 100, 101];
    assert.equal(env.count(w.prefix), expected.length);
    await w.send();
    assert.deepEqual(env.delivered, expected);
  });

  test(`#420 ${name}: chyba, výpadek ani neúplný seznam nic neodešle`, async (t) => {
    let failure;
    const env = setup(t, { respond: (url) => (url.searchParams.get('pageSize') === '10000' ? failure() : null) });
    for (const mode of ['filtered', 'all']) {
      env.mode = mode;
      failure = () => null;
      await loadRegistrations();
      for (const fail of [
        () => { throw new Error('offline'); },
        () => ({ status: 500, body: { error: 'x' } }),
        () => ({ status: 200, body: { rows: env.rows.slice(0, 50), total: 120 } }),
        () => ({ status: 200, body: {} }),
      ]) {
        failure = fail;
        await w.send();
        assert.deepEqual(env.posts(w.url), []);
        assert.match(env.el(`${w.prefix}ProgressText`).textContent, /^Chyba/);
        assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, false);
      }
    }
  });

  test(`#420 ${name}: dvojklik pošle jeden požadavek, tlačítko je zamčené už při načítání příjemců`, async (t) => {
    const env = setup(t, { mode: 'all' });
    await loadRegistrations();
    const first = w.send();
    assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, true);
    await Promise.all([first, w.send()]);
    assert.equal(env.posts(w.url).length, 1);
    assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, false);
  });

  test(`#420 ${name}: jiný počet než na tlačítku se odešle až po potvrzení skutečného čísla`, async (t) => {
    const env = setup(t, { mode: 'all' });
    await loadRegistrations();
    const shown = env.count(w.prefix);
    env.rows.push({ id: 121, email: 'u121@test.local' });
    env.accept = false;
    await w.send();
    assert.equal(env.delivered, undefined);
    assert.match(env.confirms[0], new RegExp(`${shown + 1} příjemcům \\(tlačítko ukazovalo ${shown}\\)`));
    env.accept = true;
    await w.send();
    assert.equal(env.delivered.length, shown + 1);
  });

  test(`#420 ${name}: skrytý sloupec E-mail počet příjemců nemění`, async (t) => {
    const env = setup(t);
    await loadRegistrations();
    adminState.currentRegistrations = adminState.currentRegistrations.map(({ id }) => ({ id }));
    w.update();
    assert.equal(env.count(w.prefix), w.needsEmail ? 108 : 120);
    await w.send();
    assert.equal(env.delivered.length, w.needsEmail ? 108 : 120);
    assert.deepEqual(env.confirms, []);
  });

  test(`#420 ${name}: pozdní odpověď na starší hledání nepřepíše řádky ani počet`, async (t) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const env = setup(t, { respond: async (url) => { if (url.pathname.endsWith('/registrations') && !url.searchParams.get('q')) await gate; return null; } });
    const late = loadRegistrations();
    env.el('searchInput').value = 'x';
    await loadRegistrations();
    const shown = env.count(w.prefix);
    release();
    await late;
    assert.equal(shown, w.needsEmail ? 72 : 80);
    assert.equal(env.count(w.prefix), shown);
    assert.equal(adminState.lastTotalMatchedRows, 80);
  });

  test(`#420 ${name}: po neúspěšném načtení je počet neznámý a odeslání čeká na potvrzení`, async (t) => {
    let fail = false;
    const env = setup(t, { respond: () => (fail ? { status: 500, body: { error: 'x' } } : null) });
    await loadRegistrations();
    fail = true;
    env.el('searchInput').value = 'x';
    await loadRegistrations();
    assert.equal(env.el(`${w.prefix}SendCountBadge`).textContent, '?');
    assert.equal(env.el(`${w.prefix}TargetFilteredCount`).textContent, '?');
    fail = false;
    env.accept = false;
    await w.send();
    assert.equal(env.delivered, undefined);
    assert.match(env.confirms[0], /tlačítko ukazovalo \?/);
  });

  test(`#420 ${name}: ručně vybraní a změna obrazovky během odesílání`, async (t) => {
    const env = setup(t, { mode: 'selected' });
    await loadRegistrations();
    adminState.selectedRegistrationIds = new Set([1, 10, 119]);
    w.update();
    const expected = w.needsEmail ? [1, 119] : [1, 10, 119];
    assert.equal(env.count(w.prefix), expected.length);
    const sending = w.send();
    adminState.selectedRegistrationIds.clear();
    await sending;
    assert.deepEqual(env.delivered, expected);
  });
}

test('#420 Pošta: s vynecháním duplicit tlačítko ukazuje počet bez těch, kdo už zprávu dostali na kterékoli stránce', async (t) => {
  const env = setup(t);
  env.sentIds = [1, 2, 119];
  env.el('emailSubjectInput').value = 'Info';
  env.el('emailSkipAlreadySent').checked = true;
  emailHistoryState.sentMap = { byTemplate: {}, bySubject: { info: env.sentIds } };
  await loadRegistrations();
  assert.equal(env.count('email'), 105);
  assert.equal(env.el('emailSkippedCountHint').textContent, ' (3 již dostalo)');
  await triggerBulkSend();
  assert.equal(env.delivered.length, 105);
  assert.deepEqual(env.confirms, []);
});

test('#420 Pošta: dvojklik na test pošle jeden požadavek (oběma tlačítky)', async (t) => {
  const env = setup(t, { mode: 'single' });
  env.el('emailTestTargetInput').value = 'test@test.local';
  const first = sendTestEmailDirect();
  assert.equal(env.el('emailTestSendBtn').disabled, true);
  await Promise.all([first, sendTestEmailDirect(), triggerBulkSend()]);
  assert.equal(env.posts('/api/admin/email/test').length, 1);
  assert.equal(env.el('emailTestSendBtn').disabled, false);
});

test('#420 Pošta: náhled ukáže 0 Kč, skrytou částku jako pomlčku', async (t) => {
  let amount = 0;
  const env = setup(t, { respond: (url) => (url.pathname.endsWith('/preview') ? { status: 200, body: { ok: true, preview: { subject: 's', html: '', amount } } } : null) });
  await renderEmailPreview();
  assert.match(env.el('emailLivePreview').innerHTML, />0 Kč</);
  for (amount of [null, undefined, '']) {
    await renderEmailPreview();
    assert.match(env.el('emailLivePreview').innerHTML, />— Kč</);
  }
});

test('#420 server: cíle přes všechny stránky dle práv a odmítnutí jiného počtu příjemců', async (t) => {
  const api = (path, cookie, body) => fetch(`${BASE}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const login = async (email) => {
    const res = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }),
    });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const superCookie = await login('superadmin@test.local');
  const mark = `Cil${Date.now()}`;
  const ids = Array.from({ length: 7 }, (_, i) => insertRegistration({ first_name: mark, last_name: `T${i}`, email: i ? `${mark}${i}@test.local`.toLowerCase() : '' }));
  updateRegistrationField(ids[2], 'nfc_uid', `NFC${mark}`);
  const campaigns = [];
  t.after(() => {
    ids.forEach((id) => deleteRegistration(id));
    for (const [url, id] of campaigns) db.prepare(`DELETE FROM ${url} WHERE id = ?`).run(id);
  });

  const list = await (await api(`/api/admin/registrations?q=${mark}&pageSize=5&mailTargets=1`, superCookie)).json();
  assert.equal(list.rows.length, 5);
  assert.deepEqual(list.mailTargets.matchedIds.toSorted((a, b) => a - b), ids);
  assert.equal(list.mailTargets.allIds.length, list.grandTotal);
  assert.ok(!list.mailTargets.emailIds.includes(ids[0]) && ids.slice(1).every((id) => list.mailTargets.emailIds.includes(id)));
  assert.ok(list.mailTargets.nfcIds.includes(ids[2]) && !list.mailTargets.nfcIds.includes(ids[1]));
  assert.equal((await (await api(`/api/admin/registrations?q=${mark}`, superCookie)).json()).mailTargets, undefined);

  const pepik = await (await api('/api/admin/registrations?mailTargets=1', await login('pepik@test.local'))).json();
  assert.equal(pepik.mailTargets, undefined);
  // ADR-003: kdo má e-mail nebo NFC, vidí jen správce s příslušným právem.
  const keysFor = (perms) => Object.keys(buildMailTargets({ columns: [], ...perms }, [], 1));
  assert.deepEqual(keysFor({ canEmail: true }), ['matchedIds', 'allIds']);
  assert.deepEqual(keysFor({ canEmail: true, columns: ['email'] }), ['matchedIds', 'allIds', 'emailIds']);
  assert.deepEqual(keysFor({ canLiveMail: true, columns: ['email'] }), ['matchedIds', 'allIds', 'nfcIds']);

  for (const [url, real, table] of [['/api/admin/email/send-bulk', 6, 'email_campaigns'], ['/api/admin/live-mail/send-bulk', 7, 'live_mail_campaigns']]) {
    const total = () => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    const before = total();
    const payload = { recipientIds: ids, customSubject: mark, customBody: 'Test', skipAlreadySent: true };
    const refused = await api(url, superCookie, { ...payload, expectedCount: 5 });
    assert.equal(refused.status, 409);
    const { code, count } = await refused.json();
    assert.deepEqual([code, count, total()], ['RECIPIENT_COUNT_CHANGED', real, before]);
    const sent = await (await api(url, superCookie, { ...payload, expectedCount: real })).json();
    assert.equal(sent.sent, real);
    campaigns.push([table, sent.campaignId]);
    // Druhé odeslání s původním počtem: všichni už zprávu dostali, nic neodejde.
    const again = await (await api(url, superCookie, { ...payload, expectedCount: real })).json();
    assert.deepEqual([again.sent, again.skipped], [0, real]);
  }
});
