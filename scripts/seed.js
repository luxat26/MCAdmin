// Vygeneruje testovací data: 500 registrací + testovací admin účty.
// Použití:  npm run seed            (500 registrací)
//           npm run seed -- --count=1000
import { db, tx, audit, insertRegistration } from '../src/db.js';
import { FIELDS } from '../src/fields.js';
import { validateRegistration, nowLocal } from '../src/validate.js';

const count = Number(process.argv.find((a) => a.startsWith('--count='))?.split('=')[1] ?? 500);

// --- deterministický generátor (stejná data při každém spuštění) ---
let seed = 20261015;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const chance = (p) => rnd() < p;
const weighted = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) if ((r -= w) < 0) return v;
  return pairs[pairs.length - 1][0];
};
const pad = (n) => String(n).padStart(2, '0');
const deaccent = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const MALE = ['Jan', 'Petr', 'Jakub', 'Tomáš', 'Martin', 'Lukáš', 'Ondřej', 'David', 'Michal', 'Filip', 'Vojtěch', 'Adam', 'Matěj', 'Jiří', 'Pavel', 'Josef', 'František', 'Marek', 'Daniel', 'Šimon', 'Štěpán', 'Radek', 'Vít', 'Roman', 'Karel', 'Dominik', 'Patrik', 'Zdeněk', 'Václav', 'Antonín', 'Kryštof', 'Miroslav'];
const FEMALE = ['Jana', 'Tereza', 'Eliška', 'Anna', 'Lucie', 'Kateřina', 'Petra', 'Veronika', 'Barbora', 'Markéta', 'Klára', 'Adéla', 'Natálie', 'Kristýna', 'Michaela', 'Martina', 'Lenka', 'Zuzana', 'Hana', 'Eva', 'Karolína', 'Nikola', 'Simona', 'Monika', 'Denisa', 'Šárka', 'Aneta', 'Vendula', 'Linda', 'Božena', 'Dagmar', 'Alena'];
const SURNAMES = [
  ['Novák', 'Nováková'], ['Svoboda', 'Svobodová'], ['Novotný', 'Novotná'], ['Dvořák', 'Dvořáková'], ['Černý', 'Černá'],
  ['Procházka', 'Procházková'], ['Kučera', 'Kučerová'], ['Veselý', 'Veselá'], ['Horák', 'Horáková'], ['Němec', 'Němcová'],
  ['Marek', 'Marková'], ['Pospíšil', 'Pospíšilová'], ['Pokorný', 'Pokorná'], ['Hájek', 'Hájková'], ['Král', 'Králová'],
  ['Jelínek', 'Jelínková'], ['Růžička', 'Růžičková'], ['Beneš', 'Benešová'], ['Fiala', 'Fialová'], ['Sedláček', 'Sedláčková'],
  ['Doležal', 'Doležalová'], ['Zeman', 'Zemanová'], ['Kolář', 'Kolářová'], ['Navrátil', 'Navrátilová'], ['Čermák', 'Čermáková'],
  ['Vaněk', 'Vaňková'], ['Urban', 'Urbanová'], ['Blažek', 'Blažková'], ['Kříž', 'Křížová'], ['Kovář', 'Kovářová'],
  ['Bartoš', 'Bartošová'], ['Vlček', 'Vlčková'], ['Polák', 'Poláková'], ['Musil', 'Musilová'], ['Kopecký', 'Kopecká'],
  ['Šimek', 'Šimková'], ['Konečný', 'Konečná'], ['Malý', 'Malá'], ['Holub', 'Holubová'], ['Štěpánek', 'Štěpánková'],
];
const CITIES = [
  ['Praha', ['110 00', '120 00', '130 00', '140 00', '150 00', '160 00', '170 00', '100 00'], 30],
  ['Brno', ['602 00', '612 00', '615 00', '625 00'], 14],
  ['Ostrava', ['702 00', '708 00', '700 30'], 7],
  ['Plzeň', ['301 00', '312 00', '326 00'], 5],
  ['Liberec', ['460 01'], 3], ['Olomouc', ['779 00'], 4], ['České Budějovice', ['370 01'], 3],
  ['Hradec Králové', ['500 02', '500 03'], 3], ['Ústí nad Labem', ['400 01'], 2], ['Pardubice', ['530 02'], 3],
  ['Zlín', ['760 01'], 2], ['Kladno', ['272 01'], 2], ['Jihlava', ['586 01'], 2], ['Karlovy Vary', ['360 01'], 2],
  ['Tábor', ['390 01'], 1], ['Třebíč', ['674 01'], 1], ['Opava', ['746 01'], 1], ['Teplice', ['415 01'], 1],
];
const STREETS = ['Husova', 'Masarykova', 'Palackého', 'Nádražní', 'Komenského', 'Školní', 'Riegrova', 'Havlíčkova', 'Smetanova', 'Jiráskova', 'Žižkova', 'Tyršova', 'Nerudova', 'Sokolská', 'Lidická', 'Polní', 'Zahradní', 'Krátká', 'Dlouhá', 'Revoluční', 'Štefánikova', 'Vinohradská', 'Mánesova', 'Karlova', 'Bezručova', 'U Parku', 'Na Výsluní', 'Pod Lesem'];
const SCHOOLS = ['ČVUT v Praze', 'Univerzita Karlova', 'Masarykova univerzita', 'VUT v Brně', 'VŠE Praha', 'Mendelova univerzita', 'Univerzita Palackého', 'VŠB-TU Ostrava', 'Západočeská univerzita', 'Gymnázium Jana Nerudy', 'SPŠE Ječná', 'Gymnázium Brno, třída Kapitána Jaroše'];
const COMPANIES = ['Seznam.cz', 'Škoda Auto', 'ČEZ', 'Kiwi.com', 'Rohlik.cz', 'Česká spořitelna', 'O2 Czech Republic', 'Avast / Gen Digital', 'Komerční banka', 'Junák – český skaut', 'Freelancer', 'Městský úřad', 'Nemocnice Na Homolce', 'JetBrains', 'Productboard', 'Alza.cz'];
const ALLERGIES = ['Laktóza', 'Ořechy', 'Arašídy – silná alergie, mám u sebe adrenalin', 'Pyl, seno', 'Penicilin', 'Astma (mám inhalátor)', 'Diabetes 1. typu', 'Včelí a vosí bodnutí', 'Mořské plody', 'Kiwi, jahody', 'Vejce', 'Celer', 'Epilepsie – léky beru pravidelně'];
const EMAIL_DOMAINS = [['gmail.com', 45], ['seznam.cz', 30], ['email.cz', 10], ['centrum.cz', 5], ['outlook.com', 6], ['icloud.com', 4]];

