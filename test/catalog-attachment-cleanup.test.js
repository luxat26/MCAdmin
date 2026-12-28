// Attachments are removed together with the record (or list entry) that used them, and never sooner (#354).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { db, tx, createForm, deleteForm, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import { createRow, deleteRow, setRowArchived, updateRow } from '../src/db/repos/catalog-rows.repo.js';
import { listRows, requireCatalog } from '../src/db/repos/catalogs.repo.js';
import {
  createCatalogAttachment, deleteCatalogAttachment, deleteLecturerAccount, findCatalogAttachmentById, findLecturerAccountByEmail,
  listSharedWorkshopMaterials, pruneStagedCatalogAttachments, setWorkshopAttachmentsShared,
} from '../src/db/repos/lecturer-portal.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();
const scope = { formId: FORM_ID };
const LECTURER_IP = { 'X-Forwarded-For': '10.88.3.54' }; // own rate-limit bucket; the test login refuses a forwarded address
const PDF = Buffer.from('%PDF-1.4 cleanup').toString('base64');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAIAAAUAAXPEqz8AAAAASUVORK5CYII=';
const exists = (id) => findCatalogAttachmentById(id) !== null;

const send = (method, url, body, headers = {}) => fetch(`${BASE}${url}`, {
  method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...headers },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});
async function adminHeaders() {
  const res = await send('POST', '/auth/dev/login', { email: 'superadmin@test.local' });
  assert.equal(res.status, 200);
  return { Cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

/** Helpers that create rows and files; everything left is removed at the end. */
async function withRecords(fn) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const rows = [], files = [];
  const row = (slug, data = {}, formId = FORM_ID) => {
    const created = createRow(slug, { name: `Cleanup ${slug} ${rows.length} ${stamp}`, ...data }, 'Test', { formId });
    rows.unshift([slug, created.id, formId]);
    return created.id;
  };
  const file = (ownerSlug, ownerRowId, filename = 'soubor.pdf') => {
    const isPhoto = ownerSlug === 'lecturers';
    const att = createCatalogAttachment({ ownerSlug, ownerRowId, filename, mimeType: isPhoto ? 'image/png' : 'application/pdf', dataBase64: isPhoto ? PNG : PDF });
    files.push(att.id);
    return att.id;
  };
  try { await fn({ row, file, stamp, files }); }
  finally {
    for (const [slug, id, formId] of rows) { try { deleteRow(slug, id, 'Test cleanup', { formId }); } catch {} }
    for (const id of files) deleteCatalogAttachment(id);
  }
}

test('Deleting a lecturer removes the photo and the files of their own workshops at once; a shared workshop keeps its files', () => withRecords(async ({ row, file }) => {
  const admin = await adminHeaders();
  const lecturer = row('lecturers'), colleague = row('lecturers');
  const photo = file('lecturers', lecturer);
  updateRow('lecturers', lecturer, { photo_attachment_id: photo }, 'Test', scope);
  const own = row('workshops', { lecturers: [lecturer] }), common = row('workshops', { lecturers: [lecturer, colleague] });
  const ownPdf = file('workshops', own, 'vlastni.pdf'), commonPdf = file('workshops', common);
  updateRow('workshops', own, { attachment_ids: String(ownPdf) }, 'Test', scope);
  updateRow('workshops', common, { attachment_ids: String(commonPdf) }, 'Test', scope);

  // Archiving and restoring keeps every file.
  for (const archived of [true, false]) {
    const res = await send('POST', `/api/admin/catalogs/lecturers/rows/${lecturer}/archive?formId=${FORM_ID}`, { archived }, admin);
    assert.equal(res.status, 200);
    setRowArchived('workshops', own, archived, 'Test', scope);
    assert.ok([photo, ownPdf, commonPdf].every(exists));
  }
  assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${photo}`)).status, 200);

  assert.equal((await send('DELETE', `/api/admin/catalogs/lecturers/rows/${lecturer}?formId=${FORM_ID}`, {}, admin)).status, 200);
  assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${photo}`)).status, 404);
  assert.equal(exists(photo), false);
  assert.equal(exists(ownPdf), false);
  assert.equal(exists(commonPdf), true);

  const audit = db.prepare("SELECT old_value FROM audit_log WHERE action = 'catalog_attachment_delete' ORDER BY id DESC LIMIT 2").all().flatMap((a) => JSON.parse(a.old_value));
  assert.deepEqual(audit.map((a) => a.attachmentId).sort((a, b) => a - b), [photo, ownPdf].sort((a, b) => a - b));
  assert.equal(audit.find((a) => a.attachmentId === ownPdf).filename, 'vlastni.pdf');
}));

