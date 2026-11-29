// ==========================================================================
//  Rozbalovací vizitky workshopů ve veřejném formuláři (epic #140, issue #144)
//  Izolováno od admin skriptů (ADR-005); veškerý dynamický text přes escapeHtml().
// ==========================================================================

import { escapeHtml } from './wizard-ui.js';

const DETAIL_KEYS = ['category', 'briefDescription', 'interactionRate', 'targetAudience', 'whatToBring', 'lecturerPhotoUrl'];
const CATEGORY_LABELS = { Lifestyle: 'Lifestyle', Testimonies: 'Svědectví', 'Bible gems': 'Biblické poklady', 'Hands on': 'Praktická dílna' };
const INTERACTION_LABELS = { Low: 'Nízká interakce', Moderate: 'Střední interakce', High: 'Vysoká interakce' };
const PHOTO_URL_RE = /^\/api\/public\/catalog-attachments\/\d+$/;
const WS_BLOCK_KEY_RE = /^ws_block\d+$/;
const rootStateMap = new WeakMap();

/**
 * Checks whether a workshop option metadata object contains at least one card detail.
 * @param {object|null|undefined} meta
 * @returns {boolean}
 */
export function hasWorkshopCardDetails(meta) {
  if (!meta || typeof meta !== 'object') return false;
  return DETAIL_KEYS.some((k) => String(meta[k] ?? '').trim().length > 0);
}

/**
 * Translates an internal workshop category code into a Czech display label.
 * @param {unknown} raw
 * @returns {string}
 */
export function formatCategoryLabel(raw) {
  const s = String(raw ?? '').trim();
  return CATEGORY_LABELS[s] || s;
}

/**
 * Translates an internal interaction rate code into a Czech display label.
 * @param {unknown} raw
 * @returns {string}
 */
export function formatInteractionLabel(raw) {
  const s = String(raw ?? '').trim();
  return INTERACTION_LABELS[s] || s;
}

/**
 * Validates and returns a safe public lecturer photo attachment URL, or ''.
 * @param {unknown} url
 * @returns {string}
 */
export function sanitizeLecturerPhotoUrl(url) {
  const s = String(url ?? '').trim();
  return PHOTO_URL_RE.test(s) ? s : '';
}

function getVisibleCardItems(field) {
  if (!field || !Array.isArray(field.optionsMeta)) return [];
  return field.optionsMeta.filter((m) => m && !(m.full && field.fullMode === 'hide') && hasWorkshopCardDetails(m));
}

/**
 * Renders HTML for a single workshop card with XSS escaping on all fields.
 * @param {object} meta
 * @param {{ isSelected?: boolean, canChoose?: boolean }} [opts={}]
 * @returns {string}
 */
