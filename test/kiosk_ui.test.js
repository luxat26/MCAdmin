import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  kioskState,
  renderParticipantCardHtml,
  lookupParticipantByUid,
  initKioskTerminal,
  resetKioskToWelcome,
  stopKioskCountdown
} from '../public/js/kiosk.js';
import { refreshKioskCardSilently } from '../public/js/kiosk-live-mail.js';
import { adminState, resetViewSelectionState, clearActionToast } from '../public/js/admin/core/index.js';
import {
  openSelectedKioskCardPreview,
  renderKioskParticipantsTable,
  renderKioskParticipantDetail
} from '../public/js/admin/windows/nfc-kiosk.js';
import {
  openKioskParticipantModesModal,
  closeKioskParticipantModesModal,
  toggleParticipantModeManual
} from '../public/js/admin/windows/nfc-scanner.js';
import * as nfcPairing from '../public/js/admin/windows/nfc-pairing.js';
import * as nfcModesModal from '../public/js/admin/windows/nfc-modes-modal.js';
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
  assert.equal(/<(button|input|form|details|summary|fieldset|p)\b/i.test(welcomeSection.replace(/<button[^>]*id="kioskGuestBtn"[\s\S]*?<\/button>/, '')), false, 'jediné tlačítko je 👤 Host (test/kiosk-guest.test.js)');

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
    'kioskCountdownContainer', 'kioskBufferPreview', 'kioskAdminLink'
  ].forEach((id) => domMap.set(id, makeEl(id)));
  domMap.get('kioskTerminalWindow').classList.add('is-idle');
  assert.match(html, /<a class="lg-btn" id="kioskAdminLink" href="\/"[^>]*style="display: none;[^"]*">🔐 Admin<\/a>/);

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

    // Náhled z adminu (&preview=1) nesmí volat API ani spustit sken obsluhy
    store.set(STAFF_MODE_STORAGE_KEY, 'checkin');
    globalThis.window.location.search = '?uid=MC-X&preview=1';
    await initKioskStaffSupport();
    assert.equal(fetchCalls, 0);
    store.delete(STAFF_MODE_STORAGE_KEY);
    globalThis.window.location.search = '';

    // Přihlášený organizátor bez režimu obsluhy vidí jen tlačítko 🔐 Admin
    await initKioskStaffSupport();
    assert.equal(fetchCalls, 1);
    assert.equal(domMap.get('kioskAdminLink').style.display, 'inline-flex');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), true);
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('has-staff-mode'), false);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'none');
    assert.equal(domMap.get('kioskStaffBar').style.display, 'none');

    store.set(STAFF_MODE_STORAGE_KEY, 'checkin');
    await initKioskStaffSupport();
    assert.equal(fetchCalls, 3);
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

