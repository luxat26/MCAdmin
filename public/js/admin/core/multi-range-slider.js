import { escapeHtml } from './api.js';

const SEGMENT_COLORS = ['#000080', '#008080', '#800080', '#006600', '#b85c00', '#800000'];

const MS_PER_DAY = 86400000;

function roundStep(val, step = 1) {
  if (!Number.isFinite(val)) return val;
  const s = step > 0 ? step : 1;
  const snapped = Math.round(val / s) * s;
  const decimals = s < 1 ? Math.min(4, Math.max(1, Math.ceil(-Math.log10(s)))) : 0;
  return Number(snapped.toFixed(decimals));
}

/**
 * Converts an ISO date ("YYYY-MM-DD" or prefix) to a UTC day index.
 * @param {string} iso
 * @returns {number | null}
 */
export function dateToDayIndex(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const m = iso.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return Math.floor(dt.getTime() / MS_PER_DAY);
}

/**
 * Converts a UTC day index back to "YYYY-MM-DD".
 * @param {number} dayIdx
 * @returns {string}
 */
export function dayIndexToDate(dayIdx) {
  if (!Number.isFinite(dayIdx)) return '';
  const dt = new Date(Math.round(dayIdx) * MS_PER_DAY);
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Formats an ISO date ("YYYY-MM-DD") into Czech format D.M.YYYY.
 * @param {string} iso
 * @returns {string}
 */
export function formatDateCz(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (!m) return String(iso);
  return `${Number(m[3])}.${Number(m[2])}.${m[1]}`;
}

/**
 * Formats an ISO date ("YYYY-MM-DD") into short Czech format (D.M. or D.M.YYYY).
 * @param {string} iso
 * @param {boolean} [showYear=true]
 * @returns {string}
 */
export function formatDateShortCz(iso, showYear = true) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (!m) return String(iso);
  return showYear ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : `${Number(m[3])}.${Number(m[2])}.`;
}

/**
 * Normalizes, clamps, snaps to step, and sorts numeric range segments.
 * @param {Array<{ from: number, to: number }>} ranges
 * @param {number} minVal
 * @param {number} maxVal
 * @param {number} [step=1]
 * @returns {Array<{ from: number, to: number }>}
 */
export function normalizeNumericRanges(ranges, minVal, maxVal, step = 1) {
  if (!Array.isArray(ranges) || !Number.isFinite(minVal) || !Number.isFinite(maxVal)) return [];
  const lo = Math.min(minVal, maxVal);
  const hi = Math.max(minVal, maxVal);
  const s = step > 0 ? step : 1;

  const out = [];
  for (const r of ranges) {
    if (!r || typeof r !== 'object') continue;
    let a = Number(r.from);
    let b = Number(r.to);
    if (!Number.isFinite(a) && !Number.isFinite(b)) continue;
    if (!Number.isFinite(a)) a = b;
    if (!Number.isFinite(b)) b = a;
    a = Math.min(hi, Math.max(lo, roundStep(a, s)));
    b = Math.min(hi, Math.max(lo, roundStep(b, s)));
    if (a > b) [a, b] = [b, a];
    out.push({ from: a, to: b });
  }

  out.sort((x, y) => x.from - y.from || x.to - y.to);
  return out;
}

/**
 * Finds the largest uncovered gap in [minVal, maxVal] and returns a non-overlapping segment,
 * or splits the largest segment if the whole axis is already covered.
 * @param {Array<{ from: number, to: number }>} ranges
 * @param {number} minVal
 * @param {number} maxVal
 * @param {number} [step=1]
 * @returns {{ from: number, to: number } | null}
 */
export function computeNextSegmentGap(ranges, minVal, maxVal, step = 1) {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return null;
  const lo = Math.min(minVal, maxVal);
  const hi = Math.max(minVal, maxVal);
  const s = step > 0 ? step : 1;
  if (lo === hi) return { from: lo, to: hi };

  const norm = normalizeNumericRanges(ranges, lo, hi, s);
  if (norm.length === 0) return { from: lo, to: hi };

  // Merge overlapping/touching intervals
  const merged = [];
  for (const seg of norm) {
    const prev = merged[merged.length - 1];
    if (!prev || seg.from > roundStep(prev.to + s, s)) {
      merged.push({ from: seg.from, to: seg.to });
    } else {
      prev.to = Math.max(prev.to, seg.to);
    }
  }

  const gaps = [];
  if (merged[0].from > lo) {
    const gTo = roundStep(merged[0].from - s, s);
    if (gTo >= lo) gaps.push({ from: lo, to: gTo });
  }
  for (let i = 0; i < merged.length - 1; i++) {
    const gFrom = roundStep(merged[i].to + s, s);
    const gTo = roundStep(merged[i + 1].from - s, s);
    if (gFrom <= gTo) gaps.push({ from: gFrom, to: gTo });
  }
  if (merged[merged.length - 1].to < hi) {
    const gFrom = roundStep(merged[merged.length - 1].to + s, s);
    if (gFrom <= hi) gaps.push({ from: gFrom, to: hi });
  }

  if (gaps.length > 0) {
    gaps.sort((a, b) => (b.to - b.from) - (a.to - a.from));
    return gaps[0];
  }

  // Fallback: split largest existing segment
  let largest = norm[0];
  for (const seg of norm) {
    if ((seg.to - seg.from) > (largest.to - largest.from)) largest = seg;
  }
  const mid = roundStep(largest.from + (largest.to - largest.from) / 2, s);
  return { from: Math.min(largest.to, mid), to: largest.to };
}

