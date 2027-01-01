// =============================================================================
//  Layer 0 Domain: upravitelné schéma lektorského portálu (epic #174, issue #171).
//  Odpovědi lektora se dál ukládají do číselníků `lecturers` / `workshops`;
//  schéma jen určuje, které sloupce portál zobrazí, jak je popíše a jak je validuje.
//  Čistá logika bez DB.
// =============================================================================

import { fold } from '../validate.js';
import { STAY_TYPE_FULL, STAY_TYPE_SHORT, clearedStayKeys, hiddenStayKeys, parseStayText } from './lecturer-stay.js';

export const LECTURER_PORTAL_SCHEMA_KV_KEY = 'lecturer_portal_schema';
export const LECTURER_PORTAL_ENTITIES = ['lecturer', 'workshop'];
export const LECTURER_PORTAL_CATALOG_SLUGS = { lecturer: 'lecturers', workshop: 'workshops' };
export const LECTURER_PORTAL_FIELD_TYPES = [
  'text', 'textarea', 'number', 'select', 'yes_no', 'choice_cards', 'slots', 'equipment', 'photo', 'attachments', 'stay',
  'stay_type', 'meals', 'capacity',
];
export const MAX_BRIEF_WORDS = 250;
/** Zastávky posuvníku požadované kapacity (log. škála; stejné v public/js/lecturer/capacity-range.js). */
export const CAPACITY_STOPS = [5, 10, 15, 20, 30, 50, 100, 200, 500];

/** Typy sloupců číselníku, na které smí být pole napojené (první = typ nově zakládaného sloupce). */
export const CATALOG_TYPES_BY_FIELD_TYPE = {
  text: ['text', 'textarea'],
  textarea: ['textarea'],
  number: ['number'],
  select: ['select'],
  yes_no: ['select'],
  choice_cards: ['select'],
  slots: ['text', 'textarea'],
  equipment: ['text', 'textarea'],
  photo: ['number'],
  attachments: ['text', 'textarea'],
  stay: ['text', 'textarea'],
  stay_type: ['select'],
  meals: ['text', 'textarea'],
  capacity: ['text', 'textarea'],
};

const OPTION_TYPES = new Set(['select', 'yes_no', 'choice_cards', 'slots']);
// Zvláštní typy mají pevnou vazbu na sloupec, protože s ním počítá serverová logika příloh a techniky.
const FIXED_TYPE_KEYS = {
  photo: 'lecturer.photo_attachment_id', attachments: 'workshop.attachment_ids', equipment: 'workshop.note', stay: 'lecturer.stay_duration',
  stay_type: 'lecturer.stay_type', meals: 'lecturer.meals', capacity: 'workshop.desired_capacity',
};
const FIXED_KEY_TYPES = Object.fromEntries(Object.entries(FIXED_TYPE_KEYS).map(([type, key]) => [key, type]));
// Schémata uložená před zavedením kalendáře (#252) mají dobu pobytu jako text – při čtení se převede
// (jakýkoli uložený typ, aby neplatné pole nezahodilo celé schéma ze Studia).
// Stejně požadovaná kapacita (posuvník místo textu).
const LEGACY_TEXT_KEYS = new Set(['lecturer.stay_duration', 'workshop.desired_capacity', 'lecturer.stay_type', 'lecturer.meals']);
const MANDATORY_KEYS = { 'lecturer.name': 'Jméno lektora', 'workshop.name': 'Název workshopu' };
// Klíče, které portál a číselníky používají pro metadata řádku a účtu – nesmí z nich být otázka.
export const RESERVED_PORTAL_KEYS = ['id', 'archived', 'email', 'token'];
const TEXT_LIMITS = { text: 500, slots: 500, equipment: 500, stay: 500, meals: 500, textarea: 4000 };
const MAX_WORDS_LIMIT = 2000;
const MAX_FIELDS = 100;
const KEY_RE = /^[a-z][a-z0-9_]{0,59}$/;
const YES_NO_OPTIONS = [
  { value: 'Ano', label: { cs: 'Ano', en: 'Yes' }, desc: { cs: '', en: '' } },
  { value: 'Ne', label: { cs: 'Ne', en: 'No' }, desc: { cs: '', en: '' } },
];
// Pevné možnosti délky pobytu (#277) – portál podle hodnoty skrývá ubytování a stravu.
const STAY_TYPE_OPTIONS = [
  { value: STAY_TYPE_FULL, label: { cs: 'Chci zůstat na celý Mission Camp', en: 'I will stay for the whole Mission Camp' }, desc: { cs: '', en: '' } },
  { value: STAY_TYPE_SHORT, label: { cs: 'Přijedu jen na otočku', en: 'I will only come for a short visit' }, desc: { cs: '', en: '' } },
];
const FIXED_OPTIONS = { yes_no: YES_NO_OPTIONS, stay_type: STAY_TYPE_OPTIONS };

