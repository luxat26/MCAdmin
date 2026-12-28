// Issue #376: names from the catalog never act as code in the bed map, and the accommodation price and price wave
// the visitor sees equal what the server stores.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db, tx, createForm, deleteForm, getRegistration } from '../src/db.js';
import { findCatalog } from '../src/db/repos/catalogs.repo.js';
import { createRow, updateRow } from '../src/db/repos/catalog-rows.repo.js';
import { appendRowAliases } from '../src/db/repos/catalog-migration.repo.js';
import { pragueToday } from '../src/domain/pricing.js';
import { publicRouter } from '../src/routes/public.js';
import { escapeHtml } from '../public/js/participant/wizard-ui.js';
import { participantAccState, selectBed, clearSelectedBed, renderAccommodationPicker, setServerToday, updateLivePriceTally } from '../public/js/participant/accommodation-picker.js';
import { isStepComplete, resetForAnotherRegistration } from '../public/js/participant.js';
import { selectKioskStaffMode } from '../public/js/kiosk-staff.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';

const NAMES = [
  "U svatého Jana d'Arc", 'Dům "U lípy"', 'Fara & sbor', '<img src=x onerror=alert(1)>', "');alert(1);//",
  'C:\\domy\\n', 'První\ndruhý řádek', 'Žluťoučký kůň &#39; &amp;', '${alert(1)}`',
];
const OWN = { name: 'Vlastní nocleh', price_czk: 200, price_eur: 8, unlimited: true };
const FREE = { name: 'Dojíždím', price_czk: 0, price_eur: 0, unlimited: true };
const HOTEL = { name: 'Hotel', price_czk: 500, price_eur: 20, rooms: [{ name: 'Pokoj 1', beds: 3 }, { name: 'Pokoj 2', beds: 3, price_czk: 700, price_eur: 28 }] };
const NONE = { name: 'Nepotřebuji ubytování', price_czk: 90, price_eur: 4, unlimited: true };
const off = { enabled: false };
const DAY = 86400000;

function addHouses(formId, houses) {
  return houses.map(({ rooms = [], ...house }) => {
    const { id } = createRow('houses', { short_name: '', price_eur: 0, unlimited: false, ...house }, 'Test', { formId });
    for (const room of rooms) createRow('rooms_accommodation', { house: id, audience: 'Kdokoli', ...room }, 'Test', { formId });
    return id;
  });
}

/** Temporary edition with its own houses on live catalogs; `fn` also gets a function that opens its page. */
async function withHouses({ houses, ...edition }, fn) {
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    await withEdition(edition, async (ctx) => {
      const houseIds = addHouses(ctx.formId, houses);
      assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
      await fn({ ...ctx, houseIds, open: (run, opts) => withPage(ctx, async (page) => {
        page.root = page.document.getElementById('accommodationPickerRoot');
        page.control = (key) => page.root.querySelector(`[data-acc="${key}"]`);
        page.click = (key) => page.control(key).dispatchEvent({ type: 'click', bubbles: true });
        page.banner = () => page.root.querySelector('.acc-selection-price')?.textContent;
        page.accRow = () => page.document.getElementById('livePriceBreakdownRoot').textContent.match(/Ubytování \([^]*?\):\s*(\d+ Kč)/)?.[1];
        if (houses.length) page.click('clear');
        await run(page);
      }, { parsePicker: true, ...opts }) });
    });
  } finally {
    await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive });
  }
}

/** Sends the form and checks that the shown price is the stored one. */
async function submitShown(page) {
  const shown = page.price();
  const res = await page.submit();
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([String(res.body.totalPrice), res.row.total_price], [shown, shown]);
  return res;
}

test('#376 escapeHtml převádí i apostrof', () => {
  assert.equal(escapeHtml(`<'"&>`), '&lt;&#39;&quot;&amp;&gt;');
});

