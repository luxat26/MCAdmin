// =============================================================================
//  Win98 Admin Module: Přepínač databází a okno Databáze (vytvoření, přejmenování, smazání formuláře)
// =============================================================================

import { escapeHtml, apiFetch, showActionToast, openModal, closeModal, adminState, resetViewSelectionState } from '../core/index.js';
import { getUserPermissionsFlags, openAdminWorkspace, isAdminWorkspaceLoaded } from './auth-session.js';
import { loadRegistrations } from './registrations-grid.js';
import { resetManualSelectionUI } from './registrations-selection.js';
import { resetToDefaultView } from './saved-views.js';
import { renderActiveColumnFiltersBar, updateVisibleColBadge } from './column-filters-modal.js';
import { copyLinkWithLabel, copyLinkToast } from '../core/copy-link.js';

// ------------------------------------------------ Form & Database Switcher ----

/**
 * Stáhne per-form možnosti select polí pro vybraný formulář a uloží je do `adminState.fieldOptionsByForm`.
 * @param {number|string} formId
 * @returns {Promise<Record<string, { options: string[], optionsFromCatalog: boolean }>|null>}
 */
export async function loadFormFieldOptions(formId) {
  const numId = Number(formId);
  if (!Number.isInteger(numId) || numId <= 0 || !adminState.currentUser) return null;
  try {
    const res = await apiFetch(`/api/admin/forms/${numId}/field-options`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.fieldOptions) {
      adminState.fieldOptionsByForm[numId] = data.fieldOptions;
    }
    return adminState.fieldOptionsByForm[numId] || null;
  } catch (err) {
    console.warn('loadFormFieldOptions error:', err);
    return null;
  }
}

/**
 * Synchronizuje všechny selecty výběru databáze/ročníku napříč okny Administrativy.
 */
export function syncFormSelectors() {
  const forms = adminState.adminForms || [];
  const activeId = Number(adminState.currentFormId) || Number(adminState.currentEditionFormId) || forms[0]?.id || null;

  const adminSel = document.getElementById('adminFormSelect');
  if (adminSel && forms.length) {
    adminSel.innerHTML = forms.map((f) => {
      const cnt = f.registration_count ?? f.reg_count ?? 0;
      return `
        <option value="${f.id}" ${f.id === activeId ? 'selected' : ''}>
          ${escapeHtml(f.title)} (${cnt} reg. ${f.is_active ? '🟢' : '🔴'})
        </option>
      `;
    }).join('');
  }

  for (const id of ['catalogsFormSelect', 'printFormSelect']) {
    const sel = document.getElementById(id);
    if (!sel || !forms.length) continue;
    sel.innerHTML = forms.map((f) => {
      const isCurr = Boolean(f.is_current_edition || f.id === adminState.currentEditionFormId);
      return `<option value="${f.id}" ${f.id === activeId ? 'selected' : ''}>${escapeHtml(f.title)}${isCurr ? ' ⭐' : ''}</option>`;
    }).join('');
  }
  window.onPaymentsEditionChange?.();
}

