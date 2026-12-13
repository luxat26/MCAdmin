import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { sendEmail, verifySmtp, sendAutoConfirmEmail } from '../src/email.js';
import { sendLecturerMagicLinkEmail } from '../src/services/lecturer-email.service.js';
import { getEmailConfig, saveEmailConfig } from '../src/db.js';
import { describeChannels, fromNameOf, mergeRelaySettings, resolveRelay } from '../src/domain/mail-channels.js';
import fs from 'node:fs';

const TEAM_SECRET = 'team-relay-secret-1234567890';
const FORMS_SECRET = 'forms-relay-secret-1234567890';

/** Fake Apps Script web app (POST /exec → 302 → GET /echo with JSON), one per Google account. */
function startFakeRelay(secret, account) {
  const received = [];
  let nextOutput = null;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/exec') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const payload = JSON.parse(body);
        received.push(payload);
        if (payload.secret !== secret) nextOutput = { ok: false, error: 'Neplatné heslo relay.' };
        else if (payload.action === 'ping') nextOutput = { ok: true, account, remainingQuota: account.startsWith('forms') ? 88 : 99 };
        else nextOutput = { ok: true };
        res.writeHead(302, { Location: '/echo' });
        res.end();
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/echo') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(nextOutput));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, received, url: `http://127.0.0.1:${server.address().port}/exec` });
    });
  });
}

const liveConfig = {
  simulationMode: false,
  smtpUser: 'info@example.com',
  smtpPass: 'app-pass',
  senderName: 'MC Tým',
  senderEmail: 'info@example.com'
};

const ENV_KEYS = ['EMAIL_RELAY_URL', 'EMAIL_RELAY_SECRET', 'EMAIL_RELAY_FORMS_URL', 'EMAIL_RELAY_FORMS_SECRET', 'RAILWAY_PUBLIC_DOMAIN'];

test('E-mailové kanály: formuláře (forms) odděleně od týmové schránky (team)', async (t) => {
  const team = await startFakeRelay(TEAM_SECRET, 'info@example.com');
  const forms = await startFakeRelay(FORMS_SECRET, 'forms@example.com');
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const prevCfg = getEmailConfig();

  const setFormsRelay = () => {
    process.env.EMAIL_RELAY_FORMS_URL = forms.url;
    process.env.EMAIL_RELAY_FORMS_SECRET = FORMS_SECRET;
  };
  process.env.EMAIL_RELAY_URL = team.url;
  process.env.EMAIL_RELAY_SECRET = TEAM_SECRET;
  setFormsRelay();
  process.env.RAILWAY_PUBLIC_DOMAIN = 'mcadmin-test.up.railway.app'; // real transport only on Railway; relays here are fake

  t.after(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
    saveEmailConfig({
      simulationMode: prevCfg.simulationMode,
      smtpUser: prevCfg.smtpUser,
      smtpPass: prevCfg.smtpPass,
      senderEmail: prevCfg.senderEmail,
      senderName: prevCfg.senderName,
      autoConfirmEnabled: prevCfg.autoConfirmEnabled
    });
    team.server.close();
    forms.server.close();
  });

  await t.test('kanál forms jde přes forms relay s Reply-To na týmovou adresu', async () => {
    const teamBefore = team.received.length;
    const res = await sendEmail({ to: 'ucastnik@example.com', subject: 'Potvrzení', html: 'h', text: 't', config: liveConfig, channel: 'forms' });
    assert.equal(res.simulated, false);
    assert.equal(team.received.length, teamBefore);
    const sent = forms.received.at(-1);
    assert.equal(sent.action, 'send');
    assert.equal(sent.to, 'ucastnik@example.com');
    assert.equal(sent.replyTo, 'info@example.com');
  });

  await t.test('výchozí kanál team jde přes týmový relay s odpověďmi na E-mail odesílatele', async () => {
    const formsBefore = forms.received.length;
    await sendEmail({ to: 'ucastnik@example.com', subject: 'Rozesílka', html: 'h', text: 't', config: liveConfig });
    assert.equal(forms.received.length, formsBefore);
    const sent = team.received.at(-1);
    assert.equal(sent.action, 'send');
    assert.equal(sent.replyTo, 'info@example.com');
  });

  await t.test('bez EMAIL_RELAY_FORMS_* jde kanál forms přes týmový relay (beze změny chování)', async () => {
    delete process.env.EMAIL_RELAY_FORMS_URL;
    delete process.env.EMAIL_RELAY_FORMS_SECRET;
    try {
      const formsBefore = forms.received.length;
      await sendEmail({ to: 'a@example.com', subject: 's', html: 'h', text: 't', config: liveConfig, channel: 'forms' });
      assert.equal(forms.received.length, formsBefore);
      assert.equal(team.received.at(-1).to, 'a@example.com');
      assert.equal(team.received.at(-1).replyTo, 'info@example.com');
    } finally {
      setFormsRelay();
    }
  });

  await t.test('verifySmtp() ověří oba relaye a vrátí účet a kvótu každého', async () => {
    const res = await verifySmtp(liveConfig);
    assert.equal(res.method, 'relay');
    assert.deepEqual(res.channels.team, { user: 'info@example.com', remainingQuota: 99 });
    assert.deepEqual(res.channels.forms, { user: 'forms@example.com', remainingQuota: 88 });
  });

  await t.test('verifySmtp() bez forms relay nevrací údaje o kanálu forms', async () => {
    delete process.env.EMAIL_RELAY_FORMS_URL;
    try {
      const res = await verifySmtp(liveConfig);
      assert.equal(res.channels.forms, null);
    } finally {
      setFormsRelay();
    }
  });

  await t.test('automatické potvrzení registrace a lektorské e-maily používají kanál forms', async () => {
    saveEmailConfig({ ...liveConfig, autoConfirmEnabled: true });
    const teamBefore = team.received.length;

    const formsBeforeAuto = forms.received.length;
    const res = await sendAutoConfirmEmail({ first_name: 'Jana', last_name: 'Test', email: 'jana@example.com' });
    assert.ok(res, 'automatické potvrzení se má odeslat');
    assert.equal(forms.received.length, formsBeforeAuto + 1);
    assert.equal(forms.received.at(-1).to, 'jana@example.com');
    assert.equal(forms.received.at(-1).replyTo, 'info@example.com');

    await sendLecturerMagicLinkEmail({ email: 'lektor@example.com', lecturerName: 'Lektor', editUrl: 'https://example.com/x' });
    assert.equal(forms.received.at(-1).to, 'lektor@example.com');
    assert.equal(forms.received.at(-1).replyTo, 'info@example.com');

    assert.equal(team.received.length, teamBefore);
  });
});

