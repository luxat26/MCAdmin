import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

// Issue #423: live streams, polling timers and Web NFC stop however a window gets hidden
// (X, showDesktop, mobile Back, minimize, logout) and come back exactly once when it is shown.

const saved = Object.fromEntries(['window', 'document', 'fetch', 'setInterval', 'clearInterval'].map((k) => [k, globalThis[k]]));
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
/** Result of `promise`, or 'pending' when nothing settled it. */
const settled = (promise) => Promise.race([promise, tick().then(() => 'pending')]);
const json = (body) => new Response(JSON.stringify(body), { status: 200 });

let els;
let streams;
let scans;
let writes;
let intervals;
let requests;
let width;
let popstate;
let historyEntries;
let scanGate;
let core;
let kiosk;
let scanner;
let pairing;
let liveMail;

const el = (id) => {
  if (!els.has(id)) {
    els.set(id, {
      id, style: { display: 'none' }, dataset: {}, value: '', innerHTML: '', textContent: '',
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, focus() {}
    });
  }
  return els.get(id);
};
const liveStreams = (part) => streams.filter((s) => !s.closed && s.url.includes(part));
const liveScans = () => scans.filter((s) => !s.signal.aborted);
const liveWrites = () => writes.filter((w) => !w.signal.aborted && !w.done);
const mutations = () => requests.filter((r) => r.method !== 'GET');

class FakeEventSource {
  constructor(url) { this.url = url; this.readyState = 1; this.closed = false; streams.push(this); }
  addEventListener() {}
  close() { this.closed = true; this.readyState = 2; }
}

/** Follows the Web NFC spec: an aborted signal rejects scan()/write() with AbortError. */
const abortable = (signal, start) => new Promise((resolve, reject) => {
  const fail = () => reject(new DOMException('aborted', 'AbortError'));
  if (signal.aborted) return fail();
  signal.addEventListener('abort', fail);
  start(resolve);
});
class FakeNDEFReader {
  async scan({ signal }) {
    this.signal = signal;
    scans.push(this);
    await abortable(signal, (resolve) => (scanGate ? scanGate.push(resolve) : resolve()));
  }
  write(_message, { signal }) {
    const record = { signal, done: false };
    writes.push(record);
    return abortable(signal, (resolve) => { record.finish = () => { record.done = true; resolve(); }; });
  }
}

/** Every way the kiosk window can be hidden. */
const KIOSK_CLOSERS = {
  'křížek / Escape': () => window.closeNfcKioskWindow(),
  'showDesktop()': () => window.showDesktop(),
  'mobilní Zpět': () => { historyEntries.pop(); popstate({ state: historyEntries.at(-1) }); }
};

