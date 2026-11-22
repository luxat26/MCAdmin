import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, apiFetch, api, fmtDate } from '../public/js/admin/core/api.js';
import { showActionToast, showToast, clearActionToast } from '../public/js/admin/core/toast.js';
import {
  getAdminWindowState, setIsAdminMinimized, setIsAdminMaximized, updateTrayClock,
  minimizeAdminWindow, restoreAdminWindow, toggleAdminMinimize, toggleMaximizeAdminWindow,
  closeAdminWindow, openAdminWindow, dismissClosedDialog, toggleStartMenu,
  showAboutDialog, closeAboutDialog, openModal, closeModal,
  bringToFront, openWin, closeWin, minimizeWin, maximizeWin
} from '../public/js/admin/core/window-manager.js';
import { MCAdminCore } from '../public/js/admin/core/index.js';
import { adminState, updateAdminState, resetViewSelectionState } from '../public/js/admin/core/state.js';
import {
  KIOSK_AUTO_RESET_SECONDS, kioskState, extractUidFromRawInput, applyKioskTheme, toggleKioskTheme,
  renderParticipantCardHtml, lookupParticipantByUid, initKioskTerminal, toggleKioskCountdownPause,
  resetKioskToWelcome, stopKioskCountdown, handleKioskGlobalKeydown
} from '../public/js/kiosk.js';
import {
  extractKioskUidInput, buildKioskCardUrl, openNfcKioskWindow, closeNfcKioskWindow, loadKioskParticipants,
  setKioskFilter, onKioskSearchInput, clearKioskSearch, selectKioskParticipant, generateKioskUidForSelected,
  saveSelectedKioskUid, clearSelectedKioskUid, toggleSelectedKioskCheckIn, saveSelectedKioskMessage,
  clearSelectedKioskMessage, copySelectedKioskCardUrl, openSelectedKioskCardPreview, openPublicKioskTerminal,
  submitKioskQuickScan
} from '../public/js/admin/windows/nfc-kiosk.js';

