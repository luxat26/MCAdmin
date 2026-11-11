import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAge, computeStats } from '../src/stats.js';
import {
  db,
  insertRegistration,
  deleteRegistration,
  createForm,
  deleteForm
} from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

test('Statistika: calculateAge() přesný výpočet věku', async (t) => {
  const fixedNow = new Date(2026, 9, 19); // 19. října 2026

  await t.test('Správně spočítá věk ve formátu YYYY-MM-DD po narozeninách v daném roce', () => {
    // Narozen 10. ledna 2000 -> v říjnu 2026 má 26 let
    const age = calculateAge('2000-01-10', fixedNow);
    assert.equal(age, 26);
  });

  await t.test('Správně spočítá věk ve formátu YYYY-MM-DD před narozeninami v daném roce', () => {
    // Narozen 25. prosince 2000 -> v říjnu 2026 má ještě 25 let
    const age = calculateAge('2000-12-25', fixedNow);
    assert.equal(age, 25);
  });

  await t.test('Správně spočítá věk v českém formátu D.M.YYYY', () => {
    const age = calculateAge('15.5.2010', fixedNow);
    assert.equal(age, 16);
  });

  await t.test('Neplatné datum, prázdný řetězec nebo budoucí datum vrátí null', () => {
    assert.equal(calculateAge(''), null);
    assert.equal(calculateAge(null), null);
    assert.equal(calculateAge('neplatne-datum'), null);
    assert.equal(calculateAge('2030-01-01', fixedNow), null);
    assert.equal(calculateAge('1800-01-01', fixedNow), null);
  });
});

test('Statistika: computeStats() agregace a výpočty', async (t) => {
  const fixedNow = new Date(2026, 9, 19);

  const mockRecords = [
    { first_name: 'Anna', last_name: 'A', city: 'Brno', gender: 'Žena', birth_date: '2010-01-01', tshirt_size: 'S', diet: 'Vegetarián', ticket_type: 'Student', transport: 'Vlak' }, // 16 let (<18)
    { first_name: 'Bára', last_name: 'B', city: 'Brno', gender: 'Žena', birth_date: '2004-05-10', tshirt_size: 'M', diet: 'Bez omezení', ticket_type: 'Student', transport: 'Auto' }, // 22 let (18-25)
    { first_name: 'Cyril', last_name: 'C', city: 'Praha', gender: 'Muž', birth_date: '1996-03-15', tshirt_size: 'L', diet: 'Bez omezení', ticket_type: 'Standard', transport: 'Auto' }, // 30 let (26-35)
    { first_name: 'David', last_name: 'D', city: 'Ostrava', gender: 'Muž', birth_date: '1982-08-20', tshirt_size: 'XL', diet: 'Bezlepková', ticket_type: 'VIP', transport: 'Vlak' }, // 44 let (36-50)
    { first_name: 'Eva', last_name: 'E', city: 'Brno', gender: 'Žena', birth_date: '1965-11-05', tshirt_size: 'M', diet: 'Vegan', ticket_type: 'Standard', transport: 'Autobus' }, // 60 let (>50)
  ];

  await t.test('Plný přístup: Spočítá kompletní statistiky pro všechny sloupce', () => {
    const allowed = ['first_name', 'last_name', 'city', 'gender', 'birth_date', 'tshirt_size', 'diet', 'ticket_type', 'transport'];
    const res = computeStats({ records: mockRecords, allowedColumns: allowed, now: fixedNow });

    assert.equal(res.totalCount, 5);

    // Města
    assert.ok(res.cities);
    assert.equal(res.cities[0].label, 'Brno');
    assert.equal(res.cities[0].count, 3);
    assert.equal(res.cities[0].pct, 60.0);

    // Pohlaví
    assert.ok(res.gender);
    const females = res.gender.find((g) => g.label === 'Žena');
    const males = res.gender.find((g) => g.label === 'Muž');
    assert.equal(females.count, 3);
    assert.equal(females.pct, 60.0);
    assert.equal(males.count, 2);
    assert.equal(males.pct, 40.0);

    // Věk
    assert.ok(res.ageStats);
    assert.equal(res.ageStats.knownCount, 5);
    assert.equal(res.ageStats.min, 16);
    assert.equal(res.ageStats.max, 60);
    // Věky: 16, 22, 30, 44, 60 -> Průměr: (16+22+30+44+60)/5 = 34.4 let, Medián: 30
    assert.equal(res.ageStats.avg, 34.4);
    assert.equal(res.ageStats.median, 30);

    // Věkové kategorie
    const b = res.ageStats.brackets;
    assert.equal(b[0].count, 1); // <18 (16)
    assert.equal(b[1].count, 1); // 18-25 (22)
    assert.equal(b[2].count, 1); // 26-35 (30)
    assert.equal(b[3].count, 1); // 36-50 (44)
    assert.equal(b[4].count, 1); // >50 (60)
  });

  await t.test('Sloupcová práva: Omezený správce nedostane statistiky nepovolených sloupců', () => {
    // Uživatel má povoleny jen city a tshirt_size (nemá birth_date ani diet)
    const allowed = ['city', 'tshirt_size'];
    const res = computeStats({ records: mockRecords, allowedColumns: allowed, now: fixedNow });

    assert.equal(res.totalCount, 5);
    assert.ok(res.cities); // Má právo na město
    assert.ok(res.tshirt); // Má právo na tričko

    // Nemá právo -> musí být striktně null
    assert.equal(res.ageStats, null);
    assert.equal(res.gender, null);
    assert.equal(res.diet, null);
    assert.equal(res.transport, null);

    // Available columns pro custom graf musí obsahovat jen povolené
    const keys = res.availableColumns.map((c) => c.key);
    assert.deepEqual(keys, ['city', 'tshirt_size']);
  });

  await t.test('Custom analýza: seskupení podle města s filtrem na pohlaví a věk', () => {
    const allowed = ['city', 'gender', 'birth_date', 'tshirt_size', 'diet'];
    const res = computeStats({
      records: mockRecords,
      allowedColumns: allowed,
      customQuery: {
        groupBy: 'city',
        gender: 'žena',
        ageMin: 18,
        ageMax: 65
      },
      now: fixedNow
    });

    assert.ok(res.custom);
    assert.equal(res.custom.groupBy, 'city');
    // Ženy mezi 18 a 65 lety: Bára (22, Brno) a Eva (60, Brno) -> celkem 2
    assert.equal(res.custom.totalFiltered, 2);
    assert.equal(res.custom.items.length, 1);
    assert.equal(res.custom.items[0].label, 'Brno');
    assert.equal(res.custom.items[0].count, 2);
  });
});