/**
 * Mounts an interactive single-axis Win98 multi-range slider widget into hostEl.
 * Supports date, number, and age modes, pointer drag (thumbs, whole segment, empty axis),
 * inline value editing inside segment chips, adding gaps, and empty-value inclusion.
 * @param {HTMLElement} hostEl
 * @param {{
 *   mode: 'date' | 'number' | 'age',
 *   min: string | number | null,
 *   max: string | number | null,
 *   step?: number,
 *   unit?: string,
 *   emptyCount?: number,
 *   ranges?: Array<{ from: string | number, to: string | number }>,
 *   includeEmpty?: boolean,
 *   onChange?: (state: { ranges: Array<{ from: string | number, to: string | number }>, includeEmpty: boolean }) => void
 * }} config
 */
export function mountMultiRangeSlider(hostEl, config) {
  if (!hostEl || !config) return;

  const mode = config.mode || 'number';
  const unit = config.unit || '';
  const emptyCount = Number(config.emptyCount) || 0;
  const step = mode === 'date' || mode === 'age' ? 1 : (Number(config.step) > 0 ? Number(config.step) : 1);

  const numMin = mode === 'date' ? dateToDayIndex(config.min) : (typeof config.min === 'number' && Number.isFinite(config.min) ? config.min : null);
  const numMax = mode === 'date' ? dateToDayIndex(config.max) : (typeof config.max === 'number' && Number.isFinite(config.max) ? config.max : null);

  let includeEmpty = Boolean(config.includeEmpty);
  let numRanges = (Array.isArray(config.ranges) ? config.ranges : [])
    .map((r) => ({
      from: mode === 'date' ? dateToDayIndex(r?.from) : Number(r?.from),
      to: mode === 'date' ? dateToDayIndex(r?.to) : Number(r?.to),
    }))
    .filter((r) => Number.isFinite(r.from) && Number.isFinite(r.to));

  if (numMin !== null && numMax !== null) {
    numRanges = normalizeNumericRanges(numRanges, numMin, numMax, step);
  }

  const formatNumVal = (v) => {
    if (!Number.isFinite(v)) return '—';
    if (mode === 'date') return formatDateCz(dayIndexToDate(v));
    if (mode === 'age') return `${v} let`;
    return unit ? `${v} ${unit}` : String(v);
  };

  const toOutRanges = (list) => list.map((r) => (
    mode === 'date'
      ? { from: dayIndexToDate(r.from), to: dayIndexToDate(r.to) }
      : { from: r.from, to: r.to }
  ));

  const emitChange = () => {
    if (typeof config.onChange === 'function') {
      config.onChange({ ranges: toOutRanges(numRanges), includeEmpty });
    }
  };

  const renderWidget = () => {
    if (numMin === null || numMax === null) {
      hostEl.innerHTML = `
        <div class="win-multi-range">
          <div style="font-size:10px; color:#555; margin-bottom:4px;">Žádné neprázdné hodnoty pro rozsah.</div>
          ${emptyCount > 0 ? `
            <div class="win-range-actions">
              <label class="win-checkbox-label" style="font-size:11px;">
                <input type="checkbox" class="win-checkbox win-range-empty-cb" ${includeEmpty ? 'checked' : ''}>
                <span>Zahrnout prázdné (${emptyCount})</span>
              </label>
            </div>
          ` : ''}
        </div>
      `;
      const cb = hostEl.querySelector('.win-range-empty-cb');
      if (cb) {
        cb.addEventListener('change', () => {
          includeEmpty = cb.checked;
          emitChange();
        });
      }
      return;
    }

    const lo = Math.min(numMin, numMax);
    const hi = Math.max(numMin, numMax);
    const span = hi - lo;
    const pctOf = (v) => (span === 0 ? 0 : ((v - lo) / span) * 100);

    const segmentsHtml = numRanges.map((seg, idx) => {
      const color = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
      const leftPct = span === 0 ? 0 : pctOf(seg.from);
      const rightPct = span === 0 ? 100 : pctOf(seg.to);
      const widthPct = Math.max(1.5, rightPct - leftPct);
      return `
        <div class="win-range-segment" data-seg-idx="${idx}" style="left:${leftPct}%; width:${widthPct}%; background:${color};">
          <div class="win-range-thumb thumb-from" data-seg-idx="${idx}" data-handle="from" title="Od: ${escapeHtml(formatNumVal(seg.from))}"></div>
          <div class="win-range-thumb thumb-to" data-seg-idx="${idx}" data-handle="to" title="Do: ${escapeHtml(formatNumVal(seg.to))}"></div>
        </div>
      `;
    }).join('');

    const chipsHtml = numRanges.map((seg, idx) => {
      const color = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
      return `
        <span class="win-range-chip" data-seg-idx="${idx}">
          <span class="win-range-chip-dot" style="background:${color};"></span>
          <button type="button" class="win-range-chip-val" data-seg-idx="${idx}" data-edge="from" title="Klikněte pro úpravu Od">${escapeHtml(formatNumVal(seg.from))}</button>
          <span>–</span>
          <button type="button" class="win-range-chip-val" data-seg-idx="${idx}" data-edge="to" title="Klikněte pro úpravu Do">${escapeHtml(formatNumVal(seg.to))}</button>
          <button type="button" class="win-range-chip-del" data-seg-idx="${idx}" title="Odebrat úsek">×</button>
        </span>
      `;
    }).join('');

    hostEl.innerHTML = `
      <div class="win-multi-range">
        <div class="win-range-axis-labels">
          <span>${escapeHtml(formatNumVal(lo))}</span>
          <span>${escapeHtml(formatNumVal(hi))}</span>
        </div>
        <div class="win-range-track" data-empty="${numRanges.length === 0 ? '1' : '0'}">
          ${segmentsHtml}
        </div>
        ${numRanges.length > 0 ? `<div class="win-range-chips-row">${chipsHtml}</div>` : '<div style="font-size:10px; color:#555; margin:3px 0;">Filtr není aktivní.</div>'}
        <div class="win-range-actions">
          <button type="button" class="win-btn win-range-add-btn" style="padding:1px 6px; font-size:10px;">➕ Přidat úsek</button>
          ${emptyCount > 0 ? `
            <label class="win-checkbox-label" style="font-size:11px;">
              <input type="checkbox" class="win-checkbox win-range-empty-cb" ${includeEmpty ? 'checked' : ''}>
              <span>Zahrnout prázdné (${emptyCount})</span>
            </label>
          ` : ''}
        </div>
      </div>
    `;

    attachInteractions(lo, hi, span);
  };

  const attachInteractions = (lo, hi, span) => {
    const trackEl = hostEl.querySelector('.win-range-track');
    const addBtn = hostEl.querySelector('.win-range-add-btn');
    const emptyCb = hostEl.querySelector('.win-range-empty-cb');

    if (emptyCb) {
      emptyCb.addEventListener('change', () => {
        includeEmpty = emptyCb.checked;
        emitChange();
      });
    }

    if (addBtn) {
      addBtn.addEventListener('click', () => {
        const nextSeg = computeNextSegmentGap(numRanges, lo, hi, step);
        if (!nextSeg) return;
        numRanges.push(nextSeg);
        renderWidget();
        emitChange();
      });
    }

    hostEl.querySelectorAll('.win-range-chip-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.segIdx);
        if (Number.isInteger(idx) && idx >= 0 && idx < numRanges.length) {
          numRanges.splice(idx, 1);
          renderWidget();
          emitChange();
        }
      });
    });

    hostEl.querySelectorAll('.win-range-chip-val').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.segIdx);
        const edge = btn.dataset.edge === 'to' ? 'to' : 'from';
        const seg = numRanges[idx];
        if (!seg) return;

        const input = document.createElement('input');
        input.className = 'win-range-inline-input';
        input.type = mode === 'date' ? 'date' : 'number';
        if (mode === 'date') {
          input.min = dayIndexToDate(lo);
          input.max = dayIndexToDate(hi);
          input.value = dayIndexToDate(seg[edge]);
        } else {
          input.min = String(lo);
          input.max = String(hi);
          input.step = String(step);
          input.value = String(seg[edge]);
        }

        let finished = false;
        const finish = (commit) => {
          if (finished) return;
          finished = true;
          if (commit) {
            const rawStr = String(input.value ?? '').trim();
            const parsed = mode === 'date'
              ? dateToDayIndex(rawStr)
              : (rawStr !== '' ? Number(rawStr) : NaN);
            if (parsed !== null && Number.isFinite(parsed)) {
              const clamped = Math.min(hi, Math.max(lo, roundStep(parsed, step)));
              seg[edge] = clamped;
              if (seg.from > seg.to) [seg.from, seg.to] = [seg.to, seg.from];
              renderWidget();
              emitChange();
              return;
            }
          }
          renderWidget();
        };

        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        });
        input.addEventListener('blur', () => finish(true));

        btn.replaceWith(input);
        input.focus();
        input.select?.();
      });
    });

    if (trackEl) {
      const valueFromClientX = (clientX) => {
        const rect = trackEl.getBoundingClientRect();
        if (!rect.width || span === 0) return lo;
        const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        return Math.min(hi, Math.max(lo, roundStep(lo + ratio * span, step)));
      };

      const updateSegmentVisual = (idx) => {
        const seg = numRanges[idx];
        const segEl = trackEl.querySelector(`.win-range-segment[data-seg-idx="${idx}"]`);
        if (!seg || !segEl) return;
        const leftPct = span === 0 ? 0 : ((seg.from - lo) / span) * 100;
        const rightPct = span === 0 ? 100 : ((seg.to - lo) / span) * 100;
        segEl.style.left = `${leftPct}%`;
        segEl.style.width = `${Math.max(1.5, rightPct - leftPct)}%`;

        const chipFrom = hostEl.querySelector(`.win-range-chip-val[data-seg-idx="${idx}"][data-edge="from"]`);
        const chipTo = hostEl.querySelector(`.win-range-chip-val[data-seg-idx="${idx}"][data-edge="to"]`);
        if (chipFrom) chipFrom.textContent = formatNumVal(seg.from);
        if (chipTo) chipTo.textContent = formatNumVal(seg.to);
      };

      let dragState = null;

      trackEl.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        const thumb = e.target.closest('.win-range-thumb');
        const segEl = e.target.closest('.win-range-segment');

        if (thumb) {
          const idx = Number(thumb.dataset.segIdx);
          const seg = numRanges[idx];
          if (!seg) return;
          dragState = {
            kind: thumb.dataset.handle === 'to' ? 'to' : 'from',
            idx,
            anchor: thumb.dataset.handle === 'to' ? seg.from : seg.to,
          };
        } else if (segEl) {
          const idx = Number(segEl.dataset.segIdx);
          const seg = numRanges[idx];
          if (!seg) return;
          dragState = {
            kind: 'move',
            idx,
            startVal: valueFromClientX(e.clientX),
            origFrom: seg.from,
            origTo: seg.to,
          };
        } else {
          // Clicking/dragging directly on empty track creates a new segment
          const startVal = valueFromClientX(e.clientX);
          numRanges.push({ from: startVal, to: startVal });
          const idx = numRanges.length - 1;
          dragState = { kind: 'new', idx, anchor: startVal };
          // Create temporary visual element so pointermove updates smoothly without full rerender
          const tempEl = document.createElement('div');
          tempEl.className = 'win-range-segment';
          tempEl.dataset.segIdx = String(idx);
          tempEl.style.background = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
          trackEl.appendChild(tempEl);
          updateSegmentVisual(idx);
        }

        try { trackEl.setPointerCapture(e.pointerId); } catch {}
        e.preventDefault();
      });

      trackEl.addEventListener('pointermove', (e) => {
        if (!dragState) return;
        const seg = numRanges[dragState.idx];
        if (!seg) return;
        const curVal = valueFromClientX(e.clientX);

        if (dragState.kind === 'from' || dragState.kind === 'to' || dragState.kind === 'new') {
          seg.from = Math.min(dragState.anchor, curVal);
          seg.to = Math.max(dragState.anchor, curVal);
        } else if (dragState.kind === 'move') {
          const length = dragState.origTo - dragState.origFrom;
          let nextFrom = roundStep(dragState.origFrom + (curVal - dragState.startVal), step);
          nextFrom = Math.min(hi - length, Math.max(lo, nextFrom));
          seg.from = nextFrom;
          seg.to = roundStep(nextFrom + length, step);
        }

        updateSegmentVisual(dragState.idx);
      });

      const endDrag = () => {
        if (!dragState) return;
        dragState = null;
        renderWidget();
        emitChange();
      };

      trackEl.addEventListener('pointerup', endDrag);
      trackEl.addEventListener('pointercancel', endDrag);
    }
  };

  renderWidget();
}
