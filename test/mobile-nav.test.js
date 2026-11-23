import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOBILE_NAV_MAX_WIDTH, isMobileNavViewport, getNavStackKeys, pushNavStep,
  dropNavStep, clearNavSteps, initMobileHistoryNav
} from '../public/js/admin/core/mobile-history.js';

// Jediný fake `window` po celou dobu běhu: modul váže popstate listener jen jednou,
// takže zachycený listener musí přežít mezi testy. Stav se resetuje v beforeEach.
const fake = {
  width: 400,
  pushCalls: [],
  goCalls: [],
  listeners: {},
  addCalls: 0,
  window: null
};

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
      pushState: (...args) => { fake.pushCalls.push(args); },
      go: (n) => { fake.goCalls.push(n); }
    },
    addEventListener(type, fn) {
      fake.addCalls += 1;
      (fake.listeners[type] ||= []).push(fn);
    }
  };
}

function firePopstate() {
  for (const fn of fake.listeners.popstate || []) fn({ type: 'popstate' });
}

let originalWindow;
let hadWindow;

describe('Mobile navigace: History API stack (mobile-history.js, Issue #83)', () => {
  before(() => {
    hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    originalWindow = globalThis.window;
    fake.window = createFakeWindow();
    globalThis.window = fake.window;
    initMobileHistoryNav();
  });

  after(() => {
    clearNavSteps();
    if (hadWindow) globalThis.window = originalWindow;
    else delete globalThis.window;
  });

  beforeEach(() => {
    globalThis.window = fake.window;
    clearNavSteps();
    fake.width = 400;
    fake.pushCalls.length = 0;
    fake.goCalls.length = 0;
  });

  it('breakpoint je 900 px a isMobileNavViewport ho respektuje', () => {
    assert.equal(MOBILE_NAV_MAX_WIDTH, 900);
    fake.width = 900;
    assert.equal(isMobileNavViewport(), true);
    fake.width = 901;
    assert.equal(isMobileNavViewport(), false);
  });

  it('initMobileHistoryNav naváže popstate listener jen jednou', () => {
    initMobileHistoryNav();
    initMobileHistoryNav();
    assert.equal(fake.addCalls, 1);
    assert.equal(fake.listeners.popstate.length, 1);
  });

  it('mobil: pushNavStep přidá klíč a zavolá history.pushState právě jednou', () => {
    pushNavStep('modal:x', () => {});
    assert.deepEqual(getNavStackKeys(), ['modal:x']);
    assert.equal(fake.pushCalls.length, 1);
  });

  it('desktop: pushNavStep je no-op (žádný klíč, žádný pushState)', () => {
    fake.width = 1280;
    pushNavStep('modal:x', () => {});
    assert.deepEqual(getNavStackKeys(), []);
    assert.equal(fake.pushCalls.length, 0);
  });

  it('idempotence: dvojí pushNavStep se stejným klíčem přidá jeden záznam a jeden pushState', () => {
    pushNavStep('modal:x', () => {});
    pushNavStep('modal:x', () => {});
    assert.deepEqual(getNavStackKeys(), ['modal:x']);
    assert.equal(fake.pushCalls.length, 1);
  });

  it('LIFO: Back zavírá vrstvy v obráceném pořadí a stack skončí prázdný', () => {
    initMobileHistoryNav();
    const order = [];
    pushNavStep('win:kioskAdminWindow', () => order.push('win'));
    pushNavStep('kiosk:mobile-detail', () => order.push('detail'));
    pushNavStep('modal:fbImageModalBackdrop', () => order.push('modal'));
    assert.equal(fake.pushCalls.length, 3);

    firePopstate();
    firePopstate();
    firePopstate();

    assert.deepEqual(order, ['modal', 'detail', 'win']);
    assert.deepEqual(getNavStackKeys(), []);
  });

  it('prázdný stack: popstate nic nezavolá a nehodí výjimku', () => {
    let called = 0;
    pushNavStep('modal:x', () => { called += 1; });
    firePopstate();
    assert.equal(called, 1);
    assert.doesNotThrow(() => firePopstate());
    assert.doesNotThrow(() => firePopstate());
    assert.equal(called, 1);
    assert.deepEqual(getNavStackKeys(), []);
    assert.equal(fake.goCalls.length, 0);
  });

  it('dropNavStep prostředního klíče odstraní i vyšší vrstvy a zavolá history.go(-počet)', () => {
    pushNavStep('a', () => {});
    pushNavStep('b', () => {});
    pushNavStep('c', () => {});
    dropNavStep('b');
    assert.deepEqual(getNavStackKeys(), ['a']);
    assert.deepEqual(fake.goCalls, [-2]);
  });

  it('dropNavStep vrchního klíče volá history.go(-1)', () => {
    pushNavStep('a', () => {});
    pushNavStep('b', () => {});
    dropNavStep('b');
    assert.deepEqual(getNavStackKeys(), ['a']);
    assert.deepEqual(fake.goCalls, [-1]);
  });

  it('dropNavStep neexistujícího klíče je no-op', () => {
    pushNavStep('a', () => {});
    dropNavStep('neexistuje');
    assert.deepEqual(getNavStackKeys(), ['a']);
    assert.equal(fake.goCalls.length, 0);
  });

  it('žádné dvojí zavření: popstate vyvolané vlastním history.go nezavře spodní vrstvu', () => {
    let bottomClosed = 0;
    let midClosed = 0;
    let topClosed = 0;
    pushNavStep('bottom', () => { bottomClosed += 1; });
    pushNavStep('mid', () => { midClosed += 1; });
    pushNavStep('top', () => { topClosed += 1; });

    dropNavStep('mid'); // odstraní mid + top, history.go(-2)
    assert.deepEqual(fake.goCalls, [-2]);

    // history.go(-2) je JEDEN skok v historii, takže prohlížeč pošle právě
    // jeden popstate – ten nesmí zavřít nic dalšího.
    firePopstate();
    assert.equal(bottomClosed, 0);
    assert.equal(midClosed, 0);
    assert.equal(topClosed, 0);
    assert.deepEqual(getNavStackKeys(), ['bottom']);

    // Další (uživatelský) Back už zavírá spodní vrstvu normálně.
    firePopstate();
    assert.equal(bottomClosed, 1);
    assert.deepEqual(getNavStackKeys(), []);
  });

  it('výjimka v close callbacku nesestřelí popstate handler a stack se posune dál', () => {
    const order = [];
    const origError = console.error;
    console.error = () => {};
    try {
      pushNavStep('a', () => order.push('a'));
      pushNavStep('b', () => { throw new Error('boom'); });
      assert.doesNotThrow(() => firePopstate());
      assert.deepEqual(getNavStackKeys(), ['a']);
      firePopstate();
      assert.deepEqual(order, ['a']);
      assert.deepEqual(getNavStackKeys(), []);
    } finally {
      console.error = origError;
    }
  });

  it('clearNavSteps vyprázdní stack a nesahá na history', () => {
    pushNavStep('a', () => {});
    pushNavStep('b', () => {});
    const pushes = fake.pushCalls.length;
    clearNavSteps();
    assert.deepEqual(getNavStackKeys(), []);
    assert.equal(fake.goCalls.length, 0);
    assert.equal(fake.pushCalls.length, pushes);
  });

  it('clearNavSteps zruší i čekající self-pop, takže další Back zavře novou vrstvu', () => {
    pushNavStep('a', () => {});
    dropNavStep('a'); // pendingSelfPops = 1, event ale nedorazí
    clearNavSteps();
    let closed = 0;
    pushNavStep('b', () => { closed += 1; });
    firePopstate();
    assert.equal(closed, 1);
  });

  it('neplatné argumenty pushNavStep se ignorují', () => {
    pushNavStep('', () => {});
    pushNavStep('x', null);
    assert.deepEqual(getNavStackKeys(), []);
    assert.equal(fake.pushCalls.length, 0);
  });
});
