// ==========================================================================
//  Lecturer Portal (/lektori) – Stay range field (issue #252)
//  Arrival and departure picked in a date calendar bounded to the event days.
//  Stored as readable Czech text in the same catalog column, e.g.
//  „čt 25. 3. 2027 večer – ne 28. 3. 2027 odpoledne“.
// ==========================================================================

import { t } from './i18n.js';
import { parseStayText } from '../shared/lecturer-stay.js';

/** Parts of the day (stored value = Czech word). */
export const STAY_PARTS = [
  { value: 'dopoledne', en: 'morning' },
  { value: 'odpoledne', en: 'afternoon' },
  { value: 'večer', en: 'evening' },
];
const PART_RANK = Object.fromEntries(STAY_PARTS.map((p, i) => [p.value, i]));
const WEEKDAYS = { cs: ['po', 'út', 'st', 'čt', 'pá', 'so', 'ne'], en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] };
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const esc = (str) => String(str ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** @returns {Date|null} UTC midnight for a valid ISO date */
function isoToDate(iso) {
  const m = ISO_RE.exec(String(iso ?? ''));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === iso ? d : null;
}

function formatSide(iso, part, lang) {
  const d = isoToDate(iso);
  if (!d) return '';
  const wd = WEEKDAYS[lang][(d.getUTCDay() + 6) % 7];
  const date = lang === 'en'
    ? `${wd} ${d.getUTCDate()} ${MONTHS_EN[d.getUTCMonth()]} ${d.getUTCFullYear()}`
    : `${wd} ${d.getUTCDate()}. ${d.getUTCMonth() + 1}. ${d.getUTCFullYear()}`;
  const partHit = STAY_PARTS.find((p) => p.value === part);
  const partText = partHit ? (lang === 'en' ? partHit.en : partHit.value) : '';
  return partText ? `${date} ${partText}` : date;
}

/** Empty UI value of the stay field. */
export const emptyStay = () => ({ from: '', fromPart: '', to: '', toPart: '', legacy: '' });

/** Text of a complete stay in the given language ('' when a date is missing). @param {object} value @param {'cs'|'en'} [lang='cs'] */
export function formatStay(value, lang = 'cs') {
  const from = formatSide(value?.from, value?.fromPart, lang);
  const to = formatSide(value?.to, value?.toPart, lang);
  return from && to ? `${from} – ${to}` : '';
}

/** Stored catalog text: the picked range, or the original free text when nothing new was picked. @param {object} value */
export function serializeStay(value) {
  return formatStay(value, 'cs') || String(value?.legacy ?? '').trim();
}

/** Parses stored text back into the calendar; unrecognized text is kept as `legacy`. @param {unknown} raw */
export const parseStay = (raw) => parseStayText(raw);

const dateLabel = (iso, lang) => {
  const d = isoToDate(iso);
  if (!d) return iso;
  return lang === 'en'
    ? `${d.getUTCDate()} ${MONTHS_EN[d.getUTCMonth()]} ${d.getUTCFullYear()}`
    : `${d.getUTCDate()}. ${d.getUTCMonth() + 1}. ${d.getUTCFullYear()}`;
};

/** Client check of a stay value ('' = ok; emptiness is checked by the generic required rule). @param {object} field @param {object} value @param {'cs'|'en'} lang */
export function stayError(field, value, lang) {
  const from = value?.from || '', to = value?.to || '';
  if (!from && !to) return '';
  if (!from || !to) return t(lang, 'errStayIncomplete');
  if (to < from || (to === from && (PART_RANK[value?.toPart] ?? 99) < (PART_RANK[value?.fromPart] ?? -1))) return t(lang, 'errStayOrder');
  const min = field?.minDate || '', max = field?.maxDate || '';
  if ((min && (from < min || to < min)) || (max && (from > max || to > max))) {
    return t(lang, 'errStayRange', { from: dateLabel(min || from, lang), to: dateLabel(max || to, lang) });
  }
  return '';
}

/** ISO dates of the event (min..max), or [] when the event dates are not set. */
function eventDates(field) {
  const start = isoToDate(field?.minDate), end = isoToDate(field?.maxDate);
  if (!start || !end || end < start) return [];
  const out = [];
  for (let d = start; d <= end && out.length < 31; d = new Date(d.getTime() + 86400000)) out.push(d.toISOString().slice(0, 10));
  return out;
}

/** Date control: a select of the event days (native date pickers ignore min/max on iOS), else a calendar. */
function dateControlHtml(field, date, { id, lang, errCls }) {
  const dates = eventDates(field);
  if (!dates.length) return `<input class="field-input${errCls}" id="${id}" type="date" value="${esc(date)}">`;
  const opts = dates.map((iso) => `<option value="${iso}"${iso === date ? ' selected' : ''}>${esc(formatSide(iso, '', lang))}</option>`).join('');
  const stale = date && !dates.includes(date) ? `<option value="${esc(date)}" selected>${esc(formatSide(date, '', lang) || date)}</option>` : '';
  return `<select class="field-select${errCls}" id="${id}"><option value="">${esc(t(lang, 'stayDatePlaceholder'))}</option>${opts}${stale}</select>`;
}

function sideHtml(field, value, side, { id, lang, errCls }) {
  const date = side === 'from' ? value?.from : value?.to;
  const part = side === 'from' ? value?.fromPart : value?.toPart;
  const options = STAY_PARTS.map((p) => `<option value="${esc(p.value)}"${p.value === part ? ' selected' : ''}>${esc(lang === 'en' ? p.en : p.value)}</option>`).join('');
  return `<div class="lec-stay-side"><label class="field-label" for="${id}-${side}">${esc(t(lang, side === 'from' ? 'stayArrival' : 'stayDeparture'))}</label>`
    + dateControlHtml(field, date, { id: `${id}-${side}`, lang, errCls })
    + `<select class="field-select" id="${id}-${side}-part" aria-label="${esc(t(lang, side === 'from' ? 'stayArrivalPart' : 'stayDeparturePart'))}"><option value="">${esc(t(lang, 'stayPartPlaceholder'))}</option>${options}</select></div>`;
}

/** HTML of the stay control (2 calendars + part of day, hidden original text). */
export function renderStayControl(field, value, { id, lang, errCls = '' }) {
  const legacy = String(value?.legacy ?? '').trim();
  return `<div class="lec-stay-grid">${sideHtml(field, value, 'from', { id, lang, errCls })}${sideHtml(field, value, 'to', { id, lang, errCls })}</div>`
    + `<input type="hidden" id="${id}-legacy" value="${esc(legacy)}">`
    + (legacy ? `<p class="lec-field-hint">${esc(t(lang, 'stayLegacyNote', { text: legacy }))}</p>` : '');
}

/** Reads the stay value from the DOM; `undefined` when the control is not rendered. */
export function readStayFromDom(id, doc) {
  const from = doc.getElementById(`${id}-from`), to = doc.getElementById(`${id}-to`);
  if (!from && !to) return undefined;
  const val = (suffix) => doc.getElementById(`${id}-${suffix}`)?.value || '';
  return { from: val('from'), fromPart: val('from-part'), to: val('to'), toPart: val('to-part'), legacy: val('legacy') };
}
