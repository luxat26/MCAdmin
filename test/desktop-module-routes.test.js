import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const fake = {
  elements: {},
  replaceCalls: [],
  location: { pathname: '/', search: '', href: 'http://localhost:3000/' },
  historyState: null
};

function resetFake(pathname = '/', search = '', state = null) {
  fake.elements = {};
  fake.replaceCalls = [];
  fake.location.pathname = pathname;
  fake.location.search = search;
  fake.location.href = `http://localhost:3000${pathname}${search}`;
  fake.historyState = state;
}

function setElDisplay(id, display, zIndex) {
  if (!fake.elements[id]) {
    fake.elements[id] = { id, style: { display: 'none' }, classList: { contains: () => false } };
  }
  fake.elements[id].style.display = display;
  if (zIndex !== undefined) fake.elements[id].style.zIndex = String(zIndex);
  return fake.elements[id];
}

function createFakeWindow() {
  return {
    innerWidth: 1280,
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    location: fake.location,
    history: {
      get state() {
        return fake.historyState;
      },
      replaceState(state, _title, url) {
        fake.replaceCalls.push([state, _title, url]);
        fake.historyState = state;
        const parsed = new URL(url, 'http://localhost:3000');
        fake.location.pathname = parsed.pathname;
        fake.location.search = parsed.search;
        fake.location.href = `http://localhost:3000${parsed.pathname}${parsed.search}`;
      }
    }
  };
}

