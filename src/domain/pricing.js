// =============================================================================
//  Layer 0 Domain: výpočet ceny registrace (issue #122, ceník ročníku #243)
//  Čistý modul bez závislostí (ZERO imports) – stejný soubor běží na serveru
//  i v prohlížeči (/js/shared/pricing.js), aby byl výpočet ceny SSOT.
// =============================================================================

export const MEAL_TYPES = Object.freeze([{ key: 'S', label: 'Snídaně' }, { key: 'O', label: 'Oběd' }, { key: 'V', label: 'Večeře' }]);
const MEAL_DAYS = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];
const foldDay = (v) => String(v ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const DAY_BY_FOLD = new Map(MEAL_DAYS.map((d) => [foldDay(d), d]));

/**
 * Přečte jídla z textu ve formátu pole `meals` („Pátek (S, O, V), Pondělí (S)“),
 * stejně jako kiosk (`parseMealEntitlements` v kiosk-meals.js).
 * @param {string} text
 * @returns {{ byDay: Record<string, string[]> }}
 */
export function parseMealEntitlements({ meals } = {}) {
  const byDay = {};
  for (const m of String(meals ?? '').matchAll(/([\p{L}]+)\s*\(([^)]*)\)/gu)) {
    const day = DAY_BY_FOLD.get(foldDay(m[1]));
    if (!day) continue;
    for (const type of m[2].split(/[\s,;]+/).map((p) => p.trim().toUpperCase())) {
      if (!['S', 'O', 'V'].includes(type)) continue;
      byDay[day] = byDay[day] || [];
      if (!byDay[day].includes(type)) byDay[day].push(type);
    }
  }
  return { byDay };
}

/** Slova, kterým čtení sobotních jídel rozumí: y = ano, n = ne, j = jen, čárka = oddělovač. */
const SATURDAY_WORDS = new Map(Object.entries({
  snidane: 'S', snidani: 'S', obed: 'O', obedy: 'O', vecere: 'V', veceri: 'V',
  ano: 'y', ne: 'n', nechci: 'n', nepotrebuji: 'n', jen: 'j', pouze: 'j', a: ',', i: ',', dekuji: ',', prosim: ',',
}));

/**
 * Přečte sobotní jídla z odpovědi `sobotar_meals` (volný text, #377). Rozumí jen „Ne“, výčtu jídel
 * („Ano, oběd i večeře“, „Jen oběd“) a jídlům, z nichž každé má vlastní ano/ne („Oběd ano, večeři ne“).
 * Cokoli jiného je nejednoznačné: neúčtuje se a kiosek si text vyloží sám.
 * @param {unknown} raw
 * @returns {{ readable: boolean, types: string[] }}
 */
export function readSaturdayMeals(raw) {
  const code = foldDay(raw)
    .replace(/\(\d+ kc\)/g, '')
    .replace(/[a-z]+/g, (word) => SATURDAY_WORDS.get(word) ?? '?')
    .replace(/[\n.;+&]/g, ',').replace(/[-–—]/g, '/').replace(/\s/g, '')
    .replace(/^[,/]+|[,/]+$/g, '');
  const parts = code.split(/[,/]+/);
  const readable = code === 'n' || /^(y[,/]*)?j?[SOV](,+[SOV])*$/.test(code)
    || (parts.every((p) => /^([SOV][yn]|[yn][SOV])$/.test(p)) && !/([SOV]).*\1/.test(code));
  const wanted = parts.filter((p) => !p.includes('n')).join('');
  return { readable, types: readable ? ['S', 'O', 'V'].filter((type) => wanted.includes(type)) : [] };
}

/**
 * Výchozí ceníkové položky Mission Campu (Kč) pro ročník bez vyplněného ceníku.
 */
export const PRICING_DEFAULTS = Object.freeze({
  standardFee: 1100,
  saturdayFee: 350,
  tshirtFee: 350,
});

