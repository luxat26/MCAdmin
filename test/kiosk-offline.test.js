import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  KIOSK_CARD_CACHE_KEY,
  kioskOfflineBannerText,
  loadKioskCardCache,
  renderKioskOfflineBannerHtml,
  saveKioskCardCache,
  registerKioskServiceWorker
} from '../public/js/kiosk-offline.js';
import { escapeHtml, kioskState, lookupParticipantByUid, renderParticipantCardHtml, resetKioskToWelcome } from '../public/js/kiosk.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    data
  };
}

test('saveKioskCardCache / loadKioskCardCache: jen poslední karta, UID bez ohledu na velikost písmen', () => {
  const storage = memoryStorage();
  const now = new Date(2027, 2, 26, 14, 5);
  assert.equal(saveKioskCardCache('MC-ABC', { first_name: 'Eva' }, { storage, now }), true);
  assert.deepEqual(loadKioskCardCache('mc-abc', { storage }), { uid: 'MC-ABC', card: { first_name: 'Eva' }, savedAt: now.toISOString() });
  assert.equal(loadKioskCardCache('MC-JINY', { storage }), null);

  saveKioskCardCache('MC-JINY', { first_name: 'Petr' }, { storage, now });
  assert.equal(loadKioskCardCache('MC-ABC', { storage }), null, 'ukládá se jen jedna karta');

  storage.setItem(KIOSK_CARD_CACHE_KEY, '{rozbité');
  assert.equal(loadKioskCardCache('MC-JINY', { storage }), null);
  assert.equal(saveKioskCardCache('', { a: 1 }, { storage }), false);
  assert.equal(loadKioskCardCache('MC-ABC', { storage: null }), null);
});

test('kioskOfflineBannerText: HH:MM dnes, s datem pro starší data', () => {
  const now = new Date(2027, 2, 26, 18, 0);
  assert.equal(kioskOfflineBannerText(new Date(2027, 2, 26, 14, 5).toISOString(), now), 'Offline – data k 14:05');
  assert.equal(kioskOfflineBannerText(new Date(2027, 2, 25, 9, 30).toISOString(), now), 'Offline – data k 25. 3. 9:30');
  assert.equal(kioskOfflineBannerText('nesmysl', now), 'Offline – uložená data');
  assert.equal(renderKioskOfflineBannerHtml(null, escapeHtml), '');
  assert.match(renderKioskOfflineBannerHtml(new Date().toISOString(), escapeHtml), /class="kiosk-offline-banner"[^>]*>📶 Offline – data k \d{1,2}:\d{2}</);
});

test('registerKioskServiceWorker: registruje /kiosk-sw.js se scope /kiosk, bez podpory nic nedělá', async () => {
  const calls = [];
  const nav = { serviceWorker: { register: async (...args) => { calls.push(args); } } };
  assert.equal(await registerKioskServiceWorker(nav), true);
  assert.deepEqual(calls, [['/kiosk-sw.js', { scope: '/kiosk' }]]);
  assert.equal(await registerKioskServiceWorker({}), false);
  assert.equal(await registerKioskServiceWorker({ serviceWorker: { register: async () => { throw new Error('x'); } } }), false);
});

test('lookupParticipantByUid: bez sítě ukáže uloženou kartu se štítkem jen na osobním odkazu', async (t) => {
  const storage = memoryStorage();
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevState = { ...kioskState };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
    globalThis.fetch = prevFetch;
    Object.assign(kioskState, prevState);
  });

  const card = { id: 1, seq_id: 7, first_name: 'Eva', last_name: 'Nová' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, card }) });
  assert.deepEqual(await lookupParticipantByUid('MC-EVA', { updateHistory: false, directPass: true }), card);
  assert.equal(kioskState.offlineSavedAt, null);
  assert.equal(loadKioskCardCache('MC-EVA', { storage })?.card.first_name, 'Eva');

  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await lookupParticipantByUid('MC-EVA', { updateHistory: false, directPass: true }), card);
  assert.ok(kioskState.offlineSavedAt, 'karta je označená jako offline');
  assert.match(renderParticipantCardHtml(card), /Offline – data k/);

  assert.equal(await lookupParticipantByUid('MC-EVA', { updateHistory: false, directPass: false }), null, 'sdílený terminál cache nepoužije');
  assert.equal(await lookupParticipantByUid('MC-EVA', { updateHistory: false, directPass: true, preview: true }), null, 'náhled z adminu cache nepoužije');
  assert.equal(await lookupParticipantByUid('MC-JINY', { updateHistory: false, directPass: true }), null, 'cizí UID nemá cache');

  storage.data.clear();
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, card }) });
  await lookupParticipantByUid('MC-EVA', { updateHistory: false, directPass: false });
  assert.equal(storage.data.size, 0, 'terminál nic neukládá');
  await lookupParticipantByUid('MC-EVA', { updateHistory: false, directPass: true, preview: true });
  assert.equal(storage.data.size, 0, 'náhled nic neukládá');
});

