// =============================================================================
//  MCAdmin Core: Shared Table Column Variable Picker (Email & Live Mail)
// =============================================================================

import { escapeHtml } from './api.js';
import { adminState, getHiddenColumnKeysForForm } from './state.js';

const focusTracker = {
  emailCompose: 'emailBodyInput',
  emailTpl: 'editTplBody',
  liveCompose: 'liveMailBodyInput',
  liveTpl: 'editLiveTplBody',
};

/**
 * Tracks the last focused Subject or Body input in Email and Live Mail tabs so
 * variable buttons / table-column dropdowns insert at the active cursor.
 */
export function initVariableFieldFocusTracking() {
  if (typeof document === 'undefined') return;
  const pairs = [
    ['emailSubjectInput', 'emailCompose'],
    ['emailBodyInput', 'emailCompose'],
    ['editTplSubject', 'emailTpl'],
    ['editTplBody', 'emailTpl'],
    ['liveMailSubjectInput', 'liveCompose'],
    ['liveMailBodyInput', 'liveCompose'],
    ['editLiveTplSubject', 'liveTpl'],
    ['editLiveTplBody', 'liveTpl'],
  ];
  for (const [elId, slot] of pairs) {
    const el = document.getElementById(elId);
    if (el && !el.dataset.varFocusBound) {
      el.dataset.varFocusBound = '1';
      el.addEventListener('focus', () => {
        focusTracker[slot] = elId;
      });
    }
  }
}

/**
 * Inserts `{{varName}}` at the current cursor selection of an input/textarea.
 * @param {HTMLInputElement|HTMLTextAreaElement|null} inputEl
 * @param {string} varName
 */
export function insertVariableIntoField(inputEl, varName) {
  if (!inputEl || !varName) return;
  const tag = `{{${varName}}}`;
  const start = inputEl.selectionStart;
  const end = inputEl.selectionEnd;
  const val = inputEl.value || '';
  if (start !== undefined && end !== undefined && start !== null) {
    inputEl.value = val.substring(0, start) + tag + val.substring(end);
    inputEl.selectionStart = inputEl.selectionEnd = start + tag.length;
  } else {
    inputEl.value = val + tag;
  }
  inputEl.focus?.();
}

/**
 * Resolves the target field for Email compose variable insertion (Subject or Body).
 * @param {string} varName
 */
export function insertEmailVariableSmart(varName) {
  if (typeof document === 'undefined' || !varName) return;
  const targetId = varName === 'qr_code' ? 'emailBodyInput' : (focusTracker.emailCompose || 'emailBodyInput');
  const el = document.getElementById(targetId) || document.getElementById('emailBodyInput');
  insertVariableIntoField(el, varName);
  window.onEmailContentChanged?.();
}

/**
 * Resolves the target field for Live Mail compose variable insertion (Subject or Body).
 * @param {string} varName
 */
export function insertLiveMailVariable(varName) {
  if (typeof document === 'undefined' || !varName) return;
  const el = document.getElementById(focusTracker.liveCompose || 'liveMailBodyInput') || document.getElementById('liveMailBodyInput');
  insertVariableIntoField(el, varName);
  window.onLiveMailContentChanged?.();
}

/**
 * Populates every `<select data-table-var-select="1">` with permitted columns (`availableColumns`),
 * grouping Form Studio custom fields separately from built-in table columns (ADR-003).
 */
export function populateTableVariableSelects() {
  if (typeof document === 'undefined') return;
  const selects = document.querySelectorAll('select[data-table-var-select="1"]');
  if (!selects.length) return;

  const hiddenKeys = getHiddenColumnKeysForForm(adminState.currentFormId);
  const allowed = (Array.isArray(adminState.availableColumns) ? adminState.availableColumns : []).filter((key) => !hiddenKeys.has(key));
  const metaList = Array.isArray(adminState.allMetaColumns) ? adminState.allMetaColumns : [];
  const metaMap = new Map(metaList.map((m) => [m.key, m]));

  const customCols = [];
  const standardCols = [];
  const workshopCatalogCols = [];
  for (const key of allowed) {
    const meta = metaMap.get(key) || { key, label: key, isCustom: false };
    if (meta.isCustom) customCols.push(meta);
    else standardCols.push(meta);

    const wsMatch = /^ws_block(\d+)$/.exec(key);
    if (wsMatch) {
      const n = wsMatch[1];
      workshopCatalogCols.push(
        { key: `${key}_lektor`, label: `Blok ${n} – lektor` },
        { key: `${key}_mistnost`, label: `Blok ${n} – místnost` },
        { key: `${key}_cas`, label: `Blok ${n} – čas` },
        { key: `${key}_kde`, label: `Blok ${n} – kde ji najdu` },
        { key: `${key}_popisek`, label: `Blok ${n} – název a lektor` },
        { key: `${key}_co_s_sebou`, label: `Blok ${n} – co si vzít s sebou` }
      );
    }
  }

  const renderOpts = (items) =>
    items.map((m) => `<option value="${escapeHtml(m.key)}">${escapeHtml(m.label)} ({{${escapeHtml(m.key)}}})</option>`).join('');

  const html = [
    '<option value="">➕ Z tabulky…</option>',
    customCols.length ? `<optgroup label="✨ Vlastní pole">${renderOpts(customCols)}</optgroup>` : '',
    standardCols.length ? `<optgroup label="📊 Sloupce tabulky">${renderOpts(standardCols)}</optgroup>` : '',
    workshopCatalogCols.length ? `<optgroup label="📚 Workshopy – číselníky">${renderOpts(workshopCatalogCols)}</optgroup>` : '',
  ].join('');

  selects.forEach((sel) => {
    sel.innerHTML = html;
    sel.value = '';
  });
}

/**
 * Handles `<select>` variable insertion in Email compose & Email template editor.
 * @param {HTMLSelectElement} selectEl
 */
export function onEmailTableVarSelect(selectEl) {
  if (!selectEl) return;
  const varName = String(selectEl.value || '').trim();
  selectEl.value = '';
  if (!varName) return;

  if (selectEl.id === 'emailTplTableVarSelect') {
    const el = document.getElementById(focusTracker.emailTpl || 'editTplBody') || document.getElementById('editTplBody');
    insertVariableIntoField(el, varName);
    return;
  }
  insertEmailVariableSmart(varName);
}

/**
 * Handles `<select>` variable insertion in Live Mail compose & template editor.
 * @param {HTMLSelectElement} selectEl
 */
export function onLiveMailTableVarSelect(selectEl) {
  if (!selectEl) return;
  const varName = String(selectEl.value || '').trim();
  selectEl.value = '';
  if (!varName) return;

  if (selectEl.id === 'liveMailTplTableVarSelect') {
    const el = document.getElementById(focusTracker.liveTpl || 'editLiveTplBody') || document.getElementById('editLiveTplBody');
    insertVariableIntoField(el, varName);
    return;
  }
  insertLiveMailVariable(varName);
}
