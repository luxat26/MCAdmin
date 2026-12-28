// =============================================================================
//  Win98 Admin Module: výběry místo volného textu u lektorů a workshopů
//  Doba pobytu = kalendář od–do s částí dne, vybraná jídla = mřížka den × S/O/V,
//  preferované časy = zaškrtávání z možností portálu, přílohy = soubory ke stažení.
//  Hodnoty se ukládají ve stejném textovém formátu jako z lektorského portálu.
// =============================================================================

import { escapeHtml } from '../core/index.js';
import { STAY_PARTS, parseStay, formatStay } from '../../lecturer/stay-range.js';
import { parseMealEntitlements } from '../../shared/pricing.js';
import { clearedStayKeys } from '../../shared/lecturer-stay.js';
import { formatFileSize } from '../../lecturer/i18n.js';

const WEEKDAYS = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];
const MEALS = [{ key: 'S', label: 'Snídaně' }, { key: 'O', label: 'Oběd' }, { key: 'V', label: 'Večeře' }];
const PART_RANK = Object.fromEntries(STAY_PARTS.map((p, i) => [p.value, i]));
const READONLY_KEYS = new Set(['photo_attachment_id']);
const STAY_CONTROL_KEYS = new Set(['stay_type', 'meals_wanted']);

/** Možnosti výběrů pro aktivní ročník (`GET /api/admin/catalogs/picker-options`). */
let pickerOptions = { minDate: '', maxDate: '', days: [], slotOptions: [] };

/** @param {{ minDate?: string, maxDate?: string, days?: object[], slotOptions?: object[] }|null} options */
export function setPickerOptions(options) {
  pickerOptions = {
    minDate: options?.minDate || '',
    maxDate: options?.maxDate || '',
    days: Array.isArray(options?.days) ? options.days : [],
    slotOptions: Array.isArray(options?.slotOptions) ? options.slotOptions : [],
  };
}

/** Druh výběru pro systémový sloupec, jinak null (vlastní sloupce zůstávají textové). */
function pickerKind(column) {
  if (!column?.locked) return null;
  if (column.key === 'stay_duration') return 'stay';
  if (column.key === 'meals') return 'meals';
  if (column.key === 'preferred_slots' && pickerOptions.slotOptions.length) return 'slots';
  if (column.key === 'attachment_ids') return 'attachments';
  if (READONLY_KEYS.has(column.key)) return 'readonly';
  return null;
}

const dateLabel = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? `${Number(m[3])}. ${Number(m[2])}.` : '';
};

function stayHtml(id, k, value) {
  const stay = parseStay(value);
  const bounds = `${pickerOptions.minDate ? ` min="${escapeHtml(pickerOptions.minDate)}"` : ''}${pickerOptions.maxDate ? ` max="${escapeHtml(pickerOptions.maxDate)}"` : ''}`;
  const side = (name, label, date, part) => `<label class="catalog-picker-side">${label}
      <input type="date" class="win-input" data-stay="${name}"${bounds} value="${escapeHtml(date)}">
      <select class="win-select" data-stay="${name}Part" aria-label="${label} – část dne"><option value="">— část dne —</option>${STAY_PARTS.map((p) => `<option ${p.value === part ? 'selected' : ''}>${escapeHtml(p.value)}</option>`).join('')}</select></label>`;
  return `<div><div class="catalog-picker" id="${id}" ${k} data-picker="stay" data-legacy="${escapeHtml(stay.legacy)}">
    ${side('from', 'Příjezd', stay.from, stay.fromPart)}${side('to', 'Odjezd', stay.to, stay.toPart)}
    <button type="button" class="win-btn" data-stay-clear title="Smazat dobu pobytu">✖</button></div></div>`;
}

/** Řádky mřížky jídel: dny akce (bez dat celý týden) a dny, které už má lektor vybrané. */
function mealDays(chosen) {
  const days = pickerOptions.days.length ? pickerOptions.days.map((d) => ({ day: d.day, date: d.date })) : WEEKDAYS.map((day) => ({ day, date: '' }));
  for (const day of Object.keys(chosen)) if (!days.some((d) => d.day === day)) days.push({ day, date: '' });
  return days;
}

function mealsHtml(id, k, value) {
  const chosen = parseMealEntitlements({ meals: value }).byDay;
  // Text bez jediného rozpoznaného jídla (např. „jen obědy“) se nezahodí, dokud admin nic nezaškrtne.
  const legacy = Object.keys(chosen).length ? '' : String(value ?? '').trim();
  const rows = mealDays(chosen).map(({ day, date }) => `<tr><th scope="row">${escapeHtml(day)}${date ? ` <span class="catalog-muted">${dateLabel(date)}</span>` : ''}</th>${MEALS.map((m) => `
      <td><label class="win-checkbox-label"><input type="checkbox" class="win-checkbox" data-meal-day="${escapeHtml(day)}" data-meal-type="${m.key}" ${(chosen[day] || []).includes(m.key) ? 'checked' : ''}><span>${m.label}</span></label></td>`).join('')}</tr>`).join('');
  return `<div class="catalog-meal-scroll"><table class="catalog-meal-grid border-sunken" id="${id}" ${k} data-picker="meals" data-legacy="${escapeHtml(legacy)}"><tbody>${rows}</tbody></table></div>`;
}

