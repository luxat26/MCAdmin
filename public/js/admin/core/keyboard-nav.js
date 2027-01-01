// ==========================================================================
//  MCAdmin Core: Univerzální klávesnicová navigace a sjednocený dblclick/Enter
// ==========================================================================

const SEARCH_TABLE_MAP = {
  searchInput: 'dataTable',
  catalogSearchInput: 'catalogsGrid',
  kioskSearchInput: 'kioskParticipantsTable',
  srvFilterSearch: 'srvLogsTableBody',
  srvFbFilterSearch: 'srvFbTableBody',
  emailHistoryRecipientSearch: 'emailHistoryRecipientsTbody',
  liveMailHistoryRecipientSearch: 'liveMailHistoryRecipientsTbody',
  builderSearchInput: 'builderFieldsTable'
};

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const INTERACTIVE_SEL = 'button, a, input, select, textarea, label';
const FOCUSABLE_SEL = 'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const installedDocs = new WeakSet();

const elTag = (el) => String(el?.tagName || '').toUpperCase();
const qAll = (root, sel) => [...(root?.querySelectorAll?.(sel) || [])];
const isInteractive = (el) => Boolean(el?.closest?.(INTERACTIVE_SEL) || INTERACTIVE_SEL.split(', ').some((t) => elTag(el) === t.toUpperCase()));
const getWin = () => (typeof window !== 'undefined' ? window : null);

function isTypingTarget(el) {
  if (!el) return false;
  if (EDITABLE_TAGS.has(elTag(el))) return true;
  if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') return true;
  return Boolean(el.matches?.('input, textarea, select, [contenteditable="true"]'));
}

function isShown(el) {
  if (!el || el.hidden || el.style?.display === 'none') return false;
  const w = getWin();
  if (w && typeof w.getComputedStyle === 'function' && el.nodeType === 1) {
    try { if (w.getComputedStyle(el).display === 'none') return false; } catch {}
  }
  return !el.closest?.('[style*="display: none"],[style*="display:none"],[hidden]');
}

function getModalZIndex(modal) {
  const w = getWin();
  if (w?.getComputedStyle) {
    const computed = Number(w.getComputedStyle(modal).zIndex);
    if (Number.isFinite(computed)) return computed;
  }
  return Number(modal?.style?.zIndex) || 0;
}

function getTopVisibleModal() {
  return qAll(document, '.win-modal-backdrop').filter(isShown).reduce((top, modal) => {
    if (!top || getModalZIndex(modal) >= getModalZIndex(top)) return modal;
    return top;
  }, null);
}

function handleModalTab(e) {
  if (e.key !== 'Tab') return false;
  const modal = getTopVisibleModal();
  if (!modal) return false;
  const focusable = qAll(modal, FOCUSABLE_SEL).filter(isShown);
  if (!focusable.length) return false;
  const current = document.activeElement;
  if (current?.closest?.('.win-modal-backdrop') !== modal) {
    e.preventDefault?.();
    focusable[e.shiftKey ? focusable.length - 1 : 0]?.focus?.();
    return true;
  }
  const index = focusable.indexOf(current);
  if (index === -1) return false;
  const nextIndex = e.shiftKey
    ? (index - 1 + focusable.length) % focusable.length
    : (index + 1) % focusable.length;
  e.preventDefault?.();
  focusable[nextIndex]?.focus?.();
  return true;
}

function isExportOpen(exp) {
  return Boolean(exp && exp.style?.display !== 'none' && (exp.classList?.contains?.('open') || exp.style?.display === 'block' || exp.style?.display === 'flex'));
}

function isDataRow(tr) {
  if (!tr || !isShown(tr)) return false;
  if (tr.querySelector?.('.catalog-empty, td[colspan], th[colspan]')) return false;
  return !(tr.cells && [...tr.cells].some((c) => Number(c.colSpan) > 1));
}

function getDataRows(root) {
  if (!root) return [];
  const rows = root.tBodies?.length
    ? [...root.tBodies].flatMap((b) => [...(b.rows || [])])
    : (qAll(root, 'tbody tr').length ? qAll(root, 'tbody tr') : qAll(root, 'tr'));
  return rows.filter(isDataRow);
}

