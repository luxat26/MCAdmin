import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../public/js/lecturer/i18n.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import {
  portalState, resetPortalStateForTest, initLecturerPortal, handlePortalSubmit, renderCurrentView,
  addWorkshopCard, removeWorkshopCard, uploadAttachmentFile,
} from '../public/js/lecturer.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const FIELDS = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

describe('Lecturer portal file upload (#391)', () => {
  const GLOBALS = ['fetch', 'document', 'window', 'localStorage', 'FileReader', 'Image'];
  let saved, ctx, submits, uploads, onChange, submitBtn, nextId;

  beforeEach(async () => {
    saved = Object.fromEntries(GLOBALS.map((k) => [k, globalThis[k]]));
    ctx = createMockDom();
    ctx.documentMock.querySelector = () => null;
    const makeEl = ctx.documentMock.createElement;
    ctx.documentMock.createElement = (tag) => (tag === 'canvas'
      ? { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/webp;base64,AAAA' }
      : makeEl(tag));
    submits = []; uploads = []; nextId = 50;
    Object.assign(globalThis, {
      document: ctx.documentMock, window: ctx.windowMock, localStorage: ctx.localStorageMock,
      FileReader: class { readAsDataURL(f) { if (f.unreadable) return this.onerror?.(); this.result = `data:${f.type || 'application/octet-stream'};base64,JVBERi0=`; this.onload?.(); } },
      Image: class { set src(url) { this.naturalWidth = 10; this.naturalHeight = 10; globalThis.Image.lastSrc = url; if (globalThis.Image.broken) this.onerror?.(); else this.onload?.(); } },
      // Uploads stay pending until the test settles them.
      fetch: (url, init = {}) => {
        if (url.endsWith('/schema')) return Promise.resolve(json({ ok: true, fields: FIELDS }));
        const body = JSON.parse(init.body);
        if (!url.endsWith('/attachments')) { submits.push(body); return Promise.resolve(json({ error: 'x' }, 400)); }
        return new Promise((resolve, reject) => {
          const id = nextId++;
          uploads.push({
            id, body, signal: init.signal, fail: reject, respond: resolve,
            finish: () => resolve(json({ ok: true, claimToken: `c${id}`, attachment: { id, ownerRowId: null, filename: body.filename, mimeType: body.mimeType, sizeBytes: 5 } })),
          });
        });
      },
    });
    resetPortalStateForTest('cs', FIELDS);
    await initLecturerPortal();
    Object.assign(portalState, { mode: 'form', email: 'upload@test.local' });
    portalState.lecturer.name = 'Eva';
    addWorkshopCard();
    portalState.workshops.forEach((ws, i) => Object.assign(ws.values, { name: `WS ${i}`, recording_consent: 'Ano' }));
    renderCurrentView();
    onChange = ctx.domMap.get('lecWorkshopsContainer').listeners.change.at(-1);
    submitBtn = ctx.domMap.get('lecSubmitBtn');
  });
  afterEach(() => { Object.assign(globalThis, saved); mock.timers.reset(); resetPortalStateForTest('cs'); });

  const pick = (slug, files, ws = 0) => onChange({ target: { files, getAttribute: (k) => ({ 'data-upload': slug, 'data-ws': String(ws) })[k] ?? null } });
  const pdf = (name = 'a.pdf', type = 'application/pdf') => ({ name, type, size: 5 });
  const inputTag = (box, id) => new RegExp(`<input[^>]*id="${id}-file"[^>]*>`).exec(ctx.domMap.get(box).innerHTML)[0];

  it('blocks submit and the active input during a photo or PDF upload, then sends the uploaded files', async () => {
    const photo = pick('lecturers', [{ name: 'p.png', type: 'image/png', size: 5 }]);
    const att = pick('workshops', [pdf()], 1);
    await settle();
    assert.equal(uploads.length, 2);
    renderCurrentView();
    assert.equal(submitBtn.disabled, true);
    assert.equal(submitBtn.textContent, t('cs', 'submitUploadingBtn'));
    assert.match(inputTag('lecProfileContainer', 'lec-lecturer-photo_attachment_id'), / disabled>/);
    assert.match(inputTag('lecWorkshopsContainer', 'lec-ws1-attachment_ids'), / disabled>/);
    assert.doesNotMatch(inputTag('lecWorkshopsContainer', 'lec-ws0-attachment_ids'), / disabled>/);
    await handlePortalSubmit();
    assert.equal(submits.length, 0);

    const photoUpload = uploads.find((u) => u.body.ownerSlug === 'lecturers'), pdfUpload = uploads.find((u) => u.body.ownerSlug === 'workshops');
    photoUpload.finish(); await photo;
    assert.equal(submitBtn.disabled, true, 'the PDF is still uploading');
    pdfUpload.finish(); await att;
    assert.equal(submitBtn.disabled, false);
    await handlePortalSubmit();
    assert.equal(submits.length, 1);
    assert.equal(submits[0].lecturer.photo_attachment_id, photoUpload.id);
    assert.deepEqual(submits[0].workshops.map((w) => w.attachment_ids), ['', String(pdfUpload.id)]);
  });

  it('keeps the file with its own card when an earlier card is removed, and ignores the rest when its card is removed', async () => {
    const done = pick('workshops', [pdf('one.pdf'), pdf('two.pdf')], 1);
    await settle();
    removeWorkshopCard(0);
    uploads[0].finish(); await settle();
    uploads[1].finish(); await done;
    assert.equal(portalState.workshops.length, 1);
    assert.deepEqual(portalState.workshops[0].values.attachment_ids, [uploads[0].id, uploads[1].id]);

    addWorkshopCard(); addWorkshopCard();
    const removed = pick('workshops', [pdf('x.pdf'), pdf('y.pdf')], 1);
    await settle();
    removeWorkshopCard(1);
    assert.equal(submitBtn.disabled, false, 'the card with the upload is gone');
    uploads[2].finish(); await removed;
    assert.equal(uploads.length, 3, 'second file of a removed card is not sent');
    assert.deepEqual(portalState.workshops[1].values.attachment_ids, []);
    const failing = pick('workshops', [pdf()], 1);
    await settle();
    removeWorkshopCard(1);
    uploads[3].fail(new TypeError('Failed to fetch')); await failing;
    assert.deepEqual(portalState.fieldErrors, {});
  });

  it('unlocks the form with a localized message when the upload fails, is cut off or hangs', async () => {
    for (const settleUpload of [(u) => u.fail(new TypeError('Failed to fetch')), (u) => u.respond(new Response('{"ok":tr', { status: 200 }))]) {
      const done = pick('workshops', [pdf()]);
      await settle();
      settleUpload(uploads.at(-1)); await done;
      assert.equal(portalState.fieldErrors['ws.0.attachment_ids'], t('cs', 'errGenericNetwork'));
      assert.equal(submitBtn.disabled, false);
    }
    mock.timers.enable({ apis: ['setTimeout'] });
    const done = pick('lecturers', [{ name: 'p.png', type: 'image/png', size: 5 }]);
    await settle();
    const hanging = uploads.at(-1);
    mock.timers.tick(120_000); await done;
    assert.equal(portalState.fieldErrors['lecturer.photo_attachment_id'], t('cs', 'attTimeoutError'));
    assert.equal(hanging.signal.aborted, true);
    assert.equal(submitBtn.disabled, false);
    hanging.finish(); await settle();
    assert.equal(portalState.lecturer.photo_attachment_id, null, 'a late answer is not attached after the error');
  });

  it('derives an unknown file type from the extension and still refuses a known wrong type', async () => {
    for (const [name, slug, type, mime] of [
      ['Handout.PDF', 'workshops', '', 'application/pdf'], ['cloud.pdf', 'workshops', 'application/octet-stream', 'application/pdf'],
      ['p.webp', 'lecturers', '', 'image/webp'], ['p.jpg', 'lecturers', '', 'image/jpeg'], ['p.JPEG', 'lecturers', '', 'image/jpeg'], ['p.png', 'lecturers', '', 'image/png'],
    ]) {
      const done = uploadAttachmentFile({ name, type, size: 5 }, { ownerSlug: slug, wsIndex: 0 });
      await settle();
      uploads.at(-1).finish(); await done;
      if (slug === 'workshops') assert.equal(uploads.at(-1).body.mimeType, mime);
      else assert.ok(globalThis.Image.lastSrc.startsWith(`data:${mime};base64,`), name);
    }
    for (const [name, type, slug] of [['a.pdf', 'text/plain', 'workshops'], ['a.png', '', 'workshops'], ['a', '', 'workshops'], ['a.pdf', '', 'lecturers'], ['a.svg', '', 'lecturers']]) {
      await assert.rejects(() => uploadAttachmentFile({ name, type, size: 5 }, { ownerSlug: slug, wsIndex: 0 }), /PDF|WEBP/);
    }
  });

  it('reports unreadable files and broken images in the page language', async () => {
    globalThis.Image.broken = true;
    for (const lang of ['cs', 'en']) {
      portalState.lang = lang;
      const photo = { name: 'p.png', type: 'image/png', size: 5 };
      await assert.rejects(() => uploadAttachmentFile(photo, { ownerSlug: 'lecturers' }), { message: t(lang, 'attImageError') });
      await assert.rejects(() => uploadAttachmentFile({ ...photo, unreadable: true }, { ownerSlug: 'lecturers' }), { message: t(lang, 'attReadError') });
      await assert.rejects(() => uploadAttachmentFile({ ...pdf(), unreadable: true }, { ownerSlug: 'workshops', wsIndex: 0 }), { message: t(lang, 'attReadError') });
    }
  });
});
