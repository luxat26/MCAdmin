// Materiály lektorů pro účastníky v Kiosku (#322): sdílení po souborech (portál, admin) a výdej přes Kiosk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { DatabaseSync } from 'node:sqlite';
import {
  db, tx, getCurrentEditionFormId, insertRegistration, deleteRegistration, runMigrations, getAppliedMigrations, MIGRATIONS,
} from '../src/db.js';
import { createRow, deleteRow, updateRow } from '../src/db/repos/catalog-rows.repo.js';
import { listRows, requireCatalog } from '../src/db/repos/catalogs.repo.js';
import {
  createCatalogAttachment, deleteCatalogAttachment, deleteLecturerAccount, findCatalogAttachmentById,
  findLecturerAccountByEmail, listSharedWorkshopMaterials, setWorkshopAttachmentsShared,
} from '../src/db/repos/lecturer-portal.repo.js';
import { renderCardHtml } from '../public/js/kiosk-card.js';
import { pickerInputHtml, readSharedAttachmentIds } from '../public/js/admin/windows/catalog-pickers.js';
import { restoreDraft, sessionSignature } from '../public/js/lecturer/draft.js';
import { portalState, resetPortalStateForTest, handlePortalSubmit } from '../public/js/lecturer.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();
const pdfBytes = (text) => Buffer.from(`%PDF-1.4 ${text}`);
const isShared = (id) => findCatalogAttachmentById(id)?.sharedWithParticipants;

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