/** Rozdělí uložené časy na známé možnosti a zbytek (poznámku), stejně jako portál. */
function splitSlots(value) {
  const lookup = new Map(pickerOptions.slotOptions.flatMap((o) => [o.value, o.label, o.labelEn].filter(Boolean).map((s) => [String(s).toLowerCase(), o.value])));
  const picked = new Set(), extra = [];
  for (const part of String(value ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const hit = lookup.get(part.toLowerCase());
    if (hit) picked.add(hit); else extra.push(part);
  }
  return { picked, note: extra.join(', ') };
}

function slotsHtml(id, k, value) {
  const { picked, note } = splitSlots(value);
  return `<div class="catalog-picker" id="${id}" ${k} data-picker="slots"><div class="catalog-multi border-sunken">${pickerOptions.slotOptions.map((o) => `
      <label class="win-checkbox-label"><input type="checkbox" class="win-checkbox" value="${escapeHtml(o.value)}" ${picked.has(o.value) ? 'checked' : ''}><span>${escapeHtml(o.label)}</span></label>`).join('')}</div>
    <input type="text" class="win-input" data-slot-note maxlength="500" placeholder="Další časová poznámka (volitelné)" value="${escapeHtml(note)}"></div>`;
}

/**
 * Soubory workshopu jako odkazy ke stažení s přepínačem sdílení s účastníky v Kiosku (#322);
 * seznam ID se při uložení neposílá (`withoutFileKeys()`), sdílení čte `readSharedAttachmentIds()`.
 */
function attachmentsHtml(id, k, value, attachments = []) {
  const ids = String(value ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  const files = ids.map((fileId) => attachments.find((a) => a.id === fileId)).filter(Boolean);
  const links = files.map((a) => `<div class="catalog-attachment-item"><a class="win-btn catalog-attachment-link" href="/api/admin/catalogs/attachments/${Number(a.id)}" download title="Stáhnout soubor">📎 ${escapeHtml(a.filename)} <span class="catalog-muted">${escapeHtml(formatFileSize(a.sizeBytes))}</span></a>
    <label class="catalog-attachment-share"><input type="checkbox" data-share-attachment="${Number(a.id)}"${a.sharedWithParticipants ? ' checked' : ''}> Sdílet s účastníky</label></div>`).join('');
  return `<div class="catalog-attachments" id="${id}" ${k} data-picker="attachments" data-value="${escapeHtml(value ?? '')}">${links || '<span class="catalog-muted">—</span>'}</div>`;
}

/**
 * HTML výběru pro sloupec, nebo null, když sloupec výběr nemá.
 * @param {object} column @param {unknown} value @param {string} id @param {string} k atribut `data-k`
 * @param {{ attachments?: Array<{ id: number, filename: string, sizeBytes: number }> }} [ctx] metadata příloh tabulky
 * @returns {string|null}
 */
export function pickerInputHtml(column, value, id, k, ctx = {}) {
  switch (pickerKind(column)) {
    case 'stay': return stayHtml(id, k, value);
    case 'meals': return mealsHtml(id, k, value);
    case 'slots': return slotsHtml(id, k, value);
    case 'attachments': return attachmentsHtml(id, k, value, ctx.attachments);
    case 'readonly': return `<input type="text" class="win-input" id="${id}" ${k} value="${escapeHtml(value ?? '')}" readonly title="Vyplňuje systém při nahrání souboru lektorem">`;
    default: return null;
  }
}

function readStay(el) {
  const val = (name) => el.querySelector(`[data-stay="${name}"]`)?.value || '';
  const stay = { from: val('from'), fromPart: val('fromPart'), to: val('to'), toPart: val('toPart') };
  if (!stay.from && !stay.to) return el.dataset.legacy || '';
  return formatStay(stay, 'cs') || el.dataset.legacy || '';
}

function readMeals(el) {
  const byDay = new Map();
  for (const box of el.querySelectorAll('input[data-meal-day]')) {
    if (box.checked) byDay.set(box.dataset.mealDay, [...(byDay.get(box.dataset.mealDay) || []), box.dataset.mealType]);
  }
  if (!byDay.size) return el.dataset.legacy || '';
  return [...byDay].map(([day, types]) => `${day} (${MEALS.map((m) => m.key).filter((t) => types.includes(t)).join(', ')})`).join(', ');
}

function readSlots(el) {
  const picked = [...el.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.value);
  const note = el.querySelector('[data-slot-note]')?.value.trim() || '';
  return [...picked, ...(note ? [note] : [])].join(', ');
}

/**
 * Hodnota výběru z DOM, nebo undefined, když prvek není výběr.
 * @param {HTMLElement} el prvek s `data-k`
 * @returns {string|undefined}
 */
export function readPickerValue(el) {
  switch (el?.dataset?.picker) {
    case 'stay': return readStay(el);
    case 'meals': return readMeals(el);
    case 'slots': return readSlots(el);
    case 'attachments': return el.dataset.value ?? '';
    default: return undefined;
  }
}

/**
 * Data k uložení bez ID souborů: ty se v dialogu měnit nedají a starší hodnota z dlouho otevřeného
 * okna by na serveru smazala soubor, který lektor mezitím nahrál (#354).
 * @param {Record<string, unknown>} data @param {object[]} columns
 */
export function withoutFileKeys(data, columns) {
  const drop = new Set(columns.filter((c) => c.locked && (READONLY_KEYS.has(c.key) || c.key === 'attachment_ids')).map((c) => c.key));
  return Object.fromEntries(Object.entries(data).filter(([key]) => !drop.has(key)));
}

/**
 * ID příloh zaškrtnutých „Sdílet s účastníky“ uvnitř `root` (detail workshopu, #322).
 * @param {ParentNode|null} root
 * @returns {number[]}
 */
export function readSharedAttachmentIds(root) {
  return [...(root?.querySelectorAll('[data-share-attachment]:checked') || [])].map((el) => Number(el.dataset.shareAttachment));
}

/**
 * Česká chyba neúplné nebo obrácené doby pobytu ve výběrech uvnitř `root` ('' = v pořádku).
 * @param {ParentNode|null} root
 * @returns {string}
 */
export function pickerInputsError(root) {
  for (const el of root?.querySelectorAll('[data-picker="stay"]') || []) {
    if (el.closest('.catalog-form-row')?.hidden) continue;
    const val = (name) => el.querySelector(`[data-stay="${name}"]`)?.value || '';
    const from = val('from'), to = val('to');
    if (!from && !to) continue;
    if (!from || !to) return 'Doba pobytu: vyplň příjezd i odjezd.';
    if (to < from || (to === from && (PART_RANK[val('toPart')] ?? 99) < (PART_RANK[val('fromPart')] ?? -1))) {
      return 'Doba pobytu: odjezd nesmí být před příjezdem.';
    }
  }
  return '';
}

/** Hodnoty řídicích polí (Délka pobytu, Zájem o stravu) a klíče sloupců v jednom bloku. */
function stayContext(block) {
  const answers = {}, keys = new Set();
  for (const el of block.querySelectorAll('[data-k]')) {
    keys.add(el.dataset.k);
    if (STAY_CONTROL_KEYS.has(el.dataset.k)) answers[el.dataset.k] = el.value;
  }
  return { answers, keys };
}

/**
 * Klíče, které se mají při uložení vymazat (po volbě „Celý MC“ nebo „Ne“ u stravy), jako na portálu.
 * @param {Record<string, unknown>} data přečtené hodnoty bloku
 * @param {object[]} columns
 * @returns {Set<string>}
 */
export function clearedPickerKeys(data, columns) {
  const keys = new Set(columns.filter((c) => c.locked).map((c) => c.key));
  return keys.has('stay_type') ? clearedStayKeys(data, keys) : new Set();
}

/**
 * Skryje pole pobytu jen po výslovné volbě „Celý MC“ / „Ne“ u stravy (tatáž pole se při uložení smažou).
 * Nevyplněná Délka pobytu na rozdíl od portálu nic neskrývá, aby admin viděl všechny údaje.
 * @param {ParentNode} block
 */
function applyStayVisibility(block) {
  const { answers, keys } = stayContext(block);
  if (!keys.has('stay_type')) return;
  const hidden = clearedStayKeys(answers, keys);
  for (const el of block.querySelectorAll('[data-k]')) {
    const row = el.closest('.catalog-form-row');
    if (row) row.hidden = hidden.has(el.dataset.k);
  }
}

/** Bloky s poli jednoho záznamu (lektor v detailu workshopu, nebo celý dialog). */
const recordBlocks = (root) => {
  const blocks = [...root.querySelectorAll('[data-lecturer-idx]')];
  return blocks.length ? blocks : [root];
};

/**
 * Zapojí výběry v dialogu: skrývání polí pobytu a tlačítko smazání doby pobytu.
 * Volá se po vykreslení těla dialogu; posluchače drží `root`, takže přežijí překreslení bloků.
 * @param {HTMLElement|null} root
 */
export function wirePickers(root) {
  if (!root) return;
  for (const block of recordBlocks(root)) applyStayVisibility(block);
  if (root.dataset.pickersWired) return;
  root.dataset.pickersWired = '1';
  root.addEventListener('change', (e) => {
    if (!STAY_CONTROL_KEYS.has(e.target?.dataset?.k)) return;
    applyStayVisibility(e.target.closest('[data-lecturer-idx]') || root);
  });
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stay-clear]');
    if (!btn) return;
    const picker = btn.closest('[data-picker="stay"]');
    for (const input of picker.querySelectorAll('[data-stay]')) input.value = '';
    picker.dataset.legacy = '';
  });
}
