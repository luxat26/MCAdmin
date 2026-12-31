// Issue #377: Saturday meals in the price, no free bed by accident, slash in a room name, bad amounts and dates in the price list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm } from '../src/db.js';
import { findCatalog, listRows } from '../src/db/repos/catalogs.repo.js';
import { createRow, updateRow } from '../src/db/repos/catalog-rows.repo.js';
import { importFromEdition } from '../src/db/repos/edition-import.repo.js';
import {
  buildLecturerOffer, buildPriceList, computePrice, isoDate, readSaturdayMeals, resolveAccommodationPrice, resolveFeeTier,
} from '../src/domain/pricing.js';
import { parseMealEntitlements } from '../src/domain/kiosk-meals.js';
import { buildCatalogAccommodationConfig, buildLiveAccommodationHouses, checkAccommodationBedChoice } from '../src/domain/catalog-options.js';
import { buildRowData, normalizeCatalogValue } from '../src/domain/catalog-values.js';
import { PRICING_CATALOG } from '../src/domain/catalog-seed.js';
import { getFormPricing, invalidateCatalogState } from '../src/services/catalog-options.service.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';

const SATURDAY = 'Přijedu jen na sobotu';
const MEAL_PLAN = 'Pátek (S, O, V), Sobota (S, O, V), Neděle (O)';
const row = (code, data) => ({ data: { code, ...data } });
const priceList = ({ plan = MEAL_PLAN, extra = [] } = {}) => buildPriceList([
  ...extra,
  row('fee_standard', { amount_czk: 900 }), row('fee_saturday', { amount_czk: 350 }),
  row('meal_breakfast', { amount_czk: 80 }), row('meal_lunch', { amount_czk: 150 }), row('meal_dinner', { amount_czk: 140 }),
  row('meal_plan', { value: plan }), row('special_diet', { amount_czk: 300 }), row('tshirt', { amount_czk: 150 }),
]);
const saturdayPrice = (values, options = {}) => computePrice({ ticket_type: 'Sobotár', ...values }, { priceList: priceList(), specialDiets: ['Bezlepková'], ...options });
const sumOf = (price) => price.items.reduce((sum, i) => sum + i.amount, 0);