export function renderWorkshopCardHtml(meta, { isSelected = false, canChoose = false } = {}) {
  if (!meta || typeof meta !== 'object') return '';
  const photoUrl = sanitizeLecturerPhotoUrl(meta.lecturerPhotoUrl);
  const title = String(meta.value || meta.label || '').trim();
  const lecturer = String(meta.lecturersLabel ?? '').trim();
  const category = formatCategoryLabel(meta.category);
  const interaction = formatInteractionLabel(meta.interactionRate);
  const brief = String(meta.briefDescription ?? '').trim();
  const audience = String(meta.targetAudience ?? '').trim();
  const bring = String(meta.whatToBring ?? '').trim();

  const photoHtml = photoUrl
    ? `<img class="ws-card-photo" src="${escapeHtml(photoUrl)}" alt="${escapeHtml(lecturer || title || 'Lektor')}" loading="lazy">`
    : '';
  const lecturerHtml = lecturer ? `<div class="ws-card-lecturer">${escapeHtml(lecturer)}</div>` : '';
  const badges = [
    category ? `<span class="ws-badge">${escapeHtml(category)}</span>` : '',
    interaction ? `<span class="ws-badge is-interaction">${escapeHtml(interaction)}</span>` : '',
  ].filter(Boolean);
  const metaRows = [
    audience ? `<div class="ws-card-meta-row"><strong>👥 Pro koho:</strong> ${escapeHtml(audience)}</div>` : '',
    bring ? `<div class="ws-card-meta-row"><strong>🎒 Co s sebou:</strong> ${escapeHtml(bring)}</div>` : '',
  ].filter(Boolean);
  const chooseHtml = canChoose && !meta.full && !isSelected && meta.value
    ? `<button type="button" class="ws-card-choose-btn" data-ws-choose="${escapeHtml(meta.value)}">Vybrat workshop</button>`
    : '';

  return `<article class="ws-card${isSelected ? ' is-selected' : ''}">
    <div class="ws-card-header">${photoHtml}<div class="ws-card-head-text"><div class="ws-card-title">${escapeHtml(title)}</div>${lecturerHtml}</div></div>
    ${badges.length ? `<div class="ws-card-badges">${badges.join('')}</div>` : ''}
    ${brief ? `<p class="ws-card-brief">${escapeHtml(brief)}</p>` : ''}
    ${metaRows.length ? `<div class="ws-card-meta">${metaRows.join('')}</div>` : ''}
    ${chooseHtml}
  </article>`;
}

/**
 * Renders the collapsible workshop panel HTML (selected card or all visible cards).
 * @param {object} field
 * @param {{ selectedValue?: string, showAll?: boolean, isLocked?: boolean }} [opts={}]
 * @returns {string}
 */
export function renderBlockWorkshopPanelHtml(field, { selectedValue = '', showAll = false, isLocked = false } = {}) {
  const items = getVisibleCardItems(field);
  if (!items.length) return '';

  const selectedStr = String(selectedValue ?? '').trim();
  const selectedItem = selectedStr ? items.find((m) => m.value === selectedStr) : null;
  const canChoose = !isLocked;

  if (selectedItem && !showAll) {
    const cardHtml = renderWorkshopCardHtml(selectedItem, { isSelected: true, canChoose });
    const switchBtn = items.length > 1
      ? `<button type="button" class="ws-cards-mode-btn" data-ws-show-all="1">Zobrazit všechny workshopy (${items.length})</button>`
      : '';
    return `${cardHtml}${switchBtn}`;
  }

  const cardsHtml = items
    .map((m) => renderWorkshopCardHtml(m, { isSelected: Boolean(selectedStr && m.value === selectedStr), canChoose }))
    .join('');
  const backBtn = selectedItem
    ? '<button type="button" class="ws-cards-mode-btn" data-ws-show-selected="1">Zobrazit jen vybraný</button>'
    : '';
  return `${cardsHtml}${backBtn}`;
}

function getSelectEl(form, fieldItem, key) {
  return form.elements?.[key] || fieldItem.querySelector?.('select') || null;
}

function renderRoot(form, state) {
  const { field, fieldItem, toggleBtn, panel } = state;
  const selectEl = getSelectEl(form, fieldItem, field.key);
  const selectedValue = String(selectEl?.value ?? '').trim();
  const isLocked = Boolean(fieldItem.classList?.contains('lg-rule-locked') || selectEl?.disabled);
  const items = getVisibleCardItems(field);
  const hasSelected = Boolean(selectedValue && items.some((m) => m.value === selectedValue));
  toggleBtn.textContent = !panel.hidden
    ? '🔼 Skrýt detaily workshopů'
    : (hasSelected ? '📖 Detail vybraného workshopu' : `📖 Detaily workshopů (${items.length})`);
  panel.innerHTML = renderBlockWorkshopPanelHtml(field, { selectedValue, showAll: state.showAll, isLocked });
}

/**
 * Attaches collapsible workshop detail cards to ws_block* fields that have card metadata.
 * @param {HTMLFormElement|null} form
 * @param {Array<object>} [fields=[]]
 */