/** Kostra řádků číselníku „Ceník“ (kód je pevný, částky doplní organizátor). */
export const PRICE_LIST_ROWS = Object.freeze([
  { code: 'fee_eb', name: 'Přihláška Early Bird (Platí do = poslední den)' },
  { code: 'fee_standard', name: 'Přihláška Standard (vyplněním se ceník zapne)' },
  { code: 'fee_late', name: 'Přihláška Late' },
  { code: 'fee_saturday', name: 'Přihláška sobotář' },
  { code: 'discount_student', name: 'Sleva student (z přihlášky)' },
  { code: 'discount_sibling', name: 'Sleva sourozenec (z přihlášky)' },
  { code: 'discount_first_time', name: 'Sleva nový účastník (z přihlášky)' },
  { code: 'meal_breakfast', name: 'Snídaně (za kus)' },
  { code: 'meal_lunch', name: 'Oběd (za kus)' },
  { code: 'meal_dinner', name: 'Večeře (za kus)' },
  { code: 'meal_plan', name: 'Nabídka jídel (sloupec Hodnota)', value: 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S)' },
  { code: 'special_diet', name: 'Příplatek speciální strava' },
  { code: 'tshirt', name: 'Tričko' },
  { code: 'lecturer_night', name: 'Ubytování lektora za noc (orientačně)', amount: 300 },
]);

const MEAL_PRICE_CODES = { S: 'meal_breakfast', O: 'meal_lunch', V: 'meal_dinner' };

/**
 * Převede datum „RRRR-MM-DD“ nebo „31. 1. 2027“ na `RRRR-MM-DD`; nečitelný text na ''.
 * @param {unknown} v
 * @returns {string}
 */
export function isoDate(v) {
  const text = String(v ?? '').trim();
  const [, y, m, d] = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text) || [];
  const [, czD = d, czM = m, czY = y] = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/.exec(text) || [];
  return czY ? `${czY}-${czM.padStart(2, '0')}-${czD.padStart(2, '0')}` : '';
}

/**
 * Sestaví ceník ročníku z řádků číselníku `pricing`.
 * Vrací null, dokud není vyplněná cena `fee_standard` (ročník pak počítá jako dřív).
 * @param {Array<{ data?: object, archived?: boolean }>} [rows=[]]
 * @returns {null | { fees: Array<{ key: string, label: string, amount: number|null, until: string }>, saturdayFee: number, discounts: { student: number, sibling: number, firstTime: number }, mealPrices: Record<string, number>, mealPlan: Record<string, string[]>, specialDiet: number, tshirt: number }}
 */
export function buildPriceList(rows = []) {
  const byCode = new Map();
  for (const r of rows || []) {
    if (!r || r.archived) continue;
    const d = r.data || {};
    const code = String(d.code ?? '').trim();
    if (code && !byCode.has(code)) byCode.set(code, d);
  }
  const amount = (code) => toFinitePrice(byCode.get(code)?.amount_czk);
  const standard = amount('fee_standard');
  if (standard === null) return null;
  const until = (code) => isoDate(byCode.get(code)?.valid_until);
  const mealPlan = parseMealEntitlements({ meals: byCode.get('meal_plan')?.value }).byDay;
  return {
    fees: [
      { key: 'eb', label: 'Early Bird', amount: amount('fee_eb'), until: until('fee_eb') },
      { key: 'standard', label: 'Standard', amount: standard, until: until('fee_standard') },
      { key: 'late', label: 'Late', amount: amount('fee_late'), until: '' },
    ],
    saturdayFee: amount('fee_saturday') ?? PRICING_DEFAULTS.saturdayFee,
    discounts: {
      student: amount('discount_student') ?? 0,
      sibling: amount('discount_sibling') ?? 0,
      firstTime: amount('discount_first_time') ?? 0,
    },
    mealPrices: Object.fromEntries(Object.entries(MEAL_PRICE_CODES).map(([t, code]) => [t, amount(code) ?? 0])),
    mealPlan,
    specialDiet: amount('special_diet') ?? 0,
    tshirt: amount('tshirt') ?? PRICING_DEFAULTS.tshirtFee,
  };
}

