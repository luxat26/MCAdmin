// ==========================================================================
//  Form Studio: editor schématu lektorského portálu /lektori (issue #173, epic #174).
//  Pole portálu = sloupce číselníků Lektoři / Workshopy; „Nová otázka“ založí
//  sloupec i pole v jedné serverové tx() (PUT /api/admin/lecturer-portal/schema).
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { openModal, closeModal } from '../admin/core/window-manager.js';
import { hasStudioManagePerm, studio } from './studio-state.js';

/** Hodnota položky „🎤 Lektorský portál“ ve výběru formulářů studia. */
export const PORTAL_SELECT_VALUE = '__lecturer_portal__';
const PORTAL_PATH = '/lektori';
const MODAL_ID = 'portalFieldModalBackdrop';

const ENTITIES = [['lecturer', 'portalLecturerTbody'], ['workshop', 'portalWorkshopTbody']];
const CATALOG_NAMES = { lecturer: 'Lektoři', workshop: 'Workshopy' };
const TYPE_LABELS = {
  text: 'Krátký text', textarea: 'Dlouhý text', number: 'Číslo', select: 'Výběr (bubliny)', yes_no: 'Ano / Ne',
  choice_cards: 'Výběr (karty)', slots: 'Časové bloky', equipment: 'Technika', photo: 'Fotka', attachments: 'Přílohy',
  stay: 'Pobyt (příjezd – odjezd)', stay_type: 'Délka pobytu (celý MC / otočka)', meals: 'Výběr jídel',
  capacity: 'Kapacita (posuvník)',
};
const NEW_FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'yes_no', 'choice_cards'];
const EDITABLE_OPTION_TYPES = new Set(['select', 'choice_cards', 'slots', 'equipment']);
// Pevné typy se nedají znovu přidat (mají vazbu na konkrétní sloupec) → jen skrýt, ne odebrat.
const FIXED_TYPES = new Set(['photo', 'attachments', 'equipment', 'stay', 'stay_type', 'meals', 'capacity']);
const isMandatory = (f) => f.key === 'name';

// `dirty` = neuložené změny; bez nich se schéma při každém otevření načte znovu (změny jiného admina).
const portal = { schema: null, formId: null, active: false, editing: null, dirty: false, loadSeq: 0 };
const currentStudioFormId = () => Number(studio.currentForm?.id) || null;

// ------------------------------------------------------------ Pure helpers ----
// Znak `|` uvnitř textu se zapisuje jako `\|`, aby nerozdělil řádek na části (#174).
const escapePipe = (s) => String(s).replace(/\|/g, '\\|');
// Bez lookbehind (starší Safari): `\|` se dočasně nahradí znakem NUL, který v textarea nebývá.
const splitOptionLine = (line) => line.replace(/\\\|/g, '\u0000').split('|').map((s) => s.replace(/\u0000/g, '|').trim());

/**
 * Možnosti → text pro textarea: řádek „hodnota | popisek CS | popisek EN | popis CS | popis EN“ (prázdné konce vynechá).
 * @param {{ value: string, label?: { cs?: string, en?: string }, desc?: { cs?: string, en?: string } }[]} options
 * @returns {string}
 */
export function formatPortalOptionsText(options = []) {
  return options.map((o) => {
    const parts = [o.value, o.label?.cs === o.value ? '' : (o.label?.cs || ''), o.label?.en || '', o.desc?.cs || '', o.desc?.en || ''];
    while (parts.length > 1 && !parts.at(-1)) parts.pop();
    return parts.map(escapePipe).join(' | ');
  }).join('\n');
}

/**
 * Text z textarea → možnosti schématu (prázdný český popisek = hodnota).
 * @param {string} text
 * @returns {{ value: string, label: { cs: string, en: string }, desc: { cs: string, en: string } }[]}
 */
export function parsePortalOptionsText(text) {
  return String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const [value = '', cs = '', en = '', descCs = '', descEn = ''] = splitOptionLine(line);
    return { value, label: { cs: cs || value, en }, desc: { cs: descCs, en: descEn } };
  }).filter((o) => o.value);
}

/**
 * Posune pole o jedno místo v rámci své sekce (prohodí `order` se sousedem).
 * @param {object[]} fields @param {'lecturer'|'workshop'} entity @param {string} key @param {-1|1} dir
 * @returns {boolean} true, když se pořadí změnilo
 */
