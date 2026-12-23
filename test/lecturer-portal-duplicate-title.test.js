import test from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../public/js/lecturer/i18n.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import { portalState, resetPortalStateForTest, setLanguage, handlePortalSubmit, initLecturerPortal } from '../public/js/lecturer.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const FIELDS = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());

test('clears a duplicate workshop title error when the other workshop is renamed (#390)', async (tc) => {
  const saved = { fetch: globalThis.fetch, document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage };
  const ctx = createMockDom();
  Object.assign(globalThis, { document: ctx.documentMock, window: ctx.windowMock, localStorage: ctx.localStorageMock });
  tc.after(() => { Object.assign(globalThis, saved); resetPortalStateForTest('cs'); });
  globalThis.fetch = async (url) => new Response(JSON.stringify(url.endsWith('/schema') ? { ok: true, fields: FIELDS } : {}), { status: 200 });
  await initLecturerPortal();
  const banner = ctx.domMap.get('lecErrorBanner');
  const onInput = ctx.domMap.get('lecWorkshopsContainer').listeners.input[0];
  const nameErrors = () => Object.keys(portalState.fieldErrors).filter((k) => k.endsWith('.name'));

  // Submits workshops with the given titles; everything else is valid, so only title errors can remain.
  const submitTitles = async (lang, titles) => {
    setLanguage(lang);
    portalState.mode = 'form';
    portalState.lecturer.name = 'Eva';
    portalState.workshops = titles.map((name) => {
      const ws = structuredClone(portalState.workshops[0]);
      Object.assign(ws.values, { name, recording_consent: 'Ano' });
      return ws;
    });
    titles.forEach((name, i) => {
      const input = ctx.makeEl(`lec-ws${i}-name`);
      input.value = name;
      ctx.domMap.set(input.id, input);
      ctx.domMap.set(`err-ws.${i}.name`, ctx.makeEl(`err-ws.${i}.name`));
    });
    await handlePortalSubmit();
    for (const key of nameErrors()) {
      const err = ctx.domMap.get(`err-${key}`);
      err.textContent = portalState.fieldErrors[key];
      err.classList.add('visible');
      ctx.domMap.get(`lec-ws${key.split('.')[1]}-name`).classList.add('has-error');
    }
  };
  const rename = (i, name) => {
    const input = ctx.domMap.get(`lec-ws${i}-name`);
    input.value = name;
    onInput({ target: input });
  };
  const assertClean = () => {
    assert.deepEqual(portalState.fieldErrors, {});
    assert.equal(banner.textContent, '');
    assert.equal(banner.className, 'alert-banner');
  };

  for (const [lang, second] of [['cs', 'Modlitba'], ['en', '  mODLITBA ']]) {
    await submitTitles(lang, ['Modlitba', second]);
    assert.deepEqual(portalState.fieldErrors, { 'ws.1.name': t(lang, 'errWorkshopNameDuplicate') });
    assert.match(banner.textContent, /#2/);
    rename(0, ' MODLITBA'); // still the same title
    assert.deepEqual(nameErrors(), ['ws.1.name']);
    rename(0, 'Chvály');
    assertClean();
    assert.equal(ctx.domMap.get('err-ws.1.name').textContent, '');
    assert.equal(ctx.domMap.get('err-ws.1.name').classList.contains('visible'), false);
    assert.equal(ctx.domMap.get('lec-ws1-name').classList.contains('has-error'), false);
  }

  // Three equal titles: the last two still collide after the first one is renamed
  await submitTitles('cs', ['Modlitba', 'Modlitba', 'Modlitba']);
  assert.deepEqual(nameErrors(), ['ws.1.name', 'ws.2.name']);
  rename(0, 'Chvály');
  assert.deepEqual(nameErrors(), ['ws.1.name', 'ws.2.name']);
  rename(1, 'Služba');
  assertClean();

  // Renamed into another duplicate: the error stays until the third workshop frees the title
  await submitTitles('cs', ['Modlitba', 'Modlitba', 'Chvály']);
  rename(1, 'Chvály');
  assert.deepEqual(nameErrors(), ['ws.1.name']);
  rename(2, 'Služba');
  assertClean();

  // The edited workshop itself had no error, so clearing its title while typing must not raise one
  await submitTitles('cs', ['Modlitba', 'Modlitba']);
  rename(0, '');
  assertClean();
  assert.equal(ctx.domMap.get('lec-ws0-name').classList.contains('has-error'), false);
});
