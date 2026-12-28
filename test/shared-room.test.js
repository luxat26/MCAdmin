// Issue #477: a room with a capacity but without a choice of a concrete bed (mattresses in one large room).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, deleteRegistration, getRegistration, insertRegistration, createForm, deleteForm } from '../src/db.js';
import { findCatalog, getCatalogDetail } from '../src/db/repos/catalogs.repo.js';
import { createRow, setRowArchived } from '../src/db/repos/catalog-rows.repo.js';
import { cloneCatalogStructure } from '../src/db/repos/catalog-clone.repo.js';
import { importFromEdition } from '../src/db/repos/edition-import.repo.js';
import { findParticipantCardByUid } from '../src/db/repos/kiosk.repo.js';
import { migrateSharedRoomColumn } from '../src/db/migrations-catalogs.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { SHARED_ROOM_COLUMN } from '../src/domain/catalog-seed.js';
import { makeColumnKey } from '../src/domain/catalog-values.js';
import { compileEmail } from '../src/email.js';
import { invalidateCatalogState } from '../src/services/catalog-options.service.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import { participantAccState, renderAccommodationPicker } from '../public/js/participant/accommodation-picker.js';
import { peopleUrl } from '../public/js/admin/windows/print-center.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';
import { findRoomBed } from '../src/domain/pricing.js';
import { formatRoomBedLabel, houseRoomLabel } from '../src/domain/room-beds.js';

const KEY = SHARED_ROOM_COLUMN.key;
const SCHOOL = 'Škola';
const DORM = 'Tělocvična';
const NONE = 'Nepotřebuji ubytování';
const off = { enabled: false };

test('#483 popisky a výklad pokojů odolají kolizi názvů a archivaci', () => {
  const ordinary = { name: 'X', bedsCount: 2 };
  const shared = { name: 'X / Lůžko 2', bedsCount: 3, shared: true };
  const house = { rooms: [ordinary, shared] };
  assert.equal(findRoomBed(house, 'X / Lůžko 2').room, shared);

  const archived = { name: 'Pokoj 1', bedsCount: 2, shared: true, archived: true };
  const active = { name: 'Pokoj 1', bedsCount: 2 };
  assert.equal(houseRoomLabel({ rooms: [active, archived] }, active), 'Pokoj 1');

  const label = formatRoomBedLabel('A'.repeat(70), 1);
  assert.equal(label.length, 80);
  assert.equal(label, `${'A'.repeat(70)} / Lůžko 1`);
});

/** Live edition: a house with a shared room (`places`) next to an ordinary room, and a house with ordinary beds only. */
async function withDorm({ places = 3, dorm = {}, ...edition }, fn) {
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    await withEdition(edition, async (ctx) => {
      const { formId, slug } = ctx;
      const house = (name, data) => createRow('houses', { name, short_name: '', price_czk: 0, price_eur: 0, unlimited: false, ...data }, 'Test', { formId }).id;
      const room = (houseId, name, data) => createRow('rooms_accommodation', { house: houseId, name, beds: 2, audience: 'Kdokoli', ...data }, 'Test', { formId }).id;
      const school = house(SCHOOL, { price_czk: 500, price_eur: 20 });
      const dormId = room(school, DORM, { beds: places, price_czk: 150, price_eur: 6, [KEY]: true, ...dorm });
      const classId = room(school, 'Pokoj 1');
      const hotel = house('Hotel', { price_czk: 900, price_eur: 36 });
      room(hotel, 'Pokoj 1');
      house(NONE, { unlimited: true });
      const json = async (method, url, body, status = 200) => {
        const res = await admin(method, url, body);
        const data = await res.json();
        assert.equal(res.status, status, JSON.stringify(data));
        return data;
      };
      await json('PUT', '/api/admin/catalogs/live', { enabled: true });
      const register = (bed = DORM, data = {}) => ctx.post({ gender: 'Muž', accommodation: 'Ano', accommodation_house: SCHOOL, accommodation_bed: bed, ...data });
      const rooms = async () => {
        const res = await fetch(`${process.env.TEST_BASE_URL || 'http://127.0.0.1:3000'}/api/forms/${slug}/rooms`);
        return (await res.json()).houses;
      };
      const dormRoom = async () => (await rooms()).find((h) => h.name === SCHOOL).rooms.find((r) => r.name === DORM);
      const setRoom = (data, id = dormId) => json('PATCH', `/api/admin/catalogs/rooms_accommodation/rows/${id}?formId=${formId}`, { data });
      const stored = (bed, data = {}) => insertRegistration({ first_name: 'Jana', last_name: 'Tajná', email: ctx.email(), accommodation: 'Ano', accommodation_house: SCHOOL, accommodation_bed: bed, ...data }, { formId });
      const beds = () => db.prepare('SELECT accommodation_bed AS b FROM registrations WHERE form_id = ? ORDER BY id').all(formId).map((r) => r.b);
      await fn({ ...ctx, json, register, rooms, dormRoom, setRoom, stored, beds, dormId, classId, school });
    });
  } finally {
    await (await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive })).text();
  }
}