test('#376 názvy domů, pokojů a lůžek se zvláštními znaky jdou vybrat a server dostane přesný název', async () => {
  const houses = [
    ...NAMES.map((name) => ({ name, short_name: name, subtitle: name, price_czk: 100, rooms: [{ name, beds: 2 }] })),
    ...NAMES.map((name) => ({ name: `Bez lůžek ${name}`, price_czk: 50, unlimited: true })),
  ];
  await withHouses({ houses }, async ({ open, email }) => {
    await open(async (page) => {
      assert.deepEqual(participantAccState.houses.map((h) => h.name), houses.map((h) => h.name));
      for (const [i, { name, unlimited }] of houses.entries()) {
        page.click(`house:${i}`);
        assert.equal(page.control(`house:${i}`).getAttribute('aria-pressed'), 'true');
        const key = unlimited ? `own:${i}` : `bed:${i}:0:1`;
        const bed = unlimited ? 'Vlastní ubytování' : `${name} / Lůžko 2`;
        const label = () => page.control(key).getAttribute('aria-label');
        if (!unlimited) assert.equal(label(), bed, 'popisek volného lůžka');
        page.click(key);
        if (!unlimited) assert.equal(label(), bed, 'popisek vybraného lůžka');
        assert.deepEqual([page.el('accommodation_house').value, page.el('accommodation_bed').value], [name, bed]);
        const elements = page.root.descendants();
        assert.ok(elements.every((e) => Object.keys(e.attrs).every((a) => !a.startsWith('on'))), 'no inline handler');
        assert.ok(!elements.some((e) => ['IMG', 'SCRIPT'].includes(e.tagName)), 'no element from a name');
        page.click(key);
        assert.deepEqual([page.el('accommodation_house').value, page.el('accommodation_bed').value], ['', ''], 'druhé kliknutí výběr zruší');
        page.click(key);
        page.answer('email', email());
        const { sent, row } = await submitShown(page);
        assert.deepEqual([sent.accommodation_house, sent.accommodation_bed], [name, bed]);
        assert.equal(row.accommodation_house, name);
        assert.equal(row.accommodation_bed.replace(/\s+/g, ' '), bed.replace(/\s+/g, ' '));
      }
    });
  });
});

test('#376 mapa lůžek má jediný posluchač i po překreslení a ovládání zůstává v tlačítkách s fokusem', async () => {
  await withHouses({ houses: [HOTEL, OWN] }, async ({ open }) => {
    await open(async (page) => {
      for (let i = 0; i < 5; i += 1) renderAccommodationPicker();
      assert.equal(page.root.listeners.click.length, 1);
      const controls = page.root.querySelectorAll('[data-acc]');
      assert.ok(controls.length > 6 && controls.every((c) => c.tagName === 'BUTTON' && c.type === 'button'));
      assert.equal(page.control('bed:0:0:1').getAttribute('aria-label'), 'Pokoj 1 / Lůžko 2');

      const press = (key) => { page.control(key).focus(); page.click(key); };
      press('bed:0:0:1');
      assert.equal(page.document.activeElement, page.control('bed:0:0:1'), 'fokus zůstane na lůžku');
      assert.equal(page.document.activeElement.getAttribute('aria-pressed'), 'true');
      press('house:1');
      assert.equal(page.document.activeElement, page.control('house:1'));
      press('clear');
      assert.equal(page.document.activeElement, page.control('house:1'), '„Změnit“ zmizí, fokus jde na zobrazený objekt');
      const outside = page.el('city');
      outside.focus();
      page.click('own:1');
      assert.equal(page.document.activeElement, outside, 'fokus odjinud se nebere');
      page.root.dispatchEvent({ type: 'click', bubbles: true });
    });
  });
});

test('#376 neomezený objekt: karta, výběr, živá cena, shrnutí i uložená cena se shodují v každé cenové vlně', async (t) => {
  const houses = [
    OWN, FREE,
    { name: 'Tělocvična', price_czk: 150, price_eur: 6, unlimited: true, rooms: [{ name: 'Karimatky', beds: 50, price_czk: 999 }] },
    { name: 'Chata', price_czk: 300, price_eur: 12, unlimited: true, rooms: [{ name: 'Vlastní ubytování', beds: 50, price_czk: 120, price_eur: 5 }] },
    NONE,
    HOTEL,
  ];
  const expected = [['own:0', 200, 8], ['own:1', 0, 0], ['own:2', 150, 6], ['own:3', 120, 5], ['own:4', 0, 0], ['bed:5:0:0', 500, 20], ['bed:5:1:0', 700, 28]];
  const past = pragueToday(new Date(Date.now() - 3 * DAY));
  const future = pragueToday(new Date(Date.now() + 3 * DAY));
  const waves = { eb: [future, future, 700], standard: [past, future, 900], late: [past, past, 1100] };
  for (const [wave, [ebUntil, standardUntil, fee]] of Object.entries(waves)) {
    await t.test(wave, async () => {
      await withHouses({ houses, prices: { fee_eb: 700, fee_standard: 900, fee_late: 1100 } }, async ({ formId, open, email }) => {
        const pricing = findCatalog('pricing', { formId });
        for (const row of db.prepare('SELECT id, data FROM catalog_rows WHERE catalog_id = ?').all(pricing.id)) {
          const until = { fee_eb: ebUntil, fee_standard: standardUntil }[JSON.parse(row.data).code];
          if (until) updateRow(pricing.id, row.id, { valid_until: until }, 'Test', { formId });
        }
        await open(async (page) => {
          for (const [key, czk, eur] of expected) {
            const idx = key.split(':')[1];
            page.click(`house:${idx}`);
            page.click(key);
            assert.equal(page.banner(), `(${czk} Kč / ${eur} €)`, key);
            if (key.startsWith('own')) assert.equal(page.control(`house:${idx}`).querySelector('.acc-house-price').textContent, czk ? `${czk} Kč / ${eur} €` : 'Zdarma');
            assert.equal(page.accRow(), `${czk} Kč`);
            assert.equal(page.price(), String(fee + czk));
            page.answer('email', email());
            await submitShown(page);
            assert.ok(page.summary().includes(`Předběžná částka${fee + czk} Kč`), page.summary());
          }
        });
      });
    });
  }
});

