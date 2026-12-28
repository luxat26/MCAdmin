import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { insertRegistration, deleteRegistration, updateRegistrationField, db } from '../src/db.js';
import { assertRecipientCount, assertSimulationState } from '../src/domain/recipient-count.js';
import { buildMailTargets } from '../src/services/registrations-query.service.js';
import { adminState } from '../public/js/admin/core/index.js';
import { loadRegistrations } from '../public/js/admin/windows/registrations-grid.js';
import { toggleOnlySelectedFilter } from '../public/js/admin/windows/registrations-selection.js';
import { loadEmailModule, triggerBulkSend, sendTestEmailDirect, renderEmailPreview, onEmailTemplateSelect, updateEmailRecipientTargets } from '../public/js/admin/windows/email.js';
import { loadLiveMailTemplates, triggerLiveMailBulkSend, updateLiveMailRecipientTargets, onLiveMailTemplateSelect } from '../public/js/admin/windows/live-mail.js';
import { emailHistoryState } from '../public/js/admin/windows/email-history.js';
import { liveMailHistoryState } from '../public/js/admin/windows/live-mail-history.js';
import { closeModal, showDesktop } from '../public/js/admin/core/window-manager.js';
import { answerBulkSend } from '../public/js/admin/windows/bulk-send-confirm.js';
import { autoAnswerBulkSend } from './helpers/bulk-send-dialog.js';

