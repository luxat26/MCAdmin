import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm, insertRegistration, getRegistration } from '../src/db.js';
import { ACCOMMODATION_CONFIG } from '../src/fields.js';
import {
  requiredCatalogSlugs,
  cleanRoomName,
  formatRoomBedLabel,
  buildCatalogAccommodationConfig,
  buildLiveAccommodationHouses,
  checkAccommodationBedChoice,
} from '../src/domain/catalog-options.js';
import { inspectAccommodationBeds } from '../src/domain/catalog-migration.js';
import { OCCUPANCY_COLUMNS, occupancyConfig, formatOccupancyCell } from '../public/js/admin/windows/catalog-occupancy.js';
import { migrationDialogBody } from '../public/js/admin/windows/catalog-migration.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

// ------------------------------------------------------------ čistá logika ----

test('PR5 domain: sestavení nabídky ubytování, obsazenost, kontrola lůžek a migrace', async (t) => {
  const housesCatalog = {
    rows: [
      { id: 10, archived: false, aliases: {}, data: { name: 'Hotel Rada', short_name: 'Rada', subtitle: 'Pokoje', price_czk: 1700, price_eur: 68, unlimited: false } },
      { id: 11, archived: false, aliases: { name: ['Vlastní ubytování'] }, data: { name: 'Vlastní stan', short_name: '', subtitle: '', price_czk: 0, price_eur: 0, unlimited: true } },
      { id: 12, archived: true, aliases: {}, data: { name: 'Archivní objekt', price_czk: 900, price_eur: 36, unlimited: false } },
      { id: 13, archived: false, aliases: {}, data: { name: 'Nový dům', price_czk: 1200, price_eur: 48, unlimited: false } },
    ],
  };
  const roomsCatalog = {
    rows: [
      { id: 101, archived: false, data: { house: 10, name: 'Pokoj - 01', beds: 3, price_czk: '', price_eur: null, badge: 'KLID', badge_color: '#123456', audience: 'Kdokoli' } },
      { id: 102, archived: false, data: { house: 10, name: 'Pokoj 02', beds: 2, price_czk: 0, price_eur: 0, badge: '', badge_color: '', audience: 'Jen ženy' } },
      { id: 103, archived: true, data: { house: 10, name: 'Pokoj 03', beds: 2, price_czk: 1500, price_eur: 60 } },
      { id: 104, archived: false, data: { house: 11, name: 'Vlastní stan', beds: 10, price_czk: 0, price_eur: 0 } },
      { id: 105, archived: false, data: { house: 13, name: 'Apartmán A', beds: 4, price_czk: 1500, price_eur: 60 } },
    ],
  };

  await t.test('requiredCatalogSlugs zahrne rooms_accommodation pro houses', () => {
    const slugs = requiredCatalogSlugs([{ key: 'accommodation_house', catalogSource: { catalog: 'houses' } }]);
    assert.deepEqual(slugs.sort(), ['houses', 'rooms_accommodation']);
    assert.equal(cleanRoomName('Pokoj - 01'), 'Pokoj 01');
    assert.equal(formatRoomBedLabel('Pokoj - 01', 2, false), 'Pokoj 01 / Lůžko 2');
    assert.equal(formatRoomBedLabel('Vlastní stan', 1, true), 'Vlastní stan');
  });

  const configs = buildCatalogAccommodationConfig(housesCatalog, roomsCatalog, ACCOMMODATION_CONFIG);

  await t.test('buildCatalogAccommodationConfig filtruje archivované, dědí ceny (0 platí), mapuje id', () => {
    assert.deepEqual(configs.map((h) => h.id), ['rada', 'vlastni', 'house_13']);
    const rada = configs.find((h) => h.id === 'rada');
    assert.equal(rada.rooms.length, 2);
    assert.deepEqual(
      { priceCzk: rada.rooms[0].priceCzk, priceEur: rada.rooms[0].priceEur, badge: rada.rooms[0].badge, badgeColor: rada.rooms[0].badgeColor },
      { priceCzk: 1700, priceEur: 68, badge: 'KLID', badgeColor: '#123456' },
    );
    assert.equal(rada.rooms[1].priceCzk, 0, 'nulová cena pokoje se nepřepisuje cenou objektu');
    assert.equal(rada.rooms[1].priceEur, 0);
    assert.equal(rada.rooms[1].badge, null);

    const own = configs.find((h) => h.id === 'vlastni');
    assert.equal(own.shortName, 'Vlastní stan');
    assert.equal(own.unlimited, true);
  });

  await t.test('buildLiveAccommodationHouses maskuje jména (Jan N.), zachovává 999 a počítá roomCounts', () => {
    const occupied = [
      { id: 1, first_name: 'Jan', last_name: 'Novák', gender: 'Muž', accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 01 / Lůžko 1' },
      { id: 2, first_name: 'Eva', last_name: 'Malá', gender: 'Žena', accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj - 01 / Lůžko 2' },
      { id: 3, first_name: 'Petr', last_name: 'Dvořák', gender: 'Muž', accommodation_house: 'Vlastní stan', accommodation_bed: 'Vlastní stan' },
      { id: 4, first_name: 'Anna', last_name: 'Černá', gender: 'Žena', accommodation_house: 'Vlastní stan', accommodation_bed: 'Vlastní stan' },
    ];
    const { houses, roomCounts } = buildLiveAccommodationHouses(configs, occupied);
    const rada = houses.find((h) => h.id === 'rada');
    assert.equal(rada.totalBeds, 5);
    assert.equal(rada.occupiedBeds, 2);
    assert.equal(rada.freeBeds, 3);
    assert.equal(rada.rooms[0].beds[0].isOccupied, true);
    assert.equal(rada.rooms[0].beds[0].occupant, 'Jan N.');
    assert.equal(rada.rooms[0].beds[1].isOccupied, true);
    assert.equal(rada.rooms[0].beds[1].occupant, 'Eva M.');
    assert.equal(rada.rooms[0].beds[2].isOccupied, false);

    const own = houses.find((h) => h.id === 'vlastni');
    assert.equal(own.totalBeds, 999);
    assert.equal(own.freeBeds, 999);
    assert.equal(own.occupiedBeds, 0);

    assert.equal(roomCounts[101], 2);
    assert.equal(roomCounts[102], 0);
    assert.equal(roomCounts[104], 2, 'neomezený pokoj počítá všechny registrace v objektu');
  });

  await t.test('checkAccommodationBedChoice ověří objekt, neomezenost i index lůžka', () => {
    assert.deepEqual(checkAccommodationBedChoice(configs, 'Hotel Rada', 'Pokoj 01 / Lůžko 3'), { ok: true, unlimited: false });
    assert.deepEqual(checkAccommodationBedChoice(configs, 'Hotel Rada', 'Pokoj - 01 / Lůžko 1'), { ok: true, unlimited: false });
    assert.deepEqual(checkAccommodationBedChoice(configs, 'Vlastní stan', 'Kdekoliv'), { ok: true, unlimited: true });
    assert.equal(checkAccommodationBedChoice(configs, 'Archivní objekt', 'Pokoj 01 / Lůžko 1').ok, false);
    assert.equal(checkAccommodationBedChoice(configs, 'Hotel Rada', 'Pokoj 01 / Lůžko 4').ok, false);
    assert.equal(checkAccommodationBedChoice(configs, 'Hotel Rada', 'Pokoj 03 / Lůžko 1').ok, false);
  });

  await t.test('inspectAccommodationBeds odhalí sirotky jen pomocí počtů (ADR-003)', () => {
    const res = inspectAccommodationBeds([
      { house: 'Hotel Rada', bed: 'Pokoj 01 / Lůžko 1', count: 2 },
      { house: 'Hotel Rada', bed: 'Pokoj 03 / Lůžko 1', count: 3 },
      { house: 'Neexistující', bed: 'Lůžko 1', count: 1 },
    ], configs);
    assert.equal(res.okCount, 2);
    assert.equal(res.orphanCount, 4);
    assert.equal(res.issues.length, 2);
    assert.equal(res.issues[0].count, 3);
    assert.match(res.issues[0].reason, /už v nabídce neexistuje/);
  });
});

// --------------------------------------------------------------- API / DB ----

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function api(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

let ipCounter = 10;
function register(slug, data) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.79.0.${ipCounter}` },
    body: JSON.stringify({
      slug,
      gdpr_consent: true,
      first_name: 'Karel',
      last_name: 'Novotný',
      accommodation: 'Ano',
      ...data,
    }),
  });
}

test('PR5 API: ubytování z číselníků, obsazenost, validace, kaskáda a náhled migrace', async (t) => {
  const stamp = Date.now();
  const slug = `catalogs-pr5-${stamp}`;
  const formId = createForm({ slug, title: `Ubytování PR5 ${stamp}` });
  const admin = await devLogin('superadmin@test.local');
  const email = (n) => `pr5.${n}.${stamp}@test.local`;

  const housesDetail = await (await api(admin, 'GET', '/api/admin/catalogs/houses')).json();
  const roomsDetail = await (await api(admin, 'GET', '/api/admin/catalogs/rooms_accommodation')).json();
  const radaHouse = housesDetail.rows.find((r) => r.data.name === 'Hotel Rada');
  const ownHouse = housesDetail.rows.find((r) => r.data.name === 'Vlastní ubytování');
  const radaRoom1 = roomsDetail.rows.find((r) => r.data.house === radaHouse.id && r.data.name === 'Pokoj 01');
  const radaRoom2 = roomsDetail.rows.find((r) => r.data.house === radaHouse.id && r.data.name === 'Pokoj 02');
  const ownRoom = roomsDetail.rows.find((r) => r.data.house === ownHouse.id);
  assert.ok(radaHouse && ownHouse && radaRoom1 && radaRoom2 && ownRoom, 'Seeded ubytovací objekty a pokoje existují');

  let addedRoomId = null;
  let addedHouseId = null;
  let addedUnlimitedRoomId = null;
  let archivedRoom2 = false;
  let archivedHouseId = null;
  let room1Edited = false;

  try {
    await t.test('catalogs_live = false: úprava pokoje nezmění /api/forms/:slug/rooms', async () => {
      assert.equal((await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled, false);
      const edit = await api(admin, 'PATCH', `/api/admin/catalogs/rooms_accommodation/rows/${radaRoom1.id}`, {
        data: { beds: 4, price_czk: 2100, badge: 'VIP', badge_color: '#112233' },
      });
      assert.equal(edit.status, 200);
      room1Edited = true;

      const roomsRes = await (await fetch(`${BASE}/api/forms/${slug}/rooms`)).json();
      const rada = roomsRes.houses.find((h) => h.id === 'rada');
      const r1 = rada.rooms.find((r) => r.name === 'Pokoj 01');
      assert.equal(r1.bedsCount, 2, 'při vypnutém přepínači platí ACCOMMODATION_CONFIG');
      assert.equal(r1.priceCzk, 1700);
      assert.equal(r1.badge, null);
    });

    await t.test('catalogs_live = true: /rooms reflektuje úpravy, nový pokoj, archivaci i manual fallback', async () => {
      assert.equal((await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);

      // Přidání pokoje do Hotelu Rada
      const addRoomRes = await api(admin, 'POST', '/api/admin/catalogs/rooms_accommodation/rows', {
        data: { house: radaHouse.id, name: `Pokoj - 99 ${stamp}`, beds: 3, price_czk: 0, price_eur: 0, badge: 'NOVÝ', badge_color: '#2e7d32', audience: 'Kdokoli' },
      });
      assert.equal(addRoomRes.status, 200, await addRoomRes.clone().text());
      addedRoomId = (await addRoomRes.json()).id;

      // Archivace Pokoje 02 a jednoho dočasného objektu
      assert.equal((await api(admin, 'POST', `/api/admin/catalogs/rooms_accommodation/rows/${radaRoom2.id}/archive`, { archived: true })).status, 200);
      archivedRoom2 = true;

      const addArchHouse = await api(admin, 'POST', '/api/admin/catalogs/houses/rows', {
        data: { name: `ArchDům ${stamp}`, short_name: 'ArchDům', price_czk: 500, price_eur: 20, unlimited: false },
      });
      assert.equal(addArchHouse.status, 200);
      archivedHouseId = (await addArchHouse.json()).id;
      assert.equal((await api(admin, 'POST', `/api/admin/catalogs/houses/rows/${archivedHouseId}/archive`, { archived: true })).status, 200);

      const roomsRes = await (await fetch(`${BASE}/api/forms/${slug}/rooms`)).json();
      assert.ok(!roomsRes.houses.some((h) => h.name === `ArchDům ${stamp}`), 'archivovaný objekt není v /rooms');

      const rada = roomsRes.houses.find((h) => h.id === 'rada');
      assert.ok(!rada.rooms.some((r) => r.name === 'Pokoj 02'), 'archivovaný pokoj není v /rooms');

      const r1 = rada.rooms.find((r) => r.name === 'Pokoj 01');
      assert.equal(r1.bedsCount, 4);
      assert.equal(r1.priceCzk, 2100);
      assert.equal(r1.badge, 'VIP');
      assert.equal(r1.badgeColor, '#112233');

      const added = rada.rooms.find((r) => r.name === `Pokoj - 99 ${stamp}`);
      assert.ok(added);
      assert.equal(added.priceCzk, 0, 'nulová cena je zachována');
      assert.equal(added.beds[0].bedLabel, `Pokoj 99 ${stamp} / Lůžko 1`);

      // Fallback na manual seznam pro konkrétní formulář
      db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify({ accommodation_house: { optionsSource: 'manual' } }), formId);
      const manualRes = await (await fetch(`${BASE}/api/forms/${slug}/rooms`)).json();
      const radaManual = manualRes.houses.find((h) => h.id === 'rada');
      assert.equal(radaManual.rooms.find((r) => r.name === 'Pokoj 01').bedsCount, 2);
      assert.ok(radaManual.rooms.some((r) => r.name === 'Pokoj 02'));
      db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run('{}', formId);
    });

    await t.test('POST /api/register: 409 pro archivovaný pokoj nebo neplatný index lůžka; neomezený objekt bez konfliktu', async () => {
      // Snížíme Pokoj 01 na 1 lůžko
      assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/rooms_accommodation/rows/${radaRoom1.id}`, { data: { beds: 1 } })).status, 200);

      const archRes = await register(slug, {
        email: email('archroom'),
        accommodation_house: 'Hotel Rada',
        accommodation_bed: 'Pokoj 02 / Lůžko 1',
      });
      assert.equal(archRes.status, 409);
      assert.match((await archRes.json()).errors.accommodation_bed, /už v nabídce neexistuje/);

      const overBedRes = await register(slug, {
        email: email('overbed'),
        accommodation_house: 'Hotel Rada',
        accommodation_bed: 'Pokoj 01 / Lůžko 2',
      });
      assert.equal(overBedRes.status, 409);
      assert.match((await overBedRes.json()).errors.accommodation_bed, /už v nabídce neexistuje/);

      // Vlastní neomezený objekt z číselníku
      const customHouseName = `Stanové městečko ${stamp}`;
      const hRes = await api(admin, 'POST', '/api/admin/catalogs/houses/rows', {
        data: { name: customHouseName, short_name: 'Stany', price_czk: 200, price_eur: 8, unlimited: true },
      });
      assert.equal(hRes.status, 200);
      addedHouseId = (await hRes.json()).id;
      const rRes = await api(admin, 'POST', '/api/admin/catalogs/rooms_accommodation/rows', {
        data: { house: addedHouseId, name: 'Louka', beds: 50 },
      });
      assert.equal(rRes.status, 200);
      addedUnlimitedRoomId = (await rRes.json()).id;

      const [u1, u2, n1, n2] = await Promise.all([
        register(slug, { email: email('u1'), accommodation_house: customHouseName, accommodation_bed: 'Louka' }),
        register(slug, { email: email('u2'), accommodation_house: customHouseName, accommodation_bed: 'Louka' }),
        register(slug, { email: email('n1'), accommodation_house: 'Vlastní ubytování', accommodation_bed: 'Vlastní ubytování' }),
        register(slug, { email: email('n2'), accommodation_house: 'Nepotřebuji ubytování', accommodation_bed: 'Bez ubytování' }),
      ]);
      assert.equal(u1.status, 200);
      assert.equal(u2.status, 200, 'nový neomezený objekt v číselníku nezpůsobí 409');
      assert.equal(n1.status, 200);
      assert.equal(n2.status, 200);

      // Souběžný pokus o totéž lůžko v tx(): právě jedna registrace uspěje, druhá dostane 409
      const [c1, c2] = await Promise.all([
        register(slug, { email: email('c1'), accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 01 / Lůžko 1' }),
        register(slug, { email: email('c2'), accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 01 / Lůžko 1' }),
      ]);
      assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [200, 409]);
    });

    await t.test('occupancy pro rooms_accommodation vrací obsazenost běžného i neomezeného pokoje a /rooms maskuje jméno', async () => {
      const okReg = await register(slug, {
        email: email('occ1'),
        accommodation_house: 'Hotel Rada',
        accommodation_bed: `Pokoj 99 ${stamp} / Lůžko 1`,
      });
      assert.equal(okReg.status, 200, await okReg.clone().text());

      const occRes = await api(admin, 'GET', `/api/admin/catalogs/rooms_accommodation/occupancy?formId=${formId}`);
      assert.equal(occRes.status, 200);
      const occ = await occRes.json();
      assert.equal(occ.counts[addedRoomId], 1);
      assert.equal(occ.counts[addedUnlimitedRoomId], 2);

      const roomsLive = await (await fetch(`${BASE}/api/forms/${slug}/rooms`)).json();
      const addedRoom = roomsLive.houses.find((h) => h.id === 'rada').rooms.find((r) => r.name === `Pokoj - 99 ${stamp}`);
      assert.equal(addedRoom.beds[0].isOccupied, true);
      assert.equal(addedRoom.beds[0].occupant, 'Karel N.');
      assert.ok(!JSON.stringify(roomsLive).includes('Novotný'), '/rooms nesmí prozradit celé příjmení');
    });

    await t.test('kaskádové přejmenování pokoje přepíše accommodation_bed, zapíše alias a audit', async () => {
      const regBefore = db.prepare('SELECT id FROM registrations WHERE form_id = ? AND email = ?').get(formId, email('occ1'));
      const newRoomName = `Pokoj - 199 ${stamp}`;
      const renameRes = await api(admin, 'PATCH', `/api/admin/catalogs/rooms_accommodation/rows/${addedRoomId}`, {
        data: { name: newRoomName },
      });
      assert.equal(renameRes.status, 200, await renameRes.clone().text());
      const body = await renameRes.json();
      assert.ok(body.cascade.some((c) => c.field === 'accommodation_bed' && c.from === `Pokoj - 99 ${stamp}` && c.to === newRoomName && c.count === 1));
      assert.ok(body.aliases.name.includes(`Pokoj - 99 ${stamp}`));

      const regAfter = getRegistration(regBefore.id);
      assert.equal(regAfter.accommodation_bed, `Pokoj 199 ${stamp} / Lůžko 1`);

      const cascadeAudit = db.prepare("SELECT * FROM audit_log WHERE action = 'catalog_cascade' AND field = 'catalog:rooms_accommodation' ORDER BY id DESC LIMIT 1").get();
      assert.ok(cascadeAudit);
      assert.ok(cascadeAudit.note.includes(newRoomName));
    });

    await t.test('náhled migrace obsahuje beds (okCount, orphanCount, issues) bez PII', async () => {
      insertRegistration({
        first_name: 'TajnéJméno',
        last_name: 'TajnéPříjmení',
        email: email('orphanbed'),
        accommodation_house: 'Hotel Rada',
        accommodation_bed: 'Pokoj 02 / Lůžko 1',
      }, { formId });

      const migRes = await api(admin, 'GET', '/api/admin/catalogs/migration');
      assert.equal(migRes.status, 200);
      const preview = await migRes.json();
      assert.ok(preview.beds);
      assert.ok(preview.beds.okCount >= 3);
      assert.ok(preview.beds.orphanCount >= 1);
      const issue = preview.beds.issues.find((i) => i.house === 'Hotel Rada' && i.bed === 'Pokoj 02 / Lůžko 1');
      assert.ok(issue);
      assert.ok(issue.count >= 1);
      assert.match(issue.reason, /už v nabídce neexistuje/);

      const raw = JSON.stringify(preview);
      assert.ok(!raw.includes('TajnéJméno') && !raw.includes('TajnéPříjmení'), 'náhled migrace nesmí obsahovat jména (ADR-003)');
    });

    await t.test('přejmenování pokoje při catalogs_live = false uloží alias, ale nekaskáduje do registrací', async () => {
      assert.equal((await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: false })).status, 200);
      const regBefore = db.prepare('SELECT id, accommodation_bed FROM registrations WHERE form_id = ? AND email = ?').get(formId, email('occ1'));
      const offlineName = `Pokoj - 299 ${stamp}`;
      const renameRes = await api(admin, 'PATCH', `/api/admin/catalogs/rooms_accommodation/rows/${addedRoomId}`, {
        data: { name: offlineName },
      });
      assert.equal(renameRes.status, 200);
      const body = await renameRes.json();
      assert.equal(body.cascade, undefined, 'při vypnutém catalogs_live se kaskáda nespouští');
      assert.ok(body.aliases.name.includes(`Pokoj - 199 ${stamp}`), 'starý název se uloží do aliasů vždy');
      assert.equal(getRegistration(regBefore.id).accommodation_bed, regBefore.accommodation_bed);
    });
  } finally {
    if (addedRoomId) await api(admin, 'DELETE', `/api/admin/catalogs/rooms_accommodation/rows/${addedRoomId}`);
    if (addedUnlimitedRoomId) await api(admin, 'DELETE', `/api/admin/catalogs/rooms_accommodation/rows/${addedUnlimitedRoomId}`);
    if (addedHouseId) await api(admin, 'DELETE', `/api/admin/catalogs/houses/rows/${addedHouseId}`);
    if (archivedHouseId) await api(admin, 'DELETE', `/api/admin/catalogs/houses/rows/${archivedHouseId}`);
    if (archivedRoom2) await api(admin, 'POST', `/api/admin/catalogs/rooms_accommodation/rows/${radaRoom2.id}/archive`, { archived: false });
    if (room1Edited) {
      await api(admin, 'PATCH', `/api/admin/catalogs/rooms_accommodation/rows/${radaRoom1.id}`, {
        data: { beds: radaRoom1.data.beds, price_czk: radaRoom1.data.price_czk, badge: radaRoom1.data.badge, badge_color: radaRoom1.data.badge_color },
      });
    }
    await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: false });
    deleteForm(formId);
  }
});