describe('Win98 Core: api.js (escapeHtml, apiFetch, fmtDate)', () => {
  it('escapeHtml escapes dangerous HTML characters and handles falsy values', () => {
    assert.equal(escapeHtml('<script>alert("xss")&\'fun\'</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&amp;&#39;fun&#39;&lt;/script&gt;');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
    assert.equal(escapeHtml(12345), '12345');
    assert.equal(escapeHtml('Hello world'), 'Hello world');
  });

  it('fmtDate formats valid dates in Czech locale and handles invalid/empty input', () => {
    assert.equal(fmtDate(''), '');
    assert.equal(fmtDate(null), '');
    assert.equal(fmtDate('invalid-date'), 'invalid-date');

    const d = new Date(2026, 6, 25); // 25. 7. 2026
    const formatted = fmtDate(d);
    assert.match(formatted, /25/);
    assert.match(formatted, /2026/);
  });

  it('apiFetch automatically injects X-Requested-With, Content-Type, and cache buster', async () => {
    let capturedUrl = null;
    let capturedOpts = null;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      capturedUrl = url;
      capturedOpts = opts;
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    try {
      const res = await apiFetch('/api/test?filter=1', { method: 'POST', body: '{"a":1}' });
      assert.ok(res.ok);
      assert.match(capturedUrl, /\/api\/test\?filter=1&_t=\d+/);
      assert.equal(capturedOpts.headers['X-Requested-With'], 'fetch');
      assert.equal(capturedOpts.headers['Content-Type'], 'application/json');
      assert.equal(capturedOpts.method, 'POST');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('apiFetch throws error and redirects on 401 Unauthorized', async () => {
    const originalFetch = globalThis.fetch;
    const fakeWindow = { location: { href: '' } };
    globalThis.window = fakeWindow;

    globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });

    try {
      await assert.rejects(
        async () => {
          await apiFetch('/api/secret');
        },
        /Nepřihlášen/
      );
      assert.equal(fakeWindow.location.href, '/admin?unauthorized=1');
    } finally {
      globalThis.fetch = originalFetch;
      delete globalThis.window;
    }
  });

  it('api is an alias for apiFetch', () => {
    assert.equal(api, apiFetch);
  });

  async function runApiRetryScenario(url, options, statuses) {
    const originalFetch = globalThis.fetch;
    const prevWindow = globalThis.window;
    globalThis.window = { location: { pathname: '/admin', href: '' } };
    const calls = [];
    const clientErrorCalls = [];

    globalThis.fetch = async (reqUrl, opts) => {
      if (String(reqUrl).includes('/api/client-error')) {
        clientErrorCalls.push({ url: reqUrl, opts });
        return new Response('{}', { status: 200 });
      }
      calls.push({ url: reqUrl, opts });
      const status = statuses[calls.length - 1] ?? statuses[statuses.length - 1];
      return new Response(status === 200 ? '{"ok":true}' : 'Error', {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    try {
      const res = await apiFetch(url, options);
      return { res, calls, clientErrorCalls };
    } finally {
      globalThis.fetch = originalFetch;
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  }

  it('apiFetch retries transient 502 on GET and succeeds without reporting client trouble', async () => {
    const { res, calls, clientErrorCalls } = await runApiRetryScenario('/api/test-retry-get-502-recover', { retryDelays: [0, 0] }, [502, 502, 200]);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 3);
    assert.equal('retryDelays' in calls[0].opts, false);
    assert.equal(clientErrorCalls.length, 0);
  });

  it('apiFetch returns 502 and reports once to /api/client-error when GET 502 persists across retries', async () => {
    const { res, calls, clientErrorCalls } = await runApiRetryScenario('/api/test-retry-get-502-persist', { retryDelays: [0, 0] }, [502, 502, 502]);
    assert.equal(res.status, 502);
    assert.equal(calls.length, 3);
    assert.equal(clientErrorCalls.length, 1);
  });

  it('apiFetch does not retry POST on 502 and reports to /api/client-error', async () => {
    const { res, calls, clientErrorCalls } = await runApiRetryScenario('/api/test-no-retry-post-502', { method: 'POST', body: '{}', retryDelays: [0, 0] }, [502]);
    assert.equal(res.status, 502);
    assert.equal(calls.length, 1);
    assert.equal(clientErrorCalls.length, 1);
  });

  it('apiFetch does not retry GET on 500 and reports to /api/client-error', async () => {
    const { res, calls, clientErrorCalls } = await runApiRetryScenario('/api/test-no-retry-get-500', { retryDelays: [0, 0] }, [500]);
    assert.equal(res.status, 500);
    assert.equal(calls.length, 1);
    assert.equal(clientErrorCalls.length, 1);
  });
});

describe('Win98 Core: toast.js (showActionToast, showToast)', () => {
  beforeEach(() => {
    const elements = new Map();
    globalThis.document = {
      createElement: (tag) => ({
        tagName: tag.toUpperCase(), id: '', className: '', innerHTML: '', style: {},
        classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); }, contains(c) { return this.classes.has(c); } }
      }),
      getElementById: (id) => elements.get(id) || null,
      body: { appendChild: (el) => { if (el.id) elements.set(el.id, el); return el; } }
    };
  });

  afterEach(() => {
    clearActionToast();
    delete globalThis.document;
  });

  it('showActionToast creates #winActionToast, sets text, and shows overlay', () => {
    const toast = showActionToast('Úspěšně uloženo', 'success');
    assert.ok(toast);
    assert.equal(toast.id, 'winActionToast');
    assert.ok(toast.classList.contains('show'));
    assert.ok(toast.innerHTML.includes('Úspěšně uloženo'));
  });

  it('showToast alias calls showActionToast', () => {
    const toast = showToast('Chyba serveru', 'error');
    assert.ok(toast);
    assert.ok(toast.innerHTML.includes('Chyba serveru'));
  });

  it('clearActionToast removes show class from toast', () => {
    const toast = showActionToast('Test');
    assert.ok(toast.classList.contains('show'));
    clearActionToast();
    assert.ok(!toast.classList.contains('show'));
  });
});

describe('Win98 Core: window-manager.js', () => {
  let domElements;

  beforeEach(() => {
    domElements = new Map();
    const createFakeEl = (id) => {
      const el = { id, style: { display: '' }, textContent: '', classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); }, contains(c) { return this.classes.has(c); } } };
      domElements.set(id, el);
      return el;
    };
    ['adminWindow', 'taskbarAdminBtn', 'trayClock', 'appClosedDialog', 'startMenu', 'startBtn', 'aboutModalBackdrop', 'customModal'].forEach(createFakeEl);
    globalThis.document = { getElementById: (id) => domElements.get(id) || null };
  });

  afterEach(() => {
    delete globalThis.document;
  });

  it('manages admin window minimize, restore and toggle state', () => {
    setIsAdminMinimized(false);
    setIsAdminMaximized(true);

    minimizeAdminWindow();
    assert.equal(getAdminWindowState().isAdminMinimized, true);
    assert.equal(domElements.get('adminWindow').style.display, 'none');
    assert.ok(!domElements.get('taskbarAdminBtn').classList.contains('active'));

    restoreAdminWindow();
    assert.equal(getAdminWindowState().isAdminMinimized, false);
    assert.equal(domElements.get('adminWindow').style.display, 'flex');
    assert.ok(domElements.get('taskbarAdminBtn').classList.contains('active'));

    toggleAdminMinimize();
    assert.equal(getAdminWindowState().isAdminMinimized, true);

    toggleAdminMinimize();
    assert.equal(getAdminWindowState().isAdminMinimized, false);

    closeAdminWindow();
    assert.equal(getAdminWindowState().isAdminMinimized, true);
    assert.equal(domElements.get('adminWindow').style.display, 'none');

    openAdminWindow();
    assert.equal(getAdminWindowState().isAdminMinimized, false);
    assert.equal(domElements.get('adminWindow').style.display, 'flex');
  });

  it('toggles start menu and updates start button active class', () => {
    const menu = domElements.get('startMenu');
    const btn = domElements.get('startBtn');

    menu.style.display = 'none';
    toggleStartMenu();
    assert.equal(menu.style.display, 'flex');
    assert.ok(btn.classList.contains('active'));

    toggleStartMenu();
    assert.equal(menu.style.display, 'none');
    assert.ok(!btn.classList.contains('active'));
  });

  it('controls modal dialogs and About dialog', () => {
    showAboutDialog();
    assert.equal(domElements.get('aboutModalBackdrop').style.display, 'flex');
    closeAboutDialog();
    assert.equal(domElements.get('aboutModalBackdrop').style.display, 'none');

    openModal('customModal');
    assert.equal(domElements.get('customModal').style.display, 'flex');
    closeModal('customModal');
    assert.equal(domElements.get('customModal').style.display, 'none');

    dismissClosedDialog();
    assert.equal(domElements.get('appClosedDialog').style.display, 'none');
  });

  it('updates taskbar clock with HH:MM format', () => {
    updateTrayClock();
    const text = domElements.get('trayClock').textContent;
    assert.match(text, /^\d{2}:\d{2}$/);
  });

  it('supports bringToFront, openWin, closeWin, minimizeWin, maximizeWin', () => {
    const win = domElements.get('customModal');
    openWin('customModal');
    assert.equal(win.style.display, 'flex');
    assert.ok(Number(win.style.zIndex) >= 101);

    maximizeWin('customModal');
    assert.ok(Number(win.style.zIndex) >= 102);

    minimizeWin('customModal');
    assert.equal(win.style.display, 'none');

    closeWin('customModal');
    assert.equal(win.style.display, 'none');
  });
});