// #420: „Vyfiltrovaní“ = všechny odpovídající registrace přes všechny stránky, číslo na tlačítku = počet oslovených.
const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const WINDOWS = {
  'Pošta': { prefix: 'email', send: triggerBulkSend, update: updateEmailRecipientTargets, url: '/api/admin/email/send-bulk', needsEmail: true, choose: onEmailTemplateSelect },
  'Pošta Live': { prefix: 'liveMail', send: triggerLiveMailBulkSend, update: updateLiveMailRecipientTargets, url: '/api/admin/live-mail/send-bulk', needsEmail: false, choose: onLiveMailTemplateSelect },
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
  const env = { mode, el, calls: [], accept: true, simulated: true, sentIds: [], rows: Array.from({ length: 120 }, (_, i) => ({ id: i + 1, email: (i + 1) % 10 ? `u${i + 1}@test.local` : '' })) };
  globalThis.document = {
    body: make('body'), createElement: () => make('created'), getElementById: el, querySelectorAll: () => [],
    querySelector: (sel) => (/TargetMode/.test(sel) ? { value: env.mode } : null),
  };
  globalThis.window = {};
  const timers = new Map();
  let nextTimerId = 1;
  env.timers = timers;
  env.flushTimers = () => {
    for (const [id, fn] of [...timers.entries()]) {
      timers.delete(id);
      fn();
    }
  };
  env.dialogs = autoAnswerBulkSend(el, () => env.accept);
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    if (ms > 0) {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    }
    return 0;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => { timers.delete(id); });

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
      try { assertRecipientCount(body.expectedCount, ids.length); if (isMail) assertSimulationState(body.expectedSimulated, env.simulated, ids.length); } catch (err) { return reply({ error: err.message, code: err.code, count: err.count, simulated: isMail ? env.simulated : undefined }, err.status); }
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
    for (const state of [emailHistoryState, liveMailHistoryState]) state.sentMap = { byTemplate: {}, bySubject: {} };
    for (const key of ['document', 'window']) delete globalThis[key];
  });
  env.posts = (path) => env.calls.filter((c) => c.path === path && c.body);
  env.sends = (path) => env.posts(path).filter((c) => c.body.expectedCount !== -1); // -1 = jen dotaz na počet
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
    assert.deepEqual(env.dialogs.map((d) => d.count), [expected.length]);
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
        () => { throw new TypeError('Failed to fetch'); },
        () => ({ status: 500, body: { error: 'x' } }),
        () => ({ status: 200, body: { rows: env.rows.slice(0, 50), total: 120 } }),
        () => ({ status: 200, body: {} }),
      ]) {
        failure = fail;
        await w.send();
        assert.deepEqual(env.posts(w.url), []);
        assert.match(env.el(`${w.prefix}ProgressText`).textContent, /^Chyba: .*Nic nebylo odesláno\.$/);
        assert.doesNotMatch(env.el(`${w.prefix}ProgressText`).textContent, /Failed/);
        assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, false);
      }
    }
  });

  test(`#420 ${name}: ztracená odpověď na odeslání netvrdí, že nic neodešlo`, async (t) => {
    const env = setup(t, { respond: (url, body) => { if (url.pathname.endsWith('/send-bulk') && body.expectedCount !== -1) throw new TypeError('Failed to fetch'); return null; } });
    await loadRegistrations();
    await w.send();
    assert.equal(env.el(`${w.prefix}ProgressText`).textContent, 'Chyba: Server neodpověděl. Zda se zpráva odeslala, ověřte v Historii.');
  });

  test(`#420 ${name}: šablona vyplní předmět i text a po úpravě předmětu se duplicity dál hledají podle ní`, async (t) => {
    const templates = [{ id: 1, key: 'a', name: 'A', subject: 'SA', body: 'BA' }, { id: 2, key: 'zmena', name: 'B', subject: 'SB', body: 'BB' }];
    const history = w.needsEmail ? emailHistoryState : liveMailHistoryState;
    const env = setup(t, { respond: (url) => (url.pathname.endsWith('/templates') ? { status: 200, body: { templates } } : null) });
    await (w.needsEmail ? loadEmailModule() : loadLiveMailTemplates());
    await loadRegistrations();
    const all = env.count(w.prefix);
    history.sentMap = { byTemplate: { zmena: [1, 2, 3] }, bySubject: {} };
    env.el(`${w.prefix}SkipAlreadySent`).checked = true;
    env.el(`${w.prefix}TemplateSelect`).value = '2';
    w.choose('2');
    assert.deepEqual([env.el(`${w.prefix}SubjectInput`).value, env.el(`${w.prefix}BodyInput`).value], ['SB', 'BB']);
    assert.equal(env.count(w.prefix), all - 3);
    env.el(`${w.prefix}SubjectInput`).value = 'Upravený předmět';
    w.update();
    assert.equal(env.count(w.prefix), all - 3);
    assert.equal(env.el(`${w.prefix}SkippedCountHint`).textContent, ' (3 již dostalo)');
  });

  test(`#420 ${name}: dvojklik pošle jeden požadavek, tlačítko je zamčené už při načítání příjemců`, async (t) => {
    const env = setup(t, { mode: 'all' });
    await loadRegistrations();
    const first = w.send();
    assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, true);
    await Promise.all([first, w.send()]);
    assert.equal(env.sends(w.url).length, 1);
    assert.equal(env.dialogs.length, 1);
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
    assert.deepEqual(env.sends(w.url), []);
    env.accept = true;
    await w.send();
    assert.equal(env.delivered.length, shown + 1);
    assert.deepEqual(env.dialogs.map((d) => d.count), [shown + 1, shown + 1], 'jeden dialog na odeslání, se skutečným počtem');
  });

  test(`#420 ${name}: skrytý sloupec E-mail počet příjemců nemění`, async (t) => {
    const env = setup(t);
    await loadRegistrations();
    adminState.currentRegistrations = adminState.currentRegistrations.map(({ id }) => ({ id }));
    w.update();
    assert.equal(env.count(w.prefix), w.needsEmail ? 108 : 120);
    await w.send();
    assert.equal(env.delivered.length, w.needsEmail ? 108 : 120);
    assert.equal(env.dialogs.length, 1);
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
    assert.equal(env.dialogs[0].count, w.needsEmail ? 72 : 80);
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

  test(`#525 ${name}: bez potvrzení nic neodejde v žádném režimu, ať se dialog zavře jakkoli`, async (t) => {
    const closings = { 'Zrušit': () => answerBulkSend(false), 'křížek, Escape a Zpět': () => closeModal('bulkSendConfirmBackdrop'), 'Plocha': showDesktop };
    const env = setup(t);
    adminState.selectedRegistrationIds = new Set([1, 2]);
    await loadRegistrations();
    for (const mode of ['selected', 'filtered', 'all']) {
      Object.assign(env, { mode, delivered: undefined });
      env.calls.length = 0;
      for (const [how, close] of Object.entries(closings)) {
        const opened = env.dialogs.length;
        env.accept = null;
        const sending = w.send();
        for (let i = 0; i < 100 && env.dialogs.length === opened; i++) await Promise.resolve();
        assert.equal(env.dialogs.length, opened + 1, how);
        assert.deepEqual(env.sends(w.url), []);
        assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, true);
        close();
        await sending;
        assert.deepEqual(env.sends(w.url), [], how);
        assert.equal(env.delivered, undefined);
        assert.equal(env.el(`${w.prefix}SendBulkBtn`).disabled, false, `${how}: tlačítko se odemkne`);
      }
      env.accept = true;
      await w.send();
      assert.equal(env.sends(w.url).length, 1);
      assert.equal(env.dialogs.at(-1).count, env.delivered.length);
    }
  });

  test(`#525 ${name}: druhý dialog jen když se počet změní až po potvrzení; dvojklik na Odeslat ho nepotvrdí`, async (t) => {
    const env = setup(t, { mode: 'selected' });
    adminState.selectedRegistrationIds = new Set([1, 2, 3]);
    await loadRegistrations();
    env.accept = null;
    const sending = w.send();
    for (let i = 0; i < 100 && !env.dialogs.length; i++) await Promise.resolve();
    env.rows = env.rows.filter((r) => r.id !== 2);
    answerBulkSend(true, { detail: 2 });
    assert.equal(env.sends(w.url).length, 0, 'event.detail > 1 se ignoruje');
    answerBulkSend(true);
    answerBulkSend(true);
    for (let i = 0; i < 100 && env.dialogs.length < 2; i++) await Promise.resolve();
    assert.deepEqual(env.dialogs.map((d) => d.count), [3, 2]);
    assert.equal(env.el('bulkSendConfirmSend').disabled, true, 'tlačítko Odeslat je u 2. dialogu dočasně zamčené');
    answerBulkSend(true);
    answerBulkSend(true, { detail: 2 });
    assert.equal(env.delivered, undefined, 'okamžité potvrzení 2. dialogu je blokováno');
    env.flushTimers();
    assert.equal(env.el('bulkSendConfirmSend').disabled, false);
    answerBulkSend(true);
    await sending;
    assert.deepEqual(env.delivered, [1, 3]);
    assert.equal(env.sends(w.url).length, 2);
  });

  test(`#525 ${name}: dialog ukáže okno, předmět a simulaci podle odpovědi serveru`, async (t) => {
    const env = setup(t, { mode: 'all' });
    await loadRegistrations();
    env.el(`${w.prefix}SubjectInput`).value = '<b>Info</b>';
    await w.send();
    assert.deepEqual(env.dialogs, [{ title: `Hromadné odeslání – ${name}`, count: w.needsEmail ? 108 : 120, template: '', subject: '<b>Info</b>', badge: w.needsEmail ? '🧪 Simulace' : '' }]);
    env.dialogs.length = 0;
    env.el(`${w.prefix}SubjectInput`).value = '';
    await w.send();
    assert.equal(env.dialogs[0].subject, 'Zpráva z MC 2026', 'prázdný předmět ukáže výchozí předmět serveru');
  });

  test(`#525 ${name}: výpadek při zjišťování počtu hlásí, že nic neodešlo, a nikoho neosloví`, async (t) => {
    const env = setup(t, { respond: (url) => { if (url.pathname.endsWith('/send-bulk')) throw new TypeError('Failed to fetch'); return null; } });
    await loadRegistrations();
    await w.send();
    assert.deepEqual(env.dialogs, []);
    assert.equal(env.el(`${w.prefix}ProgressText`).textContent, 'Chyba: Server není dostupný. Nic nebylo odesláno.');
  });
}

