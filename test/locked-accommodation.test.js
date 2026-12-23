// Issue #385: accommodation locked by a rule. The page reads the locked place like the server does and never asks
// for a choice that the lock leaves impossible.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { participantAccState } from '../public/js/participant/accommodation-picker.js';
import { isStepComplete, onSubmitParticipantForm } from '../public/js/participant.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';

const UNAVAILABLE = /Určené ubytování teď není k dispozici, obraťte se prosím na organizátory\./;
const HOUSE = 'accommodation_house';
const BED = 'accommodation_bed';
const lock = (field, value) => ({ action: 'set', field, value, lock: true });
const men = (...then) => ({ when: { field: 'gender', op: 'eq', value: 'Muž' }, then });
const locks = (house, bed) => [men(...(house === undefined ? [] : [lock(HOUSE, house)]), ...(bed === undefined ? [] : [lock(BED, bed)]))];
const required = (...keys) => Object.fromEntries(keys.map((k) => [k, { enabled: true, required: true }]));

let wasLive = false;
before(async () => {
  wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
});
after(async () => { await (await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive })).text(); });

const HOUSES = [
  { name: 'Hotel', rooms: [{ name: 'Pokoj 1', beds: 2 }] },
  { name: 'Fara', rooms: [{ name: 'Pokoj 1', beds: 2 }, { name: 'Pokoj - 2', beds: 1 }, { name: 'Tělocvična', beds: 3, noBedChoice: true }] },
];
const STAN = { name: 'Vlastní stan', unlimited: true };
const NO_LODGING = { name: 'Nepotřebuji ubytování', unlimited: true };

