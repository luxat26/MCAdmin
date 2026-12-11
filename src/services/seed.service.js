// =============================================================================
//  Layer 2 Service: Deterministic Mission Camp 2026 Participant Seeder
// =============================================================================

import { db, tx, audit, insertRegistration } from '../db.js';
import { WORKSHOPS, ACCOMMODATION_CONFIG } from '../fields.js';
import { formatRoomBedLabel } from '../domain/catalog-options.js';
import { validateRegistration, nowLocal } from '../validate.js';
import { isProductionEnvironment } from '../config.js';

const MALE = ['Jan', 'Petr', 'Jakub', 'Tomáš', 'Martin', 'Lukáš', 'Ondřej', 'David', 'Michal', 'Filip', 'Vojtěch', 'Adam', 'Matěj', 'Jiří', 'Pavel', 'Josef', 'František', 'Marek', 'Daniel', 'Šimon', 'Štěpán', 'Radek', 'Vít', 'Roman', 'Karel', 'Dominik', 'Patrik', 'Zdeněk', 'Václav', 'Antonín', 'Kryštof', 'Miroslav', 'Samuel', 'Matej', 'Juraj', 'Matúš'];
const FEMALE = ['Jana', 'Tereza', 'Eliška', 'Anna', 'Lucie', 'Kateřina', 'Petra', 'Veronika', 'Barbora', 'Markéta', 'Klára', 'Adéla', 'Natálie', 'Kristýna', 'Michaela', 'Martina', 'Lenka', 'Zuzana', 'Hana', 'Eva', 'Karolína', 'Nikola', 'Simona', 'Monika', 'Denisa', 'Šárka', 'Aneta', 'Vendula', 'Linda', 'Dagmar', 'Alena', 'Viktória', 'Sofia', 'Nina'];
const SURNAMES = [
  ['Novák', 'Nováková'], ['Svoboda', 'Svobodová'], ['Novotný', 'Novotná'], ['Dvořák', 'Dvořáková'], ['Černý', 'Černá'],
  ['Procházka', 'Procházková'], ['Kučera', 'Kučerová'], ['Veselý', 'Veselá'], ['Horák', 'Horáková'], ['Němec', 'Němcová'],
  ['Marek', 'Marková'], ['Pospíšil', 'Pospíšilová'], ['Pokorný', 'Pokorná'], ['Hájek', 'Hájková'], ['Král', 'Králová'],
  ['Jelínek', 'Jelínková'], ['Růžička', 'Růžičková'], ['Beneš', 'Benešová'], ['Fiala', 'Fialová'], ['Sedláček', 'Sedláčková'],
  ['Doležal', 'Doležalová'], ['Zeman', 'Zemanová'], ['Kolář', 'Kolářová'], ['Navrátil', 'Navrátilová'], ['Čermák', 'Čermákova'],
  ['Vaněk', 'Vaňková'], ['Urban', 'Urbanová'], ['Blažek', 'Blažková'], ['Kříž', 'Křížová'], ['Kovář', 'Kovářová'],
  ['Bartoš', 'Bartošová'], ['Vlček', 'Vlčková'], ['Polák', 'Poláková'], ['Musil', 'Musilová'], ['Kopecký', 'Kopecká'],
  ['Kováč', 'Kováčová'], ['Varga', 'Vargová'], ['Tóth', 'Tóthová'], ['Nagy', 'Nagyová'], ['Baláž', 'Balážová'],
];
const CITIES = [
  ['Ostrava', ['702 00', '708 00', '700 30'], 'Česká republika', 'MSS'],
  ['Brno', ['602 00', '612 00', '615 00', '625 00'], 'Česká republika', 'MSS'],
  ['Olomouc', ['779 00'], 'Česká republika', 'MSS'], ['Frýdek-Místek', ['738 01'], 'Česká republika', 'MSS'],
  ['Havířov', ['736 01'], 'Česká republika', 'MSS'], ['Třinec', ['739 61'], 'Česká republika', 'MSS'],
  ['Zlín', ['760 01'], 'Česká republika', 'MSS'], ['Opava', ['746 01'], 'Česká republika', 'MSS'],
  ['Praha', ['110 00', '120 00', '130 00', '140 00', '150 00', '160 00'], 'Česká republika', 'ČS'],
  ['Plzeň', ['301 00', '312 00'], 'Česká republika', 'ČS'], ['Hradec Králové', ['500 02'], 'Česká republika', 'ČS'],
  ['Pardubice', ['530 02'], 'Česká republika', 'ČS'], ['České Budějovice', ['370 01'], 'Česká republika', 'ČS'],
  ['Liberec', ['460 01'], 'Česká republika', 'ČS'], ['Bratislava', ['811 01', '821 01'], 'Slovensko', 'SZ'],
  ['Košice', ['040 01'], 'Slovensko', 'SZ'], ['Banská Bystrica', ['974 01'], 'Slovensko', 'SZ'],
  ['Žilina', ['010 01'], 'Slovensko', 'SZ'],
];
const STREETS = ['Husova', 'Masarykova', 'Palackého', 'Nádražní', 'Komenského', 'Školní', 'Smetanova', 'Jiráskova', 'Sokolská', 'Lidická', 'Zahradní', 'Dlouhá', 'Mánesova', 'Bezručova', 'Pod Lesem', 'Hlavní', 'Květinová'];
const CONGREGATIONS = {
  MSS: ['Ostrava-Centrum', 'Ostrava-Zábřeh', 'Ostrava-Svinov', 'Brno-Střední', 'Brno-Lesná', 'Olomouc', 'Frýdek-Místek', 'Havířov', 'Třinec', 'Opava', 'Zlín', 'Kroměříž', 'Valašské Meziříčí', 'Nový Jičín', 'Dětmarovice'],
  ČS: ['Praha-Smíchov', 'Praha-Vinohrady', 'Praha-Bethany', 'Plzeň', 'Hradec Králové', 'Pardubice', 'České Budějovice', 'Liberec', 'Karlovy Vary', 'Teplice', 'Ústí nad Labem'],
  SZ: ['Bratislava-Cukrová', 'Bratislava-Dúbravka', 'Banská Bystrica', 'Košice', 'Žilina', 'Poprad', 'Prešov', 'Martin'],
  Jiné: ['Zahraničí', 'Návštěvník bez sboru'],
};
const TEST_USERS = [
  { email: 'superadmin@test.local', name: 'Test Superadmin', role: 'superadmin', status: 'active', columns: [], e: 1, ed: 1, d: 1, stats: 1, em: 1 },
  { email: 'pepik@test.local', name: 'Pepík Novák', role: 'admin', status: 'active', columns: ['first_name', 'last_name', 'email', 'phone', 'church_association', 'participant_group'], e: 0, ed: 1, d: 0, stats: 0, em: 0 },
  { email: 'jana@test.local', name: 'Jana Dvořáková (Kuchyně)', role: 'admin', status: 'active', columns: ['first_name', 'last_name', 'diet', 'meals', 'lunch_friday', 'lunch_sunday', 'sobotar_meals', 'allergies'], e: 1, ed: 0, d: 0, stats: 1, em: 0 },
  { email: 'novacek@test.local', name: 'Nováček Čekající', role: 'admin', status: 'pending', columns: [], e: 0, ed: 0, d: 0, stats: 0, em: 0 },
];