// [answer, meals charged, meals the kiosk hands out, what the kiosk did before #377 when it differs]
// Kiosk: 'OV' = hands these out and refuses the rest, '?' = cannot read the answer (hands out with a warning).
const SATURDAY_ANSWERS = [
  // Options shipped with the project and their obvious variants
  ['Ano, oběd (150 Kč)', 'O', 'O'],
  ['Ano, večeře (150 Kč)', 'V', 'V'],
  ['Ano, oběd i večeře', 'OV', 'OV'],
  ['Ne', '', ''],
  ['Ne, děkuji', '', ''],
  ['NE', '', ''],
  ['Jen oběd', 'O', 'O'],
  ['Pouze večeři', 'V', 'V'],
  ['Ano, jen oběd', 'O', 'O'],
  ['ano obed', 'O', 'O'],
  ['OBĚD, VEČEŘE', 'OV', 'OV'],
  ['Oběd + večeře', 'OV', 'OV'],
  ['Oběd\nVečeře', 'OV', 'OV'],
  ['Snídaně, oběd a večeře', 'SOV', 'SOV'],
  ['Oběd, prosím', 'O', 'O'],
  ['Ano, prosím oběd', 'O', 'O'],
  // One meal with its own yes or no
  ['Oběd ano - večeře ne', 'O', 'O', 'OV'],
  ['Oběd ano / večeře ne', 'O', 'O', 'OV'],
  ['Oběd ano a večeře ne', 'O', 'O', 'OV'],
  ['Oběd ano, večeři ne', 'O', 'O', 'OV'],
  ['Oběd ano. Večeři ne.', 'O', 'O', 'OV'],
  ['Oběd ano\r\nVečeře ne', 'O', 'O', 'OV'],
  ['Oběd nechci, večeři ano', 'V', 'V', 'OV'],
  ['Ano oběd, ne večeři', 'O', 'O', 'OV'],
  ['Ne oběd, ano večeři', 'V', 'V', ''],
  // Clear refusal
  ['Oběd nechci', '', '', 'O'],
  ['OBED NECHCI', '', '', 'O'],
  ['Nepotřebuji oběd', '', '', 'O'],
  ['Oběd ne, večeři ne', '', '', 'OV'],
  ['Nechci', '', '', '?'],
  // Ambiguous: nothing charged, the kiosk behaves as before
  ['Bez masa oběd i večeře', '', 'OV'],
  ['bez lepku oběd', '', 'O'],
  ['Oběd i večeře - ryby ne', '', 'OV'],
  ['Oběd (alergie na ořechy)', '', 'O'],
  ['Nechci večeři jen oběd', '', 'OV'],
  ['Oběd, ne večeři', '', 'OV'],
  ['Nechci večeři, jen oběd', '', 'OV'],
  ['Nechci oběd ani večeři', '', 'OV'],
  ['Nebudu obědvat', '', 'O'],
  ['Žádný oběd', '', 'O'],
  ['Ani oběd ani večeři', '', 'OV'],
  ['Oběd bez večeře', '', 'O'], // #364: jídlo po „bez“ není nárok
  ['Jen večeře, bez oběda', '', 'V'],
  ['Snídaně, bez oběda a večeře', '', 'S'],
  ['Bez lepku a oběd', '', 'O'],
  ['Nemám zájem o oběd', '', 'O'],
  ['Oběd, večeři ne', '', 'OV'],
  ['Oběd ne, večeři', '', 'OV'],
  ['Oběd ne večeři ano', '', 'OV'],
  ['Oběd nebo večeře', '', 'OV'],
  ['Oběd / večeře', '', 'OV'],
  ['Jen oběd ne', '', 'O'],
  ['Nechci jen oběd', '', 'O'],
  ['Jen oběd, večeři ano', '', 'OV'],
  ['Ano, oběd ne', '', 'O'],
  ['Oběd ano, oběd ne', '', 'O'],
  ['Oběd?', '', 'O'],
  ['Přijedu večer', '', 'V'],
  ['Ne, jen oběd', '', ''],
  ['Nechci, děkuji, oběd', '', 'O'],
  ['Nechci děkuji oběd', '', 'O'],
  ['Ne (dorazím po obědě)', '', ''],
  ['Ano, obojí', '', '?'],
  ['Bez jídla', '', '?'],
  ['Ano', '', '?'],
  ['Ještě nevím', '', '?'],
];

test('#377 sobotní jídla: účtuje se jen jednoznačná odpověď, kiosek nikomu jídlo neubere', () => {
  const amounts = { S: 80, O: 150, V: 140 };
  const kiosk = (sobotar_meals) => {
    const { known, byDay } = parseMealEntitlements({ sobotar_meals });
    return known ? ['S', 'O', 'V'].filter((type) => (byDay.Sobota || []).includes(type)).join('') : '?';
  };
  for (const [text, charged, handedOut] of SATURDAY_ANSWERS) {
    assert.equal(readSaturdayMeals(text).types.join(''), charged, text);
    assert.equal(kiosk(text), handedOut, text);
    const price = saturdayPrice({ sobotar_meals: text });
    assert.equal(price.total, 350 + [...charged].reduce((sum, type) => sum + amounts[type], 0), text);
    assert.equal(sumOf(price), price.total, text);
  }
  for (const text of ['', undefined, null]) {
    assert.deepEqual(readSaturdayMeals(text), { readable: false, types: [] });
    assert.equal(kiosk(text), '?');
    assert.equal(saturdayPrice({ sobotar_meals: text }).total, 350);
  }
});