test('E-mailové kanály: lektoři (lecturers) z Gmailu kolegyně, odpovědi jí', async (t) => {
  const LECT_SECRET = 'lecturers-relay-secret-1234567890';
  const forms = await startFakeRelay(FORMS_SECRET, 'forms@example.com');
  const lect = await startFakeRelay(LECT_SECRET, 'lektori@example.com');
  const keys = [...ENV_KEYS, 'EMAIL_RELAY_LECTURERS_URL', 'EMAIL_RELAY_LECTURERS_SECRET'];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const prevCfg = getEmailConfig();
  const setLecturersRelay = () => {
    process.env.EMAIL_RELAY_LECTURERS_URL = lect.url;
    process.env.EMAIL_RELAY_LECTURERS_SECRET = LECT_SECRET;
  };
  process.env.EMAIL_RELAY_URL = forms.url;
  process.env.EMAIL_RELAY_SECRET = FORMS_SECRET;
  process.env.EMAIL_RELAY_FORMS_URL = forms.url;
  process.env.EMAIL_RELAY_FORMS_SECRET = FORMS_SECRET;
  setLecturersRelay();
  process.env.RAILWAY_PUBLIC_DOMAIN = 'mcadmin-test.up.railway.app';
  saveEmailConfig({ ...liveConfig });

  t.after(() => {
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
    saveEmailConfig({
      simulationMode: prevCfg.simulationMode, smtpUser: prevCfg.smtpUser, smtpPass: prevCfg.smtpPass,
      senderEmail: prevCfg.senderEmail, senderName: prevCfg.senderName, autoConfirmEnabled: prevCfg.autoConfirmEnabled,
    });
    forms.server.close();
    lect.server.close();
  });

  await t.test('lektorské e-maily jdou přes relay lektorů bez Reply-To a bez cizí adresy odesílatele', async () => {
    const formsBefore = forms.received.length;
    await sendLecturerMagicLinkEmail({ email: 'lektor@example.com', lecturerName: 'Lektor', editUrl: 'https://example.com/x' });
    assert.equal(forms.received.length, formsBefore);
    const sent = lect.received.at(-1);
    assert.equal(sent.action, 'send');
    assert.equal(sent.to, 'lektor@example.com');
    assert.equal('replyTo' in sent, false);
    assert.equal(sent.fromEmail, '');
    assert.equal(sent.fromName, 'MC Tým');
  });

  await t.test('bez EMAIL_RELAY_LECTURERS_* jdou lektorské e-maily kanálem forms jako dřív', async () => {
    delete process.env.EMAIL_RELAY_LECTURERS_URL;
    delete process.env.EMAIL_RELAY_LECTURERS_SECRET;
    try {
      const lectBefore = lect.received.length;
      await sendLecturerMagicLinkEmail({ email: 'lektor2@example.com', lecturerName: 'L', editUrl: 'https://example.com/y' });
      assert.equal(lect.received.length, lectBefore);
      assert.equal(forms.received.at(-1).to, 'lektor2@example.com');
      assert.equal(forms.received.at(-1).replyTo, 'info@example.com');
    } finally {
      setLecturersRelay();
    }
  });

  await t.test('verifySmtp() vrátí účet a kvótu relay lektorů', async () => {
    const res = await verifySmtp(liveConfig);
    assert.deepEqual(res.channels.lecturers, { user: 'lektori@example.com', remainingQuota: 99 });
  });
});