const phone = () => `+420 ${pick(['6', '7'])}${int(0, 9)}${int(0, 9)} ${int(100, 999)} ${int(100, 999)}`;
const EVENT = new Date(2026, 10, 14);

function makePerson(usedEmails) {
  const female = chance(0.5);
  const first = female ? pick(FEMALE) : pick(MALE);
  const [sm, sf] = pick(SURNAMES);
  const last = female ? sf : sm;

  const age = weighted([[int(16, 19), 15], [int(20, 26), 40], [int(27, 40), 30], [int(41, 55), 11], [int(56, 70), 4]]);
  const birth = new Date(EVENT.getFullYear() - age, int(0, 11), int(1, 28));
  if (birth > new Date(EVENT.getFullYear() - age, EVENT.getMonth(), EVENT.getDate())) birth.setFullYear(birth.getFullYear() - 1);

  const [city, zips] = weighted(CITIES.map((c) => [c, c[2]]));
  const student = age <= 26 && chance(0.75);
  const ticket = student ? (chance(0.85) ? 'Student' : 'Standard') : weighted([['Standard', 80], ['VIP', 15], ['Student', 5]]);

  let base = `${deaccent(first)}.${deaccent(last)}`;
  if (chance(0.25)) base = `${deaccent(first)[0]}${deaccent(last)}`;
  if (chance(0.2)) base += int(1, 99);
  let email = `${base}@${weighted(EMAIL_DOMAINS)}`;
  for (let i = 2; usedEmails.has(email); i++) email = `${base}${i}@${weighted(EMAIL_DOMAINS)}`;
  usedEmails.add(email);

  const diet = weighted([['Bez omezení', 70], ['Vegetarián', 17], ['Vegan', 7], ['Bezlepková', 6]]);
  let allergies = chance(0.18) ? pick(ALLERGIES) : '';
  if (diet === 'Bezlepková' && chance(0.7)) allergies = allergies ? `Celiakie; ${allergies}` : 'Celiakie';

  const emFemale = chance(0.55);
  const [esm, esf] = chance(age < 25 ? 0.75 : 0.35) ? [sm, sf] : pick(SURNAMES);
  const emergencyName = `${emFemale ? pick(FEMALE) : pick(MALE)} ${emFemale ? esf : esm}`;

  return {
    first_name: first,
    last_name: last,
    email,
    phone: phone(),
    birth_date: `${birth.getFullYear()}-${pad(birth.getMonth() + 1)}-${pad(birth.getDate())}`,
    gender: chance(0.03) ? pick(['Jiné', 'Neuvádím']) : female ? 'Žena' : 'Muž',
    street: `${pick(STREETS)} ${int(1, 250)}${chance(0.3) ? '/' + int(1, 40) : ''}`,
    city,
    zip: pick(zips),
    organization: chance(0.12) ? '' : student ? pick(SCHOOLS) : pick(COMPANIES),
    ticket_type: ticket,
    tshirt_size: female
      ? weighted([['XS', 15], ['S', 35], ['M', 33], ['L', 13], ['XL', 4]])
      : weighted([['S', 6], ['M', 30], ['L', 34], ['XL', 20], ['XXL', 10]]),
    diet,
    allergies,
    accommodation: chance(age < 27 ? 0.55 : 0.35) ? 'Ano' : 'Ne',
    transport: weighted([['Vlak', 38], ['Auto', 32], ['Autobus', 22], ['Jiné', 8]]),
    emergency_name: emergencyName,
    emergency_phone: phone(),
    referral: chance(0.1) ? '' : weighted([['Sociální sítě', 32], ['Od přátel', 28], ['Web', 12], ['Newsletter', 8], ['Škola / práce', 12], ['Plakát', 4], ['Jiné', 4]]),
    photo_consent: chance(0.86) ? 'Ano' : 'Ne',
  };
}

