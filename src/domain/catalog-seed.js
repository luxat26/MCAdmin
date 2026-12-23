// =============================================================================
//  Layer 0 Domain: výchozí obsah systémových číselníků (ticket #10, epic #102).
//  Čistá logika bez DB: z dnešního src/fields.js sestaví definice tabulek,
//  sloupců a řádků. Odkazy mezi tabulkami jsou zatím textové `ref` klíče,
//  které migrace převede na ID řádků.
// =============================================================================

import { BASE_FIELDS, STATIC_OPTIONS, WORKSHOPS, ACCOMMODATION_CONFIG } from '../fields.js';
import { WEEKDAYS } from './edition-days.js';
import { PRICE_LIST_ROWS } from './pricing.js';

/** Překlepy ve zdrojových datech: stejný workshop zapsaný ve dvou blocích jinak. */
export const WORKSHOP_TITLE_ALIASES = {
  'Láska je více než jen pocit': 'Láska je víc než jen pocit',
  'Od úzkosti k důvěřě. Jak přestat tlačit a začít dýchat.': 'Od úzkosti k důvěře. Jak přestat tlačit a začít dýchat.',
  'Kniha - proč je čtení důležité': 'Kniha - Proč je čtení důležité?',
};

/** Jeden zápis lektora, který ve skutečnosti znamená více lidí. */
const LECTURER_SPLITS = {
  'A+T Malafovi': ['Malafovi (A)', 'Malafovi (T)'],
};

const ROOM_AUDIENCE_OPTIONS = ['Kdokoli', 'Jen ženy', 'Jen muži', 'Rodiny'];

export const BADGE_AUDIENCE = {
  'POUZE ŽENY': 'Jen ženy',
  'POUZE MUŽI': 'Jen muži',
  'VYHRAZENO PRO RODINY': 'Rodiny',
};

/**
 * Rozdělí dnešní text možnosti „Název - Lektor“ podle posledního „ - “.
 * @param {string} label
 * @returns {{ title: string, lecturers: string[] }}
 */
export function splitWorkshopLabel(label) {
  const text = String(label ?? '').trim();
  const idx = text.lastIndexOf(' - ');
  const rawTitle = idx > 0 ? text.slice(0, idx).trim() : text;
  const rawLecturer = idx > 0 ? text.slice(idx + 3).trim() : '';
  const title = WORKSHOP_TITLE_ALIASES[rawTitle] || rawTitle;
  const lecturers = rawLecturer ? (LECTURER_SPLITS[rawLecturer] || [rawLecturer]) : [];
  return { title, lecturers };
}

/**
 * Rozloží popisek pole bloku („Pátek dopoledne 1. část (BLOK1)“).
 * @param {string} label
 * @returns {{ code: string, day: string, part: string }}
 */
export function parseBlockLabel(label) {
  const text = String(label ?? '').trim();
  const codeMatch = /\(([^)]+)\)\s*$/.exec(text);
  const code = codeMatch ? codeMatch[1].trim() : '';
  const rest = (codeMatch ? text.slice(0, codeMatch.index) : text).trim();
  const [day = '', ...partWords] = rest.split(/\s+/);
  return { code, day, part: partWords.join(' ') };
}

function fieldOptions(key) {
  return STATIC_OPTIONS[key] ? [...STATIC_OPTIONS[key]] : [];
}

const col = (key, label, type, extra = {}) => ({
  key, label, type, options: [], link: null, multi: false, locked: true, required: false, ...extra,
});

/** Systémové sloupce doplňované lektorským portálem (SSOT pro seed i migraci 015_lecturer_portal). */
export const LECTURER_PORTAL_COLUMNS = {
  lecturers: [
    col('stay_duration', 'Doba pobytu na MC', 'text'),
    col('meals_wanted', 'Zájem o stravu', 'select', { options: ['Ano', 'Ne'] }),
    col('stay_type', 'Délka pobytu', 'select', { options: ['Celý MC', 'Na otočku'] }),
    col('accommodation_wanted', 'Zájem o ubytování', 'select', { options: ['Ano', 'Ne'] }),
    col('meals', 'Vybraná jídla', 'text'),
    col('lang', 'Jazyk komunikace', 'select', { options: ['cs', 'en'] }),
    col('photo_attachment_id', 'ID fotky', 'number'),
  ],
  workshops: [
    col('category', 'Kategorie', 'select', { options: ['Lifestyle', 'Testimonies', 'Bible gems', 'Hands on'] }),
    col('brief_description', 'Krátká anotace', 'textarea'),
    col('desired_capacity', 'Požadovaná kapacita', 'text'),
    col('programme_detail', 'Podrobný program pro tým', 'textarea'),
    col('interaction_rate', 'Míra interakce', 'select', { options: ['Low', 'Moderate', 'High'] }),
    col('target_audience', 'Pro koho je workshop vhodný', 'textarea'),
    col('what_to_bring', 'Co si vzít s sebou', 'text'),
    col('preferred_slots', 'Preferované časy', 'text'),
    col('recording_consent', 'Souhlas s nahráváním', 'select', { options: ['Ano', 'Ne'] }),
    col('attachment_ids', 'ID příloh', 'text'),
    col('external_links', 'Odkazy / videa', 'textarea'),
  ],
};

