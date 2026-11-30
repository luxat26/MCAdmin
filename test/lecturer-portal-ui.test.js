import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_IMAGE_SIDE, MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS, I18N, normalizeLang, t, countWords, formatFileSize,
} from '../public/js/lecturer/i18n.js';
import {
  serializeEquipmentNote, parseEquipmentNote, serializePreferredSlots, parsePreferredSlots,
} from '../public/js/lecturer/schema-fields.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import {
  portalState, resetPortalStateForTest, escapeHtml, portalFetch,
  computeScaledDimensions, compressImageFile, uploadAttachmentFile,
  setLanguage, handleLookupSubmit, handleRecoverySubmit, loadSessionByToken,
  addWorkshopCard, removeWorkshopCard, toggleWorkshopArchived,
  handlePortalSubmit, continueEditing, initLecturerPortal, renderCurrentView,
} from '../public/js/lecturer.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const ROOT = process.cwd();
const DEFAULT_FIELDS = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
const SLOT_OPTIONS = DEFAULT_FIELDS.find((f) => f.key === 'preferred_slots').options;
const schemaResponse = (fields = DEFAULT_FIELDS) => new Response(JSON.stringify({ ok: true, fields }), { status: 200 });

function createMockDom(initialSearch = '') {
  const domMap = new Map();
  const makeClassList = () => ({
    set: new Set(),
    add(c) { this.set.add(c); },
    remove(c) { this.set.delete(c); },
    toggle(c, force) { force === undefined ? (this.set.has(c) ? this.set.delete(c) : this.set.add(c)) : (force ? this.set.add(c) : this.set.delete(c)); },
    contains(c) { return this.set.has(c); },
  });
  const makeEl = (id) => ({
    id, value: '', checked: false, textContent: '', innerHTML: '', className: '', disabled: false,
    placeholder: '', style: { display: '' }, listeners: {}, classList: makeClassList(),
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    removeAttribute(k) { this.attrs.delete(k); },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    querySelectorAll() { return []; },
  });

  const ids = [
    'lecLangCsBtn', 'lecLangEnBtn', 'lecThemeToggleBtn', 'lecLoadingCard', 'lecLoadingText',
    'lecTokenErrorCard', 'lecTokenErrorTitle', 'lecTokenErrorText', 'lecRecoveryForm',
    'lecRecoveryEmailLabel', 'lecRecoveryEmailInput', 'lecRecoveryError', 'lecRecoverySubmitBtn', 'lecRecoveryBackBtn',
    'lecLookupView', 'lecIntroCard', 'lecIntroEyebrow', 'lecIntroTitle', 'lecIntroBody',
    'lecLookupCard', 'lecLookupTitle', 'lecLookupSubtitle', 'lecLookupForm', 'lecHoneypot',
    'lecLookupEmailLabel', 'lecLookupEmailInput', 'lecLookupError', 'lecLookupSubmitBtn',
    'lecMagicSentCard', 'lecMagicSentTitle', 'lecMagicSentText', 'lecTryAnotherEmailBtn',
    'lecFormView', 'lecFormHeader', 'lecFormEyebrow', 'lecFormTitle', 'lecFormSubtitle', 'lecModeBadge',
    'lecRequiredLegend', 'lecErrorBanner', 'lecPortalForm', 'lecProfileContainer', 'lecWorkshopsContainer',
    'lecAddWorkshopBtn', 'lecSubmitBtn', 'lecSuccessCard', 'lecSuccessTitle', 'lecSuccessSubtitle',
    'lecSuccessMailStatus', 'lecSummaryBox', 'lecContinueEditBtn',
  ];
  for (const id of ids) domMap.set(id, makeEl(id));

  const documentMock = {
    title: '',
    readyState: 'complete',
    documentElement: makeEl('html'),
    getElementById: (id) => domMap.get(id) || null,
    createElement: (tag) => makeEl(tag),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const windowMock = {
    location: { href: `http://localhost/lektori${initialSearch}`, search: initialSearch },
    history: { replaceState(_s, _t, nextUrl) { windowMock.location.href = nextUrl; windowMock.location.search = new URL(nextUrl).search; } },
    scrollTo() {},
  };
  const storage = new Map();
  const localStorageMock = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) };
  return { domMap, makeEl, documentMock, windowMock, localStorageMock };
}

