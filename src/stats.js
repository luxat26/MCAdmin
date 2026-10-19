import { COLUMN_BY_KEY } from './fields.js';
import { fold } from './validate.js';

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
function aggregateField(records, fieldKey, total, customSortOrder = null) {
  const counts = new Map();
  for (const r of records) {
    const raw = String(r[fieldKey] ?? '').trim();
    const val = raw || 'Neuvedeno';
    counts.set(val, (counts.get(val) || 0) + 1);
  }

  const items = Array.from(counts.entries()).map(([label, count]) => ({
    label,
    count,
    pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0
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
 */
export function computeStats({ records = [], allowedColumns = [], customQuery = {}, now = new Date() }) {
  const total = records.length;
  const allowed = new Set(allowedColumns);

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
    availableColumns: []
  };

  // Seznam sloupců dostupných pro custom graf
  const selectableKeys = [
    'city', 'gender', 'ticket_type', 'tshirt_size', 'diet', 'transport',
    'accommodation', 'organization', 'referral', 'birth_date'
  ];
  // Zahrneme i případná vlastní pole, pokud jsou povolená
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
      group: COLUMN_BY_KEY[k]?.group || 'other'
    }));

  // 1. Věkové statistiky (pouze pokud má právo na birth_date)
  if (allowed.has('birth_date')) {
    const ages = [];
    const brackets = {
      under18: { label: 'Do 18 let', count: 0, pct: 0 },
      age18_25: { label: '18–25 let', count: 0, pct: 0 },
      age26_35: { label: '26–35 let', count: 0, pct: 0 },
      age36_50: { label: '36–50 let', count: 0, pct: 0 },
      over50: { label: 'Nad 50 let', count: 0, pct: 0 }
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
        brackets: Object.values(brackets)
      };
    } else {
      res.ageStats = {
        knownCount: 0,
        unknownCount: total,
        avg: null,
        median: null,
        min: null,
        max: null,
        brackets: Object.values(brackets)
      };
    }
  }

  // 2. Města (pokud je povoleno pole city)
  if (allowed.has('city')) {
    res.cities = aggregateField(records, 'city', total);
  }

  // 3. Pohlaví (pokud je povoleno pole gender)
  if (allowed.has('gender')) {
    res.gender = aggregateField(records, 'gender', total, ['Žena', 'Muž', 'Jiné', 'Neuvádím', 'Neuvedeno']);
  }

  // 4. Velikost trička
  if (allowed.has('tshirt_size')) {
    res.tshirt = aggregateField(records, 'tshirt_size', total, ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL']);
  }

  // 5. Strava
  if (allowed.has('diet')) {
    res.diet = aggregateField(records, 'diet', total, ['Bez omezení', 'Vegetarián', 'Vegan', 'Bezlepková']);
  }

  // 6. Typ vstupenky
  if (allowed.has('ticket_type')) {
    res.ticketType = aggregateField(records, 'ticket_type', total, ['Standard', 'Student', 'VIP']);
  }

  // 7. Doprava
  if (allowed.has('transport')) {
    res.transport = aggregateField(records, 'transport', total, ['Auto', 'Vlak', 'Autobus', 'Jiné']);
  }

  // 8. Ubytování
  if (allowed.has('accommodation')) {
    res.accommodation = aggregateField(records, 'accommodation', total, ['Ano', 'Ne']);
  }

  // 9. Vlastní interaktivní analýza / graf s podmínkami
  const groupBy = customQuery.groupBy || (allowed.has('city') ? 'city' : (res.availableColumns[0]?.key || null));
  if (groupBy && allowed.has(groupBy)) {
    const ageMin = Number(customQuery.ageMin) || null;
    const ageMax = Number(customQuery.ageMax) || null;
    const filterGender = (customQuery.gender || '').trim().toLowerCase();
    const filterCity = (customQuery.city || '').trim().toLowerCase();
    const filterSearch = (customQuery.search || '').trim().toLowerCase();

    // Filtrujeme záznamy podle zadaných logických podmínek
    const filtered = records.filter((r) => {
      // Věk od/do
      if (ageMin !== null || ageMax !== null) {
        if (!allowed.has('birth_date')) return false;
        const a = calculateAge(r.birth_date, now);
        if (a === null) return false;
        if (ageMin !== null && a < ageMin) return false;
        if (ageMax !== null && a > ageMax) return false;
      }

      // Pohlaví
      if (filterGender && filterGender !== 'vše' && filterGender !== 'all') {
        if (!allowed.has('gender')) return false;
        const g = String(r.gender || '').toLowerCase();
        if (filterGender === 'žena' || filterGender === 'zena' || filterGender === 'f') {
          if (g !== 'žena' && g !== 'zena') return false;
        } else if (filterGender === 'muž' || filterGender === 'muz' || filterGender === 'm') {
          if (g !== 'muž' && g !== 'muz') return false;
        } else if (g !== filterGender) {
          return false;
        }
      }

      // Město
      if (filterCity) {
        if (!allowed.has('city')) return false;
        const c = fold(String(r.city || ''));
        if (!c.includes(fold(filterCity))) return false;
      }

      // Hledání obecné
      if (filterSearch) {
        const needle = fold(filterSearch);
        let match = false;
        for (const colKey of allowed) {
          if (fold(String(r[colKey] || '')).includes(needle)) {
            match = true;
            break;
          }
        }
        if (!match) return false;
      }

      return true;
    });

    const items = aggregateField(filtered, groupBy, filtered.length);
    res.custom = {
      groupBy,
      groupByLabel: COLUMN_BY_KEY[groupBy]?.label || groupBy,
      totalFiltered: filtered.length,
      filtersApplied: {
        ageMin,
        ageMax,
        gender: filterGender || null,
        city: filterCity || null,
        search: filterSearch || null
      },
      items
    };
  }

  return res;
}
