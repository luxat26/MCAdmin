import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  kioskState,
  renderParticipantCardHtml,
  initKioskTerminal,
  resetKioskToWelcome,
  stopKioskCountdown
} from '../public/js/kiosk.js';
import {
  STAFF_MODE_STORAGE_KEY,
  initKioskStaffSupport,
  dismissStaffScanResult,
  disableKioskStaffMode
} from '../public/js/kiosk-staff.js';

test('NFC Kiosek UI – renderParticipantCardHtml vynechává prázdné workshopy a ?uid= přímý pass přeskakuje 25s odpočet', async () => {
  const oneWorkshopHtml = renderParticipantCardHtml({
    id: 1,
    seq_id: 12,
    first_name: 'Jan',
    last_name: 'Workshopový',
    ws_block1: 'Síla biblického příběhu - Jana Polehna',
    ws_block2: '',
    ws_block3: '   '
  });
  assert.ok(oneWorkshopHtml.includes('Síla biblického příběhu - Jana Polehna'));
  assert.equal(oneWorkshopHtml.includes('— Nevybráno —'), false);
  assert.equal(oneWorkshopHtml.includes('Blok 2'), false);
  assert.equal(oneWorkshopHtml.includes('Blok 3'), false);

  const zeroWorkshopsHtml = renderParticipantCardHtml({
    id: 2,
    seq_id: 13,
    first_name: 'Petr',
    last_name: 'BezWorkshopu'
  });
  assert.equal(zeroWorkshopsHtml.includes('— Nevybráno —'), false);
  assert.equal(zeroWorkshopsHtml.includes('lg-ws-row-active'), false);
  assert.equal(zeroWorkshopsHtml.includes('Časový blok'), false);
  assert.ok(zeroWorkshopsHtml.includes('Zatím nemáte zvolený žádný workshop.'));

  const domMap = new Map();
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    style: { display: 'none' },
    classList: {
      classes: new Set(),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
      contains(c) { return this.classes.has(c); }
    },
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; }
  });
  [
    'kioskTerminalWindow', 'kioskTitlebar', 'kioskThemeToggleBtn',
    'kioskErrorBox', 'kioskWelcomeView', 'kioskCardContent', 'kioskCardView',
    'kioskTopStatusBar', 'kioskTitleResetBtn', 'kioskCountdownContainer',
    'kioskCountdownSeconds', 'kioskCountdownLabel', 'kioskCountdownBar',
    'kioskPauseCountdownBtn'
  ].forEach((id) => domMap.set(id, makeEl(id)));
  domMap.get('kioskTerminalWindow').classList.add('is-idle');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;

  try {
    globalThis.document = {
      documentElement: makeEl('html'),
      getElementById: (id) => domMap.get(id) || null
    };
    globalThis.window = {
      location: { origin: 'http://127.0.0.1:3000', search: '?uid=MC-DIRECT01' },
      history: { replaceState() {} },
      addEventListener() {},
      removeEventListener() {}
    };
    globalThis.fetch = async () => new Response(JSON.stringify({
      ok: true,
      card: { id: 99, seq_id: 99, first_name: 'Mobilní', last_name: 'Pass', is_checked_in: true }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    initKioskTerminal();
    assert.equal(kioskState.isDirectPassMode, true);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(kioskState.isDirectPassMode, true);
    assert.equal(kioskState.countdownTimer, null);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'flex');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), false);
    assert.equal(domMap.get('kioskTopStatusBar').style.display, 'none');
    assert.equal(domMap.get('kioskTitleResetBtn').style.display, 'none');
    assert.equal(domMap.get('kioskCardContent').innerHTML.includes('kioskCardBottomCloseBtn'), false);

    resetKioskToWelcome();
    assert.equal(kioskState.isDirectPassMode, false);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), true);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'none');
  } finally {
    stopKioskCountdown();
    kioskState.isDirectPassMode = false;
    kioskState.currentCard = null;
    kioskState.currentUid = '';
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  }
});

