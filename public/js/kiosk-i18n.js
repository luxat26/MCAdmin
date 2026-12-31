// =============================================================================
//  Public /kiosk: CS / EN texts of the participant card.
//  The language comes from the registration field `preferred_lang` ("Čeština" /
//  "English"). Organizer content (workshop names, messages) stays as typed;
//  only the card frame and the common fixed values are translated.
// =============================================================================

const TEXTS = {
  cs: {
    participant: 'Účastník',
    lightTheme: 'Světlý režim',
    darkTheme: 'Tmavý režim',
    present: 'Přítomen na akci',
    absent: 'Nepřítomen',
    payment: 'Platba',
    group: 'Skupina',
    ticket: 'Vstupenka',
    accommodation: 'Ubytování',
    house: 'Objekt',
    bed: 'Pokoj / lůžko',
    stayDates: 'Termín',
    meals: 'Strava',
    diet: 'Dieta',
    lunchFriday: 'Oběd pátek',
    lunchSunday: 'Oběd neděle',
    mealList: 'Jídla',
    saturday: 'Sobota',
    tshirtTeam: 'Tričko & tým',
    team: 'Tým',
    tshirt: 'Tričko',
    smallGroup: 'Skupinka',
    workshops: 'Workshopy',
    allBlocks: 'Bloky 1–9',
    timeBlock: 'Časový blok',
    chosenWorkshop: 'Zvolený workshop',
    bring: 'S sebou',
    openMaterial: 'Otevřít materiál k workshopu',
    noWorkshopToday: 'Na tento den nemáte žádný workshop.',
    noWorkshop: 'Zatím nemáte zvolený žádný workshop.',
    nextParticipant: 'Další účastník',
    next: 'Další',
    close: 'Zavřít',
    restOfEvent: 'Celý zbytek akce',
    todayOnly: 'Jen dnešní den',
    restFrom: 'Celý zbytek akce od {date}',
    today: 'Dnes',
    paused: 'Pozastaveno',
    returnIn: 'Návrat za {seconds} s',
    resume: 'Pokračovat',
    pause: 'Pozastavit',
    usefulLinks: 'Užitečné odkazy',
    personalMessage: 'Osobní vzkaz od organizátorů',
    organizerMessage: 'Zpráva od organizátorů',
    olderMessages: 'Starší zprávy',
    offlineAt: 'Offline – data k {time}',
    offlineSaved: 'Offline – uložená data',
  },
  en: {
    participant: 'Participant',
    lightTheme: 'Light mode',
    darkTheme: 'Dark mode',
    present: 'Checked in',
    absent: 'Not checked in',
    payment: 'Payment',
    group: 'Group',
    ticket: 'Ticket',
    accommodation: 'Accommodation',
    house: 'Building',
    bed: 'Room / bed',
    stayDates: 'Dates',
    meals: 'Meals',
    diet: 'Diet',
    lunchFriday: 'Friday lunch',
    lunchSunday: 'Sunday lunch',
    mealList: 'Meals',
    saturday: 'Saturday',
    tshirtTeam: 'T-shirt & team',
    team: 'Team',
    tshirt: 'T-shirt',
    smallGroup: 'Small group',
    workshops: 'Workshops',
    allBlocks: 'Blocks 1–9',
    timeBlock: 'Time block',
    chosenWorkshop: 'Your workshop',
    bring: 'Bring',
    openMaterial: 'Open workshop material',
    noWorkshopToday: 'You have no workshop on this day.',
    noWorkshop: 'You have not chosen any workshop yet.',
    nextParticipant: 'Next participant',
    next: 'Next',
    close: 'Close',
    restOfEvent: 'Rest of the event',
    todayOnly: 'Today only',
    restFrom: 'Rest of the event from {date}',
    today: 'Today',
    paused: 'Paused',
    returnIn: 'Back in {seconds} s',
    resume: 'Resume',
    pause: 'Pause',
    usefulLinks: 'Useful links',
    personalMessage: 'Personal message from the organizers',
    organizerMessage: 'Message from the organizers',
    olderMessages: 'Older messages',
    offlineAt: 'Offline – data as of {time}',
    offlineSaved: 'Offline – saved data',
  },
};

