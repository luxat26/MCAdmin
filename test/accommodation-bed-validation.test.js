import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, getForm, getRegistration, insertRegistration } from '../src/db.js';
import { ACCOMMODATION_CONFIG } from '../src/fields.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { buildLiveAccommodationHouses, checkAccommodationBedChoice } from '../src/domain/catalog-options.js';
import { checkRoomAudience } from '../src/domain/room-audience.js';
import { participantAccState, selectBed, renderAccommodationPicker } from '../public/js/participant/accommodation-picker.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const MATEJCKA = 'Domov mládeže – SŠ prof. Zdeňka Matějčka';
const OWN = 'Vlastní ubytování';
const NONE = 'Nepotřebuji ubytování';
const NO_BED = 'Bez ubytování';

let adminCookie = '';
async function admin(method, url, body) {
  if (!adminCookie) {
    const res = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    assert.equal(res.status, 200);
    adminCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  }
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: adminCookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body && JSON.stringify(body),
  });
}

/** Default catalog offer: spelled with a dash, women only, single bed, unlimited paid house and both free houses. */
const CATALOG = [
  { name: 'Hotel Rada', price_czk: 1700, rooms: [
    { name: 'Pokoj - 01', beds: 2 },
    { name: 'Pokoj - 10', beds: 2, audience: 'Jen ženy' },
    { name: 'Pokoj 1', beds: 1 },
  ] },
  { name: 'Penzion', price_czk: 900, rooms: [{ name: 'Pokoj - 01', beds: 1 }] },
  { name: 'Prázdný dům', price_czk: 500, rooms: [] },
  { name: 'Tělocvična', price_czk: 200, unlimited: true, rooms: [{ name: 'Karimatky', beds: 50 }] },
  { name: OWN, price_czk: 0, unlimited: true, rooms: [{ name: OWN, beds: 150 }] },
  { name: NONE, price_czk: 0, unlimited: true, rooms: [{ name: NO_BED, beds: 200 }] },
];

let ipCounter = 0;
/** Runs `fn` with a temporary edition; the catalog switch and all data are restored afterwards. */
async function withEdition({ live = false, catalog = [], fieldsConfig = {}, rules = [] }, fn) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const formId = createForm({ slug: `bed-352-${stamp}`, title: `Lůžka ${stamp}`, fieldsConfig });
  const { slug } = getForm(formId);
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    for (const { rooms, ...house } of catalog) {
      const { id } = createRow('houses', { short_name: '', price_eur: 0, unlimited: false, ...house }, 'Test', { formId });
      for (const room of rooms) createRow('rooms_accommodation', { house: id, audience: 'Kdokoli', ...room }, 'Test', { formId });
    }
    if (rules.length) tx(() => saveFormRules(formId, rules));
    assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: live })).status, 200);
    let n = 0;
    const register = async (house, bed, data = {}) => {
      ipCounter += 1;
      n += 1;
      const res = await fetch(`${BASE}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.52.${ipCounter >> 8}.${ipCounter & 255}` },
        body: JSON.stringify({
          slug, gdpr_consent: true, first_name: 'Test', last_name: 'Lůžko', email: `bed352.${n}.${stamp}@test.local`, gender: 'Muž',
          accommodation: house && house !== NONE ? 'Ano' : 'Ne', accommodation_house: house, accommodation_bed: bed, ...data,
        }),
      });
      const body = await res.json();
      return { status: res.status, body, row: res.status === 200 ? getRegistration(body.internalId) : null };
    };
    const stored = (house, bed, data = {}) => {
      n += 1;
      return insertRegistration({ first_name: 'Starý', last_name: 'Záznam', email: `bed352.${n}.${stamp}@test.local`, accommodation_house: house, accommodation_bed: bed, ...data }, { formId });
    };
    const rooms = async () => (await (await fetch(`${BASE}/api/forms/${slug}/rooms`)).json()).houses;
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE form_id = ?').get(formId).n;
    await fn({ formId, slug, register, stored, rooms, count });
  } finally {
    await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive });
    deleteForm(formId);
  }
}

function assertAccepted(res, bed) {
  assert.equal(res.status, 200, JSON.stringify(res.body));
  if (bed !== undefined) assert.equal(res.row.accommodation_bed, bed);
}
/** Collision: 409 without `errors`, so that the page reloads the bed map. */
function assertTaken(res) {
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.match(res.body.error, /již bylo obsazeno/);
  assert.equal(res.body.errors, undefined);
}
function assertBedError(res, status, pattern) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.match(res.body.errors.accommodation_bed, pattern);
}

const SOURCES = [
  { label: 'číselníky zapnuté', live: true, catalog: CATALOG, house: 'Hotel Rada' },
  { label: 'číselníky vypnuté', live: false, house: MATEJCKA },
  { label: 'ruční seznam', live: true, catalog: CATALOG, fieldsConfig: { accommodation_house: { optionsSource: 'manual' } }, house: MATEJCKA },
];