export function enhanceWorkshopCards(form, fields = []) {
  if (!form || typeof form.querySelectorAll !== 'function') return;
  if (!Array.isArray(fields) || typeof document === 'undefined' || typeof document.createElement !== 'function') return;

  for (const field of fields) {
    if (!field || !WS_BLOCK_KEY_RE.test(String(field.key || '')) || !getVisibleCardItems(field).length) continue;
    const fieldItem = form.querySelector?.(`.field-item[data-field-key="${field.key}"]`);
    if (!fieldItem || fieldItem.querySelector?.('.ws-cards-root')) continue;

    const root = document.createElement('div');
    root.className = 'ws-cards-root';
    root.dataset.wsField = field.key;
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ws-cards-toggle-btn';
    toggleBtn.setAttribute('aria-expanded', 'false');
    const panel = document.createElement('div');
    panel.className = 'ws-cards-panel';
    panel.hidden = true;
    root.appendChild(toggleBtn);
    root.appendChild(panel);

    const errEl = fieldItem.querySelector?.(`#err-${field.key}`);
    if (errEl && typeof fieldItem.insertBefore === 'function') fieldItem.insertBefore(root, errEl);
    else fieldItem.appendChild?.(root);

    const state = { field, fieldItem, toggleBtn, panel, showAll: false };
    rootStateMap.set(root, state);

    toggleBtn.addEventListener?.('click', () => {
      panel.hidden = !panel.hidden;
      toggleBtn.setAttribute?.('aria-expanded', panel.hidden ? 'false' : 'true');
      root.classList?.toggle('is-open', !panel.hidden);
      renderRoot(form, state);
    });

    panel.addEventListener?.('click', (e) => {
      if (e.target?.closest?.('[data-ws-show-all]')) { state.showAll = true; renderRoot(form, state); return; }
      if (e.target?.closest?.('[data-ws-show-selected]')) { state.showAll = false; renderRoot(form, state); return; }
      const chooseBtn = e.target?.closest?.('[data-ws-choose]');
      if (!chooseBtn || fieldItem.classList?.contains('lg-rule-locked')) return;
      const selectEl = getSelectEl(form, fieldItem, field.key);
      const val = chooseBtn.getAttribute?.('data-ws-choose') ?? chooseBtn.dataset?.wsChoose ?? '';
      if (!selectEl || selectEl.disabled || !val) return;
      selectEl.value = val;
      selectEl._lgSync?.();
      if (typeof Event === 'function' && typeof selectEl.dispatchEvent === 'function') {
        selectEl.dispatchEvent(new Event('input', { bubbles: true }));
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
      state.showAll = false;
      renderRoot(form, state);
    });

    renderRoot(form, state);
  }
}

/**
 * Re-renders workshop detail cards to match current select values and lock states.
 * @param {HTMLFormElement|null} form
 * @param {Array<object>} [fields=[]]
 */
export function syncWorkshopCards(form, fields = []) {
  if (!form || typeof form.querySelectorAll !== 'function') return;
  const fieldMap = new Map(Array.isArray(fields) ? fields.map((f) => [f.key, f]) : []);
  form.querySelectorAll('.ws-cards-root').forEach((root) => {
    const state = rootStateMap.get(root);
    if (!state) return;
    if (fieldMap.has(state.field.key)) state.field = fieldMap.get(state.field.key);
    renderRoot(form, state);
  });
}

/**
 * Collapses and resets all workshop detail card panels after form reset.
 * @param {HTMLFormElement|null} form
 * @param {Array<object>} [fields=[]]
 */
export function resetWorkshopCards(form, fields = []) {
  if (!form || typeof form.querySelectorAll !== 'function') return;
  form.querySelectorAll('.ws-cards-root').forEach((root) => {
    const state = rootStateMap.get(root);
    if (!state) return;
    state.showAll = false;
    state.panel.hidden = true;
    state.toggleBtn.setAttribute?.('aria-expanded', 'false');
    root.classList?.remove('is-open');
  });
  syncWorkshopCards(form, fields);
}
