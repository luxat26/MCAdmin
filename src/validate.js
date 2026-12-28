import { FIELDS, SYSTEM_COLUMNS, COLUMN_BY_KEY, buildEffectiveField, isCustomFieldHiddenInForm } from './fields.js';
import { matchOption } from './domain/form-rules.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TRUE_SET = new Set(['ano', 'a', 'yes', 'y', 'true', '1', 'x', '✓', '✔', 'pravda']);
const FALSE_SET = new Set(['ne', 'n', 'no', 'false', '0', 'nepravda']);

const pad = (n) => String(n).padStart(2, '0');

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Převede jména, příjmení a města na korektní Title Case (např. „jan novák-svoboda“ -> „Jan Novák-Svoboda“).
 */
export function capitalizeTitle(str) {
  if (!str) return '';
  const trimmed = String(str).trim().replace(/\s+/g, ' ');
  const isAllUpper = trimmed === trimmed.toUpperCase() && trimmed !== trimmed.toLowerCase();
  const base = isAllUpper ? trimmed.toLowerCase() : trimmed;
  return base.replace(/(^|[\s\-\/])(\p{L})/gu, (_, prefix, char) => prefix + char.toUpperCase());
}

/**
 * Normalizuje telefonní číslo na jednotný formát +420 123 456 789 (nebo +xxx ...).
 * Při 9 číslicích bez předvolby automaticky doplní +420.
 */