for (const { label, house, ...edition } of SOURCES) {
  test(`#352 ${label}`, async (t) => {
    await t.test('stejné lůžko jde zabrat jen jednou bez ohledu na zápis a uloží se jednotně', async () => {
      await withEdition(edition, async ({ register, count, rooms }) => {
        assertAccepted(await register(house, 'Pokoj - 01 / Lůžko 1'), 'Pokoj 01 / Lůžko 1');
        for (const bed of ['Pokoj 01 / Lůžko 1', 'Pokoj - 01 / Lůžko 1', 'pokoj -  01 / LŮŽKO 1', 'Pokoj -01 / Lůžko 1']) {
          assertTaken(await register(house, bed));
        }
        assert.equal(count(), 1);
        assertAccepted(await register(house, 'Pokoj 01 / Lůžko 2'), 'Pokoj 01 / Lůžko 2');
        const room = (await rooms()).find((h) => h.name === house).rooms.find((r) => r.name === 'Pokoj - 01');
        assert.equal(room.occupiedCount, 2);
      });
    });

    await t.test('kolize a zobrazená obsazenost se shodnou i na starších zápisech', async () => {
      const spellings = [
        ['Pokoj - 01 / Lůžko 1', 1], ['Pokoj 01 / Lůžko 1', 1], [' pokoj 01 / lůžko 1 ', 1], ['Pokoj - 01', 2], ['Pokoj 01', 2],
      ];
      for (const [old, expected] of spellings) {
        await withEdition(edition, async ({ register, stored, rooms }) => {
          const id = stored(house, old);
          const beds = (await rooms()).find((h) => h.name === house).rooms.find((r) => r.name === 'Pokoj - 01').beds.slice(0, 2);
          assert.equal(beds.filter((b) => b.isOccupied).length, expected, `obsazenost pro „${old}“`);
          for (const bed of beds) {
            const res = await register(house, bed.bedLabel);
            if (bed.isOccupied) assertTaken(res);
            else assertAccepted(res, bed.bedLabel);
          }
          assert.equal(getRegistration(id).accommodation_bed, old, 'uložený údaj se nepřepisuje');
        });
      }
    });

    await t.test('placený objekt bez lůžka nebo s „Bez ubytování“ vrátí 400 u pole lůžka', async () => {
      await withEdition(edition, async ({ register, count }) => {
        for (const bed of ['', '  ', undefined, NO_BED, 'bez ubytování']) {
          for (const name of [house, 'Hotel Rada']) assertBedError(await register(name, bed), 400, /Vyberte si prosím konkrétní lůžko/);
        }
        assertBedError(await register(OWN, NO_BED), 400, /Vyberte si prosím/);
        assert.equal(count(), 0);
      });
    });

    await t.test('neexistující lůžko, objekt jako lůžko ani jen název pokoje neprojde', async () => {
      await withEdition(edition, async ({ register }) => {
        for (const bed of ['Pokoj 777 / Lůžko 1', 'Pokoj 01 / Lůžko 99', 'Pokoj 01 / Lůžko 0', 'Pokoj 01', OWN]) {
          assertBedError(await register(house, bed), 409, /už v nabídce neexistuje/);
        }
      });
    });

    await t.test('co posílá stránka, dál projde', async () => {
      await withEdition(edition, async ({ register, rooms }) => {
        assertAccepted(await register('', ''), '');
        assertAccepted(await register(undefined, undefined), '');
        for (let i = 0; i < 2; i++) {
          assert.equal((await register(OWN, OWN)).body.totalPrice, (await register(NONE, NO_BED)).body.totalPrice);
        }
        for (const h of (await rooms()).filter((x) => !x.unlimited)) {
          for (const r of h.rooms.slice(0, 3)) {
            const res = await register(h.name, r.beds[0].bedLabel, { gender: ['Jen ženy'].includes(r.audience) ? 'Žena' : 'Muž' });
            assertAccepted(res, r.beds[0].bedLabel);
          }
        }
      });
    });
  });
}