export function movePortalField(fields, entity, key, dir) {
  const list = fields.filter((f) => f.entity === entity).sort((a, b) => a.order - b.order);
  const i = list.findIndex((f) => f.key === key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return false;
  [list[i].order, list[j].order] = [list[j].order, list[i].order];
  return true;
}

// ---------------------------------------------------------------- Server ----
async function portalAdminFetch(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Chyba serveru při práci s lektorským portálem');
  return data;
}

async function loadSchema(formId = currentStudioFormId(), seq = portal.loadSeq) {
  const qs = formId ? `formId=${encodeURIComponent(formId)}&_t=${Date.now()}` : `_t=${Date.now()}`;
  const data = await portalAdminFetch(`/api/admin/lecturer-portal/schema?${qs}`);
  if (seq !== portal.loadSeq) return false;
  portal.schema = { fields: data.fields || [], isOpen: data.isOpen !== false };
  portal.formId = formId;
  portal.dirty = false;
  return true;
}

async function putSchema() {
  const formId = currentStudioFormId();
  const body = formId ? { formId, fields: portal.schema.fields } : { fields: portal.schema.fields };
  const data = await portalAdminFetch('/api/admin/lecturer-portal/schema', { method: 'PUT', body });
  portal.schema = { fields: data.fields || [], isOpen: data.isOpen !== false };
  portal.formId = formId;
  portal.dirty = false;
}

// ------------------------------------------------------------- Rendering ----
const findField = (entity, key) => portal.schema?.fields.find((f) => f.entity === entity && f.key === key);

/**
 * Řádek nadpisu bloku (sekce) nad polem, které blok otevírá; nadpis CS/EN se upravuje přímo v řádku.
 * @param {{ entity: string, key: string, block?: { cs?: string, en?: string } }} f
 * @returns {string} prázdný řetězec, když pole blok neotevírá
 */
export function renderPortalBlockRow(f) {
  if (!f.block?.cs && !f.block?.en) return '';
  const input = (lang) => `<input type="text" class="win-input portal-label-input" data-prop="block.${lang}" maxlength="200" aria-label="Nadpis bloku ${lang.toUpperCase()}" value="${escapeHtml(f.block?.[lang] || '')}">`;
  return `<tr class="portal-block-row" data-entity="${escapeHtml(f.entity)}" data-key="${escapeHtml(f.key)}">
      <td colspan="3">▸ Blok</td><td>${input('cs')}</td><td>${input('en')}</td><td></td>
    </tr>`;
}

function renderRow(f) {
  const mandatory = isMandatory(f);
  const attrs = `data-entity="${escapeHtml(f.entity)}" data-key="${escapeHtml(f.key)}"`;
  const lockTitle = mandatory ? ' disabled title="Název je vždy zobrazený a povinný"' : '';
  return `${renderPortalBlockRow(f)}
    <tr ${attrs} class="${f.visible ? '' : 'portal-row-hidden'}">
      <td class="studio-col-check"><input type="checkbox" class="win-checkbox" data-prop="visible" aria-label="Zobrazit"${f.visible ? ' checked' : ''}${lockTitle}></td>
      <td class="studio-col-check"><input type="checkbox" class="win-checkbox" data-prop="required" aria-label="Povinné"${f.required ? ' checked' : ''}${lockTitle || (f.visible ? '' : ' disabled')}></td>
      <td class="studio-col-type"><span class="badge-tag">${escapeHtml(TYPE_LABELS[f.type] || f.type)}</span></td>
      <td><input type="text" class="win-input portal-label-input" data-prop="label.cs" maxlength="200" aria-label="Popisek CS" value="${escapeHtml(f.label?.cs || '')}"></td>
      <td><input type="text" class="win-input portal-label-input" data-prop="label.en" maxlength="200" aria-label="Popisek EN" value="${escapeHtml(f.label?.en || '')}"></td>
      <td class="studio-col-actions">
        <button type="button" class="win-btn portal-row-btn" data-action="up" title="Posunout výš">▲</button>
        <button type="button" class="win-btn portal-row-btn" data-action="down" title="Posunout níž">▼</button>
        <button type="button" class="win-btn portal-row-btn" data-action="edit" title="Upravit nápovědu, možnosti a detaily">✏️</button>
      </td>
    </tr>`;
}

function renderPortalTables() {
  for (const [entity, tbodyId] of ENTITIES) {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) continue;
    const rows = portal.schema.fields.filter((f) => f.entity === entity).sort((a, b) => a.order - b.order);
    tbody.innerHTML = rows.map(renderRow).join('');
  }
}