const pad = (n, len = 2) => String(n).padStart(len, '0');
const deaccent = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function createRng(initialSeed = 20261020) {
  let seed = initialSeed;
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
  return { rnd, pick, int, chance, weighted };
}

function buildPersonGenerator(rng) {
  const { pick, int, chance, weighted } = rng;
  const phone = (prefix = '+420') => `${prefix} ${pick(['602', '603', '721', '724', '731', '737', '774', '777', '792'])} ${int(100, 999)} ${int(100, 999)}`;
  const EVENT_START = new Date(2026, 5, 2);
  // Lůžka jen z ACCOMMODATION_CONFIG, každé omezené lůžko nejvýš jednou (jinak vznikají sirotci v číselníku).
  const houseById = (id) => ACCOMMODATION_CONFIG.find((h) => h.id === id);
  const bedQueue = (id) => {
    const house = houseById(id);
    return house.rooms.flatMap((room) => Array.from({ length: room.bedsCount }, (_, i) => ({
      house: house.name,
      bed: formatRoomBedLabel(room.name, i + 1),
    })));
  };
  const bedsMatejcek = bedQueue('matejcka');
  const bedsRada = bedQueue('rada');
  const bedsSboryZeny = bedQueue('sbory_zeny');
  const bedsSbory = bedQueue('sbory');
  const ownHouse = houseById('vlastni');

  return function makePerson(usedEmails, index) {
    const female = chance(0.5);
    const first = female ? pick(FEMALE) : pick(MALE);
    const [sm, sf] = pick(SURNAMES);
    const last = female ? sf : sm;
    const age = weighted([[int(15, 17), 15], [int(18, 26), 60], [int(27, 35), 20], [int(36, 60), 5]]);
    const birth = new Date(EVENT_START.getFullYear() - age, int(0, 11), int(1, 28));
    const isMinor = age < 18;

    const [city, zips, country, defAssoc] = weighted([
      [CITIES[0], 12], [CITIES[1], 10], [CITIES[2], 6], [CITIES[3], 6], [CITIES[4], 5], [CITIES[5], 5], [CITIES[6], 4], [CITIES[7], 4],
      [CITIES[8], 15], [CITIES[9], 4], [CITIES[10], 4], [CITIES[11], 3], [CITIES[12], 3], [CITIES[13], 3],
      [CITIES[14], 5], [CITIES[15], 3], [CITIES[16], 3], [CITIES[17], 3]
    ]);
    const assoc = defAssoc === 'MSS' ? 'MSS (Moravskoslezské)' : defAssoc === 'ČS' ? 'ČS (České)' : 'SZ (Slovenské)';
    const sbor = pick(CONGREGATIONS[defAssoc] || CONGREGATIONS.MSS);

    let base = `${deaccent(first)}.${deaccent(last)}`;
    if (chance(0.2)) base += int(1, 99);
    let email = `${base}@${pick(['gmail.com', 'seznam.cz', 'email.cz', 'icloud.com', 'outlook.cz'])}`;
    for (let i = 2; usedEmails.has(email); i++) email = `${base}${i}@gmail.com`;
    usedEmails.add(email);

    const phonePrefix = country === 'Slovensko' ? '+421' : '+420';
    const personPhone = phone(phonePrefix);
    const parentPhone = isMinor ? phone(phonePrefix) : '';
    const group = weighted([
      ['Jsem účastník MC (přijedu na celou dobu)', 88],
      ['Jsem lektor workshopu (přijedu na omezenou dobu)', 5],
      ['Přijedu jen na sobotu', 7]
    ]);
    const isSobotar = group === 'Přijedu jen na sobotu';
    const isLektor = group === 'Jsem lektor workshopu (přijedu na omezenou dobu)';

    const tshirtWanted = chance(0.7) ? 'Ano' : 'Ne';
    const tshirtSize = tshirtWanted === 'Ano'
      ? (female ? weighted([['XS', 15], ['S', 40], ['M', 30], ['L', 12], ['XL', 3]]) : weighted([['S', 5], ['M', 35], ['L', 40], ['XL', 15], ['XXL', 5]]))
      : '';
    const tshirtColor = tshirtWanted === 'Ano' ? weighted([['Zelené', 60], ['Bílé', 40]]) : '';

    const diet = weighted([['Vegetariánská/Veganská', 88], ['Bez omezení', 12]]);
    let mealsStr = '';
    let lunchFri = '';
    let lunchSun = '';
    let sobotarMeals = '';
    if (!isSobotar) {
      lunchFri = weighted([['Mac and cheese', 52], ['Švédské kuličky, bramborová kaše, hrášek', 48]]);
      lunchSun = weighted([['Irský stew (bramborový guláš)', 45], ['Lasagne s boloňskou omáčkou, salát', 55]]);
      mealsStr = chance(0.85)
        ? 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S)'
        : 'Pátek (O, V), Sobota (O, V), Neděle (O, V)';
    } else {
      sobotarMeals = weighted([['Ano, oběd (150 Kč)', 45], ['Ano, večeře (150 Kč)', 15], ['Ano, oběd i večeře', 30], ['Ne', 10]]);
    }

    let house = '';
    let bed = '';
    let stayDates = '';
    if (isSobotar) {
      house = 'Nepotřebuji ubytování';
      bed = 'Bez ubytování';
    } else {
      const sboryPool = female ? bedsSboryZeny : bedsSbory;
      const slot = (chance(0.65) && bedsMatejcek.shift())
        || (chance(0.5) && bedsRada.shift())
        || sboryPool.shift()
        || { house: ownHouse.name, bed: ownHouse.rooms[0].name };
      house = slot.house;
      bed = slot.bed;
      stayDates = '3. 6. 2026 – 6. 6. 2026';
    }

    const smallGroupPref = isSobotar ? 'Ne' : weighted([
      ['Ano - skupinku si vyberu sám', 45],
      ['Ano - chci být náhodně přiřazen', 45],
      ['Ne', 10]
    ]);
    const smallGroupLeader = smallGroupPref !== 'Ne' && chance(0.08) ? 'Ano' : 'Ne';
    const wsGroup = isSobotar ? 'Skupina 1' : weighted([['Skupina 1', 48], ['Skupina 2', 48], ['Jsem organizátor (CORE team)', 4]]);

    const volAreas = [];
    if (chance(0.12)) volAreas.push('Rád/a pomůžu v čajovně s úklidem');
    if (chance(0.06)) volAreas.push('Tlumočení workshopu z Aj do Čj/Sj');
    if (chance(0.04)) volAreas.push('Simultánní tlumočení do Aj');
    if (chance(0.08)) volAreas.push('Moderování / koordinace');
    if (chance(0.15)) volAreas.push('Úklid');
    if (chance(0.20)) volAreas.push('Modlitební podpora');

    const sponsorSupport = chance(0.12) ? weighted([['Ano, 1-2 lidem', 60], ['Upřednostňuji osobní domluvu', 30], ['Ano, 3-4 lidem', 10]]) : 'Ne';
    const hallDonation = weighted([['0 Kč', 55], ['100 Kč', 20], ['200 Kč', 15], ['500 Kč', 8], ['1000 Kč', 2]]);
    const translationNeeded = chance(0.05) ? 'Ano, do angličtiny' : 'Ne díky';

    let isTeam = 'Ne';
    let teamRole = 'Žádný';
    let teamDesc = '';
    if (wsGroup === 'Jsem organizátor (CORE team)') {
      isTeam = 'Ano';
      teamRole = 'Core team (-100%)';
      teamDesc = 'Koordinace programu MC';
    } else if (isLektor) {
      isTeam = 'Ano';
      teamRole = 'Mám workshop (-200 Kč)';
      teamDesc = 'Lektor workshopu';
    } else if (chance(0.10)) {
      isTeam = 'Ano';
      teamRole = weighted([
        ['Kapela (-50%)', 25], ['Technický tým, zvukař (-100%)', 15], ['Misijní tým (-200 Kč)', 15],
        ['RealParťák tým (-200 Kč)', 15], ['Komunikační tým (-200 Kč)', 15], ['Organizační tým (-200 Kč)', 15]
      ]);
      teamDesc = 'Služba v MC týmu';
    }

    const discountsArr = [];
    if (age <= 26 && chance(0.55)) discountsArr.push('Žák, student (-200 Kč)');
    if (chance(0.15)) discountsArr.push('Sourozenec (-100 Kč)');
    if (chance(0.08)) discountsArr.push('Propagátor (-100 Kč)');
    const discountsStr = discountsArr.join(', ') || 'Žádná';
    const promoterName = discountsArr.includes('Propagátor (-100 Kč)') ? `${pick(MALE)} ${pick(SURNAMES)[0]}` : '';

    let price = 1100;
    if (isSobotar) {
      price = 0;
      if (sobotarMeals.includes('oběd i večeře')) price += 300;
      else if (sobotarMeals.includes('oběd')) price += 150;
      else if (sobotarMeals.includes('večeře')) price += 150;
    } else if (isLektor) {
      price = 0;
    }
    if (tshirtWanted === 'Ano') price += 200;
    if (hallDonation === '100 Kč') price += 100;
    else if (hallDonation === '200 Kč') price += 200;
    else if (hallDonation === '500 Kč') price += 500;
    else if (hallDonation === '1000 Kč') price += 1000;
    if (teamRole.includes('-100%')) price = Math.max(0, price - 1100);
    else if (teamRole.includes('-50%')) price = Math.max(0, price - 550);
    else if (teamRole.includes('-200 Kč')) price = Math.max(0, price - 200);
    if (discountsArr.includes('Žák, student (-200 Kč)')) price = Math.max(0, price - 200);
    if (discountsArr.includes('Sourozenec (-100 Kč)')) price = Math.max(0, price - 100);
    if (discountsArr.includes('Propagátor (-100 Kč)')) price = Math.max(0, price - 100);

    return {
      first_name: first,
      last_name: last,
      email,
      phone: personPhone,
      parent_phone: parentPhone,
      birth_date: `${birth.getFullYear()}-${pad(birth.getMonth() + 1)}-${pad(birth.getDate())}`,
      gender: female ? 'Žena' : 'Muž',
      street: `${pick(STREETS)} ${int(1, 150)}`,
      street_number: `${int(1, 120)}`,
      city,
      zip: pick(zips),
      country,
      church_association: assoc,
      church_congregation: sbor,
      participant_group: group,
      ticket_type: isSobotar ? 'Sobotár' : isLektor ? 'Lektor' : (age <= 26 ? 'Student' : 'Standard'),
      tshirt_wanted: tshirtWanted,
      tshirt_size: tshirtSize,
      tshirt_color: tshirtColor,
      diet,
      meals: mealsStr,
      lunch_friday: lunchFri,
      lunch_sunday: lunchSun,
      sobotar_meals: sobotarMeals,
      accommodation: house !== 'Nepotřebuji ubytování' && house !== ownHouse.name ? 'Ano' : 'Ne',
      accommodation_house: house,
      accommodation_bed: bed,
      stay_dates: stayDates,
      transport: weighted([['Vlak', 40], ['Auto', 35], ['Autobus', 20], ['Jiné', 5]]),
      small_group_pref: smallGroupPref,
      small_group_leader: smallGroupLeader,
      workshop_group: wsGroup,
      stay_afternoon_saturday: isSobotar ? (chance(0.75) ? 'Ano' : 'Ne') : '',
      ws_block1: pick(WORKSHOPS.ws_block1),
      ws_block2: pick(WORKSHOPS.ws_block2),
      ws_block3: pick(WORKSHOPS.ws_block3),
      ws_block4: pick(WORKSHOPS.ws_block4),
      ws_block5: pick(WORKSHOPS.ws_block5),
      ws_block6: pick(WORKSHOPS.ws_block6),
      ws_block7: pick(WORKSHOPS.ws_block7),
      ws_block8: pick(WORKSHOPS.ws_block8),
      ws_block9: pick(WORKSHOPS.ws_block9),
      volunteer_areas: volAreas.join(', '),
      sponsor_support: sponsorSupport,
      hall_donation: hallDonation,
      translation_needed: translationNeeded,
      is_team_or_workshop: isTeam,
      team_role: teamRole,
      team_role_desc: teamDesc,
      discounts: discountsStr,
      promoter_name: promoterName,
      total_price: String(price),
      payment_status: weighted([['Zaplaceno', 78], ['Čeká na platbu', 14], ['Nedoplatek', 5], ['Přeplatek', 3]]),
      variable_symbol: `2902026${pad(index + 1, 4)}`,
      emergency_name: parentPhone ? `${female ? pick(MALE) : pick(FEMALE)} ${last}` : `${pick(MALE)} ${last}`,
      emergency_phone: phone(phonePrefix),
      photo_consent: chance(0.92) ? 'Ano' : 'Ne',
      allergies: chance(0.12) ? pick(['Laktóza', 'Celiakie / Lepek', 'Ořechy', 'Pyl', 'Astma']) : '',
      referral_source: weighted([
        ['Jezdím na MC už dlouho', 45], ['Od kamaráda/rodina', 30], ['Ze sociálních sítí', 15], ['Viděl jsem plakát ve sboru', 8], ['Jiné', 2]
      ]),
      referral: 'Od přátel',
      feedback_note: chance(0.2) ? pick([
        'Těším se na společenství a chvály!',
        'Moc děkuji za organizaci celé akce.',
        'Rád se zapojím do čehokoliv bude potřeba.',
        'Prosím o vegetariánskou stravu bez laktózy, pokud to bude možné.',
        'Přijedu společně se skupinou mládeže ze sboru.',
        'Můžu pomoct v pátek se stavbou aparatury.'
      ]) : '',
    };
  };
}