describe('Win98 Core: index.js (barrel & MCAdminCore namespace)', () => {
  it('exports MCAdminCore with all API, toast, and window management utilities', () => {
    assert.ok(MCAdminCore);
    for (const key of [
      'escapeHtml', 'apiFetch', 'api', 'fmtDate', 'showActionToast', 'showToast', 'updateTrayClock',
      'minimizeAdminWindow', 'restoreAdminWindow', 'toggleAdminMinimize', 'toggleStartMenu',
      'showAboutDialog', 'closeAboutDialog', 'openModal', 'closeModal'
    ]) {
      assert.equal(typeof MCAdminCore[key], 'function');
    }
  });
});

describe('Issue #34: Public NFC Kiosk Terminal (public/js/kiosk.js)', () => {
  let domMap;
  let originalFetch;

  beforeEach(() => {
    domMap = new Map();
    const makeEl = (id) => {
      const el = {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        style: { display: '', width: '' },
        classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); }, contains(c) { return this.classes.has(c); } }
      };
      domMap.set(id, el);
      return el;
    };
    [
      'kioskTerminalWindow', 'kioskTitlebar', 'kioskTopStatusBar', 'kioskTitleResetBtn',
      'kioskWelcomeView', 'kioskCardView', 'kioskCardContent', 'kioskErrorBox', 'kioskErrorMessage',
      'kioskCountdownContainer', 'kioskCountdownSeconds', 'kioskCountdownLabel', 'kioskCountdownBar',
      'kioskPauseCountdownBtn', 'kioskCardBottomPauseBtn', 'kioskStatusLeft',
      'kioskBufferPreview', 'kioskThemeToggleBtn'
    ].forEach((id) => { const el = makeEl(id); el.attrs = new Map(); el.setAttribute = (k, v) => el.attrs.set(k, v); el.getAttribute = (k) => el.attrs.get(k) ?? null; });
    domMap.get('kioskTerminalWindow').classList.add('is-idle');
    domMap.get('kioskTitlebar').style.display = 'none';
    domMap.get('kioskTopStatusBar').style.display = 'none';
    const rootAttrs = new Map();
    globalThis.document = {
      getElementById: (id) => domMap.get(id) || null,
      documentElement: { setAttribute: (k, v) => rootAttrs.set(k, v), getAttribute: (k) => rootAttrs.get(k) ?? null, removeAttribute: (k) => rootAttrs.delete(k) }
    };
    globalThis.window = {
      location: { origin: 'http://localhost:3000', search: '' },
      history: { lastUrl: '', replaceState(_s, _t, url) { this.lastUrl = url; } },
      addEventListener() {},
      removeEventListener() {}
    };
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    stopKioskCountdown();
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    delete globalThis.window;
  });

  it('extracts UID from plain code and URL query string', () => {
    assert.equal(extractUidFromRawInput('  MC-A1B2C3D4  '), 'MC-A1B2C3D4');
    assert.equal(extractUidFromRawInput('https://mc2026.cz/kiosk?uid=MC-99887766&foo=1'), 'MC-99887766');
    assert.equal(extractUidFromRawInput(''), '');
  });

  it('renders complete participant card with workshops 1-9, personal message, and XSS protection', () => {
    const html = renderParticipantCardHtml({
      id: 7, seq_id: 42, form_title: 'MC 2026', first_name: 'Karel <script>alert(1)</script>', last_name: 'Novák',
      participant_group: 'Účastník', ticket_type: 'Student', payment_status: 'Zaplaceno',
      checked_in_at: '2026-10-15 16:00', is_checked_in: true, kiosk_message: 'Zastav se na recepci pro stravenky!',
      workshop_group: 'Skupina 1', ws_block1: 'Síla biblického příběhu - Jana Polehna',
      ws_block9: 'Proč (ne)dat život Bohu do rukou - Pavel Novotný', diet: 'Vegetariánská/Veganská',
      lunch_friday: 'Mac and cheese', accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 03 / Lůžko 1',
      stay_dates: '15.10. - 18.10.2026', tshirt_wanted: 'Ano', tshirt_size: 'L', tshirt_color: 'Zelené'
    });
    assert.ok(html.includes('#42'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('Přítomen na akci'));
    assert.ok(html.includes('Osobní vzkaz od organizátorů'));
    assert.ok(html.includes('Zastav se na recepci pro stravenky!'));
    assert.ok(html.includes('Síla biblického příběhu'));
    assert.ok(html.includes('Proč (ne)dat život Bohu do rukou'));
    assert.ok(html.includes('Hotel Rada'));
    assert.ok(html.includes('Pokoj 03 / Lůžko 1'));
  });

  it('handles USB HID reader keystrokes silently on idle, reveals titlebar on card, pauses, and restores idle on reset', async () => {
    globalThis.fetch = async (url) => {
      assert.match(url, /\/api\/kiosk\/lookup\?uid=MC-HID001/);
      return new Response(JSON.stringify({ ok: true, card: { id: 10, seq_id: 10, first_name: 'Eva', last_name: 'Čtečková', kiosk_message: 'Vítej Evo!', is_checked_in: true, checked_in_at: '2026-10-15 15:00' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    for (const ch of 'MC-HID001') {
      handleKioskGlobalKeydown({ key: ch, target: { tagName: 'BODY' } });
      assert.equal(domMap.get('kioskTopStatusBar').style.display, 'none');
    }
    const card = await handleKioskGlobalKeydown({ key: 'Enter', target: { tagName: 'BODY' }, preventDefault() {} });
    assert.ok(card);
    assert.equal(card.first_name, 'Eva');
    assert.equal(domMap.get('kioskCardView').style.display, 'block');
    assert.equal(domMap.get('kioskWelcomeView').style.display, 'none');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), false);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'flex');
    assert.equal(kioskState.countdownRemaining, KIOSK_AUTO_RESET_SECONDS);

    assert.equal(toggleKioskCountdownPause(), true);
    assert.equal(kioskState.isCountdownPaused, true);
    assert.equal(toggleKioskCountdownPause(), false);

    resetKioskToWelcome();
    assert.equal(domMap.get('kioskWelcomeView').style.display, 'flex');
    assert.equal(domMap.get('kioskCardView').style.display, 'none');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), true);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'none');
    assert.equal(globalThis.window.history.lastUrl, '/kiosk');

    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Visačka nebyla nalezena.' }), { status: 404 });
    const notFound = await lookupParticipantByUid('MC-MISSING');
    assert.equal(notFound, null);
    assert.equal(domMap.get('kioskErrorBox').style.display, 'block');
    assert.match(domMap.get('kioskErrorMessage').textContent, /nebyla nalezena/i);
  });

  it('supports URL ?uid= auto-lookup on init and reveals #kioskTitlebar while clearing is-idle', async () => {
    let lookedUpUid = '';
    globalThis.fetch = async (url) => {
      const m = url.match(/uid=([^&]+)/);
      lookedUpUid = m ? decodeURIComponent(m[1]) : '';
      return new Response(JSON.stringify({ ok: true, card: { id: 11, seq_id: 11, first_name: 'NDEF', last_name: 'Čip' } }), { status: 200 });
    };
    globalThis.window.location.search = '?uid=MC-URLINIT';
    initKioskTerminal();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(lookedUpUid, 'MC-URLINIT');
    assert.equal(domMap.get('kioskTerminalWindow').classList.contains('is-idle'), false);
    assert.equal(domMap.get('kioskTitlebar').style.display, 'flex');
  });

  it('applies and toggles Liquid Glass theme safely without localStorage (Issue #38)', () => {
    assert.equal(typeof globalThis.localStorage, 'undefined');
    const btn = domMap.get('kioskThemeToggleBtn');
    assert.equal(applyKioskTheme('dark'), 'dark');
    assert.equal(globalThis.document.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.equal(toggleKioskTheme(), 'light');
    assert.equal(globalThis.document.documentElement.getAttribute('data-theme'), null);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  });
});

