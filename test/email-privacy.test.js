// Pošta: ověření spojení jen pro superadmina, náhled a test bez skrytých sloupců, účastník dostane úplný e-mail (#367).
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import express from 'express';
import { compileEmail } from '../src/email.js';
import { emailRouter } from '../src/routes/admin/email.routes.js';
import { db, getRegistration, insertRegistration, deleteRegistration, kvGet, kvSet, saveEmailConfig } from '../src/db.js';
import { deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import * as payments from '../src/db/repos/payments.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
// Letters only: digits of the run id could contain one of the amounts searched for in the e-mails.
const RUN = `${process.pid}${Date.now()}`.replace(/\d/g, (d) => 'abcdefghij'[d]);
const PERSON = { first_name: 'Hynekxq', last_name: 'Vilemxq', email: `hidden-${RUN}@test.local` };
const PRICING = { Standard: 811, Student: 522, VIP: 1533 };
const TEMPLATE = {
  customSubject: '{{first_name}} {{last_name}} {{amount}}',
  customBody: 'E={{email}} T={{ticket_type}} A={{amount}} P={{paid_amount}} D={{amount_due}} O={{overpayment}} {{qr_code}}',
};
const RELAY_SECRET = 'fake-relay-secret-1234567890';
const ENV_KEYS = [
  'EMAIL_RELAY_URL', 'EMAIL_RELAY_SECRET', 'EMAIL_RELAY_FORMS_URL', 'EMAIL_RELAY_FORMS_SECRET',
  'EMAIL_RELAY_LECTURERS_URL', 'EMAIL_RELAY_LECTURERS_SECRET', 'RAILWAY_PUBLIC_DOMAIN',
];

const listen = (server) => new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });

async function withCleanState(t) {
  const storedConfig = kvGet('email_config', null);
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  t.after(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
    if (storedConfig) kvSet('email_config', storedConfig);
    else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
  });
}

/** The real router with the given permissions; runs in this process, so only fake local mail servers are reachable. */
async function startRouter(t) {
  const state = { perms: {} };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { email: 'privacy-admin@test.local', name: 'Privacy' }; req.perms = state.perms; next(); });
  app.use(emailRouter);
  const server = http.createServer(app);
  const port = await listen(server);
  t.after(() => server.close());
  const post = async (path, body, perms) => {
    state.perms = perms;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  return post;
}

/** Fake Apps Script relay; keeps every payload. */
async function startRelay(t) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, account: 'relay@test.local', remainingQuota: 77 }));
    });
  });
  const port = await listen(server);
  t.after(() => server.close());
  return { received, url: `http://127.0.0.1:${port}/exec` };
}

const SUPER = { superadmin: true, canEmail: true, columns: ['first_name'] };
const admin = (...columns) => ({ superadmin: false, canEmail: true, columns });

function createPerson(t, extra = {}) {
  const id = insertRegistration({ form_id: 1, ...PERSON, ticket_type: 'Student', ...extra });
  t.after(() => { deleteRegistration(id); });
  return id;
}

function addPayment(t, registrationId, amount) {
  const importId = payments.insertImport({ fileName: `priv-${RUN}.xlsx`, docNumber: 'D', statementDate: '2099-11-20', rowCount: 0, formId: 1, actor: 'test' });
  const paymentId = payments.insertPayment({
    importId, rowNumber: 1, bookingDate: '2099-11-20', docNumber: 'X', text: 'test', payerKey: `priv-${RUN}`,
    amount, currency: 'CZK', fingerprint: `priv-${RUN}`, state: 'matched', method: 'manual',
  });
  payments.insertAllocation(paymentId, registrationId, amount);
  t.after(() => {
    db.prepare('DELETE FROM payment_allocations WHERE payment_id = ?').run(paymentId);
    db.prepare('DELETE FROM payments WHERE id = ?').run(paymentId);
    db.prepare('DELETE FROM payment_imports WHERE id = ?').run(importId);
  });
}

