import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { MEAL_DAYS } from '../src/domain/kiosk-meals.js';

// Issue #424: NFC kiosk with slow, reordered and failed answers – pairing, meals, scans, dialogs.
// The NFC reader is a stub and every request waits until the test answers it.

const KEYS = ['window', 'document', 'fetch', 'localStorage'];
const saved = Object.fromEntries(KEYS.map((k) => [k, globalThis[k]]));
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let els;
let calls;
let writes;
let scans;
let unhandled;
let core;
let kiosk;
let scanner;
let pairing;
let modals;
let links;
let live;
let pub;
let staff;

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

/** Requests nobody answered yet, in the order they were sent. */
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
const banner = () => (el('kioskAdminErrorBanner').style.display === 'none' ? '' : el('kioskAdminErrorBanner').textContent);

class FakeNDEFReader {
  async scan({ signal }) { this.signal = signal; scans.push(this); if (FakeNDEFReader.gate) await FakeNDEFReader.gate; }
  write(message, { signal }) {
    const record = { url: message.records[0].data, signal };
    writes.push(record);
    return new Promise((resolve, reject) => {
      record.finish = resolve;
      record.fail = reject;
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  }
}

const onUnhandled = (err) => unhandled.push(err);

describe('Issue #424: NFC kiosek při pomalých, přeházených a chybných odpovědích', () => {
  before(async () => {
    delete globalThis.document;
    globalThis.window = {
      matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {}, open() {},
      location: { origin: 'http://localhost', href: 'http://localhost/', pathname: '/admin', search: '' },
      history: { state: null, pushState() {}, replaceState() {}, go() {} }
    };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    core = await import('../public/js/admin/core/index.js');
    live = await import('../public/js/admin/windows/kiosk-live.js');
    kiosk = await import('../public/js/admin/windows/nfc-kiosk.js');
    scanner = await import('../public/js/admin/windows/nfc-scanner.js');
    pairing = await import('../public/js/admin/windows/nfc-pairing.js');
    modals = await import('../public/js/admin/windows/nfc-modes-modal.js');
    links = await import('../public/js/admin/windows/nfc-links-modal.js');
    pub = await import('../public/js/kiosk.js');
    staff = await import('../public/js/kiosk-staff.js');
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
    process.on('unhandledRejection', onUnhandled);
  });

  beforeEach(() => {
    els = new Map();
    calls = [];
    writes = [];
    scans = [];
    unhandled = [];
    FakeNDEFReader.gate = null;
    delete window.NDEFReader;
    core.updateAdminState({
      kioskActiveView: 'list', kioskParticipants: [person(7), person(8)], kioskSelectedId: 7, kioskScanHistory: [], kioskModes: [],
      kioskSearch: '', kioskFilter: 'all', currentFormId: 1, currentUser: { permissions: { superadmin: true } }
    });
  });

  after(async () => {
    pub.resetKioskToWelcome();
    core.closeModal('kioskAdminModalBackdrop');
    core.clearActionToast();
    core.updateAdminState({ currentFormId: null, kioskActiveView: 'list', kioskParticipants: [], kioskSelectedId: null, kioskModes: [], kioskScanHistory: [] });
    await tick();
    process.off('unhandledRejection', onUnhandled);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  });

  describe('párování', () => {
    it('desktop / iPhone: chyba sítě, 403 i 500 při uložení skončí hláškou, ne neošetřenou chybou', async () => {
      let id = 100;
      for (const [body, status, expected] of [
        [new TypeError('síť'), 0, /síť/], [{ error: 'Nemáte oprávnění.' }, 403, /Nemáte oprávnění\./], ['<html>', 500, /HTTP 500/]
      ]) {
        id += 1;
        core.updateAdminState({ kioskParticipants: [person(id)], kioskSelectedId: id });
        const run = pairing.pairSelectedParticipantNfcTag();
        run.catch(() => {});
        await tick();
        await answer(waiting('generate-uid')[0], { nfcUid: `MC-${id}` });
        await answer(waiting(`participants/${id}`)[0], body, status || 200);
        assert.equal(await run.catch((err) => `vyhodilo: ${err.message}`), null);
        assert.match(banner(), expected);
        assert.match(banner(), new RegExp(`MC-${id}.*Osoba${id}`), 'hláška říká čí kód se neuložil');
        assert.notEqual(el('kioskPairStatusBanner').style.display, 'block', 'žádné „byl uložen“');
      }
      assert.deepEqual(unhandled, []);
    });

    it('dvojklik na Přiřadit NFC i na generování kódu pošle jeden požadavek', async () => {
      const first = pairing.pairSelectedParticipantNfcTag();
      const second = pairing.pairSelectedParticipantNfcTag();
      await tick();
      assert.equal(sent('generate-uid').length, 1);
      await answer(waiting('generate-uid')[0], { nfcUid: 'MC-A' });
      pairing.pairSelectedParticipantNfcTag();
      await tick();
      assert.equal(sent('participants/7', 'PATCH').length, 1);
      assert.equal(sent('generate-uid').length, 1, 'ani během ukládání nevznikne druhý kód');
      await answer(waiting('participants/7')[0], { ok: true });
      await answer(waiting('participants?')[0], people(7, 8));
      assert.deepEqual([await first, await second], ['MC-A', null]);
      assert.match(el('kioskPairStatusBanner').textContent, /MC-A byl uložen k účastníkovi Osoba7/);

      calls = [];
      const gen = [pairing.generateKioskUidForSelected(), pairing.generateKioskUidForSelected()];
      await tick();
      assert.equal(sent('generate-uid').length, 1);
      await answer(waiting('generate-uid')[0], { error: 'x' }, 500);
      assert.deepEqual(await Promise.all(gen), [null, null]);
    });

    it('vygenerovaný kód se uloží tomu, pro koho vznikl, i když obsluha mezitím vybrala jiného', async () => {
      const run = pairing.generateKioskUidForSelected();
      kiosk.selectKioskParticipant(8);
      await answer(waiting('generate-uid')[0], { nfcUid: 'MC-SEVEN' });
      assert.equal(sent('participants/8', 'PATCH').length, 0);
      assert.equal(el('kioskDetailUidInput').value, '', 'kód se neobjeví u jiného účastníka');
      await answer(waiting('participants/7')[0], { ok: true, participant: {} });
      await answer(waiting('participants?')[0], people(7, 8));
      assert.equal(await run, 'MC-SEVEN');
    });

    it('tag zapsaný, ale neuložený: hláška to řekne a další pokus použije stejný kód', async () => {
      window.NDEFReader = FakeNDEFReader;
      core.updateAdminState({ kioskParticipants: [person(9)], kioskSelectedId: 9 });
      const run = pairing.pairSelectedParticipantNfcTag();
      await tick();
      await answer(waiting('generate-uid')[0], { nfcUid: 'MC-NINE' });
      writes[0].finish();
      await tick();
      await answer(waiting('participants/9')[0], new TypeError('síť'));
      assert.equal(await run, null);
      assert.match(banner(), /Tag je zapsaný \(MC-NINE\).*nepodařilo uložit/);
      assert.doesNotMatch(banner(), /Zápis NFC tagu selhal/);
      assert.notEqual(el('kioskPairSuccessFlash').style.display, 'flex');

      const retry = pairing.pairSelectedParticipantNfcTag();
      await tick();
      assert.equal(sent('generate-uid').length, 1, 'tag už kód nese, nový se negeneruje');
      assert.match(writes[1].url, /uid=MC-NINE$/);
      writes[1].finish();
      await tick();
      await answer(waiting('participants/9')[0], { ok: true });
      await answer(waiting('participants?')[0], people(9));
      assert.equal(await retry, 'MC-NINE');
      kiosk.closeNfcKioskWindow();
    });

    it('selhání samotného zápisu na tag se hlásí jako zápis a nic se neuloží', async () => {
      window.NDEFReader = FakeNDEFReader;
      core.updateAdminState({ kioskParticipants: [person(7, { nfc_uid: 'MC-OLD' })] });
      const run = pairing.pairSelectedParticipantNfcTag();
      await tick();
      writes[0].fail(new Error('tag je pryč'));
      assert.equal(await run, null);
      assert.match(banner(), /Zápis NFC tagu selhal: tag je pryč/);
      assert.equal(sent('participants/7', 'PATCH').length, 0);
      assert.equal(scans[0].signal.aborted, true);
    });

    it('nezdařené uložení prvního párování nesebere druhému možnost zrušení (nález z #528)', async () => {
      window.NDEFReader = FakeNDEFReader;
      core.updateAdminState({ kioskParticipants: [person(7, { nfc_uid: 'MC-A' }), person(8, { nfc_uid: 'MC-B' })] });
      const first = pairing.pairSelectedParticipantNfcTag();
      await tick();
      writes[0].finish();
      await tick();
      kiosk.selectKioskParticipant(8);
      const second = pairing.pairSelectedParticipantNfcTag();
      await tick();
      assert.equal(writes.length, 2);
      await answer(waiting('participants/7')[0], { error: 'chyba' }, 500);
      assert.equal(await first, null);
      assert.match(el('kioskPairStatusBanner').textContent, /Osoba8/, 'výzva druhého párování zůstane');
      assert.equal(el('kioskPairStatusBanner').style.display, 'block');
      assert.equal(scans[1].signal.aborted, false, 'hlídač čtečky patří druhému párování');

      kiosk.closeNfcKioskWindow();
      assert.equal(writes[1].signal.aborted, true, 'zavření okna zruší zápis druhého tagu');
      assert.equal(await second, null);
      assert.equal(sent('participants/8', 'PATCH').length, 0);
    });
  });

  describe('Jídlo', () => {
    const DAYS = { 1: [{ date: '2020-03-06', day: 'Pátek' }], 2: [{ date: '2020-04-01', day: 'Středa' }] };
    const issued = () => /Vydáno: ([^<]*)</.exec(el('kioskMealControls').innerHTML)?.[1];
    const days = () => MEAL_DAYS.filter((d) => el('kioskMealControls').innerHTML.includes(`>${d}<`));
    const chosen = () => /font-weight:bold;">([^<]+)<\/button>/.exec(el('kioskMealControls').innerHTML)?.[1];
    /** Opens Jídlo for an edition and answers both summary requests. */
    const openMeals = async (formId, count) => {
      core.updateAdminState({ currentFormId: formId });
      scanner.switchKioskView('meal');
      await tick();
      for (let i = 0; i < 2 && waiting('meals/summary').length; i++) {
        await answer(waiting('meals/summary').at(-1), { eventDays: DAYS[formId], issued: count });
      }
    };

    it('přepnutí ročníku resetuje den, dny i počet a pozdní odpověď starého ročníku je nevrátí', async () => {
      await openMeals(1, 5);
      assert.deepEqual([days(), chosen(), issued()], [['Pátek'], 'Pátek', '5']);
      window.setKioskMealChoice('Pátek', 'O');
      const late = waiting('meals/summary')[0];

      core.updateAdminState({ currentFormId: 2 });
      kiosk.openNfcKioskWindow();
      await tick();
      assert.equal(issued(), '—', 'počet starého ročníku zmizí hned');
      const fresh = waiting('meals/summary').at(-1);
      assert.match(fresh.url, /formId=2/);
      assert.doesNotMatch(fresh.url, /day=/);
      await answer(fresh, { eventDays: DAYS[2], issued: null });
      await answer(waiting('meals/summary').at(-1), { eventDays: DAYS[2], issued: 3 });
      await answer(late, { eventDays: DAYS[1], issued: 99 });
      assert.deepEqual([days(), chosen(), issued()], [['Středa'], 'Středa', '3']);
      assert.match(el('kioskMealControls').innerHTML, /automaticky podle času/, 'ruční volba patřila starému ročníku');
      kiosk.closeNfcKioskWindow();
    });

    it('přeházené odpovědi: počet patří naposled zvolenému jídlu', async () => {
      await openMeals(1, 0);
      window.setKioskMealChoice(null, 'O');
      window.setKioskMealChoice(null, 'V');
      await tick();
      const [lunch, dinner] = waiting('meals/summary');
      assert.match(dinner.url, /type=V/);
      await answer(dinner, { eventDays: DAYS[1], issued: 20 });
      await answer(lunch, { eventDays: DAYS[1], issued: 10 });
      assert.equal(issued(), '20');
      window.setKioskMealChoice(null, 'O');
      await tick();
      await answer(waiting('meals/summary')[0], new TypeError('síť'));
      assert.equal(issued(), '—');
    });

    it('výdej nezapočítá do neznámého počtu a „Přesto vydat“ vydá jídlo z karty právě jednou', async () => {
      await openMeals(1, 0);
      window.setKioskMealChoice('Pátek', 'O');
      const unknown = waiting('meals/summary')[0];
      const scan = scanner.executeKioskModeScan('MC-1');
      await tick();
      await answer(waiting('meals/scan')[0], { status: 'ok', nfcUid: 'MC-1', fullName: 'A', mealDay: 'Pátek', mealType: 'O' });
      await scan;
      assert.equal(issued(), '—', 'z neznámého počtu se nestane 1');
      await answer(waiting('meals/summary').at(-1), { eventDays: DAYS[1], issued: 41 });
      await answer(unknown, { eventDays: DAYS[1], issued: 40 });
      assert.equal(issued(), '41', 'dřívější dotaz tento výdej nezná');

      scanner.executeKioskModeScan('MC-2');
      await tick();
      await answer(waiting('meals/scan')[0], { status: 'ineligible', nfcUid: 'MC-2', fullName: 'B', mealDay: 'Pátek', mealType: 'O', mealLabel: 'Pátek – Oběd' });
      window.setKioskMealChoice(null, 'V');
      scanner.forceLastKioskModeScan();
      scanner.forceLastKioskModeScan();
      await tick();
      assert.deepEqual(waiting('meals/scan').map((c) => c.body), [{ nfcUid: 'MC-2', day: 'Pátek', type: 'O', force: true }]);
      await answer(waiting('meals/scan')[0], { error: 'chyba' }, 500);
      scanner.forceLastKioskModeScan();
      await tick();
      assert.equal(waiting('meals/scan').length, 1, 'po chybě jde výjimka zkusit znovu');
      await answer(waiting('meals/scan')[0], { status: 'ok', nfcUid: 'MC-2', fullName: 'B' });
    });

    it('sken před načtením dnů akce nehádá den z kalendáře', async () => {
      core.updateAdminState({ currentFormId: 2, kioskActiveView: 'meal' });
      scanner.executeKioskModeScan('MC-1');
      await tick();
      assert.equal(sent('meals/scan').length, 0);
      await answer(waiting('meals/summary')[0], { eventDays: DAYS[2], issued: null });
      await answer(waiting('meals/summary')[0], { eventDays: DAYS[2], issued: 0 });
      assert.equal(waiting('meals/scan')[0].body.day, 'Středa');
      await answer(waiting('meals/scan')[0], { status: 'not_found', nfcUid: 'MC-1' });
    });
  });

  describe('skener a seznam', () => {
    const card = () => el('kioskScanResultCard').innerHTML;
    const ok = (name) => ({ status: 'ok', nfcUid: name, fullName: name, message: 'Odbaveno' });

    it('pozdní odpověď dřívějšího skenu nepřepíše kartu, v historii jsou oba', async () => {
      for (const mode of ['checkin', 'vlastni-rezim']) {
        core.updateAdminState({ kioskScanHistory: [] });
        scanner.switchKioskView(mode);
        scanner.executeKioskModeScan('A');
        scanner.executeKioskModeScan('B');
        await tick();
        const [a, b] = waiting('/scan');
        await answer(b, ok('Bára'));
        await answer(a, { ...ok('Adam'), status: 'ineligible' });
        assert.match(card(), /Bára/);
        assert.doesNotMatch(card(), /Adam/);
        assert.deepEqual(core.adminState.kioskScanHistory.map((h) => h.fullName), ['Adam', 'Bára']);
        await scanner.forceLastKioskModeScan();
        assert.equal(waiting('/scan').length, 0, 'výjimka nemíří na někoho, kdo na kartě není');
      }
    });

    it('selže-li novější sken, chyba zůstane na kartě i po pozdní odpovědi staršího; po přepnutí režimu ne', async () => {
      scanner.switchKioskView('checkin');
      scanner.executeKioskModeScan('A');
      scanner.executeKioskModeScan('B');
      await tick();
      const [a, b] = waiting('/scan');
      await answer(b, new TypeError('síť'));
      assert.match(card(), /Skenování se nezdařilo/);
      await answer(a, ok('Adam'));
      assert.ok(/Skenování se nezdařilo/.test(card()) && !/Adam/.test(card()));

      scanner.executeKioskModeScan('C');
      await tick();
      scanner.switchKioskView('tshirt');
      await answer(waiting('/scan')[0], ok('Cyril'));
      assert.match(card(), /Připraveno/);
      assert.equal(core.adminState.kioskScanHistory[0].fullName, 'Cyril');
    });

    it('dvojklik na Spustit skener spustí jednu čtečku a nezastaví ji; chyba tlačítko uvolní', async () => {
      window.NDEFReader = FakeNDEFReader;
      scanner.switchKioskView('checkin');
      let open;
      FakeNDEFReader.gate = new Promise((resolve) => { open = resolve; });
      const runs = [scanner.toggleKioskWebNfcScanner(), scanner.toggleKioskWebNfcScanner()];
      assert.equal(el('kioskWebNfcToggleBtn').disabled, true);
      open();
      await Promise.all(runs);
      assert.deepEqual([scans.length, scans[0].signal.aborted], [1, false]);
      assert.equal(el('kioskWebNfcToggleBtn').disabled, false);
      scanner.stopKioskWebNfcScanner();

      FakeNDEFReader.gate = Promise.reject(new Error('zakázáno'));
      await scanner.toggleKioskWebNfcScanner();
      assert.equal(el('kioskWebNfcToggleBtn').disabled, false);
      FakeNDEFReader.gate = null;
      await scanner.toggleKioskWebNfcScanner();
      assert.equal(scans.at(-1).signal.aborted, false, 'po chybě jde skener spustit znovu');
      scanner.stopKioskWebNfcScanner();
    });

    it('hledání čeká na pauzu v psaní; pozdní odpověď ani chyba staršího dotazu nic nezmění', async () => {
      kiosk.loadKioskParticipants();
      await tick();
      const slow = waiting('participants?')[0];
      for (const q of ['O', 'Os', 'Osoba8']) kiosk.onKioskSearchInput(q);
      await sleep(260);
      assert.equal(waiting('participants?').length, 2, 'tři písmena = jeden dotaz');
      assert.match(waiting('participants?')[1].url, /q=Osoba8/);
      await answer(waiting('participants?')[1], people(8));
      await answer(slow, new TypeError('stará chyba'));
      assert.equal(banner(), '');
      assert.deepEqual(core.adminState.kioskParticipants.map((p) => p.id), [8]);
      assert.equal(core.adminState.kioskSearch, 'Osoba8');
    });

    it('po přepnutí ročníku se neukážou účastníci předchozího', async () => {
      kiosk.loadKioskParticipants();
      await tick();
      await answer(waiting('participants?')[0], people(7));
      core.updateAdminState({ currentFormId: 2 });
      kiosk.openNfcKioskWindow();
      await tick();
      assert.equal(core.adminState.kioskSelectedId, null);
      assert.doesNotMatch(el('kioskParticipantsTableBody').innerHTML, /Osoba7/);
      await answer(waiting('participants?')[0], new TypeError('síť'));
      assert.doesNotMatch(el('kioskParticipantsTableBody').innerHTML, /Osoba7/);
      kiosk.closeNfcKioskWindow();
    });

    it('počty režimů: vyhrává poslední dotaz', async () => {
      scanner.loadKioskModes();
      scanner.loadKioskModes();
      await tick();
      const [older, newer] = waiting('kiosk/modes');
      await answer(newer, { modes: [{ slug: 'checkin', name: 'Dorazil', completedCount: 2 }] });
      await answer(older, { modes: [{ slug: 'checkin', name: 'Dorazil', completedCount: 1 }] });
      assert.equal(core.adminState.kioskModes[0].completedCount, 2);
    });
  });

  describe('dialogy', () => {
    const list = () => el('kioskParticipantModesList').innerHTML;
    const logs = (name) => ({ modeLogs: [{ slug: 'checkin', name, completed: false }] });

    it('režimy účastníka: seznam patří otevřenému účastníkovi i po pozdní odpovědi a po přepínači u jiného', async () => {
      modals.openKioskParticipantModesModal(7);
      await tick();
      const late = waiting('participants/7/modes')[0];
      modals.toggleParticipantModeManual(7, 'checkin', true);
      modals.toggleParticipantModeManual(7, 'checkin', true);
      await tick();
      assert.equal(sent('mode-toggle').length, 1);
      modals.closeKioskParticipantModesModal();
      modals.openKioskParticipantModesModal(8);
      await tick();
      await answer(waiting('participants/8/modes')[0], logs('Osmička'));
      await answer(late, new TypeError('síť'));
      assert.match(list(), /toggleParticipantModeManual\(8,.*Osmička/);
      await answer(waiting('mode-toggle')[0], { ok: true });
      assert.equal(waiting('participants/7/modes').length, 0);
      await answer(waiting('participants/8/modes')[0], logs('Osmička'));
      assert.match(list(), /toggleParticipantModeManual\(8,/);
      for (const c of calls.filter((x) => !x.done)) await answer(c, { participants: [person(7), person(8)], modes: [] });
    });

    it('živá obnova načte režimy otevřeného účastníka, i když výběr v seznamu přeskočil', async () => {
      el('kioskAdminModalBackdrop').style.display = 'flex';
      modals.openKioskParticipantModesModal(7);
      core.updateAdminState({ kioskSelectedId: 8 });
      live.scheduleKioskLiveRefresh();
      await sleep(200);
      assert.equal(sent('participants/8/modes').length, 0);
      assert.equal(sent('participants/7/modes').length, 2);
      modals.closeKioskParticipantModesModal();
      kiosk.closeNfcKioskWindow();
    });

    it('dvojklik na Vytvořit režim a Smazat režim pošle jeden požadavek, chyba tlačítko uvolní', async () => {
      modals.openCreateKioskModeDialog();
      const submit = el('kioskCreateModeSubmitBtn');
      modals.submitCreateKioskMode();
      modals.submitCreateKioskMode();
      await tick();
      assert.equal(sent('kiosk/modes', 'POST').length, 1);
      assert.equal(submit.disabled, true);
      await answer(waiting('kiosk/modes')[0], { error: 'chyba' }, 500);
      assert.equal(submit.disabled, false);

      modals.submitCreateKioskMode();
      await tick();
      modals.closeCreateKioskModeDialog();
      modals.openCreateKioskModeDialog();
      await answer(waiting('kiosk/modes')[0], { mode: { slug: 'novy', name: 'Nový' } });
      assert.equal(el('kioskCreateModeBackdrop').style.display, 'flex', 'znovu otevřený dialog pozdní odpověď nezavře');
      await answer(waiting('kiosk/modes')[0], { modes: [] });
      assert.equal(core.adminState.kioskActiveView, 'list');
      modals.closeCreateKioskModeDialog();

      core.updateAdminState({ kioskActiveView: 'novy' });
      el('kioskScannerDeleteModeBtn').dataset.modeId = '5';
      modals.deleteActiveCustomKioskMode();
      modals.deleteActiveCustomKioskMode();
      await tick();
      assert.equal(sent('kiosk/modes/5', 'DELETE').length, 1);
      await answer(waiting('kiosk/modes/5')[0], { ok: true });
      await answer(waiting('kiosk/modes')[0], { modes: [] });
      assert.equal(core.adminState.kioskActiveView, 'list');
      assert.equal(el('kioskScannerDeleteModeBtn').disabled, false);
    });

    it('odkazy: dvojklik uloží jednou a pozdní načtení ani uložení se neplete do jiného ročníku', async () => {
      links.openKioskLinksDialog();
      await tick();
      const late = waiting('kiosk/links')[0];
      links.closeKioskLinksDialog();
      core.updateAdminState({ currentFormId: 2 });
      links.openKioskLinksDialog();
      await tick();
      await answer(waiting('kiosk/links')[1], { formId: 2, links: [{ icon: 'x', label: 'Dva', url: 'https://example.com' }] });
      await answer(late, { formId: 1, links: [] });
      links.saveKioskLinksDialog();
      links.saveKioskLinksDialog();
      await tick();
      const puts = () => sent('kiosk/links', 'PUT');
      assert.equal(puts().length, 1);
      assert.deepEqual([puts()[0].body.formId, puts()[0].body.links.length], [2, 1]);
      assert.equal(el('kioskLinksSaveBtn').disabled, true);
      await answer(puts()[0], { error: 'chyba' }, 500);
      assert.equal(el('kioskLinksSaveBtn').disabled, false);
      links.saveKioskLinksDialog();
      await tick();
      links.closeKioskLinksDialog();
      links.openKioskLinksDialog();
      await tick();
      await answer(puts()[1], { links: [] });
      assert.equal(el('kioskLinksModalBackdrop').style.display, 'flex');
      links.closeKioskLinksDialog();
    });
  });

  describe('/kiosk a režim obsluhy', () => {
    const cardOf = (name) => ({ card: { id: 1, seq_id: 1, first_name: name, last_name: 'Test' } });

    it('karta patří poslední visačce: starší odpověď ani chyba ji nepřepíše', async () => {
      for (const late of [cardOf('Adam'), new TypeError('síť')]) {
        pub.lookupParticipantByUid('MC-A', { skipStaff: true });
        pub.lookupParticipantByUid('MC-B', { skipStaff: true });
        await tick();
        const [a, b] = waiting('kiosk/lookup');
        await answer(b, cardOf('Bára'));
        await answer(a, late);
        assert.match(el('kioskCardContent').innerHTML, /Bára/);
        assert.equal(pub.kioskState.currentUid, 'MC-B');
        assert.notEqual(el('kioskErrorBox').style.display, 'block');
      }
      pub.resetKioskToWelcome();
    });

    it('zavřená karta po pomalém potvrzení přečtení nespustí odpočet', async () => {
      const card = { ...cardOf('Eva').card, live_messages: [{ id: 5, subject: 'x', body: 'y', is_read: false }] };
      pub.lookupParticipantByUid('MC-E', { skipStaff: true });
      await tick();
      await answer(waiting('kiosk/lookup')[0], { card });
      pub.resetKioskToWelcome();
      await answer(waiting('live-mail/read')[0], { ok: true });
      assert.equal(pub.kioskState.countdownTimer, null);
    });

    it('sken obsluhy: přeházené odpovědi, výjimka jen jednou a v režimu, který ji odmítl', async () => {
      globalThis.localStorage.getItem = (key) => (key === staff.STAFF_MODE_STORAGE_KEY ? 'tshirt' : null);
      window.location.search = '?uid=MC-A';
      staff.initKioskStaffSupport();
      await tick();
      await answer(waiting('/api/me')[0], { user: { status: 'active', permissions: { canEditKiosk: true } } });
      await answer(waiting('kiosk/modes')[0], { modes: [{ slug: 'checkin', name: 'Dorazil' }, { slug: 'tshirt', name: 'Trička' }] });
      pub.lookupParticipantByUid('MC-B');
      await tick();
      const [a, b] = waiting('/scan');
      await answer(b, { status: 'ineligible', fullName: 'Bára', reason: 'Bez trička' });
      await answer(a, { status: 'ok', fullName: 'Adam', message: 'ok' });
      const result = () => el('kioskStaffResultCard').innerHTML;
      assert.match(result(), /Bára/);

      staff.selectKioskStaffMode('checkin');
      staff.forceKioskStaffScan();
      staff.forceKioskStaffScan();
      await tick();
      assert.equal(waiting('/scan').length, 1);
      assert.match(waiting('/scan')[0].url, /modes\/tshirt\/scan/);
      assert.deepEqual(waiting('/scan')[0].body, { nfcUid: 'MC-B', force: true });
      await answer(waiting('/scan')[0], { status: 'ok', fullName: 'Bára', message: 'Vydáno' });
      assert.match(result(), /Vydáno/);

      pub.lookupParticipantByUid('MC-C');
      await tick();
      await answer(waiting('/scan')[0], new TypeError('síť'));
      assert.match(result(), /Sken se nezdařil/);
      staff.disableKioskStaffMode();
    });
  });
});
