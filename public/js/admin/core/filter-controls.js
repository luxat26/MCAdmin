import { escapeHtml } from './api.js';
import { formatDateCz, mountMultiRangeSlider } from './multi-range-slider.js';

const TEXT_MODE_LABELS = {
  contains: 'Obsahuje',
  not_contains: 'Neobsahuje',
  starts_with: 'Začíná na',
  not_empty: 'Je vyplněno',
  empty: 'Je prázdné',
};

const VALID_TEXT_MODES = new Set(Object.keys(TEXT_MODE_LABELS));

/**
 * Resolves the client-side filter kind for a column using server _meta first,
 * falling back to column metadata.
 * @param {string} key
 * @param {object | null | undefined} colMeta
 * @param {object | null | undefined} filterMeta
 * @returns {'date_range' | 'number_range' | 'categorical' | 'text'}
 */
export function getClientFilterKind(key, colMeta, filterMeta) {
  if (filterMeta?.kind && ['date_range', 'number_range', 'categorical', 'text'].includes(filterMeta.kind)) {
    return filterMeta.kind;
  }
  if (colMeta?.type === 'datetime' || colMeta?.type === 'date' || key === 'created_at' || key === 'birth_date') return 'date_range';
  if (colMeta?.type === 'number' || key === 'total_price') return 'number_range';
  if (colMeta?.type === 'bool' || colMeta?.type === 'select' || (Array.isArray(colMeta?.options) && colMeta.options.length > 0)) {
    return 'categorical';
  }
  return 'text';
}

function normalizeFilterObject(key, v) {
  if (Array.isArray(v)) {
    const vals = v.map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!vals.length) return null;
    return { values: vals, text: '', ...(key === '_email_history' || key === '_live_mail_history' ? { mode: 'not_sent' } : {}) };
  }
  if (!v || typeof v !== 'object') return null;

  const vals = Array.isArray(v.values) ? v.values.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
  const txt = String(v.text ?? (v.op === 'contains' ? v.value : '') ?? '').trim();

  let ranges = Array.isArray(v.ranges)
    ? v.ranges
        .filter((seg) => seg && typeof seg === 'object' && (seg.from !== undefined || seg.to !== undefined))
        .map((seg) => ({ from: seg.from ?? seg.to, to: seg.to ?? seg.from }))
    : [];

  if (ranges.length === 0 && v.op === 'between' && (v.from || v.to)) {
    ranges = [{ from: v.from || v.to, to: v.to || v.from }];
  }

  const includeEmpty = Boolean(v.includeEmpty);
  const rangeMode = v.rangeMode === 'age' ? 'age' : (v.rangeMode === 'date' ? 'date' : undefined);

  let mode;
  if (key === '_email_history' || key === '_live_mail_history') {
    mode = v.mode === 'sent' ? 'sent' : 'not_sent';
  } else if (VALID_TEXT_MODES.has(v.mode)) {
    mode = v.mode;
  } else if (v.op === 'empty' && v.value) {
    mode = 'empty';
  } else {
    mode = undefined;
  }

  const isActive =
    vals.length > 0 ||
    txt !== '' ||
    ranges.length > 0 ||
    includeEmpty ||
    mode === 'empty' ||
    mode === 'not_empty';

  if (!isActive) return null;

  const out = {};
  if (vals.length > 0) out.values = vals;
  if (txt !== '') out.text = txt;
  if (ranges.length > 0) out.ranges = ranges;
  if (rangeMode) out.rangeMode = rangeMode;
  if (includeEmpty) out.includeEmpty = true;
  if (mode) out.mode = mode;

  // Keep consistent shape for virtual filters
  if (key === '_email_history' || key === '_live_mail_history') {
    out.values = vals;
    out.text = '';
    out.mode = mode;
  } else if (key === '_payment_color') {
    out.values = vals;
    out.text = '';
  }

  return out;
}

/**
 * Normalizes raw/saved filter objects while enforcing column permissions.
 * @param {Record<string, unknown>} rawFilters
 * @param {(key: string) => boolean} [isPermittedFn]
 * @returns {Record<string, object>}
 */
export function normalizeClientFiltersState(rawFilters, isPermittedFn = () => true) {
  const out = {};
  if (!rawFilters || typeof rawFilters !== 'object') return out;

  for (const [k, v] of Object.entries(rawFilters)) {
    if (!isPermittedFn(k) || !v) continue;
    const normalized = normalizeFilterObject(k, v);
    if (normalized) out[k] = normalized;
  }
  return out;
}

