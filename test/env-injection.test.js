import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import nodemailer from 'nodemailer';
import { updateEnvFile } from '../src/config.js';
import { db, kvGet, kvSet, saveEmailConfig } from '../src/db.js';
import { senderOf } from '../src/email.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'BANK_ACCOUNT', 'ALLOW_DEV_LOGIN'];
const INITIAL = '# comment\nPORT=3000\nSMTP_FROM=old@test.local\nEVENT_NAME=Test\n';
const CONTROL = ['\n', '\r', '\r\n', '\0', '\v', '\f', '\x1b', '\x7f', '\u0085', '\u2028', '\u2029'];

/** Runs fn with a temporary .env file; restores process.env afterwards. */
async function withTempEnv(initial, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-env-'));
  const file = path.join(dir, 'test.env');
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  fs.writeFileSync(file, initial, 'utf8');
  try {
    await fn(file, () => fs.readFileSync(file, 'utf8'));
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('updateEnvFile() nedovolí přidat ani změnit jiný řádek .env (#366)', async (t) => {
  await t.test('odmítne řídicí znaky a nezmění soubor ani process.env, ani když je chybná jen jedna hodnota', () => withTempEnv(INITIAL, (file, read) => {
    process.env.SMTP_HOST = 'before.test.local';
    for (const ch of CONTROL) {
      assert.throws(() => updateEnvFile({ SMTP_HOST: 'after.test.local', SMTP_FROM: `a@test.local${ch}ALLOW_DEV_LOGIN=1` }, file), (err) => {
        assert.doesNotMatch(err.message, /ALLOW_DEV_LOGIN|a@test\.local/);
        return true;
      }, JSON.stringify(ch));
      assert.equal(read(), INITIAL);
      assert.equal(process.env.SMTP_HOST, 'before.test.local');
    }
  }));

  await t.test('odmítne neplatný název proměnné a neplatný typ hodnoty', () => withTempEnv(INITIAL, (file, read) => {
    for (const updates of [{ 'SMTP_HOST=x\nALLOW_DEV_LOGIN': '1' }, { smtp_host: 'x' }, { '': 'x' }, { SMTP_HOST: { a: 1 } }, { SMTP_HOST: ['x'] }]) {
      assert.throws(() => updateEnvFile(updates, file));
      assert.equal(read(), INITIAL);
    }
  }));

  await t.test('zapsaná hodnota se po restartu přečte beze změny', () => withTempEnv(INITIAL, (file, read) => {
    const values = [
      'plain-value', 'with space', ' edges ', 'pass#word', '#start', 'a "quoted" name', '"whole"', "'single'", '"open', "it's # here",
      'say "x" # it', 'back\\slash\\', 'a\\nb', 'a\\nb#c', '$HOME', 'a=b=c', '`tick`#"', 'Tým – Příliš žluťoučký 🏕️', '', 465,
    ];
    for (const value of values) {
      updateEnvFile({ SMTP_PASS: value, SMTP_USER: 'next@test.local' }, file);
      const parsed = { ...parseEnv(read()) };
      assert.equal(parsed.SMTP_PASS, String(value), JSON.stringify(value));
      assert.equal(process.env.SMTP_PASS, String(value));
      assert.deepEqual(Object.keys(parsed).sort(), ['EVENT_NAME', 'PORT', 'SMTP_FROM', 'SMTP_PASS', 'SMTP_USER']);
      assert.equal(parsed.EVENT_NAME, 'Test');
      assert.equal(parsed.SMTP_USER, 'next@test.local');
    }
    assert.ok(read().startsWith('# comment\nPORT=3000\n'));
  }));

  await t.test('hodnotu, kterou .env neumí zapsat, odmítne místo tichého zkrácení', () => withTempEnv(INITIAL, (file, read) => {
    assert.throws(() => updateEnvFile({ SMTP_PASS: '"a\'b`c#d' }, file), /SMTP_PASS/);
    assert.equal(read(), INITIAL);
  }));

  await t.test('dvakrát uvedená proměnná platí po zápisu s novou hodnotou', () => withTempEnv('SMTP_FROM=a\nSMTP_FROM=b\n', (file, read) => {
    updateEnvFile({ SMTP_FROM: 'c' }, file);
    assert.deepEqual({ ...parseEnv(read()) }, { SMTP_FROM: 'c' });
  }));

  await t.test('nerozbije víceřádkovou hodnotu jiné proměnné', () => {
    const initial = 'NOTE="first\nSMTP_FROM=inside\nlast"\n';
    return withTempEnv(initial, (file, read) => {
      assert.throws(() => updateEnvFile({ SMTP_FROM: 'c' }, file));
      assert.equal(read(), initial);
    });
  });
});

test('saveEmailConfig() při odmítnuté hodnotě neuloží nic (#366)', () => {
  const stored = kvGet('email_config', null);
  try {
    for (const bad of [{ senderEmail: 'x@test.local\nALLOW_DEV_LOGIN=1' }, { bankAccount: '1/0100\rX=1' }, { smtpPass: 'a\0b' }, { smtpHost: { a: 1 } }]) {
      assert.throws(() => saveEmailConfig({ senderName: 'Half saved', ...bad }));
      assert.deepEqual(kvGet('email_config', null), stored);
    }
  } finally {
    if (stored) kvSet('email_config', stored);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  }
});

test('POST /email/config přijme jen známé klíče podle role (#366)', async (t) => {
  const stored = kvGet('email_config', null);
  const mailer = `env-mailer-${process.pid}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_email, access_admin, is_test, created_at)
    VALUES (?, 'Env Mailer', 'admin', 'active', '["first_name"]', 1, 1, 1, datetime('now'))
  `).run(mailer);
  t.after(() => {
    db.prepare('DELETE FROM users WHERE email = ?').run(mailer);
    if (stored) kvSet('email_config', stored);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  });
  saveEmailConfig({ simulationMode: true, smtpPass: 'stored-pass', senderName: 'Before', relays: { team: { url: 'https://script.google.com/x', secret: 'stored-secret' } } });

  const login = async (email) => {
    const res = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie');
  };
  const cookies = { admin: await login(mailer), superadmin: await login('superadmin@test.local') };
  const save = async (role, body) => {
    const res = await fetch(`${BASE}/api/admin/email/config`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookies[role] }, body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const refused = async (role, body, status) => {
    const before = kvGet('email_config', null);
    const res = await save(role, body);
    assert.equal(res.status, status, JSON.stringify(body));
    assert.ok(res.data.error);
    assert.doesNotMatch(res.data.error, /ALLOW_DEV_LOGIN|hidden-value/);
    assert.deepEqual(kvGet('email_config', null), before, `nothing saved: ${JSON.stringify(body)}`);
  };

  await t.test('řádek navíc a řídicí znaky → 400 a nic se neuloží', async () => {
    for (const key of ['senderEmail', 'senderName', 'bankAccount']) {
      for (const ch of CONTROL) await refused('admin', { defaultAmount: 1, [key]: `x@test.local${ch}ALLOW_DEV_LOGIN=1` }, 400);
    }
    for (const key of ['smtpHost', 'smtpUser', 'smtpPass']) await refused('superadmin', { [key]: 'hidden-value\nALLOW_DEV_LOGIN=1' }, 400);
    for (const key of ['url', 'secret', 'replyTo', 'fromName']) await refused('superadmin', { relays: { team: { [key]: 'hidden-value\nX: 1' } } }, 400);
    await refused('superadmin', { senderName: 'After', smtpPass: 'hidden-value"\'`#x"' }, 400);
  });

  await t.test('chybný typ hodnoty → 400', async () => {
    for (const body of [
      { senderEmail: { a: 1 } }, { senderName: ['x'] }, { bankAccount: 5 }, { senderName: null }, { defaultAmount: 'abc' }, { defaultAmount: -1 },
      { ticketPricing: 'x' }, { ticketPricing: { VIP: {} } }, { simulationMode: 'false' }, { simulationMode: 0 }, { simulationMode: null }, { autoConfirmEnabled: 'true' },
    ]) await refused('admin', body, 400);
    for (const body of [{ smtpPort: 0 }, { smtpPort: '465\nX=1' }, { smtpPort: 70000 }, { smtpPass: { a: 1 } }, { sendMethod: 'other' }, { relays: [] }, { relays: { team: 'x' } }]) {
      await refused('superadmin', body, 400);
    }
  });

  await t.test('admin bez superadmina nezmění odesílání ani schránky', async () => {
    for (const body of [{ smtpHost: 'x' }, { smtpPort: 1 }, { smtpUser: 'x' }, { smtpPass: 'x' }, { sendMethod: 'smtp' }, { relays: {} }]) {
      await refused('admin', { senderName: 'After', ...body }, 403);
    }
  });

  await t.test('neznámé klíče se ignorují, povolené se uloží', async () => {
    const res = await save('admin', {
      senderName: 'Tým "MC" # 1', senderEmail: 'team@test.local', bankAccount: '19-123/0100', defaultAmount: 900, ticketPricing: { Student: 450, Other: 1 },
      smtpSecure: false, hasSmtpPass: true, mailChannels: {}, evil: 'x\ny',
    });
    assert.equal(res.status, 200);
    const cfg = kvGet('email_config', {});
    assert.equal(cfg.senderName, 'Tým "MC" # 1');
    assert.equal(cfg.senderEmail, 'team@test.local');
    assert.equal(cfg.bankAccount, '19-123/0100');
    assert.equal(cfg.defaultAmount, 900);
    assert.equal(cfg.ticketPricing.Student, 450);
    assert.equal(cfg.smtpSecure, true);
    assert.equal(cfg.simulationMode, true);
    assert.equal(cfg.smtpPass, 'stored-pass');
    assert.equal(cfg.relays.team.secret, 'stored-secret');
    for (const key of ['hasSmtpPass', 'mailChannels', 'evil']) assert.equal(key in cfg, false, key);
    assert.equal('Other' in cfg.ticketPricing, false);
  });

  await t.test('celý formulář Pošta → Nastavení jde uložit, maskovaná hesla zůstanou', async () => {
    const relay = { url: '', secret: '', fromName: '' };
    const res = await save('superadmin', {
      smtpHost: 'smtp.test.local', smtpPort: 587, smtpUser: '', smtpPass: '••••••••••••••••', senderName: 'After', senderEmail: '', bankAccount: '123456789/0100',
      defaultAmount: 800, ticketPricing: { Standard: 800, Student: 500, VIP: 1500 }, autoConfirmEnabled: false, simulationMode: true, sendMethod: 'relay',
      relays: { lecturers: relay, forms: { ...relay, replyTo: 'r@test.local' }, team: { ...relay, url: 'https://script.google.com/y', secret: '••••••••' } },
    });
    assert.equal(res.status, 200, res.data.error);
    const cfg = kvGet('email_config', {});
    assert.equal(cfg.smtpPass, 'stored-pass');
    assert.equal(cfg.smtpPort, 587);
    assert.equal(cfg.autoConfirmEnabled, false);
    assert.equal(cfg.relays.team.secret, 'stored-secret');
    assert.equal(cfg.relays.team.url, 'https://script.google.com/y');
    assert.equal(cfg.relays.forms.replyTo, 'r@test.local');
  });
});

test('Jméno odesílatele s uvozovkami nezmění adresu v hlavičce From (#366)', async () => {
  // streamTransport only renders the message to a buffer, nothing is sent.
  const render = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const from = senderOf({ senderName: 'MC" <other@test.local>, "x', senderEmail: 'team@test.local' });
  const { envelope, message } = await render.sendMail({ from, to: 'a@test.local', subject: 's', text: 't' });
  assert.equal(envelope.from, 'team@test.local');
  assert.match(message.toString(), /^From: "MC\\" <other@test\.local>, \\"x" <team@test\.local>\r?$/m);
});
