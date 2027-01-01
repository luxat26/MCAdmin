// =============================================================================
//  Win98 Admin Module: Dialogy číselníků (řádky, sloupce, tabulky, archivace/mazání)
//  Vyčleněno z catalogs.js pro zachování modulů pod 600 řádky.
// =============================================================================

import {
  escapeHtml,
  showActionToast,
  adminState,
  openModal,
  closeModal
} from '../core/index.js';
import { showCatalogColumnsDialog } from './catalog-columns.js';
import { isImpactCatalog, renderImpactBodyHtml, impactDialogButtons, mailableImpactBlocks } from './catalog-impact-modal.js';
import { pickerInputHtml, readPickerValue, withoutFileKeys, clearedPickerKeys, pickerInputsError, wirePickers } from './catalog-pickers.js';

const API = '/api/admin/catalogs';
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

let getCtx = () => ({});

/**
 * Registruje přístup ke sdílenému kontextu okna Číselníky.
 * @param {() => object} fn
 */
export function setCatalogDialogsContext(fn) {
  if (typeof fn === 'function') getCtx = fn;
}

/** Mění se s každým otevřením i zavřením dialogu: pozdní odpověď nesmí otevřít ani zavřít jiný dialog, než ke kterému patří. */
let dialogSeq = 0;

/** Vrací test, jestli od teď nikdo nezavřel okno, nepřepnul tabulku ani neotevřel či nezavřel dialog. */
function watchDialog(seq = dialogSeq) {
  const { catalogsState } = getCtx();
  const id = catalogsState.currentId;
  return () => seq === dialogSeq && id === catalogsState.currentId && document.getElementById('catalogsModalBackdrop')?.style?.display !== 'none';
}

/**
 * Zavře sdílený dialog číselníků.
 */
export function closeCatalogDialog() {
  dialogSeq++;
  closeModal('catalogDialogBackdrop');
}

/**
 * Zobrazí chybové/varovné hlášení uvnitř otevřeného dialogu číselníků.
 * @param {string} message
 */
export function showCatalogDialogWarn(message) {
  const box = document.getElementById('catalogDialogWarn');
  if (box) box.innerHTML = message ? `<div class="catalog-warn">${escapeHtml(message)}</div>` : '';
}

/**
 * Otevře sdílený dialog. Tlačítko s onClick vracejícím false nechá dialog otevřený.
 * @param {string} title
 * @param {string} bodyHtml
 * @param {Array<{ label: string, primary?: boolean, onClick?: () => unknown }>} buttons
 */
export function openCatalogDialog(title, bodyHtml, buttons) {
  const seq = ++dialogSeq;
  document.querySelector('.catalog-dialog')?.classList.remove('ws-detail-dialog');
  document.getElementById('catalogDialogTitle').textContent = title;
  document.getElementById('catalogDialogBody').innerHTML = bodyHtml + '<div id="catalogDialogWarn"></div>';
  const foot = document.getElementById('catalogDialogFoot');
  foot.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'win-btn' + (b.primary ? ' btn-default' : '');
    el.textContent = b.label;
    el.addEventListener('click', async () => {
      el.disabled = true;
      try {
        if (b.onClick && (await b.onClick()) === false) return;
        if (seq === dialogSeq) closeCatalogDialog();
      } catch (err) {
        if (seq === dialogSeq) showCatalogDialogWarn(err.message);
        else showActionToast(err.message, 'error');
      } finally {
        el.disabled = false;
      }
    });
    foot.appendChild(el);
  }
  wirePickers(document.getElementById('catalogDialogBody'));
  openModal('catalogDialogBackdrop');
  const first = document.querySelector('#catalogDialogBody input:not([type=checkbox]), #catalogDialogBody select, #catalogDialogBody textarea');
  if (first) first.focus();
}

/**
 * HTML vstupu pro sloupec číselníku (podle typu). `idPrefix` odliší stejné klíče z více tabulek v jednom dialogu.
 * @param {object} column
 * @param {unknown} value
 * @param {string} [idPrefix='']
 */
