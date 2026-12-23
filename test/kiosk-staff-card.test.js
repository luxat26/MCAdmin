import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  handleKioskGlobalKeydown,
  initKioskTerminal,
  kioskState,
  lookupParticipantByUid,
  resetKioskToWelcome,
  stopKioskCountdown
} from '../public/js/kiosk.js';
import {
  STAFF_MODE_STORAGE_KEY,
  disableKioskStaffMode,
  dismissStaffScanResult,
  forceKioskStaffScan,
  initKioskStaffSupport,
  openPublicCardFromStaff
} from '../public/js/kiosk-staff.js';
import { KIOSK_CARD_CACHE_KEY } from '../public/js/kiosk-offline.js';

// Issue #394: staff mode on /kiosk – closing the card, expired session with ?uid=, visible scan errors.

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const STAFF_ME = { user: { status: 'active', permissions: { canEditKiosk: true } } };
const MODES = { modes: [{ slug: 'checkin', name: 'Dorazil', icon: '✅' }, { slug: 'tshirt', name: 'Trička', icon: '👕' }] };
const SCAN_OK = { status: 'ok', modeSlug: 'checkin', fullName: 'Eva Nová', message: 'Příchod potvrzen', scannedAt: '2027-03-26 10:00', paid: true };

/** Runs one scenario on a fake /kiosk page; `routes` answer /api/me, modes, scan and the public lookup. */
async function kioskPage({ search = '', savedMode = 'checkin', routes = {} }, run) {
  const saved = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const swNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const els = new Map();
  const makeEl = () => {
    const classes = new Set();
    return {
      style: { display: '' }, innerHTML: '', textContent: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute() {}, removeAttribute() {}
    };
  };
  const el = (id) => {
    if (!els.has(id)) els.set(id, makeEl());
    return els.get(id);
  };
  const store = new Map(savedMode ? [[STAFF_MODE_STORAGE_KEY, savedMode]] : []);
  const calls = [];
  const sw = [];
  const page = { el, store, calls, sw, urls: [], shown: (id) => !['', 'none'].includes(el(id).style.display) };
  page.called = (part) => calls.filter((u) => u.includes(part)).length;
  try {
    globalThis.document = { documentElement: makeEl(), getElementById: el };
    globalThis.window = {
      location: { search, origin: 'http://127.0.0.1:3000' },
      history: { replaceState: (_s, _t, url) => page.urls.push(url) },
      addEventListener() {},
      removeEventListener() {}
    };
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: { register: async (url) => sw.push(url) } }, configurable: true });
    const answers = {
      '/api/me': () => json(STAFF_ME),
      '/scan': () => json(SCAN_OK),
      '/api/admin/kiosk/modes': () => json(MODES),
      '/api/kiosk/lookup': () => json({ ok: true, card: { id: 1, seq_id: 7, first_name: 'Eva', last_name: 'Nová' } }),
      '/api/kiosk/guest': () => json({ ok: true, card: { is_guest: true } }),
      ...routes
    };
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      const key = Object.keys(answers).find((k) => String(url).includes(k));
      return answers[key]();
    };
    await run(page);
  } finally {
    disableKioskStaffMode();
    resetKioskToWelcome();
    stopKioskCountdown();
    Object.defineProperty(globalThis, 'navigator', swNavigator);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
}

/** Both page modules start as in kiosk.html: kiosk.js first, then kiosk-staff.js. */
async function startPage() {
  initKioskTerminal();
  await initKioskStaffSupport();
}

