// #418: heslo se nikdy nevypíše, maska se neuloží, 0 Kč zůstane 0 a po uložení se formulář načte znovu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, kvGet, kvSet, saveEmailConfig } from '../src/db.js';
import { adminState } from '../public/js/admin/core/index.js';
import {
  emailSettingsState, loadEmailSettingsForm, saveEmailSettingsForm, toggleSmtpPasswordVisibility, copySmtpPassword, testSmtpConnection,
} from '../public/js/admin/windows/email-settings.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const MASK = '••••••••••••••••';
const STORED = 'stored-secret-1';
const CONFIG = {
  smtpHost: 'smtp.test.local', smtpPort: 465, smtpUser: 'u@test.local', smtpPass: '********', hasSmtpPass: true,
  senderName: 'MC', senderEmail: 'info@test.local', bankAccount: '123/0100', defaultAmount: 900,
  ticketPricing: { Standard: 900, Student: 600, VIP: 1600 }, autoConfirmEnabled: true, simulationMode: false, sendMethod: 'smtp',
  mailChannels: { team: { configured: true, hasSecret: true, url: 'https://script.google.com/x', replyTo: 'a@test.local', replyToSet: true } },
};

/** Falešná stránka: prvky podle id, zachycené požadavky a vše, co se kdy zapsalo do toastu. */
function setup(t, { config = CONFIG, clipboard = async () => {} } = {}) {
  const prev = { document: globalThis.document, fetch: globalThis.fetch, user: adminState.currentUser, config: emailSettingsState.config };
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const elements = new Map();
  const shown = [];
  const makeEl = (id = '') => {
    let html = '';
    let value = '';
    return {
      id, checked: false, disabled: false, inert: false, type: 'text', textContent: '', style: {}, placeholder: '',
      classList: { add() {}, remove() {} },
      get value() { return value; },
      set value(v) { value = String(v); },
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; shown.push(v); },
    };
  };
  const el = (id) => { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); };
  const saveBtn = makeEl();
  globalThis.document = {
    getElementById: el,
    querySelector: (sel) => (sel.includes('submit') ? saveBtn : { value: 'smtp' }),
    querySelectorAll: () => [],
    createElement: () => makeEl(),
    body: { appendChild() {} },
  };
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: clipboard } }, configurable: true });
  const page = { el, shown, saveBtn, requests: [], respond: () => ({ ok: true, config }), status: 200, reveal: async () => STORED };
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    page.requests.push({ path: new URL(url, 'http://x').pathname.split('/').pop(), body });
    const isReveal = String(url).includes('reveal-pass');
    const data = isReveal ? { ok: true, smtpPass: await page.reveal() } : await page.respond(body);
    return new Response(JSON.stringify(data), { status: isReveal ? 200 : page.status });
  };
  adminState.currentUser = { permissions: { superadmin: true } };
  emailSettingsState.config = config;
  loadEmailSettingsForm();
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.fetch = prev.fetch;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    adminState.currentUser = prev.user;
    emailSettingsState.config = prev.config;
  });
  return page;
}

test('#418 kopírování: zamítnutá schránka heslo nevypíše', async (t) => {
  const page = setup(t, { clipboard: async () => { throw new Error('denied'); } });
  await copySmtpPassword();
  page.el('cfgSmtpPass').value = 'typed-secret-2';
  await copySmtpPassword();
  const all = page.shown.join('\n');
  assert.match(all, /Kopírování hesla do schránky se nezdařilo/);
  assert.doesNotMatch(all, /stored-secret-1|typed-secret-2/);
});

test('#418 kopírování: napsané heslo (i s hvězdičkou) má přednost před uloženým', async (t) => {
  const copied = [];
  const page = setup(t, { clipboard: async (v) => { copied.push(v); } });
  await copySmtpPassword();
  await toggleSmtpPasswordVisibility();
  page.el('cfgSmtpPass').value = 'new*pass';
  await copySmtpPassword();
  assert.deepEqual(copied, [STORED, 'new*pass']);
});