/**
 * Generates deterministic Mission Camp 2026 participant registrations inside tx()
 * and tags indices 0 and 1 with demo NFC kiosk UIDs (`MC-A1B2C3D4`, `MC-DEMO2026`).
 * @param {{ count?: number, mode?: 'replace'|'append', actor?: string, includeTestUsers?: boolean }} [options={}]
 * @returns {{ ok: boolean, count: number, mode: string, ids: number[], testUsers: string[] }}
 */
function buildSeedData(safeCount) {
  const rng = createRng(20261020);
  const makePerson = buildPersonGenerator(rng);

  const start = new Date(2026, 1, 1, 8).getTime();
  const end = new Date(2026, 4, 25, 20).getTime();
  const times = Array.from({ length: safeCount }, () => new Date(start + (end - start) * Math.sqrt(rng.rnd()))).sort((a, b) => a - b);

  const used = new Set();
  const people = times.map((_, i) => makePerson(used, i));
  for (const [i, p] of people.entries()) {
    const v = validateRegistration(p);
    if (!v.ok) throw new Error(`Vygenerovaný záznam #${i} je neplatný: ${JSON.stringify(v.errors)}`);
    people[i] = v.data;
  }
  return { times, people };
}

/** Vygeneruje validované seed registrace bez zápisu do DB (pro testy). */
export function generateSeedPeople(count = 500) {
  return buildSeedData(Math.max(1, Math.min(5000, Math.floor(Number(count) || 500)))).people;
}