test('#377 sobotní jídla: dieta, žádné dvojí účtování, nabídka a ročník bez ceníku', () => {
  const both = 'Ano, oběd i večeře';
  const withDiet = saturdayPrice({ sobotar_meals: both, diet: 'bezlepková' });
  assert.equal(withDiet.total, 350 + 150 + 140 + 300);
  assert.deepEqual(withDiet.items.filter((i) => ['meal', 'special_diet'].includes(i.kind)).map((i) => i.label), ['Oběd 1×', 'Večeře 1×', 'Speciální strava (bezlepková)']);
  assert.equal(saturdayPrice({ sobotar_meals: 'Ne', diet: 'Bezlepková' }).total, 350, 'bez jídla není příplatek');

  assert.equal(saturdayPrice({ sobotar_meals: both, meals: 'Sobota (O)' }).total, 350 + 150 + 140, 'oběd v obou otázkách se platí jednou');
  assert.equal(saturdayPrice({ sobotar_meals: 'Ano, oběd', meals: 'Sobota (V)' }).total, 350 + 150 + 140, 'jídla z obou otázek se sečtou');
  assert.equal(saturdayPrice({ sobotar_meals: 'Ano, oběd', meals: 'Pátek (O)' }).total, 350 + 300);

  assert.equal(saturdayPrice({ sobotar_meals: both }, { priceList: priceList({ plan: 'Pátek (O), Sobota (O)' }) }).total, 350 + 150, 'večeře není v nabídce');
  assert.equal(saturdayPrice({ sobotar_meals: both, diet: 'Bezlepková' }, { priceList: priceList({ plan: 'Pátek (O)' }) }).total, 350);
  assert.equal(saturdayPrice({ sobotar_meals: both }, { priceList: null }).total, 350);
});

test('#377 stránka a server: sobotář platí objednaná jídla, skrytá otázka nic', async () => {
  const fieldsConfig = { ticket_type: { enabled: true }, participant_group: { enabled: true }, sobotar_meals: { enabled: true }, meals: { enabled: true } };
  const prices = { fee_standard: 900, fee_saturday: 350, meal_breakfast: 80, meal_lunch: 150, meal_dinner: 140 };
  await withEdition({ fieldsConfig, prices }, async (edition) => {
    await withPage(edition, async (page) => {
      const send = async (expected) => {
        page.answer('email', edition.email());
        const shown = page.price();
        const { status, body, row: saved } = await page.submit();
        assert.equal(status, 200, JSON.stringify(body));
        assert.deepEqual([shown, String(body.totalPrice), saved.total_price], Array(3).fill(String(expected)));
        return saved;
      };
      page.answer('ticket_type', 'Sobotár');
      page.answer('participant_group', SATURDAY);
      page.answer('sobotar_meals', 'Ano, oběd i večeře');
      assert.equal((await send(350 + 150 + 140)).sobotar_meals, 'Ano, oběd i večeře');
      page.clickMeal('Sobota', 'O');
      await send(350 + 150 + 140);
      page.answer('sobotar_meals', 'Ne');
      await send(350 + 150);
      page.clickMeal('Sobota', 'O');
      page.answer('sobotar_meals', 'Ano, večeře');
      page.answer('participant_group', 'Jsem účastník MC (přijedu na celou dobu)');
      assert.equal(page.hidden('sobotar_meals'), true);
      assert.equal((await send(350)).sobotar_meals, '');
    });
  });
});

