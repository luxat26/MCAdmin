// =============================================================================
//  Win98 Admin Module: Číselníky → Workshopy po termínech (ticket #21, issue #205)
//  Jedna tabulka místo „Workshopy“ + „Termíny workshopů“: řádek = termín (workshop
//  + blok), workshop bez termínu má vlastní řádek. Dvojklik otevře detail ve stylu
//  vizitky workshopu, uložení jde jedním POST /api/admin/catalogs/workshop-detail (tx()).
// =============================================================================

import { escapeHtml, showActionToast, lecturerPhotoUrl } from '../core/index.js';
import { openCatalogDialog, closeCatalogDialog, catalogInputHtml, readCatalogInputs, assertCatalogInputsValid } from './catalog-dialogs.js';
import { wirePickers, withoutFileKeys, readSharedAttachmentIds } from './catalog-pickers.js';
import { formatOccupancyCell } from './catalog-occupancy.js';
import { catalogSortIndicator, noMatchText } from './catalog-sort.js';

/** Virtuální ID položky „Workshopy“ v levém seznamu (skutečná ID tabulek jsou kladná). */
export const WORKSHOP_BOARD_ID = -1;
/** Tabulky, které nahrazuje jedna tabulka Workshopy. */
export const WORKSHOP_BOARD_SLUGS = ['workshops', 'workshop_terms'];

const API = '/api/admin/catalogs';
const NEW_ROOM = 'new';
const CATEGORY_LABELS = { Lifestyle: 'Lifestyle', Testimonies: 'Svědectví', 'Bible gems': 'Biblické poklady', 'Hands on': 'Praktická dílna' };
const INTERACTION_LABELS = { Low: 'Nízká interakce', Moderate: 'Střední interakce', High: 'Vysoká interakce' };
const fold = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// ------------------------------------------------ Pure helpers (testované) ----

/**
 * Seznam tabulek pro levý panel: „Workshopy“ a „Termíny workshopů“ nahradí jedna položka.
 * @param {Array<{ id: number, slug: string, name: string, group: string, activeRows: number }>} list
 */
export function withWorkshopBoard(list) {
  const out = [];
  for (const c of list || []) {
    if (!WORKSHOP_BOARD_SLUGS.includes(c.slug)) { out.push(c); continue; }
    if (out.some((x) => x.id === WORKSHOP_BOARD_ID)) continue;
    const workshops = (list || []).find((x) => x.slug === 'workshops');
    out.push({ id: WORKSHOP_BOARD_ID, slug: 'workshop_board', name: 'Workshopy', group: c.group, activeRows: workshops?.activeRows ?? c.activeRows, isSystem: true });
  }
  return out;
}

/**
 * Řádky tabulky Workshopy: jeden na termín, workshop bez termínu má řádek s prázdným blokem.
 * Řazeno podle pořadí bloků, pak názvu; bez termínu na konci.
 * @param {{ workshops: object, terms: object, blocks?: object|null, lecturers?: object|null }} details
 * @returns {Array<{ key: string, termId: number|null, workshopId: number, name: string, lecturers: string, block: string, blockOrder: number, capacity: number|null, archived: boolean }>}
 */
export function buildWorkshopBoardRows({ workshops, terms, blocks = null, lecturers = null }) {
  const blockRows = blocks?.rows || [];
  const byId = (detail, id) => (detail?.rows || []).find((r) => r.id === Number(id)) || null;
  const lecturerNames = (w) => (w.data?.lecturers || []).map((id) => byId(lecturers, id)?.data?.name || `#${id}`).join(', ');
  const blockLabel = (b) => (b ? [b.data?.code, [b.data?.day, b.data?.part].filter(Boolean).join(' ')].filter(Boolean).join(' – ') : '');
  const rows = [];
  const withTerm = new Set();
  for (const t of terms?.rows || []) {
    const w = byId(workshops, t.data?.workshop);
    if (!w) continue;
    if (!t.archived) withTerm.add(w.id);
    const b = byId(blocks, t.data?.block);
    const order = b ? blockRows.indexOf(b) : blockRows.length;
    const rawCapacity = t.data?.capacity;
    const capacity = rawCapacity === null || rawCapacity === undefined || rawCapacity === '' || !Number.isFinite(Number(rawCapacity)) ? null : Number(rawCapacity);
    rows.push({ key: `t:${t.id}`, termId: t.id, workshopId: w.id, name: String(w.data?.name ?? ''), lecturers: lecturerNames(w), block: blockLabel(b), blockOrder: order, capacity, archived: !!t.archived });
  }
  for (const w of workshops?.rows || []) {
    if (withTerm.has(w.id)) continue;
    rows.push({ key: `w:${w.id}`, termId: null, workshopId: w.id, name: String(w.data?.name ?? ''), lecturers: lecturerNames(w), block: '', blockOrder: blockRows.length + 1, capacity: null, archived: !!w.archived });
  }
  return rows.sort((a, b) => a.blockOrder - b.blockOrder || a.name.localeCompare(b.name, 'cs'));
}

