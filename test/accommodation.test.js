import test from 'node:test';
import assert from 'node:assert/strict';
import { db, deleteRegistration } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

function makePayload(overrides = {}) {
  return {
    first_name: 'Martin',
    last_name: 'Dvořák',
    email: `bed.test.${Date.now()}.${Math.floor(Math.random() * 10000)}@example.com`,
    phone: '777 555 111',
    birth_date: '1995-08-20',
    gender: 'Muž',
    street: 'Nádražní 12',
    city: 'Ostrava',
    zip: '70200',
    ticket_type: 'Standard',
    tshirt_size: 'L',
    diet: 'Bez omezení',
    transport: 'Vlak',
    emergency_name: 'Jana Dvořáková',
    emergency_phone: '777 666 555',
    accommodation: 'Ano',
    gdpr_consent: true,
    ...overrides,
  };
}

test('Ubytování: Grafický výběr pokojů a lůžek (MC 2026)', async (t) => {
  const createdIds = [];

  t.after(() => {
    for (const id of createdIds) {
      try {
        deleteRegistration(id);
      } catch (err) {
        // ignore
      }
    }
  });

  await t.test('GET /api/forms/:slug/rooms vrací živou obsazenost a chrání soukromí (Jan N.)', async () => {
    const res = await fetch(`${BASE}/api/forms/hlavni-2026/rooms`);
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.houses));
    assert.ok(data.houses.length >= 6);

    const matejcka = data.houses.find((h) => h.id === 'matejcka');
    assert.ok(matejcka, 'Objekt DM Matějčka existuje');
    assert.equal(matejcka.rooms.length, 34, 'Matějčka má 34 pokojů');
    assert.equal(matejcka.totalBeds, 102, 'Matějčka má 102 lůžek');

    const rada = data.houses.find((h) => h.id === 'rada');
    assert.ok(rada, 'Hotel Rada existuje');
    assert.equal(rada.rooms.length, 19, 'Rada má 19 pokojů');
    assert.equal(rada.totalBeds, 38, 'Rada má 38 lůžek');

    const sboryZeny = data.houses.find((h) => h.id === 'sbory_zeny');
    assert.ok(sboryZeny, 'Objekt Sbory - ženy existuje');
    assert.equal(sboryZeny.rooms[0].name, 'Ostrava-Zábřeh');
    assert.equal(sboryZeny.rooms[0].badge, 'POUZE ŽENY');

    const sbory = data.houses.find((h) => h.id === 'sbory');
    assert.ok(sbory, 'Objekt Sbory existuje');
    assert.equal(sbory.rooms.length, 2);
    assert.equal(sbory.rooms[0].name, 'Dětmarovice');
    assert.equal(sbory.rooms[0].badge, 'VYHRAZENO PRO RODINY');
    assert.equal(sbory.rooms[1].name, 'Ostrava-Svinov');
    assert.equal(sbory.rooms[1].badge, 'POUZE MUŽI');

    // Ověření maskování jmen: pokud je lůžko obsazeno, nesmí obsahovat celé příjmení
    for (const h of data.houses) {
      for (const r of h.rooms) {
        for (const b of r.beds) {
          if (b.isOccupied && b.occupant) {
            const parts = b.occupant.split(' ');
            if (parts.length > 1) {
              const surnamePart = parts[parts.length - 1];
              assert.ok(surnamePart.endsWith('.'), `Příjmení musí být zkráceno na iniciálu s tečkou, bylo: ${b.occupant}`);
            }
          }
        }
      }
    }
  });

  await t.test('POST /api/register zarezervuje volné lůžko a zamezí dvojí rezervaci (409 Conflict)', async () => {
    // 0. Dynamicky najdeme volné lůžko v DM Matějčka
    const initialRes = await fetch(`${BASE}/api/forms/hlavni-2026/rooms`);
    const initialData = await initialRes.json();
    const matejckaHouse = initialData.houses.find((h) => h.id === 'matejcka');

    let freeRoom = null;
    let freeBed = null;
    for (const r of matejckaHouse.rooms) {
      const fb = r.beds.find((b) => !b.isOccupied);
      if (fb) {
        freeRoom = r;
        freeBed = fb;
        break;
      }
    }
    assert.ok(freeBed, 'V DM Matějčka musí existovat alespoň jedno volné lůžko');

    const testBed = freeBed.bedLabel;
    const houseName = matejckaHouse.name;
    const bedIndex = freeBed.bedIndex;
    const roomName = freeRoom.name;

    // 1. První registrace úspěšně získá lůžko
    const res1 = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makePayload({
        first_name: 'Martin',
        last_name: 'Dvořák',
        accommodation_house: houseName,
        accommodation_bed: testBed,
      }))
    });

    const data1 = await res1.json();
    assert.equal(res1.status, 200, `První registrace má projít: ${JSON.stringify(data1)}`);
    assert.ok(data1.ok);
    createdIds.push(data1.internalId);

    // 2. Druhá registrace na STEJNÉ lůžko musí selhat s 409 Conflict
    const res2 = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makePayload({
        first_name: 'Tomáš',
        last_name: 'Novák',
        accommodation_house: houseName,
        accommodation_bed: testBed,
      }))
    });

    assert.equal(res2.status, 409, 'Druhá registrace na obsazené lůžko musí vrátit 409 Conflict');
    const data2 = await res2.json();
    assert.ok(data2.error.includes('již bylo obsazeno'));

    // 3. Po obsazení se lůžko objeví v GET /api/forms/:slug/rooms jako obsazené účastníkem "Martin D."
    const roomsRes = await fetch(`${BASE}/api/forms/hlavni-2026/rooms`);
    const roomsData = await roomsRes.json();
    const matejckaAfter = roomsData.houses.find((h) => h.id === 'matejcka');
    const targetRoom = matejckaAfter.rooms.find((r) => r.name === roomName);
    assert.ok(targetRoom);
    const targetBed = targetRoom.beds.find((b) => b.bedIndex === bedIndex);
    assert.ok(targetBed);
    assert.equal(targetBed.isOccupied, true);
    assert.equal(targetBed.occupant, 'Martin D.');
    assert.equal(targetBed.gender, 'Muž');
  });

  await t.test('Vlastní ubytování umožňuje opakovaný výběr bez konfliktu', async () => {
    const resA = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makePayload({
        first_name: 'Alena',
        last_name: 'Bílá',
        accommodation_house: 'Vlastní ubytování',
        accommodation_bed: 'Vlastní ubytování',
      }))
    });
    const dataA = await resA.json();
    assert.equal(resA.status, 200);
    createdIds.push(dataA.internalId);

    const resB = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makePayload({
        first_name: 'Bára',
        last_name: 'Černá',
        accommodation_house: 'Vlastní ubytování',
        accommodation_bed: 'Vlastní ubytování',
      }))
    });
    const dataB = await resB.json();
    assert.equal(resB.status, 200, 'Vlastní ubytování nesmí způsobovat 409 konflikt');
    createdIds.push(dataB.internalId);
  });
});