// Očíslované bloky formuláře (1. Osobní informace · 2. Popis workshopu · 3. Technické zajištění):
// pole s nadpisem `block` otevírá nový blok. Schémata uložená bez vlastnosti `block` dostanou tyto výchozí.
const DEFAULT_BLOCKS = {
  'lecturer.name': { cs: 'Osobní informace', en: 'Personal information' },
  'workshop.name': { cs: 'Popis workshopu', en: 'Workshop description' },
  'workshop.preferred_slots': { cs: 'Technické zajištění', en: 'Technical arrangements' },
};
const hasBlockTitle = (block) => Boolean(block?.cs || block?.en);

const opt = (value, cs, en, descCs = '', descEn = '') => ({ value, label: { cs, en }, desc: { cs: descCs, en: descEn } });
const txt = (cs = '', en = '') => ({ cs, en });

const DEFAULT_FIELDS = [
  ['lecturer', 'name', 'text', txt('Jméno a příjmení', 'Full name'), { required: true, placeholder: txt('např. Jan Novák', 'e.g. John Doe') }],
  ['lecturer', 'stay_type', 'stay_type', txt('Jak dlouho budete na MC?', 'How long will you stay at MC?')],
  ['lecturer', 'stay_duration', 'stay', txt('Doba pobytu na MC', 'Stay duration at MC')],
  ['lecturer', 'accommodation_wanted', 'yes_no', txt('Zájem o ubytování', 'Accommodation wanted')],
  ['lecturer', 'meals_wanted', 'yes_no', txt('Zájem o stravu na místě', 'Meals on site')],
  ['lecturer', 'meals', 'meals', txt('Vyberte si jídla', 'Choose your meals')],
  ['lecturer', 'lang', 'select', txt('Preferovaný jazyk komunikace', 'Preferred communication language'), {
    options: [opt('cs', 'Čeština', 'Czech'), opt('en', 'Angličtina', 'English')],
  }],
  ['lecturer', 'note', 'text', txt('Poznámka pro tým (ubytování, doprava…)', 'Note for the organizing team'), { placeholder: txt('Volitelná poznámka pro organizátory', 'Optional note (accommodation, travel…)') }],
  ['lecturer', 'photo_attachment_id', 'photo', txt('Fotka lektora (max. 1 obrázek)', 'Lecturer photo (max 1 image)')],
  ['workshop', 'name', 'text', txt('Název workshopu', 'Workshop title'), { required: true, placeholder: txt('Stručný a výstižný název', 'Clear and concise title') }],
  ['workshop', 'category', 'choice_cards', txt('Kategorie workshopu', 'Workshop category'), {
    options: [
      opt('Lifestyle', 'Životní styl', 'Lifestyle', 'Aplikace víry v každodenním životě', 'Practical application of faith in everyday life'),
      opt('Testimonies', 'Osobní zkušenosti', 'Testimonies', 'Chceš se s účastníky podělit o svou životní zkušenost / příběh?', 'Want to share your personal life experience or story with participants?'),
      opt('Bible gems', 'Tajemství Bible', 'Bible gems', 'Tradiční i netradiční témata, texty a příběhy z Bible', 'Traditional and unconventional topics, passages, and stories from the Bible'),
      opt('Hands on', 'Na vlastní kůži', 'Hands on', 'Více než polovina času bude věnována činnosti / tvorbě účastníků.', 'More than half of the time will be dedicated to participants’ own hands-on activity or creation.'),
    ],
  }],
  ['workshop', 'brief_description', 'textarea', txt('Krátká anotace pro účastníky', 'Short description for participants'), {
    maxWords: MAX_BRIEF_WORDS,
    placeholder: txt('Co se účastníci dozví a jaký praktický výstup si odnesou (max. 250 slov)', 'What participants will learn and the practical takeaway (max 250 words)'),
  }],
  ['workshop', 'interaction_rate', 'choice_cards', txt('Míra interakce s účastníky', 'Interaction rate'), {
    options: [
      opt('Low', 'Nízká (Low)', 'Low', 'Přednáška s prostorem pro dotazy v závěru.', 'Mostly lecture/talk with optional Q&A at the end.'),
      opt('Moderate', 'Střední (Moderate)', 'Moderate', 'Výklad kombinovaný s diskuzí či krátkými otázkami.', 'Talk combined with discussion or short interactive moments.'),
      opt('High', 'Vysoká (High)', 'High', 'Výrazně interaktivní práce ve skupinách a cvičení.', 'Highly interactive group work, dialogue, and exercises.'),
    ],
  }],
  ['workshop', 'desired_capacity', 'capacity', txt('Požadovaná kapacita', 'Desired capacity')],
  ['workshop', 'what_to_bring', 'text', txt('Co si mají účastníci vzít s sebou', 'What participants should bring'), { placeholder: txt('např. Bibli, poznámkový blok, mobil…', 'e.g. Bible, notebook, smartphone…') }],
  ['workshop', 'target_audience', 'textarea', txt('Pro koho je workshop vhodný', 'Who is this workshop suitable for?'), { placeholder: txt('např. pro vedoucí mládeže, studenty, manželské páry…', 'e.g. youth leaders, students, married couples…') }],
  ['workshop', 'programme_detail', 'textarea', txt('Podrobný program pro organizační tým', 'Detailed programme for the team'), { placeholder: txt('Osnova, časové rozvržení a organizační požadavky', 'Outline, timing, and organizational notes') }],
  ['workshop', 'preferred_slots', 'slots', txt('Preferované časy', 'Preferred time slots'), {
    placeholder: txt('Další časová poznámka (volitelné)', 'Additional timing note (optional)'),
    options: [
      opt('Pátek dopoledne', 'Pátek dopoledne', 'Friday morning'), opt('Pátek odpoledne', 'Pátek odpoledne', 'Friday afternoon'),
      opt('Sobota dopoledne', 'Sobota dopoledne', 'Saturday morning'), opt('Neděle dopoledne', 'Neděle dopoledne', 'Sunday morning'),
      opt('Neděle odpoledne', 'Neděle odpoledne', 'Sunday afternoon'),
    ],
  }],
  ['workshop', 'note', 'equipment', txt('Technika & vybavení', 'Equipment & technical needs'), {
    placeholder: txt('např. HDMI kabel, 2 mikrofony, flipchart…', 'e.g. HDMI cable, 2 microphones, flipchart…'),
    options: [opt('Projektor', 'Projektor', 'Projector')],
  }],
  ['workshop', 'recording_consent', 'yes_no', txt('Souhlas s nahráváním', 'Recording consent'), {
    required: true,
  }],
  ['workshop', 'external_links', 'textarea', txt('Odkazy / videa / materiály online', 'External links / videos'), { placeholder: txt('https://… (každý odkaz na nový řádek)', 'https://… (one link per line)') }],
  ['workshop', 'attachment_ids', 'attachments', txt('Přílohy k workshopu (max. 5 souborů)', 'Workshop attachments (max 5 files)')],
];

