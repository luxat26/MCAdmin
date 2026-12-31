// ==========================================================================
//  MCAdmin Core: Univerzální řazení tabulek kliknutím na hlavičku sloupce
//  Delegovaný listener pro `table.win-table` – funguje i pro dynamicky
//  vykreslené tabulky. Řazení je jen v paměti (nepamatuje se po zavření okna).
//  Výjimky: `data-no-sort` na <table> (např. serverově řazené Registrace)
//  nebo na <th>; sloupce "Akce", prázdné hlavičky a hlavičky s inputem.
// ==========================================================================

const collator = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
const CS_DATE_RE = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\D+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/;
const NUMBER_RE = /^[-+]?(?:\d+|\d{1,3}(?:\s\d{3})+)(?:[.,]\d+)?$/; // also Czech thousands „1 200“ (\s covers nbsp)

/**
 * Converts raw cell text to a comparable number (plain number or date timestamp), or null when it is text.
 * Leading `#` (ID labels) is ignored.
 */
export function parseSortableNumber(raw) {
  const text = String(raw ?? '').trim().replace(/^#/, '');
  if (!text) return null;
  if (NUMBER_RE.test(text)) return Number(text.replace(/\s/g, '').replace(',', '.'));
  const cs = CS_DATE_RE.exec(text);
  if (cs) return Date.UTC(+cs[3], +cs[2] - 1, +cs[1], +(cs[4] || 0), +(cs[5] || 0), +(cs[6] || 0));
  if (ISO_DATE_RE.test(text)) {
    const ts = Date.parse(text.replace(' ', 'T'));
    return Number.isNaN(ts) ? null : ts;
  }
  return null;
}

/**
 * Sorts an array of raw strings' indexes. Column is numeric only when every non-empty value is numeric/date;
 * empty values always stay at the end regardless of direction. Returns new array of original indexes.
 */
export function sortIndexes(values, dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  const texts = values.map((v) => String(v ?? '').trim()).map((t) => (/^[—–-]$/.test(t) ? '' : t));
  const nums = texts.map(parseSortableNumber);
  const numeric = texts.every((t, i) => !t || nums[i] !== null);
  return texts
    .map((_, i) => i)
    .sort((a, b) => {
      const aEmpty = !texts[a];
      const bEmpty = !texts[b];
      if (aEmpty || bEmpty) return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1;
      const cmp = numeric ? nums[a] - nums[b] : collator.compare(texts[a], texts[b]);
      return cmp * sign;
    });
}

const sortState = new WeakMap();

function isSortableHeader(th) {
  if (th.hasAttribute('data-no-sort') || th.querySelector('input, select, button')) return false;
  const label = th.textContent.replace(/[▲▼]/g, '').trim();
  return Boolean(label) && !/^akce\b/i.test(label);
}

function applySort(table, colIndex, dir) {
  const state = sortState.get(table);
  state?.observer.disconnect();
  for (const tbody of table.tBodies) {
    const rows = [...tbody.rows];
    // Zástupné řádky ("Žádná data", detailní řádky) mají colspan – řazení by rozbilo jejich smysl.
    if (rows.length < 2 || rows.some((r) => r.cells.length <= colIndex || [...r.cells].some((c) => c.colSpan > 1))) continue;
    const order = sortIndexes(rows.map((r) => r.cells[colIndex].dataset.sortValue ?? r.cells[colIndex].textContent), dir);
    order.forEach((i) => tbody.appendChild(rows[i]));
  }
  state?.observer.observe(table, { childList: true, subtree: true });
}

function markHeader(table, th, dir) {
  table.querySelectorAll('thead th .sort-ind').forEach((el) => el.remove());
  const ind = document.createElement('span');
  ind.className = 'sort-ind';
  ind.textContent = dir === 'asc' ? ' ▲' : ' ▼';
  th.appendChild(ind);
}

function onHeaderClick(event) {
  const th = event.target.closest?.('table.win-table thead th');
  const table = th?.closest('table');
  if (!th || !table || table.hasAttribute('data-no-sort') || !isSortableHeader(th)) return;

  const prev = sortState.get(table);
  const colIndex = th.cellIndex;
  const dir = prev && prev.colIndex === colIndex && prev.dir === 'asc' ? 'desc' : 'asc';
  prev?.observer.disconnect();
  const observer = new MutationObserver(() => {
    const cur = sortState.get(table);
    if (cur) applySort(table, cur.colIndex, cur.dir);
  });
  sortState.set(table, { colIndex, dir, observer });
  applySort(table, colIndex, dir);
  markHeader(table, th, dir);
}

/** Installs the global delegated header click listener (idempotent). */
function installTableSorting() {
  if (typeof document === 'undefined' || document.documentElement.dataset.tableSortInstalled) return;
  document.documentElement.dataset.tableSortInstalled = '1';
  document.addEventListener('click', onHeaderClick);
}

installTableSorting();