/** Body of an API answer; a failed one (also an HTML page of the proxy) throws a readable Czech error. */
async function readJson(res, failText) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${failText} (HTTP ${res.status})`);
  return data;
}

export async function loadAdminForms() {
  try {
    let forms = [];
    if (adminState.currentUser) {
      try {
        const res = await apiFetch('/api/admin/forms');
        if (res.ok) {
          forms = await res.json();
        }
      } catch (e) {
        console.warn('Admin forms fetch error, falling back:', e);
      }
    }
    if (!forms || !forms.length) {
      const pubRes = await apiFetch('/api/forms');
      if (pubRes.ok) {
        forms = await pubRes.json();
      }
    }
    adminState.adminForms = Array.isArray(forms) ? forms : [];

    const editionForm = adminState.adminForms.find((f) => f.is_current_edition);
    if (editionForm) {
      adminState.currentEditionFormId = editionForm.id;
    }

    if (!adminState.currentFormId && adminState.adminForms.length) {
      const preferred = adminState.adminForms.find((f) => f.id === adminState.currentEditionFormId)
        || adminState.adminForms.find((f) => f.is_active)
        || adminState.adminForms[0];
      adminState.currentFormId = preferred ? preferred.id : null;
    }

    syncFormSelectors();
    if (adminState.currentFormId) {
      await loadFormFieldOptions(adminState.currentFormId);
    }

    renderFormsManagerTable();
  } catch (err) {
    console.error('loadAdminForms error:', err);
    renderFormsManagerTable();
  }
}

export function getCurrentAdminFormObj() {
  return adminState.adminForms.find((f) => f.id === Number(adminState.currentFormId)) || adminState.adminForms[0] || null;
}

export function openAdminFormStudio(customSlug) {
  const f = customSlug ? adminState.adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  window.location.href = `/studio?form=${encodeURIComponent(slug)}`;
}

export async function copyAdminParticipantLink(customSlug) {
  const f = customSlug ? adminState.adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  const url = `${window.location.origin}/f/${encodeURIComponent(slug)}`;
  const result = await copyLinkWithLabel(url, `📝 Přihláška – ${f?.title || slug}`);
  showActionToast(copyLinkToast(result, 'Odkaz pro účastníky'));
}

export function openAdminParticipantPreview(customSlug) {
  const f = customSlug ? adminState.adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  window.open(`/f/${encodeURIComponent(slug)}`, '_blank');
  showActionToast('Otevřen náhled účastnického webu');
}

/**
 * Jediné místo, kde se mění vybraný ročník. Výběr řádků, filtry, uložený pohled i načtené řádky
 * patří předchozímu ročníku, hromadné akce by jinak mířily na jeho registrace.
 * @param {number|string|null} formId Jiná hodnota než platné ID (např. `all`) = všechny ročníky (`null`)
 */
export function switchActiveForm(formId) {
  const numId = Number(formId);
  const nextId = Number.isInteger(numId) && numId > 0 ? numId : null;
  if (nextId === adminState.currentFormId) return;
  adminState.currentFormId = nextId;
  resetRegistrationsView();
}

/** Zahodí výběr řádků, filtry, uložený pohled i načtené řádky (nové načte až `loadRegistrations()`). */
export function resetRegistrationsView() {
  if (adminState.currentViewId) resetToDefaultView();
  resetViewSelectionState();
  Object.assign(adminState, { currentRegistrations: [], lastTotalMatchedRows: 0, grandTotalRows: 0, mailTargets: null });
  const tbody = document.getElementById('tableBody');
  if (tbody) tbody.innerHTML = '';
  resetManualSelectionUI();
  renderActiveColumnFiltersBar();
  updateVisibleColBadge();
}

export async function onAdminFormChange(formId) {
  switchActiveForm(formId);
  adminState.currentPage = 1;
  syncFormSelectors();
  if (adminState.currentFormId) {
    await loadFormFieldOptions(adminState.currentFormId);
  }
  await loadRegistrations();
  showActionToast('Databáze přepnuta');
}

export function openCreateFormModal() {
  closeFormsManagerModal();
  const tInput = document.getElementById('newFormTitle');
  const sInput = document.getElementById('newFormSlug');
  const tabInput = document.getElementById('newFormSheetTab');
  const dInput = document.getElementById('newFormDesc');
  const cloneSelect = document.getElementById('newFormCloneSource');
  if (tInput) tInput.value = '';
  for (const input of [sInput, tabInput]) {
    if (!input) continue;
    input.value = '';
    input.dataset.auto = '';
  }
  if (dInput) dInput.value = '';
  if (cloneSelect) {
    const forms = adminState.adminForms || [];
    const defaultId = forms.some((f) => f.id === adminState.currentEditionFormId)
      ? String(adminState.currentEditionFormId)
      : (forms[0] ? String(forms[0].id) : '');
    cloneSelect.innerHTML = forms.map((f) => (
      `<option value="${f.id}">Převzít z: ${escapeHtml(f.title)}</option>`
    )).join('') + '<option value="">Výchozí čistá struktura (jen systémové číselníky)</option>';
    cloneSelect.value = defaultId;
  }
  openModal('createFormModalBackdrop');
  if (tInput) tInput.focus();
}

export function closeCreateFormModal(reopenManager = true) {
  closeModal('createFormModalBackdrop');
  if (reopenManager) {
    openFormsManagerModal();
  }
}

/** Fills an input that still holds the last generated value; a manual edit is never overwritten. */
function autofill(input, value) {
  if (input.value !== (input.dataset.auto || '')) return;
  input.value = value;
  input.dataset.auto = value;
}

export function autoGenerateSlug(title) {
  const slugInput = document.getElementById('newFormSlug');
  const tabInput = document.getElementById('newFormSheetTab');
  if (!slugInput || !tabInput) return;
  const slug = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-|-$/g, '');
  autofill(slugInput, slug);
  autofill(tabInput, title.trim().slice(0, 30));
}

export async function submitCreateForm(e) {
  e.preventDefault();
  const title = document.getElementById('newFormTitle').value.trim();
  const slug = document.getElementById('newFormSlug').value.trim();
  const sheetTab = document.getElementById('newFormSheetTab').value.trim();
  const description = document.getElementById('newFormDesc').value.trim();
  const rawClone = document.getElementById('newFormCloneSource')?.value ?? '';
  const cloneCatalogsFrom = rawClone ? Number(rawClone) : null;

  if (!title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, kód a list v Google Sheets', 'error');
    return;
  }

  const btn = document.getElementById('submitCreateFormBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Vytvářím DB a Sheets tab...';

  try {
    const res = await apiFetch('/api/admin/forms', {
      method: 'POST',
      body: JSON.stringify({ title, slug, sheetTab, description, cloneCatalogsFrom }),
    });
    const data = await readJson(res, 'Chyba při vytváření formuláře');

    showActionToast(`Formulář „${title}“ byl vytvořen`);
    closeCreateFormModal(false);
    switchActiveForm(data.form?.id || data.id);
    await loadAdminForms();
    syncFormSelectors();
    if (getUserPermissionsFlags().accessAdmin && isAdminWorkspaceLoaded()) {
      await loadRegistrations();
    }
    openFormsManagerModal();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Vytvořit';
  }
}

export function openFormsManagerModal() {
  openModal('formsManagerModalBackdrop');

  const titleEl = document.getElementById('adminFormsManagerTitle');
  if (titleEl) titleEl.textContent = 'Databáze';

  const newBtn = document.getElementById('mgrNewFormBtn');
  if (newBtn) {
    newBtn.style.display = getUserPermissionsFlags().canManageDatabases ? 'inline-block' : 'none';
  }

  if (adminState.adminForms.length > 0) renderFormsManagerTable();
  loadAdminForms();
}

export function closeFormsManagerModal() {
  closeRenameFormBox();
  closeImportEditionBox();
  closeModal('formsManagerModalBackdrop');
}

/** „25. 3. – 29. 3. 2027“ z ISO dat akce (#198). */
function formatEventRange(start, end) {
  const fmt = (iso, withYear) => {
    const [y, m, d] = String(iso).split('-').map(Number);
    return withYear ? `${d}. ${m}. ${y}` : `${d}. ${m}.`;
  };
  if (!end || end === start) return fmt(start, true);
  return `${fmt(start, start.slice(0, 4) !== end.slice(0, 4))} – ${fmt(end, true)}`;
}

const spreadsheetUrl = (id) => `https://docs.google.com/spreadsheets/d/${id}/edit`;

