// =============================================================================
//  JEDINÉ MÍSTO, KDE SE DEFINUJÍ POLE FORMULÁŘE.
//  Změna zde se automaticky projeví ve formuláři, adminu, Google Sheets,
//  exportech i zálohách. Nové pole = přidej objekt; DB sloupec se doplní sám.
// =============================================================================

export const GROUPS = {
  personal: 'Osobní údaje',
  address: 'Adresa',
  event: 'Účast',
  logistics: 'Logistika',
  emergency: 'Nouzový kontakt',
  other: 'Ostatní',
};

/**
 * type: text | textarea | email | tel | zip | date | select | bool | datetime
 * required: povinné ve formuláři i při importu ze Sheets
 * sensitive: citlivý údaj (GDPR) – v adminu označen ⚠
 * readonly: nelze upravit v adminu ani v Sheets (změny v Sheets se vrátí)
 */
export const BASE_FIELDS = [
  { key: 'first_name', label: 'Jméno', type: 'text', required: true, group: 'personal', max: 60 },
  { key: 'last_name', label: 'Příjmení', type: 'text', required: true, group: 'personal', max: 60 },
  { key: 'email', label: 'E-mail', type: 'email', required: true, group: 'personal', max: 120, placeholder: 'jan.novak@email.cz' },
  { key: 'phone', label: 'Telefon', type: 'tel', required: true, group: 'personal', placeholder: '+420 777 123 456' },
  { key: 'birth_date', label: 'Datum narození', type: 'date', required: true, group: 'personal', sensitive: true },
  { key: 'gender', label: 'Pohlaví', type: 'select', required: true, group: 'personal', options: ['Muž', 'Žena', 'Jiné', 'Neuvádím'] },
  { key: 'street', label: 'Ulice a č.p.', type: 'text', required: true, group: 'address', max: 100 },
  { key: 'city', label: 'Město', type: 'text', required: true, group: 'address', max: 60 },
  { key: 'zip', label: 'PSČ', type: 'zip', required: true, group: 'address', placeholder: '110 00' },
  { key: 'organization', label: 'Organizace / škola', type: 'text', required: false, group: 'event', max: 120 },
  { key: 'ticket_type', label: 'Typ vstupenky', type: 'select', required: true, group: 'event', options: ['Standard', 'Student', 'VIP'] },
  { key: 'tshirt_size', label: 'Velikost trička', type: 'select', required: true, group: 'logistics', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
  { key: 'diet', label: 'Strava', type: 'select', required: true, group: 'logistics', options: ['Bez omezení', 'Vegetarián', 'Vegan', 'Bezlepková'] },
  { key: 'allergies', label: 'Alergie a zdravotní omezení', type: 'textarea', required: false, group: 'logistics', max: 500, sensitive: true },
  { key: 'accommodation', label: 'Ubytování', type: 'bool', group: 'logistics', formLabel: 'Mám zájem o ubytování' },
  { key: 'transport', label: 'Doprava', type: 'select', required: true, group: 'logistics', options: ['Auto', 'Vlak', 'Autobus', 'Jiné'] },
  { key: 'emergency_name', label: 'Nouzový kontakt – jméno', type: 'text', required: true, group: 'emergency', max: 120 },
  { key: 'emergency_phone', label: 'Nouzový kontakt – telefon', type: 'tel', required: true, group: 'emergency' },
  { key: 'referral', label: 'Jak ses o akci dozvěděl/a', type: 'select', required: false, group: 'other', options: ['Sociální sítě', 'Od přátel', 'Web', 'Newsletter', 'Škola / práce', 'Plakát', 'Jiné'] },
  { key: 'photo_consent', label: 'Souhlas s focením', type: 'bool', group: 'other', formLabel: 'Souhlasím s pořizováním fotografií a videa během akce' },
];

export const FIELDS = [...BASE_FIELDS];

/** Systémové sloupce (nejsou ve formuláři jako běžná pole). */
export const SYSTEM_COLUMNS = {
  created_at: { key: 'created_at', label: 'Vytvořeno', type: 'datetime', readonly: true, system: true },
  gdpr_consent: { key: 'gdpr_consent', label: 'Souhlas GDPR', type: 'bool', readonly: true, system: true },
};

/** Všechny sloupce, na které lze přidělovat oprávnění (ID je viditelné vždy). */
export const COLUMNS = [SYSTEM_COLUMNS.created_at, ...FIELDS, SYSTEM_COLUMNS.gdpr_consent];

export const COLUMN_BY_KEY = Object.fromEntries(COLUMNS.map((c) => [c.key, c]));
export const COLUMN_KEYS = COLUMNS.map((c) => c.key);

/**
 * Propíše vlastní pole z DB do živých kolekcí FIELDS, COLUMNS, COLUMN_BY_KEY a COLUMN_KEYS.
 */
export function syncCustomFields(customRows = []) {
  const customFormatted = customRows.map((r) => {
    let opts = [];
    try {
      opts = typeof r.options === 'string' ? JSON.parse(r.options || '[]') : (r.options || []);
    } catch {}
    return {
      key: r.key,
      label: r.label,
      type: r.type || 'text',
      required: !!r.required,
      group: r.group_name || r.group || 'other',
      options: Array.isArray(opts) ? opts : [],
      placeholder: r.placeholder || '',
      formLabel: r.form_label || r.label,
      sensitive: !!r.sensitive,
      isCustom: true,
    };
  });

  FIELDS.length = 0;
  FIELDS.push(...BASE_FIELDS, ...customFormatted);

  COLUMNS.length = 0;
  COLUMNS.push(SYSTEM_COLUMNS.created_at, ...FIELDS, SYSTEM_COLUMNS.gdpr_consent);

  for (const k of Object.keys(COLUMN_BY_KEY)) delete COLUMN_BY_KEY[k];
  for (const c of COLUMNS) COLUMN_BY_KEY[c.key] = c;

  COLUMN_KEYS.length = 0;
  COLUMN_KEYS.push(...COLUMNS.map((c) => c.key));
}