test('NFC Kiosek UI – čistá čekací plocha v kiosk.html a skrytý iPhone režim obsluhy v kiosk-staff.js', async () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'public', 'kiosk.html'), 'utf8');
  assert.match(html, /<main[^>]*class="[^"]*\bis-idle\b[^"]*"[^>]*id="kioskTerminalWindow"/);
  assert.match(html, /<header[^>]*id="kioskTitlebar"[^>]*style="display:\s*none;?"/);

  const welcomeMatch = html.match(/<section id="kioskWelcomeView"[\s\S]*?<\/section>/);
  assert.ok(welcomeMatch, 'kiosk.html musí obsahovat #kioskWelcomeView');
  const welcomeSection = welcomeMatch[0];
  assert.match(welcomeSection, /class="kiosk-nfc-radar"/);
  assert.match(welcomeSection, /🪪/);
  assert.match(welcomeSection, /<h1 class="kiosk-hero-title">Přilož visačku<\/h1>/);
  assert.equal(/<(button|input|form|details|summary|fieldset|p)\b/i.test(welcomeSection), false);

  for (const forbidden of [
    'kioskStaffToggleBtn',
    'kioskToolsAccordion',
    'kioskManualUidInput',
    'kioskNfcHelpBox',
    'kioskWebNfcBtn',
    'kiosk-hero-subtitle'
  ]) {
    assert.equal(html.includes(forbidden), false, `kiosk.html nesmí obsahovat ${forbidden}`);
  }

  const domMap = new Map();
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    style: { display: 'none' },
    classList: {
      classes: new Set(),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
      contains(c) { return this.classes.has(c); }
    },
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; }
  });
  [
    'kioskTerminalWindow', 'kioskTitlebar', 'kioskStaffBar', 'kioskStaffModeChips',
    'kioskStaffBarStatus', 'kioskStaffResultView', 'kioskWelcomeView', 'kioskCardView',
    'kioskCardContent', 'kioskErrorBox', 'kioskTopStatusBar', 'kioskTitleResetBtn',
    'kioskCountdownContainer', 'kioskBufferPreview'
  ].forEach((id) => domMap.set(id, makeEl(id)));
  domMap.get('kioskTerminalWindow').classList.add('is-idle');

  const store = new Map();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    };
    globalThis.document = {
      documentElement: makeEl('html'),
      getElementById: (id) => domMap.get(id) || null
    };
    globalThis.window = {
      location: { origin: 'http://127.0.0.1:3000', search: '' },
      history: { replaceState() {} },
      addEventListener() {},
      removeEventListener() {}
    };

    let fetchCalls = 0;
    globalThis.fetch = async (url) => {
      fetchCalls++;
      if (String(url).startsWith('/api/me')) {
        return new Response(JSON.stringify({
          user: { status: 'active', permissions: { canEditKiosk: true } }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (String(url).startsWith('/api/admin/kiosk/modes')) {
        return new Response(JSON.stringify({
          modes: [{ slug: 'checkin', name: 'Dorazil', icon: '✅' }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    await initKioskStaffSupport();
    assert.equal(fetchCalls, 0);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), true);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('has-staff-mode'), false);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'none');
    assert.equal(domMap.get('kioskStaffBar').style.display, 'none');

    store.set(STAFF_MODE_STORAGE_KEY, 'checkin');
    await initKioskStaffSupport();
    assert.equal(fetchCalls, 2);
    assert.equal(domMap.get('kioskStaffBar').style.display, 'flex');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('has-staff-mode'), true);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), false);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'flex');

    dismissStaffScanResult();
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('has-staff-mode'), true);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), false);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'flex');

    disableKioskStaffMode();
    assert.equal(store.has(STAFF_MODE_STORAGE_KEY), false);
    assert.equal(domMap.get('kioskStaffBar').style.display, 'none');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('has-staff-mode'), false);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), true);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'none');
  } finally {
    stopKioskCountdown();
    kioskState.isDirectPassMode = false;
    kioskState.currentCard = null;
    kioskState.currentUid = '';
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
  }
});

test('NFC Kiosek CSS – .kiosk-mode-tabs-scroll má na PC overflow: visible + flex-wrap: wrap a scroll jen v @media (max-width: 900px)', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'win98.css'), 'utf8').replace(/\r\n/g, '\n');
  const matches = [...css.matchAll(/\.kiosk-mode-tabs-scroll\s*\{([^}]*)\}/g)];
  assert.equal(matches.length, 2, 'win98.css musí definovat přesně 2 pravidla .kiosk-mode-tabs-scroll (desktop + mobilní @media)');

  const [desktopMatch, mobileMatch] = matches;
  const desktopBody = desktopMatch[1];
  const mobileBody = mobileMatch[1];

  assert.match(desktopBody, /overflow\s*:\s*visible\s*;/);
  assert.match(desktopBody, /flex-wrap\s*:\s*wrap\s*;/);
  assert.doesNotMatch(desktopBody, /overflow-x\s*:\s*auto/);
  assert.doesNotMatch(desktopBody, /scrollbar-width\s*:/);

  const betweenRules = css.slice(desktopMatch.index + desktopMatch[0].length, mobileMatch.index);
  assert.match(betweenRules, /@media\s*\(\s*max-width\s*:\s*900px\s*\)\s*\{/);
  assert.match(mobileBody, /flex-wrap\s*:\s*nowrap\s*;/);
  assert.match(mobileBody, /overflow-x\s*:\s*auto\s*;/);
  assert.match(mobileBody, /overflow-y\s*:\s*hidden\s*;/);
  assert.match(mobileBody, /scrollbar-width\s*:\s*thin\s*;/);
});
