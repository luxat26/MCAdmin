// Staged (not yet attached) uploads of the lecturer portal: claim tokens, public read, file signatures (#353).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { db, getCurrentEditionFormId } from '../src/db.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import {
  deleteCatalogAttachment, deleteLecturerAccount, findCatalogAttachmentById, findLecturerAccountByEmail,
} from '../src/db/repos/lecturer-portal.repo.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import { buildDraft, restoreDraft } from '../public/js/lecturer/draft.js';
import { portalState, resetPortalStateForTest, handlePortalSubmit, renderCurrentView, uploadAttachmentFile } from '../public/js/lecturer.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAIAAAUAAXPEqz8AAAAASUVORK5CYII=', 'base64');
const PDF = Buffer.from('%PDF-1.4 staged');

let ipCounter = 1;
const portalApi = (method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': `10.66.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}` },
  body: JSON.stringify(body),
});
const upload = (ownerSlug, mimeType, bytes, extra = {}) => portalApi('POST', '/api/lecturer-portal/attachments', {
  ownerSlug, filename: 'soubor', mimeType, dataBase64: Buffer.from(bytes).toString('base64'), ...extra,
});

/** Runs `fn` with upload/submit helpers and removes everything it created. */
async function withPortal(fn) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const attachmentIds = [], emails = [];
  const track = (id) => { attachmentIds.push(id); return id; };
  const staged = async (ownerSlug, mimeType, bytes) => {
    const res = await upload(ownerSlug, mimeType, bytes);
    assert.equal(res.status, 200);
    const body = await res.json();
    return { id: track(body.attachment.id), token: body.claimToken };
  };
  const submit = async (who, { lecturer = {}, workshop = {}, ...rest } = {}) => {
    const email = `staged.${who}.${stamp}@test.local`;
    emails.push(email);
    return portalApi('POST', '/api/lecturer-portal/submit', {
      email, lecturer: { name: `Staged ${who} ${stamp}`, ...lecturer },
      workshops: [{ name: `Staged WS ${who} ${stamp}`, recording_consent: 'Ano', ...workshop }], ...rest,
    });
  };
  try { await fn({ staged, submit, track, stamp }); }
  finally {
    for (const id of attachmentIds) { try { deleteCatalogAttachment(id); } catch {} }
    for (const email of new Set(emails)) {
      const acc = findLecturerAccountByEmail(email, { formId: FORM_ID });
      if (!acc) continue;
      const ws = db.prepare("SELECT r.id FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE c.slug = 'workshops' AND c.form_id = ? AND r.data LIKE ?").all(FORM_ID, `%${stamp}%`);
      for (const w of ws) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId: FORM_ID }); } catch {} }
      try { deleteLecturerAccount(acc.id, { actor: 'Test cleanup' }); } catch {}
      try { deleteRow('lecturers', acc.lecturerRowId, 'Test cleanup', { formId: FORM_ID }); } catch {}
    }
  }
}
const isStaged = (id) => findCatalogAttachmentById(id)?.ownerRowId === null;

