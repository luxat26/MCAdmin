// Chyby v lektorském portálu: rolování k banneru, odebrání karty, přepnutí jazyka, dvojklik a posuvník kapacity (#392, #393).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import {
  portalState, resetPortalStateForTest, setLanguage, handlePortalSubmit, handleRecoverySubmit, removeWorkshopCard, renderCurrentView,
} from '../public/js/lecturer.js';
import { renderPortalField } from '../public/js/lecturer/schema-fields.js';
import { moveNearestCapacityThumb, renderCapacityControl } from '../public/js/lecturer/capacity-range.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const FIELDS = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
const saved = {};
let ctx, scrolls;

beforeEach(() => {
  for (const k of ['fetch', 'document', 'window', 'localStorage']) saved[k] = globalThis[k];
  ctx = createMockDom();
  scrolls = [];
  ctx.windowMock.scrollTo = (o) => scrolls.push(o);
  Object.assign(globalThis, { document: ctx.documentMock, window: ctx.windowMock, localStorage: ctx.localStorageMock });
  resetPortalStateForTest('cs', FIELDS);
  portalState.mode = 'form';
});
afterEach(() => { Object.assign(globalThis, saved); resetPortalStateForTest('cs'); });

const fillWorkshops = (names) => {
  portalState.lecturer.name = 'Eva';
  portalState.workshops = names.map((name) => {
    const ws = structuredClone(portalState.workshops[0]);
    Object.assign(ws.values, { name, recording_consent: 'Ano' });
    return ws;
  });
};
const banner = () => ctx.domMap.get('lecErrorBanner').textContent;

test('odmítnuté odeslání (400) odroluje k banneru s chybou', async () => {
  fillWorkshops(['A']);
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Zkontrolujte formulář.', errors: { 'workshops.0.name': 'Název už existuje.' } }), { status: 400 });
  await handlePortalSubmit();
  assert.deepEqual(portalState.fieldErrors, { 'ws.0.name': 'Název už existuje.' });
  assert.equal(banner(), 'Zkontrolujte formulář.');
  assert.deepEqual(scrolls, [{ top: 0, behavior: 'smooth' }]);
});

test('odebrání karty smaže její chyby, posune ostatní a opraví banner', async () => {
  fillWorkshops(['A', '', 'C']);
  portalState.workshops[2].values.recording_consent = '';
  await handlePortalSubmit();
  assert.deepEqual(Object.keys(portalState.fieldErrors), ['ws.1.name', 'ws.2.recording_consent']);
  removeWorkshopCard(1);
  assert.deepEqual(Object.keys(portalState.fieldErrors), ['ws.1.recording_consent']);
  assert.match(banner(), /Workshop #2/);
  removeWorkshopCard(1);
  assert.deepEqual(portalState.fieldErrors, {});
  assert.equal(banner(), '');
});

test('odebrání první ze dvou stejně pojmenovaných karet zruší chybu duplicity', async () => {
  fillWorkshops(['Stejný', 'Stejný']);
  await handlePortalSubmit();
  assert.deepEqual(Object.keys(portalState.fieldErrors), ['ws.1.name']);
  removeWorkshopCard(0);
  assert.deepEqual(portalState.fieldErrors, {});
});

test('přepnutí jazyka přeloží popisky i zobrazené chyby, text ze serveru zůstane', async () => {
  fillWorkshops(['']);
  await handlePortalSubmit();
  portalState.fieldErrors['lecturer.name'] = 'Text ze serveru';
  portalState.lookupError = 'Zadejte prosím platnou e-mailovou adresu.';
  setLanguage('en');
  assert.match(portalState.fieldErrors['ws.0.name'], /Please/);
  assert.equal(portalState.fieldErrors['lecturer.name'], 'Text ze serveru');
  assert.doesNotMatch(portalState.lookupError, /Zadejte/);
  assert.doesNotMatch(banner(), /Doplňte/);
  const el = (id) => ctx.domMap.get(id);
  assert.equal(el('lecThemeToggleBtn').getAttribute('aria-label'), 'Toggle theme');
  assert.equal(el('lecThemeToggleBtn').getAttribute('title'), 'Dark mode');
  assert.equal(el('lecLangEnBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(el('lecLangCsBtn').getAttribute('aria-pressed'), 'false');
  assert.equal(el('lecRecoveryEmailInput').placeholder, el('lecLookupEmailInput').placeholder);
  setLanguage('cs');
  assert.match(portalState.fieldErrors['ws.0.name'], /Vyplňte/);
  assert.match(banner(), /Doplňte/);
});

test('dvojklik na „Poslat nový odkaz“ odešle jen jeden požadavek', async () => {
  let calls = 0, release;
  const gate = new Promise((r) => { release = r; });
  globalThis.fetch = async () => { calls++; await gate; return new Response(JSON.stringify({ ok: true, exists: true }), { status: 200 }); };
  portalState.mode = 'tokenError';
  renderCurrentView();
  ctx.domMap.get('lecRecoveryEmailInput').value = 'lektor@example.cz';
  const first = handleRecoverySubmit(), second = handleRecoverySubmit();
  assert.equal(ctx.domMap.get('lecRecoverySubmitBtn').disabled, true);
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(ctx.domMap.get('lecRecoverySubmitBtn').disabled, false);
  assert.equal(portalState.mode, 'magicSent');
});

test('chyba zvýrazní i sloty, vybavení a přílohy; doplňující pole mají popisek', () => {
  for (const [type, cls] of [['slots', 'lec-slots-grid'], ['equipment', 'lec-equip-checks'], ['attachments', 'lec-upload-box']]) {
    const field = { key: 'k', entity: 'workshop', type, label: { cs: 'Pole', en: 'Field' }, options: [{ value: 'a', label: { cs: 'A', en: 'A' } }] };
    const html = renderPortalField(field, null, { id: 'x', errKey: 'ws.0.k', lang: 'en', error: 'Chyba', wsIndex: 0 });
    assert.match(html, new RegExp(`${cls} has-error`));
    if (type !== 'attachments') assert.match(html, /<input class="field-input has-error"[^>]*aria-label="[^"]+"/);
  }
});

test('stisk dráhy kapacity posune nejbližší jezdec, krajní polohy jdou rozjet', () => {
  const events = [];
  const press = (lo, hi, x) => {
    const mk = (side, value) => ({ side, value: String(value), dispatchEvent: (e) => events.push([side, e.type]) });
    const inputs = [mk('min', lo), mk('max', hi)];
    const track = { querySelectorAll: () => inputs, getBoundingClientRect: () => ({ left: 0, width: 182 }) }; // 20 px per stop
    moveNearestCapacityThumb({ button: 0, clientX: x, target: { closest: (sel) => (sel === '.lec-cap-track' ? track : null) } });
    return inputs.map((i) => Number(i.value));
  };
  assert.deepEqual(press(1, 7, 11 + 40), [2, 7]);
  assert.deepEqual(press(1, 7, 11 + 100), [1, 5]);
  assert.deepEqual(press(0, 0, 11 + 60), [0, 3]);
  assert.deepEqual(press(8, 8, 11 + 60), [3, 8]);
  assert.equal(events.length, 4);
  assert.ok(events.every(([, type]) => type === 'input'));
  const top = (v) => /data-cap-top="(\w+)"/.exec(renderCapacityControl(v, { id: 'c', lang: 'cs' }))[1];
  assert.equal(top('5'), 'max');
  assert.equal(top('500'), 'min');
});
