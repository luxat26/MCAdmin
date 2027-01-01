import { COLUMN_BY_KEY, WORKSHOPS } from './fields.js';
import { fold } from './validate.js';
import { parsePriceNumber } from './domain/payment-status.js';

/**
 * Vypočítá přesný věk v celých letech k zadanému datu (výchozí dnešek).
 * Podporuje formáty YYYY-MM-DD i D.M.YYYY / DD.MM.YYYY.
 */
export function calculateAge(birthDateStr, now = new Date()) {
  if (!birthDateStr || typeof birthDateStr !== 'string') return null;
  const s = birthDateStr.trim();
  let y, m, d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const parts = s.split('-').map(Number);
    y = parts[0];
    m = parts[1] - 1;
    d = parts[2];
  } else if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(s)) {
    const parts = s.split('.').map(Number);
    d = parts[0];
    m = parts[1] - 1;
    y = parts[2];
  } else {
    return null;
  }

  const birth = new Date(y, m, d);
  if (isNaN(birth.getTime())) return null;

  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) {
    age--;
  }

  if (age < 0 || age > 130) return null;
  return age;
}

/**
 * Pomocná funkce pro agregaci hodnot do seřazeného seznamu s počty a procenty.
 */
function aggregateField(records, fieldKey, total, customSortOrder = null, aliasToLabel = null) {
  const counts = new Map();
  for (const r of records) {
    const raw = String(r[fieldKey] ?? '').trim();
    const mapped = raw && aliasToLabel ? (aliasToLabel[raw.toLowerCase()] || raw) : raw;
    const val = mapped || 'Neuvedeno';
    counts.set(val, (counts.get(val) || 0) + 1);
  }

  const items = Array.from(counts.entries()).map(([label, count]) => ({
    label,
    count,
    pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
  }));

  if (customSortOrder && Array.isArray(customSortOrder)) {
    const orderMap = new Map(customSortOrder.map((v, i) => [v.toLowerCase(), i]));
    items.sort((a, b) => {
      const idxA = orderMap.has(a.label.toLowerCase()) ? orderMap.get(a.label.toLowerCase()) : 999;
      const idxB = orderMap.has(b.label.toLowerCase()) ? orderMap.get(b.label.toLowerCase()) : 999;
      if (idxA !== idxB) return idxA - idxB;
      return b.count - a.count;
    });
  } else {
    items.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'cs'));
  }

  return items;
}

/**
 * Hlavní výpočetní engine statistik.
 * Plně respektuje seznam allowedColumns – nepovolená pole se vůbec nepočítají ani nevrací.
 * Dílčí metrika je null, chybí-li právo na kterýkoli sloupec, ze kterého vychází (ADR-003).
 */