function activateTableRow(table, tr) {
  if (!tr) return;
  for (const r of qAll(table, 'tbody tr.kb-row-active')) {
    if (r !== tr) r.classList?.remove?.('kb-row-active');
  }
  tr.tabIndex = 0;
  tr.classList?.add?.('kb-row-active');
  if (document?.activeElement !== tr) tr.focus?.();
}

function syncMasterDetail(table, tr) {
  const w = getWin();
  const keys = [table?.id, tr?.closest?.('tbody')?.id || tr?.parentElement?.id].filter(Boolean);
  for (const key of keys) {
    if (key === 'catalogsGrid' && tr.dataset?.rowId) {
      if (typeof tr.click === 'function') tr.click();
      else w?.selectCatalogRow?.(tr.dataset.rowId); // also board keys such as `t:12`
      return;
    }
    if ((key === 'kioskParticipantsTable' || key === 'kioskParticipantsTableBody') && tr.dataset?.kioskId) {
      w?.selectKioskParticipant?.(Number(tr.dataset.kioskId));
      return;
    }
    if (key === 'srvFbTableBody' && tr.dataset?.ticketId) { w?.selectServiceFeedbackTicket?.(Number(tr.dataset.ticketId)); return; }
    if (key === 'srvLogsTableBody' && tr.dataset?.logId) { w?.selectServiceLog?.(Number(tr.dataset.logId)); return; }
  }
}

function focusFirstTableRow(id) {
  const el = document?.getElementById?.(id);
  if (!el) return false;
  const table = elTag(el) === 'TBODY' ? (el.closest?.('table') || el) : el;
  const first = getDataRows(table)[0];
  if (!first) return false;
  activateTableRow(table, first);
  first.scrollIntoView?.({ block: 'nearest' });
  syncMasterDetail(table, first);
  return true;
}

function runRowAction(tr, isDblclick) {
  const ids = [tr?.closest?.('table')?.id, tr?.closest?.('tbody')?.id || tr?.parentElement?.id].filter(Boolean);
  const w = getWin();
  for (const key of ids) {
    if (key === 'dataTable') {
      if (!isDblclick && tr.dataset?.id) { w?.openRecordEditModal?.(Number(tr.dataset.id)); return true; }
      return false;
    }
    if (key === 'catalogsGrid') return false;
    if (key === 'kioskParticipantsTable') {
      if (!isDblclick && tr.dataset?.kioskId) { w?.openKioskParticipantModesModal?.(Number(tr.dataset.kioskId)); return true; }
      return false;
    }
    if (key === 'builderFieldsTable') {
      if (!isDblclick && tr.dataset?.fieldKey) { w?.openEditFieldModal?.(tr.dataset.fieldKey); return true; }
      return false;
    }
    if ((key === 'usersTable' || key === 'usersTableBody') && tr.dataset?.userId) {
      w?.openUserPermModal?.(Number(tr.dataset.userId), tr.dataset.userPending === '1');
      return true;
    }
    if ((key === 'formsManagerTable' || key === 'formsManagerTableBody') && Number(tr.dataset?.formId)) {
      const formId = Number(tr.dataset.formId);
      if (tr.querySelector?.('button[onclick*="openRenameFormBox"]')) w?.openRenameFormBox?.(formId);
      else w?.selectFormFromManager?.(formId);
      return true;
    }
    if (key === 'srvFbTableBody' && tr.dataset?.ticketId) {
      Promise.resolve(w?.selectServiceFeedbackTicket?.(Number(tr.dataset.ticketId))).then(() => {
        (document?.getElementById?.('srvFbStatusSelect') || document?.getElementById?.('srvFbAdminNoteInput'))?.focus?.();
      });
      return true;
    }
    if (key === 'srvLogsTableBody' && tr.dataset?.logId) {
      w?.selectServiceLog?.(Number(tr.dataset.logId));
      const pre = document?.getElementById?.('srvDetailPre');
      if (pre) { pre.tabIndex = 0; pre.focus?.(); }
      return true;
    }
    if ((key === 'emailHistoryRecipientsTbody' || key === 'liveMailHistoryRecipientsTbody') && Number(tr.dataset?.regId) > 0) {
      w?.openRecordEditModal?.(Number(tr.dataset.regId), 'modal-sec-notes-mail');
      return true;
    }
    if (key === 'auditTableBody' && Number(tr.dataset?.regId) > 0) {
      w?.openRecordEditModal?.(Number(tr.dataset.regId));
      return true;
    }
  }
  return false;
}