test('Submit: a staged file needs its own claim token; the uploader is not blocked by an attempt to take it', () => withPortal(async ({ staged, submit }) => {
  const pdf = await staged('workshops', 'application/pdf', PDF);
  const other = await staged('workshops', 'application/pdf', PDF);
  const photo = await staged('lecturers', 'image/png', PNG);
  assert.ok(pdf.token && other.token && photo.token);
  assert.notEqual(pdf.token, other.token);

  const attempts = {
    'no token': undefined,
    'empty map': {},
    'wrong token': { [pdf.id]: 'x'.repeat(pdf.token.length) },
    'short token': { [pdf.id]: 'x' },
    'non-string token': { [pdf.id]: [pdf.token] },
    'token of another file': { [pdf.id]: other.token },
    'map is a string': pdf.token,
  };
  for (const [label, claimTokens] of Object.entries(attempts)) {
    const res = await submit('b', { workshop: { attachment_ids: [pdf.id] }, sharedAttachmentIds: [pdf.id], claimTokens });
    assert.equal(res.status, 403, label);
    const body = await res.json();
    assert.match(body.errors['workshops.0.attachment_ids'], /Obnovte prosím stránku/, label);
  }
  const noPhotoToken = await submit('b', { lang: 'en', lecturer: { photo_attachment_id: photo.id }, claimTokens: { [photo.id]: pdf.token } });
  assert.equal(noPhotoToken.status, 403);
  assert.match((await noPhotoToken.json()).errors['lecturer.photo_attachment_id'], /reload the page/);

  // A photo is not a workshop file and a PDF is not a photo, even with a valid token.
  const photoAsPdf = await submit('b', { workshop: { attachment_ids: [photo.id] }, claimTokens: { [photo.id]: photo.token } });
  assert.equal(photoAsPdf.status, 403);
  assert.equal((await submit('b', { lecturer: { photo_attachment_id: pdf.id }, claimTokens: { [pdf.id]: pdf.token } })).status, 400);

  assert.ok([pdf.id, other.id, photo.id].every(isStaged), 'rejected attempts attach nothing');
  assert.equal(findCatalogAttachmentById(pdf.id).sharedWithParticipants, false);

  // Sharing somebody else's staged file without attaching it changes nothing.
  assert.equal((await submit('b', { sharedAttachmentIds: [pdf.id] })).status, 200);
  assert.equal(findCatalogAttachmentById(pdf.id).sharedWithParticipants, false);

  const ok = await submit('a', {
    lecturer: { photo_attachment_id: photo.id }, workshop: { attachment_ids: [pdf.id] }, sharedAttachmentIds: [pdf.id],
    claimTokens: { [pdf.id]: pdf.token, [photo.id]: photo.token },
  });
  assert.equal(ok.status, 200);
  const saved = await ok.json();
  assert.deepEqual(saved.attachments.map((a) => a.id).sort((x, y) => x - y), [pdf.id, photo.id].sort((x, y) => x - y));
  assert.equal(findCatalogAttachmentById(pdf.id).sharedWithParticipants, true);
  assert.equal(JSON.stringify(saved).includes(pdf.token), false);

  // Attached files belong to their record: not even the token of the upload moves them elsewhere.
  assert.equal((await submit('c', { workshop: { attachment_ids: [pdf.id] }, claimTokens: { [pdf.id]: pdf.token } })).status, 403);
}));

test('Session edit: staged files need the claim token, saved ones do not; repeating the save works', () => withPortal(async ({ staged, submit }) => {
  const created = await (await submit('a')).json();
  const wsId = created.workshops[0].id;
  const photo = await staged('lecturers', 'image/png', PNG), pdf = await staged('workshops', 'application/pdf', PDF);
  const body = { token: created.token, lecturer: { photo_attachment_id: photo.id }, workshops: [{ id: wsId, attachment_ids: [pdf.id] }], sharedAttachmentIds: [pdf.id] };
  const claimTokens = { [photo.id]: photo.token, [pdf.id]: pdf.token };

  assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', body)).status, 403);
  assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', { ...body, claimTokens: { [photo.id]: photo.token } })).status, 403);
  assert.ok(isStaged(photo.id) && isStaged(pdf.id));

  assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', { ...body, claimTokens })).status, 200);
  assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', { ...body, claimTokens })).status, 200, 'retry after a lost response');
  assert.equal((await portalApi('PUT', '/api/lecturer-portal/session', body)).status, 200, 'saved files need no token');
}));

test('Public read: a staged photo is 404 until it is saved', () => withPortal(async ({ staged, submit }) => {
  const photo = await staged('lecturers', 'image/png', PNG);
  const read = () => fetch(`${BASE}/api/public/catalog-attachments/${photo.id}`);
  assert.equal((await read()).status, 404);
  assert.equal((await submit('a', { lecturer: { photo_attachment_id: photo.id }, claimTokens: { [photo.id]: photo.token } })).status, 200);
  const res = await read();
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
}));