test('POST /email/verify-smtp smí jen superadmin (#367)', async (t) => {
  await t.test('admin s právem Pošta dostane 403 bez údajů o nastavení, superadmin projde', async () => {
    const email = `verify-${RUN}@test.local`;
    db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_email, access_admin, is_test, created_at)
      VALUES (?, 'Verify Mailer', 'admin', 'active', '[]', 1, 1, 1, datetime('now'))
    `).run(email);
    try {
      for (const [who, status] of [[email, 403], ['superadmin@test.local', 200]]) {
        const login = await fetch(`${BASE}/auth/dev/login`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: who }),
        });
        for (const body of [{}, { sendMethod: 'relay' }, { smtpHost: '127.0.0.1', smtpPort: 1, simulationMode: true }]) {
          const res = await fetch(`${BASE}/api/admin/email/verify-smtp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: login.headers.get('set-cookie') },
            body: JSON.stringify(body),
          });
          assert.equal(res.status, status, who);
          if (status === 403) assert.deepEqual(Object.keys(await res.json()), ['error']);
        }
      }
    } finally {
      db.prepare('DELETE FROM users WHERE email = ?').run(email);
    }
  });

  await withCleanState(t);
  process.env.RAILWAY_PUBLIC_DOMAIN = 'fake.test.local';
  const post = await startRouter(t);
  const relay = await startRelay(t);
  let connections = 0;
  const smtp = net.createServer((socket) => { connections += 1; socket.on('error', () => {}); socket.destroy(); });
  const smtpPort = await listen(smtp);
  t.after(() => smtp.close());
  const smtpConfig = { sendMethod: 'smtp', smtpHost: 'smtp.test.local', smtpPort: 465, smtpUser: 'box@test.local', smtpPass: 'stored-password', simulationMode: false, relays: {} };

  await t.test('odmítnutý admin nevyvolá žádné spojení na SMTP ani relay', async () => {
    saveEmailConfig(smtpConfig);
    process.env.EMAIL_RELAY_URL = relay.url;
    process.env.EMAIL_RELAY_SECRET = RELAY_SECRET;
    for (const body of [
      { smtpHost: '127.0.0.1', smtpPort, simulationMode: false },
      { smtpHost: '127.0.0.1', smtpPort, smtpPass: 'typed', simulationMode: false },
      { sendMethod: 'relay' },
    ]) {
      assert.equal((await post('/email/verify-smtp', body, admin('email'))).status, 403);
    }
    assert.equal(connections, 0);
    assert.equal(relay.received.length, 0);
  });

  await t.test('uložené heslo nejde na jiný server, nově zadané heslo ano', async () => {
    saveEmailConfig(smtpConfig);
    for (const smtpPass of [undefined, '', '   ', '********', '••••••••••••••••', '•••']) {
      const res = await post('/email/verify-smtp', { smtpHost: '127.0.0.1', smtpPort, smtpPass, simulationMode: false }, SUPER);
      assert.equal(res.status, 400);
      assert.match(res.data.error, /heslo/i);
    }
    assert.equal(connections, 0);
    const typed = await post('/email/verify-smtp', { smtpHost: '127.0.0.1', smtpPort, smtpPass: 'typed-password', simulationMode: false }, SUPER);
    assert.equal(typed.status, 400, 'fake server hangs up');
    assert.equal(connections, 1);
  });

  await t.test('stejný server s maskovaným heslem se ověří a port z formuláře platí i sám', async () => {
    saveEmailConfig({ ...smtpConfig, smtpHost: '127.0.0.1', smtpPort: 1 });
    const before = connections;
    await post('/email/verify-smtp', { smtpHost: ' 127.0.0.1 ', smtpPort: String(smtpPort), smtpUser: 'box@test.local', smtpPass: '••••••••••••••••', simulationMode: false }, SUPER);
    assert.equal(connections, before + 1);
    await post('/email/verify-smtp', { smtpPort }, SUPER);
    assert.equal(connections, before + 2);
    const simulated = await post('/email/verify-smtp', { simulationMode: true }, SUPER);
    assert.equal(simulated.data.simulated, true);
    assert.equal(connections, before + 2);
  });

  await t.test('zvolený relay se ověří, i když uložené SMTP není vyplněné', async () => {
    const stored = { ...smtpConfig, smtpUser: '', smtpPass: '' };
    kvSet('email_config', stored);
    const res = await post('/email/verify-smtp', { sendMethod: 'relay' }, SUPER);
    assert.equal(res.data.simulated, false);
    assert.equal(res.data.channels.team.user, 'relay@test.local');
    assert.deepEqual(kvGet('email_config'), stored, 'ověření nic neukládá');
  });

  await t.test('uložené heslo relaye nejde na jinou URL Apps Script', async (st) => {
    const urls = [];
    const realFetch = globalThis.fetch;
    st.after(() => { globalThis.fetch = realFetch; });
    globalThis.fetch = async (url, opts) => {
      if (!String(url).startsWith('https://script.google.com/')) return realFetch(url, opts);
      urls.push([String(url), JSON.parse(opts.body).secret]);
      return new Response(JSON.stringify({ ok: true, account: 'relay@test.local', remainingQuota: 5 }));
    };
    const mine = 'https://script.google.com/macros/s/mine/exec';
    const other = 'https://script.google.com/macros/s/other/exec';
    saveEmailConfig({ relays: { team: { url: mine, secret: RELAY_SECRET } } });
    for (const secret of [undefined, '', '••••••••']) {
      const res = await post('/email/verify-relay', { channel: 'team', url: other, secret }, SUPER);
      assert.equal(res.status, 400);
      assert.match(res.data.error, /heslo/i);
    }
    assert.deepEqual(urls, []);
    assert.equal((await post('/email/verify-relay', { channel: 'team', url: mine, secret: '••••••••' }, SUPER)).status, 200);
    assert.equal((await post('/email/verify-relay', { channel: 'team', url: other, secret: 'typed-secret' }, SUPER)).status, 200);
    assert.deepEqual(urls, [[mine, RELAY_SECRET], [other, 'typed-secret']]);
  });
});