export function normalizePhone(raw, defaultCountryCode = '+420') {
  let v = String(raw || '').trim();
  if (!v) return { ok: false, error: 'Telefonní číslo je prázdné.' };

  // Odstranění běžných oddělovačů: mezer, pomlček, teček, závorek
  v = v.replace(/[\s\-\.\(\)]/g, '');
  if (v.startsWith('00')) v = '+' + v.slice(2);

  // Pokud uživatel nezadal mezinárodní předvolbu (+):
  if (!v.startsWith('+')) {
    if (/^\d{9}$/.test(v)) {
      v = defaultCountryCode + v;
    } else if (/^(420|421)\d{9}$/.test(v)) {
      v = '+' + v;
    } else if (/^\d{10,14}$/.test(v)) {
      v = '+' + v;
    } else {
      v = defaultCountryCode + v;
    }
  }

  const digits = v.replace(/\D/g, '');
  if (!/^\+\d+$/.test(v) || digits.length < 9 || digits.length > 15) {
    return { ok: false, error: 'Neplatné telefonní číslo (očekává se 9–15 číslic, např. +420 123 456 789).' };
  }

  // Formátování na standardní čitelný formát
  let formatted = v;
  if (/^\+(420|421)(\d{9})$/.test(v)) {
    const m = v.match(/^\+(420|421)(\d{3})(\d{3})(\d{3})$/);
    formatted = `+${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  } else if (/^\+1(\d{10})$/.test(v)) {
    const m = v.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
    formatted = `+1 ${m[1]} ${m[2]} ${m[3]}`;
  } else if (/^\+(44|49|48|43|33|39|34|31|32)(\d{9,10})$/.test(v)) {
    const m = v.match(/^\+(\d{2})(\d{3})(\d{3})(\d{3,4})$/);
    formatted = `+${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  } else {
    const ccMatch = v.match(/^(\+\d{1,3})(\d+)$/);
    if (ccMatch) {
      const cc = ccMatch[1];
      const rest = ccMatch[2];
      const parts = rest.match(/\d{1,3}/g) || [];
      formatted = cc + (parts.length ? ' ' + parts.join(' ') : '');
    }
  }

  return { ok: true, value: formatted };
}

/**
 * Normalizuje a validuje jednu hodnotu podle definice sloupce.
 * Používá se pro formulář, úpravy v adminu i import ze Google Sheets.
 * @returns {{ok: true, value: string} | {ok: false, error: string}}
 */
export function normalizeValue(col, raw) {
  if (typeof raw === 'object' && raw !== null) return { ok: false, error: 'Neplatná hodnota.' };
  let v = raw === null || raw === undefined ? '' : String(raw).trim();

  if (col.type === 'bool') {
    if (v === '') return { ok: true, value: 'Ne' };
    const l = v.toLowerCase();
    if (TRUE_SET.has(l)) return { ok: true, value: 'Ano' };
    if (FALSE_SET.has(l)) return { ok: true, value: 'Ne' };
    return { ok: false, error: 'Očekávám „Ano“ nebo „Ne“.' };
  }

  if (v === '') return col.required ? { ok: false, error: 'Povinné pole.' } : { ok: true, value: '' };

  switch (col.type) {
    case 'text':
    case 'textarea': {
      v = col.type === 'text' ? v.replace(/\s+/g, ' ') : v.replace(/\r\n/g, '\n');
      if (['first_name', 'last_name', 'emergency_name', 'city'].includes(col.key)) {
        v = capitalizeTitle(v);
      }
      const max = col.max ?? (col.type === 'textarea' ? 1000 : 200);
      if (v.length > max) return { ok: false, error: `Maximálně ${max} znaků.` };
      return { ok: true, value: v };
    }
    case 'email': {
      v = v.toLowerCase();
      if (!EMAIL_RE.test(v) || v.length > (col.max ?? 200)) return { ok: false, error: 'Neplatný e-mail.' };
      return { ok: true, value: v };
    }
    case 'tel': {
      const p = normalizePhone(v);
      if (!p.ok) return p;
      return { ok: true, value: p.value };
    }
    case 'zip': {
      const digits = v.replace(/\s+/g, '');
      if (!/^\d{5}$/.test(digits)) return { ok: false, error: 'PSČ musí mít 5 číslic (např. 110 00).' };
      return { ok: true, value: `${digits.slice(0, 3)} ${digits.slice(3)}` };
    }
    case 'number': {
      const normalized = v.replace(/\s+/g, '').replace(',', '.');
      if (!/^-?\d+(\.\d+)?$/.test(normalized)) {
        return { ok: false, error: 'Zadejte platné číslo.' };
      }
      return { ok: true, value: normalized };
    }
    case 'date': {
      let y, m, d, mt;
      if ((mt = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [y, m, d] = [+mt[1], +mt[2], +mt[3]];
      else if ((mt = v.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/))) [d, m, y] = [+mt[1], +mt[2], +mt[3]];
      else if ((mt = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [d, m, y] = [+mt[1], +mt[2], +mt[3]];
      else return { ok: false, error: 'Neplatné datum (použij RRRR-MM-DD nebo D.M.RRRR).' };
      if (!validDate(y, m, d)) return { ok: false, error: 'Takové datum neexistuje.' };
      const iso = `${y}-${pad(m)}-${pad(d)}`;
      const today = new Date();
      const todayIso = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
      if (y < 1900 || (col.key === 'birth_date' && iso > todayIso) || y > 2100) {
        return { ok: false, error: 'Datum mimo rozumný rozsah.' };
      }
      return { ok: true, value: iso };
    }
    case 'select': {
      const opts = Array.isArray(col.options) ? col.options : [];
      if (!opts.length) return { ok: true, value: v };
      // Starý název položky číselníku (alias, epic #102 PR4) se přeloží na aktuální.
      const hit = matchOption(opts, v, col.optionAliases);
      if (!hit) return { ok: false, error: `Povolené hodnoty: ${opts.join(', ')}.` };
      return { ok: true, value: hit };
    }
    case 'datetime':
      return { ok: true, value: v };
    default:
      return { ok: true, value: v };
  }
}

/** Je pole v daném formuláři zapnuté? (`fc` = položka fieldsConfig) */
function isFieldEnabled(field, fc) {
  if (fc?.deleted) return false;
  return fc && fc.enabled !== undefined ? !!fc.enabled : field.defaultEnabled !== false;
}

/**
 * Vstup veřejného formuláře pro vyhodnocení pravidel: jen pole zapnutá v ročníku, ve tvaru, v jakém
 * je vyhodnocuje stránka (readFormValues()). Zaškrtávátka a výběry se převedou na uložený tvar
 * (`yes` → `Ano`), ostatní zůstávají, jak je člověk napsal; PSČ, telefon apod. přeformátuje
 * a všechno ověří až validateRegistration().
 * @param {Record<string, unknown>} input
 * @param {Record<string, object>|null} [fieldsConfig=null]
 * @param {{ catalogState?: object|null, excludeKeys?: Set<string>|null }} [opts]
 * @returns {Record<string, unknown>}
 */
export function normalizeFormInput(input, fieldsConfig = null, { catalogState = null, excludeKeys = null } = {}) {
  const values = {};
  for (const f of FIELDS) {
    const fc = fieldsConfig?.[f.key];
    if (excludeKeys?.has(f.key) || !isFieldEnabled(f, fc)) continue;
    const col = buildEffectiveField(f, fc, catalogState);
    const r = col.type === 'bool' || col.type === 'select' ? normalizeValue(col, input?.[f.key]) : null;
    values[f.key] = r?.ok ? r.value : input?.[f.key];
  }
  return values;
}

/**
 * Validuje celý záznam (všechna pole formuláře).
 * Pokud je předán fieldsConfig daného formuláře, zohlední vypnutá pole a změněnou povinnost.
 * `hiddenKeys` (pole skrytá podmíněnou logikou, issue #121) se berou jako vypnutá: nejsou povinná a ukládají se prázdná.
 * `enforceRequiredBools` (veřejný formulář, #351): povinné zaškrtávátko musí být „Ano“. Admin ho nevynucuje,
 * aby šlo zapsat a upravit i účastníka, který souhlas nedal.
 * `allowedKeys` (omezený správce, #482): pole mimo seznam oprávnění se nevalidují, neblokují založení a ukládají se prázdná.
 */
export function validateRegistration(input, fieldsConfig = null, { hiddenKeys = null, catalogState = null, enforceRequiredBools = false, allowedKeys = null } = {}) {
  const data = {};
  const errors = {};
  const allowed = allowedKeys ? new Set(allowedKeys) : null;
  for (const f of FIELDS) {
    if (allowed && !allowed.has(f.key)) {
      data[f.key] = '';
      continue;
    }
    const fc = fieldsConfig && typeof fieldsConfig === 'object' ? fieldsConfig[f.key] : null;
    if (!isFieldEnabled(f, fc) || hiddenKeys?.has(f.key)) {
      // Vlastní otázka jiného ročníku zůstává prázdná, aby se sloupec dal po smazání uklidit (#196).
      data[f.key] = f.type === 'bool' && !isCustomFieldHiddenInForm(f, fc) ? 'Ne' : '';
      continue;
    }
    const effectiveCol = buildEffectiveField(f, fc, catalogState);
    const r = normalizeValue(effectiveCol, input?.[f.key]);
    if (r.ok) data[f.key] = r.value;
    else errors[f.key] = r.error;
    if (enforceRequiredBools && effectiveCol.type === 'bool' && effectiveCol.required && r.ok && r.value !== 'Ano') {
      errors[f.key] = 'Povinné pole.';
    }
  }
  return { ok: Object.keys(errors).length === 0, data, errors };
}

export { COLUMN_BY_KEY, SYSTEM_COLUMNS };

export function nowLocal(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Pro vyhledávání bez ohledu na diakritiku a velikost písmen. */
export function fold(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}
