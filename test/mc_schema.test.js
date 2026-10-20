import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStats } from '../src/stats.js';
import { FIELDS, COLUMN_BY_KEY } from '../src/fields.js';
import { validateRegistration } from '../src/validate.js';

test('Mission Camp 2026: Schéma a nová pole', async (t) => {
  await t.test('Obsahuje klíčové skupiny a pole pro MC 2026', () => {
    assert.ok(COLUMN_BY_KEY.church_association);
    assert.ok(COLUMN_BY_KEY.participant_group);
    assert.ok(COLUMN_BY_KEY.lunch_friday);
    assert.ok(COLUMN_BY_KEY.lunch_sunday);
    assert.ok(COLUMN_BY_KEY.accommodation_house);
    assert.ok(COLUMN_BY_KEY.ws_block1);
    assert.ok(COLUMN_BY_KEY.ws_block9);
    assert.ok(COLUMN_BY_KEY.hall_donation);
    assert.ok(COLUMN_BY_KEY.total_price);
    assert.ok(COLUMN_BY_KEY.payment_status);
  });

  await t.test('Validuje kompletní přihlášku účastníka MC', () => {
    const payload = {
      first_name: 'Jan',
      last_name: 'Novák',
      email: 'jan.novak@example.com',
      phone: '777 123 456',
      birth_date: '2000-05-15',
      gender: 'Muž',
      church_association: 'MSS (Moravskoslezské)',
      church_congregation: 'Ostrava-Centrum',
      participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
      tshirt_wanted: 'Ano',
      tshirt_size: 'L',
      tshirt_color: 'Zelené',
      diet: 'Vegetariánská/Veganská',
      lunch_friday: 'Mac and cheese',
      lunch_sunday: 'Lasagne s boloňskou omáčkou, salát',
      accommodation_house: 'Domov mládeže – SŠ prof. Zdeňka Matějčka',
      accommodation_bed: 'Pokoj 01 / Lůžko 1',
      small_group_pref: 'Ano - skupinku si vyberu sám',
      small_group_leader: 'Ne',
      workshop_group: 'Skupina 1',
      total_price: '1300',
      payment_status: 'Zaplaceno',
    };

    const res = validateRegistration(payload);
    assert.equal(res.ok, true);
    assert.equal(res.data.first_name, 'Jan');
    assert.equal(res.data.last_name, 'Novák');
    assert.equal(res.data.email, 'jan.novak@example.com');
    assert.equal(res.data.tshirt_wanted, 'Ano');
    assert.equal(res.data.lunch_friday, 'Mac and cheese');
  });
});

test('Mission Camp 2026: Provozní statistiky (6 modulů)', async (t) => {
  const records = [
    {
      first_name: 'Petr', last_name: 'P', gender: 'Muž', birth_date: '2010-01-01',
      church_association: 'MSS (Moravskoslezské)', participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
      total_price: '1300', payment_status: 'Zaplaceno', hall_donation: '200 Kč',
      diet: 'Vegetariánská/Veganská', lunch_friday: 'Mac and cheese', lunch_sunday: 'Irský stew (bramborový guláš)',
      accommodation_house: 'Domov mládeže – SŠ prof. Zdeňka Matějčka',
      workshop_group: 'Skupina 1', ws_block1: 'Téma A',
      tshirt_wanted: 'Ano', tshirt_size: 'L', tshirt_color: 'Zelené',
      volunteer_areas: 'Čajovna, Úklid',
    },
    {
      first_name: 'Eva', last_name: 'E', gender: 'Žena', birth_date: '2000-01-01',
      church_association: 'ČS (České)', participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
      total_price: '1100', payment_status: 'Čeká na platbu', hall_donation: '0 Kč',
      diet: 'Bez omezení', lunch_friday: 'Švédské kuličky, bramborová kaše, hrášek', lunch_sunday: 'Lasagne s boloňskou omáčkou, salát',
      accommodation_house: 'Hotel Rada',
      workshop_group: 'Skupina 2', ws_block1: 'Téma B',
      tshirt_wanted: 'Ano', tshirt_size: 'M', tshirt_color: 'Bílé',
      volunteer_areas: 'Úklid',
    },
    {
      first_name: 'Tomáš', last_name: 'T', gender: 'Muž', birth_date: '1995-01-01',
      church_association: 'SZ (Slovenské)', participant_group: 'Přijedu jen na sobotu',
      total_price: '300', payment_status: 'Zaplaceno', hall_donation: '500 Kč',
      diet: 'Vegetariánská/Veganská', sobotar_meals: 'Ano, oběd (150 Kč)',
      accommodation_house: 'Nepotřebuji ubytování',
      tshirt_wanted: 'Ne',
      volunteer_areas: '',
    },
  ];

  const allCols = Object.keys(COLUMN_BY_KEY);
  const stats = computeStats({ records, allowedColumns: allCols });

  // 1. Přehled & Demografie
  assert.ok(stats.mc_overview);
  assert.equal(stats.mc_overview.groups.length, 2);
  assert.equal(stats.mc_overview.associations.length, 3);

  // 2. Finance
  assert.ok(stats.mc_finance);
  assert.equal(stats.mc_finance.totalExpected, 2700);
  assert.equal(stats.mc_finance.totalPaid, 1600);
  assert.equal(stats.mc_finance.totalPending, 1100);
  assert.equal(stats.mc_finance.hallDonationsTotal, 700);
  assert.equal(stats.mc_finance.hallDonorsCount, 2);

  // 3. Kuchyně
  assert.ok(stats.mc_catering);
  assert.equal(stats.mc_catering.lunchFriday.length, 2);
  assert.equal(stats.mc_catering.lunchSunday.length, 2);

  // 4. Ubytování
  assert.ok(stats.mc_accommodation);
  assert.equal(stats.mc_accommodation.houses.find(h => h.label === 'Domov mládeže – SŠ prof. Zdeňka Matějčka').count, 1);
  assert.equal(stats.mc_accommodation.houses.find(h => h.label === 'Hotel Rada').count, 1);

  // 5. Workshopy
  assert.ok(stats.mc_workshops);
  assert.equal(stats.mc_workshops.blocks.blok1.length, 3); // Téma A, Téma B, Neuvedeno

  // 6. Trička
  assert.ok(stats.mc_merch);
  assert.equal(stats.mc_merch.wantedCount, 2);
  assert.equal(stats.mc_merch.matrix.length, 2);

  // 7. Dobrovolníci
  assert.ok(stats.mc_volunteers);
  assert.equal(stats.mc_volunteers.areas.find(a => a.label === 'Úklid').count, 2);
  assert.equal(stats.mc_volunteers.areas.find(a => a.label === 'Čajovna').count, 1);
});
