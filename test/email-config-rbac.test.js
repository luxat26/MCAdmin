// #480: simulationMode a autoConfirmEnabled smí přepnout jen superadmin; změna je v audit logu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isRealEmailAllowed } from '../src/config.js';
import { db, kvGet, kvSet, saveEmailConfig } from '../src/db.js';
import { adminState } from '../public/js/admin/core/index.js';
import { emailSettingsState, loadEmailSettingsForm, saveEmailSettingsForm } from '../public/js/admin/windows/email-settings.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function postConfig(cookie, body) {
  const res = await fetch(`${BASE}/api/admin/email/config`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test('#480: simulationMode a autoConfirmEnabled smí měnit jen superadmin + audit log', async (t) => {
  const stored = kvGet('email_config', null);
  const run = `${process.pid}-${Date.now()}`;
  const mailerEmail = `rbac-mail-${run}@test.local`;
  const noMailEmail = `rbac-nomail-${run}@test.local`;
  const userIds = [];
  const auditMarker = Number(db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_log').get().id);

  t.after(() => {
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare('DELETE FROM audit_log WHERE id > ? AND action = ?').run(auditMarker, 'email_config_update');
    if (stored) kvSet('email_config', stored);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  });

  const addUser = (email, canEmail) => {
    const id = Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_email, access_admin, is_test, created_at)
      VALUES (?, ?, 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
    `).run(email, email, canEmail ? 1 : 0).lastInsertRowid);
    userIds.push(id);
    return id;
  };
  addUser(mailerEmail, true);
  addUser(noMailEmail, false);

  saveEmailConfig({ simulationMode: true, autoConfirmEnabled: true, senderName: 'Initial' });

  const adminCookie = await devLogin(mailerEmail);
  const noMailCookie = await devLogin(noMailEmail);
  const superCookie = await devLogin('superadmin@test.local');

  await t.test('401 nepřihlášený, 403 bez canEmail', async () => {
    assert.equal((await postConfig(null, { senderName: 'X' })).status, 401);
    assert.equal((await postConfig(noMailCookie, { senderName: 'X' })).status, 403);
  });

  await t.test('admin s canEmail nemůže změnit simulationMode ani autoConfirmEnabled (403, bez změny a bez auditu)', async () => {
    const beforeCfg = kvGet('email_config', {});
    const beforeAudits = db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE id > ? AND action = ?').get(auditMarker, 'email_config_update').n;

    const r1 = await postConfig(adminCookie, { senderName: 'Hack', simulationMode: false });
    assert.equal(r1.status, 403);
    assert.match(r1.data.error, /superadmin/i);

    const r2 = await postConfig(adminCookie, { senderName: 'Hack', autoConfirmEnabled: false });
    assert.equal(r2.status, 403);
    assert.match(r2.data.error, /superadmin/i);

    assert.deepEqual(kvGet('email_config', {}), beforeCfg);
    const afterAudits = db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE id > ? AND action = ?').get(auditMarker, 'email_config_update').n;
    assert.equal(afterAudits, beforeAudits);
  });

  await t.test('admin s canEmail uloží senderName bez přepínačů i s nezměněnými hodnotami přepínačů', async () => {
    const r1 = await postConfig(adminCookie, { senderName: 'Updated By Admin' });
    assert.equal(r1.status, 200);
    assert.equal(kvGet('email_config', {}).senderName, 'Updated By Admin');

    const r2 = await postConfig(adminCookie, {
      senderName: 'Updated Again',
      simulationMode: true,
      autoConfirmEnabled: true,
    });
    assert.equal(r2.status, 200);
    assert.equal(kvGet('email_config', {}).senderName, 'Updated Again');
    assert.equal(kvGet('email_config', {}).autoConfirmEnabled, true);
  });

  await t.test('saveEmailConfig() zachová uložené simulationMode = false, když není předáno', () => {
    saveEmailConfig({ simulationMode: false, autoConfirmEnabled: true, senderName: 'SuperCfg' });
    assert.equal(kvGet('email_config', {}).simulationMode, false);
    saveEmailConfig({ senderName: 'AdminPartial' });
    assert.equal(kvGet('email_config', {}).simulationMode, false, 'uložené simulationMode=false se nesmí přepsat lokální pojistkou');
    assert.equal(kvGet('email_config', {}).senderName, 'AdminPartial');
  });

  await t.test('admin s canEmail uloží senderName bez přepsání uloženého simulationMode = false', async () => {
    saveEmailConfig({ simulationMode: false, autoConfirmEnabled: true, senderName: 'BeforeAdmin' });
    // Efektivní simulationMode z GET /email/config je mimo Railway true -> UI pošle buď nic nebo true
    const r1 = await postConfig(adminCookie, { senderName: 'AfterAdmin' });
    assert.equal(r1.status, 200);
    assert.equal(kvGet('email_config', {}).simulationMode, false);
    assert.equal(kvGet('email_config', {}).senderName, 'AfterAdmin');

    if (!isRealEmailAllowed()) {
      const rEff = await postConfig(adminCookie, { senderName: 'AfterAdminEff', simulationMode: true });
      assert.equal(rEff.status, 200);
      assert.equal(kvGet('email_config', {}).simulationMode, false);
      assert.equal(kvGet('email_config', {}).senderName, 'AfterAdminEff');

      const rRaw = await postConfig(adminCookie, { senderName: 'BlockedRaw', simulationMode: false });
      assert.equal(rRaw.status, 403);
      assert.equal(kvGet('email_config', {}).simulationMode, false);
      assert.equal(kvGet('email_config', {}).senderName, 'AfterAdminEff');
    }
  });

  await t.test('superadmin změní simulationMode i autoConfirmEnabled a změna je v audit_log', async () => {
    saveEmailConfig({ simulationMode: true, autoConfirmEnabled: true, senderName: 'BeforeSuper' });
    const r = await postConfig(superCookie, { simulationMode: false, autoConfirmEnabled: false });
    assert.equal(r.status, 200);
    const saved = kvGet('email_config', {});
    assert.equal(saved.simulationMode, false);
    assert.equal(saved.autoConfirmEnabled, false);

    const log = db.prepare('SELECT note FROM audit_log WHERE id > ? AND action = ? ORDER BY id DESC LIMIT 1')
      .get(auditMarker, 'email_config_update');
    assert.ok(log, 'audit log musí obsahovat email_config_update');
    assert.match(log.note, /simulace/i);
    assert.match(log.note, /potvrzení/i);
    assert.match(log.note, /zapnuto → vypnuto/);

    const rAdminAutoOn = await postConfig(adminCookie, { senderName: 'BlockedAutoOn', autoConfirmEnabled: true });
    assert.equal(rAdminAutoOn.status, 403);
    assert.equal(kvGet('email_config', {}).autoConfirmEnabled, false);

    const rBack = await postConfig(superCookie, { simulationMode: true, autoConfirmEnabled: true });
    assert.equal(rBack.status, 200);
    assert.equal(kvGet('email_config', {}).simulationMode, true);
    assert.equal(kvGet('email_config', {}).autoConfirmEnabled, true);
    const logBack = db.prepare('SELECT note FROM audit_log WHERE id > ? AND action = ? ORDER BY id DESC LIMIT 1')
      .get(auditMarker, 'email_config_update');
    assert.match(logBack.note, /Režim simulace: vypnuto → zapnuto/);
    assert.match(logBack.note, /Automatické potvrzení: vypnuto → zapnuto/);
  });

  await t.test('ENV_VALUE_REFUSED vrátí 400 bez změny nastavení a bez záznamu v audit_log', async () => {
    saveEmailConfig({ simulationMode: true, autoConfirmEnabled: true, senderName: 'BeforeRefused' });
    const beforeCfg = kvGet('email_config', {});
    const beforeAudits = db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE id > ? AND action = ?').get(auditMarker, 'email_config_update').n;

    const r = await postConfig(superCookie, {
      senderName: 'ShouldRollback',
      simulationMode: false,
      smtpPass: 'hidden-value"\'`#x"',
    });
    assert.equal(r.status, 400);
    assert.deepEqual(kvGet('email_config', {}), beforeCfg);
    const afterAudits = db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE id > ? AND action = ?').get(auditMarker, 'email_config_update').n;
    assert.equal(afterAudits, beforeAudits);
  });
});

