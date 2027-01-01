import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountToIban,
  generateSpaydString,
  generateQrCodeDataUrl,
  compileEmail,
  sendEmail,
  sendBulkEmails,
  sendAutoConfirmEmail,
  createTransporter,
  verifySmtp
} from '../src/email.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  getEmailConfig,
  saveEmailConfig,
  allEmailTemplates,
  getEmailTemplate,
  saveEmailTemplate,
  deleteEmailTemplate,
  insertRegistration,
  deleteRegistration,
  db
} from '../src/db.js';
import { ROOT, updateEnvFile } from '../src/config.js';

test('Email Modul: Bankovní funkce a SPAYD QR kódy', async (t) => {
  await t.test('accountToIban() převede české číslo účtu na validní IBAN', () => {
    // Komerční banka 0100, číslo 123456789
    const iban = accountToIban('123456789/0100');
    assert.ok(iban.startsWith('CZ'));
    assert.equal(iban.length, 24);
    assert.equal(iban.slice(4, 8), '0100'); // Bank code
    assert.equal(iban.slice(14), '0123456789'); // 10-digit number
  });

  await t.test('accountToIban() s předčíslím', () => {
    const iban = accountToIban('19-123456789/0100');
    assert.ok(iban.startsWith('CZ'));
    assert.equal(iban.length, 24);
    assert.equal(iban.slice(8, 14), '000019'); // 6-digit prefix
  });

  await t.test('accountToIban() ponechá existující validní IBAN', () => {
    const existing = 'CZ6508000000192000145399';
    assert.equal(accountToIban(existing), existing);
  });

  await t.test('generateSpaydString() vytvoří validní platební formát SPAYD', () => {
    const spayd = generateSpaydString({
      account: '123456789/0100',
      amount: 800,
      vs: '1042',
      message: 'MC 2026 - Jan Novák'
    });

    assert.ok(spayd.startsWith('SPD*1.0*ACC:CZ'));
    assert.ok(spayd.includes('*AM:800.00*CC:CZK'));
    assert.ok(spayd.includes('*X-VS:1042'));
    assert.ok(spayd.endsWith('*'));
  });

  await t.test('generateQrCodeDataUrl() vygeneruje base64 PNG data URL', async () => {
    const spayd = generateSpaydString({
      account: '123456789/0100',
      amount: 500,
      vs: '1001'
    });

    const dataUrl = await generateQrCodeDataUrl(spayd);
    assert.ok(dataUrl.startsWith('data:image/png;base64,'));
    assert.ok(dataUrl.length > 100);
  });
});

test('Email Modul: Konfigurace a Šablony v databázi', async (t) => {
  const prevConfig = getEmailConfig();
  t.after(() => {
    saveEmailConfig(prevConfig);
  });

  await t.test('getEmailConfig() vrací výchozí hodnoty se simulací', () => {
    const cfg = getEmailConfig();
    assert.ok(cfg.smtpHost);
    assert.ok(cfg.bankAccount);
    assert.ok(cfg.ticketPricing.Standard > 0);
    assert.equal(typeof cfg.simulationMode, 'boolean');
  });

  await t.test('saveEmailConfig() ukládá a spojuje nastavení', () => {
    const updated = saveEmailConfig({
      senderName: 'Testovací Tým MC',
      defaultAmount: 950
    });
    assert.equal(updated.senderName, 'Testovací Tým MC');
    assert.equal(updated.defaultAmount, 950);
  });

  await t.test('allEmailTemplates() vrací výchozí systémové šablony', () => {
    const templates = allEmailTemplates();
    assert.ok(templates.length >= 3);
    const confirmTpl = templates.find((t) => t.key === 'registration_confirm');
    assert.ok(confirmTpl);
    assert.equal(confirmTpl.is_system, 1);
    assert.ok(confirmTpl.body.includes('{{variable_symbol}}'));
  });

  let customTplId = null;
  await t.test('saveEmailTemplate() vytvoří novou vlastní šablonu', () => {
    const tpl = saveEmailTemplate({
      key: 'test_custom_' + Date.now(),
      name: 'Testovací zpráva pro účastníky',
      subject: 'Důležité info o akci',
      body: 'Ahoj {{first_name}},\n\nnezapomeň si vzít spacák.\n\nS pozdravem tým MC'
    });
    assert.ok(tpl.id);
    customTplId = tpl.id;
    assert.equal(tpl.is_system, 0);
  });

  await t.test('deleteEmailTemplate() zabrání smazání systémové šablony', () => {
    const sysTpl = getEmailTemplate('registration_confirm');
    assert.throws(() => {
      deleteEmailTemplate(sysTpl.id);
    }, /Systémové šablony nelze smazat/);
  });

  await t.test('deleteEmailTemplate() úspěšně smaže uživatelskou šablonu', () => {
    assert.ok(customTplId);
    const deleted = deleteEmailTemplate(customTplId);
    assert.equal(deleted.id, customTplId);
    assert.equal(getEmailTemplate(customTplId), undefined);
  });
});