test('#376 vypnutý, skrytý nebo zamčený objekt: mapa není vidět, počítá se jen zamčený objekt', async (t) => {
  const when = { field: 'gender', op: 'eq', value: 'Muž' };
  const lock = (field, value) => ({ when, then: [{ action: 'set', field, value, lock: true }] });
  const cases = {
    'jen objekt': { fieldsConfig: { accommodation_house: off } },
    'objekt i lůžko': { fieldsConfig: { accommodation_house: off, accommodation_bed: off } },
    'smazaný objekt': { fieldsConfig: { accommodation_house: { deleted: true } } },
    'povinný vypnutý objekt': { fieldsConfig: { accommodation: { required: true }, accommodation_house: { enabled: false, required: true } } },
    'pravidlo zamyká vypnutý objekt': { fieldsConfig: { accommodation_house: off }, rules: [lock('accommodation_house', OWN.name)] },
    'pravidlo skrývá druhé pole': { fieldsConfig: { accommodation_bed: off }, rules: [{ when, then: [{ action: 'hide', fields: ['accommodation_house'] }] }] },
    'pravidlo zamyká zapnutý placený objekt': { fieldsConfig: { accommodation_bed: off }, rules: [lock('accommodation_house', OWN.name)], house: OWN.name, price: 200 },
    'pravidlo zamyká zapnutý objekt s lůžky': { fieldsConfig: { accommodation_bed: off }, rules: [lock('accommodation_house', 'Hotel')], house: 'Hotel', price: 500 },
    'pravidlo zamyká objekt při povinném zájmu o ubytování': { fieldsConfig: { accommodation: { required: true }, accommodation_bed: off }, rules: [lock('accommodation_house', 'Hotel')], house: 'Hotel', price: 500 },
    'pravidla zamykají objekt i vypnuté lůžko': { fieldsConfig: { accommodation_bed: off }, rules: [lock('accommodation_house', 'Hotel'), lock('accommodation_bed', 'Pokoj 1 / Lůžko 1')], house: 'Hotel', price: 500 },
    'pravidlo zamyká „Nepotřebuji ubytování“': { fieldsConfig: { accommodation_bed: off }, rules: [lock('accommodation_house', NONE.name)], house: NONE.name, wants: 'Ne' },
  };
  for (const [label, { house = '', price = 0, wants = house ? 'Ano' : 'Ne', ...edition }] of Object.entries(cases)) {
    await t.test(label, async () => {
      await withHouses({ houses: [HOTEL, OWN, NONE], ...edition }, async ({ open, post }) => {
        await open(async (page) => {
          page.answer('gender', 'Muž');
          assert.ok(page.root.closest('.lg-rule-hidden'));
          assert.equal(page.accRow(), `${price} Kč`);
          assert.equal((await submitShown(page)).row.accommodation, wants);
        });
        await open(async (page) => {
          page.answer('gender', 'Muž');
          selectBed('Hotel', 'Pokoj 1 / Lůžko 1'); // a choice left over from anywhere must not count either
          assert.equal(page.accRow(), `${price} Kč`);
          const { row } = await submitShown(page);
          assert.deepEqual([row.accommodation, row.accommodation_house, row.accommodation_bed], [wants, house, '']);
          assert.equal(page.summary().includes('Ubytování'), !!house, page.summary());
        });
        // A page opened before this fix sends the whole choice.
        const stale = await post({ gender: 'Muž', accommodation: 'Ano', accommodation_house: 'Hotel', accommodation_bed: 'Pokoj 1 / Lůžko 1' });
        assert.equal(stale.status, 200, JSON.stringify(stale.body));
        assert.deepEqual([stale.row.accommodation_house, stale.body.totalPrice], [house, 1100 + price]);
      });
    });
  }
});

