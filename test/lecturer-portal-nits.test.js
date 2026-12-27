// Nity lektorského portálu (#174): `|` v textu možností, chyby serveru v EN, jediný FILE_TYPES.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getCurrentEditionFormId } from '../src/db.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields, validateLecturerPortalAnswer } from '../src/domain/lecturer-portal-schema.js';
import { findLecturerPortalSchema, setLecturerPortalOpen } from '../src/db/repos/lecturer-portal-schema.repo.js';
import { deleteLecturerAccount, findLecturerAccountByEmail } from '../src/db/repos/lecturer-portal.repo.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { formatPortalOptionsText, parsePortalOptionsText } from '../public/js/form/lecturer-portal-studio.js';
import { initLecturerPortal, portalFetch, portalState, renderCurrentView, resetPortalStateForTest, handlePortalSubmit } from '../public/js/lecturer.js';
import { FILE_TYPES } from '../public/js/lecturer/schema-fields.js';
import { t } from '../public/js/lecturer/i18n.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const findField = (schema, entity, key) => schema.fields.find((f) => f.entity === entity && f.key === key);

test('#174 Studio: znak | v textu možnosti se zapíše jako \\| a po načtení zůstane celý', () => {
  const options = [
    { value: 'A|B', label: { cs: 'Kreativní | ruční', en: 'Creative | craft' }, desc: { cs: 'Barvy | papír', en: '' } },
    { value: 'C', label: { cs: 'C', en: '' }, desc: { cs: '', en: '' } },
  ];
  const text = formatPortalOptionsText(options);
  assert.equal(text, 'A\\|B | Kreativní \\| ruční | Creative \\| craft | Barvy \\| papír\nC');
  assert.deepEqual(parsePortalOptionsText(text), options);
  // Bez zpětného lomítka se `|` dál chová jako oddělovač
  assert.deepEqual(parsePortalOptionsText('X | Iks | Ex'), [{ value: 'X', label: { cs: 'Iks', en: 'Ex' }, desc: { cs: '', en: '' } }]);
  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.match(html, /\\\|/, 'nápověda ve Studiu vysvětlí zápis \\|');
});

test('#174 Server: chyby polí v angličtině s anglickým popiskem, bez lang zůstává čeština', () => {
  const schema = buildDefaultLecturerPortalSchema();
  const consent = findField(schema, 'workshop', 'recording_consent');
  const missing = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: 'WS' }, lang: 'en' });
  assert.equal(missing.errors.recording_consent, `Please fill in “${consent.label.en}”.`);
  const cs = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: 'WS' } });
  assert.match(cs.errors.recording_consent, /^Vyplňte „/);

  const badOption = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { recording_consent: 'Maybe' }, isPartial: true, lang: 'en' });
  assert.match(badOption.errors.recording_consent, /allowed values are Yes, No\.$/, 'EN chyba vypíše anglické možnosti');
  const tooLong = validateLecturerPortalAnswer({ schema, entity: 'lecturer', input: { note: 'x'.repeat(501) }, isPartial: true, lang: 'en' });
  assert.match(tooLong.errors.note, /at most 500 characters/);
  const words = Array.from({ length: 251 }, (_, i) => `w${i}`).join(' ');
  const tooManyWords = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { brief_description: words }, isPartial: true, lang: 'en' });
  assert.match(tooManyWords.errors.brief_description, /at most 250 words/);
  const objectValue = validateLecturerPortalAnswer({ schema, entity: 'lecturer', input: { note: { a: 1 } }, isPartial: true, lang: 'en' });
  assert.match(objectValue.errors.note, /invalid value/);

  // Bez anglického popisku se v EN chybě použije český
  consent.label.en = '';
  const fallback = validateLecturerPortalAnswer({ schema, entity: 'workshop', input: { name: 'WS' }, lang: 'en' });
  assert.equal(fallback.errors.recording_consent, `Please fill in “${consent.label.cs}”.`);
});

