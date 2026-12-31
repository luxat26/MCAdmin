// ==========================================================================
//  Možnosti výběru z číselníků ve veřejném formuláři (epic #102, PR3).
//  Server posílá `optionsMeta` (popisek, kapacita, obsazenost) jen když je
//  pole napojené na číselník a zapnutý přepínač catalogs_live.
// ==========================================================================

/** Kolik volných míst už zobrazujeme jako upozornění. */
const FEW_PLACES_LEFT = 5;

export const SELECT_PLACEHOLDER = '<option value="" disabled selected>Vyberte možnost…</option>';

const leftText = (left) => `zbývá ${left} ${left === 1 ? 'místo' : left > 0 && left < 5 ? 'místa' : 'míst'}`;
const isFewLeft = (m) => m.left !== null && m.left !== undefined && m.left <= FEW_PLACES_LEFT;

/**
 * Štítek vizitky workshopu: „PLNO“, při posledních místech jejich počet (#388).
 * @param {{ full?: boolean, left?: number|null }} m
 * @returns {string}
 */
export function placesBadgeHtml(m) {
  if (m.full) return '<span class="ws-badge is-full">PLNO</span>';
  return isFewLeft(m) ? `<span class="ws-badge">${leftText(Number(m.left))}</span>` : '';
}

/**
 * Text možnosti: plný termín „– PLNO“, při posledních místech jejich počet.
 * @param {{ label: string, full?: boolean, left?: number|null }} m
 */
export function catalogOptionText(m) {
  if (m.full) return `${m.label} – PLNO`;
  return isFewLeft(m) ? `${m.label} (${leftText(m.left)})` : m.label;
}

/**
 * HTML možností výběrového pole: z číselníku (plné zašedlé nebo skryté), jinak ruční seznam.
 * @param {{ options?: string[], optionsMeta?: object[], fullMode?: string }} f
 * @param {(v: unknown) => string} escapeHtml
 */
export function selectOptionsHtml(f, escapeHtml) {
  if (!Array.isArray(f.optionsMeta)) {
    return (f.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
  }
  return f.optionsMeta
    .filter((m) => !(m.full && f.fullMode === 'hide'))
    .map((m) => `<option value="${escapeHtml(m.value)}"${m.full ? ' disabled' : ''}>${escapeHtml(catalogOptionText(m))}</option>`)
    .join('');
}

/**
 * Puts the present catalog offer into the selects of an open form (#384). An answer still offered stays,
 * one that is full or gone is cleared.
 * @param {HTMLFormElement} form
 * @param {object[]} fields fields of the open form, their options are updated
 * @param {object[]} freshFields the same fields as the server offers them now
 * @param {(v: unknown) => string} escapeHtml
 * @returns {string[]} keys of the cleared answers
 */
export function refreshSelectOptions(form, fields, freshFields, escapeHtml) {
  const cleared = [];
  for (const field of fields) {
    const fresh = freshFields.find((f) => f.key === field.key);
    const el = form.elements[field.key];
    if (el?.tagName !== 'SELECT' || !Array.isArray(fresh?.optionsMeta)) continue;
    const { value } = el;
    const oldId = field.optionsMeta?.find((m) => m.value === value)?.id;
    const { options, optionAliases, optionsMeta, fullMode } = fresh;
    Object.assign(field, { options, optionAliases, optionsMeta, fullMode });
    el.innerHTML = SELECT_PLACEHOLDER + selectOptionsHtml(field, escapeHtml);
    // A renamed option keeps its id, the server accepts the old name as well (#387).
    const present = value && (optionsMeta.find((m) => m.value === value) || (oldId !== undefined && optionsMeta.find((m) => m.id === oldId)));
    const isOffered = !!present && !present.full;
    el.value = isOffered ? present.value : '';
    if (value && !isOffered && !el.disabled) cleared.push(field.key); // a disabled select is filled in by a rule
  }
  return cleared;
}