const HOUSE_ERROR = /Vyberte si prosím ubytovací objekt|povinné/;
const houseError = (page) => page.document.getElementById('err-accommodation_house');

test('#376 jen objekt: vybírá se bez lůžek a karta, výběr, živá cena, shrnutí i uložená cena se shodují', async (t) => {
  const FULL = { name: 'Plný dům', price_czk: 250, price_eur: 10, rooms: [{ name: 'Pokoj 9', beds: 1, price_czk: 990 }] };
  const WOMEN = { name: 'Dívčí dům', price_czk: 300, price_eur: 12, rooms: [{ name: 'Pokoj 8', beds: 2, audience: 'Jen ženy' }] };
  const EMPTY = { name: "Dům bez pokojů d'Arc", price_czk: 100, price_eur: 4 };
  const GYM = { name: 'Tělocvična', price_czk: 150, price_eur: 6, unlimited: true, rooms: [{ name: 'Vlastní ubytování', beds: 50, price_czk: 999 }] };
  const houses = [HOTEL, OWN, FREE, NONE, FULL, WOMEN, EMPTY, GYM];
  const lockBed = [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'set', field: 'accommodation_bed', value: 'Pokoj 2 / Lůžko 1', lock: true }] }];
  const cases = {
    'vypnuté lůžko': { fieldsConfig: { accommodation_bed: off } },
    'smazané lůžko': { fieldsConfig: { accommodation_bed: { deleted: true } } },
    'povinný objekt': { fieldsConfig: { accommodation_house: { required: true }, accommodation_bed: { enabled: false, required: true } } },
    'pravidlo zamyká vypnuté lůžko': { fieldsConfig: { accommodation_bed: off }, rules: lockBed },
  };
  for (const [label, edition] of Object.entries(cases)) {
    await t.test(label, async () => {
      await withHouses({ houses, ...edition }, async ({ formId, open, email, post }) => {
        db.prepare("INSERT INTO registrations (form_id, first_name, accommodation_house, accommodation_bed, created_at, updated_at) VALUES (?, 'Test', 'Plný dům', 'Pokoj 9 / Lůžko 1', '2027-01-01', '2027-01-01')").run(formId);
        await open(async (page) => {
          page.answer('gender', 'Muž');
          assert.equal(participantAccState.houses[4].freeBeds, 0);
          assert.ok(!page.root.closest('.lg-rule-hidden'));
          for (const [i, { name, price_czk: czk, price_eur: eur }] of houses.entries()) {
            const [priceCzk, priceEur] = name === NONE.name ? [0, 0] : [czk, eur];
            page.click(`house:${i}`);
            const tile = page.control(`house:${i}`);
            assert.equal(tile.querySelector('.acc-house-price').textContent, priceCzk ? `${priceCzk} Kč / ${priceEur} €` : 'Zdarma', name);
            assert.equal(tile.querySelector('.acc-house-cap').textContent, houses[i].unlimited ? 'Neomezeno' : '', name);
            assert.equal(page.root.querySelectorAll('.acc-bed-item').length, 0);
            assert.equal(page.root.querySelectorAll('.acc-rooms-canvas').length, 1);
            assert.equal(page.root.querySelectorAll('[data-acc]').filter((c) => !/^(house:|clear)/.test(c.dataset.acc)).length, 1);
            assert.doesNotMatch(page.root.querySelector('.acc-rooms-canvas').textContent, /nocleh sami/);
            page.click(`own:${i}`);
            assert.deepEqual([page.el('accommodation_house').value, page.el('accommodation_bed').value, page.el('accommodation').checked], [name, '', name !== NONE.name]);
            assert.equal(page.banner(), `(${priceCzk} Kč / ${priceEur} €)`, name);
            assert.doesNotMatch(page.root.querySelector('.acc-selection-info').textContent, /•|lůžko|Vlastní ubytování/);
            assert.equal(page.accRow(), `${priceCzk} Kč`);
            assert.equal(page.price(), String(1100 + priceCzk));
            page.answer('email', email());
            const { sent, row } = await submitShown(page);
            assert.equal('accommodation_bed' in sent, false);
            assert.deepEqual([row.accommodation, row.accommodation_house, row.accommodation_bed], [name === NONE.name ? 'Ne' : 'Ano', name, '']);
            assert.match(page.summary(), new RegExp(`Ubytování${name}Předběžná částka${1100 + priceCzk} Kč`));
          }
        });
        // A page opened before this change may still send a bed.
        const stale = await post({ gender: 'Muž', accommodation: 'Ano', accommodation_house: 'Hotel', accommodation_bed: 'Pokoj 2 / Lůžko 1' });
        assert.equal(stale.status, 200, JSON.stringify(stale.body));
        assert.deepEqual([stale.row.accommodation_house, stale.row.accommodation_bed, stale.body.totalPrice], ['Hotel', '', 1600]);
      });
    });
  }
});

