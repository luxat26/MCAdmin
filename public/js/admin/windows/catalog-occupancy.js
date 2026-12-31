// =============================================================================
//  Win98 Admin Module: sloupec „Obsazeno“ v okně Číselníky (epic #102, PR3/PR5)
//  Termíny workshopů a Pokoje ukazují přihlášené / kapacitu (lůžka), Trička objednané / sklad.
//  Počítá se za formulář vybraný v adminu (kapacita platí za formulář).
// =============================================================================

import { escapeHtml } from '../core/index.js';

export const OCCUPANCY_COLUMNS = {
  workshop_terms: { label: 'Obsazeno', limitKey: 'capacity', fullText: 'PLNO' },
  tshirts: { label: 'Objednáno', limitKey: 'stock', fullText: 'VYPRODÁNO' },
  rooms_accommodation: { label: 'Obsazeno', limitKey: 'beds', fullText: 'PLNO' }
};

/** Konfigurace počítaného sloupce pro tabulku, nebo null. */
export function occupancyConfig(detail) {
  return (detail && OCCUPANCY_COLUMNS[detail.slug]) || null;
}

/**
 * Buňka „12/30“ s ukazatelem; prázdný nebo nečíselný limit = bez omezení (jen počet).
 * @param {number} taken
 * @param {number|null|''} limit
 * @param {string} [fullText]
 */
export function formatOccupancyCell(taken, limit, fullText = 'PLNO') {
  const n = Number(taken) || 0;
  if (limit === null || limit === undefined || limit === '' || !Number.isFinite(Number(limit))) return `<span title="Bez omezení">${n}</span>`;
  const cap = Number(limit);
  const full = n >= cap;
  const pct = cap > 0 ? Math.min(100, Math.round((n / cap) * 100)) : 100;
  return `<span class="catalog-meter${full ? ' full' : ''}"><i><b style="width:${pct}%"></b></i>${n}/${cap}`
    + `${full ? ` <span class="catalog-full">${escapeHtml(fullText)}</span>` : ''}</span>`;
}