test('#418 Zobrazit/Skrýt nepřepíše napsané heslo', async (t) => {
  const page = setup(t);
  const pass = page.el('cfgSmtpPass');

  pass.value = 'typed';
  await toggleSmtpPasswordVisibility();
  assert.deepEqual([pass.type, pass.value], ['text', 'typed']);
  await toggleSmtpPasswordVisibility();
  assert.deepEqual([pass.type, pass.value], ['password', 'typed']);
  assert.equal(page.requests.length, 0, 'uložené heslo se zbytečně nenačítá');

  pass.value = MASK;
  await toggleSmtpPasswordVisibility();
  assert.equal(pass.value, STORED);
  await toggleSmtpPasswordVisibility();
  assert.equal(pass.value, MASK, 'nezměněné uložené heslo se zase skryje za masku');

  await toggleSmtpPasswordVisibility();
  pass.value = `${STORED}-edited`;
  await toggleSmtpPasswordVisibility();
  await toggleSmtpPasswordVisibility();
  assert.equal(pass.value, `${STORED}-edited`);
});

test('#418 heslo napsané během načítání uloženého zůstane', async (t) => {
  const page = setup(t);
  page.reveal = async () => { page.el('cfgSmtpPass').value = 'typed-meanwhile'; return STORED; };
  await toggleSmtpPasswordVisibility();
  assert.equal(page.el('cfgSmtpPass').value, 'typed-meanwhile');
});

test('#418 uložení: maska se nikdy nepošle jako heslo (SMTP, relay, ověření)', async (t) => {
  const page = setup(t);
  for (const [value, sent] of [[MASK, ''], ['•••', ''], [`${MASK}new`, 'new'], ['new', 'new']]) {
    page.requests.length = 0;
    page.el('cfgSmtpPass').value = value;
    page.el('relaySecret-team').value = value;
    await testSmtpConnection();
    await saveEmailSettingsForm();
    const [verify, save] = page.requests;
    assert.equal(verify.body.smtpPass, sent);
    assert.equal(save.body.smtpPass, sent);
    assert.equal(save.body.relays.team.secret, sent);
  }
});

test('#418 uložení: 0 Kč zůstane 0, prázdné pole = výchozí cena', async (t) => {
  const page = setup(t);
  const ids = ['cfgDefaultAmount', 'cfgPriceStandard', 'cfgPriceStudent', 'cfgPriceVip'];
  const save = async (value) => {
    page.requests.length = 0;
    for (const id of ids) page.el(id).value = value;
    await saveEmailSettingsForm();
    const { defaultAmount, ticketPricing } = page.requests[0].body;
    return [defaultAmount, ticketPricing.Standard, ticketPricing.Student, ticketPricing.VIP];
  };
  assert.deepEqual(await save('0'), [0, 0, 0, 0]);
  assert.deepEqual(await save(''), [800, 800, 500, 1500]);
  assert.deepEqual(await save('-5'), [-5, -5, -5, -5], 'zápornou cenu odmítne server, nesmí se potichu změnit');
});

test('#418 po uložení formulář ukazuje stav ze serveru', async (t) => {
  const page = setup(t);
  page.el('cfgSmtpPass').value = 'new-secret';
  page.el('cfgSimulationMode').checked = false;
  page.respond = () => {
    assert.equal(page.saveBtn.disabled, true);
    assert.equal(page.el('emailConfigForm').inert, true);
    return { ok: true, config: { ...CONFIG, simulationMode: true, senderName: 'Ze serveru' } };
  };
  const first = saveEmailSettingsForm();
  await saveEmailSettingsForm();
  await first;
  assert.equal(page.requests.length, 1, 'dvojklik uloží jednou');
  assert.equal(page.el('cfgSimulationMode').checked, true);
  assert.equal(page.el('emailSimulationBadge').style.display, 'inline-block');
  assert.equal(page.el('cfgSmtpPass').value, MASK);
  assert.equal(page.el('cfgSenderName').value, 'Ze serveru');
  assert.equal(page.saveBtn.disabled, false);
  assert.equal(page.el('emailConfigForm').inert, false);
});