test('#376 jen objekt: zámek, který závisí na výběru ubytování, nechá účastníka volbu změnit', async (t) => {
  const GYM = { name: 'Tělocvična', price_czk: 150, price_eur: 6, unlimited: true };
  const lockGym = (...when) => ({ when: when.length > 1 ? { any: when } : when[0], then: [{ action: 'set', field: 'accommodation_house', value: GYM.name, lock: true }] });
  const is = (field, value) => ({ field, op: 'eq', value });
  const wantsStay = is('accommodation', 'Ano');
  const isHotel = is('accommodation_house', 'Hotel');
  // [rules, house charged when nothing is chosen, house stored after choosing Hotel]
  const cases = {
    'objekt prázdný': [[lockGym({ field: 'accommodation_house', op: 'empty' })], GYM.name, HOTEL.name],
    'zájem o ubytování': [[lockGym(wantsStay)], '', GYM.name],
    'zvolený objekt': [[lockGym(isHotel)], '', GYM.name],
    'zájem i zvolený objekt': [[lockGym(wantsStay), lockGym(isHotel)], '', GYM.name],
    'skupina podmínek': [[lockGym(is('gender', 'Žena'), isHotel)], '', GYM.name],
    'přes jiné pravidlo': [[{ when: { field: 'accommodation_house', op: 'not_empty' }, then: [{ action: 'hide', fields: ['gender'] }] }, lockGym({ field: 'gender', op: 'empty' })], '', GYM.name, GYM.name],
    'přes nedostupné interní pole se neuplatní': [[{ when: { field: 'accommodation_house', op: 'not_empty' }, then: [{ action: 'set', field: 'referral', value: 'Web', lock: true }] }, lockGym(is('referral', 'Web'))], '', HOTEL.name, NONE.name],
    'nezávislý zámek a sleva podle zájmu': [[lockGym(is('gender', 'Muž')), { when: wantsStay, then: [{ action: 'discount', label: 'Sleva', amount: 40 }] }], GYM.name, GYM.name, GYM.name, 40],
  };
  const price = { '': 0, [HOTEL.name]: 500, [GYM.name]: 150, [NONE.name]: 0 };
  for (const [label, [rules, empty, afterHotel, afterNone = NONE.name, discount = 0]] of Object.entries(cases)) {
    await t.test(label, async () => {
      await withHouses({ houses: [HOTEL, GYM, NONE], fieldsConfig: { accommodation_bed: off }, rules }, async ({ open, email }) => {
        await open(async (page) => {
          page.answer('gender', 'Muž');
          const check = (house) => {
            assert.ok(!page.root.closest('.lg-rule-hidden'), 'výběr zůstává vidět');
            assert.equal(page.accRow(), `${price[house]} Kč`);
          };
          check(empty);
          page.click('own:0');
          check(afterHotel);
          const first = await submitShown(page);
          assert.deepEqual([first.row.accommodation, first.row.accommodation_house, first.body.totalPrice], ['Ano', afterHotel, 1100 + price[afterHotel] - discount]);
          page.click('house:2');
          page.click('own:2');
          check(afterNone);
          page.answer('email', email());
          const second = await submitShown(page);
          assert.deepEqual([second.row.accommodation, second.row.accommodation_house, second.body.totalPrice], ['Ne', afterNone, 1100 + price[afterNone]]);
          page.click('clear');
          check(empty);
        });
      });
    });
  }
});