test('#174 API: zavřený portál vrátí kód PORTAL_CLOSED a EN chyby polí při submit i úpravě', async () => {
  const formId = getCurrentEditionFormId();
  const wasOpen = findLecturerPortalSchema(formId).isOpen !== false;
  let ip = 0;
  const call = (method, url, body) => fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': `10.174.1.${(ip++ % 250) + 1}` },
    body: JSON.stringify(body),
  });
  const post = (url, body) => call('POST', url, body);
  const email = `nits-put-${Date.now()}@example.test`;
  let created = null;
  try {
    setLecturerPortalOpen(true, { actor: 'Test', formId });
    const invalid = await post('/api/lecturer-portal/submit', {
      email: `nits-${Date.now()}@example.test`, lang: 'en', lecturer: { name: 'Nit' }, workshops: [{ name: 'WS nit' }],
    });
    assert.equal(invalid.status, 400);
    const invalidBody = await invalid.json();
    assert.match(invalidBody.error, /^Workshop 1: Please fill in/);
    assert.match(invalidBody.errors['workshops.0.recording_consent'], /Please fill in/);

    // Úprava přes PUT /session: nový workshop bez povinného pole → EN chyba
    const ok = await post('/api/lecturer-portal/submit', {
      email, lang: 'en', lecturer: { name: 'Nit Put' }, workshops: [{ name: 'WS nit put', recording_consent: 'Ne' }],
    });
    assert.equal(ok.status, 200, await ok.clone().text());
    created = await ok.json();
    const put = await call('PUT', '/api/lecturer-portal/session', { token: created.token, lang: 'en', workshops: [{ name: 'WS nit put 2' }] });
    assert.equal(put.status, 400);
    assert.match((await put.json()).errors['workshops.0.recording_consent'], /^Workshop 1: Please fill in/);
    const putCs = await call('PUT', '/api/lecturer-portal/session', { token: created.token, workshops: [{ name: 'WS nit put 2' }] });
    assert.match((await putCs.json()).errors['workshops.0.recording_consent'], /^Workshop 1: Vyplňte/);

    setLecturerPortalOpen(false, { actor: 'Test', formId });
    const closed = await post('/api/lecturer-portal/lookup', { email: 'nits@example.test', lang: 'en' });
    assert.equal(closed.status, 403);
    assert.equal((await closed.json()).code, 'PORTAL_CLOSED');
  } finally {
    setLecturerPortalOpen(wasOpen, { actor: 'Test', formId });
    if (created) {
      for (const ws of created.workshops || []) { try { deleteRow('workshops', ws.id, 'Test cleanup', { formId }); } catch {} }
      try { deleteLecturerAccount(findLecturerAccountByEmail(email, { formId }).id, { actor: 'Test cleanup' }); } catch {}
      try { deleteRow('lecturers', created.lecturer.id, 'Test cleanup', { formId }); } catch {}
    }
  }
});

test('#174 Klient: odpověď PORTAL_CLOSED ukáže hlášku v jazyce portálu', async () => {
  const origFetch = globalThis.fetch;
  try {
    resetPortalStateForTest('en');
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Lektorský portál je uzavřený.', code: 'PORTAL_CLOSED' }), { status: 403 });
    await assert.rejects(portalFetch('/api/lecturer-portal/lookup', { method: 'POST', body: {} }), (err) => err.message === t('en', 'portalClosed'));
  } finally {
    globalThis.fetch = origFetch;
    resetPortalStateForTest('cs');
  }
});

test('#174 FILE_TYPES je definovaný jen v schema-fields.js', () => {
  assert.deepEqual([...FILE_TYPES].sort(), ['attachments', 'photo']);
  const source = fs.readFileSync('public/js/lecturer.js', 'utf8');
  assert.doesNotMatch(source, /const FILE_TYPES\s*=/);
});