test('Email Modul: Kompilace šablon a proměnných', async (t) => {
  const dummyReg = {
    id: 42,
    seq_id: 1042,
    form_id: 1,
    first_name: 'Tomáš',
    last_name: 'Dvořák',
    email: 'tomas@example.cz',
    phone: '+420 777 888 999',
    ticket_type: 'Student',
    diet: 'Bezlepková',
    city: 'Praha'
  };

  await t.test('compileEmail() nahradí proměnné a vygeneruje QR kód', async () => {
    const expectedVs = `${new Date().getFullYear()}1042`;
    const tpl = {
      subject: 'Potvrzení pro {{first_name}} {{last_name}}',
      body: 'Vážený {{first_name}},\n\nvaše přihláška #{{variable_symbol}} byla přijata. Částka: {{amount}} Kč.\n\n{{qr_code}}\n\nStrava: {{diet}}'
    };

    const compiled = await compileEmail({
      template: tpl,
      registration: dummyReg,
      config: {
        bankAccount: '123456789/0100',
        ticketPricing: { Student: 500, Standard: 800 }
      }
    });

    assert.equal(compiled.subject, 'Potvrzení pro Tomáš Dvořák');
    assert.equal(compiled.vs, expectedVs);
    assert.equal(compiled.amount, 500);
    assert.ok(compiled.text.includes('Tomáš'));
    assert.ok(compiled.text.includes(expectedVs));
    assert.ok(compiled.text.includes('500 Kč'));
    assert.ok(compiled.text.includes('Bezlepková'));
    assert.ok(compiled.html.includes('<img src="data:image/png;base64,'));
    assert.ok(compiled.qrCodeDataUrl.startsWith('data:image/png;base64,'));
  });

  const pricingCfg = { bankAccount: '123456789/0100', ticketPricing: { Student: 500, Standard: 800 }, defaultAmount: 800 };
  const qrTpl = { subject: 'Platba', body: 'Částka: {{amount}} Kč\n\n{{qr_code}}' };

  await t.test('compileEmail() použije total_price (např. "2250" i "2250 Kč") pro SPAYD a QR', async () => {
    for (const rawPrice of ['2250', '2250 Kč']) {
      const compiled = await compileEmail({ template: qrTpl, registration: { ...dummyReg, total_price: rawPrice }, config: pricingCfg });
      assert.equal(compiled.amount, 2250);
      assert.ok(compiled.spayd.includes('*AM:2250.00*'));
      assert.ok(compiled.html.includes('<img src="data:image/png;base64,'));
      assert.ok(compiled.text.includes('[Platební QR kód]'));
      assert.ok(compiled.qrDataUrl?.startsWith('data:image/png;base64,'));
    }
  });

  await t.test('compileEmail() při total_price = "0" přeskočí SPAYD i QR kód', async () => {
    const compiled = await compileEmail({ template: qrTpl, registration: { ...dummyReg, total_price: '0' }, config: pricingCfg });
    assert.equal(compiled.amount, 0);
    assert.equal(compiled.spayd, '');
    assert.equal(compiled.qrDataUrl, null);
    assert.equal(compiled.qrCodeDataUrl, null);
    assert.ok(!compiled.html.includes('<img'));
    assert.ok(!compiled.text.includes('[Platební QR kód]'));
  });

  await t.test('compileEmail() při chybějící/prázdné total_price spadne na ticketPricing', async () => {
    for (const missingPrice of [undefined, null, '', '   ']) {
      const compiled = await compileEmail({ template: qrTpl, registration: { ...dummyReg, total_price: missingPrice }, config: pricingCfg });
      assert.equal(compiled.amount, 500);
      assert.ok(compiled.spayd.includes('*AM:500.00*'));
    }
  });

  await t.test('compileEmail() respektuje ADR-003 a bez total_price v allowedColumns neprozradí cenu', async () => {
    const tpl = { subject: 'Info pro {{first_name}}', body: 'Ahoj {{first_name}}, částka {{amount}} Kč, total={{total_price}}.' };
    const compiled = await compileEmail({
      template: tpl,
      registration: { ...dummyReg, total_price: '9999' },
      config: pricingCfg,
      allowedColumns: ['first_name']
    });
    assert.equal(compiled.amount, null);
    assert.equal(compiled.spayd, '');
    assert.ok(compiled.text.includes('částka {{amount}} Kč') && !compiled.text.includes('500'));
    assert.ok(!compiled.text.includes('9999') && !compiled.html.includes('9999'));
  });
});