test('E-mailové kanály: schránky nastavené v aplikaci mají přednost před Railway', async (t) => {
  const SECRET = 'settings-relay-secret-1234567890';
  const fromSettings = await startFakeRelay(SECRET, 'lektori@example.com');
  const keys = [...ENV_KEYS, 'EMAIL_RELAY_LECTURERS_URL', 'EMAIL_RELAY_LECTURERS_SECRET'];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.RAILWAY_PUBLIC_DOMAIN = 'mcadmin-test.up.railway.app';
  t.after(() => {
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
    fromSettings.server.close();
  });

  const relayCfg = {
    simulationMode: false, senderName: 'MC Tým', senderEmail: 'info@example.com', sendMethod: 'relay',
    relays: { lecturers: { url: fromSettings.url, secret: SECRET, replyTo: 'kacka@example.com' } },
  };

  await t.test('v režimu Apps Script není potřeba SMTP účet a odpovědi jdou na adresu ze schránky', async () => {
    const res = await sendEmail({ to: 'lektor@example.com', subject: 's', html: 'h', text: 't', config: relayCfg, channel: 'lecturers' });
    assert.equal(res.simulated, false);
    const sent = fromSettings.received.at(-1);
    assert.equal(sent.secret, SECRET);
    assert.equal(sent.fromEmail, '');
    assert.equal(sent.replyTo, 'kacka@example.com');
  });

  await t.test('jméno odesílatele jde nastavit pro každou schránku zvlášť', async () => {
    const named = { ...relayCfg, relays: { lecturers: { ...relayCfg.relays.lecturers, fromName: 'Kateřina – Mission Camp' } } };
    await sendEmail({ to: 'lektor@example.com', subject: 's', html: 'h', text: 't', config: named, channel: 'lecturers' });
    assert.equal(fromSettings.received.at(-1).fromName, 'Kateřina – Mission Camp');
    // Bez vlastního jména platí obecné „Jméno odesílatele“.
    await sendEmail({ to: 'lektor@example.com', subject: 's', html: 'h', text: 't', config: relayCfg, channel: 'lecturers' });
    assert.equal(fromSettings.received.at(-1).fromName, 'MC Tým');
    // Formuláře účastníků bez vlastního relaye jdou přes relay lektorů, ale se svým jménem.
    const formsNamed = { ...named, relays: { ...named.relays, forms: { fromName: 'MC 2027 Registrace' } } };
    assert.equal(resolveRelay(formsNamed, 'forms'), null);
    assert.equal(fromNameOf(formsNamed, 'forms'), 'MC 2027 Registrace');
    assert.equal(fromNameOf(formsNamed, 'team'), 'MC Tým');
  });

  await t.test('uložení schránek zachová jméno odesílatele a přehled ho vrací', () => {
    const merged = mergeRelaySettings({ lecturers: { url: 'u', secret: 's', fromName: 'Kateřina' } }, { lecturers: { url: 'u', secret: '••••••••' } });
    assert.equal(merged.lecturers.fromName, 'Kateřina');
    const cleared = mergeRelaySettings(merged, { lecturers: { fromName: '' } });
    assert.equal(cleared.lecturers.fromName, '');
    const described = describeChannels({ senderName: 'MC Tým', relays: merged }, {});
    assert.equal(described.lecturers.fromName, 'Kateřina');
    assert.equal(described.lecturers.fromNameSet, true);
    assert.equal(describeChannels({ senderName: 'MC Tým' }, {}).team.fromName, 'MC Tým');
    assert.match(fs.readFileSync('public/js/admin/windows/mail-channels.js', 'utf8'), /relayFromName-\$\{key\}/);
  });

  await t.test('schránka bez relaye v režimu Apps Script nepošle nic (Komunikace bez nastavení)', async () => {
    await assert.rejects(
      sendEmail({ to: 'x@example.com', subject: 's', html: 'h', text: 't', config: relayCfg, channel: 'team' }),
      /není nastaven Apps Script relay/,
    );
  });

  await t.test('režim SMTP bez SMTP účtu jen simuluje, i když jsou relaye nastavené', async () => {
    const before = fromSettings.received.length;
    const res = await sendEmail({ to: 'x@example.com', subject: 's', html: 'h', text: 't', config: { ...relayCfg, sendMethod: 'smtp' }, channel: 'lecturers' });
    assert.equal(res.simulated, true);
    assert.equal(fromSettings.received.length, before);
  });

  await t.test('mimo Railway se vždy jen simuluje', async () => {
    delete process.env.RAILWAY_PUBLIC_DOMAIN;
    const before = fromSettings.received.length;
    const res = await sendEmail({ to: 'x@example.com', subject: 's', html: 'h', text: 't', config: relayCfg, channel: 'lecturers' });
    assert.equal(res.simulated, true);
    assert.equal(fromSettings.received.length, before);
  });
});