test('#525 Pošta: simulace přepnutá mezi dialogem a potvrzením nic neodešle a dialog se ukáže znovu', async (t) => {
  const env = setup(t, { mode: 'all' });
  await loadRegistrations();
  for (const before of [true, false]) {
    Object.assign(env, { simulated: before, delivered: undefined, accept: null });
    env.calls.length = 0;
    env.dialogs.length = 0;
    const waitForDialog = async (n) => { for (let i = 0; i < 100 && env.dialogs.length < n; i++) await Promise.resolve(); };
    const sending = triggerBulkSend();
    await waitForDialog(1);
    env.simulated = !before;
    answerBulkSend(true);
    await waitForDialog(2);
    const badges = before ? ['🧪 Simulace', '📤 Ostré odeslání'] : ['📤 Ostré odeslání', '🧪 Simulace'];
    assert.deepEqual(env.dialogs.map((d) => [d.count, d.badge]), badges.map((badge) => [108, badge]));
    assert.equal(env.el('bulkSendConfirmSend').disabled, true);
    answerBulkSend(true);
    assert.equal(env.delivered, undefined);
    env.flushTimers();
    assert.equal(env.el('bulkSendConfirmSend').disabled, false);
    answerBulkSend(true);
    await sending;
    assert.equal(env.delivered.length, 108);
    assert.deepEqual(env.sends('/api/admin/email/send-bulk').map((c) => c.body.expectedSimulated), [before, !before]);
  }
});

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
  assert.deepEqual(env.dialogs.map((d) => d.count), [105]);
});

