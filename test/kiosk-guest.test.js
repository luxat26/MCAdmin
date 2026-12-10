import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildKioskGuestProgram } from '../src/domain/kiosk-guest-program.js';
import { isKioskGuestUid, renderKioskGuestCardHtml } from '../public/js/kiosk-guest.js';
import { escapeHtml, kioskState, renderParticipantCardHtml } from '../public/js/kiosk.js';
import { loadProgramCatalogs } from '../src/db/repos/catalog-usage.repo.js';
import { getCurrentEditionFormId } from '../src/db/repos/forms.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

const row = (id, data, archived = false) => ({ id, data, archived });
const CATALOGS = {
  blocks: { rows: [
    row(1, { day: 'Neděle', part: 'dopoledne', time: '9:00–10:30' }),
    row(2, { day: 'Pátek', part: 'odpoledne', time: '14:00' }),
    row(3, { day: 'Pátek', part: 'dopoledne', time: '9:00' }),
    row(4, { day: 'Sobota', part: 'večer' }, true)
  ] },
  rooms: { rows: [row(10, { name: 'Sál A', location: 'Hlavní budova' }), row(11, { code: 'K2' })] },
  lecturers: { rows: [row(20, { name: 'Eva', email: 'eva@secret.cz', phone: '777' }), row(21, { name: 'Petr' }), row(22, { name: 'Skrytý' }, true)] },
  workshops: { rows: [
    row(30, { name: 'Zpěv', lecturers: [20, 22], internal_note: 'tajné', capacity: 20 }),
    row(31, { name: 'Bible <b>', lecturers: [21] }),
    row(32, { name: 'Archivní' }, true)
  ] },
  workshop_terms: { rows: [
    row(40, { block: 1, workshop: 30, room: 10 }),
    row(41, { block: 3, workshop: 31, room: 11 }),
    row(42, { block: 3, workshop: 30, room: 10 }),
    row(43, { block: 2, workshop: 32, room: 10 }),
    row(44, { block: 4, workshop: 30, room: 10 }),
    row(45, { block: 2, workshop: 31, room: 10 }, true)
  ] }
};

test('buildKioskGuestProgram: bloky od začátku akce, jen veřejná pole, bez archivovaných', () => {
  const program = buildKioskGuestProgram(CATALOGS, { eventStart: '2027-03-25' });
  assert.deepEqual(program, [
    { day: 'Pátek', part: 'dopoledne', time: '9:00', workshops: [
      { name: 'Bible <b>', lecturers: 'Petr', room: 'K2', roomLocation: '' },
      { name: 'Zpěv', lecturers: 'Eva', room: 'Sál A', roomLocation: 'Hlavní budova' }
    ] },
    { day: 'Neděle', part: 'dopoledne', time: '9:00–10:30', workshops: [
      { name: 'Zpěv', lecturers: 'Eva', room: 'Sál A', roomLocation: 'Hlavní budova' }
    ] }
  ]);
  assert.doesNotMatch(JSON.stringify(program), /secret|777|tajné|capacity/);
  assert.deepEqual(buildKioskGuestProgram({}), []);
});

test('isKioskGuestUid: GUEST bez ohledu na velikost písmen a mezery', () => {
  assert.equal(isKioskGuestUid(' guest '), true);
  assert.equal(isKioskGuestUid('GUEST'), true);
  assert.equal(isKioskGuestUid('GUEST1'), false);
  assert.equal(isKioskGuestUid(''), false);
});

const EVENT_DAYS = [
  { date: '2027-03-25', day: 'Čtvrtek' },
  { date: '2027-03-26', day: 'Pátek' },
  { date: '2027-03-27', day: 'Sobota' },
  { date: '2027-03-28', day: 'Neděle' },
  { date: '2027-03-29', day: 'Pondělí' }
];
const guestCard = () => ({
  is_guest: true,
  form_title: 'Mission Camp 2027',
  event_days: EVENT_DAYS,
  quick_links: [{ label: 'Registrovna', icon: '🧾', url: 'https://example.org/reg' }],
  program: buildKioskGuestProgram(CATALOGS, { eventStart: '2027-03-25' })
});