describe('Lecturer Portal UI (/lektori): Static, HTTP & Security Guardrails', () => {
  it('serves /lektori, CSS, and ES6 JS modules with HTTP 200', async () => {
    for (const [url, pattern] of [
      ['/lektori', /id="lecPortalForm"/],
      ['/css/lecturer.css', /\.lec-ws-card/],
      ['/js/lecturer.js', /export async function handlePortalSubmit/],
      ['/js/lecturer/i18n.js', /MAX_WORKSHOP_ATTACHMENTS/],
      ['/js/lecturer/schema-fields.js', /export function renderPortalField/],
    ]) {
      const res = await fetch(`${BASE}${url}`);
      assert.equal(res.status, 200, `${url} should return 200`);
      assert.match(await res.text(), pattern);
    }
  });

  it('enforces line limits, unique HTML IDs, UTF-8, isolation, CSP & CSRF invariants', () => {
    const limits = [
      ['public/lecturer.html', 250],
      ['public/css/lecturer.css', 450],
      ['public/js/lecturer/i18n.js', 350],
      ['public/js/lecturer.js', 550],
      ['public/js/lecturer/schema-fields.js', 300],
    ];
    for (const [rel, maxLines] of limits) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const lines = content.split(/\r?\n/).length;
      assert.ok(lines < maxLines, `${rel} has ${lines} lines (must be < ${maxLines})`);
      assert.equal(content.includes('\uFFFD'), false, `${rel} contains replacement char`);
    }

    const html = fs.readFileSync(path.join(ROOT, 'public/lecturer.html'), 'utf8');
    const seen = new Set();
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      assert.equal(seen.has(m[1]), false, `Duplicate HTML id "${m[1]}"`);
      seen.add(m[1]);
    }
    assert.ok(html.includes('href="/css/participant.css?v=6"'));
    assert.ok(html.includes('href="/css/lecturer.css?v=1"'));

    const js = fs.readFileSync(path.join(ROOT, 'public/js/lecturer.js'), 'utf8');
    const fieldsJs = fs.readFileSync(path.join(ROOT, 'public/js/lecturer/schema-fields.js'), 'utf8');
    for (const src of [js, fieldsJs]) {
      assert.equal(/\bjs\/admin\b/.test(src), false);
      assert.equal(/\b(?:alert|confirm|prompt)\s*\(/.test(src), false);
      assert.equal(/URL\.createObjectURL/.test(src), false);
    }
    assert.ok(js.includes("'X-Requested-With': 'fetch'"));
  });
});