const openPicker = (ctx, fn) => withPage(ctx, async (page) => {
  page.root = page.document.getElementById('accommodationPickerRoot');
  page.control = (key) => page.root.querySelector(`[data-acc="${key}"]`);
  page.click = (key) => page.control(key).dispatchEvent({ type: 'click', bubbles: true });
  page.click('clear');
  page.answer('gender', 'Muž');
  await fn(page);
}, { parsePicker: true });

const assertAccepted = (res) => { assert.equal(res.status, 200, JSON.stringify(res.body)); return res.row; };
/** Without `errors`, so that the page reloads the overview as after a bed collision. */
function assertFull(res) {
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.match(res.body.error, /Místnost „Tělocvična“ .* je už plně obsazená/);
  assert.equal(res.body.errors, undefined);
}

test('#477 migrace 033: sloupec v každém ročníku, idempotentně, bez zásahu do řádků a vlastních sloupců', () => {
  assert.equal(MIGRATIONS.find((m) => m.name === '033_shared_room_column')?.up, migrateSharedRoomColumn);
  assert.notEqual(makeColumnKey(KEY, []), KEY, 'vlastní sloupec nemůže mít stejný klíč');
  const plain = createForm({ slug: `m477a-${Date.now()}`, title: 'M477 A' });
  const own = createForm({ slug: `m477b-${Date.now()}`, title: 'M477 B' });
  try {
    tx(() => {
      const catalogOf = (formId) => findCatalog('rooms_accommodation', { formId }).id;
      const columns = (formId) => db.prepare('SELECT key, label, type, is_locked, sort_order FROM catalog_columns WHERE catalog_id = ? ORDER BY sort_order, id').all(catalogOf(formId)).map((c) => ({ ...c }));
      // The state before the migration.
      for (const id of [plain, own]) db.prepare('DELETE FROM catalog_columns WHERE catalog_id = ? AND key = ?').run(catalogOf(id), KEY);
      db.prepare("INSERT INTO catalog_columns (catalog_id, key, label, type, sort_order) VALUES (?, 'bez_vyberu_luzka', 'Bez výběru lůžka', 'text', 500)").run(catalogOf(own));
      const houseId = createRow('houses', { name: 'Dům' }, 'Test', { formId: own }).id;
      const row = createRow('rooms_accommodation', { house: houseId, name: 'P1', beds: 2, bez_vyberu_luzka: 'ano' }, 'Test', { formId: own });
      const before = { plain: columns(plain), own: columns(own), all: db.prepare('SELECT COUNT(*) AS n FROM catalog_columns').get().n };
      migrateSharedRoomColumn(db);
      migrateSharedRoomColumn(db);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_columns').get().n, before.all + 2, 'ostatní ročníky už sloupec měly');
      assert.deepEqual(columns(plain).slice(0, -1), before.plain);
      assert.deepEqual(columns(own).slice(0, -1), before.own);
      const { sort_order: order, ...added } = columns(plain).at(-1);
      assert.deepEqual(added, { key: KEY, label: 'Bez výběru lůžka', type: 'bool', is_locked: 1 });
      assert.ok(order > before.plain.at(-1).sort_order);
      assert.equal(columns(own).at(-1).label, 'Bez výběru lůžka (společná místnost)');
      assert.deepEqual(getCatalogDetail('rooms_accommodation', { formId: own }).rows.find((r) => r.id === row.id).data, row.data);
    });
  } finally {
    deleteForm(plain);
    deleteForm(own);
    invalidateCatalogState();
  }
});