/** Filtr podle hledání (název, lektor, blok) a přepínače archivovaných. */
export function filterWorkshopBoardRows(rows, { search = '', showArchived = false } = {}) {
  const q = fold(search).trim();
  return (rows || []).filter((r) => (showArchived || !r.archived) && (!q || fold(`${r.name} ${r.lecturers} ${r.block}`).includes(q)));
}

/** Řazení podle sloupce (`name` | `lecturers` | `block` | `capacity`); bez řazení pořadí bloků. Prázdná kapacita vždy na konci. */
export function sortWorkshopBoardRows(rows, sort) {
  if (!sort?.key) return rows;
  const dir = sort.dir === 'desc' ? -1 : 1;
  const value = (r) => (sort.key === 'block' ? r.blockOrder : sort.key === 'capacity' ? r.capacity : fold(r[sort.key]));
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
    return (typeof va === 'number' ? va - vb : va.localeCompare(vb, 'cs')) * dir;
  });
}

/**
 * Vizitka workshopu v hlavičce detailu (stejné údaje jako vizitka ve veřejném formuláři).
 * @param {object} data řádek workshopu
 * @param {Array<{ name: string, photoId?: unknown }>} lecturerList
 */
export function renderWorkshopCardPreviewHtml(data = {}, lecturerList = []) {
  const photoSrc = lecturerList.map((l) => lecturerPhotoUrl(l.photoId)).find(Boolean);
  const names = lecturerList.map((l) => l.name).filter(Boolean).join(', ');
  const badges = [CATEGORY_LABELS[data.category] || data.category, INTERACTION_LABELS[data.interaction_rate] || data.interaction_rate]
    .filter(Boolean).map((b) => `<span class="ws-detail-badge">${escapeHtml(b)}</span>`).join('');
  const meta = [
    data.target_audience ? `<div><b>👥 Pro koho:</b> ${escapeHtml(data.target_audience)}</div>` : '',
    data.what_to_bring ? `<div><b>🎒 Co s sebou:</b> ${escapeHtml(data.what_to_bring)}</div>` : ''
  ].join('');
  return `<article class="ws-detail-card border-sunken">
    <div class="ws-detail-card-head">${photoSrc ? `<img class="ws-detail-photo" src="${photoSrc}" alt="${escapeHtml(names || 'Lektor')}" title="Zvětšit fotku" loading="lazy" data-lightbox-src="${photoSrc}" data-lightbox-name="${escapeHtml(names || 'Fotka lektora')}">` : '<div class="ws-detail-photo ws-detail-photo-empty">🎤</div>'}
      <div><div class="ws-detail-title">${escapeHtml(data.name || 'Nový workshop')}</div>${names ? `<div class="ws-detail-lecturer">${escapeHtml(names)}</div>` : ''}${badges ? `<div class="ws-detail-badges">${badges}</div>` : ''}</div>
    </div>
    ${data.brief_description ? `<p class="ws-detail-brief">${escapeHtml(data.brief_description)}</p>` : ''}${meta ? `<div class="ws-detail-meta">${meta}</div>` : ''}
  </article>`;
}

// ------------------------------------------------ Grid ----