/** Topbar (odkaz, stav) a hlavička ročníku v režimu portálu. */
export function updateLecturerPortalHeader() {
  const shareUrlEl = document.getElementById('participantShareUrl');
  if (shareUrlEl) shareUrlEl.textContent = `${window.location.origin}${PORTAL_PATH}`;
  const btn = document.getElementById('quickStatusToggleBtn');
  if (btn && portal.schema) {
    const isOpen = portal.schema.isOpen;
    btn.textContent = isOpen ? '🟢 Otevřeno' : '🔴 Uzavřeno';
    btn.classList.toggle('is-open', isOpen);
    btn.classList.toggle('is-closed', !isOpen);
  }
  const badge = document.getElementById('portalEditionBadge');
  if (badge) {
    const form = studio.currentForm;
    if (form) {
      const editionNote = form.is_current_edition
        ? '⭐ Aktuální ročník (živě na /lektori)'
        : '⚠️ Jiný než aktuální ročník – /lektori běží nad aktuálním ročníkem';
      badge.textContent = `[${form.title} (#${form.id})] · ${editionNote}`;
      badge.classList.toggle('is-non-current', !form.is_current_edition);
    } else {
      badge.textContent = '';
      badge.classList.remove('is-non-current');
    }
  }
}

function setPortalMode(active) {
  portal.active = active;
  const builder = document.getElementById('builderModeView');
  const view = document.getElementById('lecturerPortalView');
  if (builder) builder.hidden = active;
  if (view) view.hidden = !active;
  const sheet = document.querySelector('.studio-topbar-sheet');
  if (sheet) sheet.hidden = active;
}

// ------------------------------------------------------------ Public API ----
export const isLecturerPortalActive = () => portal.active;

/** Přepne studio do editoru portálu a načte schéma ze serveru. */
export async function showLecturerPortalEditor() {
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění spravovat formuláře', 'error');
    return false;
  }
  const seq = ++portal.loadSeq;
  const formId = currentStudioFormId();
  const editionChanged = formId !== portal.formId;
  try {
    if (!portal.schema || !portal.dirty || editionChanged) {
      const ok = await loadSchema(formId, seq);
      if (!ok || seq !== portal.loadSeq) return false;
    }
  } catch (err) {
    if (seq !== portal.loadSeq) return false;
    if (editionChanged) { portal.schema = null; portal.formId = null; portal.dirty = false; }
    showActionToast(err.message, 'error');
    if (!portal.schema) return false;
  }
  if (seq !== portal.loadSeq) return false;
  setPortalMode(true);
  renderPortalTables();
  updateLecturerPortalHeader();
  if (portal.dirty) showActionToast('Máte neuložené změny portálu – uložte je tlačítkem 💾 Uložit portál');
  return true;
}

/** Vrátí studio do editoru běžného formuláře (neuložené změny portálu zůstanou v paměti). */
export function hideLecturerPortalEditor() {
  portal.loadSeq++;
  setPortalMode(false);
}

export async function saveLecturerPortalSchema() {
  if (!portal.schema || portal.saving) return;
  const btn = el('portalSaveBtn');
  portal.saving = true;
  if (btn) btn.disabled = true;
  try {
    await putSchema();
    renderPortalTables();
    showActionToast('Lektorský portál uložen – změny platí na /lektori');
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    portal.saving = false;
    if (btn) btn.disabled = false;
  }
}

export async function toggleLecturerPortalOpen() {
  if (!portal.schema || portal.toggling) return;
  const btn = el('quickStatusToggleBtn');
  const formId = currentStudioFormId();
  const body = formId ? { formId, isOpen: !portal.schema.isOpen } : { isOpen: !portal.schema.isOpen };
  portal.toggling = true;
  if (btn) btn.disabled = true;
  try {
    const data = await portalAdminFetch('/api/admin/lecturer-portal/status', { method: 'PATCH', body });
    portal.schema.isOpen = data.isOpen;
    updateLecturerPortalHeader();
    showActionToast(data.isOpen ? 'Lektorský portál otevřen' : 'Lektorský portál uzavřen');
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    portal.toggling = false;
    if (btn) btn.disabled = false;
  }
}