function buildProgramCatalogs() {
  const blockFields = BASE_FIELDS.filter((f) => /^ws_block\d+$/.test(f.key));
  const blocks = blockFields.map((f) => ({ ref: `block:${f.key}`, data: { ...parseBlockLabel(f.label), time: '' } }));

  const lecturerRefs = new Map();
  const workshopRefs = new Map();
  const workshops = [];
  const terms = [];
  for (const f of blockFields) {
    for (const label of WORKSHOPS[f.key] || []) {
      const { title, lecturers } = splitWorkshopLabel(label);
      for (const name of lecturers) {
        if (!lecturerRefs.has(name)) lecturerRefs.set(name, `lecturer:${lecturerRefs.size + 1}`);
      }
      if (!workshopRefs.has(title)) {
        const ref = `workshop:${workshopRefs.size + 1}`;
        workshopRefs.set(title, ref);
        workshops.push({ ref, data: { name: title, lecturers: lecturers.map((n) => lecturerRefs.get(n)), note: '' } });
      }
      terms.push({ ref: `term:${f.key}:${terms.length + 1}`, data: { block: `block:${f.key}`, workshop: workshopRefs.get(title), room: null, capacity: null } });
    }
  }
  const lecturers = [...lecturerRefs].map(([name, ref]) => ({ ref, data: { name, note: '' } }));

  return [
    {
      slug: 'blocks', name: 'Časové bloky', group: 'Program', uniqueKeys: [['code']],
      columns: [
        col('code', 'Označení', 'text', { required: true }),
        col('day', 'Den', 'select', { options: [...WEEKDAYS] }),
        col('part', 'Část dne', 'text'),
        col('time', 'Čas', 'text'),
      ],
      rows: blocks,
    },
    {
      slug: 'lecturers', name: 'Lektoři', group: 'Program', uniqueKeys: [['name']],
      columns: [
        col('name', 'Jméno', 'text', { required: true }),
        col('note', 'Poznámka', 'text'),
        ...LECTURER_PORTAL_COLUMNS.lecturers,
      ],
      rows: lecturers,
    },
    {
      slug: 'rooms', name: 'Místnosti', group: 'Program', uniqueKeys: [['code'], ['name']],
      columns: [
        col('code', 'Označení', 'text', { required: true }),
        col('name', 'Název', 'text', { required: true }),
        col('location', 'Kde ji najdu', 'text'),
      ],
      rows: [],
    },
    {
      slug: 'workshops', name: 'Workshopy', group: 'Program', uniqueKeys: [['name']],
      columns: [
        col('name', 'Název', 'text', { required: true }),
        col('lecturers', 'Lektoři', 'link', { link: 'lecturers', multi: true }),
        col('note', 'Poznámka pro techniku', 'text'),
        ...LECTURER_PORTAL_COLUMNS.workshops,
      ],
      rows: workshops,
    },
    {
      slug: 'workshop_terms', name: 'Termíny workshopů', group: 'Program', uniqueKeys: [['block', 'workshop']],
      columns: [
        col('block', 'Blok', 'link', { link: 'blocks', required: true }),
        col('workshop', 'Workshop', 'link', { link: 'workshops', required: true }),
        col('room', 'Místnost', 'link', { link: 'rooms' }),
        col('capacity', 'Kapacita', 'number'),
      ],
      rows: terms,
    },
  ];
}

/** Sloupec Stravy: dieta s příplatkem „Speciální strava“ z ceníku (#243). */
export const DIET_SURCHARGE_COLUMN = col('surcharge', 'Příplatek speciální strava', 'bool');

/**
 * Společná místnost (#477): účastník si nevybírá lůžko, kapacitu dál určuje „Lůžek“ (SSOT pro seed i migraci 033).
 * Klíč vlastního sloupce je vždy malými písmeny (`makeColumnKey`), s tímto se proto nikdy nepotká.
 */
export const SHARED_ROOM_COLUMN = col('noBedChoice', 'Bez výběru lůžka', 'bool');