test('GET /kiosk-sw.js: Service Worker se servíruje jako JavaScript', async () => {
  const res = await fetch(`${BASE}/kiosk-sw.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /javascript/);
});

/** Runs public/kiosk-sw.js in a sandbox with a fake network and Cache Storage. */
function loadServiceWorker() {
  const store = new Map();
  const cache = {
    put: async (key, res) => { store.set(typeof key === 'string' ? key : key.url, res); },
    add: async (key) => { store.set(key, 'precached'); },
  };
  const listeners = {};
  const net = { online: true, calls: [] };
  const sandbox = {
    self: { location: { origin: 'https://mc.test' }, addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: () => {}, clients: { claim: async () => {} } },
    caches: {
      open: async () => cache,
      keys: async () => [],
      match: async (key) => store.get(typeof key === 'string' ? key : key.url),
    },
    fetch: async (req) => {
      net.calls.push(req.url);
      if (!net.online) throw new TypeError('Failed to fetch');
      if (net.status >= 500) return { ok: false, status: net.status };
      return { ok: true, body: `live ${req.url}`, clone() { return { body: this.body }; } };
    },
    Response: { error: () => 'network-error' },
    URL,
  };
  vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'kiosk-sw.js'), 'utf8'), sandbox);
  const dispatch = (url, mode = 'cors', method = 'GET') => {
    let responded = null;
    listeners.fetch({ request: { url: `https://mc.test${url}`, mode, method }, respondWith: (p) => { responded = p; } });
    return responded;
  };
  const install = () => new Promise((resolve) => { listeners.install({ waitUntil: (p) => p.then(resolve) }); });
  return { dispatch, store, net, install };
}

test('kiosk-sw.js: network-first pro /kiosk, /js a /css; /api a cizí stránky nechává být', async () => {
  const { dispatch, store, net } = loadServiceWorker();

  assert.equal(dispatch('/api/kiosk/lookup?uid=X'), null, 'API se nezachytává');
  assert.equal(dispatch('/api/kiosk/card-events?uid=X'), null, 'SSE se nezachytává');
  assert.equal(dispatch('/', 'navigate'), null, 'admin se nezachytává');
  assert.equal(dispatch('/js/kiosk.js?v=11', 'cors', 'POST'), null);

  assert.equal((await dispatch('/kiosk?uid=MC-1', 'navigate')).body, 'live https://mc.test/kiosk?uid=MC-1');
  assert.equal((await dispatch('/js/kiosk.js?v=11')).body, 'live https://mc.test/js/kiosk.js?v=11');
  await new Promise((r) => setImmediate(r));
  assert.ok(store.has('/kiosk'), 'stránka se ukládá bez ?uid');
  assert.ok(store.has('https://mc.test/js/kiosk.js?v=11'));

  net.online = false;
  assert.equal((await dispatch('/kiosk?uid=JINY', 'navigate')).body, 'live https://mc.test/kiosk?uid=MC-1', 'offline: stránka z cache');
  assert.equal((await dispatch('/js/kiosk.js?v=11')).body, 'live https://mc.test/js/kiosk.js?v=11');
  assert.equal(await dispatch('/css/neni.css'), 'network-error');
});

test('#373 kiosk-sw.js: po instalaci je v cache celá karta a při HTTP 503 se použije uložená kopie', async () => {
  const { dispatch, store, net, install } = loadServiceWorker();
  await install();

  // Seznam ve Service Workeru musí odpovídat tomu, co kiosk.html opravdu načítá.
  const root = path.join(process.cwd(), 'public');
  const html = fs.readFileSync(path.join(root, 'kiosk.html'), 'utf8');
  const expected = new Set(['/kiosk', ...[...html.matchAll(/(?:href|src)="(\/(?:css|js)\/[^"]+)"/g)].map((m) => m[1])]);
  const visit = (url) => {
    const file = url.split('?')[0];
    for (const [, spec] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) {
      const next = path.posix.join(path.posix.dirname(file), spec);
      if ([...expected].some((u) => u.split('?')[0] === next)) continue;
      expected.add(next);
      visit(next);
    }
  };
  [...expected].filter((u) => u.startsWith('/js/')).forEach(visit);
  assert.deepEqual([...store.keys()].sort(), [...expected].sort());

  store.set('https://mc.test/css/kiosk.css?v=12', 'uložené styly');
  net.status = 503;
  assert.equal(await dispatch('/kiosk?uid=X', 'navigate'), 'precached');
  assert.equal(await dispatch('/css/kiosk.css?v=12'), 'uložené styly');
  assert.equal((await dispatch('/js/neznamy.js')).status, 503, 'bez kopie projde původní chyba');
});

test('#396 lookupParticipantByUid: JSON 5xx použije uloženou osobní kartu, 404 ne; reset zahodí běžící dotaz', async (t) => {
  const storage = memoryStorage();
  const prev = { storage: globalThis.localStorage, fetch: globalThis.fetch, state: { ...kioskState } };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'localStorage', { value: prev.storage, configurable: true, writable: true });
    globalThis.fetch = prev.fetch;
    Object.assign(kioskState, prev.state);
  });
  saveKioskCardCache('MC-EVA', { first_name: 'Eva' }, { storage });
  const direct = { updateHistory: false, directPass: true };

  globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'Chyba serveru.' }) });
  assert.deepEqual(await lookupParticipantByUid('MC-EVA', direct), { first_name: 'Eva' });
  assert.ok(kioskState.offlineSavedAt);
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ error: 'Nenalezeno.' }) });
  assert.equal(await lookupParticipantByUid('MC-EVA', direct), null);

  let respond;
  let signal;
  globalThis.fetch = (_url, opts) => { signal = opts.signal; return new Promise((resolve) => { respond = resolve; }); };
  const slow = lookupParticipantByUid('MC-POMALA', { updateHistory: false });
  resetKioskToWelcome();
  assert.equal(signal.aborted, true);
  respond({ ok: true, status: 200, json: async () => ({ card: { first_name: 'Pozdě' } }) });
  assert.equal(await slow, null);
  assert.equal(kioskState.currentCard, null);
});
