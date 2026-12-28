import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

// Issue #424 (PR #532 round 2): focused regression tests kept separate so test/kiosk-races.test.js stays <= 600 lines.

const KEYS = ['window', 'document', 'fetch', 'localStorage'];
const saved = Object.fromEntries(KEYS.map((k) => [k, globalThis[k]]));
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

let els;
let calls;
let core;
let kiosk;
let scanner;
let pairing;

const makeEl = (id) => {
  const classes = new Set();
  return {
    id, style: { display: 'none' }, dataset: {}, value: '', innerHTML: '', textContent: '', disabled: false,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle() {}, contains: (c) => classes.has(c) },
    focus() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {}
  };
};
const el = (id) => {
  if (!els.has(id)) els.set(id, makeEl(id));
  return els.get(id);
};
const waiting = (part) => calls.filter((c) => !c.done && c.url.includes(part));
const sent = (part, method) => calls.filter((c) => c.url.includes(part) && (!method || c.method === method));
async function answer(call, body = {}, status = 200) {
  assert.ok(call, 'očekávaný požadavek neodešel');
  call.done = true;
  if (body instanceof Error) call.reject(body);
  else call.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
  await tick();
}
const person = (id, extra = {}) => ({ id, seq_id: id, first_name: `Osoba${id}`, last_name: 'Test', nfc_uid: '', ...extra });
const people = (...ids) => ({ participants: ids.map((id) => person(id)), summary: {} });
const card = () => el('kioskScanResultCard').innerHTML;

describe('Issue #424 (round 2): chybová karta skenu, dny jídla, dvojklik u nespárovaných a změna ročníku', () => {
  before(async () => {
    delete globalThis.document;
    globalThis.window = {
      matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {}, open() {},
      location: { origin: 'http://localhost', href: 'http://localhost/', pathname: '/admin', search: '' },
      history: { state: null, pushState() {}, replaceState() {}, go() {} }
    };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    core = await import('../public/js/admin/core/index.js');
    kiosk = await import('../public/js/admin/windows/nfc-kiosk.js');
    scanner = await import('../public/js/admin/windows/nfc-scanner.js');
    pairing = await import('../public/js/admin/windows/nfc-pairing.js');
    globalThis.document = {
      visibilityState: 'visible', getElementById: el, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => makeEl('tmp'), body: { appendChild() {}, removeChild() {} }, addEventListener() {}, removeEventListener() {}
    };
    globalThis.fetch = (url, opts = {}) => {
      if (String(url).includes('client-error')) return Promise.resolve(new Response('{}'));
      return new Promise((resolve, reject) => {
        calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null, resolve, reject });
      });
    };
  });

  beforeEach(() => {
    els = new Map();
    calls = [];
    delete window.NDEFReader;
    pairing.clearKioskSelectionAutoAdvance();
    core.updateAdminState({
      kioskActiveView: 'list', kioskParticipants: [], kioskSelectedId: null, kioskScanHistory: [], kioskModes: [],
      kioskSearch: '', kioskFilter: 'all', currentFormId: 1, currentUser: { permissions: { superadmin: true } }
    });
  });

  after(async () => {
    core.clearActionToast();
    pairing.clearKioskSelectionAutoAdvance();
    core.updateAdminState({ currentFormId: null, kioskActiveView: 'list', kioskParticipants: [], kioskSelectedId: null, kioskModes: [], kioskScanHistory: [] });
    await tick();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  });

  it('selhání skenu (500 i síť) nahradí předchozí kartu chybou a smaže Přesto vydat', async () => {
    scanner.switchKioskView('checkin');
    for (const failure of [{ body: { error: 'DB chyba' }, status: 500 }, { body: new TypeError('offline'), status: 0 }]) {
      scanner.executeKioskModeScan('A');
      await tick();
      await answer(waiting('/scan')[0], { status: 'ineligible', nfcUid: 'A', fullName: 'Adam', reason: 'Chybí' });
      assert.match(card(), /Adam/);
      assert.match(card(), /Přesto vydat/);

      scanner.executeKioskModeScan('B');
      await tick();
      await answer(waiting('/scan')[0], failure.body, failure.status || 200);
      assert.match(card(), /Skenování se nezdařilo/);
      assert.doesNotMatch(card(), /Adam/);
      assert.doesNotMatch(card(), /Přesto vydat/);

      await scanner.forceLastKioskModeScan();
      assert.equal(waiting('/scan').length, 0);
    }
  });

  it('selže-li načtení dnů akce, výdej jídla neodejde s hádaným dnem z kalendáře', async () => {
    core.updateAdminState({ currentFormId: 99, kioskActiveView: 'meal' });
    const run = scanner.executeKioskModeScan('MC-1');
    await tick();
    assert.equal(sent('meals/scan').length, 0);
    await answer(waiting('meals/summary')[0], { error: 'chyba' }, 500);
    assert.equal(await run, null);
    assert.equal(sent('meals/scan').length, 0);
    assert.match(card(), /Skenování se nezdařilo/);
  });

  it('při filtru nespárovaných druhé rychlé kliknutí po automatickém přechodu nespáruje další osobu', async () => {
    core.updateAdminState({ kioskFilter: 'unpaired', kioskParticipants: [person(701), person(702)], kioskSelectedId: 701 });
    const first = pairing.pairSelectedParticipantNfcTag();
    await tick();
    assert.equal(await pairing.pairSelectedParticipantNfcTag({ detail: 2 }), null);
    await answer(waiting('generate-uid')[0], { nfcUid: 'MC-701' });
    await answer(waiting('participants/701')[0], { ok: true });
    await answer(waiting('participants?')[0], people(702));
    assert.equal(await first, 'MC-701');
    assert.equal(core.adminState.kioskSelectedId, 702);

    assert.equal(await pairing.pairSelectedParticipantNfcTag(), null);
    assert.equal(sent('generate-uid').length, 1);

    kiosk.selectKioskParticipant(702);
    const second = pairing.pairSelectedParticipantNfcTag();
    await tick();
    assert.equal(sent('generate-uid').length, 2);
    await answer(waiting('generate-uid')[0], { nfcUid: 'MC-702' });
    await answer(waiting('participants/702')[0], { ok: true });
    await answer(waiting('participants?')[0], { participants: [], summary: {} });
    assert.equal(await second, 'MC-702');
  });

  it('přepnutí ročníku při loadKioskModes vyčistí odmítnutou kartu jídla i Přesto vydat', async () => {
    core.updateAdminState({ currentFormId: 51, kioskActiveView: 'meal' });
    scanner.executeKioskModeScan('MC-1');
    await tick();
    await answer(waiting('meals/summary')[0], { eventDays: [{ date: '2020-03-06', day: 'Pátek' }], issued: null });
    await answer(waiting('meals/summary')[0], { eventDays: [{ date: '2020-03-06', day: 'Pátek' }], issued: 0 });
    await answer(waiting('meals/scan')[0], { status: 'ineligible', nfcUid: 'MC-1', fullName: 'Bára', mealDay: 'Pátek', mealType: 'O', mealLabel: 'Pátek – Oběd' });
    assert.match(card(), /Bára/);
    assert.match(card(), /Přesto vydat/);

    core.updateAdminState({ currentFormId: 52 });
    scanner.loadKioskModes();
    assert.match(card(), /Připraveno/);
    assert.doesNotMatch(card(), /Bára/);
    await scanner.forceLastKioskModeScan();
    assert.equal(waiting('meals/scan').length, 0);
    for (const c of calls.filter((x) => !x.done)) await answer(c, { eventDays: [], modes: [], issued: 0 });
  });
});