test('#377 „Bez ubytování“ je zdarma jen u objektu bez noclehu', () => {
  const houses = [
    { id: 'rada', name: 'Hotel Rada', priceCzk: 1700, rooms: [{ name: 'Pokoj 01', bedsCount: 2, priceCzk: 1500 }] },
    { id: 'telocvicna', name: 'Tělocvična', priceCzk: 200, unlimited: true, rooms: [] },
    { id: 'house_9', name: 'Nepotřebuji ubytování', priceCzk: 0, unlimited: true, rooms: [] },
    { id: 'nepotrebuji', name: 'Dojíždím', priceCzk: 50, unlimited: true, rooms: [] },
  ];
  const amount = (house, bed) => resolveAccommodationPrice({ accommodation_house: house, accommodation_bed: bed }, houses).amount;
  assert.equal(amount('Hotel Rada', 'Bez ubytování'), 1700);
  assert.equal(amount('Tělocvična', 'Bez ubytování'), 200);
  assert.equal(amount('Nepotřebuji ubytování', 'Bez ubytování'), 0);
  assert.equal(amount('Dojíždím', 'Bez ubytování'), 0, 'přejmenovaný objekt bez noclehu');
  assert.equal(amount('', 'Bez ubytování'), 0);
  for (const h of houses) {
    const accepted = checkAccommodationBedChoice(houses, h.name, 'Bez ubytování').ok;
    assert.equal(accepted, amount(h.name, 'Bez ubytování') === 0, `${h.name}: zdarma je jen to, co server přijme`);
  }
});

test('#377 objekt bez noclehu přejmenovaný na skutečný dům účtuje svá lůžka', () => {
  const houses = [{ id: 'nepotrebuji', name: 'Hotel Rada', priceCzk: 1700, rooms: [{ name: 'Pokoj 01', bedsCount: 2, priceCzk: 1500 }, { name: 'Pokoj 02', bedsCount: 1 }] }];
  const amount = (bed) => resolveAccommodationPrice({ accommodation_house: 'Hotel Rada', accommodation_bed: bed }, houses).amount;
  assert.deepEqual(['Pokoj 01 / Lůžko 1', 'Pokoj 02 / Lůžko 1', 'Bez ubytování', ''].map(amount), [1500, 1700, 0, 0]);
});

test('#377 lomítko v názvu pokoje: cena pokoje stejně na serveru i na stránce', () => {
  const configs = [{
    id: 'dum', name: 'Dům', priceCzk: 1000,
    rooms: [
      { name: 'Pokoj 1', bedsCount: 2, priceCzk: 100 },
      { name: 'Pokoj 1/2', bedsCount: 2, priceCzk: 200 },
      { name: 'Pokoj - 1 / 3', bedsCount: 1, priceCzk: 300 },
      { name: 'Pokoj - 05', bedsCount: 1, priceCzk: 400 },
      { name: 'Pokoj 05', bedsCount: 1, priceCzk: 500 },
    ],
  }];
  const expected = {
    'Pokoj 1 / Lůžko 1': 100, 'Pokoj 1/2 / Lůžko 1': 200, 'pokoj 1/2 / lůžko 2': 200, 'Pokoj 1 / 3 / Lůžko 1': 300, 'Pokoj - 1 / 3 / Lůžko 1': 300,
    'Pokoj 1/2': 200, 'Pokoj 1 / 3': 300, 'Pokoj - 05 / Lůžko 1': 400, 'Pokoj 05 / Lůžko 1': 500,
    'Pokoj 1/2 / Přistýlka': 200, 'Pokoj 1/2 / Lůžko 9': 200, 'Pokoj - 1 / 3 / Přistýlka': 300, 'Lůžko 1': 1000, 'Pokoj 9 / Lůžko 1': 1000,
  };
  const { houses: live } = buildLiveAccommodationHouses(configs, []);
  for (const [bed, amount] of Object.entries(expected)) {
    for (const houses of [configs, live]) assert.equal(resolveAccommodationPrice({ accommodation_house: 'Dům', accommodation_bed: bed }, houses).amount, amount, bed);
  }
  for (const [i, room] of live[0].rooms.entries()) {
    assert.equal(resolveAccommodationPrice({ accommodation_house: 'Dům', accommodation_bed: room.beds[0].bedLabel }, configs).amount, configs[0].rooms[i].priceCzk);
  }
});