test('Email Modul: Odesílání a simulace (Dry-Run)', async (t) => {
  const previousConfig = getEmailConfig();
  saveEmailConfig({ simulationMode: true });
  t.after(() => {
    saveEmailConfig(previousConfig);
  });

  await t.test('sendEmail() v simulačním režimu vrátí simulovaný výsledek', async () => {
    const res = await sendEmail({
      to: 'ucastnik@test.cz',
      subject: 'Testovací zpráva',
      html: '<p>Ahoj</p>',
      text: 'Ahoj',
      config: { simulationMode: true }
    });

    assert.equal(res.ok, true);
    assert.equal(res.simulated, true);
    assert.ok(res.messageId.startsWith('sim-'));
  });

  await t.test('sendBulkEmails() hromadně zpracuje příjemce', async () => {
    const recipients = [
      { id: 1, seq_id: 1, first_name: 'Pavel', email: 'pavel@test.cz' },
      { id: 2, seq_id: 2, first_name: 'Eva', email: 'eva@test.cz' },
      { id: 3, seq_id: 3, first_name: 'BezEmailu', email: '' }
    ];

    const result = await sendBulkEmails({
      recipients,
      customSubject: 'Hromadná zpráva {{first_name}}',
      customBody: 'Ahoj {{first_name}}!',
      actor: 'test-admin'
    });

    assert.equal(result.total, 3);
    assert.equal(result.sent, 2);
    assert.equal(result.failed, 1);
    assert.equal(result.simulated, true);
  });

  await t.test('sendAutoConfirmEmail() po vytvoření přihlášky', async () => {
    const reg = {
      id: 9999,
      seq_id: 9999,
      form_id: 1,
      first_name: 'AutoTest',
      last_name: 'Potvrzení',
      email: 'autotest@example.com',
      ticket_type: 'Standard'
    };

    const res = await sendAutoConfirmEmail(reg);
    assert.ok(res);
    assert.equal(res.ok, true);
    assert.equal(res.simulated, true);
  });

  await t.test('audit v simulaci netvrdí, že byl e-mail odeslán', () => {
    const lastNote = (action) => db.prepare('SELECT note FROM audit_log WHERE action = ? ORDER BY id DESC LIMIT 1').get(action)?.note || '';
    for (const action of ['email_bulk', 'email_autoconfirm']) {
      const note = lastNote(action);
      assert.match(note, /simul/i, `${action}: ${note}`);
      assert.match(note, /nic neodesláno/, `${action}: ${note}`);
      assert.doesNotMatch(note, /(?<!ne)odeslán/i, `${action}: ${note}`);
    }
  });
});

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('API: E-mailové endpointy a zabezpečení', async (t) => {
  const envPath = path.join(ROOT, '.env');
  const initialEnv = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : null;
  const prevConfig = getEmailConfig();
  saveEmailConfig({ simulationMode: true });
  t.after(() => {
    saveEmailConfig(prevConfig);
    if (initialEnv !== null) {
      fs.writeFileSync(envPath, initialEnv, 'utf8');
    }
  });
  await t.test('GET /api/admin/email/config bez přihlášení vrátí 401', async () => {
    const res = await fetch(`${BASE}/api/admin/email/config`);
    assert.equal(res.status, 401);
  });

  let superCookie;
  await t.test('Přihlášení jako superadmin', async () => {
    const loginRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@test.local' })
    });
    assert.equal(loginRes.status, 200);
    superCookie = loginRes.headers.get('set-cookie');
    assert.ok(superCookie);
  });

  let pepikCookie;
  await t.test('Přihlášení jako omezený Pepík (nemá can_email)', async () => {
    const loginRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'pepik@test.local' })
    });
    assert.equal(loginRes.status, 200);
    pepikCookie = loginRes.headers.get('set-cookie');
    assert.ok(pepikCookie);
  });

  await t.test('Pepík bez oprávnění dostane 403 na /api/admin/email/config', async () => {
    const res = await fetch(`${BASE}/api/admin/email/config`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: pepikCookie
      }
    });
    assert.equal(res.status, 403);
  });

  await t.test('Superadmin získá konfiguraci e-mailu (s maskovaným heslem)', async () => {
    const res = await fetch(`${BASE}/api/admin/email/config`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(data.config);
    if (data.config.smtpPass) {
      assert.equal(data.config.smtpPass, '********');
    }
    assert.deepEqual(Object.keys(data.config.mailChannels).sort(), ['forms', 'lecturers', 'team']);
    assert.equal('relays' in data.config, false, 'hesla relayů nesmí opustit server');
    assert.ok(['relay', 'smtp'].includes(data.config.sendMethod));
  });

  await t.test('POST /api/admin/email/verify-relay přijme jen URL Apps Script', async () => {
    const res = await fetch(`${BASE}/api/admin/email/verify-relay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
      body: JSON.stringify({ channel: 'lecturers', url: 'http://127.0.0.1:1/exec', secret: 'x' }),
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /script\.google\.com/);
  });

  await t.test('POST /api/admin/email/preview vygeneruje náhled e-mailu', async () => {
    const res = await fetch(`${BASE}/api/admin/email/preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        templateKey: 'registration_confirm',
        customSubject: 'Náhled předmětu {{first_name}}'
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(data.preview);
    assert.ok(data.preview.subject.includes('Náhled předmětu'));
    assert.ok(data.preview.html.includes('Platební QR kód') || data.preview.html.includes('img'));
  });

  await t.test('POST /api/admin/email/test odešle zkušební e-mail na zadanou adresu', async () => {
    const res = await fetch(`${BASE}/api/admin/email/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        targetEmail: 'admin-test@example.com',
        customSubject: 'Testovací zpráva pro admina',
        customBody: 'Vše funguje na 100 %!'
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.to, 'admin-test@example.com');
  });

  await t.test('POST /api/admin/email/test s registrationId použije data konkrétního účastníka', async () => {
    // Vytvoříme účastníka
    const regId = insertRegistration({
      form_id: 1,
      first_name: 'Eliška',
      last_name: 'Krásnohorská',
      email: 'eliska@example.cz',
      city: 'Plzeň',
      ticket_type: 'Student',
      diet: 'Vegetarián'
    });

    const res = await fetch(`${BASE}/api/admin/email/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        targetEmail: 'admin-preview@example.com',
        registrationId: regId,
        customSubject: 'Potvrzení pro {{first_name}} {{last_name}}',
        customBody: 'Ahoj {{first_name}}, tvůj VS je {{variable_symbol}} a strava {{diet}}.'
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.to, 'admin-preview@example.com');

    // Úklid
    deleteRegistration(regId);
  });

  await t.test('POST /api/admin/email/verify-smtp ověří SMTP transportér', async () => {
    const res = await fetch(`${BASE}/api/admin/email/verify-smtp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
  });

  await t.test('POST /api/admin/email/verify-smtp ověří dynamické hodnoty v body', async () => {
    const res = await fetch(`${BASE}/api/admin/email/verify-smtp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        smtpHost: 'smtp.seznam.cz',
        smtpPort: 465,
        smtpUser: '',
        smtpPass: '',
        simulationMode: true
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.simulated, true);
    assert.equal(data.host, 'smtp.seznam.cz');
  });

  await t.test('verifySmtp() vrací simulated: true pokud chybí heslo', async () => {
    const res = await verifySmtp({
      smtpHost: 'smtp.seznam.cz',
      smtpPort: 465,
      smtpUser: 'test@seznam.cz',
      smtpPass: ''
    });
    assert.equal(res.ok, true);
    assert.equal(res.simulated, true);
  });

  await t.test('GET /api/admin/email/reveal-pass bez superadmina vrátí 403', async () => {
    const res = await fetch(`${BASE}/api/admin/email/reveal-pass`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: pepikCookie
      }
    });
    assert.equal(res.status, 403);
  });

  await t.test('GET /api/admin/email/reveal-pass pro superadmina vrátí uložené heslo aplikace', async () => {
    saveEmailConfig({ smtpPass: 'secret-app-password-123' });
    const res = await fetch(`${BASE}/api/admin/email/reveal-pass`, {
      headers: {
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.smtpPass, 'secret-app-password-123');
  });

  await t.test('POST /api/admin/email/config zachová existující heslo při prázdném nebo maskovaném vstupu', async () => {
    saveEmailConfig({ smtpPass: 'secret-app-password-123' });
    const res = await fetch(`${BASE}/api/admin/email/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        smtpPass: '••••••••••••••••',
        senderName: 'Aktualizovaný Tým'
      })
    });
    assert.equal(res.status, 200);
    const cfg = getEmailConfig();
    assert.equal(cfg.smtpPass, 'secret-app-password-123');
    assert.equal(cfg.senderName, 'Aktualizovaný Tým');
  });

  await t.test('updateEnvFile() bezpečně zapisuje a aktualizuje klíče v dočasném souboru', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const tmpEnv = path.join(os.tmpdir(), `test-env-${Date.now()}.env`);
    try {
      fs.writeFileSync(tmpEnv, 'PORT=3000\nEVENT_NAME=Test\n', 'utf8');
      updateEnvFile({ SMTP_USER: 'test@example.com', SMTP_PASS: 'app-pass-test' }, tmpEnv);
      const content = fs.readFileSync(tmpEnv, 'utf8');
      assert.ok(content.includes('SMTP_USER=test@example.com'));
      assert.ok(content.includes('SMTP_PASS=app-pass-test'));
      assert.ok(content.includes('PORT=3000'));

      // Test aktualizace existujícího klíče
      updateEnvFile({ SMTP_USER: 'updated@example.com' }, tmpEnv);
      const updatedContent = fs.readFileSync(tmpEnv, 'utf8');
      assert.ok(updatedContent.includes('SMTP_USER=updated@example.com'));
    } finally {
      try { fs.unlinkSync(tmpEnv); } catch {}
    }
  });

  await t.test('POST /api/admin/email/verify-smtp s maskovaným heslem použije existující heslo', async () => {
    saveEmailConfig({ smtpPass: 'mocked-pass', simulationMode: true });
    const res = await fetch(`${BASE}/api/admin/email/verify-smtp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie
      },
      body: JSON.stringify({
        smtpHost: 'smtp.gmail.com',
        smtpPort: 465,
        smtpPass: '••••••••••••••••',
        simulationMode: true
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.simulated, true);
  });
});