describe('Lecturer Portal i18n, word counter, equipment & slots helpers', () => {
  it('maintains 100% key parity between cs/en and keeps field texts out of the frame dictionary', () => {
    const csKeys = Object.keys(I18N.cs).sort();
    const enKeys = Object.keys(I18N.en).sort();
    assert.deepEqual(enKeys, csKeys);
    for (const key of ['wsAudienceLabel', 'profNameLabel', 'wsRecordingHint', 'errBriefWordsExceeded']) assert.equal(key in I18N.cs, false, key);
    assert.equal(t('cs', 'errRequired', { label: 'Jméno' }), 'Vyplňte prosím „Jméno“.');
    assert.equal(normalizeLang('en-US'), 'en');
    assert.equal(normalizeLang('cs'), 'cs');
    assert.equal(MAX_IMAGE_SIDE, 1200);
    assert.equal(MAX_ATTACHMENT_BYTES, 2 * 1024 * 1024);
    assert.equal(MAX_WORKSHOP_ATTACHMENTS, 5);
  });

  it('counts words and round-trips equipment & preferred slots bidirectionally', () => {
    assert.equal(countWords(''), 0);
    assert.equal(countWords('  jedna   dva\ntři  '), 3);
    assert.equal(formatFileSize(1536), '2 KB');

    assert.equal(serializeEquipmentNote({ hasProjector: true, otherText: '' }), 'Projektor');
    assert.equal(serializeEquipmentNote({ hasProjector: true, otherText: 'HDMI kabel' }), 'Projektor; HDMI kabel');
    assert.equal(serializeEquipmentNote({ hasProjector: false, otherText: 'Flipchart' }), 'Flipchart');
    assert.deepEqual(parseEquipmentNote('Projector, 2 mics'), { hasProjector: true, otherText: '2 mics' });
    assert.deepEqual(parseEquipmentNote('Projektor; HDMI kabel'), { hasProjector: true, otherText: 'HDMI kabel' });
    assert.deepEqual(parseEquipmentNote('Mikrofon'), { hasProjector: false, otherText: 'Mikrofon' });

    const serialized = serializePreferredSlots({ selectedSlots: ['Sobota odpoledne', 'Pátek dopoledne'], extraNote: 'jen do 17:00', options: SLOT_OPTIONS });
    assert.equal(serialized, 'Pátek dopoledne, Sobota odpoledne, jen do 17:00');
    assert.deepEqual(parsePreferredSlots('FRIDAY MORNING, sobota odpoledne, jen do 17:00', SLOT_OPTIONS), {
      selectedSlots: ['Pátek dopoledne', 'Sobota odpoledne'],
      extraNote: 'jen do 17:00',
    });
  });
});

describe('Image scaling & <canvas> compression (CSP data URLs)', () => {
  let origDoc, origFileReader, origImage;
  beforeEach(() => {
    origDoc = globalThis.document;
    origFileReader = globalThis.FileReader;
    origImage = globalThis.Image;
  });
  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.FileReader = origFileReader;
    globalThis.Image = origImage;
  });

  it('computes scaled dimensions and compresses via FileReader + <canvas> with JPEG fallback', async () => {
    assert.deepEqual(computeScaledDimensions(800, 600), { width: 800, height: 600 });
    assert.deepEqual(computeScaledDimensions(2400, 1600), { width: 1200, height: 800 });
    assert.deepEqual(computeScaledDimensions(900, 1800), { width: 600, height: 1200 });

    const canvasDims = [];
    const bigB64 = 'A'.repeat(400);
    const smallB64 = 'B'.repeat(40);
    globalThis.FileReader = class {
      readAsDataURL() { this.result = 'data:image/png;base64,AAAA'; this.onload?.(); }
    };
    globalThis.Image = class {
      set src(_v) { this.naturalWidth = 2400; this.naturalHeight = 1200; this.onload?.(); }
    };
    globalThis.document = {
      createElement: () => ({
        set width(v) { this._w = v; },
        get width() { return this._w; },
        set height(v) { this._h = v; },
        get height() { return this._h; },
        getContext: () => ({ drawImage: (_i, _x, _y, w, h) => canvasDims.push({ w, h }) }),
        toDataURL: (mime, q) => {
          if (mime === 'image/webp') return 'data:image/png;base64,FALLBACK'; // Simulate browser without WebP encode
          return q > 0.7 ? `data:image/jpeg;base64,${bigB64}` : `data:image/jpeg;base64,${smallB64}`;
        },
      }),
    };

    const out = await compressImageFile({ name: 'portret.png', type: 'image/png' }, { maxBytes: 100 });
    assert.deepEqual(canvasDims, [{ w: 1200, h: 600 }]);
    assert.equal(out.mimeType, 'image/jpeg');
    assert.equal(out.filename, 'portret.jpg');
    assert.equal(out.dataBase64, smallB64);
    assert.ok(out.dataUrl.startsWith('data:image/jpeg;base64,'));
  });
});