test('#420 Pošta: dvojklik na test pošle jeden požadavek (oběma tlačítky)', async (t) => {
  const env = setup(t, { mode: 'single' });
  env.el('emailTestTargetInput').value = 'test@test.local';
  const first = sendTestEmailDirect();
  assert.equal(env.el('emailTestSendBtn').disabled, true);
  await Promise.all([first, sendTestEmailDirect(), triggerBulkSend()]);
  assert.equal(env.posts('/api/admin/email/test').length, 1);
  assert.deepEqual(env.dialogs, [], 'zkušební e-mail se nepotvrzuje');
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
    const { code, count, simulated } = await refused.json();
    assert.deepEqual([code, count, total()], ['RECIPIENT_COUNT_CHANGED', real, before]);
    assert.equal(simulated, url.includes('live-mail') ? undefined : true);
    const asked = await api(url, superCookie, { ...payload, expectedCount: -1 });
    assert.deepEqual([asked.status, (await asked.json()).count, total()], [409, real, before], 'dotaz na počet nic neodešle');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM service_logs WHERE path LIKE ? AND status_code = 409').get(`${url}%`).n, 0, 'dotaz na počet nezapisuje do servisního logu');
    const sent = await (await api(url, superCookie, { ...payload, expectedCount: real })).json();
    assert.equal(sent.sent, real);
    campaigns.push([table, sent.campaignId]);
    // Druhé odeslání s původním počtem: všichni už zprávu dostali, nic neodejde ani do auditu.
    const auditAction = url.includes('live-mail') ? 'live_mail_bulk' : 'email_bulk';
    const auditBefore = db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(auditAction).n;
    const again = await (await api(url, superCookie, { ...payload, expectedCount: real })).json();
    assert.deepEqual([again.sent, again.skipped], [0, real]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(auditAction).n, auditBefore, '0 příjemců nesmí zapsat prázdný audit');
    const twice = await (await api(url, superCookie, { ...payload, recipientIds: [ids[1], ids[1], String(ids[1])], customSubject: `${mark} dvakrát`, expectedCount: 1 })).json();
    assert.equal(twice.sent, 1, 'opakované ID se osloví jednou');
    campaigns.push([table, twice.campaignId]);
  }

  // ADR-003: správce bez práva na sloupec nesmí hádat jeho hodnotu přes předmět zprávy, kterou poslal někdo jiný.
  const limited = `cil-${Date.now()}@test.local`;
  db.prepare(`INSERT INTO users (email, name, role, status, columns, can_email, can_live_mail, access_admin, is_test, created_at)
    VALUES (?, 'T', 'admin', 'active', '["first_name","email"]', 1, 1, 1, 1, datetime('now'))`).run(limited);
  t.after(() => db.prepare('DELETE FROM users WHERE email = ?').run(limited));
  const limitedCookie = await login(limited);
  const target = ids[3];
  updateRegistrationField(target, 'city', 'Brno');
  for (const [url, table] of [['/api/admin/email/send-bulk', 'email_campaigns'], ['/api/admin/live-mail/send-bulk', 'live_mail_campaigns']]) {
    const send = async (cookie, customSubject, extra = {}) => {
      const res = await api(url, cookie, { recipientIds: [target], customSubject, customBody: 'x', skipAlreadySent: true, ...extra });
      const data = await res.json();
      if (data.campaignId) campaigns.push([table, data.campaignId]);
      return { status: res.status, code: data.code, count: data.count, total: data.total, sent: data.sent, skipped: data.skipped };
    };
    await send(superCookie, `Mesto {{city}} ${mark}`);
    await send(superCookie, `Oběd ${mark}`);
    const probes = [];
    for (const city of ['Brno', 'Praha']) probes.push(await send(limitedCookie, `Mesto ${city} ${mark}`, { expectedCount: -1 }));
    assert.equal(probes[0].status, 409);
    assert.deepEqual(probes[0], probes[1]);
    assert.deepEqual(await send(limitedCookie, `Mesto Brno ${mark}`, { expectedCount: 1 }), await send(limitedCookie, `Mesto Praha ${mark}`, { expectedCount: 1 }));
    // Kdo předměty vidí, má duplicity beze změny; obyčejný předmět se vynechá i správci bez práva.
    assert.equal((await send(superCookie, `Mesto Brno ${mark}`)).skipped, 1);
    assert.equal((await send(limitedCookie, `Oběd ${mark}`, { expectedCount: 1 })).skipped, 1);
  }
  const history = await (await api('/api/admin/live-mail/history', limitedCookie)).json();
  assert.deepEqual(history.sentMap.bySubject, {}, 'mapa předmětů Pošty Live jen pro toho, kdo je smí vidět');
});

test('#420: moduly rozesílky se v administraci načtou jen jednou (jedna URL = jeden stav)', () => {
  const root = path.resolve(import.meta.dirname, '../public');
  const urls = new Map();
  const visit = (url) => {
    const file = url.split('?')[0];
    if (urls.get(file)?.has(url)) return;
    urls.set(file, (urls.get(file) || new Set()).add(url));
    if (file.startsWith('/js/shared/')) return;
    const code = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [, spec] of code.matchAll(/(?:\bfrom|^import)\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) visit(path.posix.join(path.posix.dirname(file), spec));
  };
  const html = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
  for (const [, src] of html.matchAll(/<script type="module" src="([^"]+)"/g)) visit(src);
  for (const name of ['email', 'live-mail', 'mail-recipients', 'bulk-send-confirm', 'registrations-query', 'email-history', 'live-mail-history', 'nfc-scanner']) {
    const file = `/js/admin/windows/${name}.js`;
    assert.deepEqual([...(urls.get(file) || [])], [file]);
  }
});