/**
 * Serializes only active column filters for API requests and saved views.
 * @param {Record<string, unknown>} filtersSource
 * @param {(key: string) => boolean} [isPermittedFn]
 * @returns {Record<string, object>}
 */
export function buildActiveFiltersPayload(filtersSource, isPermittedFn = () => true) {
  return normalizeClientFiltersState(filtersSource, isPermittedFn);
}

/**
 * Formats a concise Czech summary label for a column filter badge / bar.
 * @param {string} key
 * @param {object | null | undefined} f
 * @param {{
 *   colMeta?: object,
 *   filterMeta?: object,
 *   paymentColorLabels?: Record<string, string>,
 *   formatEmailTargetLabel?: (val: string) => string
 * }} [options={}]
 * @returns {string}
 */
export function formatClientFilterSummary(key, f, options = {}) {
  if (!f || typeof f !== 'object') return '';

  const parts = [];
  const kind = getClientFilterKind(key, options.colMeta, options.filterMeta);
  const unit = options.filterMeta?.unit ?? (key === 'total_price' ? 'Kč' : '');

  if (Array.isArray(f.ranges) && f.ranges.length > 0) {
    const looksLikeIsoDate = /^\d{4}-\d{1,2}-\d{1,2}/.test(String(f.ranges[0]?.from ?? f.ranges[0]?.to ?? ''));
    if (f.rangeMode === 'age') {
      const segs = f.ranges.map((s) => `${s.from}–${s.to} let`);
      parts.push(`Věk: ${segs.join(' | ')}`);
    } else if (kind === 'date_range' || looksLikeIsoDate) {
      const segs = f.ranges.map((s) => `${formatDateCz(String(s.from))}–${formatDateCz(String(s.to))}`);
      parts.push(segs.join(' | '));
    } else {
      const segs = f.ranges.map((s) => `${s.from}–${s.to}${unit ? ` ${unit}` : ''}`);
      parts.push(segs.join(' | '));
    }
  }

  if (Array.isArray(f.values) && f.values.length > 0) {
    let mapped = f.values;
    if (key === '_payment_color' && options.paymentColorLabels) {
      mapped = f.values.map((v) => options.paymentColorLabels[v] || v);
    } else if (key === '_email_history' && typeof options.formatEmailTargetLabel === 'function') {
      mapped = f.values.map(options.formatEmailTargetLabel);
    } else if (key === '_live_mail_history' && typeof options.formatLiveMailTargetLabel === 'function') {
      mapped = f.values.map(options.formatLiveMailTargetLabel);
    }
    const prefix = key === '_email_history' || key === '_live_mail_history'
      ? (f.mode === 'sent' ? 'Už dostali: ' : 'Ještě nedostali: ')
      : '';
    if (mapped.length <= 2) parts.push(`${prefix}${mapped.join(', ')}`);
    else parts.push(`${prefix}${mapped.slice(0, 2).join(', ')} (+${mapped.length - 2})`);
  }

  if (f.includeEmpty) {
    parts.push(parts.length === 0 ? 'Jen prázdné' : '+ prázdné');
  }

  if (key !== '_email_history' && key !== '_live_mail_history') {
    if (f.mode === 'empty') {
      parts.push('Je prázdné');
    } else if (f.mode === 'not_empty') {
      parts.push('Je vyplněno');
    } else if (f.text && String(f.text).trim() !== '') {
      const txt = String(f.text).trim();
      if (f.mode === 'not_contains') parts.push(`Neobsahuje „${txt}“`);
      else if (f.mode === 'starts_with') parts.push(`Začíná na „${txt}“`);
      else parts.push(`„${txt}“`);
    }
  }

  return parts.join(' & ');
}

/**
 * Renders the expanded filter body HTML for a single column inside the Columns & Filters modal.
 * @param {{
 *   key: string,
 *   colMeta?: object,
 *   filterMeta?: object,
 *   distinctList?: Array<{ value: string, count: number }>,
 *   curFilter?: object
 * }} params
 * @returns {string}
 */