// Common fixed values of the card (exact match, case-insensitive) → English: defaults, fixed field
// options (src/fields.js), payment states, usual T-shirt colours and the server's default message subjects.
const VALUES_EN = new Map(Object.entries({
  ano: 'Yes', ne: 'No', neuvedeno: 'Not specified', 'nepřiřazeno': 'Not assigned', 'celá akce': 'Whole event',
  'bez omezení': 'No restrictions', 'standardní': 'Standard', 'neobjednáno': 'Not ordered', 'účastník': 'Participant',
  zaplaceno: 'Paid', 'čeká na platbu': 'Awaiting payment', nedoplatek: 'Underpaid', 'přeplatek': 'Overpaid',
  'jsem účastník mc (přijedu na celou dobu)': 'MC participant (whole event)',
  'jsem lektor workshopu (přijedu na omezenou dobu)': 'Workshop lecturer (part of the event)',
  'přijedu jen na sobotu': 'Saturday only',
  'jsem organizátor (core team)': 'Organizer (CORE team)',
  'ano - skupinku si vyberu sám': 'Yes – I will choose my group',
  'ano - chci být náhodně přiřazen': 'Yes – assign me randomly',
  'zelené': 'Green', 'zelená': 'Green', 'bílé': 'White', 'bílá': 'White', 'černé': 'Black', 'černá': 'Black',
  'modré': 'Blue', 'modrá': 'Blue', 'šedé': 'Grey', 'šedá': 'Grey', 'červené': 'Red', 'červená': 'Red',
  'osobní vzkaz od organizátorů': 'Personal message from the organizers',
  'zpráva od organizátorů': 'Message from the organizers',
  'vegetariánská/veganská': 'Vegetarian/Vegan', 'bezlepková': 'Gluten-free', lektor: 'Lecturer', 'sobotár': 'Saturday only',
}));
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Day and day-part words used by the program blocks (Pátek dopoledne 1. část → Friday morning part 1).
const WORDS_EN = new Map(Object.entries({
  'pondělí': 'Monday', 'úterý': 'Tuesday', 'středa': 'Wednesday', 'čtvrtek': 'Thursday', 'pátek': 'Friday',
  sobota: 'Saturday', 'neděle': 'Sunday', 'ráno': 'early morning', dopoledne: 'morning', poledne: 'noon',
  odpoledne: 'afternoon', 'večer': 'evening', 'celý': 'whole', den: 'day', blok: 'Block',
}));

/**
 * Card language from the registration (`preferred_lang`): 'en' for English, otherwise 'cs'.
 * @param {{ preferred_lang?: unknown }|null|undefined} card
 * @returns {'cs'|'en'}
 */
export function kioskLang(card) {
  return /^(en|english|angli)/i.test(String(card?.preferred_lang ?? '').trim()) ? 'en' : 'cs';
}

/**
 * Card text by key with `{name}` interpolation (unknown language → Czech).
 * @param {'cs'|'en'} lang @param {string} key @param {Record<string, string|number>} [vars={}]
 * @returns {string}
 */
export function kt(lang, key, vars = {}) {
  const text = TEXTS[lang]?.[key] ?? TEXTS.cs[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

/**
 * Translates a common fixed value (Ano, Neuvedeno, Zaplaceno…) for English cards; anything else unchanged.
 * @param {'cs'|'en'} lang @param {unknown} value
 * @returns {string}
 */
export function kv(lang, value) {
  const text = String(value ?? '');
  if (lang !== 'en') return text;
  const key = text.trim().toLowerCase();
  const group = /^skupina\s+(\d+)$/.exec(key);
  const fromEvent = /^zpráva z (.+)$/i.exec(text.trim()); // bulk Live default subject "Zpráva z MC 2026"
  return VALUES_EN.get(key) || (group ? `Group ${group[1]}` : fromEvent ? `Message from ${fromEvent[1]}` : text);
}

const MEAL_CODES_EN = { S: 'B', O: 'L', V: 'D' };

/**
 * Translates the meal list "Pátek (S, O, V), Sobota (O)" for English cards → "Friday (B, L, D), Saturday (L)".
 * @param {'cs'|'en'} lang @param {unknown} value
 * @returns {string}
 */
export function kMeals(lang, value) {
  const text = String(value ?? '');
  if (lang !== 'en') return text;
  const translated = text.replace(/(\p{L}+)(\s*)\(([SOV](?:\s*,\s*[SOV])*)\)/gu, (_m, day, space, codes) =>
    `${WORDS_EN.get(day.toLowerCase()) || day}${space}(${codes.replace(/[SOV]/g, (code) => MEAL_CODES_EN[code])})`);
  return translated === text ? kv(lang, text) : translated;
}

/**
 * Short date: "26. 3." in Czech, "26 Mar" in English.
 * @param {'cs'|'en'} lang @param {number} day @param {number} month 1–12
 * @returns {string}
 */
export function kDate(lang, day, month) {
  return lang === 'en' ? `${day} ${MONTHS_EN[month - 1] || month}` : `${day}. ${month}.`;
}

/**
 * Translates day / day-part words of a program block label for English cards ("1. část" → "part 1").
 * @param {'cs'|'en'} lang @param {unknown} text
 * @returns {string}
 */
export function kDayPart(lang, text) {
  const raw = String(text ?? '');
  if (lang !== 'en') return raw;
  return raw
    .replace(/(\d+)\.\s*část/gi, 'part $1')
    .replace(/\p{L}+/gu, (word) => WORDS_EN.get(word.toLowerCase()) || word);
}