test('#376 jen objekt: povinný zájem o ubytování platí, jen když na něj účastník může odpovědět', async () => {
  const fieldsConfig = { accommodation: { required: true }, accommodation_bed: off };
  const rules = [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'set', field: 'accommodation_house', value: NONE.name, lock: true }] }];
  await withHouses({ houses: [HOTEL, NONE], fieldsConfig, rules }, async ({ open, post }) => {
    await open(async (page) => {
      page.answer('gender', 'Muž');
      assert.ok(page.root.closest('.lg-rule-hidden'));
      const { row } = await submitShown(page);
      assert.deepEqual([row.accommodation, row.accommodation_house], ['Ne', NONE.name]);
    });
    const unanswered = await post({ gender: 'Žena', accommodation: 'Ne', accommodation_house: 'Hotel' });
    assert.deepEqual([unanswered.status, Object.keys(unanswered.body.errors)], [400, ['accommodation']]);
  });
});

test('#376 jen objekt: přejmenované „Nepotřebuji ubytování“ zůstává bez ceny a bez zájmu o ubytování', async () => {
  await withHouses({ houses: [NONE, HOTEL], fieldsConfig: { accommodation_bed: off } }, async ({ formId, houseIds, open }) => {
    const catalog = findCatalog('houses', { formId });
    updateRow(catalog.id, houseIds[0], { name: 'Bydlím doma' }, 'Test', { formId });
    tx(() => appendRowAliases(houseIds[0], 'name', [NONE.name]));
    assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
    await open(async (page) => {
      assert.equal(participantAccState.houses[0].id, 'nepotrebuji');
      page.click('own:0');
      assert.equal(page.banner(), '(0 Kč / 0 €)');
      const { row } = await submitShown(page);
      assert.deepEqual([row.accommodation, row.accommodation_house], ['Ne', 'Bydlím doma']);
    });
  });
});

test('#376 jen objekt: „Nepotřebuji ubytování“ změněné na skutečný dům stojí jeho cenu', async () => {
  await withHouses({ houses: [NONE, OWN], fieldsConfig: { accommodation_bed: off } }, async ({ formId, houseIds, open }) => {
    updateRow(findCatalog('houses', { formId }).id, houseIds[0], { name: 'Fara', price_czk: 300, price_eur: 12, unlimited: false }, 'Test', { formId });
    createRow('rooms_accommodation', { house: houseIds[0], name: 'Pokoj 1', beds: 4, audience: 'Kdokoli', price_czk: 700 }, 'Test', { formId });
    tx(() => appendRowAliases(houseIds[0], 'name', [NONE.name]));
    await open(async (page) => {
      assert.equal(participantAccState.houses[0].id, 'nepotrebuji');
      page.click('own:0');
      assert.equal(page.control('house:0').querySelector('.acc-house-price').textContent, '300 Kč / 12 €');
      assert.equal(page.banner(), '(300 Kč / 12 €)');
      assert.equal(page.accRow(), '300 Kč');
      const { row, body } = await submitShown(page);
      assert.deepEqual([row.accommodation, row.accommodation_house, body.totalPrice], ['Ano', 'Fara', 1400]);
    });
  });
});

test('#376 jen objekt: chybějící výběr stránka ukáže a povinný objekt vynutí i server', async () => {
  const fieldsConfig = { accommodation_house: { required: true }, accommodation_bed: off };
  await withHouses({ houses: [HOTEL, OWN], fieldsConfig }, async ({ open, post }) => {
    await open(async (page) => {
      const accStep = 1;
      assert.equal(isStepComplete(accStep), false);
      await assert.rejects(page.submit(), /not sent/);
      assert.match(houseError(page).textContent, HOUSE_ERROR);
      assert.ok(houseError(page).classList.contains('visible'));
      page.click('own:0');
      assert.equal(houseError(page).textContent, '');
      assert.equal(isStepComplete(accStep), true);
      page.click('own:0');
      assert.equal(page.el('accommodation_house').value, '', 'druhé kliknutí výběr zruší');
      assert.equal(page.accRow(), '0 Kč');
      page.click('own:0');
      await submitShown(page);
      await resetForAnotherRegistration();
      assert.equal(isStepComplete(accStep), false);
    });
    const missing = await post({});
    assert.equal(missing.status, 400);
    assert.deepEqual(Object.keys(missing.body.errors), ['accommodation_house']);
  });
});

