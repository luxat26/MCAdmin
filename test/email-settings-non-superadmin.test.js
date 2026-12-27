// #419: nastavení pošty pro správce s canEmail bez role superadmin (uložení, ověření spojení, sekce SMTP a Apps Script).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, kvGet, kvSet, saveEmailConfig } from '../src/db.js';
import { adminState } from '../public/js/admin/core/index.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
const realFetch = globalThis.fetch;

// Moduly si posluchače zaregistrují při importu, proto stránka vzniká dřív.
const listeners = {};
const elements = new Map();
const radios = ['relay', 'smtp'].map((value) => ({ name: 'cfgSendMethod', value, checked: false, disabled: false }));
const makeEl = (id = '') => ({
  id, value: '', checked: false, disabled: false, type: 'text', textContent: '', innerHTML: '', placeholder: '', style: {},
  classList: { add() {}, remove() {} }, remove() {},
});
const el = (id) => {
  if (!elements.has(id)) elements.set(id, makeEl(id));
  return elements.get(id);
};
globalThis.document = {
  getElementById: el,
  querySelector: (sel) => (sel.includes('cfgSendMethod') ? radios.find((r) => r.checked) : null),
  querySelectorAll: (sel) => (sel.includes('cfgSendMethod') ? radios : []),
  createElement: () => makeEl(),
  addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
  body: { appendChild() {} },
};
const { emailSettingsState, loadEmailSettingsForm, saveEmailSettingsForm } = await import('../public/js/admin/windows/email-settings.js');

const pickMethod = (value) => {
  for (const r of radios) r.checked = r.value === value;
  for (const fn of listeners.change) fn({ target: radios.find((r) => r.value === value) });
};
const shown = (id) => el(id).style.display !== 'none' && !el(id).disabled;

/** Stránka přihlášeného uživatele nad skutečným serverem; ověření spojení se jen zaznamená. */
async function openAs(email, superadmin) {
  const login = await realFetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ email }) });
  assert.equal(login.status, 200);
  const Cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const requests = [];
  globalThis.fetch = async (url, opts = {}) => {
    const { pathname } = new URL(url, BASE);
    const entry = { path: pathname, body: opts.body ? JSON.parse(opts.body) : null };
    requests.push(entry);
    if (pathname.includes('/verify-')) return new Response(JSON.stringify({ ok: true, simulated: true }));
    const res = await realFetch(BASE + pathname, { ...opts, headers: { ...HEADERS, Cookie } });
    entry.status = res.status;
    return res;
  };
  adminState.currentUser = { permissions: { superadmin, canEmail: true } };
  emailSettingsState.config = (await (await fetch('/api/admin/email/config')).json()).config;
  requests.length = 0;
  loadEmailSettingsForm();
  return requests;
}

test('#419 nastavení pošty podle role', async (t) => {
  const stored = kvGet('email_config', null);
  const email = `settings-${process.pid}-${Date.now()}@test.local`;
  const userId = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_email, access_admin, is_test, created_at)
    VALUES (?, 'Mailer', 'admin', 'active', '["first_name"]', 1, 1, 1, datetime('now'))
  `).run(email).lastInsertRowid;
  t.after(() => {
    globalThis.fetch = realFetch;
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    if (stored) kvSet('email_config', stored);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  });
  const SENDING = { smtpHost: 'smtp.test.local', smtpPort: 465, smtpUser: 'apikey', smtpPass: 'stored-secret-1' };

  for (const method of ['relay', 'smtp']) {
    await t.test(`správce bez role superadmin (${method}): uloží svá pole, nic neověřuje`, async () => {
      saveEmailConfig({ ...SENDING, sendMethod: method, senderName: 'Before', senderEmail: 'old@test.local', bankAccount: '1/0100' });
      const requests = await openAs(email, false);
      assert.deepEqual(radios.map((r) => [r.checked, r.disabled]), [[method === 'relay', true], [method === 'smtp', true]]);
      assert.equal(shown('relayWorld'), false);
      assert.equal(shown('smtpAccountBox'), false);
      assert.equal(shown('smtpWorld'), method === 'smtp', 'e-mail odesílatele zůstává u SMTP dostupný');
      assert.equal(shown('btnTestSmtp'), false);
      assert.doesNotMatch(el('relayChannelsBox').innerHTML, /data-verify-relay/);

      const changes = { cfgSenderName: 'After', cfgSenderEmail: 'new@test.local', cfgBankAccount: '2/0100', cfgDefaultAmount: '0', cfgPriceStudent: '10' };
      for (const [id, value] of Object.entries(changes)) el(id).value = value;
      await saveEmailSettingsForm();
      assert.deepEqual(requests.map((r) => [r.path, r.status]), [['/api/admin/email/config', 200]]);
      const saved = kvGet('email_config');
      assert.deepEqual(
        [saved.senderName, saved.senderEmail, saved.bankAccount, saved.defaultAmount, saved.ticketPricing.Student],
        ['After', 'new@test.local', '2/0100', 0, 10],
      );
      for (const [key, value] of Object.entries({ ...SENDING, sendMethod: method })) assert.equal(saved[key], value, key);
      assert.equal(el('cfgSenderName').value, 'After');
      assert.equal(shown('smtpAccountBox'), false, 'ani po uložení se údaje SMTP neukážou');
    });
  }

  await t.test('superadmin: plný přístup, relaye se ověří jednou až při přepnutí na Apps Script', async () => {
    saveEmailConfig({ ...SENDING, sendMethod: 'smtp' });
    const requests = await openAs('superadmin@test.local', true);
    assert.deepEqual(radios.map((r) => r.disabled), [false, false]);
    assert.deepEqual(['smtpWorld', 'smtpAccountBox', 'btnTestSmtp', 'relayWorld'].map(shown), [true, true, true, false]);
    assert.equal(requests.length, 0);

    pickMethod('relay');
    assert.deepEqual(['smtpWorld', 'relayWorld'].map(shown), [false, true]);
    pickMethod('smtp');
    pickMethod('relay');
    assert.deepEqual(requests.map((r) => [r.path, r.body.sendMethod]), [['/api/admin/email/verify-smtp', 'relay']]);
    assert.match(el('relayChannelsBox').innerHTML, /data-verify-relay/);

    el('cfgSmtpHost').value = 'smtp2.test.local';
    await saveEmailSettingsForm();
    assert.equal(requests.at(-1).status, 200);
    const saved = kvGet('email_config');
    assert.deepEqual([saved.smtpHost, saved.sendMethod, saved.smtpPass], ['smtp2.test.local', 'relay', 'stored-secret-1']);
  });
});