/** Opens the page of an edition with the given houses; `taken` are places of earlier registrations. */
async function withLock({ rules, houses = HOUSES, fieldsConfig = {}, taken = [], layoutMode = 'single' }, fn) {
  await withEdition({ rules, fieldsConfig }, async (ctx) => {
    db.prepare('UPDATE forms SET layout_mode = ? WHERE id = ?').run(layoutMode, ctx.formId);
    for (const { rooms = [], unlimited = false, name } of houses) {
      const { id } = createRow('houses', { name, short_name: '', price_czk: 100, price_eur: 4, unlimited }, 'Test', { formId: ctx.formId });
      for (const room of rooms) createRow('rooms_accommodation', { house: id, audience: 'Kdokoli', ...room }, 'Test', { formId: ctx.formId });
    }
    ctx.take = async (house, bed, gender = 'Žena') => {
      const res = await ctx.post({ accommodation: 'Ano', [HOUSE]: house, [BED]: bed, gender });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    for (const place of taken) await ctx.take(...place);
    await withPage(ctx, async (page) => {
      page.fillBasics();
      const picker = page.document.getElementById('accommodationPickerRoot');
      page.pickerHidden = () => !!picker.closest('.lg-rule-hidden');
      page.banner = () => page.document.querySelector('.acc-selection-info').textContent;
      page.places = () => participantAccState.houses.flatMap((h, i) => {
        const tile = page.document.querySelector(`[data-acc="house:${i}"]`);
        if (tile.disabled) return [];
        tile.click();
        return picker.querySelectorAll('[data-acc]').filter((b) => /^(bed|own):/.test(b.dataset.acc) && !b.disabled).map((b) => b.dataset.acc);
      });
      page.pick = (key) => {
        page.document.querySelector(`[data-acc="house:${key.split(':')[1]}"]`).click();
        page.document.querySelector(`[data-acc="${key}"]`).click();
      };
      page.accError = () => {
        const el = page.document.getElementById(`err-${BED}`);
        return el.classList.contains('visible') ? el.textContent : '';
      };
      page.errorBanner = () => page.document.getElementById('errorBanner').textContent;
      await fn(page, ctx);
    }, { parsePicker: true, fill: false });
  });
}

const stored = (row) => [row.accommodation, row[HOUSE] || '', row[BED] || ''];

const nothingToChoose = {
  'prázdný objekt': { rules: locks(''), stored: ['Ne', '', ''] },
  'prázdný objekt i lůžko': { rules: locks('', ''), stored: ['Ne', '', ''] },
  'prázdný objekt, povinný zájem o ubytování': { rules: locks(''), fieldsConfig: required('accommodation'), stored: ['Ano', '', ''] },
  'prázdný objekt, povinné lůžko': { rules: locks(''), fieldsConfig: required(BED), stored: ['Ne', '', 'Bez ubytování'] },
  'prázdný objekt, vše obsazené': { rules: locks(''), houses: [{ name: 'Hotel', rooms: [{ name: 'Pokoj 1', beds: 1 }] }], taken: [['Hotel', 'Pokoj 1 / Lůžko 1']], stored: ['Ne', '', ''] },
};
for (const [label, { stored: expected, ...edition }] of Object.entries(nothingToChoose)) {
  for (const layoutMode of ['steps', 'single']) {
    test(`#385 ${layoutMode}: ${label} – není z čeho vybírat, výběr zmizí a přihláška odejde`, async () => {
      await withLock({ ...edition, layoutMode }, async (page) => {
        const [free] = page.places();
        if (free) page.pick(free); // an earlier choice must not get into the registration
        page.answer('gender', 'Muž');
        assert.equal(page.pickerHidden(), true);
        const { status, row } = await page.submit();
        assert.deepEqual([status, ...stored(row)], [200, ...expected]);
      });
    });
  }
}

const readable = {
  'společná místnost s číslem místa': { rules: locks('Fara', 'Tělocvična / Lůžko 3'), places: ['bed:1:2:0'], bed: 'Tělocvična / Lůžko 1' },
  'společná místnost bez čísla': { rules: locks('Fara', 'tělocvična'), places: ['bed:1:2:0'], bed: 'Tělocvična / Lůžko 1' },
  'mezery navíc': { rules: locks('Fara', 'Pokoj 1  /  Lůžko 1'), places: ['bed:1:0:0'], bed: 'Pokoj 1 / Lůžko 1' },
  'velikost písmen a mezery kolem': { rules: locks(' FARA ', ' POKOJ 1 / LŮŽKO 2 '), places: ['bed:1:0:1'], bed: 'Pokoj 1 / Lůžko 2' },
  'název pokoje s pomlčkou': { rules: locks('Fara', 'Pokoj - 2 / Lůžko 1'), places: ['bed:1:1:0'], bed: 'Pokoj 2 / Lůžko 1' },
  'jen lůžko, objekt volí účastník': { rules: locks(undefined, 'pokoj 1 / lůžko 2'), places: ['bed:0:0:1', 'bed:1:0:1'], pick: 'bed:1:0:1', bed: 'Pokoj 1 / Lůžko 2' },
  'zamčený objekt, povinný zájem o ubytování': { rules: locks('Fara'), fieldsConfig: required('accommodation', HOUSE, BED), places: ['bed:1:0:0', 'bed:1:0:1', 'bed:1:1:0', 'bed:1:2:0'], bed: 'Pokoj 1 / Lůžko 1' },
};
for (const [label, { places, pick = places[0], bed, ...edition }] of Object.entries(readable)) {
  test(`#385 zamčené místo čte stránka jako server: ${label}`, async () => {
    await withLock(edition, async (page) => {
      page.answer('gender', 'Muž');
      assert.deepEqual(page.places(), places);
      await onSubmitParticipantForm({ preventDefault() {} });
      assert.equal(page.posts.length, 0);
      assert.match(page.accError(), /Vyberte si prosím|Toto pole je povinné/);
      page.pick(pick);
      const { status, row } = await page.submit();
      assert.deepEqual([status, ...stored(row)], [200, 'Ano', 'Fara', bed]);
    });
  });
}

const unlimited = {
  'objekt bez lůžek a jakékoli lůžko': { rules: locks('Vlastní stan', 'Pokoj 9 / Lůžko 9'), places: ['own:2'], stored: ['Ano', 'Vlastní stan', 'Pokoj 9 / Lůžko 9'] },
  'prázdné lůžko pustí jen objekty bez lůžek': { rules: locks(undefined, ''), places: ['own:2', 'own:3'], stored: ['Ano', 'Vlastní stan', ''] },
  '„Bez ubytování“ platí jen bez noclehu': { rules: locks(undefined, 'Bez ubytování'), places: ['own:3'], stored: ['Ne', 'Nepotřebuji ubytování', 'Bez ubytování'] },
  'bez noclehu a povinný zájem': { rules: locks('Nepotřebuji ubytování'), fieldsConfig: required('accommodation'), places: ['own:3'], stored: ['Ano', 'Nepotřebuji ubytování', 'Bez ubytování'] },
};
for (const [label, { places, stored: expected, ...edition }] of Object.entries(unlimited)) {
  test(`#385 zámek a objekty bez lůžek: ${label}`, async () => {
    await withLock({ ...edition, houses: [...HOUSES, STAN, NO_LODGING] }, async (page) => {
      page.answer('gender', 'Muž');
      assert.deepEqual(page.places(), places);
      page.pick(places[0]);
      const { status, row } = await page.submit();
      assert.deepEqual([status, ...stored(row)], [200, ...expected]);
    });
  });
}

const refused = {
  'neexistující nebo archivovaný objekt': { rules: locks('Zámek') },
  'neexistující lůžko': { rules: locks('Fara', 'Pokoj 1 / Lůžko 9') },
  'celý pokoj místo lůžka': { rules: locks('Fara', 'Pokoj 1') },
  'obsazené lůžko': { rules: locks('Fara', 'Pokoj 1 / Lůžko 2'), taken: [['Fara', 'Pokoj 1 / Lůžko 2']] },
  'prázdné lůžko v objektu s lůžky': { rules: locks('Fara', '') },
  'obsazený objekt': { rules: locks('Hotel'), taken: [['Hotel', 'Pokoj 1 / Lůžko 1'], ['Hotel', 'Pokoj 1 / Lůžko 2']] },
};
for (const [label, edition] of Object.entries(refused)) {
  test(`#385 co server odmítne, stránka nechce vybírat, ale řekne pravdu: ${label}`, async () => {
    await withLock(edition, async (page) => {
      page.pick(label === 'obsazený objekt' ? 'bed:1:0:0' : 'bed:0:0:0');
      page.answer('gender', 'Muž');
      assert.deepEqual(page.places(), []);
      assert.match(page.banner(), UNAVAILABLE);
      const { status } = await page.submit();
      assert.ok([400, 409].includes(status));
      assert.match(page.accError(), UNAVAILABLE);
      assert.match(page.errorBanner(), UNAVAILABLE);

      page.answer('gender', 'Žena');
      assert.deepEqual([page.accError(), page.errorBanner()], ['', ''], 'chyba zmizí hned');
      const { status: later } = await page.submit();
      assert.equal(later, 200, 'odemčením se původní volba vrátí');
    });
  });
}

const onSaturday = (house, bed) => locks(house, bed).map((r) => ({ ...r, when: { field: 'ticket_type', op: 'eq', value: 'Sobotár' } }));
const GENDER_HINT = /Volné místo v určeném ubytování je jen pro ženy\. Zkontrolujte prosím pohlaví/;
const GIRLS = { name: 'Dívčí', rooms: [{ name: 'Pokoj 1', beds: 2, audience: 'Jen ženy' }] };
const MIXED = { name: 'Dívčí', rooms: [...GIRLS.rooms, { name: 'Pokoj 2', beds: 1, audience: 'Jen muži' }] };
const byGender = {
  'jen objekt': { rules: onSaturday('Dívčí'), house: GIRLS, message: GENDER_HINT },
  'objekt i lůžko': { rules: onSaturday('Dívčí', 'Pokoj 1 / Lůžko 1'), house: GIRLS, message: /Pokoj „Pokoj 1“ je určen jen pro ženy\. Zkontrolujte prosím pohlaví/ },
  'mužské místo je plné, ženské volné': { rules: onSaturday('Dívčí'), house: MIXED, taken: [['Dívčí', 'Pokoj 2 / Lůžko 1', 'Muž']], message: GENDER_HINT },
};
for (const [label, { house, message, ...edition }] of Object.entries(byGender)) {
  for (const gender of ['', 'Muž']) {
    test(`#385 zamčené místo brání jen pohlaví (${gender || 'nevyplněné'}): ${label}`, async () => {
      await withLock({ ...edition, houses: [...HOUSES, house] }, async (page) => {
        if (gender) page.answer('gender', gender);
        page.answer('ticket_type', 'Sobotár');
        assert.match(page.banner(), GENDER_HINT);
        assert.equal((await page.submit()).status, 400);
        for (const text of [page.accError(), page.errorBanner()]) {
          assert.match(text, message);
          assert.doesNotMatch(text, UNAVAILABLE);
        }
        page.answer('gender', 'Žena');
        assert.equal(page.accError(), '', 'opravené pohlaví chybu smaže');
        page.pick('bed:2:0:0');
        const { status, row } = await page.submit();
        assert.deepEqual([status, ...stored(row)], [200, 'Ano', 'Dívčí', 'Pokoj 1 / Lůžko 1']);
      });
    });
  }
}

test('#385 volné místo nezbylo pro nikoho nebo se pohlaví nevyplňuje: určené ubytování není k dispozici', async () => {
  const taken = [['Dívčí', 'Pokoj 1 / Lůžko 1'], ['Dívčí', 'Pokoj 1 / Lůžko 2'], ['Dívčí', 'Pokoj 2 / Lůžko 1', 'Muž']];
  for (const edition of [{ houses: [MIXED], taken }, { houses: [GIRLS], fieldsConfig: { gender: { enabled: false } } }]) {
    await withLock({ rules: onSaturday('Dívčí'), ...edition }, async (page) => {
      page.answer('ticket_type', 'Sobotár');
      assert.match(page.banner(), UNAVAILABLE);
      assert.equal((await page.submit()).status, 400);
      assert.match(page.accError(), UNAVAILABLE);
    });
  }
});

test('#385 zamčené lůžko, které v žádném objektu není, odeslání neblokuje a dřívější volba se neodešle', async () => {
  for (const bed of ['', 'Pokoj 99 / Lůžko 1']) {
    await withLock({ rules: locks(undefined, bed) }, async (page) => {
      page.pick('bed:0:0:0');
      page.answer('gender', 'Muž');
      const { status, row } = await page.submit();
      assert.deepEqual([status, row[HOUSE] || '', row[BED] || ''], [200, '', bed]);
    });
  }
});

test('#385 zamčené lůžko obsadí někdo jiný před odesláním: po odmítnutí zmizí volba i výzva k výběru', async () => {
  await withLock({ rules: locks('Fara', 'Pokoj 1 / Lůžko 2') }, async (page, ctx) => {
    page.answer('gender', 'Muž');
    page.pick('bed:1:0:1');
    await ctx.take('Fara', 'Pokoj 1 / Lůžko 2');
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await page.submit()).status, 409);
      assert.match(page.accError(), UNAVAILABLE);
      assert.match(page.banner(), UNAVAILABLE);
    }
  });
});

