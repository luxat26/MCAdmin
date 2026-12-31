import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Issue #83 – mobilní navigace Zpět přes History API.
 *
 * Testy jezdí nad falešným `window`/`document`, protože repo nemá jsdom a
 * `mobile-history.js` i `window-manager.js` sahají na globály až uvnitř funkcí.
 * Falešná historie modeluje skutečné chování prohlížeče: `pushState` přidá
 * záznam a zahodí dopředné záznamy, a jeden `go(-n)` je JEDEN přechod, který
 * vyvolá právě JEDEN `popstate` se stavem záznamu, na kterém jsme přistáli.
 */

const fake = {
  width: 400,
  entries: [{ state: null }],
  index: 0,
  pushCalls: [],
  goCalls: [],
  pendingGo: null,
  listeners: {},
  addCalls: 0,
  elements: {}
};

function resetFake() {
  fake.width = 400;
  fake.entries = [{ state: null }];
  fake.index = 0;
  fake.pushCalls = [];
  fake.goCalls = [];
  fake.pendingGo = null;
  fake.elements = {};
}

function createFakeWindow() {
  return {
    get innerWidth() { return fake.width; },
    matchMedia(query) {
      const m = /max-width:\s*(\d+)px/.exec(query);
      const max = m ? Number(m[1]) : 0;
      return { matches: fake.width <= max, media: query };
    },
    location: { href: 'http://localhost:3000/admin' },
    history: {
      get state() { return fake.entries[fake.index].state; },
      pushState: (state, _title, url) => {
        fake.pushCalls.push([state, _title, url]);
        fake.entries.splice(fake.index + 1);
        fake.entries.push({ state });
        fake.index = fake.entries.length - 1;
      },
      go: (n) => {
        fake.goCalls.push(n);
        fake.pendingGo = n;
      }
    },
    addEventListener(type, fn) {
      fake.addCalls += 1;
      (fake.listeners[type] ||= []).push(fn);
    }
  };
}