test('#477 nový, naklonovaný i převzatý ročník má sloupec a převzatá místnost si volbu nechá', async () => {
  await withDorm({}, async ({ formId }) => {
    const target = createForm({ slug: `c477-${Date.now()}`, title: 'C477' });
    try {
      const column = (id) => getCatalogDetail('rooms_accommodation', { formId: id }).columns.find((c) => c.key === KEY);
      assert.ok(column(target)?.locked);
      importFromEdition({ sourceFormId: formId, targetFormId: target, parts: ['accommodation'], actor: 'Test' });
      const rows = getCatalogDetail('rooms_accommodation', { formId: target }).rows;
      assert.equal(rows.find((r) => r.data.name === DORM).data[KEY], true);
      db.prepare('DELETE FROM catalog_rows WHERE catalog_id IN (SELECT id FROM catalogs WHERE form_id = ?)').run(target);
      db.prepare('UPDATE catalog_columns SET link_catalog_id = NULL WHERE catalog_id IN (SELECT id FROM catalogs WHERE form_id = ?)').run(target);
      db.prepare('DELETE FROM catalogs WHERE form_id = ?').run(target);
      cloneCatalogStructure({ sourceFormId: formId, targetFormId: target, actor: 'Test' });
      assert.ok(column(target)?.locked);
    } finally {
      deleteForm(target);
    }
  });
});

test('#477 stránka: jedno tlačítko s počtem volných míst, cena místnosti a běžná lůžka vedle', async () => {
  await withDorm({ places: 40 }, async (ctx) => {
    ctx.stored(`${DORM} / Lůžko 1`);
    await openPicker(ctx, async (page) => {
      const button = page.control('bed:0:0:0');
      assert.equal(button.tagName, 'BUTTON');
      assert.equal(button.textContent.trim(), 'Vybrat místo (volno 39)');
      assert.equal(button.getAttribute('aria-pressed'), 'false');
      assert.equal(button.getAttribute('aria-label'), `Vybrat místo (volno 39) – ${DORM}`);
      assert.equal(page.control('bed:0:0:1'), null, 'žádná mapa lůžek');
      assert.match(page.root.textContent, /39 \/ 40 volno/);
      assert.doesNotMatch(page.root.textContent, /Jana/);
      assert.ok(page.control('bed:0:1:0') && page.control('bed:0:1:1'), 'běžný pokoj ve stejném objektu');

      button.focus();
      page.click('bed:0:0:0');
      assert.equal(page.document.activeElement, page.control('bed:0:0:0'));
      assert.equal(page.control('bed:0:0:0').getAttribute('aria-pressed'), 'true');
      assert.deepEqual([page.el('accommodation_house').value, page.el('accommodation_bed').value], [SCHOOL, DORM]);
      assert.equal(page.root.querySelector('.acc-selection-price').textContent, '(150 Kč / 6 €)');
      page.click('bed:0:0:0');
      assert.equal(page.el('accommodation_bed').value, '', 'druhé kliknutí výběr zruší');
      page.click('bed:0:0:0');
      const shown = page.price();
      const res = await page.submit();
      assertAccepted(res);
      assert.equal(res.sent.accommodation_bed, DORM, 'stránka posílá místnost, ne číslo');
      assert.equal(res.row.accommodation_bed, `${DORM} / Lůžko 2`);
      assert.deepEqual([String(res.body.totalPrice), res.row.total_price], [shown, shown]);
      assert.match(page.summary(), /Škola \(Tělocvična\)/);
      assert.doesNotMatch(page.summary(), /Lůžko/);
    });
    await openPicker(ctx, async (page) => {
      page.click('bed:0:1:1');
      assert.equal(assertAccepted(await page.submit()).accommodation_bed, 'Pokoj 1 / Lůžko 2');
      assert.equal(page.posts.at(-1).accommodation_bed, 'Pokoj 1 / Lůžko 2');
    });
  });
});

test('#477 plná místnost: stránka ji po odmítnutí ukáže jako obsazenou, u nového návštěvníka hned', async () => {
  await withDorm({ places: 1 }, async (ctx) => {
    await openPicker(ctx, async (page) => {
      page.click('bed:0:0:0');
      ctx.stored(`${DORM} / Lůžko 1`);
      assertFull(await page.submit());
      assert.equal(page.control('bed:0:0:0'), null);
      assert.match(page.root.textContent, /Obsazeno/);
      assert.match(page.root.textContent, /0 \/ 1 volno/);
      page.click('bed:0:1:0');
      assertAccepted(await page.submit());
    });
  });
});