test('#385 místo v zamčeném objektu se uvolní: po odmítnutí ho jde vybrat a odeslat', async () => {
  const taken = [['Hotel', 'Pokoj 1 / Lůžko 1'], ['Hotel', 'Pokoj 1 / Lůžko 2']];
  await withLock({ rules: locks('Hotel'), taken }, async (page, ctx) => {
    page.answer('gender', 'Muž');
    db.prepare("UPDATE registrations SET accommodation_house = '', accommodation_bed = '' WHERE form_id = ? AND accommodation_bed = 'Pokoj 1 / Lůžko 2'").run(ctx.formId);
    assert.equal((await page.submit()).status, 400);
    assert.match(page.accError(), /Vyberte si prosím/);
    page.pick('bed:0:0:1');
    assert.equal((await page.submit()).status, 200);
  });
});

test('#385 pravidlo závislé na ubytování a prázdný zamčený objekt: plná kapacita odeslání neblokuje', async () => {
  const rules = [...locks(''), { when: { field: HOUSE, op: 'eq', value: 'Fara' }, then: [{ action: 'hide', fields: ['city'] }] }];
  const houses = [{ name: 'Hotel', rooms: [{ name: 'Pokoj 1', beds: 1 }] }];
  await withLock({ rules, houses, taken: [['Hotel', 'Pokoj 1 / Lůžko 1']] }, async (page) => {
    page.answer('gender', 'Muž');
    assert.equal((await page.submit()).status, 200);
  });
});

test('#385 cena a sleva se řídí tím, co se se zámkem odešle', async () => {
  const rules = [...locks('Fara'), { when: { field: HOUSE, op: 'eq', value: 'Hotel' }, then: [{ action: 'discount', amount: 50, label: 'Hotel' }] }];
  await withLock({ rules }, async (page) => {
    page.pick('bed:0:0:0');
    page.answer('gender', 'Muž');
    assert.equal(isStepComplete(1), false);
    page.pick('bed:1:0:0');
    const shown = page.price();
    const { body } = await page.submit();
    assert.equal(String(body.totalPrice), shown);
  });
});