const zIndexOf = (el) => Number(el.style?.zIndex) || (typeof getComputedStyle === 'function' && Number(getComputedStyle(el).zIndex)) || 0;

function closeTopModal(selector) {
  const list = qAll(document, selector).filter(isShown);
  if (!list.length) return false;
  const modal = list.reduce((a, b) => (zIndexOf(b) >= zIndexOf(a) ? b : a));
  const closeBtn = modal.querySelector?.('.win-titlebar-controls .win-btn-control');
  if (closeBtn) closeBtn.click?.();
  else if (modal.id && typeof getWin()?.closeModal === 'function') getWin().closeModal(modal.id);
  else if (modal.style) modal.style.display = 'none';
  return true;
}

function handleEscape(e) {
  const w = getWin();
  const exp = document?.getElementById?.('exportMenuDropdown') || document?.getElementById?.('exportDropdownMenu');
  if (isExportOpen(exp)) { e.preventDefault?.(); w?.closeExportMenu?.(); return true; }
  if (isShown(document?.getElementById?.('renameFormBox'))) { e.preventDefault?.(); w?.closeRenameFormBox?.(); return true; }
  if (isShown(document?.getElementById?.('importEditionBox'))) { e.preventDefault?.(); w?.closeImportEditionBox?.(); return true; }
  if (closeTopModal('.win-modal-backdrop:not(.fullscreen-modal-backdrop)')) { e.preventDefault?.(); return true; }
  if (closeTopModal('.win-modal-backdrop.fullscreen-modal-backdrop')) { e.preventDefault?.(); return true; }
  return false;
}

function submitForm(form) {
  if (!form) return false;
  if (typeof form.requestSubmit === 'function') form.requestSubmit();
  else form.querySelector?.('[type="submit"]:not(:disabled)')?.click?.();
  return true;
}

function findPrimaryBtn(root) {
  return qAll(root, '.btn-default:not(:disabled)').find((b) => !b.disabled && isShown(b)) || null;
}

function handleTextareaCtrlEnter(e, target) {
  if (!(e.ctrlKey || e.metaKey)) return false;
  const w = getWin();
  const id = target?.id || '';
  e.preventDefault?.();
  if (id === 'kioskDetailMessageInput') { w?.saveSelectedKioskMessage?.(); return true; }
  if (id === 'srvFbAdminNoteInput') { document?.querySelector?.('button[onclick*="saveServiceFeedbackTicket"]')?.click?.(); return true; }
  if (id === 'fbDraftDesc' || id === 'fbInputDescription') { w?.submitDesktopFeedbackTicket?.(); return true; }
  const form = target?.closest?.('form');
  if (form) return submitForm(form);
  const modal = target?.closest?.('.win-modal-backdrop');
  const primary = modal ? findPrimaryBtn(modal) : null;
  if (primary) { primary.click?.(); return true; }
  return false;
}

function handleInlineOrModalEnter(e, target) {
  const w = getWin();
  const id = target?.id || '';
  const actions = {
    renameFormTitle: () => w?.submitRenameForm?.(),
    renameFormSlug: () => w?.submitRenameForm?.(),
    renameFormSheetTab: () => w?.submitRenameForm?.(),
    kioskDetailUidInput: () => w?.saveSelectedKioskUid?.(),
    catalogNewColLabel: () => document?.getElementById?.('catalogNewColAdd')?.click?.(),
    catalogNewColOptions: () => document?.getElementById?.('catalogNewColAdd')?.click?.(),
    srvFbStatusSelect: () => document?.querySelector?.('button[onclick*="saveServiceFeedbackTicket"]')?.click?.(),
    fbDraftSubject: () => w?.submitDesktopFeedbackTicket?.(),
    fbInputSubject: () => w?.submitDesktopFeedbackTicket?.()
  };
  if (actions[id]) { e.preventDefault?.(); actions[id](); return true; }
  if ((target?.hasAttribute?.('data-col-label') || target?.dataset?.colLabel !== undefined) && target?.closest?.('#catalogDialogBody')) {
    e.preventDefault?.(); target.closest?.('tr')?.querySelector?.('[data-col-rename]')?.click?.(); return true;
  }
  if (id && SEARCH_TABLE_MAP[id] && id !== 'searchInput') {
    e.preventDefault?.(); focusFirstTableRow(SEARCH_TABLE_MAP[id]); return true;
  }
  const tag = elTag(target);
  if (tag === 'BUTTON' || tag === 'A') return false;
  const modal = target?.closest?.('.win-modal-backdrop:not(.fullscreen-modal-backdrop)');
  if (modal && isShown(modal)) {
    const form = target?.closest?.('form') || qAll(modal, 'form').find(isShown);
    if (form) { e.preventDefault?.(); return submitForm(form); }
    const primary = findPrimaryBtn(modal);
    if (primary) { e.preventDefault?.(); primary.click?.(); return true; }
  }
  return false;
}