/** Kam se ročník syncuje (#230): vlastní tabulka, výchozí tabulka (#1), nebo nikam. */
function sheetCell(f) {
  if (f.sheet_spreadsheet_id) {
    return `📊 <a href="${escapeHtml(spreadsheetUrl(f.sheet_spreadsheet_id))}" target="_blank" rel="noopener"><b>Tabulka ročníku ↗</b></a>`;
  }
  if (f.id === 1) return `📊 <b>${escapeHtml(f.sheet_tab)}</b> <span style="color: #808080;">(výchozí tabulka)</span>`;
  return '<span style="color: #808080;">nesyncuje se</span>';
}

function renderFormsManagerTable() {
  const tbody = document.getElementById('formsManagerTableBody');
  if (!tbody) return;
  if (!adminState.adminForms || !adminState.adminForms.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 14px; color: #666;">Žádné databáze k dispozici.</td></tr>';
    return;
  }
  const flags = getUserPermissionsFlags();
  const canManageDb = flags.canManageDatabases;
  const canSwitchToAdmin = flags.accessAdmin;

  tbody.innerHTML = adminState.adminForms.map((f) => {
    const cnt = f.registration_count ?? f.reg_count ?? 0;
    const isCurrentEdition = Boolean(f.is_current_edition || f.id === adminState.currentEditionFormId);
    return `
      <tr data-form-id="${f.id}" style="${f.id === adminState.currentFormId ? 'background: #ffffcc; font-weight: bold;' : ''}">
        <td style="text-align: center;">${f.id}</td>
        <td>
          <b>${escapeHtml(f.title)}</b>
          ${isCurrentEdition ? ' <span class="badge-tag badge-yellow" title="Aktuální ročník pro lektorský portál a /api/program">⭐ Aktuální ročník</span>' : ''}
        </td>
        <td><code>/f/${escapeHtml(f.slug)}</code></td>
        <td>${sheetCell(f)}</td>
        <td style="white-space: nowrap;">${f.event_start ? escapeHtml(formatEventRange(f.event_start, f.event_end)) : '<span style="color: #808080;">nezadáno</span>'}</td>
        <td style="text-align: center;"><span class="badge-tag badge-blue">${cnt}</span></td>
        <td style="text-align: center;">
          ${f.is_active ? '<span class="badge-tag badge-green">Otevřeno</span>' : '<span class="badge-tag badge-red">Uzavřeno</span>'}
        </td>
        <td style="white-space: nowrap; text-align: center;">
          ${canSwitchToAdmin ? `
            <button class="win-btn" style="padding: 1px 6px; font-size: 11px;" onclick="selectFormFromManager(${f.id})">
              ${f.id === adminState.currentFormId ? '✔ Zvoleno' : 'Přepnout'}
            </button>
          ` : ''}
          ${flags.isSuper && !isCurrentEdition ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="setCurrentEdition(${f.id})" title="Nastavit jako aktuální ročník pro lektorský portál a /api/program">
              ⭐ Nastavit jako aktuální
            </button>
          ` : ''}
          ${canManageDb ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="openRenameFormBox(${f.id})" title="Přejmenovat databázi, URL, list v Sheets nebo nastavit termín akce">
              ✏️ Upravit
            </button>
          ` : ''}
          ${canManageDb && adminState.adminForms.length > 1 ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="openImportEditionBox(${f.id})" title="Převzít ubytování, stravu, trička, nastavení polí a pravidla z jiného ročníku">
              📥 Převzít z ročníku…
            </button>
          ` : ''}
          ${canManageDb && f.id !== 1 && !isCurrentEdition ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px; color: #a00;" onclick="deleteAdminForm(${f.id})" title="Smazat tuto databázi a její formulář">
              🗑️ Smazat
            </button>
          ` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

export function openRenameFormBox(formId) {
  const f = adminState.adminForms.find((x) => x.id === Number(formId));
  if (!f) return;
  closeImportEditionBox();
  document.getElementById('renameFormId').value = f.id;
  document.getElementById('renameFormTitle').value = f.title || '';
  document.getElementById('renameFormSlug').value = f.slug || '';
  document.getElementById('renameFormSheetTab').value = f.sheet_tab || '';
  document.getElementById('renameFormEventStart').value = f.event_start || '';
  document.getElementById('renameFormEventEnd').value = f.event_end || '';
  document.getElementById('renameFormSpreadsheet').value = f.sheet_spreadsheet_id ? spreadsheetUrl(f.sheet_spreadsheet_id) : '';
  document.getElementById('renameFormSpreadsheetWrap').style.display = getUserPermissionsFlags().isSuper ? '' : 'none';
  const box = document.getElementById('renameFormBox');
  if (box) box.style.display = 'block';
  document.getElementById('renameFormTitle')?.focus();
}

export function closeRenameFormBox() {
  const box = document.getElementById('renameFormBox');
  if (box) box.style.display = 'none';
}

export async function submitRenameForm() {
  const id = Number(document.getElementById('renameFormId').value);
  const title = document.getElementById('renameFormTitle').value.trim();
  const slug = document.getElementById('renameFormSlug').value.trim();
  const sheetTab = document.getElementById('renameFormSheetTab').value.trim();
  const eventStart = document.getElementById('renameFormEventStart').value;
  const eventEnd = document.getElementById('renameFormEventEnd').value;
  const prevForm = adminState.adminForms.find((x) => x.id === id);
  const spreadsheetInput = document.getElementById('renameFormSpreadsheet').value.trim();
  const prevSpreadsheet = prevForm?.sheet_spreadsheet_id ? spreadsheetUrl(prevForm.sheet_spreadsheet_id) : '';
  if (!id || !title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, URL kód i list v Sheets', 'error');
    return;
  }
  if (['renameFormEventStart', 'renameFormEventEnd'].some((elId) => document.getElementById(elId).validity?.badInput)) {
    showActionToast('Doplňte celé datum akce (den, měsíc i rok)', 'error');
    return;
  }
  const btn = document.getElementById('submitRenameFormBtn');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch(`/api/admin/forms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        title, slug, sheetTab, eventStart, eventEnd,
        // Odkaz na tabulku posíláme jen při změně (smí ho měnit jen superadmin, #230).
        ...(spreadsheetInput !== prevSpreadsheet ? { sheetSpreadsheet: spreadsheetInput } : {}),
      }),
    });
    const data = await readJson(res, 'Chyba při přejmenování databáze');
    closeRenameFormBox();
    await loadAdminForms();
    showActionToast(`Databáze „${data.form.title}“ upravena`);
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Otevře panel převzetí dat z jiného ročníku (ticket #23). Výchozí zdroj = nejbližší starší ročník.
 * @param {number|string} formId cílový ročník
 */
export function openImportEditionBox(formId) {
  const target = adminState.adminForms.find((x) => x.id === Number(formId));
  if (!target) return;
  closeRenameFormBox();
  const sources = adminState.adminForms.filter((x) => x.id !== target.id);
  const older = sources.filter((x) => x.id < target.id);
  const defaultSource = older[older.length - 1] || sources[0];
  document.getElementById('importEditionTargetId').value = target.id;
  document.getElementById('importEditionTargetTitle').textContent = target.title;
  const sel = document.getElementById('importEditionSource');
  sel.innerHTML = sources.map((x) => `<option value="${x.id}">${escapeHtml(x.title)}</option>`).join('');
  if (defaultSource) sel.value = String(defaultSource.id);
  document.getElementById('importEditionResult').textContent = '';
  document.querySelectorAll('input[name="importEditionPart"]').forEach((el) => { el.checked = true; });
  const box = document.getElementById('importEditionBox');
  if (box) box.style.display = 'block';
}

export function closeImportEditionBox() {
  const box = document.getElementById('importEditionBox');
  if (box) box.style.display = 'none';
}

export async function submitImportEdition() {
  const targetId = Number(document.getElementById('importEditionTargetId').value);
  const sourceFormId = Number(document.getElementById('importEditionSource').value);
  const parts = [...document.querySelectorAll('input[name="importEditionPart"]:checked')].map((el) => el.value);
  if (!targetId || !sourceFormId) {
    showActionToast('Vyberte ročník, ze kterého se má převzít', 'error');
    return;
  }
  if (!parts.length) {
    showActionToast('Vyberte, co se má převzít', 'error');
    return;
  }
  const btn = document.getElementById('importEditionSubmitBtn');
  const resultEl = document.getElementById('importEditionResult');
  btn.disabled = true;
  try {
    const res = await apiFetch(`/api/admin/forms/${targetId}/import-from`, {
      method: 'POST',
      body: JSON.stringify({ sourceFormId, parts }),
    });
    const data = await readJson(res, 'Převzetí dat se nepodařilo');
    const copied = (data.copied || []).filter((c) => c.rows > 0).map((c) => `${c.name} (${c.rows})`).join(', ');
    const skipped = (data.skipped || []).map((s) => `${s.label}: ${s.reason}`).join('; ');
    resultEl.innerHTML = `${copied ? `✅ Převzato: ${escapeHtml(copied)}` : 'Nic nebylo převzato.'}`
      + `${skipped ? `<br>⏭️ Přeskočeno: ${escapeHtml(skipped)}` : ''}`;
    showActionToast(copied ? 'Data z ročníku převzata' : 'Nic nebylo převzato', copied ? undefined : 'error');
    await loadAdminForms();
  } catch (err) {
    resultEl.textContent = '';
    showActionToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

export async function deleteAdminForm(formId) {
  const f = adminState.adminForms.find((x) => x.id === Number(formId));
  if (!f) return;
  const cnt = f.registration_count ?? f.reg_count ?? 0;
  if (!confirm(`Opravdu chcete trvale smazat databázi a formulář „${f.title}“ (#${f.id}) včetně jejích ${cnt} registrací?`)) {
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/forms/${f.id}`, { method: 'DELETE' });
    const data = await readJson(res, 'Chyba při mazání databáze');
    if (adminState.currentFormId === f.id) {
      switchActiveForm(adminState.currentEditionFormId);
    }
    closeRenameFormBox();
    closeImportEditionBox();
    await loadAdminForms();
    if (getUserPermissionsFlags().accessAdmin && isAdminWorkspaceLoaded()) {
      await loadRegistrations();
    }
    showActionToast(`Databáze „${f.title}“ byla smazána`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

/**
 * Nastaví vybranou databázi jako aktuální ročník (/lektori a /api/program).
 * @param {number|string} formId
 */
export async function setCurrentEdition(formId) {
  const numId = Number(formId);
  if (!numId) return;
  try {
    const res = await apiFetch(`/api/admin/forms/${numId}/current-edition`, { method: 'PUT' });
    const data = await readJson(res, 'Chyba při nastavení aktuálního ročníku');
    adminState.currentEditionFormId = Number(data.currentEditionFormId) || numId;
    await loadAdminForms();
    const f = adminState.adminForms.find((x) => x.id === adminState.currentEditionFormId);
    showActionToast(`Aktuální ročník nastaven na „${f?.title || '#' + numId}“`);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

export async function selectFormFromManager(formId) {
  switchActiveForm(formId);
  syncFormSelectors();
  closeFormsManagerModal();
  await loadFormFieldOptions(adminState.currentFormId);
  const wasLoaded = isAdminWorkspaceLoaded();
  const opened = await openAdminWorkspace();
  if (opened && wasLoaded) {
    adminState.currentPage = 1;
    await loadRegistrations();
  }
  showActionToast('Databáze přepnuta');
}

if (typeof window !== 'undefined') {
  window.setCurrentEdition = setCurrentEdition;
  Object.assign(window, { openImportEditionBox, closeImportEditionBox, submitImportEdition });
}
