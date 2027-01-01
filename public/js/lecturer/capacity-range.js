// ==========================================================================
//  Lecturer Portal (/lektori) – Desired capacity as a two-thumb slider
//  with logarithmic stops 5 … 500. Stored as text in the same catalog
//  column, e.g. „10–30“ (one stop = „20“). Untouched slider = nothing stored.
//  Older free text („25–30 osob“, „neomezeně“) stays as it is until the
//  lecturer moves the slider: it is then left out of the payload (partial update).
// ==========================================================================

import { t } from './i18n.js';

/** Slider stops (must match CAPACITY_STOPS in src/domain/lecturer-portal-schema.js). */
export const CAPACITY_STOPS = [5, 10, 15, 20, 30, 50, 100, 200, 500];
const LAST = CAPACITY_STOPS.length - 1;
const STORED_RE = /^(\d+)(?:\s*[–-]\s*(\d+))?$/;

const esc = (str) => String(str ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const isIndex = (n) => Number.isInteger(n) && n >= 0 && n <= LAST;

/**
 * Stored text → UI value: { min, max } stop indexes for a slider value, { legacy } for older free text, null for empty.
 * @param {unknown} raw
 * @returns {{ min: number, max: number } | { legacy: string } | null}
 */
export function parseCapacity(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const m = STORED_RE.exec(text);
  const lo = CAPACITY_STOPS.indexOf(Number(m?.[1])), hi = CAPACITY_STOPS.indexOf(Number(m?.[2] ?? m?.[1]));
  return m && lo >= 0 && hi >= lo ? { min: lo, max: hi } : { legacy: text };
}

/** Any UI value (also a string from an older draft) → slider value, legacy text or null. */
export function asCapacity(value) {
  if (typeof value === 'string') return parseCapacity(value);
  if (value && isIndex(value.min) && isIndex(value.max)) return { min: Math.min(value.min, value.max), max: Math.max(value.min, value.max) };
  if (value && typeof value.legacy === 'string' && value.legacy.trim()) return { legacy: value.legacy.trim() };
  return null;
}

/**
 * UI value → payload text („10–30“, one stop „20“, empty ''); untouched older text → undefined (left out of the payload).
 * @returns {string|undefined}
 */
export function serializeCapacity(value) {
  const v = asCapacity(value);
  if (!v) return '';
  if (v.legacy) return undefined;
  const lo = CAPACITY_STOPS[v.min], hi = CAPACITY_STOPS[v.max];
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}

/** Readable value for the label and the summary ('' when not set). */
export function formatCapacity(value, lang) {
  const v = asCapacity(value);
  if (v?.legacy) return v.legacy;
  return v ? t(lang, 'capacityPeople', { range: serializeCapacity(v) }) : '';
}

// Thumb centre of stop i: thumb is 22px wide, so centres run from 11px to 100% − 11px.
const at = (i) => `calc(11px + (100% - 22px) * ${i} / ${LAST})`;
const tick = (n, i) => `<span style="left:${at(i)}">${n}</span>`;
// Both thumbs at the top stop: the lower one must stay grabbable (it is drawn above the upper one).
const topAttr = (lo) => (lo === LAST ? 'min' : 'max');

/** Two overlaid range inputs over the stop indexes, a live label and stop marks. */
export function renderCapacityControl(value, { id, lang, errCls = '' }) {
  const v = asCapacity(value);
  const slider = v && !v.legacy ? v : { min: 0, max: LAST };
  const range = (side, val) => `<input type="range" class="lec-cap-input" id="${id}-${side}" data-cap-of="${id}" data-cap-side="${side}" min="0" max="${LAST}" step="1" value="${val}" aria-valuetext="${CAPACITY_STOPS[val]}" aria-label="${esc(t(lang, side === 'min' ? 'capacityMin' : 'capacityMax'))}">`;
  const label = v?.legacy ? t(lang, 'stayLegacyNote', { text: v.legacy }) : (v ? formatCapacity(v, lang) : t(lang, 'capacityUnset'));
  const legacyAttr = v?.legacy ? ` data-cap-legacy="${esc(v.legacy)}"` : '';
  return `<div class="lec-cap${errCls}" id="${id}" data-cap-set="${v && !v.legacy ? '1' : '0'}" data-cap-top="${topAttr(slider.min)}"${legacyAttr}>`
    + `<div class="lec-cap-value" id="${id}-label">${esc(label)}</div>`
    + `<div class="lec-cap-track"><div class="lec-cap-fill" id="${id}-fill" style="left:${at(slider.min)};right:${at(LAST - slider.max)}"${v && !v.legacy ? '' : ' hidden'}></div>`
    + `${range('min', slider.min)}${range('max', slider.max)}</div>`
    + `<div class="lec-cap-ticks">${CAPACITY_STOPS.map(tick).join('')}</div></div>`;
}

/** Current value from the DOM: untouched = older text or null; undefined without the control. */
export function readCapacityFromDom(id, doc) {
  const box = doc.getElementById(id), lo = doc.getElementById(`${id}-min`), hi = doc.getElementById(`${id}-max`);
  if (!box || !lo || !hi) return undefined;
  if (box.dataset?.capSet !== '1') return box.dataset?.capLegacy ? { legacy: box.dataset.capLegacy } : null;
  return asCapacity({ min: Number(lo.value), max: Number(hi.value) });
}

/** On slider input: keeps the thumbs from crossing, marks the value as set and updates the label. */
export function syncCapacityInput(input, doc, lang) {
  const id = input.getAttribute?.('data-cap-of');
  if (!id) return false;
  const lo = doc.getElementById(`${id}-min`), hi = doc.getElementById(`${id}-max`), box = doc.getElementById(id);
  if (!lo || !hi || !box) return false;
  if (Number(lo.value) > Number(hi.value)) {
    if (input.getAttribute('data-cap-side') === 'min') hi.value = lo.value; else lo.value = hi.value;
  }
  box.dataset.capSet = '1';
  box.dataset.capTop = topAttr(Number(lo.value));
  for (const el of [lo, hi]) el.setAttribute?.('aria-valuetext', String(CAPACITY_STOPS[Number(el.value)]));
  const fill = doc.getElementById(`${id}-fill`);
  if (fill) {
    fill.hidden = false;
    Object.assign(fill.style, { left: at(Number(lo.value)), right: at(LAST - Number(hi.value)) });
  }
  const label = doc.getElementById(`${id}-label`);
  if (label) label.textContent = formatCapacity({ min: Number(lo.value), max: Number(hi.value) }, lang);
  return true;
}

/** Press on the bar outside the thumbs: the nearest thumb jumps to that stop. @param {PointerEvent} event */
export function moveNearestCapacityThumb(event) {
  const track = event.button ? null : event.target.closest?.('.lec-cap-track');
  if (!track || event.target.closest('.lec-cap-input')) return; // a thumb drags itself
  const [lo, hi] = track.querySelectorAll('.lec-cap-input');
  const box = track.getBoundingClientRect();
  const stop = Math.min(LAST, Math.max(0, Math.round((event.clientX - box.left - 11) / (box.width - 22) * LAST)));
  const toLo = Math.abs(stop - Number(lo.value)), toHi = Math.abs(stop - Number(hi.value));
  const thumb = toLo < toHi || (toLo === toHi && stop < Number(lo.value)) ? lo : hi;
  if (Number(thumb.value) === stop) return;
  thumb.value = String(stop);
  thumb.dispatchEvent(new Event('input', { bubbles: true }));
}