test('#477 souběžně se zapíše jen tolik účastníků, kolik je míst, každý s jiným číslem', async () => {
  await withDorm({ places: 3 }, async ({ register, beds, dormRoom, rooms }) => {
    const results = await Promise.all(Array.from({ length: 9 }, () => register()));
    assert.equal(results.filter((r) => r.status === 200).length, 3);
    results.filter((r) => r.status !== 200).forEach(assertFull);
    assert.deepEqual(beds().sort(), [1, 2, 3].map((n) => `${DORM} / Lůžko ${n}`));
    const { freeCount, occupiedCount, bedsCount } = await dormRoom();
    assert.deepEqual([freeCount, occupiedCount, bedsCount], [0, 3, 3]);
    assert.equal((await rooms())[0].freeBeds, 2, 'volná zůstanou jen lůžka běžného pokoje');
  });
});

test('#477 přímý požadavek: vlastní číslo neplatí, cizí objekt ani neznámá místnost neprojde', async () => {
  await withDorm({ places: 3 }, async ({ register }) => {
    // An older page sends a concrete bed; the room is what counts, also for a number above a lowered capacity.
    for (const [sent, n] of [['Lůžko 3', 1], ['Lůžko 3', 2], ['Lůžko 99', 3]]) {
      assert.equal(assertAccepted(await register(`${DORM} / ${sent}`)).accommodation_bed, `${DORM} / Lůžko ${n}`);
    }
    assertFull(await register(`${DORM} / Lůžko 3`));
    for (const [house, bed] of [['Hotel', DORM], ['Hotel', `${DORM} / Lůžko 1`], [SCHOOL, 'Půda'], [SCHOOL, 'Pokoj 1'], [SCHOOL, 'Pokoj 1 / Lůžko 3']]) {
      const res = await register(bed, { accommodation_house: house });
      assert.equal(res.status, 409);
      assert.match(res.body.errors.accommodation_bed, /už v nabídce neexistuje/);
    }
    const missing = await register('');
    assert.equal(missing.status, 400);
    assert.match(missing.body.errors.accommodation_bed, /lůžko nebo místo ve společné místnosti/);
  });
});

test('#477 snížená kapacita nechá uložené registrace a o obsazenosti rozhoduje jejich počet', async () => {
  await withDorm({ places: 4 }, async ({ register, beds, setRoom, dormRoom }) => {
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push(assertAccepted(await register()).id);
    const before = beds();
    await setRoom({ beds: 2 });
    assert.deepEqual(beds(), before);
    assert.deepEqual([(await dormRoom()).occupiedCount, (await dormRoom()).freeCount], [4, 0]);
    // Places 3 and 4 stay taken although their numbers are above the capacity.
    ids.slice(0, 2).forEach((id) => deleteRegistration(id));
    assertFull(await register());
    deleteRegistration(ids[2]);
    assert.equal(assertAccepted(await register()).accommodation_bed, `${DORM} / Lůžko 1`);
    assertFull(await register());
  });
});

test('#477 smazaná registrace místo uvolní a obnovená dostane jiné číslo, když ho mezitím má někdo jiný', async () => {
  await withDorm({ places: 1 }, async ({ register, json, dormRoom }) => {
    const first = assertAccepted(await register());
    await json('DELETE', `/api/admin/registrations/${first.id}`);
    assert.equal((await dormRoom()).freeCount, 1);
    const second = assertAccepted(await register());
    assert.equal(second.accommodation_bed, first.accommodation_bed);
    const entry = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete'").get(first.id);
    await json('POST', `/api/admin/audit/${entry.id}/revert`);
    assert.equal(getRegistration(first.id).accommodation_bed, `${DORM} / Lůžko 2`);
    assert.equal(getRegistration(second.id).accommodation_bed, `${DORM} / Lůžko 1`);
    assert.deepEqual([(await dormRoom()).occupiedCount, (await dormRoom()).freeCount], [2, 0]);
    // Cancelling the accommodation in the admin frees the place as well.
    for (const id of [first.id, second.id]) await json('PATCH', `/api/admin/registrations/${id}`, { data: { accommodation: 'Ne', accommodation_house: '', accommodation_bed: '' } });
    assertAccepted(await register());
  });
});