test('Náhled a testovací e-mail neprozradí skryté sloupce (#367)', async (t) => {
  await withCleanState(t);
  saveEmailConfig({ simulationMode: true, sendMethod: 'smtp', ticketPricing: PRICING, defaultAmount: 844 });
  const post = await startRouter(t);
  const student = createPerson(t);
  const vip = createPerson(t, { ticket_type: 'VIP' });
  const priced = createPerson(t, { total_price: '1477' });
  addPayment(t, priced, 300);

  const SECRETS = [PERSON.first_name, PERSON.last_name, PERSON.email, 'Student', 'VIP', ...Object.values(PRICING), 844, 1477, 1177, 300].map(String);
  const preview = async (registrationId, ...columns) => {
    const res = await post('/email/preview', { registrationId, ...TEMPLATE }, admin(...columns));
    assert.equal(res.status, 200);
    return res.data.preview;
  };
  // base64 of the QR image could contain a short number by chance
  const visible = (p) => JSON.stringify({ ...p, html: p.html.replace(/data:image[^"]*/g, ''), qrDataUrl: '', qrCodeDataUrl: '' });
  const assertHidden = (p, secrets = SECRETS) => { for (const s of secrets) assert.equal(visible(p).includes(s), false, s); };

  await t.test('bez práv na sloupce není v odpovědi jméno, e-mail, typ vstupenky ani částka', async () => {
    for (const id of [student, vip, priced]) {
      const p = await preview(id);
      assertHidden(p);
      assert.equal(p.amount, null);
      assert.equal(p.spayd, '');
      assert.equal(p.qrDataUrl, null);
      assert.ok(p.text.includes('A={{amount}}') && p.text.includes('{{qr_code}}'), p.text);
      assert.ok(p.html.includes(`#${getRegistration(id).seq_id}`));
    }
  });

  await t.test('typ vstupenky nejde odvodit: náhledy dvou typů se liší jen číslem přihlášky', async () => {
    const normalize = (p, id) => visible(p).replaceAll(p.vs, 'VS').replaceAll(`#${getRegistration(id).seq_id}.`, '#N.');
    for (const cols of [[], ['total_price', 'payment_status'], ['first_name', 'last_name', 'email']]) {
      assert.equal(normalize(await preview(student, ...cols), student), normalize(await preview(vip, ...cols), vip));
    }
  });

  await t.test('každý sloupec odemkne jen svůj údaj', async () => {
    const onlyEmail = await preview(student, 'email');
    assert.ok(onlyEmail.html.includes(`pro účastníka ${PERSON.email}`));
    assertHidden(onlyEmail, SECRETS.filter((s) => s !== PERSON.email));

    const ticket = await preview(priced, 'ticket_type');
    assert.equal(ticket.amount, null, 'cena podle typu by tu byla nesprávná');
    assertHidden(ticket, ['522', '1477', '1177']);

    const noPayments = await preview(priced, 'total_price');
    assert.equal(noPayments.amount, 1477);
    assert.equal(noPayments.spayd, '');
    assertHidden(noPayments, ['1177', '300', PERSON.first_name, 'Student']);

    const lastName = await preview(priced, 'total_price', 'payment_status', 'last_name');
    assert.ok(lastName.spayd.includes('*AM:1177.00*'));
    assert.ok(lastName.spayd.includes(`*MSG:${PERSON.last_name} - MC*`));
    assertHidden(lastName, [PERSON.first_name, PERSON.email, 'Student']);

    const noName = await preview(student, 'total_price', 'payment_status', 'ticket_type');
    assert.equal(noName.amount, 522);
    assert.ok(noName.spayd.includes(`*MSG:${getRegistration(student).seq_id} - MC*`));
    assertHidden(noName, [PERSON.first_name, PERSON.last_name, PERSON.email]);
  });

  await t.test('správce se všemi právy vidí přesně to, co dostane účastník', async () => {
    const p = await preview(priced, 'first_name', 'last_name', 'email', 'ticket_type', 'total_price', 'payment_status');
    const full = await compileEmail({ template: { subject: TEMPLATE.customSubject, body: TEMPLATE.customBody }, registration: getRegistration(priced) });
    assert.equal(p.html, full.html);
    assert.equal(p.spayd, full.spayd);
  });

  await t.test('testovací e-mail na vlastní adresu ani odpověď nenesou skryté údaje', async (st) => {
    const relay = await startRelay(st);
    process.env.EMAIL_RELAY_URL = relay.url;
    process.env.EMAIL_RELAY_SECRET = RELAY_SECRET;
    process.env.RAILWAY_PUBLIC_DOMAIN = 'fake.test.local';
    saveEmailConfig({ simulationMode: false, sendMethod: 'relay', relays: {} });
    const res = await post('/email/test', { registrationId: priced, targetEmail: `own-${RUN}@test.local`, ...TEMPLATE }, admin());
    assert.equal(res.status, 200);
    const sent = relay.received.at(-1);
    assert.equal(sent.to, `own-${RUN}@test.local`);
    assert.equal(sent.html.includes('data:image'), false);
    for (const s of [PERSON.first_name, PERSON.last_name, PERSON.email, 'Student', '522', '1477', '1177']) {
      assert.equal(JSON.stringify([res.data, sent.subject, sent.text, sent.html]).includes(s), false, s);
    }
  });

  await t.test('hromadná rozesílka omezeného správce: účastník dostane svou adresu, částku i QR beze změny', async (st) => {
    const relay = await startRelay(st);
    process.env.EMAIL_RELAY_URL = relay.url;
    process.env.EMAIL_RELAY_SECRET = RELAY_SECRET;
    process.env.RAILWAY_PUBLIC_DOMAIN = 'fake.test.local';
    saveEmailConfig({ simulationMode: false, sendMethod: 'relay', relays: {} });
    const body = 'K úhradě {{amount_due}} z {{amount}} {{qr_code}}';
    for (const [id, columns, amount] of [[priced, ['email', 'total_price'], 1477], [student, ['email'], 522]]) {
      const res = await post('/email/send-bulk', { recipientIds: [id], customSubject: 'Platba', customBody: body }, admin(...columns));
      try {
        assert.equal(res.data.sent, 1);
        const sent = relay.received.at(-1);
        const full = await compileEmail({ template: { subject: 'Platba', body }, registration: getRegistration(id) });
        assert.equal(sent.to, PERSON.email);
        assert.ok(sent.html.includes(`pro účastníka ${PERSON.email}`));
        assert.ok(sent.html.includes(`src="${full.qrDataUrl}"`), 'QR platba je stejná jako v neomezeném e-mailu');
        assert.ok(sent.text.includes(`z ${amount} `));
      } finally {
        deleteEmailCampaign(res.data.campaignId, 'test-367');
      }
    }
  });

  await t.test('#525: rozesílka potvrzená v jiném režimu simulace nic neodešle, bez pole běží jako dosud', async (st) => {
    const relay = await startRelay(st);
    process.env.EMAIL_RELAY_URL = relay.url;
    process.env.EMAIL_RELAY_SECRET = RELAY_SECRET;
    const campaigns = () => db.prepare('SELECT COUNT(*) AS n FROM email_campaigns').get().n;
    const send = (extra) => post('/email/send-bulk', { recipientIds: [student], customSubject: 'Info', customBody: 'x', ...extra }, admin('email'));
    for (const simulationMode of [false, true]) {
      saveEmailConfig({ simulationMode: !simulationMode, sendMethod: 'relay', relays: {} });
      const asked = await send({ expectedCount: -1 });
      assert.deepEqual([asked.status, asked.data.simulated], [409, !simulationMode]);
      saveEmailConfig({ simulationMode, sendMethod: 'relay', relays: {} }); // jiný správce přepnul simulaci při otevřeném dialogu
      const before = campaigns();
      relay.received.length = 0;
      const refused = await send({ expectedCount: 1, expectedSimulated: asked.data.simulated });
      assert.deepEqual([refused.status, refused.data.code, refused.data.count, refused.data.simulated], [409, 'SIMULATION_CHANGED', 1, simulationMode]);
      assert.deepEqual([relay.received.length, campaigns()], [0, before], 'nic neodešlo ani se nezapsalo');
      for (const extra of [{ expectedCount: 1, expectedSimulated: simulationMode }, {}]) {
        const res = await send(extra);
        deleteEmailCampaign(res.data.campaignId, 'test-525');
        assert.deepEqual([res.data.sent, res.data.simulated], [1, simulationMode]);
      }
      assert.equal(relay.received.length, simulationMode ? 0 : 2);
    }
  });
});