// ---------------------------------------------------------------------- UI ----

test('PR5 UI: obsazenost pokojů v číselnících a kontrola lůžek v náhledu migrace', async (t) => {
  await t.test('occupancyConfig pro rooms_accommodation a formátování buňky obsazenosti', () => {
    assert.deepEqual(OCCUPANCY_COLUMNS.rooms_accommodation, { label: 'Obsazeno', limitKey: 'beds', fullText: 'PLNO' });
    assert.deepEqual(occupancyConfig({ slug: 'rooms_accommodation' }), { label: 'Obsazeno', limitKey: 'beds', fullText: 'PLNO' });

    const partial = formatOccupancyCell(2, 3, 'PLNO');
    assert.match(partial, /2\/3/);
    assert.match(partial, /width:67%/);
    assert.ok(!partial.includes('PLNO'));

    const full = formatOccupancyCell(3, 3, 'PLNO');
    assert.match(full, /3\/3/);
    assert.match(full, /class="catalog-meter full"/);
    assert.match(full, /<span class="catalog-full">PLNO<\/span>/);
  });

  await t.test('migrationDialogBody vykreslí preview.beds.issues s orphanCount a escapuje HTML', () => {
    const html = migrationDialogBody({
      state: null,
      live: false,
      summary: { ok: 4, auto: 0, suggest: 0, orphan: 0 },
      templates: [],
      fields: [],
      beds: {
        okCount: 4,
        orphanCount: 3,
        issues: [
          { house: 'Hotel <img src=x onerror=alert(1)>', bed: 'Pokoj <script>y</script>', count: 2 },
          { house: 'Hotel Rada', bed: 'Pokoj 02 / Lůžko 1', count: 1 },
        ],
      },
    }, { isSuperadmin: true });

    assert.match(html, /class="catalog-warn"/);
    assert.ok(html.includes('(3×)'), 'zobrazí celkový orphanCount');
    assert.ok(!html.includes('<img src=x'), 'XSS payload v house musí být escapovaný');
    assert.ok(!html.includes('<script>y'), 'XSS payload v bed musí být escapovaný');
    assert.ok(html.includes('Hotel &lt;img src=x onerror=alert(1)&gt; · Pokoj &lt;script&gt;y&lt;/script&gt; (2×)'));
    assert.ok(html.includes('Hotel Rada · Pokoj 02 / Lůžko 1 (1×)'));
  });
});