test('Upload: image content must match its MIME type; a bound upload returns no claim token', () => withPortal(async ({ submit, track }) => {
  const riff = (kind) => Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from(kind)]);
  const jpeg = (...rest) => Buffer.from([0xff, 0xd8, 0xff, ...rest]);
  const svg = Buffer.from('<svg onload="alert(1)">');
  for (const [label, mime, bytes] of [
    ['svg as png', 'image/png', svg], ['svg as jpeg', 'image/jpeg', svg], ['svg as webp', 'image/webp', svg],
    ['png as jpeg', 'image/jpeg', PNG], ['jpeg as png', 'image/png', jpeg(0xe0)], ['wav as webp', 'image/webp', riff('WAVE')],
    ['cut png', 'image/png', PNG.subarray(0, 7)], ['cut webp', 'image/webp', Buffer.from('RIFF')], ['cut jpeg', 'image/jpeg', Buffer.from([0xff, 0xd8])],
  ]) {
    const res = await upload('lecturers', mime, bytes);
    if (res.status === 200) track((await res.clone().json()).attachment.id);
    assert.equal(res.status, 400, label);
    assert.match((await res.json()).error, /musí být obrázek/, label);
  }
  for (const [label, mime, bytes] of [
    ['JFIF', 'image/jpeg', jpeg(0xe0, 0, 16)], ['Exif', 'image/jpeg', jpeg(0xe1, 0, 16)], ['raw DQT', 'image/jpeg', jpeg(0xdb, 0, 67)],
    ['png', 'image/png', PNG], ['webp', 'image/webp', riff('WEBPVP8 ')],
  ]) {
    const res = await upload('lecturers', mime, bytes);
    assert.equal(res.status, 200, label);
    track((await res.json()).attachment.id);
  }
  const created = await (await submit('a')).json();
  const bound = await (await upload('workshops', 'application/pdf', PDF, { token: created.token, ownerRowId: created.workshops[0].id })).json();
  track(bound.attachment.id);
  assert.equal('claimToken' in bound, false);
}));

test('Portal page: claim tokens survive a draft, are sent only for used files, and a restored photo has no broken preview', async () => {
  const orig = { fetch: globalThis.fetch, document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage, FileReader: globalThis.FileReader };
  const fields = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
  const ctx = createMockDom('');
  const sent = [];
  let nextId = 70;
  try {
    Object.assign(globalThis, { document: ctx.documentMock, window: ctx.windowMock, localStorage: ctx.localStorageMock });
    globalThis.FileReader = class { readAsDataURL() { this.result = 'data:application/pdf;base64,JVBERi0='; this.onload?.(); } };
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/attachments')) {
        const id = nextId++;
        return new Response(JSON.stringify({ ok: true, claimToken: `claim-${id}`, attachment: { id, ownerSlug: body.ownerSlug, ownerRowId: null, filename: body.filename, mimeType: body.mimeType, sizeBytes: 5 } }), { status: 200 });
      }
      sent.push(body);
      return new Response(JSON.stringify({ error: 'x' }), { status: 400 });
    };
    resetPortalStateForTest('cs', fields);
    Object.assign(portalState, { mode: 'form', email: 'draft@test.local' });
    const pdf = { type: 'application/pdf', size: 5 };
    await uploadAttachmentFile({ ...pdf, name: 'a.pdf' }, { ownerSlug: 'workshops', wsIndex: 0 });
    await uploadAttachmentFile({ ...pdf, name: 'removed.pdf' }, { ownerSlug: 'workshops', wsIndex: 0 });
    portalState.workshops[0].values.attachment_ids = [70];
    portalState.attachmentsById.set(90, { id: 90, ownerRowId: null, filename: 'foto.webp', mimeType: 'image/webp', claimToken: 'claim-90', previewDataUrl: 'data:image/webp;base64,AAAA' });
    portalState.lecturer.photo_attachment_id = 90;
    portalState.lecturer.name = 'Eva';
    Object.assign(portalState.workshops[0].values, { name: 'WS', recording_consent: 'Ano' });

    const draft = JSON.parse(JSON.stringify(buildDraft(portalState)));
    resetPortalStateForTest('cs', fields);
    Object.assign(portalState, restoreDraft(fields, draft, portalState.attachmentsById), { mode: 'form' });
    renderCurrentView();
    const profileHtml = ctx.domMap.get('lecProfileContainer').innerHTML;
    assert.match(profileHtml, /foto\.webp/);
    assert.doesNotMatch(profileHtml, /<img/);

    await handlePortalSubmit();
    Object.assign(portalState, { isEditMode: true, token: 'tok' });
    await handlePortalSubmit();
    assert.equal(sent.length, 2);
    for (const body of sent) assert.deepEqual(body.claimTokens, { 70: 'claim-70', 90: 'claim-90' });
  } finally {
    Object.assign(globalThis, orig);
    resetPortalStateForTest('cs');
  }
});
