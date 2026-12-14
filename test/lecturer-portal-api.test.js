import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { db, tx, createForm, deleteForm, getForm, getCurrentEditionFormId, deleteRegistration } from '../src/db.js';
import { config } from '../src/config.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import {
  createCatalogAttachment, deleteCatalogAttachment, deleteLecturerAccount,
  deleteLecturerLookupToken, findCatalogAttachmentById, findLecturerAccountByEmail,
  issueLecturerLookupToken, pruneStagedCatalogAttachments, rotateLecturerToken,
} from '../src/db/repos/lecturer-portal.repo.js';
import {
  buildLecturerConfirmationEmail,
  buildLecturerEditUrl,
  buildLecturerMagicLinkEmail,
  sendLecturerConfirmationEmail,
  sendLecturerMagicLinkEmail,
} from '../src/services/lecturer-email.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const EDITION_FORM_ID = getCurrentEditionFormId();

let ipCounter = 1;
const nextIp = () => `10.88.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie);
  return cookie;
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

function createTempAdmin(email, canCatalogs) {
  return tx(() => Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Lecturer API Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canCatalogs ? 1 : 0).lastInsertRowid));
}

function removeUser(userId) {
  tx(() => { db.prepare('DELETE FROM users WHERE id = ?').run(userId); });
}

test('lecturer-email.service: CZ/EN šablony, XSS ochrana, URL z config.baseUrl a simulace', async () => {
  assert.throws(() => buildLecturerEditUrl({ token: '   ' }), /token/i);
  const urlCs = buildLecturerEditUrl({ token: 'tok123', lang: 'cs' });
  assert.equal(urlCs, `${config.baseUrl}/lektori?token=tok123`);
  const urlEn = buildLecturerEditUrl({ token: 'tok 123', lang: 'en', baseUrl: 'https://mc.example.cz/' });
  assert.equal(urlEn, 'https://mc.example.cz/lektori?token=tok%20123&lang=en');

  const xss = '<script>alert("xss")</script>';
  const confCs = buildLecturerConfirmationEmail({
    lang: 'cs',
    lecturer: { data: { name: `Jan ${xss}`, stay_duration: 'Pátek–Neděle', meals_wanted: 'Ano', note: 'Pozn.' } },
    workshops: [
      { archived: false, data: { name: `WS ${xss}`, category: 'Hands on', brief_description: 'Popis' } },
      { archived: true, data: { name: 'Zrušený WS', recording_consent: 'Ne' } },
    ],
    editUrl: urlCs,
  });
  assert.match(confCs.subject, /Potvrzení podkladů/);
  assert.ok(confCs.text.includes(urlCs));
  assert.ok(!confCs.html.includes('<script>'));
  assert.ok(confCs.html.includes('&lt;script&gt;'));
  assert.match(confCs.html, /ZRUŠENO/);
  assert.match(confCs.html, /href="/);

  const confEn = buildLecturerConfirmationEmail({
    lang: 'en',
    lecturer: { name: 'John Doe' },
    workshops: [{ archived: true, data: { name: 'Cancelled Talk' } }],
    editUrl: urlEn,
  });
  assert.match(confEn.subject, /Confirmation/);
  assert.match(confEn.html, /CANCELLED/);
  assert.ok(confEn.text.includes(urlEn));

  // Potvrzení po úpravě přes osobní odkaz má vlastní předmět a úvod
  const updCs = buildLecturerConfirmationEmail({ lang: 'cs', lecturer: { name: 'Jan' }, workshops: [], editUrl: urlCs, isUpdate: true });
  assert.match(updCs.subject, /Úprava podkladů lektora \(Jan\)/);
  assert.match(updCs.text, /změny jsme uložili/);
  assert.doesNotMatch(updCs.subject, /Potvrzení podkladů/);
  const updEn = buildLecturerConfirmationEmail({ lang: 'en', lecturer: { name: 'John' }, workshops: [], editUrl: urlEn, isUpdate: true });
  assert.match(updEn.subject, /Lecturer Submission Updated \(John\)/);
  assert.match(updEn.text, /changes have been saved/);

  const magicEn = buildLecturerMagicLinkEmail({ lang: 'en', lecturerName: `Jane ${xss}`, editUrl: urlEn });
  assert.match(magicEn.subject, /New Edit Link/);
  assert.ok(magicEn.text.includes(urlEn));
  assert.ok(!magicEn.html.includes('<script>'));

  const res1 = await sendLecturerConfirmationEmail({
    email: 'sim-confirm@test.local',
    lang: 'cs',
    lecturer: { name: 'Sim Lektor' },
    workshops: [{ data: { name: 'Sim WS' } }],
    editUrl: urlCs,
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.simulated, true);

  const res2 = await sendLecturerMagicLinkEmail({
    email: 'sim-magic@test.local',
    lang: 'en',
    lecturerName: 'Sim Lektor',
    editUrl: urlEn,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.simulated, true);

  // ADR-003: editUrl ani raw token nesmí do email_logs, email_campaigns ani audit_log
  const leakedLog = db.prepare("SELECT COUNT(*) AS n FROM email_logs WHERE body LIKE '%tok123%'").get().n;
  const leakedCamp = db.prepare("SELECT COUNT(*) AS n FROM email_campaigns WHERE body LIKE '%tok123%'").get().n;
  const leakedAudit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE note LIKE '%tok123%' OR new_value LIKE '%tok123%'").get().n;
  assert.equal(leakedLog, 0);
  assert.equal(leakedCamp, 0);
  assert.equal(leakedAudit, 0);
});

test('Veřejné API /api/lecturer-portal: CSRF, přílohy, submit, session, lookup, kaskáda a ADR-003', async (t) => {
  const stamp = Date.now();
  const superadmin = await devLogin('superadmin@test.local');
  const initialLive = (await (await adminApi(superadmin, 'GET', '/api/admin/catalogs/live')).json()).enabled;
  const readerEmail = `lec.reader.${stamp}@test.local`;
  const editorEmail = `lec.editor.${stamp}@test.local`;
  const readerId = createTempAdmin(readerEmail, false);
  const editorId = createTempAdmin(editorEmail, true);
  const formSlug = `lec-portal-${stamp}`;
  const formId = createForm({ slug: formSlug, title: `Lektor Portal Test ${stamp}` });

  const createdAttachmentIds = [];
  const createdTermIds = [];
  const createdWorkshopIds = [];
  const createdAccountIds = [];
  const createdLecturerIds = [];

  try {
    await t.test('GET /lektori a CSRF ochrana (403 bez X-Requested-With)', async () => {
      const pageRes = await fetch(`${BASE}/lektori`);
      assert.ok([200, 404].includes(pageRes.status));
      if (pageRes.status === 404) assert.match(await pageRes.text(), /připravuje/);

      for (const [method, url, body] of [
        ['POST', '/api/lecturer-portal/lookup', { email: 'a@test.local' }],
        ['POST', '/api/lecturer-portal/submit', { email: 'a@test.local', lecturer: { name: 'A' }, workshops: [{ name: 'W' }] }],
        ['PUT', '/api/lecturer-portal/session', { token: 'abc' }],
        ['POST', '/api/lecturer-portal/attachments', { ownerSlug: 'workshops', filename: 'a.png', mimeType: 'image/png', dataBase64: 'YQ==' }],
      ]) {
        const res = await portalApi(method, url, body, { ajax: false });
        assert.equal(res.status, 403, `${method} ${url} without CSRF header`);
      }
    });

    let photo1Id = null;
    let photo2Id = null;
    let pdf1Id = null;
    let pdf2Id = null;

    await t.test('Přílohy: MIME whitelist, limit 2 MB, data URL prefix a binární výdej + nosniff', async () => {
      const badMime = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'lecturers', filename: 'bio.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('pdf').toString('base64'),
      });
      assert.equal(badMime.status, 400);

      const badWsMime = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename: 'xss.html', mimeType: 'text/html', dataBase64: Buffer.from('<b>x</b>').toString('base64'),
      });
      assert.equal(badWsMime.status, 400);

      // Workshop attachments are PDF only: images and fake PDFs (no %PDF- header) are rejected.
      const wsImage = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename: 'plakat.png', mimeType: 'image/png', dataBase64: Buffer.from('png-bytes').toString('base64'),
      });
      assert.equal(wsImage.status, 400);
      assert.match((await wsImage.json()).error, /PDF/);
      const fakePdf = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename: 'fake.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('JFIF not a pdf').toString('base64'),
      });
      assert.equal(fakePdf.status, 400);

      const tooBigB64 = Buffer.alloc(2 * 1024 * 1024 + 10, 65).toString('base64');
      const tooBig = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename: 'big.pdf', mimeType: 'application/pdf', dataBase64: tooBigB64,
      });
      assert.equal(tooBig.status, 400);

      const pngBytes = Buffer.from('png-binary-content-1');
      const upPhoto1 = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'lecturers',
        filename: 'česká fotka.png',
        mimeType: 'image/png',
        dataBase64: `data:image/png;base64,${pngBytes.toString('base64')}`,
      });
      assert.equal(upPhoto1.status, 200);
      photo1Id = (await upPhoto1.json()).attachment.id;
      createdAttachmentIds.push(photo1Id);

      const upPhoto2 = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'lecturers', filename: 'fotka2.webp', mimeType: 'image/webp', dataBase64: Buffer.from('webp-2').toString('base64'),
      });
      assert.equal(upPhoto2.status, 200);
      photo2Id = (await upPhoto2.json()).attachment.id;
      createdAttachmentIds.push(photo2Id);

      const upPdf1 = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename: 'osnova.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4 sample').toString('base64'),
      });
      assert.equal(upPdf1.status, 200);
      pdf1Id = (await upPdf1.json()).attachment.id;
      createdAttachmentIds.push(pdf1Id);

      const upPdf2 = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename: 'osnova2.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4 two').toString('base64'),
      });
      assert.equal(upPdf2.status, 200);
      pdf2Id = (await upPdf2.json()).attachment.id;
      createdAttachmentIds.push(pdf2Id);

      // Veřejně jen obrázky (fotky lektorů); PDF lektorů se navenek tváří jako neexistující.
      const dl = await fetch(`${BASE}/api/public/catalog-attachments/${photo1Id}`);
      assert.equal(dl.status, 200);
      assert.equal(dl.headers.get('content-type'), 'image/png');
      assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
      assert.match(dl.headers.get('content-disposition'), /^inline; filename="ceska_fotka\.png"/);
      assert.deepEqual(Buffer.from(await dl.arrayBuffer()), pngBytes);
      assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${pdf1Id}`)).status, 404);

      assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/99999999`)).status, 404);
    });

    const lecturerEmail = `Lektor.Api.${stamp}@test.local`;
    let activeToken = '';
    let lecturerRowId = null;
    let workshop1Id = null;

    const otherEmail = `other.lec.${stamp}@test.local`;
    let otherWorkshopId = null;

    await t.test('Submit: validace > 250 slov (400), více fotek (400), honeypot a úspěšné založení', async () => {
      const hp = await portalApi('POST', '/api/lecturer-portal/submit', { website: 'spam-bot' });
      assert.equal(hp.status, 200);
      assert.deepEqual(await hp.json(), { ok: true, id: 0 });

      const over250 = Array.from({ length: 251 }, (_, i) => `slovo${i}`).join(' ');
      const tooLong = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: lecturerEmail,
        lecturer: { name: `Jan API ${stamp}` },
        workshops: [{ name: `Too Long ${stamp}`, brief_description: over250, recording_consent: 'Ano' }],
      });
      assert.equal(tooLong.status, 400);
      assert.match((await tooLong.json()).error, /250 slov/);

      const multiPhoto = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: lecturerEmail,
        lecturer: { name: `Jan API ${stamp}`, photo_attachment_id: `${photo1Id},${photo2Id}` },
        workshops: [{ name: `WS MultiPhoto ${stamp}`, recording_consent: 'Ano' }],
      });
      assert.equal(multiPhoto.status, 400);

      const tooManyWsAtts = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: lecturerEmail,
        lecturer: { name: `Jan API ${stamp}` },
        workshops: [{ name: `WS ManyAtts ${stamp}`, attachment_ids: [1, 2, 3, 4, 5, 6], recording_consent: 'Ano' }],
      });
      assert.equal(tooManyWsAtts.status, 400);

      const subRes = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: lecturerEmail,
        lecturer: {
          name: `Jan API ${stamp}`,
          stay_duration: 'Celý víkend',
          meals_wanted: 'Ano',
          lang: 'cs',
          photo_attachment_id: photo1Id,
        },
        workshops: [
          {
            name: `Workshop API ${stamp}`,
            category: 'Hands on',
            brief_description: 'Krátká anotace pro účastníky.',
            desired_capacity: '20–30',
            recording_consent: 'Ano',
            attachment_ids: [pdf1Id],
          },
        ],
      });
      assert.equal(subRes.status, 200);
      const subBody = await subRes.json();
      assert.equal(subBody.ok, true);
      assert.ok(subBody.token);
      assert.match(subBody.editUrl, /\/lektori\?token=/);
      assert.equal(subBody.emailSent, true);
      assert.equal(subBody.email, lecturerEmail.toLowerCase());
      assert.equal(subBody.workshops.length, 1);
      assert.equal(subBody.attachments.length, 2);

      activeToken = subBody.token;
      lecturerRowId = subBody.lecturer.id;
      workshop1Id = subBody.workshops[0].id;
      const acc = findLecturerAccountByEmail(lecturerEmail, { formId: EDITION_FORM_ID });
      createdAccountIds.push(acc.id);
      createdLecturerIds.push(lecturerRowId);
      createdWorkshopIds.push(workshop1Id);

      // ADR-003: žádný e-mail/token/token_hash v catalog_rows.data a audit actor Lektor (<email>)
      const lecRowDb = db.prepare('SELECT data FROM catalog_rows WHERE id = ?').get(lecturerRowId);
      const lecData = JSON.parse(lecRowDb.data);
      for (const k of ['email', 'token', 'token_hash', 'tokenHash']) assert.equal(k in lecData, false);
      const auditRow = db.prepare("SELECT actor FROM audit_log WHERE action = 'lecturer_portal_submit' AND actor = ? ORDER BY id DESC LIMIT 1").get(`Lektor (${lecturerEmail.toLowerCase()})`);
      assert.equal(auditRow?.actor, `Lektor (${lecturerEmail.toLowerCase()})`);

      // Druhý lektor pro test cizího workshopu (403)
      const subOther = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: otherEmail,
        lecturer: { name: `Cizí Lektor ${stamp}` },
        workshops: [{ name: `Cizí WS ${stamp}`, recording_consent: 'Ano' }],
      });
      assert.equal(subOther.status, 200);
      const otherBody = await subOther.json();
      otherWorkshopId = otherBody.workshops[0].id;
      createdAccountIds.push(findLecturerAccountByEmail(otherEmail, { formId: EDITION_FORM_ID }).id);
      createdLecturerIds.push(otherBody.lecturer.id);
      createdWorkshopIds.push(otherWorkshopId);
    });

    await t.test('Session GET/PUT: 401 bez tokenu, 403 cizí workshop a nahrazení příloh smaže staré', async () => {
      assert.equal((await portalApi('GET', '/api/lecturer-portal/session')).status, 401);
      assert.equal((await portalApi('GET', '/api/lecturer-portal/session?token=neplatny')).status, 401);
      assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', { token: 'neplatny', lecturer: { note: 'x' } })).status, 401);

      const okSession = await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(activeToken)}`);
      assert.equal(okSession.status, 200);
      const sessBody = await okSession.json();
      assert.equal(sessBody.email, lecturerEmail.toLowerCase());
      assert.equal(sessBody.workshops.length, 1);

      // Pokus o úpravu/archivaci cizího workshopu -> 403 a záznam zůstane nedotčen
      const hijack = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: activeToken,
        workshops: [{ id: otherWorkshopId, archived: true, desired_capacity: '500' }],
      });
      assert.equal(hijack.status, 403);
      const untouchedOther = db.prepare('SELECT archived_at, data FROM catalog_rows WHERE id = ?').get(otherWorkshopId);
      assert.equal(untouchedOther.archived_at, '');
      assert.notEqual(JSON.parse(untouchedOther.data).desired_capacity, '500');

      // Nahrazení fotky lektora a přílohy workshopu smaže odpojené přílohy z DB
      const replaceRes = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: activeToken,
        lecturer: { photo_attachment_id: photo2Id },
        workshops: [{ id: workshop1Id, attachment_ids: String(pdf2Id) }],
      });
      assert.equal(replaceRes.status, 200);
      const repBody = await replaceRes.json();
      assert.equal(repBody.emailSent, true, 'uložení úprav pošle lektorovi potvrzení (simulace)');

      // Limit e-mailů po úpravách: uložení projde vždy, potvrzení se po 20 za 10 min z jedné IP neposílá
      let lastSpam = null;
      for (let i = 0; i < 21; i++) {
        lastSpam = await portalApi('PUT', '/api/lecturer-portal/session', { token: activeToken, workshops: [] }, { ip: '10.99.0.21' });
        assert.equal(lastSpam.status, 200);
      }
      assert.equal((await lastSpam.json()).emailSent, false);
      assert.deepEqual(repBody.attachments.map((a) => a.id).sort((a, b) => a - b), [photo2Id, pdf2Id].sort((a, b) => a - b));
      assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${photo1Id}`)).status, 404);
      assert.equal(db.prepare('SELECT id FROM catalog_attachments WHERE id = ?').get(pdf1Id), undefined);

      // Bound upload limit (lektor max 1, cizí rowId 403, bez tokenu 401)
      assert.equal((await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'lecturers', ownerRowId: lecturerRowId, filename: 'extra.png', mimeType: 'image/png', dataBase64: Buffer.from('x').toString('base64'),
      })).status, 401);
      assert.equal((await portalApi('POST', '/api/lecturer-portal/attachments', {
        token: activeToken, ownerSlug: 'workshops', ownerRowId: otherWorkshopId, filename: 'hack.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('x').toString('base64'),
      })).status, 403);
      assert.equal((await portalApi('POST', '/api/lecturer-portal/attachments', {
        token: activeToken, ownerSlug: 'lecturers', ownerRowId: lecturerRowId, filename: 'extra.png', mimeType: 'image/png', dataBase64: Buffer.from('x').toString('base64'),
      })).status, 400);
    });

    await t.test('Lookup: neznámý false, známý { ok, exists, sent }, původní token zůstává platný, expirace a rotace', async () => {
      const unknown = await portalApi('POST', '/api/lecturer-portal/lookup', { email: `unknown.${stamp}@test.local` });
      assert.equal(unknown.status, 200);
      assert.deepEqual(await unknown.json(), { ok: true, exists: false });

      const accBefore = findLecturerAccountByEmail(lecturerEmail, { formId: EDITION_FORM_ID });
      const known = await portalApi('POST', '/api/lecturer-portal/lookup', { email: lecturerEmail.toUpperCase() });
      assert.equal(known.status, 200);
      const knownBody = await known.json();
      assert.deepEqual(knownBody, { ok: true, exists: true, sent: true });
      assert.deepEqual(Object.keys(knownBody).sort(), ['exists', 'ok', 'sent']);

      assert.equal(findLecturerAccountByEmail(lecturerEmail, { formId: EDITION_FORM_ID }).tokenHash, accBefore.tokenHash);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(activeToken)}`)).status, 200);

      const issued = issueLecturerLookupToken(accBefore.id, { actor: 'Test' });
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(issued.token)}`)).status, 200);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(activeToken)}`)).status, 200);

      const expired = issueLecturerLookupToken(accBefore.id, { actor: 'Test', ttlMs: 1000, now: new Date(Date.now() - 10_000) });
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(expired.token)}`)).status, 401);

      const failedMailToken = issueLecturerLookupToken(accBefore.id, { actor: 'Test' });
      assert.equal(deleteLecturerLookupToken(failedMailToken.id), true);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(failedMailToken.token)}`)).status, 401);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(activeToken)}`)).status, 200);

      const rotated = rotateLecturerToken(accBefore.id, { actor: 'Test' });
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(activeToken)}`)).status, 401);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(issued.token)}`)).status, 401);
      assert.equal((await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(rotated.token)}`)).status, 200);
    });

    await t.test('Přejmenování a zrušení workshopu přes PUT se ihned propíše do registrace (catalogs_live)', async () => {
      // Obnovíme platný token přímou rotací přes lookup? Ne, můžeme založit nový účet nebo rotovat přes DB — raději založíme čistý účet pro kaskádu!
      const liveEmail = `live.ws.${stamp}@test.local`;
      const oldTitle = `Live Workshop ${stamp}`;
      const newTitle = `Renamed Workshop ${stamp}`;
      const subLive = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: liveEmail,
        lecturer: { name: `Live Lektor ${stamp}` },
        workshops: [{ name: oldTitle, recording_consent: 'Ano' }],
      });
      assert.equal(subLive.status, 200);
      const liveBody = await subLive.json();
      const liveToken = liveBody.token;
      const liveWsId = liveBody.workshops[0].id;
      createdAccountIds.push(findLecturerAccountByEmail(liveEmail, { formId: EDITION_FORM_ID }).id);
      createdLecturerIds.push(liveBody.lecturer.id);
      createdWorkshopIds.push(liveWsId);

      // Zapnout catalogs_live + přiřadit workshop do BLOK1
      assert.equal((await adminApi(superadmin, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
      const blocks = await (await adminApi(superadmin, 'GET', '/api/admin/catalogs/blocks')).json();
      const block1 = blocks.rows.find((r) => r.data.code === 'BLOK1');
      const termRow = createRow('workshop_terms', { block: block1.id, workshop: liveWsId }, 'Test', { formId: EDITION_FORM_ID });
      createdTermIds.push(termRow.id);
      // Refresh přes admin API nebo PUT session
      await adminApi(superadmin, 'PUT', '/api/admin/catalogs/live', { enabled: true });

      const editionSlug = getForm(EDITION_FORM_ID).slug;
      const formBefore = await (await fetch(`${BASE}/api/forms/${editionSlug}`)).json();
      const blockFieldBefore = formBefore.fields.find((f) => f.key === 'ws_block1');
      assert.ok(blockFieldBefore.optionsMeta.some((m) => m.value === oldTitle));

      const regRes = await portalApi('POST', '/api/register', {
        slug: editionSlug, gdpr_consent: true, first_name: 'Účastník', last_name: 'Kaskáda',
        email: `ucastnik.${stamp}@test.local`, ws_block1: oldTitle,
      }, { ajax: false });
      assert.equal(regRes.status, 200);
      const regBody = await regRes.json();

      try {
        // Přejmenování workshopu přes PUT /api/lecturer-portal/session
        const renameRes = await portalApi('PUT', '/api/lecturer-portal/session', {
          token: liveToken,
          workshops: [{ id: liveWsId, name: newTitle }],
        });
        assert.equal(renameRes.status, 200);

        const cascadedReg = db.prepare('SELECT ws_block1 FROM registrations WHERE form_id = ? AND email = ?').get(EDITION_FORM_ID, `ucastnik.${stamp}@test.local`);
        assert.equal(cascadedReg.ws_block1, newTitle);

        const formAfterRename = await (await fetch(`${BASE}/api/forms/${editionSlug}`)).json();
        const blockFieldRenamed = formAfterRename.fields.find((f) => f.key === 'ws_block1');
        assert.ok(blockFieldRenamed.optionsMeta.some((m) => m.value === newTitle));

        // Zrušení (archivace) workshopu -> ihned zmizí z GET /api/forms/:slug a POST /api/register vrátí 409
        const archiveRes = await portalApi('PUT', '/api/lecturer-portal/session', {
          token: liveToken,
          workshops: [{ id: liveWsId, archived: true }],
        });
        assert.equal(archiveRes.status, 200);
        assert.equal((await archiveRes.json()).workshops[0].archived, true);

        const formAfterArchive = await (await fetch(`${BASE}/api/forms/${editionSlug}`)).json();
        const blockFieldArchived = formAfterArchive.fields.find((f) => f.key === 'ws_block1');
        assert.equal(blockFieldArchived.optionsMeta.some((m) => m.value === newTitle), false);

        const regArchived = await portalApi('POST', '/api/register', {
          slug: editionSlug, gdpr_consent: true, first_name: 'Pozdní', last_name: 'Účastník',
          email: `pozdni.${stamp}@test.local`, ws_block1: newTitle,
        }, { ajax: false });
        assert.equal(regArchived.status, 409);
      } finally {
        if (regBody?.internalId) {
          try { deleteRegistration(regBody.internalId); } catch {}
        }
      }
    });

    await t.test('ADR-003: GET /api/admin/catalogs/lecturers vrací e-maily jen pro canCatalogs / superadmin', async () => {
      assert.equal((await fetch(`${BASE}/api/admin/catalogs/lecturers`)).status, 401);

      const readerCookie = await devLogin(readerEmail);
      const readerRes = await adminApi(readerCookie, 'GET', '/api/admin/catalogs/lecturers');
      assert.equal(readerRes.status, 200);
      const readerDetail = await readerRes.json();
      assert.ok(readerDetail.rows.length > 0);
      for (const row of readerDetail.rows) {
        assert.equal('email' in row, false);
      }

      const editorCookie = await devLogin(editorEmail);
      const editorRes = await adminApi(editorCookie, 'GET', '/api/admin/catalogs/lecturers');
      assert.equal(editorRes.status, 200);
      const editorDetail = await editorRes.json();
      const matched = editorDetail.rows.find((r) => r.id === lecturerRowId);
      assert.equal(matched?.email, lecturerEmail.toLowerCase());

      const superRes = await adminApi(superadmin, 'GET', '/api/admin/catalogs/lecturers');
      assert.equal(superRes.status, 200);
      const superMatched = (await superRes.json()).rows.find((r) => r.id === lecturerRowId);
      assert.equal(superMatched?.email, lecturerEmail.toLowerCase());
    });

    await t.test('Admin: přílohy workshopu v detailu a stažení pod původním názvem jen s canCatalogs', async () => {
      const url = `/api/admin/catalogs/attachments/${pdf2Id}`;
      assert.equal((await fetch(`${BASE}${url}`)).status, 401);

      const readerCookie = await devLogin(readerEmail);
      assert.equal((await adminApi(readerCookie, 'GET', url)).status, 403);
      const readerDetail = await (await adminApi(readerCookie, 'GET', '/api/admin/catalogs/workshops')).json();
      assert.equal('attachments' in readerDetail, false);

      const editorCookie = await devLogin(editorEmail);
      const editorDetail = await (await adminApi(editorCookie, 'GET', '/api/admin/catalogs/workshops')).json();
      const meta = editorDetail.attachments.find((a) => a.id === pdf2Id);
      assert.deepEqual(
        { filename: meta?.filename, mimeType: meta?.mimeType, ownerRowId: meta?.ownerRowId, sizeBytes: meta?.sizeBytes },
        { filename: 'osnova2.pdf', mimeType: 'application/pdf', ownerRowId: workshop1Id, sizeBytes: Buffer.from('%PDF-1.4 two').byteLength },
      );
      assert.equal('dataBase64' in meta, false);

      const dl = await adminApi(editorCookie, 'GET', url);
      assert.equal(dl.status, 200);
      assert.equal(dl.headers.get('content-type'), 'application/pdf');
      assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(dl.headers.get('content-disposition'), "attachment; filename=\"osnova2.pdf\"; filename*=UTF-8''osnova2.pdf");
      assert.deepEqual(Buffer.from(await dl.arrayBuffer()), Buffer.from('%PDF-1.4 two'));

      assert.equal((await adminApi(editorCookie, 'GET', '/api/admin/catalogs/attachments/99999999')).status, 404);
      assert.equal((await adminApi(superadmin, 'GET', url)).status, 200);
    });

    await t.test('Rate limit: 21. požadavek na /lookup a 16. požadavek na /submit vrátí 429', async () => {
      const spamIp = '10.99.99.99';
      for (let i = 0; i < 20; i++) {
        const res = await portalApi('POST', '/api/lecturer-portal/lookup', { email: `rl${i}.${stamp}@test.local` }, { ip: spamIp });
        assert.equal(res.status, 200);
      }
      const blocked = await portalApi('POST', '/api/lecturer-portal/lookup', { email: `rl20.${stamp}@test.local` }, { ip: spamIp });
      assert.equal(blocked.status, 429);
      assert.match((await blocked.json()).error, /Příliš mnoho požadavků/);

      const submitSpamIp = '10.99.99.98';
      for (let i = 0; i < 15; i++) {
        const res = await portalApi('POST', '/api/lecturer-portal/submit', { email: 'bad' }, { ip: submitSpamIp });
        assert.equal(res.status, 400);
      }
      const submitBlocked = await portalApi('POST', '/api/lecturer-portal/submit', { email: 'bad' }, { ip: submitSpamIp });
      assert.equal(submitBlocked.status, 429);
    });
  } finally {
    await adminApi(superadmin, 'PUT', '/api/admin/catalogs/live', { enabled: initialLive });
    try { deleteForm(formId); } catch {}
    for (const id of createdTermIds) { try { deleteRow('workshop_terms', id, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
    for (const id of createdAttachmentIds) { try { deleteCatalogAttachment(id); } catch {} }
    for (const id of createdWorkshopIds) { try { deleteRow('workshops', id, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
    for (const id of createdAccountIds) { try { deleteLecturerAccount(id, { actor: 'Test cleanup' }); } catch {} }
    for (const id of createdLecturerIds) { try { deleteRow('lecturers', id, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {} }
    try { removeUser(readerId); } catch {}
    try { removeUser(editorId); } catch {}
  }
});

test('pruneStagedCatalogAttachments(): smaže staré staged (> 24 h) a osiřelé přílohy, čerstvé nechá', () => {
  const wsRow = createRow('workshops', { name: `Prune WS ${Date.now()}` }, 'Test', { formId: EDITION_FORM_ID });
  const pdf = Buffer.from('%PDF-1.4 p').toString('base64');
  const att = (filename, ownerRowId = null) => createCatalogAttachment({ ownerSlug: 'workshops', ownerRowId, filename, mimeType: 'application/pdf', dataBase64: pdf });
  const freshStaged = att('fresh.pdf'), oldStaged = att('old.pdf'), orphaned = att('orphan.pdf', 99999999), bound = att('bound.pdf', wsRow.id);
  try {
    tx(() => db.prepare("UPDATE catalog_attachments SET created_at = '2020-01-01 00:00:00' WHERE id = ?").run(oldStaged.id));
    assert.ok(pruneStagedCatalogAttachments() >= 2);
    assert.equal(findCatalogAttachmentById(oldStaged.id), null);
    assert.equal(findCatalogAttachmentById(orphaned.id), null);
    assert.ok(findCatalogAttachmentById(freshStaged.id), 'čerstvá staged příloha (< 24 h) zůstane');
    assert.ok(findCatalogAttachmentById(bound.id), 'přiřazená příloha k existujícímu řádku zůstane');
  } finally {
    for (const id of [freshStaged.id, oldStaged.id, orphaned.id, bound.id]) { try { deleteCatalogAttachment(id); } catch {} }
    try { deleteRow('workshops', wsRow.id, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {}
  }
});