test('#394 karta otevřená obsluhou: bez odpočtu, ale s ✕ i tlačítkem dole a návratem na skener', async () => {
  await kioskPage({ search: '?uid=MC-1234' }, async (page) => {
    await startPage();
    assert.equal(page.shown('kioskStaffResultView'), true);

    await openPublicCardFromStaff();
    assert.equal(page.shown('kioskCardView'), true);
    assert.equal(page.shown('kioskStaffResultView'), false);
    assert.equal(kioskState.countdownTimer, null, 'obsluze se karta sama nezavře');
    assert.equal(page.shown('kioskCountdownContainer'), false);
    assert.equal(page.shown('kioskTitleResetBtn'), true);
    assert.match(page.el('kioskCardContent').innerHTML, /id="kioskCardBottomCloseBtn"/);
    assert.equal(kioskState.isPreviewMode, true, 'obsluha neoznačí zprávy účastníka za přečtené');
    assert.equal(page.store.has(KIOSK_CARD_CACHE_KEY), false, 'cizí karta se neuloží do telefonu obsluhy');

    resetKioskToWelcome();
    assert.equal(page.shown('kioskCardView'), false);
    assert.equal(page.shown('kioskTitleResetBtn'), false);
    assert.equal(page.shown('kioskWelcomeView'), true);
    assert.equal(page.shown('kioskStaffBar'), true, 'režim obsluhy běží dál');
  });
});

test('#394 vlastní karta a náhled z adminu zůstávají bez zavíracích tlačítek', async () => {
  for (const search of ['?uid=MC-1234', '?uid=MC-1234&preview=1']) {
    await kioskPage({ search, savedMode: '' }, async (page) => {
      initKioskTerminal();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(page.shown('kioskCardView'), true, search);
      assert.equal(page.shown('kioskTitleResetBtn'), false, search);
      assert.equal(kioskState.countdownTimer, null, search);
      assert.doesNotMatch(page.el('kioskCardContent').innerHTML, /kioskCardBottomCloseBtn/, search);
      assert.equal(page.sw.length, search.includes('preview') ? 0 : 1, search);
    });
  }
});

test('#394 ?uid= s uloženým režimem, který už neplatí, ukáže kartu účastníka', async (t) => {
  const offline = () => { throw new TypeError('Failed to fetch'); };
  const cases = [
    ['401', { '/api/me': () => json({ error: 'x' }, 401) }, 'checkin', false],
    ['vypršelá session (200, user: null)', { '/api/me': () => json({ user: null }) }, 'checkin', false],
    ['účet bez práva na kiosek', { '/api/me': () => json({ user: { status: 'active', permissions: {} } }) }, 'checkin', false],
    ['bez přístupu k režimům', { '/api/admin/kiosk/modes': () => json({ error: 'x' }, 403) }, 'checkin', false],
    ['smazaný režim', {}, 'smazany-rezim', false],
    // Temporary failures: the card opens, the staff mode comes back after reload.
    ['chyba serveru', { '/api/me': () => json({ error: 'x' }, 500) }, 'checkin', true],
    ['bez sítě', { '/api/me': offline }, 'checkin', true],
    ['výpadek sítě při načtení režimů', { '/api/admin/kiosk/modes': offline }, 'checkin', true]
  ];
  for (const [name, routes, savedMode, keepsMode] of cases) {
    await t.test(name, () => kioskPage({ search: '?uid=MC-1234', savedMode, routes }, async (page) => {
      await startPage();
      assert.equal(page.store.has(STAFF_MODE_STORAGE_KEY), keepsMode);
      assert.equal(page.shown('kioskCardView'), true);
      assert.equal(page.shown('kioskStaffBar'), false);
      assert.equal(kioskState.isDirectPassMode, true);
      assert.equal(kioskState.currentUid, 'MC-1234');
      assert.equal(page.called('/scan'), 0);
      assert.equal(page.called('/api/kiosk/lookup'), 1);
      assert.deepEqual(page.sw, ['/kiosk-sw.js']);
    }));
  }

  await t.test('bez ?uid= zůstane uvítací obrazovka', () => kioskPage({ routes: { '/api/me': () => json({ user: null }) } }, async (page) => {
    await startPage();
    assert.equal(page.called('/api/kiosk/lookup'), 0);
    assert.equal(page.el('kioskTerminalWindow').classList.contains('is-idle'), true);
  }));

  await t.test('?guest=1 a náhled se neotevřou podruhé', async () => {
    for (const search of ['?uid=GUEST', '?uid=MC-1234&preview=1']) {
      await kioskPage({ search, routes: { '/api/me': () => json({ user: null }) } }, async (page) => {
        await startPage();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(page.called('/api/kiosk/lookup') + page.called('/api/kiosk/guest'), 1, search);
      });
    }
  });
});