/**
 * Vrátí čerstvou kopii výchozího schématu (= pole portálu před epikem #174).
 * `isOpen` je stav portálu (otevřeno / uzavřeno pro lektory, issue #173).
 * @returns {{ fields: object[], isOpen: boolean }}
 */
export function buildDefaultLecturerPortalSchema() {
  const fields = DEFAULT_FIELDS.map(([entity, key, type, label, extra = {}], i) => ({
    entity, key, type, visible: true, required: false, label, help: txt(), placeholder: txt(),
    block: { ...txt(), ...DEFAULT_BLOCKS[`${entity}.${key}`] }, options: FIXED_OPTIONS[type] || [], maxLength: TEXT_LIMITS[type] ?? null, maxWords: null,
    order: (i + 1) * 10, ...extra,
  }));
  return structuredClone({ fields, isOpen: true });
}

const cleanString = (raw, maxLen) => (typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim().slice(0, maxLen) : '');
const cleanLocalized = (raw, maxLen) => txt(cleanString(raw?.cs, maxLen), cleanString(raw?.en, maxLen));
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function cleanOptions(raw, where, errors) {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const options = [];
  for (const item of list) {
    const value = cleanString(isObject(item) ? item.value : item, 80);
    if (!value) continue;
    if (seen.has(fold(value))) {
      errors.push(`${where}: možnost „${value}“ je tam dvakrát.`);
      continue;
    }
    seen.add(fold(value));
    const label = cleanLocalized(item?.label, 200);
    options.push({ value, label: txt(label.cs || value, label.en), desc: cleanLocalized(item?.desc, 500) });
  }
  return options;
}