test('A blocked delete and a rolled-back change keep the files', () => withRecords(async ({ row, file }) => {
  const admin = await adminHeaders();
  const block = listRows(requireCatalog('blocks', scope).id).find((r) => r.data?.code === 'BLOK1').id;
  const ws = row('workshops');
  const pdf = file('workshops', ws);
  updateRow('workshops', ws, { attachment_ids: String(pdf) }, 'Test', scope);
  row('workshop_terms', { block, workshop: ws });
  assert.equal((await send('DELETE', `/api/admin/catalogs/workshops/rows/${ws}?formId=${FORM_ID}`, {}, admin)).status, 409);
  assert.equal(exists(pdf), true);

  assert.throws(() => tx(() => { updateRow('workshops', ws, { attachment_ids: '' }, 'Test', scope); assert.equal(exists(pdf), false); throw new Error('rollback'); }), /rollback/);
  assert.equal(exists(pdf), true);
}));

test('Admin PATCH: a file taken off the list is deleted and leaves the kiosk card, other files stay', () => withRecords(async ({ row, file, stamp }) => {
  const admin = await adminHeaders();
  const initialLive = (await (await send('GET', '/api/admin/catalogs/live', null, admin)).json()).enabled;
  let regId = null;
  try {
    assert.equal((await send('PUT', '/api/admin/catalogs/live', { enabled: true }, admin)).status, 200);
    const name = `Cleanup kiosk ${stamp}`, uid = `MC-CLN${stamp.slice(-8)}`;
    const block = listRows(requireCatalog('blocks', scope).id).find((r) => r.data?.code === 'BLOK1').id;
    const ws = row('workshops', { name });
    row('workshop_terms', { block, workshop: ws });
    const keep = file('workshops', ws, 'keep.pdf'), drop = file('workshops', ws, 'drop.pdf'), unsaved = file('workshops', ws, 'unsaved.pdf');
    updateRow('workshops', ws, { attachment_ids: `${keep}, ${drop}` }, 'Test', scope);
    setWorkshopAttachmentsShared({ workshopRowIds: [ws], sharedIds: [keep, drop, unsaved], actor: 'Test' });
    regId = insertRegistration({ first_name: 'Eva', last_name: 'Testová', email: `cleanup.${stamp}@test.local`, ws_block1: name }, scope);
    tx(() => db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, regId));
    const materials = async () => ((await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uid)}`)).json()).card.workshop_details.ws_block1.materials || []).map((m) => m.id);
    const patch = async (data) => assert.equal((await send('PATCH', `/api/admin/catalogs/workshops/rows/${ws}?formId=${FORM_ID}`, { data }, admin)).status, 200);

    // Only listed files are offered: this also hides files taken off the list before this fix.
    assert.deepEqual(await materials(), [keep, drop]);
    await patch({ note: 'jen poznámka' });
    assert.ok([keep, drop, unsaved].every(exists));

    await patch({ attachment_ids: String(keep) });
    assert.equal(exists(drop), false);
    assert.equal(exists(keep), true);
    assert.equal(exists(unsaved), true, 'uploaded to the row, not saved by the lecturer yet');
    assert.deepEqual(await materials(), [keep]);
    assert.equal((await fetch(`${BASE}/api/kiosk/materials/${drop}?uid=${encodeURIComponent(uid)}`)).status, 404);

    const lecturer = row('lecturers'), photo = file('lecturers', lecturer);
    updateRow('lecturers', lecturer, { photo_attachment_id: photo }, 'Test', scope);
    assert.equal((await send('PATCH', `/api/admin/catalogs/lecturers/rows/${lecturer}?formId=${FORM_ID}`, { data: { photo_attachment_id: null } }, admin)).status, 200);
    assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${photo}`)).status, 404);
  } finally {
    if (regId) deleteRegistration(regId);
    await send('PUT', '/api/admin/catalogs/live', { enabled: initialLive }, admin);
  }
}));