/** Ceník ročníku (#243): pevné kódy položek, částky a data doplní organizátor. */
export const PRICING_CATALOG = Object.freeze({
  slug: 'pricing', name: 'Ceník', group: 'Služby', uniqueKeys: [['code']],
  columns: [
    col('code', 'Kód', 'text', { required: true }),
    col('name', 'Položka', 'text'),
    col('amount_czk', 'Cena Kč', 'number'),
    col('valid_until', 'Platí do (RRRR-MM-DD)', 'text'),
    col('value', 'Hodnota', 'text'),
  ],
  rows: PRICE_LIST_ROWS.map((r) => ({
    ref: `price:${r.code}`,
    data: { code: r.code, name: r.name, amount_czk: r.amount ?? null, valid_until: '', value: r.value || '' },
  })),
});

function buildServiceCatalogs() {
  const sizes = fieldOptions('tshirt_size');
  const colors = fieldOptions('tshirt_color');
  const shirts = [];
  for (const size of sizes) {
    for (const color of colors) shirts.push({ ref: `shirt:${size}:${color}`, data: { size, color, stock: null } });
  }
  return [
    {
      slug: 'diets', name: 'Strava', group: 'Služby', uniqueKeys: [['name']],
      columns: [col('name', 'Název', 'text', { required: true }), col('kitchen_note', 'Pro kuchyň', 'text'), DIET_SURCHARGE_COLUMN],
      rows: fieldOptions('diet').map((name, i) => ({ ref: `diet:${i + 1}`, data: { name, kitchen_note: '', surcharge: false } })),
    },
    PRICING_CATALOG,
    {
      slug: 'tshirts', name: 'Trička', group: 'Služby', uniqueKeys: [['size', 'color']],
      columns: [
        col('size', 'Velikost', 'select', { options: sizes, required: true }),
        col('color', 'Barva', 'select', { options: colors, required: true }),
        col('stock', 'Skladem ks', 'number'),
      ],
      rows: shirts,
    },
  ];
}

function buildAccommodationCatalogs() {
  const houses = [];
  const rooms = [];
  for (const h of ACCOMMODATION_CONFIG) {
    const houseRef = `house:${h.id}`;
    houses.push({
      ref: houseRef,
      data: {
        name: h.name, short_name: h.shortName || h.name, subtitle: h.subtitle || '',
        price_czk: h.priceCzk ?? 0, price_eur: h.priceEur ?? 0, unlimited: !!h.unlimited,
      },
    });
    for (const r of h.rooms || []) {
      rooms.push({
        ref: `room:${h.id}:${r.name}`,
        data: {
          house: houseRef, name: r.name, beds: r.bedsCount || 1,
          price_czk: r.priceCzk ?? h.priceCzk ?? 0, price_eur: r.priceEur ?? h.priceEur ?? 0,
          badge: r.badge || '', badge_color: r.badgeColor || '',
          audience: BADGE_AUDIENCE[r.badge] || 'Kdokoli',
        },
      });
    }
  }
  return [
    {
      slug: 'houses', name: 'Ubytovací objekty', group: 'Ubytování', uniqueKeys: [['name']],
      columns: [
        col('name', 'Název', 'text', { required: true }),
        col('short_name', 'Zkratka', 'text'),
        col('subtitle', 'Popis', 'text'),
        col('price_czk', 'Cena Kč', 'number'),
        col('price_eur', 'Cena €', 'number'),
        col('unlimited', 'Bez omezení lůžek', 'bool'),
      ],
      rows: houses,
    },
    {
      slug: 'rooms_accommodation', name: 'Pokoje', group: 'Ubytování', uniqueKeys: [['house', 'name']],
      columns: [
        col('house', 'Objekt', 'link', { link: 'houses', required: true }),
        col('name', 'Pokoj', 'text', { required: true }),
        col('beds', 'Lůžek', 'number', { required: true }),
        col('price_czk', 'Cena Kč', 'number'),
        col('price_eur', 'Cena €', 'number'),
        col('badge', 'Štítek', 'text'),
        col('badge_color', 'Barva štítku', 'text'),
        col('audience', 'Pro koho', 'select', { options: ROOM_AUDIENCE_OPTIONS }),
        SHARED_ROOM_COLUMN,
      ],
      rows: rooms,
    },
  ];
}

/**
 * Kompletní seed systémových číselníků v pořadí, ve kterém je migrace vkládá
 * (cílová tabulka odkazu je vždy dřív než tabulka, která na ni odkazuje).
 * @returns {Array<{ slug: string, name: string, group: string, uniqueKeys: string[][], columns: object[], rows: Array<{ ref: string, data: object }> }>}
 */
export function buildSystemCatalogSeed() {
  return [...buildProgramCatalogs(), ...buildServiceCatalogs(), ...buildAccommodationCatalogs()];
}
