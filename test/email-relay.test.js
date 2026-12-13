import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTransporter, sendEmail, verifySmtp } from '../src/email.js';

const SECRET = 'test-relay-secret-1234567890';

/**
 * Fake Google Apps Script web app: POST /exec runs the script and answers 302 to a
 * GET URL with the JSON output (same as script.google.com does).
 */
function startFakeRelay() {
  const received = [];
  let nextOutput = null;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/exec') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const payload = JSON.parse(body);
        received.push(payload);
        let output;
        if (payload.secret !== SECRET) output = { ok: false, error: 'Neplatné heslo relay.' };
        else if (payload.action === 'ping') output = { ok: true, account: 'relay@example.com', remainingQuota: 97 };
        else output = { ok: true };
        nextOutput = output;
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
    if (req.method === 'POST' && req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>Přihlášení Google</html>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, received, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const liveConfig = {
  simulationMode: false,
  smtpUser: 'mc@example.com',
  smtpPass: 'app-pass',
  senderName: 'MC 2027 Tým',
  senderEmail: 'mc@example.com'
};

test('E-mail relay přes Google Apps Script', async (t) => {
  const relay = await startFakeRelay();
  const prevUrl = process.env.EMAIL_RELAY_URL;
  const prevSecret = process.env.EMAIL_RELAY_SECRET;
  const prevRailway = process.env.RAILWAY_PUBLIC_DOMAIN;
  process.env.EMAIL_RELAY_URL = `${relay.base}/exec`;
  process.env.EMAIL_RELAY_SECRET = SECRET;
  process.env.RAILWAY_PUBLIC_DOMAIN = 'mcadmin-test.up.railway.app'; // real sending is allowed only on Railway

  t.after(() => {
    if (prevRailway === undefined) delete process.env.RAILWAY_PUBLIC_DOMAIN; else process.env.RAILWAY_PUBLIC_DOMAIN = prevRailway;
    if (prevUrl === undefined) delete process.env.EMAIL_RELAY_URL; else process.env.EMAIL_RELAY_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.EMAIL_RELAY_SECRET; else process.env.EMAIL_RELAY_SECRET = prevSecret;
    relay.server.close();
  });

  await t.test('sendEmail() pošle e-mail přes relay místo SMTP', async () => {
    const res = await sendEmail({
      to: 'lektor@example.com',
      subject: 'Potvrzení',
      html: '<p>Ahoj</p>',
      text: 'Ahoj',
      config: liveConfig
    });
    assert.equal(res.ok, true);
    assert.equal(res.simulated, false);
    assert.ok(res.messageId);
    const sent = relay.received.at(-1);
    assert.deepEqual(sent, {
      secret: SECRET,
      action: 'send',
      to: 'lektor@example.com',
      subject: 'Potvrzení',
      html: '<p>Ahoj</p>',
      text: 'Ahoj',
      fromName: 'MC 2027 Tým',
      fromEmail: '',
      replyTo: 'mc@example.com'
    });
  });

  await t.test('chyba z relay (špatné heslo) se propíše jako výjimka', async () => {
    process.env.EMAIL_RELAY_SECRET = 'wrong-secret';
    try {
      await assert.rejects(
        sendEmail({ to: 'a@example.com', subject: 's', html: 'h', text: 't', config: liveConfig }),
        /Neplatné heslo relay/
      );
    } finally {
      process.env.EMAIL_RELAY_SECRET = SECRET;
    }
  });

  await t.test('relay bez JSON odpovědi (přístup není „Kdokoli“) hlásí srozumitelnou chybu', async () => {
    process.env.EMAIL_RELAY_URL = `${relay.base}/login`;
    try {
      await assert.rejects(
        sendEmail({ to: 'a@example.com', subject: 's', html: 'h', text: 't', config: liveConfig }),
        /Kdokoli/
      );
    } finally {
      process.env.EMAIL_RELAY_URL = `${relay.base}/exec`;
    }
  });

  await t.test('verifySmtp() ověří relay a vrátí účet a zbývající kvótu', async () => {
    const res = await verifySmtp(liveConfig);
    assert.equal(res.ok, true);
    assert.equal(res.simulated, false);
    assert.match(res.host, /Apps Script/);
    assert.deepEqual(res.channels.team, { user: 'relay@example.com', remainingQuota: 97 });
    assert.equal(relay.received.at(-1).action, 'ping');
  });

  await t.test('simulační režim má přednost před relay', async () => {
    const before = relay.received.length;
    const transporter = createTransporter({ ...liveConfig, simulationMode: true });
    assert.equal(transporter.isSimulation, true);
    const res = await sendEmail({ to: 'a@example.com', subject: 's', html: 'h', text: 't', config: { ...liveConfig, simulationMode: true } });
    assert.equal(res.simulated, true);
    assert.equal(relay.received.length, before);
  });

  await t.test('bez EMAIL_RELAY_URL zůstává SMTP transport', () => {
    delete process.env.EMAIL_RELAY_URL;
    try {
      const transporter = createTransporter(liveConfig);
      assert.equal(transporter.isSimulation, false);
      assert.notEqual(transporter.isRelay, true);
    } finally {
      process.env.EMAIL_RELAY_URL = `${relay.base}/exec`;
    }
  });
});