export function computeStats({ records = [], allowedColumns = [], customQuery = {}, catalogMeta = null, now = new Date() }) {
  const total = records.length;
  const allowed = new Set(allowedColumns);
  const can = (...keys) => keys.every((k) => allowed.has(k));
  const dietOrder = catalogMeta?.dietsOrder?.length ? catalogMeta.dietsOrder : null;
  const tshirtSizesOrder = catalogMeta?.tshirtSizesOrder?.length ? catalogMeta.tshirtSizesOrder : ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const tshirtColorsOrder = catalogMeta?.tshirtColorsOrder?.length ? catalogMeta.tshirtColorsOrder : ['Zelené', 'Bílé'];

  const res = {
    totalCount: total,
    ageStats: null,
    cities: null,
    gender: null,
    tshirt: null,
    diet: null,
    ticketType: null,
    transport: null,
    accommodation: null,
    custom: null,
    availableColumns: [],
    // Nové provozní moduly Mission Camp
    mc_overview: null,
    mc_finance: null,
    mc_catering: null,
    mc_accommodation: null,
    mc_workshops: null,
    mc_merch: null,
    mc_volunteers: null,
  };

  // Seznam sloupců dostupných pro custom graf
  const selectableKeys = [
    'city', 'gender', 'ticket_type', 'participant_group', 'tshirt_size', 'diet',
    'church_association', 'accommodation_house', 'small_group_pref', 'workshop_group',
    'sponsor_support', 'hall_donation', 'birth_date',
  ];
  for (const key of allowed) {
    const col = COLUMN_BY_KEY[key];
    if (col && !col.system && !selectableKeys.includes(key) && col.type !== 'textarea') {
      selectableKeys.push(key);
    }
  }

  res.availableColumns = selectableKeys
    .filter((k) => allowed.has(k))
    .map((k) => ({
      key: k,
      label: COLUMN_BY_KEY[k]?.label || k,
      group: COLUMN_BY_KEY[k]?.group || 'other',
    }));

  // 1. Věkové statistiky
  if (allowed.has('birth_date')) {
    const ages = [];
    const brackets = {
      under18: { label: 'Do 18 let (nutný souhlas)', count: 0, pct: 0 },
      age18_25: { label: '18–25 let', count: 0, pct: 0 },
      age26_35: { label: '26–35 let', count: 0, pct: 0 },
      age36_50: { label: '36–50 let', count: 0, pct: 0 },
      over50: { label: 'Nad 50 let', count: 0, pct: 0 },
    };

    for (const r of records) {
      const age = calculateAge(r.birth_date, now);
      if (age !== null) {
        ages.push(age);
        if (age < 18) brackets.under18.count++;
        else if (age <= 25) brackets.age18_25.count++;
        else if (age <= 35) brackets.age26_35.count++;
        else if (age <= 50) brackets.age36_50.count++;
        else brackets.over50.count++;
      }
    }

    const countWithAge = ages.length;
    if (countWithAge > 0) {
      ages.sort((a, b) => a - b);
      const sum = ages.reduce((acc, v) => acc + v, 0);
      const avg = Math.round((sum / countWithAge) * 10) / 10;
      const min = ages[0];
      const max = ages[ages.length - 1];

      let median;
      const mid = Math.floor(countWithAge / 2);
      if (countWithAge % 2 === 0) {
        median = Math.round(((ages[mid - 1] + ages[mid]) / 2) * 10) / 10;
      } else {
        median = ages[mid];
      }

      for (const k of Object.keys(brackets)) {
        brackets[k].pct = Math.round((brackets[k].count / countWithAge) * 1000) / 10;
      }

      res.ageStats = {
        knownCount: countWithAge,
        unknownCount: total - countWithAge,
        avg,
        median,
        min,
        max,
        brackets: Object.values(brackets),
      };
    } else {
      res.ageStats = {
        knownCount: 0,
        unknownCount: total,
        avg: null,
        median: null,
        min: null,
        max: null,
        brackets: Object.values(brackets),
      };
    }
  }

  // 2. Města
  if (allowed.has('city')) {
    res.cities = aggregateField(records, 'city', total);
  }

  // 3. Pohlaví
  if (allowed.has('gender')) {
    res.gender = aggregateField(records, 'gender', total, ['Žena', 'Muž', 'Jiné', 'Neuvádím', 'Neuvedeno']);
  }

  // 4. Trička (kompatibilita + rozšíření)
  if (allowed.has('tshirt_size')) {
    res.tshirt = aggregateField(records, 'tshirt_size', total, tshirtSizesOrder);
  }

  // 5. Strava (kompatibilita)
  if (allowed.has('diet')) {
    res.diet = aggregateField(records, 'diet', total, dietOrder || ['Vegetariánská/Veganská', 'Bez omezení', 'Bezlepková']);
  }

  // 6. Typ vstupenky / Skupina
  if (allowed.has('ticket_type')) {
    res.ticketType = aggregateField(records, 'ticket_type', total, ['Standard', 'Student', 'VIP', 'Lektor', 'Sobotár']);
  }

  // 7. Doprava
  if (allowed.has('transport')) {
    res.transport = aggregateField(records, 'transport', total, ['Auto', 'Vlak', 'Autobus', 'Jiné']);
  }

  // 8. Ubytování základ
  if (allowed.has('accommodation')) {
    res.accommodation = aggregateField(records, 'accommodation', total, ['Ano', 'Ne']);
  }

  // =========================================================================
  //  MISSION CAMP 2026: PROVOZNÍ MODULY STATISTIK
  // =========================================================================

  // A. Přehled & Demografie (mc_overview)
  res.mc_overview = {
    groups: allowed.has('participant_group') ? aggregateField(records, 'participant_group', total) : null,
    associations: allowed.has('church_association') ? aggregateField(records, 'church_association', total, ['MSS (Moravskoslezské)', 'ČS (České)', 'SZ (Slovenské)', 'Jiné']) : null,
    congregations: allowed.has('church_congregation') ? aggregateField(records, 'church_congregation', total).slice(0, 15) : null,
    referrals: allowed.has('referral_source') ? aggregateField(records, 'referral_source', total) : null,
  };

  // B. Finance & Platby (mc_finance)
  if (allowed.has('total_price') || allowed.has('payment_status')) {
    let totalExpected = 0;
    let totalPaid = 0;
    let totalPending = 0;
    let totalPartial = 0;
    let hallDonationsTotal = 0;
    let hallDonorsCount = 0;
    let sponsorsCount = 0;

    for (const r of records) {
      const p = parsePriceNumber(r.total_price) ?? 0;
      totalExpected += p;
      const status = (r.payment_status || '').trim();
      if (status === 'Zaplaceno' || status === 'Přeplatek') totalPaid += p;
      else if (status === 'Nedoplatek') totalPartial += p;
      else totalPending += p;

      const hall = (r.hall_donation || '').trim();
      if (hall.includes('1000')) { hallDonationsTotal += 1000; hallDonorsCount++; }
      else if (hall.includes('500')) { hallDonationsTotal += 500; hallDonorsCount++; }
      else if (hall.includes('200')) { hallDonationsTotal += 200; hallDonorsCount++; }
      else if (hall.includes('100')) { hallDonationsTotal += 100; hallDonorsCount++; }

      if (r.sponsor_support && r.sponsor_support !== 'Ne') {
        sponsorsCount++;
      }
    }

    res.mc_finance = {
      totalExpected: can('total_price') ? totalExpected : null,
      totalPaid: can('total_price', 'payment_status') ? totalPaid : null,
      totalPending: can('total_price', 'payment_status') ? totalPending : null,
      totalPartial: can('total_price', 'payment_status') ? totalPartial : null,
      paymentStatuses: allowed.has('payment_status') ? aggregateField(records, 'payment_status', total, ['Zaplaceno', 'Čeká na platbu', 'Nedoplatek', 'Přeplatek']) : null,
      hallDonationsTotal: can('hall_donation') ? hallDonationsTotal : null,
      hallDonorsCount: can('hall_donation') ? hallDonorsCount : null,
      sponsorsCount: can('sponsor_support') ? sponsorsCount : null,
      teamDiscounts: allowed.has('team_role') ? aggregateField(records, 'team_role', total).filter((i) => i.label !== 'Žádný' && i.label !== 'Neuvedeno') : null,
    };
  }

  // C. Kuchyně & Strava (mc_catering)
  if (allowed.has('diet') || allowed.has('lunch_friday') || allowed.has('lunch_sunday') || allowed.has('meals')) {
    let friLunchCount = 0;
    let sunLunchCount = 0;
    let totalFullBoard = 0;
    let totalWeekendMeals = 0;

    for (const r of records) {
      const m = r.meals || '';
      if (m.includes('Pátek') && m.includes('Sobota')) {
        if (m.includes('S')) totalFullBoard++;
        else totalWeekendMeals++;
      }
      if (r.lunch_friday) friLunchCount++;
      if (r.lunch_sunday) sunLunchCount++;
    }

    res.mc_catering = {
      diet: allowed.has('diet') ? aggregateField(records, 'diet', total, dietOrder) : null,
      lunchFriday: allowed.has('lunch_friday') ? aggregateField(records, 'lunch_friday', friLunchCount).filter((i) => i.label !== 'Neuvedeno') : null,
      lunchSunday: allowed.has('lunch_sunday') ? aggregateField(records, 'lunch_sunday', sunLunchCount).filter((i) => i.label !== 'Neuvedeno') : null,
      sobotarMeals: allowed.has('sobotar_meals') ? aggregateField(records, 'sobotar_meals', total).filter((i) => i.label !== 'Neuvedeno') : null,
      allergies: allowed.has('allergies') ? aggregateField(records, 'allergies', total).filter((i) => i.label !== 'Neuvedeno' && i.label !== '') : null,
      fullBoardCount: can('meals') ? totalFullBoard : null,
      weekendMealsCount: can('meals') ? totalWeekendMeals : null,
    };
  }

  // D. Ubytování & Kapacity (mc_accommodation)
  if (allowed.has('accommodation_house') || allowed.has('accommodation_bed')) {
    const housesOrder = catalogMeta?.housesOrder?.length
      ? catalogMeta.housesOrder
      : [
          'Domov mládeže – SŠ prof. Zdeňka Matějčka',
          'Hotel Rada',
          'Sbory - ženy',
          'Sbory',
          'Vlastní ubytování',
          'Nepotřebuji ubytování',
        ];
    res.mc_accommodation = {
      houses: can('accommodation_house') ? aggregateField(records, 'accommodation_house', total, housesOrder) : null,
      bedCounts: allowed.has('accommodation_bed') ? aggregateField(records, 'accommodation_bed', total).slice(0, 30) : null,
    };
  }

  // E. Workshopy (mc_workshops)
  if (['workshop_group', 'stay_afternoon_saturday', ...Object.keys(WORKSHOPS)].some((k) => allowed.has(k))) {
    const blocksData = {};
    for (let i = 1; i <= 9; i++) {
      const key = `ws_block${i}`;
      if (allowed.has(key)) {
        const wsMeta = catalogMeta?.workshops?.[key];
        const items = aggregateField(
          records,
          key,
          total,
          wsMeta?.order || null,
          wsMeta?.aliasToLabel || null,
        );
        blocksData[`blok${i}`] = wsMeta?.metaByLabel
          ? items.map((item) => {
              const meta = wsMeta.metaByLabel[item.label];
              return meta
                ? { ...item, capacity: meta.capacity, room: meta.room, lecturers: meta.lecturers, time: meta.time }
                : item;
            })
          : items;
      }
    }

    res.mc_workshops = {
      group: allowed.has('workshop_group') ? aggregateField(records, 'workshop_group', total, ['Skupina 1', 'Skupina 2', 'Jsem organizátor (CORE team)']) : null,
      staySaturdayAfternoon: allowed.has('stay_afternoon_saturday') ? aggregateField(records, 'stay_afternoon_saturday', total).filter((i) => i.label !== 'Neuvedeno') : null,
      blocks: blocksData,
    };
  }

  // F. Trička & Merch (mc_merch)
  if (allowed.has('tshirt_wanted') || allowed.has('tshirt_size') || allowed.has('tshirt_color')) {
    let wantedCount = 0;
    const matrix = {}; // size -> { green, white, total, byColor }

    for (const r of records) {
      if (r.tshirt_wanted === 'Ano') {
        wantedCount++;
        const s = (r.tshirt_size || 'M').trim();
        const c = (r.tshirt_color || 'Zelené').trim();
        if (!matrix[s]) {
          const byColor = {};
          for (const col of tshirtColorsOrder) byColor[col] = 0;
          matrix[s] = { size: s, green: 0, white: 0, total: 0, byColor };
        }
        if (c.toLowerCase().includes('zelen')) matrix[s].green++;
        else if (c.toLowerCase().includes('bíl') || c.toLowerCase().includes('bil') || !catalogMeta) matrix[s].white++;
        const colorKey = tshirtColorsOrder.find((col) => col.toLowerCase() === c.toLowerCase()) || c;
        matrix[s].byColor[colorKey] = (matrix[s].byColor[colorKey] || 0) + 1;
        matrix[s].total++;
      }
    }

    const matrixRows = Object.values(matrix).sort((a, b) => {
      const ia = tshirtSizesOrder.indexOf(a.size);
      const ib = tshirtSizesOrder.indexOf(b.size);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    // Bez práva na „zájem o tričko“ by jeho počet prozradil i jmenovatel procent.
    const shirtTotal = can('tshirt_wanted') ? wantedCount : total;
    res.mc_merch = {
      wanted: allowed.has('tshirt_wanted') ? aggregateField(records, 'tshirt_wanted', total) : null,
      wantedCount: can('tshirt_wanted') ? wantedCount : null,
      sizes: allowed.has('tshirt_size') ? aggregateField(records, 'tshirt_size', shirtTotal, tshirtSizesOrder) : null,
      colors: allowed.has('tshirt_color') ? aggregateField(records, 'tshirt_color', shirtTotal, tshirtColorsOrder) : null,
      matrix: can('tshirt_wanted', 'tshirt_size', 'tshirt_color') ? matrixRows : null,
    };
  }

  // G. Dobrovolníci & Služba (mc_volunteers)
  if (allowed.has('volunteer_areas') || allowed.has('small_group_leader') || allowed.has('small_group_pref')) {
    const areaCounts = new Map();
    for (const r of records) {
      const areas = String(r.volunteer_areas || '').split(',').map((s) => s.trim()).filter(Boolean);
      for (const a of areas) {
        areaCounts.set(a, (areaCounts.get(a) || 0) + 1);
      }
    }

    const volunteerAreasList = Array.from(areaCounts.entries())
      .map(([label, count]) => ({ label, count, pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0 }))
      .sort((a, b) => b.count - a.count);

    res.mc_volunteers = {
      areas: can('volunteer_areas') ? volunteerAreasList : null,
      smallGroupPref: allowed.has('small_group_pref') ? aggregateField(records, 'small_group_pref', total) : null,
      smallGroupLeaders: allowed.has('small_group_leader') ? aggregateField(records, 'small_group_leader', total) : null,
      sponsorSupport: allowed.has('sponsor_support') ? aggregateField(records, 'sponsor_support', total) : null,
      translation: allowed.has('translation_needed') ? aggregateField(records, 'translation_needed', total) : null,
    };
  }

  // 9. Vlastní interaktivní analýza / graf s podmínkami
  const groupBy = customQuery.groupBy || (allowed.has('city') ? 'city' : (res.availableColumns[0]?.key || null));
  if (groupBy && allowed.has(groupBy)) {
    const ageMin = can('birth_date') ? Number(customQuery.ageMin) || null : null;
    const ageMax = can('birth_date') ? Number(customQuery.ageMax) || null : null;
    const filterGender = can('gender') ? (customQuery.gender || '').trim().toLowerCase() : '';
    const filterCity = can('city') ? (customQuery.city || '').trim().toLowerCase() : '';
    const filterSearch = String(customQuery.search || '').trim();
    const searchableKeys = [...allowed].filter((key) => COLUMN_BY_KEY[key] && !COLUMN_BY_KEY[key].system);

    const filtered = records.filter((r) => {
      if (filterGender && (r.gender || '').toLowerCase() !== filterGender) return false;
      if (filterCity && !fold(r.city || '').includes(fold(filterCity))) return false;
      if (filterSearch && !searchableKeys.some((key) => fold(r[key] || '').includes(fold(filterSearch)))) return false;
      if (ageMin !== null || ageMax !== null) {
        const age = calculateAge(r.birth_date, now);
        if (age === null) return false;
        if (ageMin !== null && age < ageMin) return false;
        if (ageMax !== null && age > ageMax) return false;
      }
      return true;
    });

    const customWsMeta = catalogMeta?.workshops?.[groupBy];
    res.custom = {
      groupBy,
      groupByLabel: COLUMN_BY_KEY[groupBy]?.label || groupBy,
      totalFiltered: filtered.length,
      totalMatching: filtered.length,
      items: aggregateField(filtered, groupBy, filtered.length, null, customWsMeta?.aliasToLabel || null),
    };
  }

  return res;
}