test('#352 určení pokoje platí pro každý zápis lůžka', async (t) => {
  await t.test('číselník: muž dostane 400, žena projde', async () => {
    await withEdition({ live: true, catalog: CATALOG }, async ({ register, count }) => {
      for (const bed of ['Pokoj - 10 / Lůžko 1', 'Pokoj 10 / Lůžko 1']) {
        assertBedError(await register('Hotel Rada', bed), 400, /jen pro ženy/);
        assertBedError(await register('Hotel Rada', bed, { gender: '' }), 400, /jen pro ženy/);
      }
      assert.equal(count(), 0);
      assertAccepted(await register('Hotel Rada', 'Pokoj - 10 / Lůžko 1', { gender: 'Žena' }), 'Pokoj 10 / Lůžko 1');
      assertTaken(await register('Hotel Rada', 'Pokoj 10 / Lůžko 1', { gender: 'Žena' }));
    });
  });

  await t.test('pevná nabídka: muž dostane 400', async () => {
    await withEdition({}, async ({ register }) => {
      assertBedError(await register('Sbory - ženy', 'Ostrava-Zábřeh / Lůžko 1'), 400, /jen pro ženy/);
      assertAccepted(await register('Sbory', 'Ostrava-Svinov / Lůžko 1'));
    });
  });

  await t.test('doména: všechny zápisy včetně samotného názvu pokoje', () => {
    const houses = [{ name: 'Dům', rooms: [{ name: 'Pokoj - 10', bedsCount: 2, audience: 'Jen ženy' }] }];
    for (const bed of ['Pokoj - 10 / Lůžko 2', 'Pokoj 10 / Lůžko 2', 'Pokoj - 10', 'Pokoj 10']) {
      assert.equal(checkRoomAudience(houses, 'Dům', bed, 'Muž').ok, false, bed);
      assert.equal(checkRoomAudience(houses, 'Dům', bed, 'Žena').ok, true, bed);
    }
  });
});

test('#352 různé pokoje se nespletou', async (t) => {
  await t.test('„Pokoj 1“ a „Pokoj 01“ i stejný název ve dvou objektech jsou různá lůžka', async () => {
    await withEdition({ live: true, catalog: CATALOG }, async ({ register }) => {
      assertAccepted(await register('Hotel Rada', 'Pokoj 01 / Lůžko 1'));
      assertAccepted(await register('Hotel Rada', 'Pokoj 1 / Lůžko 1'));
      assertAccepted(await register('Penzion', 'Pokoj - 01 / Lůžko 1'));
      assertTaken(await register('Penzion', 'Pokoj 01 / Lůžko 1'));
    });
  });

  await t.test('„Pokoj 05“ a „Pokoj - 05“ v jednom objektu mají každý vlastní lůžko', async () => {
    const catalog = [{ name: 'Dům', price_czk: 100, rooms: [{ name: 'Pokoj - 05', beds: 1 }, { name: 'Pokoj 05', beds: 1, audience: 'Jen ženy' }] }];
    await withEdition({ live: true, catalog }, async ({ register, rooms }) => {
      const labels = (await rooms())[0].rooms.map((r) => r.beds[0].bedLabel);
      assert.deepEqual(labels, ['Pokoj - 05 / Lůžko 1', 'Pokoj 05 / Lůžko 1']);
      assertAccepted(await register('Dům', labels[0]), labels[0]);
      assert.deepEqual((await rooms())[0].rooms.map((r) => r.occupiedCount), [1, 0]);
      assertBedError(await register('Dům', labels[1]), 400, /jen pro ženy/);
      assertAccepted(await register('Dům', labels[1], { gender: 'Žena' }), labels[1]);
      assertTaken(await register('Dům', labels[0]));
    });
  });
});