function cleanLimit(raw, max, what, where, errors) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > max) {
    errors.push(`${where}: ${what} musí být celé číslo 1–${max}.`);
    return null;
  }
  return n;
}

function cleanField(raw, index, errors) {
  const where = `Pole #${index + 1}`;
  if (!isObject(raw)) {
    errors.push(`${where}: neplatný formát.`);
    return null;
  }
  const entity = String(raw.entity ?? '');
  if (!LECTURER_PORTAL_ENTITIES.includes(entity)) errors.push(`${where}: neznámá entita „${entity}“ (povoleno lecturer / workshop).`);
  const key = String(raw.key ?? '').trim();
  if (key && !KEY_RE.test(key)) errors.push(`${where}: neplatný klíč „${key}“ (malá písmena, číslice a podtržítko).`);
  if (RESERVED_PORTAL_KEYS.includes(key)) errors.push(`${where}: klíč „${key}“ je rezervovaný.`);
  const fullKey = `${entity}.${key}`;
  const rawType = String(raw.type ?? '');
  const type = LEGACY_TEXT_KEYS.has(fullKey) ? FIXED_KEY_TYPES[fullKey] : rawType;
  if (!LECTURER_PORTAL_FIELD_TYPES.includes(type)) errors.push(`${where}: neznámý typ pole „${type}“.`);

  const label = cleanLocalized(raw.label, 200);
  const named = label.cs ? `Pole „${label.cs}“` : where;
  if (!label.cs) errors.push(`${where}: chybí český popisek.`);

  if (FIXED_TYPE_KEYS[type] && FIXED_TYPE_KEYS[type] !== fullKey) errors.push(`${named}: typ ${type} patří jen ke sloupci ${FIXED_TYPE_KEYS[type]}.`);
  if (FIXED_KEY_TYPES[fullKey] && FIXED_KEY_TYPES[fullKey] !== type) errors.push(`${named}: sloupec ${fullKey} musí mít typ ${FIXED_KEY_TYPES[fullKey]}.`);

  let options = [];
  if (FIXED_OPTIONS[type]) options = structuredClone(FIXED_OPTIONS[type]);
  else if (OPTION_TYPES.has(type) || type === 'equipment') {
    options = cleanOptions(raw.options, named, errors);
    if (OPTION_TYPES.has(type) && !options.length) errors.push(`${named}: výběr potřebuje alespoň jednu možnost.`);
  }

  const textLimit = TEXT_LIMITS[type];
  const maxLength = textLimit ? (cleanLimit(raw.maxLength, textLimit, 'maximální délka', named, errors) ?? textLimit) : null;
  const maxWords = type === 'textarea' ? cleanLimit(raw.maxWords, MAX_WORDS_LIMIT, 'maximální počet slov', named, errors) : null;
  const order = Number.isFinite(Number(raw.order)) && raw.order !== null && raw.order !== '' ? Number(raw.order) : (index + 1) * 10;

  return {
    entity, key, type, visible: raw.visible !== false, required: raw.required === true,
    label, help: cleanLocalized(raw.help, 1000), placeholder: cleanLocalized(raw.placeholder, 200),
    block: Object.prototype.hasOwnProperty.call(raw, 'block') ? cleanLocalized(raw.block, 200) : { ...txt(), ...DEFAULT_BLOCKS[fullKey] },
    options, maxLength, maxWords, order,
  };
}

/**
 * Zkontroluje a normalizuje schéma portálu (pořadí přečísluje po 10).
 * Pole s prázdným `key` je nová otázka – sloupec číselníku pro ni založí repo.
 * Chybějící `isOpen` znamená otevřený portál.
 * @param {{ fields?: unknown[], isOpen?: boolean } | unknown[]} input
 * @returns {{ valid: boolean, data: { fields: object[], isOpen: boolean }, errors: string[] }}
 */