test('NFC Kiosek UI – Live Mail pod hlavičkou, read receipts dle visibilityState/preview a &preview=1 z adminu', async () => {
  const orderedHtml = renderParticipantCardHtml({
    id: 50,
    seq_id: 50,
    first_name: 'Anna',
    last_name: 'Kioskova',
    live_messages: [{ id: 7, subject: 'Info', body: 'Ahoj', sent_at: '2026-06-01 10:00', is_read: false }]
  });
  const headerIdx = orderedHtml.indexOf('id="kioskCardHeaderBox"');
  const inboxIdx = orderedHtml.indexOf('id="kioskLiveInboxWrap"');
  const gridIdx = orderedHtml.indexOf('class="kiosk-card-grid"');
  assert.ok(headerIdx !== -1 && inboxIdx !== -1 && gridIdx !== -1);
  assert.ok(headerIdx < inboxIdx && inboxIdx < gridIdx, 'Live pošta musí být hned pod hlavičkou a před mřížkou');

  const domMap = new Map();
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    open: false,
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
    'kioskPauseCountdownBtn', 'kioskDetailUidInput'
  ].forEach((id) => domMap.set(id, makeEl(id)));

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;

  try {
    let visibility = 'visible';
    let currentMsgs = [{ id: 10, subject: 'S1', body: 'B1', sent_at: '10:00', is_read: false }];
    const readCalls = [];

    globalThis.document = {
      documentElement: makeEl('html'),
      body: { appendChild() {}, removeChild() {} },
      createElement: () => makeEl('toast'),
      get visibilityState() { return visibility; },
      getElementById: (id) => domMap.get(id) || null
    };
    globalThis.window = {
      location: { origin: 'http://127.0.0.1:3000', search: '' },
      history: { replaceState() {} },
      addEventListener() {},
      removeEventListener() {},
      open: () => {}
    };
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('/api/kiosk/lookup')) {
        return new Response(JSON.stringify({
          ok: true,
          card: { id: 99, seq_id: 99, first_name: 'Karel', last_name: 'Čtenář', live_messages: currentMsgs.map((m) => ({ ...m })) }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u === '/api/kiosk/live-mail/read') {
        readCalls.push(JSON.parse(init.body || '{}'));
        currentMsgs = currentMsgs.map((m) => ({ ...m, is_read: true }));
        return new Response(JSON.stringify({ ok: true, updatedCount: 1 }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    // 1. Visible card sends read receipt and marks message read locally
    await lookupParticipantByUid('MC-READ01', { updateHistory: false, directPass: true });
    assert.equal(readCalls.length, 1);
    assert.deepEqual(readCalls[0], { uid: 'MC-READ01' });
    assert.equal(kioskState.currentCard.live_messages[0].is_read, true);

    // 2. Already read messages do NOT trigger POST /api/kiosk/live-mail/read
    await refreshKioskCardSilently(kioskState, renderParticipantCardHtml);
    assert.equal(readCalls.length, 1);

    // 3. Hidden tab during SSE refresh does NOT send until tab becomes visible
    visibility = 'hidden';
    currentMsgs = [{ id: 11, subject: 'S2', body: 'B2', sent_at: '10:05', is_read: false }];
    await refreshKioskCardSilently(kioskState, renderParticipantCardHtml);
    assert.equal(readCalls.length, 1);
    visibility = 'visible';
    await refreshKioskCardSilently(kioskState, renderParticipantCardHtml);
    assert.equal(readCalls.length, 2);

    // 4. { preview: true } does NOT send read receipt
    currentMsgs = [{ id: 12, subject: 'S3', body: 'B3', sent_at: '10:10', is_read: false }];
    await lookupParticipantByUid('MC-READ02', { updateHistory: false, directPass: true, preview: true });
    assert.equal(readCalls.length, 2);
    assert.equal(kioskState.isPreviewMode, true);

    // 5. ?preview=1 in URL does NOT send read receipt
    globalThis.window.location.search = '?uid=MC-READ03&preview=1';
    initKioskTerminal();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(kioskState.isPreviewMode, true);
    assert.equal(readCalls.length, 2);

    // 6. Admin openSelectedKioskCardPreview opens &preview=1
    let openedUrl = '';
    domMap.get('kioskDetailUidInput').value = 'MC-ADMIN-PREVIEW';
    globalThis.window.open = (url) => { openedUrl = String(url); };
    openSelectedKioskCardPreview();
    assert.equal(openedUrl, '/kiosk?uid=MC-ADMIN-PREVIEW&preview=1');
  } finally {
    resetKioskToWelcome();
    stopKioskCountdown();
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  }
});

test('NFC Kiosek UI (Issue #84) – sekce Režimy odstraněna z karty a otevírá se v modalu po dvojkliku v tabulce', async () => {
  const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
  assert.equal(adminHtml.includes('id="kioskDetailModesBox"'), false, 'Karta účastníka v Kiosku nesmí obsahovat #kioskDetailModesBox');
  assert.equal(adminHtml.includes('id="kioskDetailCheckInToggleBtn"'), false, 'Horní tlačítko Dorazil na kartě nesmí být zobrazeno');
  assert.ok(adminHtml.includes('id="kioskParticipantModesModalBackdrop"'), 'Chybí modal #kioskParticipantModesModalBackdrop');
  assert.ok(adminHtml.includes('id="kioskParticipantModesList"'), 'Chybí kontejner #kioskParticipantModesList v modalu');

  const domMap = new Map();
  const makeEl = (id) => {
    const el = {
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
      focus() {}
    };
    domMap.set(id, el);
    return el;
  };
  [
    'kioskParticipantsTableBody', 'kioskParticipantsCountText', 'kioskDetailEmptyBox', 'kioskDetailPanel',
    'kioskDetailTitleName', 'kioskDetailBadgesBox', 'kioskDetailCheckInToggleBtn', 'kioskDetailUidInput',
    'kioskDetailCardUrlInput', 'kioskDetailMessageInput', 'kioskAdminErrorBanner', 'kioskDetailErrorBox',
    'kioskAdminSplitGrid', 'kioskParticipantModesModalBackdrop', 'kioskParticipantModesSubtitle',
    'kioskParticipantModesList', 'kioskModeTabsBar', 'kioskKpiTotal', 'kioskKpiPaired', 'kioskKpiUnpaired',
    'kioskKpiCheckedIn', 'kioskKpiWithMessage', 'winActionToast'
  ].forEach(makeEl);

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;

  try {
    resetViewSelectionState();
    const participant = {
      id: 55,
      seq_id: 12,
      first_name: 'Karolína',
      last_name: 'Jelínková',
      nfc_uid: 'MC-4BA64ADC',
      checked_in_at: '',
      kiosk_message: '',
      payment_status: 'Zaplaceno',
      tshirt_size: 'S',
      tshirt_color: 'Zelené'
    };
    const modes = [
      { slug: 'checkin', name: 'Dorazil', icon: '✅', isSystem: true, completedCount: 0 },
      { slug: 'tshirt', name: 'Trička', icon: '👕', isSystem: true, completedCount: 0 }
    ];
    let tshirtDone = false;
    let detailLoadModesCalls = 0;
    const toggleCalls = [];

    adminState.kioskParticipants = [participant];
    adminState.kioskSelectedId = 55;
    adminState.kioskModes = modes;

    globalThis.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelectorAll: () => [],
      createElement: () => makeEl('toast'),
      body: { appendChild: (el) => el, removeChild: () => {} }
    };
    globalThis.window = {
      location: { origin: 'http://127.0.0.1:3000', search: '' },
      matchMedia: () => ({ matches: false }),
      loadSelectedParticipantModes: () => { detailLoadModesCalls += 1; }
    };
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/admin/kiosk/participants/55/modes')) {
        return new Response(JSON.stringify({
          ok: true,
          modeLogs: [
            { slug: 'checkin', name: 'Dorazil', icon: '✅', completed: false, scannedAt: '' },
            { slug: 'tshirt', name: 'Trička', icon: '👕', completed: tshirtDone, scannedAt: tshirtDone ? '2026-10-15 18:00' : '' }
          ]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.includes('/api/admin/kiosk/participants/55/mode-toggle') && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        toggleCalls.push(body);
        tshirtDone = Boolean(body.completed);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.includes('/api/admin/kiosk/participants?')) {
        return new Response(JSON.stringify({
          ok: true,
          summary: { total: 1, paired: 1, unpaired: 0, checkedIn: 0, withMessage: 0 },
          participants: [participant]
        }), { status: 200 });
      }
      if (u.includes('/api/admin/kiosk/modes')) {
        return new Response(JSON.stringify({ ok: true, modes }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    renderKioskParticipantsTable();
    assert.ok(
      domMap.get('kioskParticipantsTableBody').innerHTML.includes('ondblclick="openKioskParticipantModesModal(55)"'),
      'Řádek účastníka musí mít ondblclick na openKioskParticipantModesModal(55)'
    );

    renderKioskParticipantDetail();
    assert.equal(detailLoadModesCalls, 0, 'Jednoduché vybrání účastníka nesmí načítat režimy na kartu');

    await openKioskParticipantModesModal(55);
    assert.equal(domMap.get('kioskParticipantModesModalBackdrop').style.display, 'flex');
    assert.equal(domMap.get('kioskParticipantModesSubtitle').textContent, 'Karolína Jelínková (#12)');
    assert.ok(domMap.get('kioskParticipantModesList').innerHTML.includes("toggleParticipantModeManual(55, 'tshirt', true)"));

    await toggleParticipantModeManual(55, 'tshirt', true);
    assert.deepEqual(toggleCalls, [{ modeSlug: 'tshirt', completed: true }]);
    assert.ok(domMap.get('kioskParticipantModesList').innerHTML.includes("toggleParticipantModeManual(55, 'tshirt', false)"));
    assert.ok(domMap.get('kioskParticipantModesList').innerHTML.includes('2026-10-15 18:00'));

    closeKioskParticipantModesModal();
    assert.equal(domMap.get('kioskParticipantModesModalBackdrop').style.display, 'none');
  } finally {
    clearActionToast();
    resetViewSelectionState();
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  }
});

test('Issue #133 Blok 4: nfc-pairing.js + nfc-modes-modal.js exports & < 500 line cap', () => {
  const pairingExports = [
    'vibrateNfc', 'hasWebNfcSupport', 'extractUidFromNdefEvent', 'onKioskDetailUidInput',
    'generateKioskUidForSelected', 'saveSelectedKioskUid', 'clearSelectedKioskUid',
    'copySelectedKioskCardUrl', 'openSelectedKioskCardPreview', 'pairSelectedParticipantNfcTag',
    'closeKioskMobileDetail'
  ];
  for (const name of pairingExports) {
    assert.equal(typeof nfcPairing[name], 'function', `nfc-pairing.js musí exportovat ${name}`);
  }

  const modesExports = [
    'canManageCustomModes', 'loadSelectedParticipantModes', 'openKioskParticipantModesModal',
    'closeKioskParticipantModesModal', 'toggleParticipantModeManual', 'openCreateKioskModeDialog',
    'closeCreateKioskModeDialog', 'submitCreateKioskMode', 'deleteActiveCustomKioskMode'
  ];
  for (const name of modesExports) {
    assert.equal(typeof nfcModesModal[name], 'function', `nfc-modes-modal.js musí exportovat ${name}`);
  }
  assert.equal(nfcModesModal.toggleParticipantModeManual.length, 3);

  for (const rel of [
    'public/js/admin/windows/nfc-kiosk.js',
    'public/js/admin/windows/nfc-scanner.js',
    'public/js/admin/windows/nfc-pairing.js',
    'public/js/admin/windows/nfc-modes-modal.js'
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines < 500, `${rel} má ${lines} řádků (limit < 500)`);
    assert.doesNotMatch(src, /\b(alert|confirm|prompt)\(/, `${rel} nesmí volat alert/confirm/prompt`);
  }

  const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
  assert.match(adminHtml, /\/js\/admin\/windows\/kiosk-live\.js/);
  assert.doesNotMatch(adminHtml, /\/js\/admin\/windows\/(nfc|scanner)-[a-z-]+\.js/, 'druhá kopie modulu by měla vlastní skener, pořadí odpovědí i zámky (#423, #424)');
});
