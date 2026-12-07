import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKioskDayFilter, pickFocusDayIndex, isKioskPaymentOk, localIsoDate } from '../public/js/kiosk-day.js';
import { kioskState, renderParticipantCardHtml } from '../public/js/kiosk.js';

// MC2027: Čt 25. 3. – Po 29. 3. 2027
const EVENT_DAYS = [
  { date: '2027-03-25', day: 'Čtvrtek' },
  { date: '2027-03-26', day: 'Pátek' },
  { date: '2027-03-27', day: 'Sobota' },
  { date: '2027-03-28', day: 'Neděle' },
  { date: '2027-03-29', day: 'Pondělí' }
];

const card = () => ({
  first_name: 'Jana',
  last_name: 'Testovací',
  event_days: EVENT_DAYS,
  ws_block1: 'Páteční workshop',
  ws_block6: 'Nedělní workshop',
  ws_block9: 'Workshop bez dne',
  workshop_details: {
    ws_block1: { title: 'Páteční workshop', day: 'Pátek', part: 'večer' },
    ws_block6: { title: 'Nedělní workshop', day: 'Neděle' },
    ws_block9: { title: 'Workshop bez dne', day: '' }
  },
  lunch_friday: 'Mac and cheese',
  lunch_sunday: 'Lasagne',
  accommodation_house: 'Chata Javor',
  payment_status: 'Zaplaceno',
  tshirt_wanted: 'Ano',
  tshirt_size: 'M',
  tshirt_color: 'Zelené'
});

test('kiosk-day: výchozí den – během akce dnes, před akcí první den účastníka, po akci poslední', () => {
  assert.equal(pickFocusDayIndex(card(), '2027-03-28'), 3);
  assert.equal(pickFocusDayIndex(card(), '2027-03-01'), 1, 'čtvrtek nic nemá → pátek');
  assert.equal(pickFocusDayIndex({ ...card(), ws_block1: '', lunch_friday: '' }, '2027-03-01'), 3);
  assert.equal(pickFocusDayIndex({ event_days: EVENT_DAYS }, '2027-03-01'), 0, 'bez programu → první den');
  assert.equal(pickFocusDayIndex(card(), '2027-04-10'), 4);
  assert.equal(pickFocusDayIndex({ ...card(), event_days: [] }, '2027-03-26'), -1);
});

test('kiosk-day: filtr dne – dnešek, zbytek akce a položky bez dne', () => {
  const today = buildKioskDayFilter(card(), { today: '2027-03-26' });
  assert.deepEqual(today.focusDay, EVENT_DAYS[1]);
  assert.equal(today.isDayVisible('Pátek'), true);
  assert.equal(today.isDayVisible('pátek'), true);
  assert.equal(today.isDayVisible('Neděle'), false);
  assert.equal(today.isDayVisible(''), true);
  assert.equal(today.isDayVisible('Středa'), true, 'den mimo akci se neschovává');

  const rest = buildKioskDayFilter(card(), { today: '2027-03-27', showAll: true });
  assert.equal(rest.isDayVisible('Pátek'), false, 'minulé dny ne');
  assert.equal(rest.isDayVisible('Sobota'), true);
  assert.equal(rest.isDayVisible('Pondělí'), true);

  const noDates = buildKioskDayFilter({ ...card(), event_days: [] }, { today: '2027-03-26' });
  assert.equal(noDates.focusDay, null);
  assert.equal(noDates.isDayVisible('Neděle'), true);
});

test('kiosk-day: platba v pořádku a místní datum', () => {
  assert.equal(isKioskPaymentOk('Zaplaceno'), true);
  assert.equal(isKioskPaymentOk('Přeplatek'), true);
  assert.equal(isKioskPaymentOk('Nezaplaceno'), false);
  assert.equal(isKioskPaymentOk('Nedoplatek'), false);
  assert.equal(isKioskPaymentOk(''), false);
  assert.equal(localIsoDate(new Date(2027, 2, 5, 23, 30)), '2027-03-05');
});

test('kiosk karta: zjednodušený režim ukáže jen dnešní workshopy a jídla, přepínač zbytek akce', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 2, 26, 10, 0) });
  kioskState.showAllDays = false;
  try {
    const html = renderParticipantCardHtml(card());
    assert.ok(html.includes('Páteční workshop'));
    assert.ok(html.includes('<th>Pátek večer</th>'), 'popisek bloku z číselníku');
    assert.ok(html.includes('Workshop bez dne'));
    assert.equal(html.includes('Nedělní workshop'), false);
    assert.ok(html.includes('Mac and cheese'));
    assert.equal(html.includes('Lasagne'), false);
    assert.ok(html.includes('Chata Javor'), 'ubytování zůstává');
    assert.ok(html.includes('Dnes · Pátek 26. 3.'));
    assert.equal(html.includes('Platba'), false, 'zaplaceno se neukazuje');
    assert.ok(html.includes('Tričko'));

    kioskState.showAllDays = true;
    const all = renderParticipantCardHtml(card());
    assert.ok(all.includes('Nedělní workshop'));
    assert.ok(all.includes('Lasagne'));
    assert.ok(all.includes('Celý zbytek akce od 26. 3.'));

    kioskState.showAllDays = false;
    const sunday = renderParticipantCardHtml({ ...card(), ws_block6: '', payment_status: 'Nedoplatek', tshirt_picked_up: true });
    assert.ok(sunday.includes('💰 Platba: Nedoplatek'));
    assert.equal(sunday.includes('Tričko'), false, 'vyzvednuté tričko zmizí');
  } finally {
    kioskState.showAllDays = false;
  }
});

test('kiosk karta: den bez workshopu a karta bez dat akce (vše jako dřív)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 2, 27, 10, 0) });
  const saturday = renderParticipantCardHtml({ ...card(), ws_block9: '' });
  assert.ok(saturday.includes('Na tento den nemáte žádný workshop.'));
  assert.equal(saturday.includes('Páteční workshop'), false);

  const legacy = renderParticipantCardHtml({ ...card(), event_days: undefined });
  assert.ok(legacy.includes('Páteční workshop'));
  assert.ok(legacy.includes('Nedělní workshop'));
  assert.equal(legacy.includes('kiosk-day-banner'), false);
});