function cycleFocus(items, dir, wrap = true, curEl = document?.activeElement) {
  if (!items.length) return false;
  const cur = items.indexOf(curEl);
  let idx;
  if (wrap) idx = cur === -1 ? (dir > 0 ? 0 : items.length - 1) : (cur + dir + items.length) % items.length;
  else idx = Math.max(0, Math.min(items.length - 1, (cur === -1 ? 0 : cur) + dir));
  items[idx]?.focus?.();
  return items[idx] || false;
}

function handleMenuOrNavArrows(e, target) {
  const dirDown = e.key === 'ArrowDown' ? 1 : (e.key === 'ArrowUp' ? -1 : 0);
  const exp = document?.getElementById?.('exportMenuDropdown') || document?.getElementById?.('exportDropdownMenu');
  if (isExportOpen(exp) && dirDown) {
    const items = qAll(exp, '.win-dropdown-item, [role="menuitem"], button').filter(isShown);
    if (items.length) { e.preventDefault?.(); cycleFocus(items, dirDown, true); return true; }
  }
  const catItem = target?.closest?.('#catalogsList .catalogs-item');
  if (catItem && dirDown) {
    const next = cycleFocus(qAll(catItem.closest('#catalogsList'), '.catalogs-item').filter(isShown), dirDown, false, catItem);
    if (next) { e.preventDefault?.(); next.click?.(); return true; }
  }
  const card = target?.closest?.('#emailHistoryCampaignsList .email-history-card, #liveMailHistoryCampaignsList .email-history-card');
  if (card) {
    if (e.key === 'Enter') { e.preventDefault?.(); card.click?.(); return true; }
    if (dirDown) {
      const list = card.closest('#emailHistoryCampaignsList, #liveMailHistoryCampaignsList');
      const next = cycleFocus(qAll(list, '.email-history-card').filter(isShown), dirDown, false, card);
      if (next) { e.preventDefault?.(); next.click?.(); return true; }
    }
  }
  const dirSide = e.key === 'ArrowRight' ? 1 : (e.key === 'ArrowLeft' ? -1 : 0);
  const tab = dirSide ? target?.closest?.('.win-tab') : null;
  if (tab) {
    const tabs = qAll(tab.closest?.('.win-tabs'), '.win-tab').filter(isShown);
    if (tabs.length > 1) {
      e.preventDefault?.();
      const next = cycleFocus(tabs, dirSide, true, tab);
      next?.click?.();
      return true;
    }
  }
  const btn = dirSide ? target?.closest?.('.win-btn') : null;
  if (btn) {
    const foot = btn.closest?.('.catalog-dialog-foot')
      || (btn.closest?.('.modal-content-window') && !btn.parentElement?.querySelector?.('input, select, textarea') ? btn.parentElement : null);
    const btns = qAll(foot, '.win-btn:not(:disabled)').filter((b) => !b.disabled && isShown(b));
    if (btns.length > 1 && btns.includes(btn)) { e.preventDefault?.(); cycleFocus(btns, dirSide, true, btn); return true; }
  }
  return false;
}