test('#477 „Pro koho“, cena objektu bez ceny místnosti a volba zamčená pravidlem', async () => {
  await withDorm({ dorm: { audience: 'Jen ženy', price_czk: '' } }, async (ctx) => {
    const refused = await ctx.register();
    assert.equal(refused.status, 400);
    assert.match(refused.body.errors.accommodation_bed, /jen pro ženy.*jinou místnost/);
    await openPicker(ctx, async (page) => {
      assert.equal(page.control('bed:0:0:0'), null);
      assert.match(page.root.textContent, /Jen pro ženy/);
      page.answer('gender', 'Žena');
      page.click('bed:0:0:0');
      assert.equal(page.root.querySelector('.acc-selection-price').textContent, '(500 Kč / 6 €)');
      page.answer('gender', 'Muž');
      assert.equal(page.el('accommodation_bed').value, '', 'změna pohlaví výběr uvolní');
      page.answer('gender', 'Žena');
      page.click('bed:0:0:0');
      const shown = page.price();
      assert.equal(assertAccepted(await page.submit()).total_price, shown);
    });
  });
  const lock = [{ id: 'r1', enabled: true, when: { field: 'city', op: 'eq', value: 'Brno' },
    then: [{ action: 'set', field: 'accommodation_house', value: SCHOOL, lock: true }, { action: 'set', field: 'accommodation_bed', value: DORM, lock: true }] }];
  await withDorm({ places: 1, rules: lock }, async ({ post }) => {
    const res = await post({ city: 'Brno', accommodation: 'Ne', accommodation_house: NONE, accommodation_bed: 'Bez ubytování' });
    assert.equal(assertAccepted(res).accommodation_bed, `${DORM} / Lůžko 1`);
    assertFull(await post({ city: 'Brno' }));
  });
});

test('#477 ročník bez otázky na lůžko a neomezený objekt se nemění', async () => {
  await withDorm({ places: 1, fieldsConfig: { accommodation_bed: off } }, async (ctx) => {
    for (let i = 0; i < 2; i += 1) assert.equal(assertAccepted(await ctx.register(undefined)).accommodation_house, SCHOOL);
    await openPicker(ctx, async (page) => {
      page.click('own:0');
      const shown = page.price();
      assert.equal(assertAccepted(await page.submit()).total_price, shown);
    });
  });
  await withDorm({ places: 1 }, async ({ register, rooms, json, school, formId }) => {
    await json('PATCH', `/api/admin/catalogs/houses/rows/${school}?formId=${formId}`, { data: { unlimited: true } });
    for (let i = 0; i < 2; i += 1) assertAccepted(await register('Vlastní ubytování'));
    const house = (await rooms()).find((h) => h.name === SCHOOL);
    assert.deepEqual([house.unlimited, house.rooms[0].shared], [true, false]);
  });
});

test('#477 správce: založení, úprava, přesun i přeplnění s varováním, číslo přidělí server', async () => {
  await withDorm({ places: 1 }, async ({ json, formId, email, dormRoom }) => {
    const create = (data) => json('POST', '/api/admin/registrations', { formId, data: { first_name: 'Test', last_name: 'Správce', email: email(), accommodation: 'Ano', accommodation_house: SCHOOL, ...data } });
    const a = await create({ accommodation_bed: DORM });
    assert.deepEqual([a.registration.accommodation_bed, a.warnings], [`${DORM} / Lůžko 1`, []]);
    const b = await create({ accommodation_bed: DORM });
    assert.equal(b.registration.accommodation_bed, `${DORM} / Lůžko 2`);
    assert.match(b.warnings[0], /Místnost „Tělocvična“ je plná \(1\/1\)/);
    const c = await create({ accommodation_house: 'Hotel', accommodation_bed: 'Pokoj 1 / Lůžko 1' });
    assert.deepEqual(c.warnings, []);

    const same = await json('PATCH', `/api/admin/registrations/${b.id}`, { data: { city: 'Brno', accommodation_house: SCHOOL, accommodation_bed: `${DORM} / Lůžko 2` } });
    assert.deepEqual([same.registration.accommodation_bed, same.warnings], [`${DORM} / Lůžko 2`, []]);
    const moved = await json('PATCH', `/api/admin/registrations/${c.id}`, { data: { accommodation_house: SCHOOL, accommodation_bed: `${DORM} / Lůžko 1` } });
    assert.equal(moved.registration.accommodation_bed, `${DORM} / Lůžko 3`);
    assert.equal(moved.warnings.length, 1);
    assert.equal(getRegistration(a.id).accommodation_bed, `${DORM} / Lůžko 1`);
    const away = await json('PATCH', `/api/admin/registrations/${b.id}`, { field: 'accommodation_bed', value: 'Pokoj 1 / Lůžko 2' });
    assert.deepEqual([away.value, away.warnings], ['Pokoj 1 / Lůžko 2', []]);
    const back = await json('PATCH', `/api/admin/registrations/${b.id}`, { field: 'accommodation_bed', value: DORM });
    assert.equal(back.value, `${DORM} / Lůžko 2`);
    assert.equal((await dormRoom()).occupiedCount, 3);
    const occupancy = await json('GET', `/api/admin/catalogs/rooms_accommodation/occupancy?formId=${formId}`);
    assert.ok(Object.values(occupancy.counts).includes(3));
  });
});