export function catalogInputHtml(column, value, idPrefix = '') {
  const { lookupDetail, catalogRowLabel } = getCtx();
  const id = `catalogField_${escapeHtml(idPrefix)}${escapeHtml(column.key)}`;
  const k = `data-k="${escapeHtml(column.key)}"`;
  const picker = pickerInputHtml(column, value, id, k, { attachments: lookupDetail(column.catalogId)?.attachments });
  if (picker !== null) return picker;
  switch (column.type) {
    case 'bool':
      return `<input type="checkbox" class="win-checkbox" id="${id}" ${k} ${value ? 'checked' : ''}>`;
    case 'number':
      return `<input type="number" step="any" class="win-input" id="${id}" ${k} value="${escapeHtml(value ?? '')}">`;
    case 'select':
      return `<select class="win-select" id="${id}" ${k}><option value="">— nevybráno —</option>${(column.options || []).map((o) => `<option ${o === value ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
    case 'link': {
      const target = lookupDetail(column.linkCatalogId);
      const chosen = new Set(column.multi ? (value || []) : (isEmpty(value) ? [] : [value]));
      const options = (target?.rows || []).filter((r) => !r.archived || chosen.has(r.id));
      const labelOf = (r) => escapeHtml(catalogRowLabel(target, r, lookupDetail));
      if (column.multi) {
        return `<div class="catalog-multi border-sunken" id="${id}" ${k} data-multi="1">${options.map((r) => `
          <label class="win-checkbox-label"><input type="checkbox" class="win-checkbox" value="${r.id}" ${chosen.has(r.id) ? 'checked' : ''}><span>${labelOf(r)}</span></label>`).join('') || '<span class="catalog-muted">Cílová tabulka je prázdná.</span>'}</div>`;
      }
      return `<select class="win-select" id="${id}" ${k}><option value="">— vyber —</option>${options.map((r) => `<option value="${r.id}" ${chosen.has(r.id) ? 'selected' : ''}>${labelOf(r)}</option>`).join('')}</select>`;
    }
    case 'textarea':
      return `<textarea class="win-input" rows="4" maxlength="4000" id="${id}" ${k}>${escapeHtml(value ?? '')}</textarea>`;
    default:
      return `<input type="text" class="win-input" id="${id}" ${k} value="${escapeHtml(value ?? '')}" maxlength="500">`;
  }
}

/**
 * Přečte hodnoty vstupů dialogu pro sloupce tabulky (volitelně jen uvnitř `root`).
 * `applyClearing: false` = rozepsaný stav (překreslení), pole pobytu se ještě nemažou.
 * @param {{ columns: object[] }} detail
 * @param {ParentNode} [root]
 * @param {{ applyClearing?: boolean }} [options]
 */
export function readCatalogInputs(detail, root = document.getElementById('catalogDialogBody'), { applyClearing = true } = {}) {
  const data = {};
  for (const c of detail.columns) {
    const el = root?.querySelector(`[data-k="${CSS.escape(c.key)}"]`);
    if (!el) continue;
    const picked = readPickerValue(el);
    if (picked !== undefined) data[c.key] = picked;
    else if (c.type === 'bool') data[c.key] = el.checked;
    else if (c.type === 'link' && c.multi) data[c.key] = [...el.querySelectorAll('input:checked')].map((i) => Number(i.value));
    else if (c.type === 'link') data[c.key] = el.value ? Number(el.value) : null;
    else data[c.key] = el.value;
  }
  if (applyClearing) for (const key of clearedPickerKeys(data, detail.columns)) if (key in data) data[key] = '';
  return data;
}

/**
 * Před uložením ověří výběry v dialogu (např. neúplnou dobu pobytu); chybu vyhodí jako Error.
 * @param {ParentNode|null} [root]
 */
export function assertCatalogInputsValid(root = document.getElementById('catalogDialogBody')) {
  const message = pickerInputsError(root);
  if (message) throw new Error(message);
}

// Popisek počtu použití podle cílové tabulky („Počet workshopů“); neznámá tabulka podle názvu.
const USAGE_LABELS = { workshops: 'Počet workshopů', workshop_terms: 'Počet termínů', lecturers: 'Počet lektorů', rooms: 'Počet místností', blocks: 'Počet bloků' };
const usageLabel = (u, list = []) => USAGE_LABELS[list.find((c) => c.id === u.catalogId)?.slug] || `Počet v tabulce „${u.catalogName}“`;

async function saveCatalogRow(detail, row) {
  const { catalogsState, requestJson, refreshAfterWrite } = getCtx();
  assertCatalogInputsValid();
  const data = withoutFileKeys(readCatalogInputs(detail), detail.columns);
  const saved = await requestJson(row ? `${API}/${detail.id}/rows/${row.id}` : `${API}/${detail.id}/rows`, {
    method: row ? 'PATCH' : 'POST',
    body: JSON.stringify({ data })
  });
  catalogsState.selectedRowId = saved.id;
  const cascaded = (saved.cascade || []).reduce((n, c) => n + c.count, 0);
  showActionToast(row ? (cascaded ? `Záznam uložen, název přepsán u ${cascaded} registrací` : 'Záznam uložen') : 'Záznam přidán');
  await refreshAfterWrite();
}

/**
 * Otevře editor řádku číselníku (nový záznam nebo úprava existujícího).
 * @param {number|null} [rowId=null]
 */
export async function openCatalogRowEditor(rowId = null) {
  const { catalogsState, lookupDetail, canWriteCatalogs, requestJson } = getCtx();
  const detail = lookupDetail(catalogsState.currentId);
  if (!detail || !canWriteCatalogs()) return;
  const row = rowId ? detail.rows.find((r) => r.id === Number(rowId)) : null;
  let body = detail.columns.map((c) => `
    <div class="catalog-form-row">
      <label for="catalogField_${escapeHtml(c.key)}">${escapeHtml(c.label)}${c.required ? ' *' : ''}${c.locked ? ' 🔒' : ''}</label>
      ${catalogInputHtml(c, row ? row.data?.[c.key] : null)}
    </div>`).join('');
  if (row) {
    const isCurrent = watchDialog(++dialogSeq);
    try {
      const usage = await requestJson(`${API}/${detail.id}/rows/${row.id}/usage`);
      body += usage.map((u) => `
    <div class="catalog-form-row"><label>${escapeHtml(usageLabel(u, catalogsState.list))}</label><span><span class="badge-tag badge-blue">${Number(u.count)}</span></span></div>`).join('');
    } catch { /* přehled použití je jen informativní */ }
    if (!isCurrent()) return;
  }
  // 🗑️ Smazat otevře potvrzení ve stejném dialogu (nezavírat), ↩️ Obnovit dialog zavře, jen když se povede.
  const removeButton = row
    ? [{ label: row.archived ? '↩️ Obnovit' : '🗑️ Smazat', onClick: async () => ((await deleteOrArchiveCatalogRow({ catalogId: detail.id, rowId: row.id })) ? undefined : false) }]
    : [];
  openCatalogDialog(row ? `Upravit záznam – ${detail.name}` : `Nový záznam – ${detail.name}`, body, [
    { label: 'OK', primary: true, onClick: () => saveCatalogRow(detail, row) },
    ...removeButton,
    { label: 'Storno' }
  ]);
}

/**
 * Smazání lektora (#327): workshopy, které vede sám, se smažou s ním;
 * přihlášení účastníci na nich smazání blokují (jen počty, ADR-003).
 */
async function openLecturerDeleteDialog(detail, row, name) {
  const { catalogsState, requestJson, refreshAfterWrite, getActiveFormId } = getCtx();
  const isCurrent = watchDialog();
  const plan = await requestJson(`${API}/${detail.id}/rows/${row.id}/impact?formId=${getActiveFormId()}`);
  if (!isCurrent()) return;
  if (plan.blocked.length) {
    const rows = plan.blocked.map((w) => `
    <div class="catalog-form-row"><label>${escapeHtml(w.name)}</label><span><span class="badge-tag badge-blue">${Number(w.affected)}</span></span></div>`).join('');
    openCatalogDialog('Lektora nelze smazat', `<p class="catalog-dialog-text">Na workshopy lektora <b>„${escapeHtml(name)}“</b> jsou přihlášení účastníci. Nejdřív je přesuňte.</p>${rows}`, [
      { label: 'OK', primary: true }
    ]);
    return;
  }
  const names = (list) => list.map((w) => `„${escapeHtml(w.name)}“`).join(', ');
  const body = `<p class="catalog-dialog-text">Opravdu smazat lektora <b>„${escapeHtml(name)}“</b>?</p>`
    + (plan.ownWorkshops.length ? `<p class="catalog-dialog-text">Smažou se i jeho workshopy: ${names(plan.ownWorkshops)}.</p>` : '')
    + (plan.sharedWorkshops.length ? `<p class="catalog-dialog-text">Ze společných workshopů se jen odebere: ${names(plan.sharedWorkshops)}.</p>` : '');
  openCatalogDialog('Smazat lektora', body, [
    { label: 'Smazat', primary: true, onClick: async () => {
      await requestJson(`${API}/${detail.id}/rows/${row.id}`, { method: 'DELETE' });
      catalogsState.selectedRowId = null;
      showActionToast(plan.ownWorkshops.length ? `„${name}“ smazáno (workshopů: ${plan.ownWorkshops.length})` : `„${name}“ smazáno`);
      await refreshAfterWrite();
    } },
    { label: 'Storno' }
  ]);
}

/**
 * Smaže nepoužívaný řádek nebo archivuje / obnoví řádek v číselníku.
 * @returns {Promise<boolean|undefined>} true = archivovaný řádek je obnovený; jinak nepravda (chyba, nebo se otevřelo potvrzení)
 */
export async function deleteOrArchiveCatalogRow(target = null) {
  const { catalogsState, lookupDetail, catalogRowLabel, canWriteCatalogs, requestJson, refreshAfterWrite, getActiveFormId } = getCtx();
  const detail = lookupDetail(target?.catalogId ?? catalogsState.currentId);
  const rowId = target?.rowId ?? catalogsState.selectedRowId;
  const row = detail?.rows.find((r) => r.id === rowId);
  if (!row || !canWriteCatalogs()) return false;
  const formId = getActiveFormId();
  const isCurrent = watchDialog();
  const name = catalogRowLabel(detail, row, lookupDetail);
  const archive = async (archived) => {
    await requestJson(`${API}/${detail.id}/rows/${row.id}/archive`, { method: 'POST', body: JSON.stringify({ archived }) });
    if (archived && !catalogsState.showArchived) catalogsState.selectedRowId = null;
    showActionToast(archived ? `„${name}“ archivováno` : `„${name}“ je znovu aktivní`);
    await refreshAfterWrite();
  };
  try {
    if (row.archived) {
      await archive(false);
      return true;
    }
    if (detail.slug === 'lecturers') return await openLecturerDeleteDialog(detail, row, name);
    if (isImpactCatalog(detail)) {
      const impact = await requestJson(`${API}/${detail.id}/rows/${row.id}/impact?formId=${formId}`);
      if (!isCurrent()) return false;
      const mailable = mailableImpactBlocks(impact, adminState.currentUser, adminState.availableColumns);
      if (impact.totalAffected > 0) {
        openCatalogDialog('Workshop má přihlášené účastníky', renderImpactBodyHtml(name, impact, mailable.map((b) => b.fieldKey)), impactDialogButtons(archive, mailable, impact.formId));
        return false;
      }
    }
    const usage = await requestJson(`${API}/${detail.id}/rows/${row.id}/usage`);
    if (!isCurrent()) return false;
    if (usage.length) {
      const where = usage.map((u) => `${u.count}× v tabulce „${u.catalogName}“`).join(', ');
      openCatalogDialog('Záznam nelze smazat', `<div class="catalog-warn"><b>„${escapeHtml(name)}“</b> se používá: ${escapeHtml(where)}.<br><br>Smazáním by se rozbily vazby. Můžete ho <b>archivovat</b>: zmizí z nabídek, ale data zůstanou.</div>`, [
        { label: 'Archivovat', primary: true, onClick: () => archive(true) },
        { label: 'Storno' }
      ]);
      return false;
    }
    openCatalogDialog('Smazat záznam', `<p class="catalog-dialog-text">Opravdu smazat <b>„${escapeHtml(name)}“</b> z tabulky „${escapeHtml(detail.name)}“? Nikde se nepoužívá a jeho kopie zůstane v audit logu.</p>`, [
      { label: 'Smazat', primary: true, onClick: async () => {
        await requestJson(`${API}/${detail.id}/rows/${row.id}`, { method: 'DELETE' });
        catalogsState.selectedRowId = null;
        showActionToast(`„${name}“ smazáno`);
        await refreshAfterWrite();
      } },
      { label: 'Storno' }
    ]);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
  return false;
}

/**
 * Otevře dialog pro správu sloupců aktuální (nebo zadané) tabulky číselníku.
 * @param {number|null} [catalogId=null]
 */
export async function openCatalogColumnsDialog(catalogId = null) {
  const { catalogsState, lookupDetail, describeCatalogColumn, typeLabels, canWriteCatalogs, requestJson, ensureDetail, refreshAfterWrite } = getCtx();
  const detail = lookupDetail(catalogId ?? catalogsState.currentId);
  if (!detail || !canWriteCatalogs()) return;
  await Promise.all(catalogsState.list.map((c) => ensureDetail(c.id, 0))).catch(() => {});
  showCatalogColumnsDialog({
    detail,
    list: catalogsState.list,
    describe: (c) => describeCatalogColumn(c, lookupDetail),
    typeLabels,
    api: API,
    openDialog: openCatalogDialog,
    warn: showCatalogDialogWarn,
    request: requestJson,
    refresh: refreshAfterWrite,
    reopen: () => openCatalogColumnsDialog(detail.id)
  });
}

/**
 * Otevře dialog pro vytvoření nové vlastní tabulky číselníku v aktivním ročníku.
 */
export function openNewCatalogDialog() {
  const { catalogsState, canWriteCatalogs, requestJson, refreshAfterWrite, getActiveFormId } = getCtx();
  if (!canWriteCatalogs()) return;
  const groups = [...new Set(catalogsState.list.map((c) => c.group).filter(Boolean))];
  openCatalogDialog('Nová tabulka', `
    <div class="catalog-form-row"><label for="catalogNewName">Název *</label><input type="text" class="win-input" id="catalogNewName" maxlength="80" placeholder="Např. Dobrovolníci"></div>
    <div class="catalog-form-row"><label for="catalogNewGroup">Skupina</label><input type="text" class="win-input" id="catalogNewGroup" maxlength="40" list="catalogGroupOptions" placeholder="Vlastní">
      <datalist id="catalogGroupOptions">${groups.map((g) => `<option value="${escapeHtml(g)}">`).join('')}</datalist></div>`, [
    { label: 'Vytvořit', primary: true, onClick: async () => {
      const created = await requestJson(API, {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('catalogNewName').value,
          group: document.getElementById('catalogNewGroup').value,
          formId: getActiveFormId()
        })
      });
      catalogsState.currentId = created.id;
      catalogsState.selectedRowId = null;
      showActionToast(`Tabulka „${created.name}“ vytvořena`);
      await refreshAfterWrite();
    } },
    { label: 'Storno' }
  ]);
}

/**
 * Otevře dialog pro smazání vlastní tabulky číselníku.
 */
export function deleteCurrentCatalog() {
  const { catalogsState, lookupDetail, canWriteCatalogs, requestJson, refreshAfterWrite } = getCtx();
  const detail = lookupDetail(catalogsState.currentId);
  if (!detail || detail.isSystem || !canWriteCatalogs()) return;
  openCatalogDialog('Smazat tabulku', `<p class="catalog-dialog-text">Opravdu smazat tabulku <b>„${escapeHtml(detail.name)}“</b> včetně ${detail.rows.length} záznamů? Kopie zůstane v audit logu.</p>`, [
    { label: 'Smazat', primary: true, onClick: async () => {
      await requestJson(`${API}/${detail.id}`, { method: 'DELETE' });
      catalogsState.currentId = null;
      showActionToast(`Tabulka „${detail.name}“ smazána`);
      await refreshAfterWrite();
    } },
    { label: 'Storno' }
  ]);
}