test('#376 jen objekt: ročník bez objektů a objekt archivovaný během vyplňování', async () => {
  const fieldsConfig = { accommodation_house: { required: true }, accommodation_bed: off };
  await withHouses({ houses: [], fieldsConfig }, async ({ open }) => {
    await open(async (page) => {
      clearSelectedBed();
      const { row } = await submitShown(page);
      assert.deepEqual([row.accommodation, row.accommodation_house], ['Ne', '']);
    });
  });
  await withHouses({ houses: [HOTEL, OWN], fieldsConfig }, async ({ formId, houseIds, open }) => {
    await open(async (page) => {
      page.click('own:0');
      assert.equal((await admin('POST', `/api/admin/catalogs/houses/rows/${houseIds[0]}/archive?formId=${formId}`, { archived: true })).status, 200);
      const res = await page.submit();
      assert.ok(res.status === 400 || res.status === 409, JSON.stringify(res));
      assert.ok(houseError(page).textContent, 'chyba je u výběru vidět');
      page.click('own:0'); // the archived house is gone from the new offer (#484)
      assert.equal(houseError(page).textContent, '');
      assert.equal((await submitShown(page)).row.accommodation_house, OWN.name);
    });
  });
});

test('#376 objekt i lůžko zapnuté: bez lůžka se limitovaný objekt neuloží', async () => {
  await withHouses({ houses: [HOTEL, OWN] }, async ({ open, post }) => {
    await open(async (page) => {
      page.click('house:0');
      assert.ok(!page.control('own:0'));
      assert.equal(page.root.querySelectorAll('.acc-bed-item').length, 6);
      assert.equal(page.control('house:0').querySelector('.acc-house-cap').textContent, '6 volných');
    });
    const res = await post({ accommodation: 'Ano', accommodation_house: 'Hotel' });
    assert.deepEqual([res.status, Object.keys(res.body.errors)], [400, ['accommodation_bed']]);
  });
});

test('#376 pravidlo zamyká objekt starým názvem: stránka počítá a ukazuje nový jako server', async () => {
  const rules = [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'set', field: 'accommodation_house', value: 'STARÝ název', lock: true }] }];
  await withHouses({ houses: [OWN, HOTEL], rules }, async ({ houseIds, open }) => {
    tx(() => appendRowAliases(houseIds[0], 'name', ['Starý název']));
    await open(async (page) => {
      page.click('own:0');
      page.answer('gender', 'Muž');
      assert.equal(page.accRow(), '200 Kč');
      const { row } = await submitShown(page);
      assert.equal(row.accommodation_house, OWN.name);
      assert.ok(page.summary().includes(`Ubytování${OWN.name}`), page.summary());
    });
  });
});

/** Runs `fn` with the process in UTC, as if on a server without a time zone, and with a fake clock. */
async function withClock(iso, fn) {
  const { TZ } = process.env;
  process.env.TZ = 'UTC';
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  try {
    await fn((next) => mock.timers.setTime(new Date(next).getTime()));
  } finally {
    mock.timers.reset();
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  }
}

test('#376 datum v Praze kolem půlnoci, změny času a konce roku nezávisí na pásmu procesu', async () => {
  const cases = {
    '2027-01-31T22:59:59Z': '2027-01-31', '2027-01-31T23:00:00Z': '2027-02-01',
    '2027-07-31T21:59:59Z': '2027-07-31', '2027-07-31T22:00:00Z': '2027-08-01',
    '2027-03-27T22:59:59Z': '2027-03-27', '2027-03-27T23:00:00Z': '2027-03-28', '2027-03-28T21:59:59Z': '2027-03-28', '2027-03-28T22:00:00Z': '2027-03-29',
    '2027-10-30T21:59:59Z': '2027-10-30', '2027-10-30T22:00:00Z': '2027-10-31', '2027-10-31T22:59:59Z': '2027-10-31', '2027-10-31T23:00:00Z': '2027-11-01',
    '2026-12-31T22:59:59Z': '2026-12-31', '2026-12-31T23:00:00Z': '2027-01-01',
  };
  for (const [iso, day] of Object.entries(cases)) {
    await withClock(iso, () => assert.equal(pragueToday(), day, iso));
    assert.equal(pragueToday(new Date(iso)), day, iso);
  }
});

