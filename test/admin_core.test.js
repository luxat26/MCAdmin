import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, apiFetch, api, fmtDate } from '../public/js/admin/core/api.js';
import { showActionToast, showToast, clearActionToast } from '../public/js/admin/core/toast.js';
import {
  getAdminWindowState,
  setIsAdminMinimized,
  setIsAdminMaximized,
  updateTrayClock,
  minimizeAdminWindow,
  restoreAdminWindow,
  toggleAdminMinimize,
  toggleMaximizeAdminWindow,
  closeAdminWindow,
  openAdminWindow,
  dismissClosedDialog,
  toggleStartMenu,
  showAboutDialog,
  closeAboutDialog,
  openModal,
  closeModal,
  bringToFront,
  openWin,
  closeWin,
  minimizeWin,
  maximizeWin
} from '../public/js/admin/core/window-manager.js';
import { MCAdminCore } from '../public/js/admin/core/index.js';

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
});

describe('Win98 Core: toast.js (showActionToast, showToast)', () => {
  beforeEach(() => {
    // Minimal DOM stub for toast testing in node
    const elements = new Map();
    globalThis.document = {
      createElement: (tag) => {
        const el = {
          tagName: tag.toUpperCase(),
          id: '',
          className: '',
          innerHTML: '',
          classList: {
            classes: new Set(),
            add(c) { this.classes.add(c); },
            remove(c) { this.classes.delete(c); },
            contains(c) { return this.classes.has(c); }
          },
          style: {}
        };
        return el;
      },
      getElementById: (id) => elements.get(id) || null,
      body: {
        appendChild: (el) => {
          if (el.id) elements.set(el.id, el);
          return el;
        }
      }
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
      const el = {
        id,
        style: { display: '' },
        classList: {
          classes: new Set(),
          add(c) { this.classes.add(c); },
          remove(c) { this.classes.delete(c); },
          contains(c) { return this.classes.has(c); }
        },
        textContent: ''
      };
      domElements.set(id, el);
      return el;
    };

    createFakeEl('adminWindow');
    createFakeEl('taskbarAdminBtn');
    createFakeEl('trayClock');
    createFakeEl('appClosedDialog');
    createFakeEl('startMenu');
    createFakeEl('startBtn');
    createFakeEl('aboutModalBackdrop');
    createFakeEl('customModal');

    globalThis.document = {
      getElementById: (id) => domElements.get(id) || null
    };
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
    assert.equal(typeof MCAdminCore.escapeHtml, 'function');
    assert.equal(typeof MCAdminCore.apiFetch, 'function');
    assert.equal(typeof MCAdminCore.api, 'function');
    assert.equal(typeof MCAdminCore.fmtDate, 'function');
    assert.equal(typeof MCAdminCore.showActionToast, 'function');
    assert.equal(typeof MCAdminCore.showToast, 'function');
    assert.equal(typeof MCAdminCore.updateTrayClock, 'function');
    assert.equal(typeof MCAdminCore.minimizeAdminWindow, 'function');
    assert.equal(typeof MCAdminCore.restoreAdminWindow, 'function');
    assert.equal(typeof MCAdminCore.toggleAdminMinimize, 'function');
    assert.equal(typeof MCAdminCore.toggleStartMenu, 'function');
    assert.equal(typeof MCAdminCore.showAboutDialog, 'function');
    assert.equal(typeof MCAdminCore.closeAboutDialog, 'function');
    assert.equal(typeof MCAdminCore.openModal, 'function');
    assert.equal(typeof MCAdminCore.closeModal, 'function');
  });
});