export function validateLecturerPortalSchema(input) {
  const errors = [];
  const rawFields = Array.isArray(input) ? input : input?.fields;
  const isOpen = Array.isArray(input) || input?.isOpen !== false;
  if (!Array.isArray(rawFields) || !rawFields.length) return { valid: false, data: { fields: [], isOpen }, errors: ['Schéma portálu musí obsahovat seznam polí.'] };
  if (rawFields.length > MAX_FIELDS) errors.push(`Schéma portálu může mít nejvýš ${MAX_FIELDS} polí.`);

  const fields = rawFields.map((raw, i) => cleanField(raw, i, errors)).filter(Boolean);
  const seen = new Set();
  for (const field of fields) {
    if (!field.key) continue;
    const fullKey = `${field.entity}.${field.key}`;
    if (seen.has(fullKey)) errors.push(`Sloupec ${fullKey} je ve schématu dvakrát.`);
    seen.add(fullKey);
  }
  for (const [fullKey, what] of Object.entries(MANDATORY_KEYS)) {
    const field = fields.find((f) => `${f.entity}.${f.key}` === fullKey);
    if (!field) errors.push(`Ve schématu chybí pole „${what}“.`);
    else if (!field.visible || !field.required || field.type !== 'text') errors.push(`Pole „${what}“ musí být viditelné, povinné a textové.`);
  }

  fields.sort((a, b) => a.order - b.order);
  fields.forEach((f, i) => { f.order = (i + 1) * 10; });
  return { valid: errors.length === 0, data: { fields, isOpen }, errors };
}

/**
 * Viditelná pole schématu seřazená podle `order`, volitelně jen pro jednu entitu.
 * Nadpis bloku skrytého pole přejde na další viditelné pole téže entity (blok nezmizí).
 * @param {{ fields: object[] }} schema
 * @param {'lecturer'|'workshop'} [entity]
 * @returns {object[]}
 */
export function listVisibleLecturerPortalFields(schema, entity) {
  const pending = {};
  const visible = [];
  for (const f of [...(schema?.fields || [])].sort((a, b) => a.order - b.order)) {
    if (entity && f.entity !== entity) continue;
    if (!f.visible) {
      if (hasBlockTitle(f.block)) pending[f.entity] = f.block;
      continue;
    }
    const carried = !hasBlockTitle(f.block) && pending[f.entity];
    delete pending[f.entity];
    visible.push(carried ? { ...f, block: { ...carried } } : f);
  }
  return visible;
}

const isEmptyAnswer = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const countWords = (text) => String(text ?? '').trim().split(/\s+/).filter(Boolean).length;

// Chyby odpovědí lektora v jazyce portálu (#174); `l` = popisek pole v tomtéž jazyce.
const ANSWER_ERRORS = {
  cs: {
    invalid: (l) => `„${l}“ má neplatnou hodnotu.`,
    options: (l, list) => `„${l}“: povolené hodnoty jsou ${list}.`,
    maxLength: (l, max) => `„${l}“ může mít nejvýš ${max} znaků.`,
    maxWords: (l, max) => `„${l}“ může mít nejvýš ${max} slov.`,
    required: (l) => `Vyplňte „${l}“.`,
  },
  en: {
    invalid: (l) => `“${l}” has an invalid value.`,
    options: (l, list) => `“${l}”: allowed values are ${list}.`,
    maxLength: (l, max) => `“${l}” can have at most ${max} characters.`,
    maxWords: (l, max) => `“${l}” can have at most ${max} words.`,
    required: (l) => `Please fill in “${l}”.`,
  },
};

/** Kapacita „10–30“ / „20“ jen ze zastávek posuvníku, dolní ≤ horní; ukládá se s pomlčkou –. */
function normalizeCapacity(text, msg, label) {
  if (!text) return { ok: true, value: '' };
  const m = /^(\d+)(?:\s*[–-]\s*(\d+))?$/.exec(text);
  const lo = Number(m?.[1]), hi = Number(m?.[2] ?? m?.[1]);
  if (!m || !CAPACITY_STOPS.includes(lo) || !CAPACITY_STOPS.includes(hi) || lo > hi) return { ok: false, error: msg.invalid(label) };
  return { ok: true, value: lo === hi ? String(lo) : `${lo}–${hi}` };
}