test('help text keeps line breaks from the Studio (multi-line hint)', () => {
  const css = fs.readFileSync('public/css/lecturer.css', 'utf8');
  const rule = css.match(/\.lec-field-hint\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(rule, /white-space:\s*pre-line/);
  assert.ok(fs.readFileSync('public/lecturer.html', 'utf8').includes('href="/css/lecturer.css?v=11"'));
});

test('mobile pills sit in even rows (ticket #31)', () => {
  const css = fs.readFileSync('public/css/lecturer.css', 'utf8');
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 600px)'));
  assert.match(mobile, /\.lec-slots-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.match(mobile, /\.lec-radio-pill\s*\{[^}]*flex:\s*1 1 auto/);
  assert.match(mobile, /\.field-input, \.field-select, \.field-textarea\s*\{\s*font-size:\s*16px/);
});

test('#389 portal fits 320px phones and the price notice sits under Yes/No', () => {
  const css = fs.readFileSync('public/css/lecturer.css', 'utf8');
  const tabletAt = css.indexOf('@media (max-width: 600px)');
  const phoneAt = css.indexOf('@media (max-width: 420px)');
  assert.ok(tabletAt > 0 && phoneAt > tabletAt, 'phone rules come last so they win');
  const [base, tablet, phone] = [css.slice(0, tabletAt), css.slice(tabletAt, phoneAt), css.slice(phoneAt)];
  const has = (part, selector, declaration) => {
    const bodies = part.split('}').map((rule) => rule.split('{')).filter(([sel]) => sel.trim().split('\n').at(-1).trim() === selector).map((r) => r.at(-1));
    assert.ok(bodies.some((b) => b.includes(declaration)), `${selector} { ${declaration} }`);
  };

  has(base, '.lec-control-with-notice .lec-notice', 'flex: 1 1 100%');
  has(base, '.lec-word-counter', 'white-space: nowrap; flex-shrink: 0');
  has(base, '.lec-photo-preview', 'max-width: 100%');
  has(base, '.lec-mode-badge', 'max-width: 100%');
  for (const selector of ['#lecMagicSentText', '.lec-mode-badge', '.lec-photo-preview span', '.lec-ws-title', '.lec-ws-summary-title', '.lec-summary-group .reg-summary-val']) {
    has(base, selector, 'overflow-wrap: anywhere');
  }
  has(base, '.lec-ws-summary-title .lec-badge-archived', 'flex-shrink: 0');

  // A min-width would let the label shrink below its longest word and print it over the answer.
  assert.doesNotMatch(css, /\.reg-summary-label[^{]*\{[^}]*(?:min-width|flex)/, 'summary labels keep their automatic minimum width');

  has(tablet, '.lec-att-name', 'white-space: normal; overflow-wrap: anywhere');
  has(tablet, '.meal-picker-cell', 'padding: 8px 6px');
  has(phone, '.lec-stay-side', 'grid-template-columns: 1fr');
  has(phone, '.meal-picker-row', 'repeat(3, minmax(0, 1fr))');
  has(phone, '.meal-picker-cell', 'flex-direction: column');
  assert.doesNotMatch(base, /\.meal-picker/, 'the desktop meal grid stays as in participant.css');
});

test('live revalidation flags data-word-max over limit and clears error + banner when reduced', async () => {
  const orig = { fetch: globalThis.fetch, doc: globalThis.document, win: globalThis.window, ls: globalThis.localStorage };
  const ctx = createMockDom();
  const fields = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
  try {
    globalThis.document = ctx.documentMock;
    globalThis.window = ctx.windowMock;
    globalThis.localStorage = ctx.localStorageMock;
    globalThis.fetch = async (url) => (url.endsWith('/schema') ? new Response(JSON.stringify({ ok: true, fields }), { status: 200 }) : new Response('{}', { status: 404 }));
    resetPortalStateForTest('cs', fields);
    await initLecturerPortal();
    portalState.mode = 'form';
    renderCurrentView();

    const wsContainer = ctx.domMap.get('lecWorkshopsContainer');
    const briefInput = ctx.makeEl('lec-ws0-brief_description');
    briefInput.setAttribute('data-word-max', 250);
    const briefErr = ctx.makeEl('err-ws.0.brief_description');
    const briefCounter = ctx.makeEl('lec-ws0-brief_description-counter');
    for (const el of [briefInput, briefErr, briefCounter]) ctx.domMap.set(el.id, el);

    const onInput = wsContainer.listeners.input[0];
    briefInput.value = Array(251).fill('slovo').join(' ');
    onInput({ target: briefInput });
    assert.ok('ws.0.brief_description' in portalState.fieldErrors);
    assert.equal(briefInput.classList.contains('has-error'), true);
    assert.equal(briefCounter.classList.contains('is-over-limit'), true);
    assert.equal(briefErr.classList.contains('visible'), true);
    assert.equal(ctx.domMap.get('lecErrorBanner').className, 'alert-banner error');

    briefInput.value = 'Krátký popis';
    onInput({ target: briefInput });
    assert.deepEqual(portalState.fieldErrors, {});
    assert.equal(briefInput.classList.contains('has-error'), false);
    assert.equal(briefCounter.classList.contains('is-over-limit'), false);
    assert.equal(briefErr.classList.contains('visible'), false);
    assert.equal(ctx.domMap.get('lecErrorBanner').className, 'alert-banner');
    assert.equal(ctx.domMap.get('lecErrorBanner').textContent, '');

    // Live revalidation of equipment checkboxes via data-equip-of (#325)
    portalState.fields.find((f) => f.entity === 'workshop' && f.key === 'note').required = true;
    portalState.lecturer.name = 'Eva';
    portalState.workshops[0].values.name = 'WS';
    portalState.workshops[0].values.recording_consent = 'Ano';
    await handlePortalSubmit();
    assert.ok('ws.0.note' in portalState.fieldErrors);
    const equipErr = ctx.makeEl('err-ws.0.note');
    equipErr.textContent = portalState.fieldErrors['ws.0.note'];
    equipErr.classList.add('visible');
    ctx.domMap.set('err-ws.0.note', equipErr);
    ctx.documentMock.querySelectorAll = (sel) => (sel === 'input[data-equip-of="lec-ws0-note"]' ? [{ value: 'Projektor', checked: true }] : []);
    const equipBox = ctx.makeEl('');
    equipBox.type = 'checkbox';
    equipBox.setAttribute('data-equip-of', 'lec-ws0-note');
    equipBox.value = 'Projektor';
    equipBox.checked = true;
    await wsContainer.listeners.change[0]({ target: equipBox });
    assert.deepEqual(portalState.fieldErrors, {});
    assert.equal(equipErr.classList.contains('visible'), false);
  } finally {
    globalThis.fetch = orig.fetch;
    globalThis.document = orig.doc;
    globalThis.window = orig.win;
    globalThis.localStorage = orig.ls;
    resetPortalStateForTest('cs');
  }
});