test('#377 starší záporné částky cenu nerozbijí', () => {
  const codes = ['fee_eb', 'fee_late', 'fee_saturday', 'discount_student', 'meal_breakfast', 'meal_lunch', 'meal_dinner', 'special_diet', 'tshirt'];
  const pl = priceList({ extra: codes.map((code) => row(code, { amount_czk: -100, valid_until: '2099-01-01' })) });
  const values = { is_student: 'Ano', tshirt_wanted: 'Ano', meals: 'Pátek (S, O, V)', sobotar_meals: 'Ano, oběd', diet: 'Bezlepková' };
  for (const ticket_type of ['Standard', 'Sobotár']) {
    const price = computePrice({ ...values, ticket_type }, { priceList: pl, today: '2027-01-01', specialDiets: ['Bezlepková'] });
    assert.equal(price.total, 0);
    assert.equal(sumOf(price), 0);
  }
  assert.equal(buildLecturerOffer([row('lecturer_night', { amount_czk: -5 })]).nightPrice, 0);

  const [house] = buildCatalogAccommodationConfig(
    { rows: [{ id: 1, data: { name: 'Dům', price_czk: -500 } }] },
    { rows: [{ id: 2, data: { house: 1, name: 'P1', beds: 1, price_czk: -10, price_eur: -1 } }] },
  );
  assert.deepEqual([house.priceCzk, house.rooms[0].priceCzk, house.rooms[0].priceEur], [0, 0, 0]);
});

test('#377 „Platí do“ s českým datem drží pořadí vln', () => {
  for (const [text, iso] of [['2027-01-31', '2027-01-31'], ['31.1.2027', '2027-01-31'], [' 1. 2. 2027 ', '2027-02-01'], ['2027-2-1', '2027-02-01'], ['31/1/2027', ''], ['konec ledna', ''], ['', ''], [null, '']]) {
    assert.equal(isoDate(text), iso, String(text));
  }
  const pl = priceList({ extra: [
    row('fee_eb', { amount_czk: 700, valid_until: '31.1.2027' }),
    row('fee_standard', { amount_czk: 900, valid_until: '28. 2. 2027' }),
    row('fee_late', { amount_czk: 1100 }),
  ] });
  for (const [day, key] of [['2026-12-31', 'eb'], ['2027-01-31', 'eb'], ['2027-02-01', 'standard'], ['2027-02-28', 'standard'], ['2027-03-01', 'late']]) {
    assert.equal(resolveFeeTier(pl, day).key, key, day);
  }
});

test('#377 pravidla hodnot: záporná čísla a neplatná data neprojdou, starší chyba nebrání úpravám', () => {
  const [amount, until] = ['amount_czk', 'valid_until'].map((key) => PRICING_CATALOG.columns.find((c) => c.key === key));
  assert.deepEqual(normalizeCatalogValue(amount, '-1'), { ok: false, error: '„Cena Kč“ nesmí být záporné číslo.' });
  assert.deepEqual(normalizeCatalogValue(amount, '0'), { ok: true, value: 0 });
  assert.deepEqual(normalizeCatalogValue({ ...amount, locked: false }, '-1'), { ok: true, value: -1 }, 'vlastní sloupec organizátora');
  assert.deepEqual(normalizeCatalogValue(until, '31. 1. 2027'), { ok: true, value: '2027-01-31' });
  assert.deepEqual(normalizeCatalogValue(until, ''), { ok: true, value: '' });
  for (const bad of ['31/1/2027', 'konec ledna', '2027-02-29', '31.4.2027', '2027-13-01', '0.1.2027']) {
    assert.match(normalizeCatalogValue(until, bad).error, /musí být platné datum/, bad);
  }

  const stored = { code: 'fee_eb', name: 'EB', amount_czk: -700, valid_until: 'konec ledna', value: '' };
  assert.deepEqual(buildRowData(PRICING_CATALOG.columns, { ...stored, amount_czk: '-700', name: 'Early' }, stored), { data: { ...stored, name: 'Early' }, errors: [] });
  assert.equal(buildRowData(PRICING_CATALOG.columns, { amount_czk: '-701', valid_until: 'únor' }, stored).errors.length, 2);
  assert.equal(buildRowData(PRICING_CATALOG.columns, stored).errors.length, 2, 'nový řádek chybu nepřevezme');
});