const adminApi = (cookie, method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

const portalApi = (method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': nextIp() },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

const blockId = (code) => listRows(requireCatalog('blocks', { formId: FORM_ID }).id).find((r) => r.data?.code === code)?.id;

function addPdf(ownerRowId, filename, ids) {
  const att = createCatalogAttachment({ ownerSlug: 'workshops', ownerRowId, filename, mimeType: 'application/pdf', dataBase64: pdfBytes(filename).toString('base64') });
  ids.push(att.id);
  const listed = listRows(requireCatalog('workshops', { formId: FORM_ID }).id).find((r) => r.id === ownerRowId).data.attachment_ids;
  updateRow('workshops', ownerRowId, { attachment_ids: [listed, att.id].filter(Boolean).join(',') }, 'Test', { formId: FORM_ID });
  return att;
}

test('Migrace 030_attachment_participant_share: sloupec NOT NULL DEFAULT 0, opakované spuštění je idempotentní', () => {
  assert.ok(getAppliedMigrations(db).some((m) => m.name === '030_attachment_participant_share'));
  const memDb = new DatabaseSync(':memory:');
  try {
    runMigrations(memDb, (fn) => fn());
    const col = () => memDb.prepare('PRAGMA table_info(catalog_attachments)').all().find((c) => c.name === 'shared_with_participants');
    assert.equal(col()?.type, 'INTEGER');
    assert.equal(col()?.notnull, 1);
    assert.equal(String(col()?.dflt_value), '0');
    const mig030 = MIGRATIONS.find((m) => m.name === '030_attachment_participant_share');
    assert.doesNotThrow(() => mig030.up(memDb));
    assert.equal(memDb.prepare('PRAGMA table_info(catalog_attachments)').all().filter((c) => c.name === 'shared_with_participants').length, 1);
  } finally {
    memDb.close();
  }
});

test('setWorkshopAttachmentsShared(): mění jen přílohy zadaných workshopů, audituje; listSharedWorkshopMaterials vrací jen sdílené', () => {
  const stamp = Date.now();
  const workshopIds = [];
  const attachmentIds = [];
  try {
    const wsA = createRow('workshops', { name: `Materiály A ${stamp}` }, 'Test', { formId: FORM_ID }).id;
    const wsB = createRow('workshops', { name: `Materiály B ${stamp}` }, 'Test', { formId: FORM_ID }).id;
    workshopIds.push(wsA, wsB);
    const first = addPdf(wsA, 'a1.pdf', attachmentIds);
    assert.equal(first.sharedWithParticipants, false, 'výchozí = nesdílet');
    const a1 = first.id;
    const a2 = addPdf(wsA, 'a2.pdf', attachmentIds).id;
    const b1 = addPdf(wsB, 'b1.pdf', attachmentIds).id;

    assert.equal(setWorkshopAttachmentsShared({ workshopRowIds: [wsA], sharedIds: [a1, b1], actor: 'Test' }), 1);
    assert.equal(isShared(a1), true);
    assert.equal(isShared(a2), false);
    assert.equal(isShared(b1), false, 'příloha cizího workshopu se nezmění');
    assert.equal(setWorkshopAttachmentsShared({ workshopRowIds: [wsA], sharedIds: [a1], actor: 'Test' }), 0, 'beze změny nic nezapíše');

    const audit = db.prepare("SELECT actor, new_value, note FROM audit_log WHERE action = 'catalog_attachment_share' ORDER BY id DESC LIMIT 1").get();
    assert.equal(audit.actor, 'Test');
    assert.deepEqual(JSON.parse(audit.new_value), { attachmentId: a1, sharedWithParticipants: true });
    assert.match(audit.note, /a1\.pdf/);

    setWorkshopAttachmentsShared({ workshopRowIds: [wsB], sharedIds: [b1], actor: 'Test' });
    const materials = listSharedWorkshopMaterials([wsA, wsB, 0, 'x']);
    assert.deepEqual(materials.get(wsA), [{ id: a1, filename: 'a1.pdf', sizeBytes: pdfBytes('a1.pdf').byteLength }]);
    assert.deepEqual(materials.get(wsB).map((m) => m.id), [b1]);
    assert.equal(listSharedWorkshopMaterials([]).size, 0);
    assert.equal(setWorkshopAttachmentsShared({ workshopRowIds: [], sharedIds: [a2] }), 0);
  } finally {
    for (const id of attachmentIds) deleteCatalogAttachment(id);
    for (const id of workshopIds) { try { deleteRow('workshops', id, 'Test cleanup', { formId: FORM_ID }); } catch {} }
  }
});

test('Kiosk: 📖 materiály jen zapsanému účastníkovi, OK v detailu workshopu v adminu přepíná sdílení', async () => {
  const stamp = Date.now();
  const superadmin = await devLogin('superadmin@test.local');
  const initialLive = (await (await adminApi(superadmin, 'GET', '/api/admin/catalogs/live')).json()).enabled;
  const workshopIds = [];
  const termIds = [];
  const attachmentIds = [];
  let regId = null;
  try {
    assert.equal((await adminApi(superadmin, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
    const nameA = `Kiosk materiály A ${stamp}`;
    const wsA = createRow('workshops', { name: nameA }, 'Test', { formId: FORM_ID }).id;
    const wsB = createRow('workshops', { name: `Kiosk materiály B ${stamp}` }, 'Test', { formId: FORM_ID }).id;
    workshopIds.push(wsA, wsB);
    termIds.push(createRow('workshop_terms', { block: blockId('BLOK1'), workshop: wsA, capacity: 10 }, 'Test', { formId: FORM_ID }).id);
    termIds.push(createRow('workshop_terms', { block: blockId('BLOK2'), workshop: wsB, capacity: 10 }, 'Test', { formId: FORM_ID }).id);

    const sharedName = 'Pracovní list – účastníci.pdf';
    const shared = addPdf(wsA, sharedName, attachmentIds).id;
    const internal = addPdf(wsA, 'Program pro tým.pdf', attachmentIds).id;
    const foreign = addPdf(wsB, 'Cizí workshop.pdf', attachmentIds).id;
    setWorkshopAttachmentsShared({ workshopRowIds: [wsA], sharedIds: [shared], actor: 'Test' });
    setWorkshopAttachmentsShared({ workshopRowIds: [wsB], sharedIds: [foreign], actor: 'Test' });

    const uid = `MC-MAT${String(stamp).slice(-6)}`;
    regId = insertRegistration({ first_name: 'Marie', last_name: 'Materiálová', email: `mat.${stamp}@test.local`, ws_block1: nameA }, { formId: FORM_ID });
    tx(() => db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, regId));

    const lookup = async () => (await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uid)}`)).json()).card;
    assert.deepEqual((await lookup()).workshop_details.ws_block1.materials, [{ id: shared, filename: sharedName, sizeBytes: pdfBytes(sharedName).byteLength }]);

    const material = (id, cardUid = uid) => fetch(`${BASE}/api/kiosk/materials/${id}?uid=${encodeURIComponent(cardUid)}`);
    const ok = await material(shared);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/pdf');
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.match(ok.headers.get('content-security-policy'), /^default-src 'none';/);
    assert.doesNotMatch(ok.headers.get('content-security-policy'), /sandbox/, 'sandbox vypne prohlížeč PDF v Chrome');
    assert.match(ok.headers.get('content-disposition'), /^inline; filename="Pracovni_list_ucastnici\.pdf"; filename\*=UTF-8''/);
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), pdfBytes(sharedName));

    assert.equal((await material(internal)).status, 404, 'nesdílený soubor');
    assert.equal((await material(foreign)).status, 404, 'workshop, na který účastník není zapsán');
    assert.equal((await material(shared, 'NEZNAMA-VISACKA')).status, 404);
    assert.equal((await material(shared, 'GUEST')).status, 404, 'karta hosta nic');
    assert.equal((await material('abc')).status, 404);
    assert.equal((await fetch(`${BASE}/api/kiosk/materials/${shared}`)).status, 404, 'bez visačky');
    assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${shared}`)).status, 404, 'veřejně dál jen obrázky');

    const detail = await (await adminApi(superadmin, 'GET', `/api/admin/catalogs/workshops?formId=${FORM_ID}`)).json();
    assert.equal(detail.attachments.find((a) => a.id === shared)?.sharedWithParticipants, true);
    assert.equal(detail.attachments.find((a) => a.id === internal)?.sharedWithParticipants, false);

    const saveDetail = (extra) => adminApi(superadmin, 'POST', `/api/admin/catalogs/workshop-detail?formId=${FORM_ID}`, {
      formId: FORM_ID, workshop: { id: wsA, data: { name: nameA } }, lecturers: [], ...extra,
    });
    assert.equal((await saveDetail({ sharedAttachmentIds: [internal, foreign] })).status, 200);
    assert.equal(isShared(shared), false);
    assert.equal(isShared(internal), true);
    assert.equal(isShared(foreign), true, 'cizí workshop beze změny');
    assert.equal((await saveDetail({})).status, 200);
    assert.equal(isShared(internal), true, 'bez pole sharedAttachmentIds se sdílení nemění');

    assert.deepEqual((await lookup()).workshop_details.ws_block1.materials.map((m) => m.id), [internal]);
    assert.equal((await material(internal)).status, 200);
    assert.equal((await material(shared)).status, 404);
  } finally {
    await adminApi(superadmin, 'PUT', '/api/admin/catalogs/live', { enabled: initialLive });
    if (regId) { try { deleteRegistration(regId); } catch {} }
    for (const id of attachmentIds) { try { deleteCatalogAttachment(id); } catch {} }
    for (const id of termIds) { try { deleteRow('workshop_terms', id, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    for (const id of workshopIds) { try { deleteRow('workshops', id, 'Test cleanup', { formId: FORM_ID }); } catch {} }
  }
});

test('Lektorský portál: sharedAttachmentIds při odeslání i úpravě, částečné uložení sdílení nemění', async () => {
  const stamp = Date.now();
  const email = `materialy.${stamp}@test.local`;
  const attachmentIds = [];
  let accountId = null;
  let lecturerRowId = null;
  let workshopId = null;
  let foreignWsId = null;
  try {
    foreignWsId = createRow('workshops', { name: `Cizí WS materiály ${stamp}` }, 'Test', { formId: FORM_ID }).id;
    const foreign = addPdf(foreignWsId, 'cizi.pdf', attachmentIds).id;
    const claimTokens = {};
    const upload = async (filename) => {
      const res = await portalApi('POST', '/api/lecturer-portal/attachments', {
        ownerSlug: 'workshops', filename, mimeType: 'application/pdf', dataBase64: pdfBytes(filename).toString('base64'),
      });
      assert.equal(res.status, 200);
      const { attachment, claimToken } = await res.json();
      attachmentIds.push(attachment.id);
      claimTokens[attachment.id] = claimToken;
      assert.equal(attachment.sharedWithParticipants, false);
      return attachment.id;
    };
    const p1 = await upload('sdilet.pdf');
    const p2 = await upload('interni.pdf');

    const sub = await portalApi('POST', '/api/lecturer-portal/submit', {
      email,
      lecturer: { name: `Lektor materiály ${stamp}`, stay_duration: 'Celý víkend', meals_wanted: 'Ano', lang: 'cs' },
      workshops: [{
        name: `WS materiály ${stamp}`, category: 'Hands on', brief_description: 'Krátká anotace.',
        desired_capacity: '20–30', recording_consent: 'Ano', attachment_ids: [p1, p2],
      }],
      sharedAttachmentIds: [p1, foreign],
      claimTokens,
    });
    assert.equal(sub.status, 200);
    assert.equal(isShared(foreign), false, 'odeslání nesdílí přílohu cizího workshopu');
    const body = await sub.json();
    accountId = findLecturerAccountByEmail(email, { formId: FORM_ID })?.id ?? null;
    lecturerRowId = body.lecturer.id;
    workshopId = body.workshops[0].id;
    const flag = (list, id) => list.find((a) => a.id === id)?.sharedWithParticipants;
    assert.equal(flag(body.attachments, p1), true);
    assert.equal(flag(body.attachments, p2), false);

    const archive = await portalApi('PUT', '/api/lecturer-portal/session', { token: body.token, workshops: [{ id: workshopId, archived: false }] });
    assert.equal(archive.status, 200);
    assert.equal(isShared(p1), true, 'archivace bez sharedAttachmentIds sdílení nemění');

    const update = await portalApi('PUT', '/api/lecturer-portal/session', {
      token: body.token, workshops: [{ id: workshopId, attachment_ids: [p1, p2] }], sharedAttachmentIds: [p2, foreign],
    });
    assert.equal(update.status, 200);
    const updated = await update.json();
    assert.equal(flag(updated.attachments, p1), false);
    assert.equal(flag(updated.attachments, p2), true);
    assert.equal(isShared(foreign), false, 'úprava nesdílí přílohu cizího workshopu');
    assert.equal(updated.attachments.some((a) => a.id === foreign), false);
    const audit = db.prepare("SELECT actor FROM audit_log WHERE action = 'catalog_attachment_share' ORDER BY id DESC LIMIT 1").get();
    assert.equal(audit.actor, `Lektor (${email})`);
  } finally {
    for (const id of attachmentIds) { try { deleteCatalogAttachment(id); } catch {} }
    if (workshopId) { try { deleteRow('workshops', workshopId, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    if (foreignWsId) { try { deleteRow('workshops', foreignWsId, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    if (accountId) { try { deleteLecturerAccount(accountId, { actor: 'Test cleanup' }); } catch {} }
    if (lecturerRowId) { try { deleteRow('lecturers', lecturerRowId, 'Test cleanup', { formId: FORM_ID }); } catch {} }
  }
});

test('UI: 📖 tlačítka na kartě (CS/EN, escapování), přepínač v adminu a koncept portálu', () => {
  const card = {
    first_name: 'Eva', ws_block1: 'Modlitba', preferred_lang: 'English',
    workshop_details: { ws_block1: { title: 'Modlitba', label: 'Modlitba', materials: [{ id: 7, filename: '<b>list</b>.pdf', sizeBytes: 10 }] } },
  };
  const html = renderCardHtml(card, { currentUid: 'MC A&B', showAllDays: true });
  assert.match(html, /<a class="lg-btn lg-ws-material" href="\/api\/kiosk\/materials\/7\?uid=MC%20A%26B" target="_blank" rel="noopener" title="Open workshop material">📖 &lt;b&gt;list&lt;\/b&gt;\.pdf<\/a>/);
  assert.match(renderCardHtml({ ...card, preferred_lang: 'Čeština' }, { currentUid: 'X', showAllDays: true }), /title="Otevřít materiál k workshopu"/);
  assert.doesNotMatch(renderCardHtml(card, { showAllDays: true }), /lg-ws-material/, 'bez visačky žádný odkaz');
  assert.doesNotMatch(renderCardHtml({ ...card, is_guest: true }, { currentUid: 'GUEST', showAllDays: true }), /lg-ws-material/, 'karta hosta nic');

  const attachments = [
    { id: 5, filename: 'a.pdf', sizeBytes: 1, sharedWithParticipants: true },
    { id: 6, filename: 'b.pdf', sizeBytes: 1, sharedWithParticipants: false },
  ];
  const picker = pickerInputHtml({ key: 'attachment_ids', type: 'text', locked: true }, '5,6', 'f', 'data-k="attachment_ids"', { attachments });
  assert.match(picker, /<input type="checkbox" data-share-attachment="5" checked> Sdílet s účastníky/);
  assert.match(picker, /<input type="checkbox" data-share-attachment="6"> Sdílet s účastníky/);
  const fakeRoot = { querySelectorAll: (sel) => (sel === '[data-share-attachment]:checked' ? [{ dataset: { shareAttachment: '5' } }] : []) };
  assert.deepEqual(readSharedAttachmentIds(fakeRoot), [5]);
  assert.deepEqual(readSharedAttachmentIds(null), []);

  const session = { lecturer: { data: { name: 'L' } }, workshops: [{ id: 1, data: { name: 'W' } }] };
  assert.equal(sessionSignature({ ...session, attachments: [{ id: 5, sharedWithParticipants: false }] }), sessionSignature(session), 'bez sdílení beze změny podpisu (starší koncepty platí)');
  assert.notEqual(sessionSignature({ ...session, attachments: [{ id: 5, sharedWithParticipants: true }] }), sessionSignature(session));

  const known = new Map([[5, { id: 5, filename: 'a.pdf', sharedWithParticipants: false }], [6, { id: 6, filename: 'b.pdf', sharedWithParticipants: true }]]);
  restoreDraft([], { email: 'l@test.local', lecturer: {}, workshops: [], attachments: [{ id: 5, sharedWithParticipants: true }, { id: 6 }, { id: 8, filename: 'c.pdf', sharedWithParticipants: true }] }, known);
  assert.equal(known.get(5).sharedWithParticipants, true, 'neuložená volba z konceptu');
  assert.equal(known.get(6).sharedWithParticipants, true, 'koncept bez příznaku nic nepřepíše');
  assert.equal(known.get(8).sharedWithParticipants, true);
});

test('Portál (468d46f): skryté pole attachment_ids ve Studiu neposílá sharedAttachmentIds a zachová sdílení admina', async () => {
  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origStorage = globalThis.localStorage;
  const ctx = createMockDom();
  const sentBodies = [];
  globalThis.document = ctx.documentMock;
  globalThis.window = ctx.windowMock;
  globalThis.localStorage = ctx.localStorageMock;
  globalThis.fetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, lecturer: { data: { name: 'L' } }, workshops: [], attachments: [] }), { status: 200 });
  };
  try {
    const baseFields = [
      { entity: 'lecturer', key: 'name', type: 'text', required: false, visible: true },
      { entity: 'workshop', key: 'name', type: 'text', required: false, visible: true },
    ];
    resetPortalStateForTest('cs', baseFields);
    portalState.mode = 'form';
    portalState.isEditMode = true;
    portalState.token = 'tok-hidden-att';
    portalState.workshops = [{ id: 1, values: { name: 'W', attachment_ids: [5] }, archived: false }];
    portalState.attachmentsById = new Map([[5, { id: 5, sharedWithParticipants: false }]]);
    await handlePortalSubmit();
    assert.equal(sentBodies.length, 1);
    assert.equal('sharedAttachmentIds' in sentBodies[0], false, 'skryté pole příloh nesmí poslat sharedAttachmentIds');

    resetPortalStateForTest('cs', [...baseFields, { entity: 'workshop', key: 'attachment_ids', type: 'attachments', required: false, visible: true }]);
    portalState.mode = 'form';
    portalState.isEditMode = true;
    portalState.token = 'tok-visible-att';
    portalState.workshops = [{ id: 1, values: { name: 'W', attachment_ids: [5] }, archived: false }];
    portalState.attachmentsById = new Map([[5, { id: 5, sharedWithParticipants: true }]]);
    await handlePortalSubmit();
    assert.equal(sentBodies.length, 2);
    assert.deepEqual(sentBodies[1].sharedAttachmentIds, [5]);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.localStorage = origStorage;
    resetPortalStateForTest('cs');
  }
});
