import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { lookupParticipantByUid, resetKioskToWelcome, stopKioskCountdown } from '../public/js/kiosk.js';
import { STAFF_MODE_STORAGE_KEY, disableKioskStaffMode, initKioskStaffSupport } from '../public/js/kiosk-staff.js';

// Issue #395: /kiosk on small screens, window title from the edition, a single "ready" dot.

const html = fs.readFileSync('public/kiosk.html', 'utf8');
const css = fs.readFileSync('public/css/kiosk.css', 'utf8');
const mediaBlock = (query) => css.match(new RegExp(`@media \\(${query}\\) \\{\\n([\\s\\S]*?)\\n\\}`))?.[1] || '';

/** Runs `run(titleText)` on a fake /kiosk page; `api` maps a URL part to the JSON body. */
async function withPage(api, savedMode, run) {
  const saved = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, { style: {}, innerHTML: '', textContent: '', classList: { add() {}, remove() {}, contains: () => false }, setAttribute() {} });
    return els.get(id);
  };
  try {
    globalThis.document = { getElementById: el };
    globalThis.window = { location: { search: '' }, history: { replaceState() {} }, addEventListener() {}, __kioskStaffInterceptUid: saved.window?.__kioskStaffInterceptUid };
    globalThis.localStorage = { getItem: (k) => (k === STAFF_MODE_STORAGE_KEY ? savedMode : null), setItem() {}, removeItem() {} };
    globalThis.fetch = async (url) => {
      const key = Object.keys(api).find((k) => String(url).includes(k));
      return new Response(JSON.stringify(key ? api[key] : { error: 'x' }), { status: key ? 200 : 404 });
    };
    await run(() => el('kioskWindowTitle').textContent);
  } finally {
    disableKioskStaffMode();
    resetKioskToWelcome();
    stopKioskCountdown();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
}

test('Kiosek #395 – hlavička ukazuje název ročníku z karty, po zavření, chybě a u karty bez názvu výchozí', async () => {
  const card = { id: 1, first_name: 'Eva', form_title: 'Mission Camp 2027' };
  const api = { 'lookup?uid=A': { card }, 'lookup?uid=B': { card: { id: 2 } }, 'kiosk/guest': { card: { is_guest: true, form_title: 'Mission Camp 2028' } } };
  await withPage(api, '', async (title) => {
    await lookupParticipantByUid('A');
    assert.equal(title(), 'Mission Camp 2027');
    resetKioskToWelcome();
    assert.equal(title(), 'Mission Camp');
    await lookupParticipantByUid('GUEST');
    assert.equal(title(), 'Mission Camp 2028');
    await lookupParticipantByUid('B');
    assert.equal(title(), 'Mission Camp');
    await lookupParticipantByUid('A');
    await lookupParticipantByUid('NOPE');
    assert.equal(title(), 'Mission Camp', 'chyba nesmí nechat název předchozí karty');
  });
  assert.match(html, /id="kioskWindowTitle">Mission Camp</);
  assert.doesNotMatch(html, /Mission Camp 20\d\d/);
});

test('Kiosek #395 – výsledek skenu obsluhy nenechá v hlavičce název předchozí karty', async () => {
  const api = {
    '/api/me': { user: { status: 'active', permissions: { canEditKiosk: true } } },
    '/scan': { status: 'ok', fullName: 'Eva', message: 'OK' },
    '/api/admin/kiosk/modes': { modes: [{ slug: 'checkin', name: 'Dorazil' }] },
    lookup: { card: { id: 1, form_title: 'Mission Camp 2027' } }
  };
  await withPage(api, 'checkin', async (title) => {
    await lookupParticipantByUid('A', { skipStaff: true, fromStaff: true });
    assert.equal(title(), 'Mission Camp 2027');
    globalThis.window.location.search = '?uid=B';
    await initKioskStaffSupport();
    assert.equal(title(), 'Mission Camp');
  });
});

test('Kiosek #395 – u „Připraveno“ je jen CSS tečka, ne i emoji', () => {
  assert.match(html, /id="kioskReaderDot"/);
  assert.match(html, /id="kioskReaderStatusBadge" class="kiosk-reader-badge">Připraveno</);
});

test('Kiosek #395 – dlouhé texty se lámou a kompaktní úpravy jsou jen v @media pro malou šířku / výšku', () => {
  assert.match(css, /\.kiosk-main-window \{[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.kiosk-quick-links \{[^}]*minmax\(min\(180px, 100%\), 1fr\)/);
  const narrow = mediaBlock('max-width: 480px');
  assert.match(narrow, /\.kiosk-glass-header \{[^}]*flex-wrap: wrap/);
  assert.match(narrow, /\.lg-detail-table \{ table-layout: fixed; \}/);
  assert.match(narrow, /\.lg-bento-card \{ padding: 14px 12px; \}/);
  const low = mediaBlock('max-height: 500px');
  assert.match(low, /\.kiosk-welcome-view \{ min-height: 0; \}/);
  assert.match(low, /\.kiosk-nfc-radar \{ width: 100px; height: 100px; \}/);
});