// --- časy registrací: 15. 8. – 15. 10. 2026, ke konci hustší ---
const start = new Date(2026, 7, 15, 8).getTime();
const end = new Date(2026, 9, 15, 18).getTime();
const times = Array.from({ length: count }, () => new Date(start + (end - start) * Math.sqrt(rnd()))).sort((a, b) => a - b);

const used = new Set();
const people = times.map(() => makePerson(used));

// sanity check – všechna data musí projít stejnou validací jako formulář
for (const [i, p] of people.entries()) {
  const v = validateRegistration(p);
  if (!v.ok) throw new Error(`Vygenerovaný záznam #${i} je neplatný: ${JSON.stringify(v.errors)}`);
  people[i] = v.data;
}

const TEST_USERS = [
  { email: 'superadmin@test.local', name: 'Test Superadmin', role: 'superadmin', status: 'active', columns: [], e: 1, ed: 1, d: 1 },
  { email: 'pepik@test.local', name: 'Pepík Novák', role: 'admin', status: 'active', columns: ['first_name', 'last_name', 'email'], e: 0, ed: 0, d: 0 },
  { email: 'jana@test.local', name: 'Jana Dvořáková', role: 'admin', status: 'active', columns: ['first_name', 'last_name', 'ticket_type', 'tshirt_size', 'diet', 'allergies', 'accommodation', 'transport'], e: 1, ed: 0, d: 0 },
  { email: 'novacek@test.local', name: 'Nováček Čekající', role: 'admin', status: 'pending', columns: [], e: 0, ed: 0, d: 0 },
];

tx(() => {
  db.exec(`
    DELETE FROM registrations;
    DELETE FROM sync_snapshot;
    DELETE FROM deleted_registrations;
    DELETE FROM sync_issues;
    DELETE FROM audit_log;
    DELETE FROM sqlite_sequence WHERE name IN ('registrations', 'audit_log', 'sync_issues');
  `);
  for (const [i, p] of people.entries()) insertRegistration(p, { createdAt: nowLocal(times[i]) });

  for (const u of TEST_USERS) {
    db.prepare(
      `INSERT INTO users (email, name, role, status, columns, can_export, can_edit, can_delete, is_test, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, status = excluded.status,
         columns = excluded.columns, can_export = excluded.can_export, can_edit = excluded.can_edit,
         can_delete = excluded.can_delete, is_test = 1`
    ).run(u.email, u.name, u.role, u.status, JSON.stringify(u.columns), u.e, u.ed, u.d, nowLocal());
  }
  audit({ actor: 'Systém', action: 'seed', note: `Vygenerováno ${count} testovacích registrací` });
});

console.log(`✔ Vygenerováno ${count} registrací (${FIELDS.length} polí + systémové sloupce).`);
console.log('✔ Testovací účty: ' + TEST_USERS.map((u) => u.email).join(', '));
console.log('  Pokud už máš napojené Google Sheets, dej v adminu „Přepsat Sheets podle databáze“.');