/**
 * Nabídka pro lektora na otočku (#277): jídla a ceny z ceníku a orientační cena noci.
 * Na rozdíl od `buildPriceList` nezávisí na vyplněné ceně Standard.
 * @param {Array<{ data?: object, archived?: boolean }>} [rows=[]]
 * @returns {{ mealPlan: Record<string, string[]>, mealPrices: Record<string, number>, nightPrice: number|null }}
 */
export function buildLecturerOffer(rows = []) {
  const byCode = new Map();
  for (const r of rows || []) {
    const code = String(r?.data?.code ?? '').trim();
    if (r && !r.archived && code && !byCode.has(code)) byCode.set(code, r.data);
  }
  const amount = (code) => toFinitePrice(byCode.get(code)?.amount_czk);
  return {
    mealPlan: parseMealEntitlements({ meals: byCode.get('meal_plan')?.value }).byDay,
    mealPrices: Object.fromEntries(Object.entries(MEAL_PRICE_CODES).map(([t, code]) => [t, amount(code) ?? 0])),
    nightPrice: amount('lecturer_night'),
  };
}

const PRAGUE_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * Datum v Praze (`RRRR-MM-DD`) bez ohledu na časové pásmo serveru nebo prohlížeče; podle něj platí cenové vlny (#376).
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function pragueToday(now = new Date()) {
  const parts = Object.fromEntries(PRAGUE_DATE.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Cenová vlna přihlášky podle data odeslání (`today` = `RRRR-MM-DD`, „Platí do“ včetně).
 * @param {{ fees: Array<{ key: string, label: string, amount: number|null, until: string }> }} priceList
 * @param {string} today
 * @returns {{ key: string, label: string, amount: number, until: string }}
 */
export function resolveFeeTier(priceList, today) {
  const [eb, standard, late] = priceList.fees;
  const day = isoDate(today);
  if (eb.amount !== null && eb.until && day && day <= eb.until) return eb;
  if (!standard.until || !day || day <= standard.until || late.amount === null) return standard;
  return late;
}

/**
 * Jídla vybraná v rámci nabídky ročníku ve formátu pole `meals` (čte ho kiosk).
 * Jídla mimo nabídku vynechá, dny řadí podle nabídky a jídla jako S, O, V.
 * @param {string} mealsText
 * @param {Record<string, string[]>} mealPlan
 * @returns {string}
 */
export function normalizeMealsForPlan(mealsText, mealPlan = {}) {
  const chosen = parseMealEntitlements({ meals: mealsText }).byDay;
  return Object.keys(mealPlan || {})
    .map((day) => {
      const types = MEAL_TYPES.map((t) => t.key).filter((t) => (mealPlan[day] || []).includes(t) && (chosen[day] || []).includes(t));
      return types.length ? `${day} (${types.join(', ')})` : '';
    })
    .filter(Boolean)
    .join(', ');
}

/** Sestaví normalizovaný název pokoje pro popisek lůžka („Pokoj - 01“ → „Pokoj 01“). */
export function cleanRoomName(name) {
  return String(name ?? '').trim().replace(/^Pokoj\s*-\s*/i, 'Pokoj ');
}

/** Text lůžka pro porovnání: bez ohledu na velikost písmen a počet mezer. */
export const bedKey = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Počet lůžek pokoje (nejméně 1). */
export const bedsCountOf = (room) => Math.max(1, Math.floor(Number(room?.bedsCount) || 1));

/**
 * Najde pokoj a lůžko podle libovolného zápisu („Pokoj 01 / Lůžko 1“, „Pokoj - 01 / Lůžko 1“, jen „Pokoj 01“).
 * Přesný název pokoje má přednost před zkráceným, aby se dva různé pokoje nespletly.
 * Jediné místo, kde se text lůžka vykládá: obsazenost, kolize, určení pokoje i cena tak vidí totéž.
 * U společné místnosti (`shared`, #477) je číslo jen pořadí přihlášky, platí proto i nad kapacitou.
 * @param {{ rooms?: Array<object> }} house
 * @param {unknown} bedLabel
 * @returns {{ room: object, bedIndex: number|null } | null} `bedIndex: null` = celý pokoj (zápis bez lůžka)
 */
export function findRoomBed(house, bedLabel) {
  const full = bedKey(bedLabel);
  if (!full) return null;
  const rooms = house?.rooms || [];
  const findRoom = (name) => rooms.find((r) => bedKey(r.name) === name)
    || rooms.find((r) => bedKey(cleanRoomName(r.name)) === bedKey(cleanRoomName(name)));

  // An exact room name wins over the "room / bed" syntax. This keeps a room
  // named like another room's bed label from being parsed as that bed.
  const exactRoom = findRoom(full);
  if (exactRoom) return { room: exactRoom, bedIndex: null };

  const [, name, index] = /^(.+) \/ lůžko ([1-9]\d*)$/.exec(full) || [];
  const room = name ? findRoom(name) : null;
  if (room && (room.shared || Number(index) <= bedsCountOf(room))) return { room, bedIndex: Number(index) };
  return null;
}

const NO_LODGING_NAME = 'nepotřebuji ubytování';

/** Objekt pro účastníky bez noclehu; přejmenovaný se pozná podle id. */
export const isNoLodgingHouse = (house) => house?.id === 'nepotrebuji' || bedKey(house?.name) === NO_LODGING_NAME;

/** Cena z ceníku nebo číselníku: prázdná a nečíselná = null, záporná (starší chybný záznam) = 0. */
function toFinitePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

/**
 * Určí cenu ubytování podle vybraného objektu a pokoje/lůžka.
 * @param {Record<string, unknown>} values
 * @param {Array<{ id?: string, name?: string, priceCzk?: number, unlimited?: boolean, rooms?: Array<{ name?: string, bedsCount?: number, priceCzk?: number }> }>} [accommodationHouses=[]]
 * @returns {{ amount: number, houseName: string, bedLabel: string }}
 * @param {{ bedOffered?: boolean }} [options] `bedOffered: false` = ročník nemá otázku na lůžko, platí cena objektu (#376)
 */
export function resolveAccommodationPrice(values, accommodationHouses = [], { bedOffered = true } = {}) {
  const houseName = String(values?.accommodation_house ?? '').trim();
  const bedLabel = String(values?.accommodation_bed ?? '').trim();
  if (!houseName) return { amount: 0, houseName: '', bedLabel: '' };

  const houseLower = houseName.toLowerCase();
  const house = (accommodationHouses || []).find(
    (h) => String(h?.name ?? '').trim().toLowerCase() === houseLower,
  );
  if (!house) return { amount: 0, houseName, bedLabel };
  if (!bedOffered) {
    // Objekt bez noclehu je zdarma i přejmenovaný; bez „Neomezeno“ je z něj skutečný dům a platí se.
    const isFree = isNoLodgingHouse(house) && (house.unlimited || bedKey(house.name) === NO_LODGING_NAME);
    return { amount: isFree ? 0 : toFinitePrice(house.priceCzk) ?? 0, houseName: house.name, bedLabel: '' };
  }

  // Objekt bez noclehu přejmenovaný na skutečný dům: jeho lůžka se platí.
  const withoutBed = ['', 'bez ubytování'].includes(bedKey(bedLabel));
  if (isNoLodgingHouse(house) && (withoutBed || bedKey(house.name) === NO_LODGING_NAME)) return { amount: 0, houseName: house.name, bedLabel };
  if (!bedLabel && !house.unlimited) return { amount: 0, houseName: house.name, bedLabel: '' };

  // Neznámé lůžko známého pokoje („Pokoj 01 / Přistýlka“) stojí jako pokoj.
  const roomPart = bedLabel.slice(0, Math.max(0, bedLabel.lastIndexOf(' / ')));
  const { room } = findRoomBed(house, bedLabel) || findRoomBed(house, roomPart) || {};
  return { amount: toFinitePrice(room?.priceCzk) ?? toFinitePrice(house.priceCzk) ?? 0, houseName: house.name, bedLabel };
}

/**
 * Sleva týmu podle značky v textu volby `team_role`: „-100%“, „-50%“, „-N %“ nebo „-N Kč“;
 * značka „tričko zdarma“ dá tričko za 0 Kč.
 * @param {string} teamRole
 * @param {number} fee
 * @returns {{ amount: number, freeTshirt: boolean }}
 */
function resolveTeamBenefit(teamRole, fee) {
  const percent = /-\s*(\d+)\s*%/.exec(teamRole);
  const czk = /-\s*(\d+)\s*Kč/i.exec(teamRole);
  let amount = 0;
  if (percent) amount = Math.round(fee * Math.min(100, Number(percent[1])) / 100);
  else if (czk) amount = Number(czk[1]);
  return { amount: Math.max(0, Math.min(fee, amount)), freeTshirt: /tričko zdarma/i.test(teamRole) };
}

const isYes = (v) => v === true || String(v ?? '').trim() === 'Ano';

/**
 * Jídla a příplatek za speciální stravu podle ceníku ročníku.
 * @returns {Array<{ kind: string, label: string, amount: number }>}
 */
function mealItems(values, priceList, specialDiets) {
  const chosen = parseMealEntitlements({ meals: normalizeMealsForPlan(values?.meals, priceList.mealPlan) }).byDay;
  const saturday = readSaturdayMeals(values?.sobotar_meals).types.filter((type) => (priceList.mealPlan.Sobota || []).includes(type));
  chosen.Sobota = [...new Set([...(chosen.Sobota || []), ...saturday])]; // jídlo z obou otázek se platí jednou
  const items = [];
  let count = 0;
  for (const type of MEAL_TYPES) {
    const n = Object.values(chosen).filter((types) => types.includes(type.key)).length;
    if (!n) continue;
    count += n;
    items.push({ kind: 'meal', label: `${type.label} ${n}×`, amount: n * priceList.mealPrices[type.key] });
  }
  const diet = String(values?.diet ?? '').trim().toLowerCase();
  const special = count > 0 && diet && (specialDiets || []).some((d) => String(d).trim().toLowerCase() === diet);
  if (special && priceList.specialDiet > 0) {
    items.push({ kind: 'special_diet', label: `Speciální strava (${String(values.diet).trim()})`, amount: priceList.specialDiet });
  }
  return items;
}

/**
 * Spočítá celkovou cenu registrace a rozpis položek (v Kč, nikdy záporná).
 * Bez `priceList` (ročník nemá vyplněný ceník) počítá podle `PRICING_DEFAULTS`.
 * @param {Record<string, unknown>} [values={}]
 * @param {{ accommodationHouses?: Array<object>, discounts?: Array<{ label?: string, amount?: number, percent?: number }>, priceList?: ReturnType<typeof buildPriceList>, today?: string, specialDiets?: string[], bedOffered?: boolean }} [options={}]
 * @returns {{ total: number, items: Array<{ kind: string, label: string, amount: number, ticketType?: string, discountLabel?: string, houseName?: string }> }}
 */
export function computePrice(values = {}, { accommodationHouses = [], discounts = [], priceList = null, today = '', specialDiets = [], bedOffered = true } = {}) {
  const ticketType = String(values?.ticket_type ?? '').trim() || 'Standard';
  const isSaturday = ticketType.toLowerCase().includes('sobot');
  let baseFee;
  let baseLabel = `Základní konferenční poplatek (${ticketType})`;
  if (!priceList) {
    baseFee = isSaturday ? PRICING_DEFAULTS.saturdayFee : PRICING_DEFAULTS.standardFee;
  } else if (isSaturday) {
    baseFee = priceList.saturdayFee;
    baseLabel = 'Přihláška sobotář';
  } else {
    const tier = resolveFeeTier(priceList, today);
    baseFee = tier.amount;
    baseLabel = `Přihláška ${tier.label}`;
  }

  const teamRole = String(values?.team_role ?? '').trim();
  const team = resolveTeamBenefit(teamRole, baseFee);
  let effectiveConferenceFee = Math.max(0, baseFee - team.amount);

  const items = [{ kind: 'base', label: baseLabel, ticketType, amount: baseFee }];
  if (team.amount > 0) {
    items.push({ kind: 'team_discount', label: `Sleva (${teamRole})`, discountLabel: teamRole, amount: -team.amount });
  }
  if (priceList) {
    const editionDiscounts = [
      ['is_student', 'student', 'Sleva student'],
      ['sibling_discount', 'sibling', 'Sleva sourozenec'],
      ['first_time', 'firstTime', 'Sleva nový účastník'],
    ];
    for (const [field, key, label] of editionDiscounts) {
      if (!isYes(values?.[field])) continue;
      const applied = Math.max(0, Math.min(effectiveConferenceFee, Math.round(priceList.discounts[key])));
      if (applied <= 0) continue;
      effectiveConferenceFee -= applied;
      items.push({ kind: 'edition_discount', label, discountLabel: label, amount: -applied });
    }
  }

  const acc = resolveAccommodationPrice(values, accommodationHouses, { bedOffered });
  items.push({
    kind: 'accommodation',
    label: `Ubytování (${acc.houseName || 'Zatím nevybráno'})`,
    houseName: acc.houseName,
    amount: acc.amount,
  });

  const meals = priceList ? mealItems(values, priceList, specialDiets) : [];
  items.push(...meals);
  const mealsFee = meals.reduce((sum, i) => sum + i.amount, 0);

  const tshirtWanted = String(values?.tshirt_wanted ?? '').trim() === 'Ano';
  const tshirtPrice = priceList ? priceList.tshirt : PRICING_DEFAULTS.tshirtFee;
  const tshirtFee = tshirtWanted && !team.freeTshirt ? tshirtPrice : 0;
  if (tshirtFee > 0) {
    items.push({ kind: 'tshirt', label: priceList ? 'Tričko' : 'Oficiální tričko MC2026', amount: tshirtFee });
  } else if (tshirtWanted && team.freeTshirt) {
    items.push({ kind: 'tshirt', label: 'Tričko (zdarma pro tým)', amount: 0 });
  }

  const hallMatch = String(values?.hall_donation ?? '').match(/(\d+)/);
  const hallDonationFee = hallMatch ? Math.max(0, Number(hallMatch[1])) : 0;
  if (hallDonationFee > 0) {
    items.push({ kind: 'donation', label: 'Dobrovolný dar na provoz haly', amount: hallDonationFee });
  }

  let runningTotal = effectiveConferenceFee + acc.amount + mealsFee + tshirtFee + hallDonationFee;
  for (const d of discounts || []) {
    if (!d) continue;
    const { label, amount, percent } = d;
    const raw = percent !== undefined
      ? Math.round(runningTotal * (Number(percent) || 0) / 100)
      : Math.round(Number(amount) || 0);
    const applied = Math.max(0, Math.min(runningTotal, raw));
    if (applied > 0) {
      runningTotal -= applied;
      const dLabel = String(label || '').trim();
      const displayLabel = dLabel && dLabel.toLowerCase() !== 'sleva' ? `Sleva (${dLabel})` : 'Sleva';
      items.push({
        kind: 'rule_discount',
        label: displayLabel,
        discountLabel: dLabel || 'Sleva',
        amount: -applied,
      });
    }
  }

  return { total: Math.max(0, Math.round(runningTotal)), items };
}