describe('Issue #34: Win98 Admin NFC Kiosk & Prezence Window (nfc-kiosk.js)', () => {
  let domMap;
  let originalFetch;

  beforeEach(() => {
    domMap = new Map();
    const makeEl = (id) => {
      const el = {
        id, value: '', textContent: '', innerHTML: '', style: { display: '' },
        classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); }, contains(c) { return this.classes.has(c); } },
        focus() {}
      };
      domMap.set(id, el);
      return el;
    };
    [
      'kioskAdminModalBackdrop', 'kioskAdminErrorBanner', 'kioskDetailErrorBox', 'kioskKpiTotal', 'kioskKpiPaired',
      'kioskKpiUnpaired', 'kioskKpiCheckedIn', 'kioskKpiWithMessage', 'kioskParticipantsTableBody',
      'kioskParticipantsCountText', 'kioskDetailEmptyBox', 'kioskDetailPanel', 'kioskDetailTitleName',
      'kioskDetailBadgesBox', 'kioskDetailCheckInToggleBtn', 'kioskDetailUidInput', 'kioskDetailCardUrlInput',
      'kioskDetailMessageInput', 'kioskQuickScanInput', 'kioskQuickScanResultBox', 'kioskSearchInput', 'winActionToast'
    ].forEach(makeEl);
    globalThis.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelectorAll: () => [],
      createElement: () => makeEl('temp'),
      body: { appendChild: (el) => el, removeChild: () => {} }
    };
    globalThis.window = { location: { origin: 'http://localhost:3000', href: '' }, open() {} };
    originalFetch = globalThis.fetch;
    resetViewSelectionState();
  });

  afterEach(() => {
    clearActionToast();
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    delete globalThis.window;
  });

  it('builds NFC card URL and manages participants, UID pairing, check-in, message, and 403 errors via apiFetch', async () => {
    assert.equal(buildKioskCardUrl('MC-11223344', 'https://mc.cz'), 'https://mc.cz/kiosk?uid=MC-11223344');
    assert.equal(extractKioskUidInput('https://mc.cz/kiosk?uid=MC-11223344'), 'MC-11223344');

    const sampleParticipant = {
      id: 55, seq_id: 12, first_name: 'Jan', last_name: 'Adminový', nfc_uid: 'MC-11223344',
      checked_in_at: '', kiosk_message: 'Původní vzkaz', payment_status: 'Zaplaceno', tshirt_size: 'XL', tshirt_color: 'Zelené'
    };

    globalThis.fetch = async (url, opts = {}) => {
      assert.equal(opts.headers['X-Requested-With'], 'fetch');
      if (url.includes('/api/admin/kiosk/participants?')) {
        return new Response(JSON.stringify({ ok: true, summary: { total: 1, paired: 1, unpaired: 0, checkedIn: 0, withMessage: 1 }, participants: [sampleParticipant] }), { status: 200 });
      }
      if (url.includes('/api/admin/kiosk/generate-uid')) {
        return new Response(JSON.stringify({ ok: true, nfcUid: 'MC-GEN99999' }), { status: 200 });
      }
      if (url.includes('/api/admin/kiosk/participants/55') && opts.method === 'PATCH') {
        const body = JSON.parse(opts.body);
        if (body.nfcUid !== undefined) sampleParticipant.nfc_uid = body.nfcUid;
        if (body.kioskMessage !== undefined) sampleParticipant.kiosk_message = body.kioskMessage;
        if (body.checkedIn !== undefined) sampleParticipant.checked_in_at = body.checkedIn ? '2026-10-15 17:00' : '';
        return new Response(JSON.stringify({ ok: true, participant: sampleParticipant }), { status: 200 });
      }
      if (url.includes('/api/admin/kiosk/scan')) {
        sampleParticipant.checked_in_at = '2026-10-15 17:05';
        return new Response(JSON.stringify({ ok: true, alreadyCheckedIn: false, participant: sampleParticipant }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    await openNfcKioskWindow();
    assert.equal(domMap.get('kioskAdminModalBackdrop').style.display, 'flex');
    assert.equal(adminState.kioskSelectedId, 55);
    assert.equal(domMap.get('kioskKpiTotal').textContent, '1');
    assert.equal(domMap.get('kioskDetailCardUrlInput').value, 'http://localhost:3000/kiosk?uid=MC-11223344');

    const newUid = await generateKioskUidForSelected();
    assert.equal(newUid, 'MC-GEN99999');
    assert.equal(sampleParticipant.nfc_uid, 'MC-GEN99999');

    const copiedUrl = await copySelectedKioskCardUrl();
    assert.equal(copiedUrl, 'http://localhost:3000/kiosk?uid=MC-GEN99999');

    await toggleSelectedKioskCheckIn();
    assert.ok(sampleParticipant.checked_in_at.length > 0);

    domMap.get('kioskDetailMessageInput').value = 'Nový vzkaz z testu';
    await saveSelectedKioskMessage();
    assert.equal(sampleParticipant.kiosk_message, 'Nový vzkaz z testu');

    domMap.get('kioskQuickScanInput').value = 'MC-GEN99999';
    const scanRes = await submitKioskQuickScan({ preventDefault() {} });
    assert.equal(scanRes.ok, true);

    await setKioskFilter('paired');
    assert.equal(adminState.kioskFilter, 'paired');
    await onKioskSearchInput('Adminový');
    assert.equal(adminState.kioskSearch, 'Adminový');
    await clearKioskSearch();
    assert.equal(adminState.kioskSearch, '');
    await clearSelectedKioskMessage();
    assert.equal(sampleParticipant.kiosk_message, '');
    openSelectedKioskCardPreview();
    openPublicKioskTerminal();

    await clearSelectedKioskUid();
    assert.equal(sampleParticipant.nfc_uid, '');

    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Nemáte oprávnění upravovat NFC kiosek a prezenci.' }), { status: 403 });
    domMap.get('kioskDetailUidInput').value = 'MC-FORBIDDEN';
    const res403 = await saveSelectedKioskUid();
    assert.equal(res403, null);
    assert.match(domMap.get('kioskAdminErrorBanner').textContent, /Nemáte oprávnění/i);

    globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });
    const res401 = await saveSelectedKioskUid();
    assert.equal(res401, null);
    assert.match(domMap.get('kioskAdminErrorBanner').textContent, /Nepřihlášen/i);

    closeNfcKioskWindow();
    assert.equal(domMap.get('kioskAdminModalBackdrop').style.display, 'none');
  });
});