test('A file listed by another record (also in another edition) moves to it instead of being deleted', () => withRecords(async ({ row, file, stamp }) => {
  let otherForm = createForm({ title: `Cleanup ${stamp}` });
  try {
    const first = row('workshops'), second = row('workshops'), third = row('workshops', {}, otherForm);
    const pdf = file('workshops', first);
    for (const [id, formId] of [[first, FORM_ID], [second, FORM_ID], [third, otherForm]]) updateRow('workshops', id, { attachment_ids: String(pdf) }, 'Test', { formId });
    const owner = () => findCatalogAttachmentById(pdf)?.ownerRowId;

    setRowArchived('workshops', second, true, 'Test', scope);
    updateRow('workshops', first, { attachment_ids: '' }, 'Test', scope);
    assert.equal(owner(), second, 'an archived record still needs its file');
    deleteRow('workshops', second, 'Test', scope);
    assert.equal(owner(), third);
    pruneStagedCatalogAttachments();
    assert.equal(owner(), third);

    updateRow('workshops', first, { attachment_ids: String(pdf) }, 'Test', scope);
    deleteForm(otherForm);
    otherForm = null;
    assert.equal(owner(), first);
    deleteRow('workshops', first, 'Test', scope);
    assert.equal(exists(pdf), false);
  } finally { if (otherForm) deleteForm(otherForm); }
}));

test('Portal session: a repeated workshop id is refused and deletes nothing; replaced files are removed', () => withRecords(async ({ file, files, stamp }) => {
  const email = `cleanup.${stamp}@test.local`;
  let lecturerId = null, wsId = null;
  try {
    const created = await (await send('POST', '/api/lecturer-portal/submit', {
      email, lecturer: { name: `Cleanup portal ${stamp}` }, workshops: [{ name: `Cleanup portal WS ${stamp}`, recording_consent: 'Ano' }],
    }, LECTURER_IP)).json();
    lecturerId = created.lecturer.id; wsId = created.workshops[0].id;
    const pdf = file('workshops', wsId), next = file('workshops', wsId);
    const put = (workshops) => send('PUT', '/api/lecturer-portal/session', { token: created.token, workshops }, LECTURER_IP);
    assert.equal((await put([{ id: wsId, attachment_ids: [pdf] }])).status, 200);
    assert.equal(exists(next), false, 'an upload the lecturer did not save is dropped, as before');

    for (const again of [wsId, String(wsId)]) {
      const res = await put([{ id: wsId, attachment_ids: [pdf] }, { id: again, attachment_ids: [] }]);
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /víckrát/);
      assert.equal(exists(pdf), true);
    }
    assert.equal((await put([{ id: wsId, archived: true }])).status, 200);
    assert.equal(exists(pdf), true);
    // Two new workshops have no id and are not duplicates.
    const added = await put([{ id: wsId, attachment_ids: [] }, ...[1, 2].map((n) => ({ name: `Cleanup new ${n} ${stamp}`, recording_consent: 'Ano' }))]);
    assert.equal(added.status, 200);
    assert.equal(exists(pdf), false);
    assert.equal((await added.json()).workshops.length, 3);
  } finally {
    const acc = findLecturerAccountByEmail(email, scope);
    if (acc) deleteLecturerAccount(acc.id, { actor: 'Test cleanup' });
    for (const w of listRows(requireCatalog('workshops', scope).id, { includeArchived: true })) if (String(w.data.name).includes(stamp)) deleteRow('workshops', w.id, 'Test cleanup', scope);
    if (lecturerId) deleteRow('lecturers', lecturerId, 'Test cleanup', scope);
    assert.ok(files.length);
  }
}));

test('A long file name is shortened to 200 characters and keeps its extension', () => withRecords(async ({ file }) => {
  const name = (input) => findCatalogAttachmentById(file('workshops', null, input)).filename;
  const long = name(`${'ř'.repeat(300)}.pdf`);
  assert.equal([...long].length, 200);
  assert.ok(long.endsWith('ř.pdf'));
  assert.equal([...name('📎'.repeat(250))].length, 200);
  assert.equal(name(`${'a'.repeat(196)}.pdf`), `${'a'.repeat(196)}.pdf`);
}));
