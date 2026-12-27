// =============================================================================
//  Win98 Admin Module: šířka tiskových tabulek Tiskárny (#409)
//  Rozhodne, co se na A4 vejde na jeden řádek, co se zalomí mezi slovy a co i uvnitř slova.
// =============================================================================

/**
 * Šířka A4 bez okrajů v CSS px. Širší tabulku prohlížeč zmenší (Chromium nejvýš 1,5×, dál už ořezává);
 * `wide` = menší písmo, které snese jen mírné zmenšení. Rezerva je na zaokrouhlení.
 */
const PAGE_WIDTH = { portrait: 703, landscape: 1032 };
const NORMAL = { font: 14, padding: 14, shrink: 1.45 };
const WIDE = { font: 11, padding: 10, shrink: 1.15 };
/** Delší text se zalomí vždy, kratší jen v tabulce, která by se jinak nevešla. */
const LINE_WIDTH = 280;
const MIN_LINE_WIDTH = 120;
/** V zalamované tabulce se delší slovo (e-mail, odkaz) smí rozdělit; užší sloupce už neunesou ani běžné okraje buněk. */
const MAX_WORD_WIDTH = 110;
const DENSE_WIDTH = 24;
export const SIGNATURE_WIDTH = 120;

let canvasContext;
function textWidth(value, font, bold) {
  canvasContext ??= globalThis.document?.createElement?.('canvas')?.getContext?.('2d') || null;
  if (!canvasContext) return value.length * font * 0.56;
  canvasContext.font = `${bold ? 'bold ' : ''}${font}px Arial, sans-serif`;
  return canvasContext.measureText(value).width;
}

const line = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');

/** Nejširší část textu, uvnitř které prohlížeč řádek nezalomí. */
function wordWidth(value, font, bold) {
  let widest = 0;
  for (const word of line(value).split(/ |(?<=-)/)) widest = Math.max(widest, textWidth(word, font, bold));
  return widest;
}

/** Největší šířka, na kterou stačí zkrátit nejširší sloupce, aby se všechny vešly do `limit`. */
function fitWidth(widths, limit) {
  const sorted = [...widths].sort((a, b) => a - b);
  let left = limit;
  for (let i = 0; i < sorted.length; i += 1) {
    const share = left / (sorted.length - i);
    if (sorted[i] > share) return Math.floor(share);
    left -= sorted[i];
  }
  return Infinity;
}

/**
 * Šířky sloupců, když se text láme: slova zůstanou celá (nejvýš do `cap`) a zbytek místa dostanou
 * sloupce s nejdelšími texty, aby řádky tabulky byly co nejnižší.
 */
function wrapWidths(words, lines, cap, limit) {
  const base = words.map((w) => Math.min(w, cap));
  for (let height = 2; height < 500; height *= 1.15) {
    const widths = base.map((w, i) => Math.max(w, Math.min(lines[i], (lines[i] / height) * 1.1)));
    if (widths.reduce((sum, w) => sum + w, 0) <= limit) return widths;
  }
  return base;
}

/**
 * Rozvržení tabulky pro tisk.
 * @param {Array<{ label: string, values?: Array<string>, min?: number }>} columns
 * @param {'portrait'|'landscape'} [orientation]
 * @returns {{ classes: string, style: string, th: (label: string, index: number) => string, td: (value: string) => string }}
 *   třídy a styl tabulky; `th`/`td` vrátí atributy buňky (šířka sloupce, zalomení kdekoli)
 */
export function printLayout(columns, orientation = 'portrait') {
  const lineWidth = (value, font) => textWidth(line(value), font);
  const measureColumns = ({ font, padding }, measure) => columns.map(({ label, values = [], min = 0 }) => {
    let widest = Math.max(min, wordWidth(label, font, true) + padding);
    for (const value of values) widest = Math.max(widest, measure(value, font) + padding);
    return widest;
  });
  const limitOf = ({ shrink }) => PAGE_WIDTH[orientation] * shrink;

  let size = NORMAL;
  let classes = ' print-fit';
  let cellWidth = lineWidth;
  let minWidths = null;
  let cap = Math.min(LINE_WIDTH, fitWidth(measureColumns(size, lineWidth).map((w) => Math.min(w, LINE_WIDTH)), limitOf(size)));
  if (cap < LINE_WIDTH) {
    size = WIDE;
    classes = ' print-wide print-fit';
    const lines = measureColumns(size, lineWidth);
    cap = Math.min(LINE_WIDTH, fitWidth(lines, limitOf(size)));
    if (cap < MIN_LINE_WIDTH) {
      const words = measureColumns(size, wordWidth);
      cap = Math.min(MAX_WORD_WIDTH, fitWidth(words, limitOf(size)));
      classes = cap < DENSE_WIDTH ? ' print-wide print-dense' : ' print-wide';
      cellWidth = wordWidth;
      minWidths = wrapWidths(words, lines, cap, limitOf(size));
    }
  }
  const long = (width) => (width + size.padding > cap ? ' class="print-long"' : '');
  return {
    classes,
    style: ` style="--print-cap: ${cap}px"`,
    th: (label, index) => long(wordWidth(label, size.font, true)) + (minWidths ? ` style="--print-col: ${Math.floor(minWidths[index])}px"` : ''),
    td: (value) => long(cellWidth(value, size.font)),
  };
}