test('#394 chyba skenu obsluhy je vidět a veřejná karta se místo ní neotevře', async (t) => {
  const cases = [
    ['404', () => json({ error: 'Neznámý režim skenování: checkin' }, 404), /Neznámý režim skenování: checkin/],
    ['500', () => json({ error: 'Chyba <b>DB</b>' }, 500), /Chyba &lt;b&gt;DB&lt;\/b&gt;/],
    ['502 bez JSON', () => new Response('<html>Bad gateway</html>', { status: 502 }), /HTTP 502/],
    ['síť', () => { throw new TypeError('Failed to fetch'); }, /Chyba komunikace se serverem/],
    ['401', () => json({ error: 'Nejste přihlášeni.' }, 401), /Nejste přihlášeni\./]
  ];
  for (const [name, scan, message] of cases) {
    await t.test(name, () => kioskPage({ search: '?uid=MC-1234', routes: { '/scan': scan } }, async (page) => {
      await startPage();
      const card = page.el('kioskStaffResultCard');
      assert.equal(page.shown('kioskStaffResultView'), true);
      assert.match(card.className, /is-error/);
      assert.match(card.innerHTML, message);
      assert.doesNotMatch(card.innerHTML, /Neznámá karta/, 'porucha není nespárovaná visačka');
      assert.match(card.innerHTML, /dismissStaffScanResult\(\)/);
      assert.equal(page.called('/api/kiosk/lookup'), 0);
      assert.equal(page.store.has(STAFF_MODE_STORAGE_KEY), name !== '401');
    }));
  }

  await t.test('„Přesto vydat“ po chybě ukáže chybu', async () => {
    let scans = 0;
    const scan = () => (scans++ ? json({ error: 'Databáze je zaneprázdněná.' }, 500) : json({ status: 'ineligible', fullName: 'Eva', reason: 'Nemá objednané tričko.' }));
    await kioskPage({ search: '?uid=MC-1234', savedMode: 'tshirt', routes: { '/scan': scan } }, async (page) => {
      await startPage();
      assert.match(page.el('kioskStaffResultCard').innerHTML, /Přesto vydat/);
      await forceKioskStaffScan();
      assert.match(page.el('kioskStaffResultCard').innerHTML, /Databáze je zaneprázdněná\./);
    });
  });
});

test('#394 Escape zavře výsledek skenu a výsledek bez času nemá prázdný štítek', async () => {
  await kioskPage({ search: '?uid=MC-1234' }, async (page) => {
    await startPage();
    assert.match(page.el('kioskStaffResultCard').innerHTML, /<span class="kiosk-badge">2027-03-26 10:00<\/span>/);
    handleKioskGlobalKeydown({ key: 'Escape' });
    assert.equal(page.shown('kioskStaffResultView'), false);
    assert.equal(page.shown('kioskWelcomeView'), true);
    assert.deepEqual(page.urls, ['/kiosk']);
  });
  for (const status of ['ok', 'already_done']) {
    await kioskPage({ search: '?uid=MC-1234', routes: { '/scan': () => json({ ...SCAN_OK, status, scannedAt: undefined }) } }, async (page) => {
      await startPage();
      assert.doesNotMatch(page.el('kioskStaffResultCard').innerHTML, /class="kiosk-badge"/, status);
      dismissStaffScanResult();
    });
  }
});

test('#394 veřejná karta po výsledku obsluhy nenechá na obrazovce obojí', async () => {
  await kioskPage({ search: '?uid=MC-1234' }, async (page) => {
    await startPage();
    await lookupParticipantByUid('GUEST');
    assert.equal(page.shown('kioskCardView'), true);
    assert.equal(page.shown('kioskStaffResultView'), false);
  });
});

test('#394 kiosk.html načte kiosk.js jen jednou, jinak se sken ze čtečky odešle dvakrát', () => {
  const read = (rel) => fs.readFileSync(new URL(`../public/${rel}`, import.meta.url), 'utf8');
  assert.match(read('js/kiosk-staff.js'), /from '\.\/kiosk\.js'/);
  assert.equal(read('kiosk.html').includes('src="/js/kiosk.js'), false);
});