/** Vykreslí mřížku Workshopy do tabulky okna Číselníky a vrátí počet viditelných řádků. */
export function renderWorkshopBoardGrid(table, ctx) {
  const { catalogsState, details } = ctx;
  const sort = catalogsState.sorts.get(WORKSHOP_BOARD_ID) || null;
  const all = buildWorkshopBoardRows(details);
  const rows = sortWorkshopBoardRows(filterWorkshopBoardRows(all, catalogsState), sort);
  const head = [['name', 'Název'], ['lecturers', 'Lektor'], ['block', 'Blok'], ['capacity', 'Kapacita']]
    .map(([k, l]) => `<th data-sort-key="${k}">${l}${catalogSortIndicator(sort, k)}</th>`).join('');
  const body = rows.map((r) => `
    <tr data-row-id="${escapeHtml(r.key)}" tabindex="0" class="${r.key === catalogsState.selectedRowId ? 'selected' : ''}${r.archived ? ' catalog-row-archived' : ''}">
      <td>${escapeHtml(r.name)}</td><td>${r.lecturers ? escapeHtml(r.lecturers) : '<span class="catalog-muted">—</span>'}</td>
      <td>${r.block ? escapeHtml(r.block) : '<span class="catalog-muted">bez termínu</span>'}</td>
      <td class="catalog-num">${r.capacity === null ? '<span class="catalog-muted">—</span>' : escapeHtml(r.capacity)}</td>
    </tr>`).join('');
  const emptyText = all.length ? noMatchText(catalogsState) : 'Žádné workshopy. Přidejte první přes „Nový záznam“.';
  table.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="4" class="catalog-empty">${emptyText}</td></tr>`}</tbody>`;
  return { visible: rows.length, archived: all.filter((r) => r.archived).length };
}

/** Řádek mřížky podle klíče `t:<termId>` / `w:<workshopId>`. */
export function findWorkshopBoardRow(details, key) {
  return buildWorkshopBoardRows(details).find((r) => r.key === key) || null;
}

// ------------------------------------------------ Detail dialog ----

const editableColumns = (detail, skip = []) => (detail?.columns || []).filter((c) => !skip.includes(c.key));

function fieldsHtml(detail, data, prefix, skip = []) {
  return editableColumns(detail, skip).map((c) => `
    <div class="catalog-form-row">
      <label for="catalogField_${escapeHtml(prefix + c.key)}">${escapeHtml(c.label)}${c.required ? ' *' : ''}</label>
      ${catalogInputHtml(c, data?.[c.key], prefix)}
    </div>`).join('');
}

function roomFieldsHtml(draft, rooms) {
  if (!draft.roomId) return '<p class="catalog-muted">Termín zatím nemá místnost.</p>';
  const row = draft.roomId === NEW_ROOM ? null : rooms.rows.find((r) => r.id === draft.roomId);
  return fieldsHtml(rooms, row?.data, 'room_');
}