test('#377 API: uložení, převzetí z ročníku a nový ročník odmítnou chybný ceník', async () => {
  const stamp = Date.now();
  const make = (name) => createForm({ slug: `p377-${name}-${stamp}`, title: `Ceník 377 ${name} ${stamp}` });
  const formIds = [make('zdroj'), make('cil')];
  const [formId, targetId] = formIds;
  try {
    const pricing = findCatalog('pricing', { formId });
    const eb = listRows(pricing.id).find((r) => r.data.code === 'fee_eb');
    const stored = () => listRows(pricing.id).find((r) => r.id === eb.id).data;
    const patch = async (data) => {
      const res = await admin('PATCH', `/api/admin/catalogs/${pricing.id}/rows/${eb.id}`, { data });
      return { status: res.status, body: await res.json() };
    };
    const refused = await patch({ amount_czk: '-700' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /„Cena Kč“ nesmí být záporné číslo/);
    assert.equal((await patch({ valid_until: 'konec ledna' })).status, 400);
    assert.equal((await patch({ amount_czk: '700', valid_until: '31.1.2027' })).status, 200);
    assert.deepEqual([stored().amount_czk, stored().valid_until], [700, '2027-01-31']);

    for (const [slug, data] of [['houses', { name: 'Dům', price_czk: -1 }], ['tshirts', { size: 'M', color: 'Bílé', stock: -1 }]]) {
      const res = await admin('POST', `/api/admin/catalogs/${findCatalog(slug, { formId }).id}/rows`, { data });
      assert.equal(res.status, 400, slug);
      assert.match((await res.json()).error, /nesmí být záporné číslo/);
    }

    // Starší chybný řádek zapsaný před touto kontrolou.
    const corrupt = (catalogId, id, data) => db.prepare('UPDATE catalog_rows SET data = ? WHERE id = ? AND catalog_id = ?').run(JSON.stringify(data), id, catalogId);
    corrupt(pricing.id, eb.id, { ...stored(), amount_czk: -700, valid_until: 'leden' });
    updateRow(pricing.id, listRows(pricing.id).find((r) => r.data.code === 'fee_standard').id, { amount_czk: 900 }, 'Test', { formId });
    invalidateCatalogState(formId);
    assert.deepEqual(getFormPricing(formId).priceList.fees[0], { key: 'eb', label: 'Early Bird', amount: 0, until: '' });

    const editionCount = () => db.prepare('SELECT COUNT(*) AS n FROM forms').get().n;
    const before = editionCount();
    const clone = await admin('POST', '/api/admin/forms', { title: `Klon 377 ${stamp}`, cloneCatalogsFrom: formId });
    const cloneBody = await clone.json();
    if (cloneBody.form) formIds.push(cloneBody.form.id);
    assert.equal(clone.status, 400);
    assert.match(cloneBody.error, /Ceník – „Přihláška Early Bird.*ve zdrojovém ročníku: „Cena Kč“ nesmí být záporné číslo/);
    assert.equal(editionCount(), before);

    assert.equal((await patch({ ...stored(), name: 'Nový název' })).status, 200);
    assert.equal((await patch({ amount_czk: '700', valid_until: '' })).status, 200, 'chybu jde opravit');

    const houses = findCatalog('houses', { formId });
    const house = createRow(houses.id, { name: 'Fara', price_czk: 500 }, 'Test', { formId });
    corrupt(houses.id, house.id, { ...house.data, price_czk: -500 });
    assert.throws(
      () => importFromEdition({ sourceFormId: formId, targetFormId: targetId, parts: ['accommodation'], actor: 'Test' }),
      /Ubytovací objekty – „Fara“ ve zdrojovém ročníku: „Cena Kč“ nesmí být záporné číslo/,
    );
    assert.equal(listRows(findCatalog('houses', { formId: targetId }).id).length, 0);
  } finally {
    for (const id of formIds) deleteForm(id);
  }
});