const STAY_PART_RANKS = { dopoledne: 0, odpoledne: 1, večer: 2 };

function normalizeAnswerValue(field, raw, lang) {
  const msg = ANSWER_ERRORS[lang];
  const label = (lang === 'en' && field.label.en) || field.label.cs;
  // Fotku, přílohy a čísla kontroluje router (vlastnictví, limity) a číselník (typ sloupce).
  if (field.type === 'photo' || field.type === 'attachments' || field.type === 'number') return { ok: true, value: raw };
  if (isObject(raw) || Array.isArray(raw)) return { ok: false, error: msg.invalid(label) };
  const rawText = raw === null || raw === undefined ? '' : String(raw).replace(/\r\n/g, '\n').trim();
  const text = field.type === 'text' ? rawText.replace(/\s+/g, ' ') : rawText;

  if (field.type === 'capacity') return normalizeCapacity(text, msg, label);
  if (field.type === 'stay' && text) {
    const parsed = parseStayText(text);
    if (parsed.from && parsed.to) {
      const fromRank = STAY_PART_RANKS[parsed.fromPart];
      const toRank = STAY_PART_RANKS[parsed.toPart];
      if (parsed.to < parsed.from || (parsed.to === parsed.from && fromRank !== undefined && toRank !== undefined && toRank < fromRank)) {
        return { ok: false, error: msg.invalid(label) };
      }
    }
  }
  if (['select', 'yes_no', 'choice_cards', 'stay_type'].includes(field.type)) {
    if (!text) return { ok: true, value: '' };
    const hit = field.options.find((o) => fold(o.value) === fold(text));
    const allowed = field.options.map((o) => (lang === 'en' && o.label?.en) || o.value).join(', ');
    return hit ? { ok: true, value: hit.value } : { ok: false, error: msg.options(label, allowed) };
  }
  if (field.maxLength && text.length > field.maxLength) return { ok: false, error: msg.maxLength(label, field.maxLength) };
  if (field.maxWords && countWords(text) > field.maxWords) return { ok: false, error: msg.maxWords(label, field.maxWords) };
  return { ok: true, value: text };
}

/**
 * Zvaliduje odpověď lektora (profil nebo jeden workshop) podle schématu.
 * Neznámé a skryté klíče zahodí. `isPartial` (úprava) kontroluje povinnost jen u poslaných klíčů.
 * `lang` = jazyk chybových hlášek (jiný než 'en' → čeština).
 * @param {{ schema: { fields: object[] }, entity: 'lecturer'|'workshop', input: unknown, isPartial?: boolean, lang?: string }} [options={}]
 * @returns {{ valid: boolean, data: Record<string, unknown>, errors: Record<string, string> }}
 */
export function validateLecturerPortalAnswer({ schema, entity, input, isPartial = false, lang = 'cs' } = {}) {
  const source = isObject(input) ? input : {};
  const data = {};
  const errors = {};
  const msgLang = lang === 'en' ? 'en' : 'cs';
  const fields = listVisibleLecturerPortalFields(schema, entity);
  // Ubytování a strava jen u pobytu „na otočku“ (#277): skrytá pole se nevalidují;
  // po volbě „Celý MC“ / „Ne“ se uloží prázdná, jinak zůstane uložená hodnota.
  const visibleKeys = new Set(fields.map((f) => f.key));
  const hidden = entity === 'lecturer' ? hiddenStayKeys(source, visibleKeys) : new Set();
  const cleared = entity === 'lecturer' ? clearedStayKeys(source, visibleKeys) : new Set();
  for (const field of fields) {
    if (hidden.has(field.key)) {
      if (cleared.has(field.key)) data[field.key] = '';
      continue;
    }
    const requiredError = ANSWER_ERRORS[msgLang].required((msgLang === 'en' && field.label.en) || field.label.cs);
    if (!Object.prototype.hasOwnProperty.call(source, field.key)) {
      if (!isPartial && field.required) errors[field.key] = requiredError;
      continue;
    }
    const result = normalizeAnswerValue(field, source[field.key], msgLang);
    if (!result.ok) errors[field.key] = result.error;
    else if (field.required && isEmptyAnswer(result.value)) errors[field.key] = requiredError;
    else data[field.key] = result.value;
  }
  return { valid: Object.keys(errors).length === 0, data, errors };
}