test('#418 smazání adresy pro odpovědi hned po jejím uložení se pošle', async (t) => {
  const page = setup(t, { config: { ...CONFIG, mailChannels: {} } });
  page.respond = () => ({ ok: true, config: CONFIG });
  page.el('relayReplyTo-team').value = 'a@test.local';
  await saveEmailSettingsForm();
  page.el('relayReplyTo-team').value = '';
  await saveEmailSettingsForm();
  assert.equal(page.requests.at(-1).body.relays.team.replyTo, '');
});

test('#418 neúspěšné uložení nezahodí rozepsané hodnoty', async (t) => {
  const page = setup(t);
  page.status = 400;
  page.respond = () => ({ error: 'Port SMTP: neplatná hodnota.' });
  page.el('cfgSmtpPass').value = 'new-secret';
  page.el('cfgSenderName').value = 'Rozepsané';
  await saveEmailSettingsForm();
  assert.equal(page.el('cfgSmtpPass').value, 'new-secret');
  assert.equal(page.el('cfgSenderName').value, 'Rozepsané');
  assert.equal(page.saveBtn.disabled, false);
  assert.equal(page.el('emailConfigForm').inert, false);
  assert.doesNotMatch(page.shown.join('\n'), /new-secret/);
});

test('#418 server: maska libovolné délky ponechá uložené heslo, 0 Kč se uloží', async (t) => {
  const prev = kvGet('email_config', null);
  t.after(() => {
    if (prev) kvSet('email_config', prev);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  });
  saveEmailConfig({ smtpPass: STORED, simulationMode: true });
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
  const login = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers, body: JSON.stringify({ email: 'superadmin@test.local' }) });
  headers.Cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  for (const smtpPass of [undefined, '', '•••', '***', MASK]) {
    const res = await fetch(`${BASE}/api/admin/email/config`, {
      method: 'POST', headers, body: JSON.stringify({ smtpPass, defaultAmount: 0, ticketPricing: { Student: 0 } }),
    });
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.equal(kvGet('email_config').smtpPass, STORED, `maska „${smtpPass}“`);
    assert.doesNotMatch(text, /stored-secret-1/);
    const { config } = JSON.parse(text);
    assert.deepEqual([config.defaultAmount, config.ticketPricing.Student], [0, 0]);
  }
});

test('#419 heslo se znakem • se nezmění: napsané, zobrazené i kopírované', async (t) => {
  const copied = [];
  const page = setup(t, { clipboard: async (v) => { copied.push(v); } });
  const pass = page.el('cfgSmtpPass');
  const sentBy = async (action) => {
    page.requests.length = 0;
    await action();
    return page.requests[0].body.smtpPass;
  };
  pass.value = 'a•b';
  assert.equal(await sentBy(testSmtpConnection), 'a•b');
  assert.equal(await sentBy(saveEmailSettingsForm), 'a•b');

  page.reveal = async () => '•x•y•';
  await toggleSmtpPasswordVisibility();
  assert.equal(pass.value, '•x•y•');
  await copySmtpPassword();
  assert.deepEqual(copied, ['•x•y•']);
  assert.equal(await sentBy(testSmtpConnection), '•x•y•');
  assert.equal(await sentBy(saveEmailSettingsForm), '', 'jen zobrazené heslo je nedotčené');
});

test('#419 opožděné zobrazení nevrátí staré heslo po napsání, smazání ani uložení nového', async (t) => {
  const page = setup(t);
  const pass = page.el('cfgSmtpPass');
  const startReveal = () => {
    let release;
    page.reveal = () => new Promise((resolve) => { release = () => resolve(STORED); });
    const done = toggleSmtpPasswordVisibility();
    return async () => { release(); await done; };
  };

  let finish = startReveal();
  await new Promise((r) => setImmediate(r));
  pass.value = 'new-secret';
  await saveEmailSettingsForm();
  await finish();
  assert.deepEqual([pass.type, pass.value], ['password', MASK]);

  finish = startReveal();
  await new Promise((r) => setImmediate(r));
  pass.value = '';
  await finish();
  assert.equal(pass.value, '');
});
