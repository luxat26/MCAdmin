import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import {
  db, createForm, deleteForm, getCurrentEditionFormId,
} from '../src/db.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import {
  createLecturerSubmission, deleteCatalogAttachment, deleteLecturerAccount,
  findLecturerAccountByEmail, hashLecturerToken, issueLecturerLookupToken,
} from '../src/db/repos/lecturer-portal.repo.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import { I18N } from '../public/js/lecturer/i18n.js';
import { loadSessionByToken, portalState, resetPortalStateForTest } from '../public/js/lecturer.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const EDITION_FORM_ID = getCurrentEditionFormId();

let ipCounter = 1;
const nextIp = () => `10.77.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function adminApi(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

function portalApi(method, url, body, { ajax = true, ip = nextIp(), token = null } = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': ip };
  if (ajax) headers['X-Requested-With'] = 'fetch';
  if (token) headers['x-lecturer-token'] = token;
  return fetch(`${BASE}${url}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

const auditPromotionsForAccount = (accountId) => db.prepare(
  "SELECT id, actor, new_value FROM audit_log WHERE action = 'lecturer_lookup_token_promoted' AND json_extract(new_value, '$.accountId') = ? ORDER BY id ASC",
).all(accountId);

const lookupCountForAccount = (accountId) => db.prepare(
  'SELECT COUNT(*) AS cnt FROM lecturer_lookup_tokens WHERE account_id = ?',
).get(accountId).cnt;

const accountTokenHash = (accountId) => db.prepare(
  'SELECT token_hash FROM lecturer_accounts WHERE id = ?',
).get(accountId)?.token_hash;