/** Falešný `document`, který stačí pro `openModal`/`closeModal` z window-manageru. */
function createFakeDocument() {
  return {
    getElementById(id) {
      if (!fake.elements[id]) fake.elements[id] = { id, style: { display: 'none' }, classList: { add() {}, remove() {} } };
      return fake.elements[id];
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
}

/** Přesune index v historii a pošle jeden `popstate` se stavem cílového záznamu. */
function travel(delta) {
  const target = Math.max(0, Math.min(fake.entries.length - 1, fake.index + delta));
  fake.index = target;
  const state = fake.entries[target].state;
  for (const fn of fake.listeners.popstate || []) fn({ type: 'popstate', state });
}

/** Systémové tlačítko Zpět / gesto návratu. */
const pressBack = () => travel(-1);

/** Systémové tlačítko Vpřed. */
const pressForward = () => travel(1);

/** Dokončí přechod, který si modul vyžádal přes `history.go()` – jediný popstate. */
function flushGo() {
  assert.notEqual(fake.pendingGo, null, 'očekáván čekající history.go()');
  const delta = fake.pendingGo;
  fake.pendingGo = null;
  travel(delta);
}

let mod;
let wm;
let originalWindow;
let originalDocument;
let hadWindow;
let hadDocument;

describe('Mobilní navigace Zpět: History API stack (Issue #83)', () => {
  before(async () => {
    hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
    originalWindow = globalThis.window;
    originalDocument = globalThis.document;
    globalThis.window = createFakeWindow();
    // `document` se doplní až PO importu: window-manager.js si při načtení s
    // dostupným `document` nastartuje 1s interval hodin v liště, který by
    // testovacímu procesu zabránil skončit.
    delete globalThis.document;
    mod = await import('../public/js/admin/core/mobile-history.js');
    wm = await import('../public/js/admin/core/window-manager.js');
    globalThis.document = createFakeDocument();
    mod.initMobileHistoryNav();
  });

  after(() => {
    mod.clearNavSteps();
    if (hadWindow) globalThis.window = originalWindow; else delete globalThis.window;
    if (hadDocument) globalThis.document = originalDocument; else delete globalThis.document;
  });

  beforeEach(() => {
    mod.clearNavSteps();
    resetFake();
  });

  // ---------------------------------------------------------------- základy ----

  it('breakpoint je 900px a isMobileNavViewport respektuje matchMedia', () => {
    assert.equal(mod.MOBILE_NAV_MAX_WIDTH, 900);
    fake.width = 900;
    assert.equal(mod.isMobileNavViewport(), true);
    fake.width = 901;
    assert.equal(mod.isMobileNavViewport(), false);
  });

  it('popstate listener se naváže jen jednou, i při opakovaném initu', () => {
    const before = fake.addCalls;
    mod.initMobileHistoryNav();
    mod.initMobileHistoryNav();
    assert.equal(fake.addCalls, before);
  });

  it('na mobilu pushNavStep přidá vrstvu a právě jeden záznam v historii', () => {
    mod.pushNavStep('modal:x', () => {});
    assert.deepEqual(mod.getNavStackKeys(), ['modal:x']);
    assert.equal(fake.pushCalls.length, 1);
    assert.equal(fake.pushCalls[0][0].mcNavDepth, 1);
    assert.match(String(fake.pushCalls[0][0].mcNavSession), /^mcnav-/);
  });

  it('na desktopu je pushNavStep no-op a nevznikne žádný záznam v historii', () => {
    fake.width = 1280;
    mod.pushNavStep('modal:x', () => {});
    mod.pushNavStep('win:y', () => {});
    assert.deepEqual(mod.getNavStackKeys(), []);
    assert.equal(fake.pushCalls.length, 0);
    assert.equal(fake.goCalls.length, 0);
  });

  it('dvojí push se stejným klíčem přidá vrstvu i záznam jen jednou', () => {
    mod.pushNavStep('modal:x', () => {});
    mod.pushNavStep('modal:x', () => {});
    assert.deepEqual(mod.getNavStackKeys(), ['modal:x']);
    assert.equal(fake.pushCalls.length, 1);
  });

  it('neplatné argumenty se ignorují', () => {
    mod.pushNavStep('', () => {});
    mod.pushNavStep('modal:x', null);
    assert.deepEqual(mod.getNavStackKeys(), []);
    assert.equal(fake.pushCalls.length, 0);
  });

  it('clearNavSteps vyprázdní stack a nesáhne na historii', () => {
    mod.pushNavStep('a', () => {});
    mod.clearNavSteps();
    assert.deepEqual(mod.getNavStackKeys(), []);
    assert.equal(fake.goCalls.length, 0);
  });

  // ------------------------------------------------------- zavírání přes Back ----

  it('Zpět zavírá vrstvy v obráceném pořadí, vždy jen jednu na stisk', () => {
    const closed = [];
    mod.pushNavStep('win:kioskAdminWindow', () => closed.push('win'));
    mod.pushNavStep('kiosk:mobile-detail', () => closed.push('detail'));
    mod.pushNavStep('modal:fbImageModalBackdrop', () => closed.push('modal'));

    pressBack();
    assert.deepEqual(closed, ['modal']);
    pressBack();
    assert.deepEqual(closed, ['modal', 'detail']);
    pressBack();
    assert.deepEqual(closed, ['modal', 'detail', 'win']);
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('Zpět nad prázdným stackem nic nezavře (Back z plochy opustí /admin)', () => {
    assert.doesNotThrow(() => pressBack());
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('výjimka v close callbacku neshodí handler a vrstva se stejně odebere', () => {
    const origError = console.error;
    console.error = () => {};
    try {
      mod.pushNavStep('bad', () => { throw new Error('boom'); });
      assert.doesNotThrow(() => pressBack());
      assert.deepEqual(mod.getNavStackKeys(), []);
    } finally {
      console.error = origError;
    }
  });

  it('přechod, který přeskočí víc záznamů, zavře všechny vrstvy nad cílem', () => {
    const closed = [];
    mod.pushNavStep('a', () => closed.push('a'));
    mod.pushNavStep('b', () => closed.push('b'));
    mod.pushNavStep('c', () => closed.push('c'));
    travel(-2); // jeden přechod přes dva záznamy = jeden popstate
    assert.deepEqual(closed, ['c', 'b']);
    assert.deepEqual(mod.getNavStackKeys(), ['a']);
  });

  it('Vpřed nezavře nic (cílová hloubka je vyšší než stack)', () => {
    const closed = [];
    mod.pushNavStep('a', () => closed.push('a'));
    pressBack();
    assert.deepEqual(closed, ['a']);
    pressForward();
    assert.deepEqual(closed, ['a']);
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  // --------------------------------------------------- zavření z UI (dropNavStep) ----

  it('dropNavStep odstraní i vrstvy nad sebou a vrátí historii o odpovídající počet', () => {
    mod.pushNavStep('bottom', () => {});
    mod.pushNavStep('mid', () => {});
    mod.pushNavStep('top', () => {});
    mod.dropNavStep('mid');
    assert.deepEqual(mod.getNavStackKeys(), ['bottom']);
    assert.deepEqual(fake.goCalls, [-2]);
  });

  it('dropNavStep neexistujícího klíče je no-op', () => {
    mod.pushNavStep('a', () => {});
    mod.dropNavStep('neexistuje');
    assert.deepEqual(mod.getNavStackKeys(), ['a']);
    assert.equal(fake.goCalls.length, 0);
  });

  it('zavření z UI nepohltí další skutečný Zpět ani nezavře vrstvu pod sebou', () => {
    const closed = [];
    mod.pushNavStep('bottom', () => closed.push('bottom'));
    mod.pushNavStep('mid', () => closed.push('mid'));
    mod.pushNavStep('top', () => closed.push('top'));

    mod.dropNavStep('mid');
    flushGo(); // jediný popstate z history.go(-2)
    assert.deepEqual(closed, [], 'vlastní přechod nesmí zavřít nic dalšího');
    assert.deepEqual(mod.getNavStackKeys(), ['bottom']);

    pressBack(); // skutečný Zpět od uživatele
    assert.deepEqual(closed, ['bottom']);
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('whenNavSettled počká na dokončení history.go(), takže nově otevřená vrstva zůstane (#411)', async () => {
    const closed = [];
    await mod.whenNavSettled(); // nic se nevrací, nečeká
    mod.pushNavStep('modal', () => closed.push('modal'));
    mod.dropNavStep('modal');
    setTimeout(flushGo, 20);
    await mod.whenNavSettled();
    assert.equal(fake.pendingGo, null);
    mod.pushNavStep('tab', () => closed.push('tab'));
    assert.deepEqual(closed, []);
    pressBack();
    assert.deepEqual(closed, ['tab']);
  });

  it('přepnutí modalu ve stejném kroku nový modal nezavře a jedno Zpět ho pak zavře (#403)', () => {
    wm.openModal('formsManagerModalBackdrop');
    wm.closeModal('formsManagerModalBackdrop');
    wm.openModal('createFormModalBackdrop');
    flushGo();
    assert.equal(fake.elements.createFormModalBackdrop.style.display, 'flex');
    assert.equal(fake.index, 1, 'nový modal má právě jeden záznam historie');
    assert.equal(fake.entries[1].state.mcNavDepth, 1);
    pressBack();
    assert.equal(fake.elements.createFormModalBackdrop.style.display, 'none');
    assert.equal(fake.index, 0);
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('dvě zavření po sobě se vrátí postupně a nic navíc nezavřou (#403)', () => {
    const closed = [];
    for (const key of ['a', 'b', 'c']) mod.pushNavStep(key, () => closed.push(key));
    mod.dropNavStep('c');
    mod.dropNavStep('b');
    assert.deepEqual(fake.goCalls, [-1], 'další skok až po dokončení prvního');
    mod.pushNavStep('d', () => closed.push('d'));
    flushGo();
    flushGo();
    assert.deepEqual(closed, []);
    assert.equal(fake.index, 2);
    pressBack();
    pressBack();
    assert.deepEqual(closed, ['d', 'a']);
  });

  it('hloubka z jiného načtení stránky se ignoruje (po reloadu nevznikne mrtvý Zpět)', () => {
    const closed = [];
    mod.pushNavStep('a', () => closed.push('a'));
    // Záznam po reloadu: naše hloubka, ale cizí session – musí se číst jako 0.
    for (const fn of fake.listeners.popstate || []) {
      fn({ type: 'popstate', state: { mcNavSession: 'mcnav-stary-load', mcNavDepth: 4 } });
    }
    assert.deepEqual(closed, ['a'], 'první Zpět musí vrstvu zavřít, ne být mrtvý');
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('stack se po rozladěné historii sám srovná podle hloubky', () => {
    const closed = [];
    mod.pushNavStep('a', () => closed.push('a'));
    mod.pushNavStep('b', () => closed.push('b'));
    // Simulace reloadu/rozladění: historie je na začátku, stack si drží vrstvy.
    fake.index = 0;
    for (const fn of fake.listeners.popstate || []) fn({ type: 'popstate', state: null });
    assert.deepEqual(closed, ['b', 'a'], 'srovnání na hloubku 0 zavře vše');
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  // ------------------------------------------- integrace s window-managerem ----

  it('openModal registruje vrstvu a Zpět ji zavře (bez dvojího zpracování)', () => {
    wm.openModal('formModalBackdrop');
    assert.deepEqual(mod.getNavStackKeys(), ['modal:formModalBackdrop']);
    assert.equal(fake.elements.formModalBackdrop.style.display, 'flex');

    pressBack();
    assert.equal(fake.elements.formModalBackdrop.style.display, 'none');
    assert.deepEqual(mod.getNavStackKeys(), []);
    // Zavření přes Back nesmí vyvolat vlastní history.go() a ukradnout další Zpět.
    assert.equal(fake.goCalls.length, 0);
  });

  it('closeModal z UI vrstvu odregistruje a vrátí jeden krok historie', () => {
    wm.openModal('colModalBackdrop');
    wm.closeModal('colModalBackdrop');
    assert.deepEqual(mod.getNavStackKeys(), []);
    assert.deepEqual(fake.goCalls, [-1]);
    flushGo();
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('okno a modal nad ním: Zpět zavře nejdřív modal, pak okno', () => {
    wm.openWin('formsManagerWindow');
    wm.openModal('createFormModalBackdrop');
    assert.deepEqual(mod.getNavStackKeys(), ['win:formsManagerWindow', 'modal:createFormModalBackdrop']);

    pressBack();
    assert.equal(fake.elements.createFormModalBackdrop.style.display, 'none');
    assert.equal(fake.elements.formsManagerWindow.style.display, 'flex', 'okno pod modalem musí zůstat otevřené');

    pressBack();
    assert.equal(fake.elements.formsManagerWindow.style.display, 'none');
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('kiosek a dialog režimu nad ním: Zpět zavírá odshora (scénář z AC)', () => {
    wm.openModal('kioskAdminModalBackdrop');
    wm.openModal('kioskCreateModeBackdrop');
    assert.deepEqual(mod.getNavStackKeys(), ['modal:kioskAdminModalBackdrop', 'modal:kioskCreateModeBackdrop']);

    pressBack();
    assert.equal(fake.elements.kioskCreateModeBackdrop.style.display, 'none');
    assert.equal(fake.elements.kioskAdminModalBackdrop.style.display, 'flex', 'kiosek pod dialogem musí zůstat otevřený');

    pressBack();
    assert.equal(fake.elements.kioskAdminModalBackdrop.style.display, 'none');
    assert.deepEqual(mod.getNavStackKeys(), []);
  });

  it('na desktopu openModal/closeModal nevytvoří žádný záznam v historii', () => {
    fake.width = 1280;
    wm.openModal('saveViewModalBackdrop');
    wm.openWin('kioskAdminWindow');
    assert.deepEqual(mod.getNavStackKeys(), []);
    assert.equal(fake.pushCalls.length, 0);
    wm.closeModal('saveViewModalBackdrop');
    wm.closeWin('kioskAdminWindow');
    assert.equal(fake.goCalls.length, 0);
  });
});