test('API: Endpoint GET /api/admin/stats', async (t) => {
  await t.test('GET /api/admin/stats bez přihlášení vrátí 401', async () => {
    const res = await fetch(`${BASE}/api/admin/stats`);
    assert.equal(res.status, 401);
  });

  let superCookie;
  await t.test('Přihlášení jako superadmin', async () => {
    const loginRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@test.local' })
    });
    assert.equal(loginRes.status, 200);
    superCookie = loginRes.headers.get('set-cookie');
    assert.ok(superCookie);
  });

  await t.test('Superadmin má přístup k GET /api/admin/stats a dostane kompletní statistiky', async () => {
    const res = await fetch(`${BASE}/api/admin/stats`, {
      headers: { Cookie: superCookie }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.forms));
    assert.ok(data.stats);
    assert.ok(typeof data.stats.totalCount === 'number');
    assert.ok(data.stats.cities);
    assert.ok(data.stats.gender);
    assert.ok(Array.isArray(data.stats.availableColumns));
  });

  await t.test('Filtrování statistik podle konkrétního formId', async () => {
    const slug = 'stats-test-form-' + Date.now();
    const testFormId = createForm({
      title: 'Formulář pro test statistik',
      slug,
      sheetTab: 'StatsTestTab'
    });

    // Vložíme 1 záznam specificky do tohoto formuláře
    const regId = insertRegistration({
      first_name: 'Statistik',
      last_name: 'Testovací',
      city: 'Aš',
      gender: 'Muž',
      birth_date: '1990-01-01',
      ticket_type: 'VIP'
    }, { formId: testFormId });

    const res = await fetch(`${BASE}/api/admin/stats?formId=${testFormId}`, {
      headers: { Cookie: superCookie }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.formId, testFormId);
    assert.equal(data.stats.totalCount, 1);
    assert.equal(data.stats.cities[0].label, 'Aš');
    assert.equal(data.stats.cities[0].count, 1);

    // Úklid
    deleteRegistration(regId);
    deleteForm(testFormId);
  });
});