test('Lektorský portál #328: povýšení lookup tokenu na jediný platný odkaz a hraniční stavy', async (t) => {
  const stamp = Date.now();
  const superadmin = await devLogin('superadmin@test.local');
  const schemaRes = await portalApi('GET', '/api/lecturer-portal/schema');
  assert.equal(schemaRes.status, 200);
  const origOpen = (await schemaRes.json()).isOpen;
  if (!origOpen) {
    assert.equal((await adminApi(superadmin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${EDITION_FORM_ID}`, { isOpen: true })).status, 200);
  }

  const createdAccountIds = [];
  const createdLecturerIds = [];
  const createdWorkshopIds = [];
  const createdAttachmentIds = [];
  let pastFormId = null;
  let pastAccountId = null;

  try {
    const email = `promote.${stamp}@test.local`;
    const subRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email,
      lecturer: { name: `Lektor Promote ${stamp}`, stay_duration: 'Celý víkend', meals_wanted: 'Ano', lang: 'cs' },
      workshops: [{ name: `WS Promote ${stamp}`, recording_consent: 'Ano' }],
    });
    assert.equal(subRes.status, 200);
    const sub = await subRes.json();
    const tokenP = sub.token;
    const workshopId = sub.workshops[0].id;
    const account = findLecturerAccountByEmail(email, { formId: EDITION_FORM_ID });
    assert.ok(account);
    createdAccountIds.push(account.id);
    createdLecturerIds.push(sub.lecturer.id);
    createdWorkshopIds.push(workshopId);

    await t.test('POST /session/activate: 403 bez AJAX, 401 neplatný/chybějící/expirovaný token', async () => {
      assert.equal((await portalApi('POST', '/api/lecturer-portal/session/activate', { token: tokenP }, { ajax: false })).status, 403);
      assert.equal((await portalApi('POST', '/api/lecturer-portal/session/activate', {})).status, 401);
      assert.equal((await portalApi('POST', '/api/lecturer-portal/session/activate', { token: 'neplatny-token' })).status, 401);

      const expired = issueLecturerLookupToken(account.id, { actor: 'Test', ttlMs: 1000, now: new Date(Date.now() - 10_000) });
      assert.equal((await portalApi('POST', '/api/lecturer-portal/session/activate', { token: expired.token })).status, 401);
    });

    await t.test('POST /session/activate: 403 PORTAL_CLOSED při uzavřeném portálu', async () => {
      try {
        assert.equal((await adminApi(superadmin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${EDITION_FORM_ID}`, { isOpen: false })).status, 200);
        const closedRes = await portalApi('POST', '/api/lecturer-portal/session/activate', { token: tokenP });
        assert.equal(closedRes.status, 403);
        assert.equal((await closedRes.json()).code, 'PORTAL_CLOSED');
      } finally {
        assert.equal((await adminApi(superadmin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${EDITION_FORM_ID}`, { isOpen: true })).status, 200);
      }
    });

    await t.test('POST /session/activate: 410 PAST_EDITION pro minulý ročník bez mutace DB', async () => {
      pastFormId = createForm({ slug: `past-promo-${stamp}`, title: `Past ${stamp}`, actor: 'Test' });
      const pastSub = createLecturerSubmission({
        email: `past.${stamp}@test.local`,
        formId: pastFormId,
        lecturer: { name: `Past Lektor ${stamp}` },
        workshops: [{ name: `Past WS ${stamp}`, recording_consent: 'Ano' }],
        actor: 'Test',
      });
      pastAccountId = pastSub.account.id;
      const pastLookup = issueLecturerLookupToken(pastAccountId, { actor: 'Test' });
      const hashBefore = accountTokenHash(pastAccountId);
      const countBefore = lookupCountForAccount(pastAccountId);

      const pastRes = await portalApi('POST', '/api/lecturer-portal/session/activate', { token: pastLookup.token });
      assert.equal(pastRes.status, 410);
      assert.equal((await pastRes.json()).code, 'PAST_EDITION');
      assert.equal(accountTokenHash(pastAccountId), hashBefore);
      assert.equal(lookupCountForAccount(pastAccountId), countBefore);
      assert.equal(auditPromotionsForAccount(pastAccountId).length, 0);
    });

    await t.test('AC 1–2: /lookup a pasivní GET zachovají P; aktivace L2 povýší L2, smaže lookup tokeny a zneplatní P i L1', async () => {
      const lookupRes = await portalApi('POST', '/api/lecturer-portal/lookup', { email });
      assert.equal(lookupRes.status, 200);
      assert.equal((await lookupRes.json()).sent, true);

      const l1 = issueLecturerLookupToken(account.id, { actor: 'Test L1' });
      const l2 = issueLecturerLookupToken(account.id, { actor: 'Test L2' });
      assert.equal(accountTokenHash(account.id), hashLecturerToken(tokenP));
      assert.ok(lookupCountForAccount(account.id) >= 2);

      // Pasivní GET s L1 ani veřejný lookup nesmí zneplatnit primární token P
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(tokenP)}`)).status, 200);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(l1.token)}`)).status, 200);
      assert.equal(accountTokenHash(account.id), hashLecturerToken(tokenP));

      // Otevření L2 prohlížečem -> POST /session/activate
      const actRes = await portalApi('POST', '/api/lecturer-portal/session/activate', { token: l2.token });
      assert.equal(actRes.status, 200);
      const actBody = await actRes.json();
      assert.equal(actBody.ok, true);
      assert.equal(actBody.email, email);
      assert.equal(actBody.workshops.length, 1);

      assert.equal(accountTokenHash(account.id), hashLecturerToken(l2.token));
      assert.equal(lookupCountForAccount(account.id), 0);
      const audits = auditPromotionsForAccount(account.id);
      assert.equal(audits.length, 1);
      assert.equal(audits[0].actor, `Lektor (${email})`);

      // Starý primární token P i starší lookup token L1 okamžitě vracejí 401 na GET, activate i PUT
      for (const oldTok of [tokenP, l1.token]) {
        assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(oldTok)}`)).status, 401);
        assert.equal((await portalApi('POST', '/api/lecturer-portal/session/activate', { token: oldTok })).status, 401);
        assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', { token: oldTok, lecturer: { note: 'old' } })).status, 401);
      }

      // Opakované volání activate s L2 je idempotentní (200, bez druhého auditu)
      const actAgain = await portalApi('POST', '/api/lecturer-portal/session/activate', { token: l2.token });
      assert.equal(actAgain.status, 200);
      assert.equal(auditPromotionsForAccount(account.id).length, 1);

      // AC 3: Přímé PUT /session s lookup tokenem L3 bez předchozího /activate povýší L3 a zneplatní L2
      const l3 = issueLecturerLookupToken(account.id, { actor: 'Test L3' });
      const putRes = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: l3.token,
        lecturer: { note: 'Upraveno přes L3' },
        workshops: [],
      });
      assert.equal(putRes.status, 200);
      assert.equal(accountTokenHash(account.id), hashLecturerToken(l3.token));
      assert.equal(lookupCountForAccount(account.id), 0);
      assert.equal(auditPromotionsForAccount(account.id).length, 2);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(l2.token)}`)).status, 401);

      // AC 3: Přímé POST /attachments s ownerRowId a lookup tokenem L4 povýší L4 a zneplatní L3
      const l4 = issueLecturerLookupToken(account.id, { actor: 'Test L4' });
      const attRes = await portalApi('POST', '/api/lecturer-portal/attachments', {
        token: l4.token,
        ownerSlug: 'workshops',
        ownerRowId: workshopId,
        filename: 'materials.pdf',
        mimeType: 'application/pdf',
        dataBase64: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n').toString('base64'),
      });
      assert.equal(attRes.status, 200);
      const attBody = await attRes.json();
      assert.ok(attBody.attachment?.id);
      createdAttachmentIds.push(attBody.attachment.id);
      assert.equal(accountTokenHash(account.id), hashLecturerToken(l4.token));
      assert.equal(lookupCountForAccount(account.id), 0);
      assert.equal(auditPromotionsForAccount(account.id).length, 3);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(l3.token)}`)).status, 401);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(l4.token)}`)).status, 200);
    });
  } finally {
    await adminApi(superadmin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${EDITION_FORM_ID}`, { isOpen: origOpen });
    if (pastAccountId) { try { deleteLecturerAccount(pastAccountId, { actor: 'Test cleanup' }); } catch {} }
    if (pastFormId) { try { deleteForm(pastFormId); } catch {} }
    for (const id of createdAttachmentIds) { try { deleteCatalogAttachment(id); } catch {} }
    for (const id of createdWorkshopIds) { try { deleteRow('workshops', id, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
    for (const id of createdAccountIds) { try { deleteLecturerAccount(id, { actor: 'Test cleanup' }); } catch {} }
    for (const id of createdLecturerIds) { try { deleteRow('lecturers', id, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
  }
});

test('Lektorský portál #328 (UI): loadSessionByToken aktivuje lookup token proti serveru a zneplatní původní odkaz', async () => {
  const stamp = Date.now();
  const superadmin = await devLogin('superadmin@test.local');
  const schemaRes = await portalApi('GET', '/api/lecturer-portal/schema');
  assert.equal(schemaRes.status, 200);
  const schemaJson = await schemaRes.json();
  const origOpen = schemaJson.isOpen;
  if (!origOpen) {
    assert.equal((await adminApi(superadmin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${EDITION_FORM_ID}`, { isOpen: true })).status, 200);
  }

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origStorage = globalThis.localStorage;
  let accountId = null;
  let lecturerId = null;
  let workshopId = null;

  try {
    const email = `ui-promote.${stamp}@test.local`;
    const subRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email,
      lecturer: { name: `UI Lektor ${stamp}`, stay_duration: 'Celý víkend', meals_wanted: 'Ano', lang: 'cs' },
      workshops: [{ name: `UI WS ${stamp}`, recording_consent: 'Ano' }],
    });
    assert.equal(subRes.status, 200);
    const sub = await subRes.json();
    const oldPrimary = sub.token;
    lecturerId = sub.lecturer.id;
    workshopId = sub.workshops[0].id;
    const account = findLecturerAccountByEmail(email, { formId: EDITION_FORM_ID });
    assert.ok(account);
    accountId = account.id;

    const lookup = issueLecturerLookupToken(account.id, { actor: 'UI Test Lookup' });
    const fields = Array.isArray(schemaJson.fields) && schemaJson.fields.length
      ? schemaJson.fields
      : listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
    const ctx = createMockDom(`?token=${encodeURIComponent(lookup.token)}`);
    globalThis.document = ctx.documentMock;
    globalThis.window = ctx.windowMock;
    globalThis.localStorage = ctx.localStorageMock;
    globalThis.fetch = (url, init) => origFetch(typeof url === 'string' && url.startsWith('/') ? `${BASE}${url}` : url, init);
    resetPortalStateForTest('cs', fields);

    await loadSessionByToken(lookup.token);
    assert.equal(portalState.mode, 'form');
    assert.equal(portalState.isEditMode, true);
    assert.equal(portalState.token, lookup.token);
    assert.equal(portalState.email, email);
    assert.equal(portalState.workshops.length, 1);
    assert.equal(portalState.workshops[0].id, workshopId);

    assert.equal(accountTokenHash(account.id), hashLecturerToken(lookup.token));
    const oldGetRes = await origFetch(`${BASE}/api/lecturer-portal/session?token=${encodeURIComponent(oldPrimary)}`);
    assert.equal(oldGetRes.status, 401);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.localStorage = origStorage;
    resetPortalStateForTest('cs');
    await adminApi(superadmin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${EDITION_FORM_ID}`, { isOpen: origOpen });
    if (workshopId) { try { deleteRow('workshops', workshopId, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
    if (accountId) { try { deleteLecturerAccount(accountId, { actor: 'Test cleanup' }); } catch {} }
    if (lecturerId) { try { deleteRow('lecturers', lecturerId, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
  }
});

test('Lektorský portál #328 (UI): úvodní texty v CS/EN a minimalistická karta e-mailu bez nadpisu/podnadpisu', () => {
  assert.ok(I18N.cs.introBody.includes('otevře se vám formulář pro vaše údaje a jeden či více workshopů.'));
  assert.equal(I18N.cs.introBody.includes('1 či více'), false);
  assert.ok(I18N.en.introBody.includes('the form for your profile and one or more workshops will open right away.'));
  assert.equal(I18N.en.introBody.includes('1 or more'), false);
  assert.equal(I18N.cs.lookupEmailLabel, 'Kontaktní e-mail');
  assert.equal(I18N.en.lookupEmailLabel, 'Contact email');
  assert.equal('lookupTitle' in I18N.cs, false);
  assert.equal('lookupSubtitle' in I18N.cs, false);
  assert.equal('lookupTitle' in I18N.en, false);
  assert.equal('lookupSubtitle' in I18N.en, false);
  const html = fs.readFileSync('public/lecturer.html', 'utf8');
  assert.equal(html.includes('lecLookupTitle'), false);
  assert.equal(html.includes('lecLookupSubtitle'), false);
  assert.ok(html.includes('id="lecLookupEmailLabel"'));
  assert.ok(html.includes('id="lecLookupEmailInput"'));
  assert.ok(html.includes('id="lecLookupSubmitBtn"'));
});