function handleTableRowKeydown(e, tr) {
  const table = tr?.closest?.('table.win-table') || tr?.closest?.('table') || tr?.parentElement;
  if (!table) return false;
  const tableId = table.id || '';
  const w = getWin();
  const interactiveChild = e.target !== tr && isInteractive(e.target);

  if (e.ctrlKey && tableId === 'dataTable' && (e.key === 'PageDown' || e.key === 'PageUp')) {
    e.preventDefault?.();
    if (e.key === 'PageDown') w?.nextPage?.(); else w?.prevPage?.();
    return true;
  }
  const navDelta = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
  if (e.key in navDelta || e.key === 'Home' || e.key === 'End') {
    const rows = getDataRows(table);
    const idx = rows.indexOf(tr);
    if (idx === -1) return false;
    const nextIdx = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, idx + navDelta[e.key]));
    e.preventDefault?.();
    const next = rows[nextIdx];
    activateTableRow(table, next);
    next.scrollIntoView?.({ block: 'nearest' });
    syncMasterDetail(table, next);
    if (tableId === 'dataTable' && e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const cb = next.querySelector?.('.row-select-checkbox');
      const id = Number(next.dataset?.id || cb?.dataset?.id);
      if (cb && id) { cb.checked = true; w?.toggleRowSelection?.(id, true, e); }
    }
    return true;
  }
  if (e.key === ' ' && !interactiveChild && tableId === 'dataTable') {
    const cb = tr.querySelector?.('.row-select-checkbox');
    const id = Number(tr.dataset?.id || cb?.dataset?.id);
    if (cb && id) { e.preventDefault?.(); cb.checked = !cb.checked; w?.toggleRowSelection?.(id, cb.checked, e); return true; }
  }
  if (e.key === 'Delete' && !interactiveChild && tableId === 'catalogsGrid') {
    e.preventDefault?.();
    if (tr.dataset?.rowId) tr.click?.();
    w?.deleteSelectedCatalogRow?.();
    return true;
  }
  if (e.key === 'F2' && tableId === 'kioskParticipantsTable') {
    e.preventDefault?.();
    if (tr.dataset?.kioskId) w?.selectKioskParticipant?.(Number(tr.dataset.kioskId));
    const uid = document?.getElementById?.('kioskDetailUidInput');
    uid?.focus?.(); uid?.select?.();
    return true;
  }
  if (e.key === 'Enter' && !interactiveChild && runRowAction(tr, false)) {
    e.preventDefault?.();
    return true;
  }
  return false;
}

/**
 * Global keydown handler providing layered Escape, dialog Enter/Ctrl+Enter,
 * table row navigation, and Win98 list/tab/menu keyboard control.
 * @param {KeyboardEvent} e
 * @returns {boolean}
 */
export function handleGlobalKeydown(e) {
  if (!e || e.isComposing || typeof document === 'undefined') return false;
  const target = e.target;
  if (e.key === 'Escape') return handleEscape(e);
  if (handleModalTab(e)) return true;

  if (isTypingTarget(target)) {
    if (e.key === 'ArrowDown' && target?.id && SEARCH_TABLE_MAP[target.id]) {
      e.preventDefault?.();
      return focusFirstTableRow(SEARCH_TABLE_MAP[target.id]);
    }
    if (e.key === 'Enter') {
      return elTag(target) === 'TEXTAREA' ? handleTextareaCtrlEnter(e, target) : handleInlineOrModalEnter(e, target);
    }
    return false;
  }

  if (handleMenuOrNavArrows(e, target)) return true;
  const tr = target?.closest?.('table.win-table tbody tr') || (elTag(target) === 'TR' && isDataRow(target) ? target : null);
  if (tr && isDataRow(tr) && handleTableRowKeydown(e, tr)) return true;
  if (e.key === 'Enter') return handleInlineOrModalEnter(e, target);
  return false;
}

function onDocumentClick(e) {
  if (e.target?.closest?.(`${INTERACTIVE_SEL}, .inline-edit-input`)) return;
  const tr = e.target?.closest?.('table.win-table tbody tr');
  if (!tr || !isDataRow(tr)) return;
  // The same click has just opened the cell editor; focusing the row would close it again.
  if (tr.querySelector?.('.inline-edit-input')) return;
  const table = tr.closest?.('table');
  if (table) activateTableRow(table, tr);
}

function onDocumentDblclick(e) {
  if (e.target?.closest?.(INTERACTIVE_SEL)) return;
  const tr = e.target?.closest?.('table.win-table tbody tr');
  if (tr && isDataRow(tr)) runRowAction(tr, true);
}

/**
 * Installs global delegated keyboard, click, and dblclick listeners (idempotent per document).
 */
export function installKeyboardNav() {
  if (typeof document === 'undefined' || installedDocs.has(document)) return;
  if (document.documentElement?.dataset?.keyboardNavInstalled) return;
  installedDocs.add(document);
  if (document.documentElement?.dataset) document.documentElement.dataset.keyboardNavInstalled = '1';
  document.addEventListener('keydown', handleGlobalKeydown);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('dblclick', onDocumentDblclick);
}

installKeyboardNav();
