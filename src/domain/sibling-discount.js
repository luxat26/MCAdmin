// =============================================================================
//  Layer 0 Domain: sourozenecká sleva (issue #200 / produkční ticket #19)
//  Účastník zaškrtne slevu a zadá jméno + příjmení sourozence, který už je
//  přihlášený ve stejném ročníku. Výši slevy určuje pravidlo formuláře.
// =============================================================================

import { fold } from '../validate.js';

export const SIBLING_FIELD = 'sibling_discount';
export const SIBLING_NAME_FIELDS = ['sibling_first_name', 'sibling_last_name'];

const normName = (s) => fold(s).trim().replace(/\s+/g, ' ');
const fullName = (first, last) => `${String(first ?? '').trim()} ${String(last ?? '').trim()}`.trim();

function matchesName(row, first, last) {
  return normName(row?.first_name) === normName(first) && normName(row?.last_name) === normName(last);
}

/** Slova celého jména bez ohledu na pořadí, diakritiku, velikost písmen a mezery („Novák Jan“ = „jan novak“). */
const nameKey = (first, last) => normName(fullName(first, last)).split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');

/**
 * Ověří odkaz na sourozence při veřejné registraci (volat v tx() před zápisem).
 * Vlastní jméno projde jen jako jmenovec s jiným datem narození (#378); chybí-li některé z dat, odmítne se.
 * @param {Record<string, string>} data validovaná data nové registrace
 * @param {Array<{ first_name?: string, last_name?: string, birth_date?: string }>} formRows registrace téhož ročníku
 * @param {{ namesEnabled?: boolean }} [opts] má účastník ve formuláři pole pro jméno sourozence?
 * @returns {Record<string, string>} chyby u polí (prázdné = v pořádku nebo bez slevy)
 */
export function checkSiblingReference(data, formRows, { namesEnabled = true } = {}) {
  if (data?.[SIBLING_FIELD] !== 'Ano') return {};
  if (!namesEnabled) {
    return { [SIBLING_FIELD]: 'Sourozeneckou slevu teď nelze uplatnit (ve formuláři chybí jméno sourozence). Odškrtněte ji prosím.' };
  }
  const first = String(data.sibling_first_name ?? '').trim();
  const last = String(data.sibling_last_name ?? '').trim();
  const errors = {};
  if (!first) errors.sibling_first_name = 'Vyplňte jméno sourozence.';
  if (!last) errors.sibling_last_name = 'Vyplňte příjmení sourozence.';
  if (Object.keys(errors).length) return errors;
  const matches = (formRows || []).filter((r) => matchesName(r, first, last));
  if (nameKey(first, last) === nameKey(data.first_name, data.last_name)) {
    // Stejná odpověď, ať je jméno přihlášené nebo ne: neprozradí cizí přihlášku ani datum narození.
    const hasNamesake = matches.some((r) => r.birth_date && data.birth_date && r.birth_date !== data.birth_date);
    return hasNamesake ? {} : { sibling_first_name: 'Jako sourozence nelze uvést sebe. Zadejte jméno sourozence, nebo slevu odškrtněte.' };
  }
  if (!matches.length) {
    errors.sibling_last_name = `Sourozence „${fullName(first, last)}“ jsme mezi přihlášenými v tomto ročníku nenašli. `
      + 'Zkontrolujte jméno, nebo slevu odškrtněte – první přihlášený sourozenec slevu nemá.';
  }
  return errors;
}

/**
 * Upozornění pro admin (sleva zůstává, jen ruční kontrola).
 * @param {object} rec registrace se slevou
 * @param {Array<object>} formRows všechny registrace téhož ročníku
 * @param {{ showNames?: boolean }} [opts] smí uživatel vidět jména (ADR-003)? Jinak obecný text.
 * @returns {string} prázdný řetězec = bez upozornění
 */
export function siblingWarning(rec, formRows, { showNames = false } = {}) {
  if (rec?.[SIBLING_FIELD] !== 'Ano') return '';
  const first = String(rec.sibling_first_name ?? '').trim();
  const last = String(rec.sibling_last_name ?? '').trim();
  if (!first || !last) return 'Chybí jméno nebo příjmení sourozence – zkontrolujte slevu ručně.';
  const ref = (formRows || []).find((r) => Number(r.id) !== Number(rec.id) && matchesName(r, first, last));
  if (!ref) {
    const who = showNames ? `Sourozenec „${fullName(first, last)}“` : 'Odkazovaný sourozenec';
    return `${who} už v tomto ročníku není (smazán nebo přejmenován) – sleva zůstává, zkontrolujte ručně.`;
  }
  if (normName(ref.last_name) !== normName(rec.last_name)) {
    const who = showNames ? ` „${fullName(ref.first_name, ref.last_name)}“` : '';
    return `Jiné příjmení než sourozenec${who} – zkontrolujte ručně.`;
  }
  return '';
}