test('renderKioskGuestCardHtml: dnešní den, přepínač zbytku akce, odkazy, escapování, patička jen na terminálu', () => {
  const friday = renderKioskGuestCardHtml(guestCard(), { today: '2027-03-26', escapeHtml });
  assert.match(friday, /Vítejte, hoste!/);
  assert.match(friday, /📅 Dnes · Pátek 26\. 3\./);
  assert.match(friday, /Bible &lt;b&gt;/);
  assert.match(friday, /📍 Sál A · Hlavní budova/);
  assert.match(friday, /📍 K2/);
  assert.match(friday, /🎤 Eva/);
  assert.match(friday, /Registrovna/);
  assert.doesNotMatch(friday, /Neděle dopoledne/);
  assert.doesNotMatch(friday, /kioskCardBottomCloseBtn/);

  const rest = renderKioskGuestCardHtml(guestCard(), { today: '2027-03-26', showAll: true, escapeHtml, withFooter: true });
  assert.match(rest, /🗓️ Celý zbytek akce od 26\. 3\./);
  assert.match(rest, /Neděle dopoledne/);
  assert.match(rest, /kioskCardBottomCloseBtn/);

  const before = renderKioskGuestCardHtml(guestCard(), { today: '2027-03-01', escapeHtml });
  assert.match(before, /📅 Pátek 26\. 3\./, 'před akcí první den s programem (čtvrtek nic nemá)');

  const saturday = renderKioskGuestCardHtml(guestCard(), { today: '2027-03-27', escapeHtml });
  assert.match(saturday, /Na tento den není v programu žádný workshop\./);
  const empty = renderKioskGuestCardHtml({ ...guestCard(), program: [], event_days: [] }, { escapeHtml });
  assert.match(empty, /Program zatím není zveřejněný\./);
  assert.doesNotMatch(empty, /kiosk-day-banner/);
});

test('renderParticipantCardHtml: karta s is_guest vykreslí kartu hosta bez osobních údajů', () => {
  const prev = { ...kioskState };
  try {
    kioskState.isDirectPassMode = true;
    kioskState.showAllDays = true;
    const html = renderParticipantCardHtml(guestCard());
    assert.match(html, /Vítejte, hoste!/);
    assert.doesNotMatch(html, /Ubytování|Platba|Strava/);
  } finally {
    Object.assign(kioskState, prev);
  }
});

test('kiosk.html: uvítací obrazovka má tlačítko 👤 Host, které otevře kartu hosta', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'public', 'kiosk.html'), 'utf8');
  const welcome = html.match(/<section id="kioskWelcomeView"[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(welcome, /<button[^>]*id="kioskGuestBtn"[^>]*onclick="lookupParticipantByUid\('GUEST'\)"[^>]*>👤 Host<\/button>/);
});

test('GET /api/kiosk/guest: aktuální ročník, odkazy a program, žádné osobní údaje', async () => {
  const res = await fetch(`${BASE}/api/kiosk/guest`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.card.is_guest, true);
  assert.equal(body.card.form_id, getCurrentEditionFormId());
  assert.ok(Array.isArray(body.card.event_days));
  assert.ok(Array.isArray(body.card.quick_links));
  assert.deepEqual(Object.keys(body.card).sort(), ['event_days', 'form_id', 'form_title', 'is_guest', 'program', 'quick_links']);
  const formId = getCurrentEditionFormId();
  const expected = buildKioskGuestProgram(loadProgramCatalogs(formId), { eventStart: body.card.event_days[0]?.date || '' });
  assert.deepEqual(body.card.program.map((s) => s.workshops.length), expected.map((s) => s.workshops.length));
  for (const slot of body.card.program) {
    assert.deepEqual(Object.keys(slot).sort(), ['day', 'part', 'time', 'workshops']);
    for (const ws of slot.workshops) assert.deepEqual(Object.keys(ws).sort(), ['lecturers', 'name', 'room', 'roomLocation']);
  }
});