describe('Issue #423: zavření okna uklidí streamy, časovače i NFC', () => {
  before(async () => {
    delete globalThis.document;
    globalThis.window = {
      matchMedia: () => ({ matches: width <= 900 }),
      location: { origin: 'http://localhost', href: 'http://localhost/', pathname: '/admin', search: '' },
      history: { get state() { return historyEntries.at(-1); }, pushState: (state) => historyEntries.push(state), replaceState() {}, go: (n) => historyEntries.splice(n) },
      addEventListener(type, fn) { if (type === 'popstate') popstate = fn; },
      EventSource: FakeEventSource,
      NDEFReader: FakeNDEFReader
    };
    core = await import('../public/js/admin/core/index.js');
    kiosk = await import('../public/js/admin/windows/nfc-kiosk.js');
    scanner = await import('../public/js/admin/windows/nfc-scanner.js');
    pairing = await import('../public/js/admin/windows/nfc-pairing.js');
    await import('../public/js/admin/windows/kiosk-live.js');
    liveMail = await import('../public/js/admin/windows/live-mail-history.js');
    core.initMobileHistoryNav();
    globalThis.setInterval = (fn) => { const t = { fn }; intervals.add(t); return t; };
    globalThis.clearInterval = (t) => intervals.delete(t);
    globalThis.document = {
      visibilityState: 'visible', getElementById: el, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => el('tmp'), body: { appendChild() {}, removeChild() {} }, addEventListener() {}, removeEventListener() {}
    };
    globalThis.fetch = async (url, opts = {}) => {
      requests.push({ url: String(url), method: opts.method || 'GET' });
      if (String(url).includes('/participants?')) return json({ participants: [{ id: 7, first_name: 'Test', last_name: 'Osoba', nfc_uid: '' }], summary: {} });
      if (String(url).includes('generate-uid')) return json({ nfcUid: 'MC-TEST0001' });
      if (String(url).includes('/scan')) return json({ status: 'ok', nfcUid: 'X', fullName: 'Test Osoba' });
      return json({ modes: [], campaigns: [] });
    };
  });

  beforeEach(() => {
    els = new Map();
    streams = [];
    scans = [];
    writes = [];
    intervals = new Set();
    requests = [];
    historyEntries = [null];
    width = 1440;
    scanGate = null;
    window.NDEFReader = FakeNDEFReader;
    core.clearNavSteps();
    core.updateAdminState({ kioskActiveView: 'list', kioskParticipants: [], kioskSelectedId: null });
  });

  after(async () => {
    window.showDesktop();
    liveMail.stopLiveMailHistoryLiveSync();
    core.clearActionToast();
    await tick();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  });

  for (const [name, close] of Object.entries(KIOSK_CLOSERS)) {
    it(`Kiosek se skenerem: ${name} zavře stream, polling i skener a přiložená karta nic nezapíše`, async () => {
      if (name === 'mobilní Zpět') width = 375;
      await kiosk.openNfcKioskWindow();
      scanner.switchKioskView('checkin');
      await scanner.toggleKioskWebNfcScanner();
      assert.deepEqual([liveStreams('kiosk').length, intervals.size, liveScans().length], [1, 1, 1]);

      close();
      assert.equal(el('kioskAdminModalBackdrop').style.display, 'none');
      assert.deepEqual([liveStreams('kiosk').length, intervals.size, liveScans().length], [0, 0, 0]);
      scans[0].onreading({ serialNumber: `${name}-1` });
      await tick();
      assert.deepEqual(mutations(), []);

      await kiosk.openNfcKioskWindow();
      assert.equal(core.adminState.kioskActiveView, 'checkin', 'rozpracovaný režim zůstane');
      assert.deepEqual([liveStreams('kiosk').length, intervals.size, liveScans().length], [1, 1, 0]);
      await scanner.toggleKioskWebNfcScanner();
      assert.equal(liveScans().length, 1, 'skener jde znovu spustit právě jednou');
      scans.at(-1).onreading({ serialNumber: `${name}-2` });
      await tick();
      assert.equal(mutations().length, 1, 'v otevřeném okně karta zapisuje dál');
      kiosk.closeNfcKioskWindow();
    });

    it(`Kiosek s čekajícím párováním: ${name} zruší zápis tagu i hlídač čtečky`, async () => {
      if (name === 'mobilní Zpět') width = 375;
      await kiosk.openNfcKioskWindow();
      const pending = pairing.pairSelectedParticipantNfcTag();
      await tick();
      assert.deepEqual([liveWrites().length, liveScans().length], [1, 1]);
      close();
      assert.equal(await settled(pending), null);
      assert.deepEqual([liveWrites().length, liveScans().length], [0, 0]);
      assert.deepEqual(mutations().map((r) => r.method), ['POST'], 'jen vygenerování kódu, žádné uložení k účastníkovi');
      assert.equal(el('kioskPairStatusBanner').style.display, 'none');
    });
  }

  it('zavření během dotazu na povolení NFC skener nespustí', async () => {
    await kiosk.openNfcKioskWindow();
    scanner.switchKioskView('checkin');
    scanGate = [];
    const starting = scanner.toggleKioskWebNfcScanner();
    kiosk.closeNfcKioskWindow();
    scanGate.forEach((resolve) => resolve());
    await starting;
    assert.equal(liveScans().length, 0);
  });

  it('zavření během generování kódu nezapíše tag ani účastníka (Android i desktop)', async () => {
    for (const reader of [FakeNDEFReader, undefined]) {
      window.NDEFReader = reader;
      requests = [];
      await kiosk.openNfcKioskWindow();
      const pending = pairing.pairSelectedParticipantNfcTag();
      kiosk.closeNfcKioskWindow();
      assert.equal(await settled(pending), null);
      assert.equal(writes.length, 0);
      assert.equal(requests.some((r) => r.method === 'PATCH'), false);
    }
  });

  it('už zapsaný tag se po zavření okna uloží a nezůstane po něm hlídač ani hláška', async () => {
    await kiosk.openNfcKioskWindow();
    const pending = pairing.pairSelectedParticipantNfcTag();
    await tick();
    writes[0].finish();
    await Promise.resolve();
    await Promise.resolve();
    kiosk.closeNfcKioskWindow();
    assert.equal(await settled(pending), 'MC-TEST0001');
    assert.equal(requests.filter((r) => r.method === 'PATCH').length, 1);
    assert.equal(liveScans().length, 0);
    assert.notEqual(el('kioskPairSuccessFlash').style.display, 'flex');
  });

  it('odchod z detailu nebo na skener zruší čekající zápis tagu', async () => {
    for (const leave of [() => pairing.closeKioskMobileDetail(), () => scanner.switchKioskView('checkin')]) {
      await kiosk.openNfcKioskWindow();
      const pending = pairing.pairSelectedParticipantNfcTag();
      await tick();
      leave();
      assert.equal(await settled(pending), null);
      assert.equal(liveWrites().length + liveScans().length, 0);
    }
    kiosk.closeNfcKioskWindow();
  });

  const openHistory = () => {
    core.restoreAdminWindow();
    el('view-live-mail').style.display = 'flex';
    el('live-mail-subtab-history').style.display = 'flex';
    liveMail.startLiveMailHistoryLiveSync();
  };
  const historyLoads = () => requests.filter((r) => r.url.includes('live-mail/history')).length;
  const mailLive = () => [liveStreams('live-mail').length, intervals.size];

  const ADMIN_CLOSERS = {
    'křížek / odhlášení': () => core.closeAdminWindow(),
    minimalizace: () => core.minimizeAdminWindow(),
    'showDesktop()': () => window.showDesktop(),
    'mobilní Zpět': KIOSK_CLOSERS['mobilní Zpět']
  };
  for (const [name, close] of Object.entries(ADMIN_CLOSERS)) {
    it(`Pošta Live → Historie: ${name} zavře stream i polling, obnovení připojí jeden a dotáhne změny`, async () => {
      if (name === 'mobilní Zpět') width = 375;
      openHistory();
      assert.deepEqual(mailLive(), [1, 1]);
      close();
      assert.equal(el('adminWindow').style.display, 'none');
      assert.deepEqual(mailLive(), [0, 0]);

      core.restoreAdminWindow();
      core.restoreAdminWindow();
      assert.deepEqual(mailLive(), [1, 1]);
      assert.equal(streams.length, 2, 'opakované obnovení stream znovu nezakládá');
      await new Promise((r) => setTimeout(r, 260));
      assert.equal(historyLoads(), 1);
      liveMail.stopLiveMailHistoryLiveSync();
      close();
      core.restoreAdminWindow();
      assert.deepEqual(mailLive(), [0, 0], 'po odchodu z Historie obnovení nic nepřipojí');
    });
  }

  it('načtení Pošty Live dokončené až po minimalizaci otevře stream teprve po obnovení', () => {
    openHistory();
    liveMail.stopLiveMailHistoryLiveSync();
    core.minimizeAdminWindow();
    liveMail.startLiveMailHistoryLiveSync();
    assert.deepEqual(mailLive(), [0, 0]);
    core.restoreAdminWindow();
    assert.deepEqual(mailLive(), [1, 1]);
    core.closeAdminWindow();
  });
});
