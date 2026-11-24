// ==========================================================================
//  Možnosti výběru z číselníků ve veřejném formuláři (epic #102, PR3).
//  Server posílá `optionsMeta` (popisek, kapacita, obsazenost) jen když je
//  pole napojené na číselník a zapnutý přepínač catalogs_live.
// ==========================================================================

/** Kolik volných míst už zobrazujeme jako upozornění. */
export const FEW_PLACES_LEFT = 5;

/**
 * Text možnosti: plný termín „– PLNO“, při posledních místech jejich počet.
 * @param {{ label: string, full?: boolean, left?: number|null }} m
 */
export function catalogOptionText(m) {
  if (m.full) return `${m.label} – PLNO`;
  if (m.left !== null && m.left !== undefined && m.left <= FEW_PLACES_LEFT) {
    const word = m.left === 1 ? 'místo' : m.left < 5 ? 'místa' : 'míst';
    return `${m.label} (zbývá ${m.left} ${word})`;
  }
  return m.label;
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