function createFakeDocument() {
  return {
    activeElement: null,
    getElementById(id) {
      return fake.elements[id] || null;
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
}

let wm;
let studioShell;
let hadWindow;
let hadDocument;
let originalWindow;
let originalDocument;

describe('Issue #167 – Desktop modulové routy a URL synchronizace', () => {
  before(async () => {
    hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
    originalWindow = globalThis.window;
    originalDocument = globalThis.document;
    globalThis.window = createFakeWindow();
    delete globalThis.document;
    wm = await import('../public/js/admin/core/window-manager.js');
    studioShell = await import('../public/js/form/studio-shell.js');
    globalThis.document = createFakeDocument();
  });

  after(() => {
    wm.setModuleUrlSyncEnabled(false);
    if (hadWindow) globalThis.window = originalWindow;
    else delete globalThis.window;
    if (hadDocument) globalThis.document = originalDocument;
    else delete globalThis.document;
  });

  beforeEach(() => {
    wm.setModuleUrlSyncEnabled(false);
    resetFake('/', '', null);
  });

  it('resolveModuleFromLocation mapuje všech 5 modulových cest včetně koncových lomítek', () => {
    assert.equal(wm.resolveModuleFromLocation('/admin', ''), 'admin');
    assert.equal(wm.resolveModuleFromLocation('/admin/', ''), 'admin');
    assert.equal(wm.resolveModuleFromLocation('/databases', ''), 'databases');
    assert.equal(wm.resolveModuleFromLocation('/databases/', ''), 'databases');
    assert.equal(wm.resolveModuleFromLocation('/catalogs', ''), 'catalogs');
    assert.equal(wm.resolveModuleFromLocation('/catalogs/', ''), 'catalogs');
    assert.equal(wm.resolveModuleFromLocation('/nfc-kiosk', ''), 'nfc-kiosk');
    assert.equal(wm.resolveModuleFromLocation('/nfc-kiosk/', ''), 'nfc-kiosk');
    assert.equal(wm.resolveModuleFromLocation('/service', ''), 'service');
    assert.equal(wm.resolveModuleFromLocation('/service/', ''), 'service');
    assert.equal(wm.resolveModuleFromLocation('/', ''), null);
    assert.equal(wm.resolveModuleFromLocation('', ''), null);
    assert.equal(wm.resolveModuleFromLocation('/studio', ''), null);
  });

  it('resolveModuleFromLocation podporuje zpětně kompatibilní ?open= na /', () => {
    assert.equal(wm.resolveModuleFromLocation('/', '?open=admin'), 'admin');
    assert.equal(wm.resolveModuleFromLocation('/', '?open=databases'), 'databases');
    assert.equal(wm.resolveModuleFromLocation('/', '?open=catalogs'), 'catalogs');
    assert.equal(wm.resolveModuleFromLocation('/', '?open=service&tab=users'), 'service');
    assert.equal(wm.resolveModuleFromLocation('/', '?open=kiosk'), 'nfc-kiosk');
    assert.equal(wm.resolveModuleFromLocation('/', '?open=nfc-kiosk'), 'nfc-kiosk');
    assert.equal(wm.resolveModuleFromLocation('/', '?open=unknown'), null);
    assert.equal(wm.resolveModuleFromLocation('/studio', '?open=admin'), null);
  });

  it('computeActiveDesktopPath určí správnou cestu pro všech 5 modulů i Home plochu', () => {
    assert.equal(wm.computeActiveDesktopPath(), '/');

    setElDisplay('adminWindow', 'flex', 101);
    assert.equal(wm.computeActiveDesktopPath(), '/admin');

    setElDisplay('serviceWindow', 'flex', 102);
    assert.equal(wm.computeActiveDesktopPath(), '/service');

    setElDisplay('formsManagerModalBackdrop', 'flex');
    assert.equal(wm.computeActiveDesktopPath(), '/databases');

    // Přechod z Databází do modálu Nový formulář drží /databases
    setElDisplay('formsManagerModalBackdrop', 'none');
    setElDisplay('createFormModalBackdrop', 'flex');
    assert.equal(wm.computeActiveDesktopPath(), '/databases');

    setElDisplay('kioskAdminModalBackdrop', 'flex');
    assert.equal(wm.computeActiveDesktopPath(), '/nfc-kiosk');

    setElDisplay('catalogsModalBackdrop', 'flex');
    assert.equal(wm.computeActiveDesktopPath(), '/catalogs');

    setElDisplay('catalogsModalBackdrop', 'none');
    setElDisplay('workshopPlannerBackdrop', 'flex');
    assert.equal(wm.computeActiveDesktopPath(), '/catalogs');
    setElDisplay('workshopPlannerBackdrop', 'none');

    // Login obrazovka má nejvyšší prioritu -> '/'
    setElDisplay('loginScreen', 'flex');
    assert.equal(wm.computeActiveDesktopPath(), '/');
  });

  it('computeActiveDesktopPath řeší zIndex souběh #adminWindow a #serviceWindow', () => {
    setElDisplay('adminWindow', 'flex', 80);
    setElDisplay('serviceWindow', 'flex', 70);
    assert.equal(wm.computeActiveDesktopPath(), '/admin');

    wm.setModuleUrlSyncEnabled(true);
    wm.bringToFront('serviceWindow');
    assert.equal(wm.computeActiveDesktopPath(), '/service');
    assert.equal(fake.location.pathname, '/service');

    wm.bringToFront('adminWindow');
    assert.equal(wm.computeActiveDesktopPath(), '/admin');
    assert.equal(fake.location.pathname, '/admin');
  });

  it('syncDesktopModuleUrl zachovává history.state a synchronizuje URL jen když je povolen a na desktop cestě', () => {
    const mobileState = { mcNavSession: 'mcnav-test', mcNavDepth: 2 };
    resetFake('/', '?open=admin', mobileState);
    setElDisplay('adminWindow', 'flex', 101);

    // Výchozí stav je vypnuto -> nic nemění
    wm.syncDesktopModuleUrl();
    assert.equal(fake.replaceCalls.length, 0);

    // Zapnuto -> přepíše /?open=admin na /admin a zachová history.state
    wm.setModuleUrlSyncEnabled(true);
    wm.syncDesktopModuleUrl();
    assert.equal(fake.replaceCalls.length, 1);
    assert.deepEqual(fake.replaceCalls[0][0], mobileState);
    assert.equal(fake.replaceCalls[0][2], '/admin');
    assert.equal(fake.location.pathname, '/admin');
    assert.equal(fake.location.search, '');

    // Opakované volání bez změny cesty ani query je no-op
    wm.syncDesktopModuleUrl();
    assert.equal(fake.replaceCalls.length, 1);

    // Mimo desktopové cesty (např. /studio) se URL nepřepisuje
    resetFake('/studio', '?form=hlavni-2026', mobileState);
    wm.syncDesktopModuleUrl();
    assert.equal(fake.replaceCalls.length, 0);
  });

  it('showDesktop zavře všechny modulové modály včetně katalogů a vrátí URL na /', () => {
    resetFake('/catalogs', '', { custom: 1 });
    wm.setModuleUrlSyncEnabled(true);
    setElDisplay('adminWindow', 'flex', 101);
    setElDisplay('serviceWindow', 'flex', 102);
    setElDisplay('catalogsModalBackdrop', 'flex');
    setElDisplay('printCenterBackdrop', 'flex');
    setElDisplay('catalogDialogBackdrop', 'flex');
    setElDisplay('kioskAdminModalBackdrop', 'flex');
    setElDisplay('formsManagerModalBackdrop', 'flex');

    wm.showDesktop();

    for (const id of [
      'adminWindow',
      'serviceWindow',
      'catalogsModalBackdrop',
      'printCenterBackdrop',
      'catalogDialogBackdrop',
      'kioskAdminModalBackdrop',
      'formsManagerModalBackdrop'
    ]) {
      assert.equal(fake.elements[id].style.display, 'none', `${id} musí být skrytý`);
    }
    assert.equal(fake.location.pathname, '/');
    assert.deepEqual(fake.historyState, { custom: 1 });
  });

  it('closeApp() ve studio-shell.js přesměruje na /', () => {
    resetFake('/studio', '?form=hlavni-2026');
    studioShell.closeApp();
    assert.equal(fake.location.href, '/');
  });

  it('statická kontrola desktop odkazů v admin.html a index.html', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const adminHtml = fs.readFileSync(path.join(root, 'public', 'admin.html'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

    assert.ok(adminHtml.includes('href="/studio" class="desktop-icon" id="desktopIconReg"'), 'admin.html #desktopIconReg musí směřovat na /studio');
    assert.ok(indexHtml.includes('href="/admin" class="desktop-icon" id="studioDesktopIconAdmin"'), 'index.html #studioDesktopIconAdmin musí směřovat na /admin');
    assert.ok(indexHtml.includes('href="/nfc-kiosk" class="desktop-icon" id="studioDesktopIconKiosk"'), 'index.html #studioDesktopIconKiosk musí směřovat na /nfc-kiosk');
    assert.ok(indexHtml.includes('href="/service" class="desktop-icon" id="studioDesktopIconService"'), 'index.html #studioDesktopIconService musí směřovat na /service');
  });
});