export function renderExpandedColumnFilterPanel({ key, colMeta, filterMeta, distinctList = [], curFilter = {} } = {}) {
  const kind = getClientFilterKind(key, colMeta, filterMeta);
  const safeKey = escapeHtml(key);

  if (kind === 'date_range' || kind === 'number_range') {
    const showAgeToggle = Boolean(filterMeta?.supportsAgeMode || key === 'birth_date');
    const isAge = curFilter.rangeMode === 'age';
    return `
      <div style="margin-top: 6px; padding: 6px; background: var(--w98-gray); border-top: 1px dashed #808080;">
        ${showAgeToggle ? `
          <div class="win-range-mode-toggle" style="margin-bottom: 6px;">
            <button type="button" class="win-btn${isAge ? ' active' : ''}" data-col-key="${safeKey}" onclick="onToggleDraftRangeMode(this.dataset.colKey, 'age')">🎂 Věk (roky)</button>
            <button type="button" class="win-btn${!isAge ? ' active' : ''}" data-col-key="${safeKey}" onclick="onToggleDraftRangeMode(this.dataset.colKey, 'date')">📅 Datum narození</button>
          </div>
        ` : ''}
        <div class="win-multi-range-host" data-range-col="${safeKey}"></div>
      </div>
    `;
  }

  if (kind === 'text') {
    const mode = VALID_TEXT_MODES.has(curFilter.mode) ? curFilter.mode : 'contains';
    const hideInput = mode === 'empty' || mode === 'not_empty';
    const chips = Array.isArray(filterMeta?.chips) ? filterMeta.chips : [];
    const selectedSet = new Set(curFilter.values || []);

    return `
      <div style="margin-top: 6px; padding: 6px; background: var(--w98-gray); border-top: 1px dashed #808080;">
        <div style="display: flex; gap: 4px; align-items: center; flex-wrap: wrap;">
          <select class="win-select" data-col-key="${safeKey}" style="font-size: 11px;" onchange="onDraftColTextModeChange(this.dataset.colKey, this.value)">
            ${Object.entries(TEXT_MODE_LABELS).map(([mKey, mLabel]) => (
              `<option value="${mKey}" ${mode === mKey ? 'selected' : ''}>${escapeHtml(mLabel)}</option>`
            )).join('')}
          </select>
          <input type="text" class="win-input" id="colFilterText_${safeKey}" data-col-key="${safeKey}" placeholder="Hledat (více hodnot čárkou)..." value="${escapeHtml(curFilter.text || '')}" ${hideInput ? 'disabled style="display:none; flex: 1; font-size: 11px;"' : 'style="flex: 1; min-width: 140px; font-size: 11px;"'} oninput="onDraftColTextChange(this.dataset.colKey, this.value)">
          <button type="button" class="win-btn" data-col-key="${safeKey}" style="padding: 1px 6px; font-size: 10px;" onclick="clearDraftColFilter(this.dataset.colKey)">🧹 Vymazat</button>
        </div>
        ${chips.length > 0 ? `
          <div class="win-filter-chips-wrap">
            ${chips.map((chip) => {
              const isAct = selectedSet.has(chip.value);
              return `<button type="button" class="win-filter-chip${isAct ? ' active' : ''}" data-filter-col="${safeKey}" data-filter-val="${escapeHtml(chip.value)}" onclick="onToggleDraftChipValue(this.dataset.filterCol, this.dataset.filterVal)">${escapeHtml(chip.value)} <span>(${chip.count})</span></button>`;
            }).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  // Categorical (select / bool)
  const selectedSet = new Set(curFilter.values || []);
  const searchNeedle = String(curFilter.searchBox || '').toLowerCase().trim();
  const filteredDistinct = searchNeedle
    ? distinctList.filter((item) => item.value.toLowerCase().includes(searchNeedle))
    : distinctList;
  const emptyCount = Number(filterMeta?.emptyCount) || 0;

  return `
    <div style="margin-top: 6px; padding: 6px; background: var(--w98-gray); border-top: 1px dashed #808080;">
      <div style="display: flex; gap: 4px; align-items: center; margin-bottom: 6px;">
        ${distinctList.length > 8 ? `
          <input type="text" class="win-input" id="colFilterText_${safeKey}" data-col-key="${safeKey}" placeholder="Filtrovat možnosti..." value="${escapeHtml(curFilter.searchBox || '')}" oninput="onDraftColTextChange(this.dataset.colKey, this.value)" style="flex: 1; font-size: 11px;">
        ` : ''}
        <button type="button" class="win-btn" data-col-key="${safeKey}" style="padding: 1px 6px; font-size: 10px;" onclick="selectAllDraftColValues(this.dataset.colKey)">Vše</button>
        <button type="button" class="win-btn" data-col-key="${safeKey}" style="padding: 1px 6px; font-size: 10px;" onclick="clearDraftColFilter(this.dataset.colKey)">Žádné</button>
      </div>
      ${(distinctList.length > 0 || emptyCount > 0) ? `
        <div class="border-sunken" id="colValuesList_${safeKey}" style="background: #fff; max-height: 150px; overflow-y: auto; padding: 4px 6px; display: grid; grid-template-columns: repeat(auto-fill, minmax(155px, 1fr)); gap: 3px;">
          ${emptyCount > 0 ? `
            <label class="win-checkbox-label" style="font-size: 11px;">
              <input type="checkbox" class="win-checkbox" data-col-key="${safeKey}" ${curFilter.includeEmpty ? 'checked' : ''} onchange="onToggleDraftColEmpty(this.dataset.colKey, this.checked)">
              <span>(Prázdné) <span style="color:#666; font-size:10px;">(${emptyCount})</span></span>
            </label>
          ` : ''}
          ${filteredDistinct.map((item) => {
            const isValChecked = selectedSet.has(item.value) ? 'checked' : '';
            return `
              <label class="win-checkbox-label win-checkbox-label--truncate" style="font-size: 11px;" title="${escapeHtml(item.value)} (${item.count}×)">
                <input type="checkbox" class="win-checkbox" ${isValChecked} data-filter-col="${safeKey}" data-filter-val="${escapeHtml(item.value)}" onchange="onToggleDraftColValue(this.dataset.filterCol, this.dataset.filterVal, this.checked)">
                <span class="win-checkbox-text">${escapeHtml(item.value)}</span>
                <span class="win-checkbox-count">(${item.count})</span>
              </label>
            `;
          }).join('')}
        </div>
      ` : '<div style="font-size: 10px; color: #555;">Žádné hodnoty.</div>'}
    </div>
  `;
}

/**
 * Hydrates all .win-multi-range-host elements inside containerEl by mounting
 * interactive multi-range sliders bound to draftColumnFilters and columnFilterMeta.
 * @param {HTMLElement | null} containerEl
 * @param {{
 *   draftColumnFilters: Record<string, object>,
 *   columnFilterMeta: Record<string, object>,
 *   onRangeChange: (key: string, patch: { ranges: Array<object>, includeEmpty: boolean }) => void
 * }} context
 */
export function hydrateExpandedRangeSliders(containerEl, context = {}) {
  if (!containerEl) return;
  const hosts = containerEl.querySelectorAll('.win-multi-range-host[data-range-col]');
  for (const host of hosts) {
    const key = host.dataset.rangeCol;
    if (!key) continue;
    const fMeta = context.columnFilterMeta?.[key] || {};
    const cur = context.draftColumnFilters?.[key] || {};
    const kind = fMeta.kind || (key === 'total_price' ? 'number_range' : 'date_range');

    let sliderCfg;
    if (kind === 'date_range' && cur.rangeMode === 'age') {
      sliderCfg = {
        mode: 'age',
        min: fMeta.minAge ?? null,
        max: fMeta.maxAge ?? null,
        step: 1,
        unit: 'let',
        emptyCount: fMeta.emptyCount || 0,
        ranges: Array.isArray(cur.ranges) ? cur.ranges : [],
        includeEmpty: Boolean(cur.includeEmpty),
        onChange: (patch) => context.onRangeChange?.(key, patch),
      };
    } else if (kind === 'date_range') {
      sliderCfg = {
        mode: 'date',
        min: fMeta.minDate ?? null,
        max: fMeta.maxDate ?? null,
        step: 1,
        unit: '',
        emptyCount: fMeta.emptyCount || 0,
        ranges: Array.isArray(cur.ranges) ? cur.ranges : [],
        includeEmpty: Boolean(cur.includeEmpty),
        onChange: (patch) => context.onRangeChange?.(key, patch),
      };
    } else {
      sliderCfg = {
        mode: 'number',
        min: fMeta.minNum ?? null,
        max: fMeta.maxNum ?? null,
        step: fMeta.step || 1,
        unit: fMeta.unit || '',
        emptyCount: fMeta.emptyCount || 0,
        ranges: Array.isArray(cur.ranges) ? cur.ranges : [],
        includeEmpty: Boolean(cur.includeEmpty),
        onChange: (patch) => context.onRangeChange?.(key, patch),
      };
    }

    mountMultiRangeSlider(host, sliderCfg);
  }
}