function lecturersHtml(draft, lecturers) {
  const chosen = new Set(draft.lecturers.filter((l) => l.id).map((l) => l.id));
  const blocks = draft.lecturers.map((l, i) => {
    const row = l.id ? lecturers.rows.find((r) => r.id === l.id) : null;
    return `<div class="ws-detail-lecturer-block border-sunken" data-lecturer-idx="${i}">
      <div class="ws-detail-lecturer-head"><b>${escapeHtml(l.data?.name || row?.data?.name || 'Nový lektor')}</b>${row?.email ? ` <span class="catalog-muted">${escapeHtml(row.email)}</span>` : ''}
        <button type="button" class="win-btn" data-remove-lecturer="${i}" title="Odebrat lektora z workshopu (lektor v tabulce Lektoři zůstane)">✖ Odebrat</button></div>
      ${fieldsHtml(lecturers, l.data || row?.data, `lec${i}_`)}
    </div>`;
  }).join('');
  const options = lecturers.rows.filter((r) => !r.archived && !chosen.has(r.id))
    .map((r) => `<option value="${r.id}">${escapeHtml(r.data?.name || `#${r.id}`)}</option>`).join('');
  return `${blocks || '<p class="catalog-muted">Workshop zatím nemá lektora.</p>'}
    <div class="ws-detail-actions"><select class="win-select" id="wsDetailAddLecturer" aria-label="Přidat lektora"><option value="">➕ Přidat lektora…</option>${options}</select>
    <button type="button" class="win-btn" id="wsDetailNewLecturer">➕ Nový lektor</button></div>`;
}

/** Přečte rozepsané hodnoty lektorů z dialogu, aby přežily překreslení sekce (mazání pobytu až při uložení). */
function captureLecturers(draft, lecturers, { applyClearing = false } = {}) {
  for (const el of document.querySelectorAll('[data-lecturer-idx]')) {
    const l = draft.lecturers[Number(el.dataset.lecturerIdx)];
    if (l) l.data = readCatalogInputs(lecturers, el, { applyClearing });
  }
}

/**
 * Otevře detail workshopu. `rowKey` = `t:<termId>` / `w:<workshopId>`, `n:<workshopId>` = další termín
 * existujícího workshopu, `null` = nový workshop.
 * @param {string|null} rowKey
 * @param {object} ctx { details, getActiveFormId, requestJson, refreshAfterWrite, catalogsState, occupancy, deleteOrRestoreRow }
 */
export function openWorkshopDetail(rowKey, ctx) {
  const { details, getActiveFormId, requestJson, refreshAfterWrite, catalogsState } = ctx;
  const { workshops, terms, blocks, lecturers, rooms } = details;
  const addTermFor = /^n:\d+$/.test(String(rowKey)) ? Number(String(rowKey).slice(2)) : null;
  const boardRow = rowKey && !addTermFor ? findWorkshopBoardRow(details, rowKey) : null;
  const workshopId = addTermFor || boardRow?.workshopId;
  const workshop = workshopId ? workshops.rows.find((r) => r.id === workshopId) || null : null;
  const term = boardRow?.termId ? terms.rows.find((r) => r.id === boardRow.termId) : null;
  const draft = {
    roomId: term?.data?.room ? Number(term.data.room) : null,
    lecturers: (workshop?.data?.lecturers || []).map((id) => ({ id: Number(id), data: null }))
  };
  const taken = term ? (ctx.occupancy?.[term.id] ?? 0) : null;
  const lecturerList = draft.lecturers.map((l) => {
    const row = lecturers.rows.find((r) => r.id === l.id);
    return { name: row?.data?.name || '', photoId: row?.data?.photo_attachment_id };
  });
  const blockOptions = blocks.rows.filter((b) => !b.archived || b.id === term?.data?.block)
    .map((b) => `<option value="${b.id}" ${b.id === term?.data?.block ? 'selected' : ''}>${escapeHtml([b.data?.code, [b.data?.day, b.data?.part].filter(Boolean).join(' '), b.data?.time].filter(Boolean).join(' – '))}</option>`).join('');
  const roomOptions = rooms.rows.filter((r) => !r.archived || r.id === draft.roomId)
    .map((r) => `<option value="${r.id}" ${r.id === draft.roomId ? 'selected' : ''}>${escapeHtml([r.data?.code, r.data?.name].filter(Boolean).join(' – '))}</option>`).join('');

  const body = `<div class="ws-detail">
    ${renderWorkshopCardPreviewHtml(workshop?.data, lecturerList)}
    <fieldset class="ws-detail-section"><legend>🕒 Termín</legend>
      <div class="catalog-form-row"><label for="wsDetailBlock">Blok</label><select class="win-select" id="wsDetailBlock"><option value="">— bez termínu —</option>${blockOptions}</select></div>
      <div class="catalog-form-row"><label for="wsDetailCapacity">Kapacita</label><input type="number" step="1" min="0" class="win-input" id="wsDetailCapacity" value="${escapeHtml(term?.data?.capacity ?? '')}"></div>
      ${term ? `<div class="catalog-form-row"><label>Přihlášeno</label><span>${formatOccupancyCell(taken, term.data?.capacity, 'PLNO')}</span></div>` : ''}
      ${term ? '<div class="ws-detail-actions"><button type="button" class="win-btn" id="wsDetailAddTerm" title="Otevře nový termín tohoto workshopu (neuložené změny v tomto okně se zahodí)">➕ Přidat další termín…</button></div>' : ''}
    </fieldset>
    <fieldset class="ws-detail-section"><legend>🚪 Místnost</legend>
      <div class="catalog-form-row"><label for="wsDetailRoom">Místnost</label><select class="win-select" id="wsDetailRoom"><option value="">— bez místnosti —</option>${roomOptions}<option value="${NEW_ROOM}">➕ Nová místnost…</option></select></div>
      <div id="wsDetailRoomFields">${roomFieldsHtml(draft, rooms)}</div>
    </fieldset>
    <fieldset class="ws-detail-section" id="wsDetailWorkshop"><legend>🎤 Workshop</legend>${fieldsHtml(workshops, workshop?.data, 'ws_', ['lecturers'])}</fieldset>
    <fieldset class="ws-detail-section"><legend>👤 Lektoři</legend><div id="wsDetailLecturers">${lecturersHtml(draft, lecturers)}</div></fieldset>
  </div>`;

  const save = async () => {
    assertCatalogInputsValid();
    captureLecturers(draft, lecturers, { applyClearing: true });
    const roomEl = document.getElementById('wsDetailRoomFields');
    const workshopEl = document.getElementById('wsDetailWorkshop');
    const payload = {
      formId: getActiveFormId(),
      workshop: { id: workshop?.id ?? null, data: withoutFileKeys(readCatalogInputs({ columns: editableColumns(workshops, ['lecturers']) }, workshopEl), workshops.columns) },
      ...(workshopEl?.querySelector('[data-picker="attachments"]') ? { sharedAttachmentIds: readSharedAttachmentIds(workshopEl) } : {}),
      lecturers: draft.lecturers.map((l) => ({ id: l.id || null, data: l.data && withoutFileKeys(l.data, lecturers.columns) })),
      room: !draft.roomId ? null : draft.roomId === NEW_ROOM
        ? { data: readCatalogInputs(rooms, roomEl) }
        : { id: draft.roomId, data: readCatalogInputs(rooms, roomEl) },
      term: {
        id: term?.id ?? null,
        block: Number(document.getElementById('wsDetailBlock').value) || null,
        capacity: document.getElementById('wsDetailCapacity').value
      }
    };
    const saved = await requestJson(`${API}/workshop-detail?formId=${payload.formId}`, { method: 'POST', body: JSON.stringify(payload) });
    catalogsState.selectedRowId = saved.termId ? `t:${saved.termId}` : `w:${saved.workshopId}`;
    const cascaded = (saved.cascade || []).reduce((n, c) => n + c.count, 0);
    showActionToast(cascaded ? `Workshop uložen, název přepsán u ${cascaded} registrací` : (workshop ? 'Workshop uložen' : 'Workshop přidán'));
    await refreshAfterWrite();
  };

  // 🗑️ Smazat otevře potvrzení ve stejném dialogu (nezavírat), ↩️ Obnovit dialog zavře, jen když se povede.
  const removeButton = boardRow && ctx.deleteOrRestoreRow
    ? [{ label: boardRow.archived ? '↩️ Obnovit' : '🗑️ Smazat', onClick: async () => ((await ctx.deleteOrRestoreRow(rowKey)) ? undefined : false) }]
    : [];
  openCatalogDialog(workshop ? `${addTermFor ? 'Nový termín' : 'Workshop'} – ${workshop.data?.name || ''}` : 'Nový workshop', body, [
    { label: 'OK', primary: true, onClick: save },
    ...removeButton,
    { label: 'Storno' }
  ]);
  document.querySelector('.catalog-dialog')?.classList.add('ws-detail-dialog');
  wireDetail(draft, { lecturers, rooms });
  document.getElementById('wsDetailAddTerm')?.addEventListener('click', () => {
    closeCatalogDialog();
    openWorkshopDetail(`n:${workshop.id}`, ctx);
  });
}

function wireDetail(draft, { lecturers, rooms }) {
  const rerenderLecturers = () => {
    document.getElementById('wsDetailLecturers').innerHTML = lecturersHtml(draft, lecturers);
    wirePickers(document.getElementById('catalogDialogBody'));
  };
  document.getElementById('wsDetailRoom')?.addEventListener('change', (e) => {
    draft.roomId = e.target.value === NEW_ROOM ? NEW_ROOM : (Number(e.target.value) || null);
    document.getElementById('wsDetailRoomFields').innerHTML = roomFieldsHtml(draft, rooms);
  });
  const box = document.getElementById('wsDetailLecturers');
  box?.addEventListener('change', (e) => {
    if (e.target.id !== 'wsDetailAddLecturer' || !e.target.value) return;
    captureLecturers(draft, lecturers);
    draft.lecturers.push({ id: Number(e.target.value), data: null });
    rerenderLecturers();
  });
  box?.addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove-lecturer]');
    if (!remove && e.target.id !== 'wsDetailNewLecturer') return;
    captureLecturers(draft, lecturers);
    if (remove) draft.lecturers.splice(Number(remove.dataset.removeLecturer), 1);
    else draft.lecturers.push({ id: null, data: {} });
    rerenderLecturers();
  });
}
