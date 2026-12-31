// #359, #362, #363, #368: ročníky, kiosek a SSE, lektorský portál a Pošta.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForm, db, deleteForm, deleteRegistration, insertRegistration, kvGet, kvSet, saveEmailConfig, tx } from '../src/db.js';
import { createCustomField, deleteCustomField } from '../src/db/repos/custom-fields.repo.js';
import { getFormRules, saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { importFromEdition } from '../src/db/repos/edition-import.repo.js';
import { ownRelay } from '../src/domain/mail-channels.js';
import { buildDefaultLecturerPortalSchema, validateLecturerPortalAnswer } from '../src/domain/lecturer-portal-schema.js';
import { buildLecturerReminderEmail } from '../src/services/lecturer-email.service.js';
import {
  broadcastPublicCardUpdate, closeAllSseClients, getPublicCardSseClientCount, registerPublicCardSseClient,
} from '../src/services/kiosk-events.service.js';
import { createRateLimiter } from '../src/routes/rate-limit.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function superApi() {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email: 'superadmin@test.local' }),
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  return async (method, url, body) => {
    const r = await fetch(`${BASE}/api/admin${url}`, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}

const mockStream = () => ({ req: { on() {} }, res: { ended: false, setHeader() {}, write() {}, end() { this.ended = true; } } });

test('#359: neexistující zdroj číselníků, pravidlo na nepoužitou otázku a úklid po smazání ročníku', async () => {
  const api = await superApi();
  const s = stamp();
  assert.throws(() => createForm({ slug: `g359-x-${s}`, title: 'X', cloneCatalogsFrom: 999999 }));
  assert.equal(db.prepare('SELECT 1 FROM forms WHERE slug = ?').get(`g359-x-${s}`), undefined);

  const a = createForm({ slug: `g359-a-${s}`, title: `A ${s}` });
  const b = createForm({ slug: `g359-b-${s}`, title: `B ${s}` });
  const fieldKey = createCustomField({ label: `Otázka ${s}`, type: 'text', formId: a });
  const synced = kvGet('synced_view_sheets', []);
  try {
    const rule = (key) => ({ enabled: true, when: { field: key, op: 'eq', value: 'x' }, then: [{ action: 'hide', fields: ['diet'] }] });
    assert.equal((await api('PUT', `/forms/${b}/rules`, { rules: [rule(fieldKey)] })).status, 400);
    assert.equal((await api('PUT', `/forms/${b}/rules`, { rules: [rule('last_name')] })).status, 200);
    saveFormRules(b, []);

    saveFormRules(a, [rule(fieldKey), rule('last_name')]);
    importFromEdition({ sourceFormId: a, targetFormId: b, parts: ['rules'], actor: 'test' });
    assert.deepEqual(getFormRules(b).map((r) => r.when.field), ['last_name'], 'pravidlo na cizí otázku se nepřevezme');

    kvSet(`deleted_seq_form_${b}`, 7);
    kvSet('synced_view_sheets', [{ formId: b, tabName: 'B' }, { formId: a, tabName: 'A' }]);
    deleteForm(b);
    assert.equal(kvGet(`deleted_seq_form_${b}`, null), null);
    assert.deepEqual(kvGet('synced_view_sheets', []).map((v) => v.tabName), ['A']);
  } finally {
    kvSet('synced_view_sheets', synced);
    if (db.prepare('SELECT 1 FROM forms WHERE id = ?').get(b)) deleteForm(b);
    deleteCustomField(fieldKey);
    deleteForm(a);
  }
});

test('#362: nová otázka v režimu kiosku, tričko „Ne“ a živá karta po skenu', async () => {
  const api = await superApi();
  const s = stamp();
  const uid = `MC-G362-${s}`;
  // Otázka vzniká přes API, aby ji znal běžící server bez restartu.
  const created = await api('POST', '/custom-fields', { label: `Režim ${s}`, type: 'text' });
  const key = created.body?.field?.key ?? created.body?.key;
  const id = Number(insertRegistration({ first_name: 'Kiosek', last_name: 'Tričko', email: `g362.${s}@test.local`, tshirt_wanted: 'Ne', tshirt_size: 'M' }, { gdpr: 'Ano', formId: 1 }));
  tx(() => db.prepare("UPDATE registrations SET nfc_uid = ?, payment_status = 'Zaplaceno' WHERE id = ?").run(uid, id));
  const controller = new AbortController();
  let modeId;
  try {
    assert.ok(key, JSON.stringify(created));
    const mode = await api('POST', '/kiosk/modes', { name: `Režim ${s}`, checkField: key, checkExpected: 'x' });
    assert.equal(mode.status, 200, JSON.stringify(mode.body));
    modeId = mode.body.mode?.id ?? mode.body.id;

    const shirt = await api('POST', '/kiosk/modes/tshirt/scan', { nfcUid: uid });
    assert.equal(shirt.body.status, 'ineligible');

    const stream = await fetch(`${BASE}/api/kiosk/card-events?uid=${encodeURIComponent(uid)}`, { signal: controller.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let text = decoder.decode((await reader.read()).value);
    const scan = await api('POST', '/kiosk/modes/checkin/scan', { nfcUid: uid });
    assert.equal(scan.status, 200);
    const timeout = setTimeout(() => controller.abort(), 3000);
    while (!/card-updated|update/i.test(text)) text += decoder.decode((await reader.read()).value);
    clearTimeout(timeout);
  } finally {
    controller.abort();
    if (modeId) await api('DELETE', `/kiosk/modes/${encodeURIComponent(modeId)}`);
    deleteRegistration(id);
    if (key) await api('DELETE', `/custom-fields/${key}`);
  }
});

test('#362: spadlý zápis uklidí klienta i heartbeat a počet proudů na kartu je omezený', (t) => {
  closeAllSseClients();
  t.after(closeAllSseClients);
  const cleared = t.mock.method(globalThis, 'clearInterval');
  const broken = mockStream();
  assert.equal(registerPublicCardSseClient('MC-BROKEN', broken.req, broken.res), true);
  broken.res.write = () => { throw new Error('write after end'); };
  broadcastPublicCardUpdate(['MC-BROKEN']);
  assert.equal(getPublicCardSseClientCount(), 0);
  assert.equal(cleared.mock.callCount(), 1);

  const results = Array.from({ length: 21 }, () => {
    const { req, res } = mockStream();
    return registerPublicCardSseClient('MC-MANY', req, res);
  });
  assert.equal(results.filter(Boolean).length, 20);
  assert.equal(results.at(-1), false);
});

test('#362: rate-limit počítá zvlášť podle klíče a po uplynutí okna klíče uvolní', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const limiter = createRateLimiter({ windowMs: 100, max: 2 });
  assert.deepEqual([limiter.hit('a'), limiter.hit('a'), limiter.hit('a'), limiter.hit('b')], [false, false, true, false]);
  assert.equal(limiter.isLimited('a'), true);
  t.mock.timers.setTime(1500);
  assert.equal(limiter.hit('c'), false);
  assert.equal(limiter.size(), 1);
});

test('#363: přepnutí na Celý MC, obrácený pobyt a jméno na více řádků', async () => {
  const schema = buildDefaultLecturerPortalSchema();
  const answer = (input) => validateLecturerPortalAnswer({ schema, entity: 'lecturer', input, isPartial: true });
  const full = answer({ stay_type: 'Celý MC' });
  assert.equal(full.valid, true, JSON.stringify(full));
  assert.deepEqual([full.data.stay_duration, full.data.meals_wanted, full.data.meals], ['', '', '']);
  assert.equal(answer({ stay_type: 'Na otočku', stay_duration: '12. 6. 2027 – 10. 6. 2027' }).valid, false);
  assert.equal(answer({ stay_type: 'Na otočku', stay_duration: '10. 6. 2027 – 12. 6. 2027' }).valid, true);
  assert.equal(answer({ stay_type: 'Na otočku', stay_duration: 'Celý víkend' }).valid, true);
  assert.equal(answer({ name: 'Jan\nhttps://evil.example\r\n Novák' }).data.name, 'Jan https://evil.example Novák');

  const reminder = buildLecturerReminderEmail({
    template: { subject: 'Ahoj {{name}}', body: 'Ahoj {{name}}' }, vars: { name: 'Jan\nhttps://evil.example/x' },
  });
  assert.doesNotMatch(reminder.html, /evil\.example[^>]*display:inline-block/, 'odkaz ve jménu není tlačítko');

  const api = await superApi();
  assert.equal((await api('GET', '/lecturer-portal/schema?formId=abc')).status, 400);
});

test('#368: heslo z ENV se nepoužije pro adresu z databáze a částečné uložení nemění simulaci', () => {
  const env = { EMAIL_RELAY_URL: 'https://script.google.com/env', EMAIL_RELAY_SECRET: 'env-secret' };
  const own = ownRelay({ relays: { team: { url: 'https://script.google.com/new' } } }, 'team', env);
  assert.notEqual(own?.secret, 'env-secret');
  const stored = db.prepare("SELECT value FROM kv WHERE key = 'email_config'").get();
  try {
    kvSet('email_config', { simulationMode: false, senderName: 'Původní' });
    saveEmailConfig({ senderName: 'Nové jméno' });
    assert.equal(kvGet('email_config', {}).simulationMode, false);
    assert.equal(kvGet('email_config', {}).senderName, 'Nové jméno');
  } finally {
    tx(() => {
      if (stored) db.prepare("UPDATE kv SET value = ? WHERE key = 'email_config'").run(stored.value);
      else db.prepare("DELETE FROM kv WHERE key = 'email_config'").run();
    });
  }
});

test('#368: neplatné šablony a příjemci vrátí 4xx', async () => {
  const api = await superApi();
  const key = `g368_${stamp()}`;
  const tpl = { key, name: 'Test', subject: 'S', body: 'B' };
  const first = await api('POST', '/email/templates', tpl);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  try {
    assert.equal((await api('POST', '/email/templates', tpl)).status, 409);
    assert.equal((await api('POST', '/email/templates', { ...tpl, id: 99999999 })).status, 404);
    assert.equal((await api('POST', '/email/send-bulk', { recipientIds: [{}], templateKey: key })).status, 400);
  } finally {
    tx(() => db.prepare('DELETE FROM email_templates WHERE key = ?').run(key));
  }
});