export function openLecturerPortalPreview() {
  window.open(PORTAL_PATH, '_blank');
}

// ----------------------------------------------------------------- Modal ----
const el = (id) => document.getElementById(id);

function syncModalTypeUi(type) {
  const optionsGroup = el('pfOptionsGroup');
  if (optionsGroup) optionsGroup.hidden = !EDITABLE_OPTION_TYPES.has(type);
  const wordsGroup = el('pfMaxWordsGroup');
  if (wordsGroup) wordsGroup.hidden = type !== 'textarea';
}

function fillModal(field, { isNew }) {
  el('pfModalTitle').textContent = isNew ? 'Nová otázka lektorského portálu' : `Upravit pole: ${field.label?.cs || field.key}`;
  el('pfEntity').value = field.entity;
  el('pfEntity').disabled = !isNew;
  el('pfType').innerHTML = (isNew ? NEW_FIELD_TYPES : [field.type])
    .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(TYPE_LABELS[t] || t)}</option>`).join('');
  el('pfType').value = field.type;
  el('pfType').disabled = !isNew;
  el('pfKeyInfo').textContent = isNew
    ? 'Uložením se založí nový sloupec v číselníku a otázka se hned objeví na /lektori.'
    : `Sloupec v číselníku ${CATALOG_NAMES[field.entity]}: ${field.key}`;
  for (const [id, path] of [['pfLabelCs', 'label.cs'], ['pfLabelEn', 'label.en'], ['pfBlockCs', 'block.cs'], ['pfBlockEn', 'block.en'], ['pfHelpCs', 'help.cs'], ['pfHelpEn', 'help.en'], ['pfPlaceholderCs', 'placeholder.cs'], ['pfPlaceholderEn', 'placeholder.en']]) {
    const [group, lang] = path.split('.');
    el(id).value = field[group]?.[lang] || '';
  }
  el('pfOptions').value = formatPortalOptionsText(field.options || []);
  el('pfMaxWords').value = field.maxWords || '';
  el('pfVisible').checked = field.visible !== false;
  el('pfRequired').checked = Boolean(field.required);
  el('pfVisible').disabled = isMandatory(field) && !isNew;
  el('pfRequired').disabled = isMandatory(field) && !isNew;
  el('pfRemoveBtn').hidden = isNew || isMandatory(field) || FIXED_TYPES.has(field.type);
  el('pfSubmitBtn').textContent = isNew ? '💾 Vytvořit otázku' : '✔ Použít';
  syncModalTypeUi(field.type);
}

export function openLecturerPortalFieldModal(entity, key) {
  const field = findField(entity, key);
  if (!field) return;
  portal.editing = { isNew: false, entity, key };
  fillModal(field, { isNew: false });
  openModal(MODAL_ID);
}

export function openNewLecturerPortalQuestion() {
  if (!portal.schema) return;
  portal.editing = { isNew: true };
  fillModal({ entity: 'workshop', type: 'text', visible: true, required: false, options: [] }, { isNew: true });
  openModal(MODAL_ID);
}

export function closeLecturerPortalFieldModal() {
  portal.editing = null;
  closeModal(MODAL_ID);
}

function readModal(base) {
  const type = el('pfType').value;
  const maxWords = Number(el('pfMaxWords').value);
  return {
    ...base,
    entity: el('pfEntity').value,
    type,
    visible: el('pfVisible').checked,
    required: el('pfVisible').checked && el('pfRequired').checked,
    label: { cs: el('pfLabelCs').value.trim(), en: el('pfLabelEn').value.trim() },
    block: { cs: el('pfBlockCs').value.trim(), en: el('pfBlockEn').value.trim() },
    help: { cs: el('pfHelpCs').value.trim(), en: el('pfHelpEn').value.trim() },
    placeholder: { cs: el('pfPlaceholderCs').value.trim(), en: el('pfPlaceholderEn').value.trim() },
    options: EDITABLE_OPTION_TYPES.has(type) ? parsePortalOptionsText(el('pfOptions').value) : (base.options || []),
    maxWords: type === 'textarea' && maxWords > 0 ? maxWords : null,
  };
}

export async function submitLecturerPortalFieldModal(event) {
  event?.preventDefault?.();
  const editing = portal.editing;
  if (!editing || !portal.schema) return;
  if (!el('pfLabelCs').value.trim()) {
    showActionToast('Vyplňte český popisek', 'error');
    return;
  }

  if (!editing.isNew) {
    const field = findField(editing.entity, editing.key);
    if (field) Object.assign(field, readModal(field), { entity: field.entity, type: field.type, key: field.key });
    if (field && isMandatory(field)) Object.assign(field, { visible: true, required: true });
    portal.dirty = true;
    closeLecturerPortalFieldModal();
    renderPortalTables();
    showActionToast('Změna připravena – uložte ji tlačítkem 💾 Uložit portál');
    return;
  }

  if (portal.saving) return;
  const fields = portal.schema.fields;
  const draft = readModal({ key: '', order: Math.max(0, ...fields.map((f) => f.order || 0)) + 10 });
  const btn = el('pfSubmitBtn');
  portal.saving = true;
  if (btn) btn.disabled = true;
  fields.push(draft);
  try {
    await putSchema(); // jedna tx(): sloupec v číselníku + pole ve schématu (uloží i ostatní neuložené změny)
    closeLecturerPortalFieldModal();
    renderPortalTables();
    showActionToast(`Otázka „${draft.label.cs}“ přidána do portálu i číselníku ${CATALOG_NAMES[draft.entity]}`);
  } catch (err) {
    const idx = fields.indexOf(draft);
    if (idx >= 0) fields.splice(idx, 1);
    showActionToast(err.message, 'error');
  } finally {
    portal.saving = false;
    if (btn) btn.disabled = false;
  }
}

export function removeLecturerPortalField() {
  const editing = portal.editing;
  if (!editing || editing.isNew) return;
  const field = findField(editing.entity, editing.key);
  if (!field || isMandatory(field) || FIXED_TYPES.has(field.type)) return;
  const idx = portal.schema.fields.indexOf(field);
  if (idx >= 0) portal.schema.fields.splice(idx, 1);
  portal.dirty = true;
  closeLecturerPortalFieldModal();
  renderPortalTables();
  showActionToast(`Pole „${field.label.cs}“ odebráno z portálu (sloupec v číselníku zůstává) – uložte tlačítkem 💾 Uložit portál`);
}

// ------------------------------------------------------- Event wiring ----
function onTableChange(e) {
  const input = e.target;
  const tr = input.closest?.('tr[data-key]');
  const prop = input.getAttribute?.('data-prop');
  if (!tr || !prop) return;
  const field = findField(tr.dataset.entity, tr.dataset.key);
  if (!field) return;
  portal.dirty = true;
  if (prop === 'visible' || prop === 'required') {
    field[prop] = input.checked;
    if (!field.visible) field.required = false;
    renderPortalTables();
    return;
  }
  const [group, lang] = prop.split('.');
  field[group] = { ...(field[group] || {}), [lang]: input.value.trim() };
  // Smazaný nadpis bloku (CS i EN) blok zruší – řádek bloku zmizí.
  if (group === 'block' && !field.block.cs && !field.block.en) renderPortalTables();
}

function onTableClick(e) {
  const btn = e.target.closest?.('button[data-action]');
  const tr = btn?.closest('tr[data-key]');
  if (!tr) return;
  const { entity, key } = tr.dataset;
  const action = btn.getAttribute('data-action');
  if (action === 'edit') openLecturerPortalFieldModal(entity, key);
  else if (movePortalField(portal.schema.fields, entity, key, action === 'up' ? -1 : 1)) {
    portal.dirty = true;
    renderPortalTables();
  }
}

/** Napojí ovládání editoru portálu (volá se jednou při startu studia). */
export function initLecturerPortalStudio() {
  const view = el('lecturerPortalView');
  view?.addEventListener('change', onTableChange);
  view?.addEventListener('click', onTableClick);
  el('portalSaveBtn')?.addEventListener('click', saveLecturerPortalSchema);
  el('portalNewQuestionBtn')?.addEventListener('click', openNewLecturerPortalQuestion);
  el('pfForm')?.addEventListener('submit', submitLecturerPortalFieldModal);
  el('pfType')?.addEventListener('change', (e) => syncModalTypeUi(e.target.value));
  el('pfCancelBtn')?.addEventListener('click', closeLecturerPortalFieldModal);
  el('pfCloseBtn')?.addEventListener('click', closeLecturerPortalFieldModal);
  el('pfRemoveBtn')?.addEventListener('click', removeLecturerPortalField);
}