export function seedParticipants({ count = 500, mode = 'replace', actor = 'Systém', includeTestUsers = false } = {}) {
  if (isProductionEnvironment()) {
    // #264: seed maže registrace i audit log – v produkci nikdy.
    const err = new Error('Generování testovacích dat je v produkci zakázané (smazalo by skutečné registrace i audit log).');
    err.status = 403;
    throw err;
  }
  const safeCount = Math.max(1, Math.min(5000, Math.floor(Number(count) || 500)));
  const { times, people } = buildSeedData(safeCount);

  const insertedIds = tx(() => {
    if (mode === 'replace') {
      db.exec(`
        DELETE FROM registrations;
        DELETE FROM deleted_registrations;
        DELETE FROM audit_log;
        DELETE FROM sqlite_sequence WHERE name IN ('registrations', 'audit_log');
        DELETE FROM kv WHERE key LIKE 'deleted_seq_form_%';
      `);
    }

    const ids = [];
    for (const [i, p] of people.entries()) {
      const id = insertRegistration(p, { createdAt: nowLocal(times[i]) });
      ids.push(id);
    }

    if (ids.length > 0) {
      const taken1 = db.prepare('SELECT 1 FROM registrations WHERE LOWER(nfc_uid) = LOWER(?)').get('MC-A1B2C3D4');
      if (!taken1) {
        db.prepare('UPDATE registrations SET nfc_uid = ?, kiosk_message = ? WHERE id = ?').run(
          'MC-A1B2C3D4',
          'Vítej na Mission Campu 2026! Zastav se na recepci pro balíček.',
          ids[0]
        );
      }
    }
    if (ids.length > 1) {
      const taken2 = db.prepare('SELECT 1 FROM registrations WHERE LOWER(nfc_uid) = LOWER(?)').get('MC-DEMO2026');
      if (!taken2) {
        db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run('MC-DEMO2026', ids[1]);
      }
    }

    if (includeTestUsers) {
      for (const u of TEST_USERS) {
        db.prepare(
          `INSERT INTO users (email, name, role, status, columns, can_export, can_edit, can_delete, can_stats, can_email, is_test, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, status = excluded.status,
             columns = excluded.columns, can_export = excluded.can_export, can_edit = excluded.can_edit,
             can_delete = excluded.can_delete, can_stats = excluded.can_stats, can_email = excluded.can_email, is_test = 1`
        ).run(u.email, u.name, u.role, u.status, JSON.stringify(u.columns), u.e, u.ed, u.d, u.stats, u.em, nowLocal());
      }
    }

    audit({ actor, action: 'seed', note: `Vygenerováno ${safeCount} testovacích registrací Mission Camp 2026` });
    return ids;
  });

  return {
    ok: true,
    count: insertedIds.length,
    mode,
    ids: insertedIds,
    testUsers: includeTestUsers ? TEST_USERS.map((u) => u.email) : []
  };
}