test('#352 souběžné registrace s různým zápisem: lůžko získá jen jedna', async () => {
  await withEdition({ live: true, catalog: CATALOG }, async ({ register, count }) => {
    const beds = ['Pokoj - 01 / Lůžko 1', 'Pokoj 01 / Lůžko 1', 'pokoj 01 / lůžko 1'];
    const results = await Promise.all(beds.map((bed) => register('Hotel Rada', bed)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
    assert.equal(count(), 1);
  });
});

test('#352 zvláštní nastavení ročníku neodmítne platné přihlášky', async (t) => {
  await t.test('neomezený placený objekt: hodnota ze stránky projde a zaplatí se, „Bez ubytování“ ne', async () => {
    await withEdition({ live: true, catalog: CATALOG }, async ({ register }) => {
      const free = (await register(NONE, NO_BED)).body.totalPrice;
      for (const bed of [OWN, 'Karimatky', '']) assert.equal((await register('Tělocvična', bed)).body.totalPrice, free + 200, bed);
      assertBedError(await register('Tělocvična', NO_BED), 400, /Vyberte si prosím/);
    });
  });

  await t.test('prázdný číselník ubytování: přihláška bez ubytování projde, vymyšlený objekt ne', async () => {
    await withEdition({ live: true }, async ({ register, rooms }) => {
      assert.deepEqual(await rooms(), []);
      assertAccepted(await register('', ''));
      assertBedError(await register('Hotel Rada', ''), 409, /už není v nabídce/);
    });
  });

  await t.test('objekt bez pokojů nemá lůžko k výběru, ostatní objekty fungují', async () => {
    await withEdition({ live: true, catalog: CATALOG }, async ({ register }) => {
      assertBedError(await register('Prázdný dům', ''), 400, /Vyberte si prosím/);
      assertAccepted(await register(OWN, OWN));
    });
  });

  await t.test('vypnuté pole objektu, lůžka nebo obou', async () => {
    const off = { enabled: false };
    for (const live of [true, false]) {
      const catalog = live ? CATALOG : [];
      for (const fieldsConfig of [{ accommodation_bed: off }, { accommodation_bed: { deleted: true } }, { accommodation_house: off }, { accommodation_house: off, accommodation_bed: off }]) {
        await withEdition({ live, catalog, fieldsConfig }, async ({ register }) => {
          for (const [house, bed] of [['Hotel Rada', 'Pokoj 01 / Lůžko 1'], [OWN, OWN], [NONE, NO_BED], ['', '']]) assertAccepted(await register(house, bed));
        });
      }
    }
  });

  await t.test('pravidlem skryté ubytování', async () => {
    const when = { field: 'gender', op: 'eq', value: 'Muž' };
    for (const fields of [['accommodation_bed'], ['accommodation_house'], ['accommodation_house', 'accommodation_bed']]) {
      await withEdition({ live: true, catalog: CATALOG, rules: [{ when, then: [{ action: 'hide', fields }] }] }, async ({ register }) => {
        assertAccepted(await register('Hotel Rada', 'Pokoj 01 / Lůžko 1'));
        assertAccepted(await register('', ''));
        assertBedError(await register('Hotel Rada', '', { gender: 'Žena' }), 400, /Vyberte si prosím/);
      });
    }
  });

  await t.test('přejmenovaný objekt „Nepotřebuji ubytování“ přijme hodnotu ze stránky', () => {
    const houses = [{ id: 'nepotrebuji', name: 'Dojíždím', unlimited: true, rooms: [] }];
    assert.equal(checkAccommodationBedChoice(houses, 'Dojíždím', NO_BED).ok, true);
  });

  await t.test('název pokoje s dvojitou mezerou projde i po srovnání mezer ve formuláři', async () => {
    const catalog = [{ name: 'Dům', price_czk: 100, rooms: [{ name: 'Pokoj  modrý', beds: 1, price_czk: 300 }] }];
    await withEdition({ live: true, catalog }, async ({ register, rooms }) => {
      const label = (await rooms())[0].rooms[0].beds[0].bedLabel;
      const base = (await register('', '')).body.totalPrice;
      const res = await register('Dům', label);
      assertAccepted(res);
      assert.equal(res.body.totalPrice, base + 300);
      assertTaken(await register('Dům', label));
    });
  });
});

test('#352 obsazenost v číselníku Pokoje sedí s mapou lůžek', async () => {
  await withEdition({ live: true, catalog: CATALOG }, async ({ formId, stored }) => {
    for (const bed of ['Pokoj 01 / Lůžko 1', 'Pokoj - 01 / Lůžko 2']) stored('Hotel Rada', bed);
    stored('Penzion', 'Pokoj 01');
    const { counts } = await (await admin('GET', `/api/admin/catalogs/rooms_accommodation/occupancy?formId=${formId}`)).json();
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 3);
  });
});

test('#352 každá hodnota, kterou umí vybrat mapa lůžek, je pro server platná', () => {
  const inputs = { f_accommodation_house: { value: '' }, f_accommodation_bed: { value: '', classList: { remove() {} } }, accommodationPickerRoot: { innerHTML: '' } };
  const original = { document: globalThis.document, ...participantAccState };
  const { houses } = buildLiveAccommodationHouses(ACCOMMODATION_CONFIG, []);
  globalThis.document = { getElementById: (id) => inputs[id] || null };
  try {
    participantAccState.houses = houses;
    participantAccState.status = 'ready';
    for (const house of houses) {
      participantAccState.selectedHouseId = house.id;
      participantAccState.selectedBed = null;
      renderAccommodationPicker();
      const html = inputs.accommodationPickerRoot.innerHTML;
      const calls = [...html.matchAll(/data-acc="bed:\d+:(\d+):(\d+)"/g)].map(([, r, b]) => house.rooms[r].beds[b].bedLabel);
      if (html.includes('data-acc="own:')) calls.push(house.id === 'nepotrebuji' ? NO_BED : OWN);
      const restricted = inputs.accommodationPickerRoot.innerHTML.includes('is-restricted');
      assert.ok(calls.length || restricted, house.name);
      for (const bed of calls) {
        selectBed(house.name, bed);
        const choice = checkAccommodationBedChoice(ACCOMMODATION_CONFIG, inputs.f_accommodation_house.value, inputs.f_accommodation_bed.value);
        assert.deepEqual([choice.ok, choice.bedLabel], [true, bed]);
      }
    }
  } finally {
    const { document, ...state } = original;
    Object.assign(participantAccState, state);
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
  }
});
