import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import {
  portalState, resetPortalStateForTest, handleLookupSubmit, loadSessionByToken, addWorkshopCard, handlePortalSubmit, initLecturerPortal,
} from '../public/js/lecturer.js';
import { DRAFT_STORAGE_KEY, DRAFT_TTL_MS, buildDraft, readDraft, sessionSignature } from '../public/js/lecturer/draft.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const DEFAULT_FIELDS = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
const schemaResponse = (fields = DEFAULT_FIELDS) => new Response(JSON.stringify({ ok: true, fields }), { status: 200 });

describe('Lecturer Portal draft survives refresh and lost connection', () => {
  let ctx, origFetch, origDoc, origWin, origStorage;
  const useDom = (search = '', storageMock = null) => {
    const next = createMockDom(search);
    if (storageMock) next.localStorageMock = storageMock;
    ctx = next;
    globalThis.document = ctx.documentMock; globalThis.window = ctx.windowMock; globalThis.localStorage = ctx.localStorageMock;
  };
  const storedDraft = () => JSON.parse(ctx.localStorageMock.getItem(DRAFT_STORAGE_KEY) || 'null');

  beforeEach(() => {
    origFetch = globalThis.fetch; origDoc = globalThis.document; origWin = globalThis.window; origStorage = globalThis.localStorage;
    useDom();
    resetPortalStateForTest('cs', DEFAULT_FIELDS);
  });
  afterEach(() => {
    globalThis.fetch = origFetch; globalThis.document = origDoc; globalThis.window = origWin; globalThis.localStorage = origStorage;
    resetPortalStateForTest('cs');
  });

  it('keeps typed workshops after a failed submit and restores them (incl. e-mail) after refresh', async () => {
    let submitOk = false, exists = false;
    globalThis.fetch = async (url, init = {}) => {
      if (url.endsWith('/schema')) return schemaResponse();
      if (url.endsWith('/lookup')) return new Response(JSON.stringify({ ok: true, exists }), { status: 200 });
      if (url.endsWith('/submit')) {
        if (!submitOk) throw new TypeError('Failed to fetch');
        const b = JSON.parse(init.body);
        return new Response(JSON.stringify({ ok: true, token: 'tok', editUrl: 'https://mc.cz/lektori?token=tok', emailSent: true, email: b.email,
          lecturer: { id: 1, data: b.lecturer }, workshops: b.workshops.map((w, i) => ({ id: 30 + i, archived: false, data: w })), attachments: [] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    await initLecturerPortal();
    ctx.domMap.get('lecLookupEmailInput').value = 'Kacka@Test.cz';
    await handleLookupSubmit();
    assert.equal(portalState.mode, 'form');

    const nameInput = ctx.makeEl('lec-ws0-name'); nameInput.value = 'Modlitba ve vlaku';
    ctx.domMap.set('lec-ws0-name', nameInput);
    ctx.domMap.get('lecWorkshopsContainer').listeners.input.forEach((fn) => fn({ target: nameInput }));
    portalState.attachmentsById.set(9, { id: 9, filename: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 5, previewDataUrl: 'data:x' });
    portalState.workshops[0].values.attachment_ids = [9];
    addWorkshopCard();
    portalState.lecturer.name = 'Kačka';
    portalState.workshops[0].values.recording_consent = 'Ano';
    portalState.workshops[1].values.name = 'Druhý WS';
    portalState.workshops[1].values.recording_consent = 'Ne';
    await handlePortalSubmit();
    assert.equal(portalState.mode, 'form', 'failed submit stays in the form');
    const draft = storedDraft();
    assert.equal(draft.email, 'kacka@test.cz');
    assert.equal(draft.workshops.length, 2);
    assert.deepEqual(draft.attachments, [{ id: 9, filename: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 5 }], 'preview data is not stored');

    // Refresh: fresh page state, same browser storage
    const storage = ctx.localStorageMock;
    resetPortalStateForTest('cs');
    useDom('', storage);
    await initLecturerPortal();
    assert.equal(portalState.mode, 'lookup', 'a shared device can still switch e-mail');
    assert.equal(ctx.domMap.get('lecLookupEmailInput').value, 'kacka@test.cz', 'e-mail is prefilled');
    assert.equal(portalState.lecturer.name, '', 'answers wait until the lookup confirms a new lecturer');
    await handleLookupSubmit();
    assert.equal(portalState.mode, 'form');
    assert.equal(portalState.isEditMode, false);
    assert.equal(portalState.email, 'kacka@test.cz');
    assert.equal(portalState.lecturer.name, 'Kačka');
    assert.deepEqual(portalState.workshops.map((w) => w.values.name), ['Modlitba ve vlaku', 'Druhý WS']);
    assert.equal(portalState.attachmentsById.get(9).filename, 'plan.pdf');

    submitOk = true;
    await handlePortalSubmit();
    assert.equal(portalState.mode, 'success');
    assert.equal(storedDraft(), null, 'successful submit clears the draft');
  });

  it('drops a new-form draft once the lookup finds the registration was saved (lost response)', async () => {
    globalThis.fetch = async (url) => (url.endsWith('/schema') ? schemaResponse()
      : new Response(JSON.stringify({ ok: true, exists: true, sent: true }), { status: 200 }));
    const lecturer = { ...portalState.lecturer, name: 'Kačka' };
    ctx.localStorageMock.setItem(DRAFT_STORAGE_KEY, JSON.stringify(buildDraft({ email: 'kacka@test.cz', isEditMode: false, lecturer, workshops: portalState.workshops, attachmentsById: new Map() })));
    await initLecturerPortal();
    assert.equal(ctx.domMap.get('lecLookupEmailInput').value, 'kacka@test.cz');
    await handleLookupSubmit();
    assert.equal(portalState.mode, 'magicSent');
    assert.equal(storedDraft(), null);
  });

  it('restores an unsaved edit only for the same lecturer and server version, ignores expired drafts', async () => {
    let serverName = 'Uložený WS';
    const payload = (email) => ({ ok: true, email, lecturer: { id: 5, data: { name: 'Eva', lang: 'cs' } },
      workshops: [{ id: 51, archived: false, data: { name: serverName, recording_consent: 'Ano' } }], attachments: [] });
    let sessionEmail = 'lec@test.cz';
    globalThis.fetch = async (url) => (url.endsWith('/schema') ? schemaResponse() : new Response(JSON.stringify(payload(sessionEmail)), { status: 200 }));
    const lecturer = { ...portalState.lecturer, name: 'Eva rozepsaná' };
    const workshops = [{ id: 51, archived: false, values: { ...portalState.workshops[0].values, name: 'Upravený WS' } }];
    ctx.localStorageMock.setItem(DRAFT_STORAGE_KEY, JSON.stringify(buildDraft({ email: 'lec@test.cz', isEditMode: true, lecturer, workshops, attachmentsById: new Map(), draftBase: sessionSignature(payload('lec@test.cz')) })));

    await loadSessionByToken('tok');
    assert.equal(portalState.lecturer.name, 'Eva rozepsaná');
    assert.equal(portalState.workshops[0].values.name, 'Upravený WS');
    assert.equal(portalState.workshops[0].id, 51);

    sessionEmail = 'jiny@test.cz';
    await loadSessionByToken('tok2');
    assert.equal(portalState.lecturer.name, 'Eva', 'draft of another lecturer is ignored');

    sessionEmail = 'lec@test.cz'; serverName = 'Opraveno v adminu';
    await loadSessionByToken('tok');
    assert.equal(portalState.workshops[0].values.name, 'Opraveno v adminu', 'stale draft never overwrites newer server data');

    assert.equal(readDraft({ mode: 'edit', email: 'lec@test.cz' }, { now: Date.now() + DRAFT_TTL_MS + 1 }), null, 'expired draft');
    assert.equal(readDraft({ mode: 'new' }), null, 'edit draft never fills a new registration');
  });
});