test('#376 server v pásmu UTC účtuje cenovou vlnu podle pražského data a posílá ho stránce', async () => {
  const slug = `vlna-376-${Date.now()}`;
  const formId = createForm({ slug, title: 'Vlna', fieldsConfig: {} });
  const server = express().use(publicRouter).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => { server.once('listening', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const pricing = findCatalog('pricing', { formId });
    const values = { fee_eb: { amount_czk: '700', valid_until: '2027-01-31' }, fee_standard: { amount_czk: '900' } };
    for (const row of db.prepare('SELECT id, data FROM catalog_rows WHERE catalog_id = ?').all(pricing.id)) {
      const input = values[JSON.parse(row.data).code];
      if (input) updateRow(pricing.id, row.id, input, 'Test', { formId });
    }
    const ids = [];
    await withClock('2027-01-31T22:59:59Z', async (setTime) => {
      for (const [iso, today, price] of [['2027-01-31T22:59:59Z', '2027-01-31', 700], ['2027-01-31T23:00:00Z', '2027-02-01', 900]]) {
        setTime(iso);
        assert.equal((await (await fetch(`${base}/api/forms/${slug}`)).json()).today, today);
        const res = await fetch(`${base}/api/register`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Vlna', email: `vlna376.${price}@test.local`, accommodation_house: 'Nepotřebuji ubytování', accommodation_bed: 'Bez ubytování' }),
        });
        const body = await res.json();
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.equal(body.totalPrice, price, iso);
        ids.push(body.internalId);
      }
    });
    assert.deepEqual(ids.map((id) => getRegistration(id).total_price), ['700', '900'], 'uložené přihlášky se nepřeceňují');
  } finally {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    deleteForm(formId);
  }
});

test('#376 stránka: vlna podle data serveru, i když zůstane otevřená přes půlnoc nebo datum v odpovědi chybí', async () => {
  const fees = [{ key: 'eb', label: 'Early Bird', amount: 700, until: '2027-01-31' }, { key: 'standard', label: 'Standard', amount: 900, until: '' }, { key: 'late', label: 'Late', amount: null, until: '' }];
  const priceList = { fees, saturdayFee: 300, discounts: {}, mealPrices: {}, mealPlan: {}, specialDiet: 0, tshirt: 0 };
  const total = { value: '' };
  const original = { ...participantAccState };
  globalThis.document = { getElementById: (id) => (id === 'participantForm' ? { elements: { total_price: total } } : null) };
  const shown = () => { updateLivePriceTally(); return Number(total.value); };
  try {
    Object.assign(participantAccState, { houses: [], pricing: { priceList, specialDiets: [] } });
    await withClock('2027-01-31T22:30:00Z', (setTime) => {
      setServerToday('2027-01-31');
      assert.equal(shown(), 700);
      setTime('2027-01-31T23:00:00Z');
      assert.equal(shown(), 900, 'otevřená přes půlnoc');
      setServerToday('2027-01-31');
      assert.equal(shown(), 700, 'rozhoduje datum serveru, ne prohlížeče');
      for (const missing of [undefined, null, '', 'nesmysl']) {
        setServerToday(missing);
        assert.equal(shown(), 900, 'bez data ze serveru pražské datum prohlížeče');
      }
    });
    await withClock('2030-06-01T12:00:00Z', (setTime) => {
      setServerToday('2027-01-31');
      assert.equal(shown(), 700, 'špatně nastavené hodiny');
      setTime('2030-06-02T12:00:00Z');
      assert.equal(shown(), 900);
    });
  } finally {
    Object.assign(participantAccState, original);
    delete globalThis.document;
  }
});

test('#376 stránka použije datum z odpovědi serveru', async () => {
  const prices = { fee_eb: 700, fee_standard: 900 };
  await withHouses({ houses: [FREE], prices }, async ({ formId, open }) => {
    const pricing = findCatalog('pricing', { formId });
    const eb = db.prepare("SELECT id FROM catalog_rows WHERE catalog_id = ? AND json_extract(data, '$.code') = 'fee_eb'").get(pricing.id);
    updateRow(pricing.id, eb.id, { valid_until: '2001-01-31' }, 'Test', { formId });
    const priceOn = async (change) => {
      let price;
      await open((page) => { price = page.price(); }, { onForm: change });
      return price;
    };
    assert.equal(await priceOn((meta) => { assert.equal(meta.today, pragueToday()); return meta; }), '900');
    assert.equal(await priceOn((meta) => ({ ...meta, today: '2001-01-31' })), '700');
    assert.equal(await priceOn(({ today, ...meta }) => meta), '900');
  });
});

test('#376 kiosek: režim obsluhy se do obsluhy kliknutí předává jako data, ne jako kód', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../public/js/kiosk-staff.js', import.meta.url), 'utf8'));
  assert.equal(typeof selectKioskStaffMode, 'function');
  assert.match(src, /data-mode-slug="\$\{slugEsc\}" onclick="selectKioskStaffMode\(this\.dataset\.modeSlug\)"/);
});