describe('Lecturer Portal UI E2E state & DOM flows (AC 1–AC 4)', () => {
  let ctx, origFetch, origDoc, origWin, origStorage;

  beforeEach(() => {
    origFetch = globalThis.fetch;
    origDoc = globalThis.document;
    origWin = globalThis.window;
    origStorage = globalThis.localStorage;
    ctx = createMockDom();
    globalThis.document = ctx.documentMock;
    globalThis.window = ctx.windowMock;
    globalThis.localStorage = ctx.localStorageMock;
    resetPortalStateForTest('cs', DEFAULT_FIELDS);
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.localStorage = origStorage;
    resetPortalStateForTest('cs');
  });

  it('AC 1: initializes from ?lang=en and switches EN -> CS -> EN preserving unsaved workshop inputs', async () => {
    ctx = createMockDom('?lang=en');
    globalThis.document = ctx.documentMock;
    globalThis.window = ctx.windowMock;
    globalThis.fetch = async (url) => (url.endsWith('/schema') ? schemaResponse() : new Response('{}', { status: 404 }));
    await initLecturerPortal();
    assert.equal(portalState.lang, 'en');
    assert.match(ctx.domMap.get('lecIntroTitle').textContent, /Welcome to the Lecturer Portal/);

    portalState.mode = 'form';
    const wsNameInput = ctx.makeEl('lec-ws0-name');
    wsNameInput.value = 'Practical Prayer';
    ctx.domMap.set('lec-ws0-name', wsNameInput);

    setLanguage('cs');
    assert.equal(portalState.lang, 'cs');
    assert.equal(portalState.workshops[0].values.name, 'Practical Prayer');
    assert.ok(ctx.domMap.get('lecWorkshopsContainer').innerHTML.includes('Bible gems (Biblické poklady)'));
    assert.ok(ctx.domMap.get('lecWorkshopsContainer').innerHTML.includes('Pro koho je workshop vhodný'));

    setLanguage('en');
    assert.equal(portalState.lang, 'en');
    assert.equal(portalState.workshops[0].values.name, 'Practical Prayer');
    assert.ok(ctx.domMap.get('lecWorkshopsContainer').innerHTML.includes('Who is this workshop suitable for?'));
  });

  it('AC 2: handles lookup, staged photo upload, client >250 word block, 2 workshops submit with CSRF & XSS escaping', async () => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/lookup')) {
        const exists = JSON.parse(init.body).email === 'existing@test.cz';
        return new Response(JSON.stringify({ ok: true, exists }), { status: 200 });
      }
      if (url.endsWith('/attachments')) {
        return new Response(JSON.stringify({ ok: true, attachment: { id: 77, ownerSlug: 'lecturers', ownerRowId: null, filename: 'pic.webp', mimeType: 'image/webp', sizeBytes: 12 } }), { status: 200 });
      }
      if (url.endsWith('/submit')) {
        const b = JSON.parse(init.body);
        return new Response(JSON.stringify({
          ok: true, token: 'tok-new', editUrl: 'https://mc.cz/lektori?token=tok-new', emailSent: true,
          email: b.email, lecturer: { id: 10, data: b.lecturer },
          workshops: b.workshops.map((w, idx) => ({ id: 20 + idx, archived: false, data: w })), attachments: [],
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    // Existing email -> magicSent view
    ctx.domMap.get('lecLookupEmailInput').value = 'existing@test.cz';
    await handleLookupSubmit();
    assert.equal(portalState.mode, 'magicSent');

    // New email -> form view
    portalState.mode = 'lookup';
    ctx.domMap.get('lecLookupEmailInput').value = 'new@test.cz';
    await handleLookupSubmit();
    assert.equal(portalState.mode, 'form');
    assert.equal(portalState.email, 'new@test.cz');

    // Mock FileReader/Image/canvas for staged photo upload (must omit ownerRowId!)
    const origFR = globalThis.FileReader, origImg = globalThis.Image, origCreate = ctx.documentMock.createElement;
    globalThis.FileReader = class { readAsDataURL() { this.result = 'data:image/png;base64,AA=='; this.onload?.(); } };
    globalThis.Image = class { set src(_v) { this.naturalWidth = 600; this.naturalHeight = 400; this.onload?.(); } };
    ctx.documentMock.createElement = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/webp;base64,AAAA' });
    try {
      await uploadAttachmentFile({ name: 'pic.png', type: 'image/png' }, { ownerSlug: 'lecturers' });
    } finally {
      globalThis.FileReader = origFR; globalThis.Image = origImg; ctx.documentMock.createElement = origCreate;
    }
    const attCall = calls.find((c) => c.url.endsWith('/attachments'));
    assert.equal(attCall.body.ownerRowId, undefined);
    assert.equal(portalState.lecturer.photo_attachment_id, 77);

    // Client limit of max 5 attachments per workshop
    portalState.workshops[0].values.attachment_ids = [1, 2, 3, 4, 5];
    await assert.rejects(() => uploadAttachmentFile({ name: '6.pdf', type: 'application/pdf', size: 10 }, { ownerSlug: 'workshops', wsIndex: 0 }), /5/);
    portalState.workshops[0].values.attachment_ids = [];

    // Add 2nd workshop, test > 250 word client block before fetch
    addWorkshopCard();
    assert.equal(portalState.workshops.length, 2);
    portalState.lecturer.name = 'Jan <script>alert(1)</script>';
    portalState.workshops[0].values.name = 'WS 1 <b>XSS</b>';
    portalState.workshops[0].values.recording_consent = 'Ano';
    portalState.workshops[0].values.brief_description = Array.from({ length: 251 }, (_, i) => `w${i}`).join(' ');
    portalState.workshops[1].values.name = 'WS 2';
    portalState.workshops[1].values.recording_consent = 'Ne';

    const callsBefore = calls.length;
    await handlePortalSubmit();
    assert.equal(calls.length, callsBefore);
    assert.match(portalState.fieldErrors['ws.0.brief_description'], /250/);

    // Fix word count & submit
    portalState.workshops[0].values.brief_description = 'Krátký popis.';
    await handlePortalSubmit();
    const submitCall = calls.find((c) => c.url.endsWith('/submit'));
    assert.equal(submitCall.headers['X-Requested-With'], 'fetch');
    assert.equal('email' in submitCall.body.lecturer, false);
    assert.equal(submitCall.body.workshops.length, 2);
    assert.equal(submitCall.body.lecturer.photo_attachment_id, 77);
    assert.equal(submitCall.body.workshops[0].preferred_slots, '');
    assert.equal(submitCall.body.workshops[0].attachment_ids, '');
    assert.equal(portalState.mode, 'success');

    const summaryHtml = ctx.domMap.get('lecSummaryBox').innerHTML;
    assert.ok(summaryHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!summaryHtml.includes('<script>alert(1)</script>'));
    assert.ok(summaryHtml.includes('WS 1 &lt;b&gt;XSS&lt;/b&gt;'));
    assert.ok(summaryHtml.includes('WS 2'));

    continueEditing();
    assert.equal(portalState.mode, 'form');
  });

  it('AC 3 & AC 4: Magic-Link load, non-blocking cancel/restore preserving edits, and invalid token recovery', async () => {
    const putBodies = [];
    globalThis.fetch = async (url, init = {}) => {
      if (url.includes('token=bad-tok')) return new Response(JSON.stringify({ error: 'Neplatný odkaz.' }), { status: 401 });
      if (url.includes('token=good-tok') && (!init.method || init.method === 'GET')) {
        return new Response(JSON.stringify({
          ok: true, email: 'lec@test.cz',
          lecturer: { id: 5, data: { name: 'Eva', lang: 'cs', meals_wanted: 'Ano' } },
          workshops: [
            { id: 51, archived: false, data: { name: 'Uložený WS', recording_consent: 'Ano', note: 'Projektor; Kabel', preferred_slots: 'Friday morning' } },
          ],
          attachments: [],
        }), { status: 200 });
      }
      if (url.endsWith('/session') && init.method === 'PUT') {
        const body = JSON.parse(init.body);
        putBodies.push(body);
        const archivedVal = typeof body.workshops[0].archived === 'boolean' ? body.workshops[0].archived : false;
        return new Response(JSON.stringify({
          ok: true, email: 'lec@test.cz',
          lecturer: { id: 5, data: { name: 'Eva Upravená', lang: 'cs' } },
          workshops: [{ id: 51, archived: archivedVal, data: { name: 'Uložený WS', recording_consent: 'Ano' } }],
          attachments: [],
        }), { status: 200 });
      }
      if (url.endsWith('/lookup')) return new Response(JSON.stringify({ ok: true, exists: true, sent: true }), { status: 200 });
      return new Response('{}', { status: 404 });
    };

    // AC 4: invalid token -> localized error card & recovery flow
    portalState.lang = 'en';
    await loadSessionByToken('bad-tok');
    assert.equal(portalState.mode, 'tokenError');
    assert.match(ctx.domMap.get('lecTokenErrorTitle').textContent, /invalid or expired/i);
    ctx.domMap.get('lecRecoveryEmailInput').value = 'lec@test.cz';
    await handleRecoverySubmit();
    assert.equal(portalState.mode, 'magicSent');

    // AC 3: valid token -> load, edit, cancel & restore without losing unsaved edits, then full save
    await loadSessionByToken('good-tok', { adoptLecturerLang: true });
    assert.equal(portalState.mode, 'form');
    assert.equal(portalState.lang, 'cs');
    assert.deepEqual(portalState.workshops[0].values.preferred_slots, { selectedSlots: ['Pátek dopoledne'], extraNote: '' });
    assert.deepEqual(portalState.workshops[0].values.note, { hasProjector: true, otherText: 'Kabel' });

    portalState.lecturer.name = 'Eva Upravená';
    portalState.workshops[0].values.brief_description = 'Rozpracovaná úprava';
    await toggleWorkshopArchived(0);
    assert.equal(portalState.workshops[0].archived, true);
    assert.equal(portalState.lecturer.name, 'Eva Upravená');
    assert.equal(portalState.workshops[0].values.brief_description, 'Rozpracovaná úprava');
    assert.deepEqual(putBodies[0].workshops, [{ id: 51, archived: true }]);

    await toggleWorkshopArchived(0);
    assert.equal(portalState.workshops[0].archived, false);

    // Unsaved card remove without confirm()
    addWorkshopCard();
    assert.equal(portalState.workshops.length, 2);
    removeWorkshopCard(1);
    assert.equal(portalState.workshops.length, 1);

    await handlePortalSubmit();
    assert.equal(portalState.mode, 'success');
    assert.equal(putBodies.length, 3);
  });

  it('validates duplicate workshop titles, missing recording consent, invalid emails, recovery miss, and PDF attachments', async () => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/lookup')) return new Response(JSON.stringify({ ok: true, exists: false }), { status: 200 });
      if (url.endsWith('/attachments')) {
        return new Response(JSON.stringify({ ok: true, attachment: { id: 88, ownerSlug: 'workshops', ownerRowId: null, filename: 'handout.pdf', mimeType: 'application/pdf', sizeBytes: 120 } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    // Invalid email in lookup & recovery must not hit fetch
    ctx.domMap.get('lecLookupEmailInput').value = 'not-an-email';
    await handleLookupSubmit();
    assert.match(portalState.lookupError, /e-mail/i);
    assert.equal(calls.length, 0);

    portalState.mode = 'tokenError';
    ctx.domMap.get('lecRecoveryEmailInput').value = 'bad';
    await handleRecoverySubmit();
    assert.match(portalState.recoveryError, /e-mail/i);
    assert.equal(calls.length, 0);

    // Recovery for non-existent email shows localized recoveryNotFound
    ctx.domMap.get('lecRecoveryEmailInput').value = 'missing@test.cz';
    await handleRecoverySubmit();
    assert.equal(portalState.mode, 'tokenError');
    assert.match(portalState.recoveryError, /neexistuje/i);

    // Attachment validation: reject PDF as lecturer photo, unsupported MIME & >2MB for workshop, allow staged PDF
    portalState.mode = 'form';
    await assert.rejects(() => uploadAttachmentFile({ name: 'doc.pdf', type: 'application/pdf', size: 100 }, { ownerSlug: 'lecturers' }), /WEBP, JPEG/);
    await assert.rejects(() => uploadAttachmentFile({ name: 'bad.txt', type: 'text/plain', size: 100 }, { ownerSlug: 'workshops', wsIndex: 0 }), /PDF/);
    await assert.rejects(() => uploadAttachmentFile({ name: 'huge.pdf', type: 'application/pdf', size: 3 * 1024 * 1024 }, { ownerSlug: 'workshops', wsIndex: 0 }), /2 MB/);

    const origFR = globalThis.FileReader;
    globalThis.FileReader = class { readAsDataURL() { this.result = 'data:application/pdf;base64,JVBERi0='; this.onload?.(); } };
    try {
      const att = await uploadAttachmentFile({ name: 'handout.pdf', type: 'application/pdf', size: 120 }, { ownerSlug: 'workshops', wsIndex: 0 });
      assert.equal(att.id, 88);
      assert.deepEqual(portalState.workshops[0].values.attachment_ids, [88]);
      assert.equal(calls.at(-1).body.ownerRowId, undefined);
    } finally {
      globalThis.FileReader = origFR;
    }

    // Form validation: missing lecturer name, duplicate workshop names, missing recording consent
    const beforeSubmit = calls.length;
    addWorkshopCard();
    portalState.lecturer.name = '';
    portalState.workshops[0].values.name = 'Same Title';
    portalState.workshops[1].values.name = '  same title  ';
    await handlePortalSubmit();
    assert.equal(calls.length, beforeSubmit);
    assert.ok(portalState.fieldErrors['lecturer.name']);
    assert.ok(portalState.fieldErrors['ws.1.name']);
    assert.match(portalState.fieldErrors['ws.0.recording_consent'], /Souhlas s nahráváním/);
    assert.ok(portalState.fieldErrors['ws.1.recording_consent']);
  });
});

describe('Lecturer Portal rendered from the editable schema (issue #172)', () => {
  let ctx, origFetch, origDoc, origWin, origStorage;
  const txt = (cs = '', en = '') => ({ cs, en });
  const custom = (entity, key, type, label, extra = {}) => ({
    entity, key, type, visible: true, required: false, label, help: txt(), placeholder: txt(),
    options: [], maxLength: null, maxWords: null, order: 999, ...extra,
  });
  const customSchema = () => [
    ...structuredClone(DEFAULT_FIELDS).filter((f) => !(f.entity === 'lecturer' && f.key === 'stay_duration')),
    custom('lecturer', 'shirt', 'text', txt('Velikost trička <i>'), { maxLength: 5 }),
    custom('workshop', 'level', 'select', txt('Úroveň', 'Level'), {
      required: true, help: txt('Pro koho <b>'),
      options: [{ value: 'Začátečníci', label: txt('Začátečníci', 'Beginners'), desc: txt() }],
    }),
    custom('workshop', 'seats', 'number', txt('Počet židlí', 'Chairs')),
  ];

  beforeEach(() => {
    origFetch = globalThis.fetch;
    origDoc = globalThis.document;
    origWin = globalThis.window;
    origStorage = globalThis.localStorage;
    ctx = createMockDom();
    globalThis.document = ctx.documentMock;
    globalThis.window = ctx.windowMock;
    globalThis.localStorage = ctx.localStorageMock;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.localStorage = origStorage;
    resetPortalStateForTest('cs');
  });

  it('hides removed fields, renders custom fields in cs/en with escaping, validates and submits them', async () => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return new Response(JSON.stringify({
        ok: true, token: 'tok', editUrl: 'https://mc.cz/lektori?token=tok', emailSent: true, email: body.email,
        lecturer: { id: 1, data: body.lecturer }, workshops: body.workshops.map((w, i) => ({ id: 30 + i, archived: false, data: w })), attachments: [],
      }), { status: 200 });
    };
    resetPortalStateForTest('cs', customSchema());
    portalState.mode = 'form';
    portalState.email = 'nova@test.cz';
    renderCurrentView();

    const prof = ctx.domMap.get('lecProfileContainer').innerHTML;
    const ws = ctx.domMap.get('lecWorkshopsContainer').innerHTML;
    assert.equal(prof.includes('lec-lecturer-stay_duration'), false);
    assert.equal('stay_duration' in portalState.lecturer, false);
    assert.ok(prof.includes('Velikost trička &lt;i&gt;'));
    assert.ok(prof.includes('id="lec-lecturer-shirt" type="text" maxlength="5"'));
    assert.ok(ws.includes('<select class="field-select" id="lec-ws0-level">'));
    assert.ok(ws.includes('Pro koho &lt;b&gt;'));
    assert.ok(ws.includes('id="lec-ws0-seats" type="number"'));
    assert.ok(ws.includes('Bible gems (Biblické poklady)'));

    setLanguage('en');
    const wsEn = ctx.domMap.get('lecWorkshopsContainer').innerHTML;
    assert.ok(wsEn.includes('>Level<span class="required-star">*</span>'));
    assert.ok(wsEn.includes('>Beginners</option>'));
    assert.ok(ctx.domMap.get('lecProfileContainer').innerHTML.includes('Velikost trička &lt;i&gt;'), 'missing EN label falls back to CS');

    portalState.lecturer.name = 'Eva';
    portalState.lecturer.shirt = 'XXXXXXL';
    portalState.workshops[0].values.name = 'Modlitba';
    portalState.workshops[0].values.recording_consent = 'Ano';
    await handlePortalSubmit();
    assert.equal(calls.length, 0);
    assert.match(portalState.fieldErrors['ws.0.level'], /Level/);
    assert.match(portalState.fieldErrors['lecturer.shirt'], /5/);

    portalState.lecturer.shirt = 'XL';
    portalState.workshops[0].values.level = 'Začátečníci';
    portalState.workshops[0].values.seats = '12';
    await handlePortalSubmit();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].lecturer.shirt, 'XL');
    assert.equal('stay_duration' in calls[0].lecturer, false);
    assert.equal(calls[0].workshops[0].level, 'Začátečníci');
    assert.equal(calls[0].workshops[0].seats, '12');
    assert.equal(portalState.mode, 'success');
    const summary = ctx.domMap.get('lecSummaryBox').innerHTML;
    assert.ok(summary.includes('Level: Beginners'));
    assert.ok(summary.includes('Chairs: 12'));
    assert.ok(summary.includes('Velikost trička &lt;i&gt;'));
  });

  it('maps server field errors inline and shows a frame error when the schema cannot be loaded', async () => {
    resetPortalStateForTest('cs', DEFAULT_FIELDS);
    globalThis.fetch = async () => new Response(JSON.stringify({
      error: 'Workshop 1: Kapacita je moc dlouhá.', errors: { 'workshops.0.desired_capacity': 'Workshop 1: Kapacita je moc dlouhá.' },
    }), { status: 400 });
    portalState.mode = 'form';
    portalState.email = 'nova@test.cz';
    portalState.lecturer.name = 'Eva';
    portalState.workshops[0].values.name = 'Modlitba';
    portalState.workshops[0].values.recording_consent = 'Ne';
    await handlePortalSubmit();
    assert.equal(portalState.mode, 'form');
    assert.equal(portalState.fieldErrors['ws.0.desired_capacity'], 'Workshop 1: Kapacita je moc dlouhá.');
    assert.ok(ctx.domMap.get('lecWorkshopsContainer').innerHTML.includes('id="err-ws.0.desired_capacity">Workshop 1: Kapacita je moc dlouhá.'));

    globalThis.fetch = async () => new Response('{}', { status: 500 });
    await initLecturerPortal();
    assert.equal(portalState.schemaError, true);
    assert.equal(portalState.mode, 'loading');
    assert.match(ctx.domMap.get('lecLoadingText').textContent, /nepodařilo načíst/);
  });
});