test('#480: email-settings.js zobrazí přepínače ne-superadminovi jako disabled a neposílá je', async (t) => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevUser = adminState.currentUser;
  const prevCfg = emailSettingsState.config;

  const elements = new Map();
  const makeEl = (id, value = '', checked = false) => {
    const el = { id, value, checked, disabled: false, type: 'text', textContent: '', style: {}, innerHTML: '' };
    elements.set(id, el);
    return el;
  };
  for (const id of [
    'cfgSmtpHost', 'cfgSmtpPort', 'cfgSmtpUser', 'cfgSmtpPass', 'cfgSenderName', 'cfgSenderEmail',
    'cfgBankAccount', 'cfgDefaultAmount', 'cfgCurrency', 'cfgPriceStandard', 'cfgPriceStudent', 'cfgPriceVip',
    'cfgAutoConfirm', 'cfgSimulationMode', 'btnToggleSmtpPass', 'btnTestSmtp', 'emailSimulationBadge',
  ]) makeEl(id);

  let sentBodies = [];
  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ id: '', className: '', style: {}, textContent: '', remove() {}, classList: { add() {}, remove() {} } }),
    body: { appendChild() {} },
  };
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/api/admin/email/config')) {
      sentBodies.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, config: { simulationMode: true, autoConfirmEnabled: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: true, simulated: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  emailSettingsState.config = {
    smtpHost: 'smtp.test.local',
    smtpPort: 465,
    smtpUser: 'u@test.local',
    hasSmtpPass: true,
    senderName: 'MC Tým',
    senderEmail: 'info@test.local',
    bankAccount: '123/0100',
    defaultAmount: 800,
    ticketPricing: { Standard: 800, Student: 500, VIP: 1500 },
    autoConfirmEnabled: true,
    simulationMode: true,
  };

  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    adminState.currentUser = prevUser;
    emailSettingsState.config = prevCfg;
  });

  // Non-superadmin
  adminState.currentUser = { permissions: { superadmin: false, canEmail: true } };
  loadEmailSettingsForm();
  assert.equal(elements.get('cfgAutoConfirm').disabled, true);
  assert.equal(elements.get('cfgSimulationMode').disabled, true);

  elements.get('cfgSenderName').value = 'Nový Název';
  elements.get('cfgAutoConfirm').checked = false;
  elements.get('cfgSimulationMode').checked = false;
  await saveEmailSettingsForm();
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].senderName, 'Nový Název');
  assert.equal('simulationMode' in sentBodies[0], false);
  assert.equal('autoConfirmEnabled' in sentBodies[0], false);
  assert.equal('smtpHost' in sentBodies[0], false);
  assert.equal('smtpPass' in sentBodies[0], false);

  // Superadmin
  sentBodies = [];
  adminState.currentUser = { permissions: { superadmin: true, canEmail: true } };
  loadEmailSettingsForm();
  assert.equal(elements.get('cfgAutoConfirm').disabled, false);
  assert.equal(elements.get('cfgSimulationMode').disabled, false);

  await saveEmailSettingsForm();
  assert.equal(sentBodies.length, 1);
  assert.equal('simulationMode' in sentBodies[0], true);
  assert.equal('autoConfirmEnabled' in sentBodies[0], true);
  assert.equal('smtpHost' in sentBodies[0], true);
});