test('#477 zapnutí volby u obsazeného pokoje a zpět nic neztratí, přejmenování se propíše', async () => {
  await withDorm({ places: 3, dorm: { [KEY]: false } }, async ({ register, setRoom, beds, dormRoom, dormId }) => {
    assertAccepted(await register(`${DORM} / Lůžko 2`));
    await setRoom({ [KEY]: true });
    assert.deepEqual([(await dormRoom()).shared, (await dormRoom()).freeCount], [true, 2]);
    assertAccepted(await register());
    assert.deepEqual(beds(), [`${DORM} / Lůžko 2`, `${DORM} / Lůžko 1`]);
    await setRoom({ name: 'Aula' });
    assert.deepEqual(beds(), ['Aula / Lůžko 2', 'Aula / Lůžko 1']);
    await setRoom({ name: DORM, [KEY]: false }, dormId);
    const room = await dormRoom();
    assert.deepEqual([room.shared, room.beds.map((b) => b.isOccupied)], [false, [true, true, false]]);
    assert.deepEqual(beds(), [`${DORM} / Lůžko 2`, `${DORM} / Lůžko 1`]);
  });
});

test('#477 veřejný přehled neprozradí, kdo ve společné místnosti spí, a stará stránka v něm má jednu volbu', async () => {
  await withDorm({ places: 2 }, async ({ stored, dormRoom, rooms }) => {
    stored(`${DORM} / Lůžko 1`, { gender: 'Žena' });
    assert.deepEqual((await dormRoom()).beds, [{ bedIndex: 1, bedLabel: DORM, isOccupied: false, occupant: null, gender: null }]);
    stored(`${DORM} / Lůžko 2`, { gender: 'Žena' });
    assert.deepEqual((await dormRoom()).beds, [{ bedIndex: 1, bedLabel: DORM, isOccupied: true, occupant: 'Obsazeno', gender: null }]);
    assert.doesNotMatch(JSON.stringify(await rooms()), /Jana|Žena/);
  });
});

test('#477 odpověď serveru bez nového údaje stránku nerozbije', async () => {
  await withDorm({}, async (ctx) => openPicker(ctx, async (page) => {
    participantAccState.houses.forEach((h) => h.rooms.forEach((r) => delete r.shared));
    renderAccommodationPicker();
    page.click('bed:0:1:0');
    assertAccepted(await page.submit());
  }));
});

test('#477 e-mail, Pošta Live, karta v kiosku, tisk a statistika ukazují jen místnost, správce i číslo', async () => {
  await withDorm({}, async ({ stored, json, formId, setRoom, dormId }) => {
    const uid = `T477-${Date.now()}`;
    const id = stored(`${DORM} / Lůžko 2`);
    const other = stored('Pokoj 1 / Lůžko 2');
    stored(`${DORM} / Lůžko 1`);
    db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, id);
    const template = { subject: '{{accommodation_bed}}', body: '{{accommodation_house}}: {{accommodation_bed}}' };
    const check = async () => {
      assert.equal((await compileEmail({ template, registration: getRegistration(id) })).subject, DORM);
      assert.equal(compileLiveMessage({ template, registration: getRegistration(id) }).body, `${SCHOOL}: ${DORM}`);
      assert.equal(findParticipantCardByUid(uid).accommodation_bed, DORM);
    };
    await check();
    assert.equal((await compileEmail({ template, registration: getRegistration(other) })).subject, 'Pokoj 1 / Lůžko 2');
    assert.doesNotMatch((await compileEmail({ template, registration: getRegistration(id), allowedColumns: ['first_name'] })).subject, /Tělocvična/);

    const printed = await json('GET', peopleUrl('accommodation', formId));
    assert.deepEqual(printed.rows.map((r) => r.accommodation_bed).sort(), ['Pokoj 1 / Lůžko 2', DORM, DORM]);
    const listed = await json('GET', `/api/admin/registrations?formId=${formId}`);
    assert.ok(listed.rows.some((r) => r.accommodation_bed === `${DORM} / Lůžko 2`));
    const { stats } = await json('GET', `/api/admin/stats?formId=${formId}`);
    assert.equal(stats.mc_accommodation.bedCounts.find((b) => b.label === DORM).count, 2);

    setRowArchived('rooms_accommodation', dormId, true, 'Test', { formId });
    await check();
  });
});
