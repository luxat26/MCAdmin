import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState, updateAdminState } from '../public/js/admin/core/state.js';
import { openModal, closeModal } from '../public/js/admin/core/window-manager.js';
import { installKeyboardNav, handleGlobalKeydown } from '../public/js/admin/core/keyboard-nav.js';
import { selectCatalogRow } from '../public/js/admin/windows/catalogs.js';
import { selectServiceFeedbackTicket } from '../public/js/admin/windows/feedback-tickets.js';
import { selectServiceLog } from '../public/js/admin/windows/service-logs.js';

/** Lightweight fake DOM node with selector matching for isolated unit tests. */
function makeEl(tag, opts = {}) {
  const classes = new Set(opts.classes || []);
  const attrs = new Map(Object.entries(opts.attrs || {}));
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    id: opts.id || '',
    type: opts.type || '',
    disabled: Boolean(opts.disabled),
    hidden: Boolean(opts.hidden),
    checked: Boolean(opts.checked),
    tabIndex: opts.tabIndex ?? -1,
    value: opts.value ?? '',
    colSpan: opts.colSpan ?? 1,
    dataset: { ...(opts.dataset || {}) },
    style: { ...(opts.style || {}) },
    parentElement: null,
    children,
    isConnected: true,
    focused: false,
    clicked: 0,
    submitted: 0,
    scrolled: 0,
    _innerHTML: opts.innerHTML ?? '',
    _innerSets: 0,
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerSets += 1; this._innerHTML = v; },
    get cells() { return this.tagName === 'TR' ? children : undefined; },
    get rows() { return (this.tagName === 'TABLE' || this.tagName === 'TBODY') ? children.filter((c) => c.tagName === 'TR') : undefined; },
    get tBodies() { return this.tagName === 'TABLE' ? children.filter((c) => c.tagName === 'TBODY') : undefined; },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (force ? (classes.add(c), true) : (classes.delete(c), false))),
      contains: (c) => classes.has(c)
    },
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (k === 'id' ? el.id : attrs.get(k) ?? null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: (ev) => {
      ev.target ||= el;
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
    focus() { el.focused = true; if (globalThis.document) globalThis.document.activeElement = el; },
    select() {},
    scrollIntoView() { el.scrolled += 1; },
    click() { el.clicked += 1; opts.onClick?.(el); },
    requestSubmit() { el.submitted += 1; },
    append(...nodes) {
      for (const n of nodes) {
        n.parentElement = el;
        children.push(n);
      }
      return el;
    },
    matches(selector) {
      return selector.split(',').some((part) => matchSimple(el, part.trim()));
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    }
  };
  return el;
}

function matchSimple(el, sel) {
  if (!sel) return false;
  const parts = sel.trim().split(/\s+/);
  if (parts.length > 1) {
    if (!matchAtom(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (cur && !matchAtom(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }
  return matchAtom(el, sel);
}

function matchAtom(el, atom) {
  let rest = atom;
  for (const notMatch of [...rest.matchAll(/:not\(([^)]+)\)/g)]) {
    if (matchAtom(el, notMatch[1])) return false;
    rest = rest.replace(notMatch[0], '');
  }
  if (rest.includes(':disabled')) {
    if (!el.disabled) return false;
    rest = rest.replace(':disabled', '');
  }
  const attrMatches = [...rest.matchAll(/\[([^\]=*]+)(?:(\*)?="([^"]*)")?\]/g)];
  for (const m of attrMatches) {
    const [, name, star, val] = m;
    const actual = el.getAttribute(name);
    if (val === undefined) {
      if (!el.hasAttribute(name) && !(name.startsWith('data-') && toCamel(name.slice(5)) in el.dataset)) return false;
    } else if (star === '*') {
      if (!String(actual || '').includes(val)) return false;
    } else if (String(actual ?? '') !== val) {
      return false;
    }
    rest = rest.replace(m[0], '');
  }
  const tagMatch = /^[a-zA-Z0-9-]+/.exec(rest);
  if (tagMatch && el.tagName !== tagMatch[0].toUpperCase()) return false;
  for (const idM of rest.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (el.id !== idM[1]) return false;
  }
  for (const clM of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!el.classList.contains(clM[1])) return false;
  }
  return true;
}

const toCamel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function withFakeDom(fn) {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origFetch = globalThis.fetch;
  const root = makeEl('html');
  const listeners = new Map();
  const doc = {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: (type, cb) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    },
    dispatch: (type, ev) => {
      for (const cb of listeners.get(type) || []) cb(ev);
    }
  };
  const win = {};
  globalThis.document = doc;
  globalThis.window = win;
  return Promise.resolve()
    .then(() => fn({ root, doc, win }))
    .finally(() => {
      globalThis.document = origDoc;
      globalThis.window = origWin;
      globalThis.fetch = origFetch;
    });
}

function keyEv(key, target, extra = {}) {
  let prevented = false;
  return {
    key,
    target,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    preventDefault() { prevented = true; },
    get defaultPrevented() { return prevented; },
    ...extra
  };
}

test('In-place výběr řádku: Číselníky, Tickety i Servisní log nepřepisují innerHTML při kliku na vykreslený řádek', async () => {
  await withFakeDom(async ({ root }) => {
    const grid = makeEl('table', { id: 'catalogsGrid', classes: ['win-table'] });
    const gridBody = makeEl('tbody');
    const r1 = makeEl('tr', { dataset: { rowId: '10' }, classes: ['selected'] });
    const r2 = makeEl('tr', { dataset: { rowId: '20' } });
    gridBody.append(r1, r2);
    grid.append(gridBody);

    const fbBody = makeEl('tbody', { id: 'srvFbTableBody' });
    const fb1 = makeEl('tr', { dataset: { ticketId: '1' }, classes: ['selected'] });
    const fb2 = makeEl('tr', { dataset: { ticketId: '2' } });
    fbBody.append(fb1, fb2);

    const logBody = makeEl('tbody', { id: 'srvLogsTableBody' });
    const l1 = makeEl('tr', { dataset: { logId: '5' }, classes: ['selected'] });
    const l2 = makeEl('tr', { dataset: { logId: '6' } });
    logBody.append(l1, l2);
    const detailPre = makeEl('pre', { id: 'srvDetailPre' });

    root.append(grid, fbBody, logBody, detailPre);

    const prevState = {
      serviceFeedbackTickets: adminState.serviceFeedbackTickets,
      serviceFeedbackSelectedId: adminState.serviceFeedbackSelectedId,
      serviceLogs: adminState.serviceLogs,
      serviceLogsSelectedId: adminState.serviceLogsSelectedId
    };
    try {
      selectCatalogRow(20);
      assert.equal(grid._innerSets, 0);
      assert.equal(r1.classList.contains('selected'), false);
      assert.equal(r2.classList.contains('selected'), true);

      globalThis.fetch = async () => ({ ok: true, json: async () => ({ ticket: null }) });
      updateAdminState({
        serviceFeedbackTickets: [{ id: 1 }, { id: 2 }],
        serviceFeedbackSelectedId: 1,
        serviceLogs: [{ id: 5, ts: 't1', level: 'error', message: 'a' }, { id: 6, ts: 't2', level: 'warn', message: 'b' }],
        serviceLogsSelectedId: 5
      });

      await selectServiceFeedbackTicket(2);
      assert.equal(fbBody._innerSets, 0);
      assert.equal(fb1.classList.contains('selected'), false);
      assert.equal(fb2.classList.contains('selected'), true);

      selectServiceLog(6);
      assert.equal(logBody._innerSets, 0);
      assert.equal(l1.classList.contains('selected'), false);
      assert.equal(l2.classList.contains('selected'), true);
    } finally {
      updateAdminState(prevState);
    }
  });
});

test('window-manager openModal/closeModal automaticky fokusne vstup a vrátí fokus po zavření', async () => {
  await withFakeDom(async ({ root, doc }) => {
    const trigger = makeEl('button', { id: 'triggerBtn' });
    const modal = makeEl('div', { id: 'testModal', classes: ['win-modal-backdrop'], style: { display: 'none' } });
    const input = makeEl('input', { id: 'modalFirstInput', type: 'text' });
    const full = makeEl('div', { id: 'fullModal', classes: ['win-modal-backdrop', 'fullscreen-modal-backdrop'], style: { display: 'none' } });
    const fullInput = makeEl('input', { id: 'fullInput', type: 'text' });
    modal.append(input);
    full.append(fullInput);
    root.append(trigger, modal, full);

    doc.activeElement = trigger;
    openModal('testModal');
    await Promise.resolve();
    assert.equal(doc.activeElement, input);

    closeModal('testModal');
    assert.equal(doc.activeElement, trigger);

    doc.activeElement = trigger;
    openModal('fullModal');
    await Promise.resolve();
    assert.equal(doc.activeElement, trigger, 'fullscreen modal nesmí krást fokus');
    closeModal('fullModal');
  });
});

test('Vrstvený Escape zavírá vždy nejvyšší vrstvu a neshodí podkladové fullscreen okno', async () => {
  await withFakeDom(async ({ root, win }) => {
    let exportClosed = 0;
    let renameClosed = 0;
    let dialogClosed = 0;
    let fullClosed = 0;

    win.closeExportMenu = () => { exportClosed += 1; expMenu.style.display = 'none'; };
    win.closeRenameFormBox = () => { renameClosed += 1; renameBox.style.display = 'none'; };

    const expMenu = makeEl('div', { id: 'exportMenuDropdown', classes: ['open'], style: { display: 'block' } });
    const renameBox = makeEl('div', { id: 'renameFormBox', style: { display: 'block' } });
    const full = makeEl('div', { id: 'catalogsModalBackdrop', classes: ['win-modal-backdrop', 'fullscreen-modal-backdrop'], style: { display: 'flex' } });
    const fullControls = makeEl('div', { classes: ['win-titlebar-controls'] });
    fullControls.append(makeEl('button', { classes: ['win-btn-control'], onClick: () => { fullClosed += 1; full.style.display = 'none'; } }));
    full.append(fullControls);

    const dialog = makeEl('div', { id: 'catalogDialogBackdrop', classes: ['win-modal-backdrop'], style: { display: 'flex', zIndex: '120' } });
    const dlgControls = makeEl('div', { classes: ['win-titlebar-controls'] });
    dlgControls.append(makeEl('button', { classes: ['win-btn-control'], onClick: () => { dialogClosed += 1; dialog.style.display = 'none'; } }));
    dialog.append(dlgControls);

    root.append(expMenu, renameBox, full, dialog);

    handleGlobalKeydown(keyEv('Escape', root));
    assert.equal(exportClosed, 1);
    assert.equal(renameClosed, 0);

    handleGlobalKeydown(keyEv('Escape', root));
    assert.equal(renameClosed, 1);
    assert.equal(dialogClosed, 0);

    handleGlobalKeydown(keyEv('Escape', root));
    assert.equal(dialogClosed, 1);
    assert.equal(fullClosed, 0, 'podkladové fullscreen okno musí zůstat otevřené');

    handleGlobalKeydown(keyEv('Escape', root));
    assert.equal(fullClosed, 1);
  });
});

test('Enter v modalu s/bez <form>, textarea Enter vs Ctrl+Enter a inline vstupy', async () => {
  await withFakeDom(async ({ root, win }) => {
    let renamed = 0;
    let savedFb = 0;
    let savedDesktopFb = 0;
    win.submitRenameForm = () => { renamed += 1; };
    win.submitDesktopFeedbackTicket = () => { savedDesktopFb += 1; };

    // Modal bez <form>
    const dlg = makeEl('div', { id: 'saveViewModalBackdrop', classes: ['win-modal-backdrop'], style: { display: 'flex' } });
    const dlgInput = makeEl('input', { type: 'text' });
    const dlgBtn = makeEl('button', { classes: ['win-btn', 'btn-default'] });
    dlg.append(dlgInput, dlgBtn);

    // Modal s <form>
    const formModal = makeEl('div', { id: 'formModalBackdrop', classes: ['win-modal-backdrop'], style: { display: 'flex' } });
    const form = makeEl('form');
    const formInput = makeEl('input', { type: 'text' });
    const ta = makeEl('textarea');
    form.append(formInput, ta);
    formModal.append(form);

    // Inline + Service feedback textarea + Desktop feedback textarea
    const renameInput = makeEl('input', { id: 'renameFormTitle', type: 'text' });
    const srvTa = makeEl('textarea', { id: 'srvFbAdminNoteInput' });
    const srvSaveBtn = makeEl('button', { attrs: { onclick: 'saveServiceFeedbackTicket(9)' }, onClick: () => { savedFb += 1; } });
    const fbDesc = makeEl('textarea', { id: 'fbDraftDesc' });

    root.append(dlg, formModal, renameInput, srvTa, srvSaveBtn, fbDesc);

    handleGlobalKeydown(keyEv('Enter', dlgInput));
    assert.equal(dlgBtn.clicked, 1);

    handleGlobalKeydown(keyEv('Enter', formInput));
    assert.equal(form.submitted, 1);

    assert.equal(handleGlobalKeydown(keyEv('Enter', ta)), false, 'prostý Enter v textarea nesmí odeslat');
    handleGlobalKeydown(keyEv('Enter', ta, { ctrlKey: true }));
    assert.equal(form.submitted, 2);

    handleGlobalKeydown(keyEv('Enter', srvTa, { ctrlKey: true }));
    assert.equal(savedFb, 1);

    handleGlobalKeydown(keyEv('Enter', fbDesc, { ctrlKey: true }));
    assert.equal(savedDesktopFb, 1);

    handleGlobalKeydown(keyEv('Enter', renameInput));
    assert.equal(renamed, 1);
  });
});

test('Tabulky: šipky/Home/End, Space v #dataTable, Delete v #catalogsGrid, dblclick + Enter, záložky a ochrana vstupů', async () => {
  await withFakeDom(async ({ root, doc, win }) => {
    const calls = [];
    win.openRecordEditModal = (id, tab) => calls.push(['record', id, tab || '']);
    win.openUserPermModal = (id, pending) => calls.push(['user', id, pending]);
    win.openRenameFormBox = (id) => calls.push(['renameForm', id]);
    win.openEditFieldModal = (key) => calls.push(['field', key]);
    win.toggleRowSelection = (id, checked) => calls.push(['select', id, checked]);
    win.deleteSelectedCatalogRow = () => calls.push(['catDelete']);

    // #dataTable
    const dataTable = makeEl('table', { id: 'dataTable', classes: ['win-table'] });
    const dtBody = makeEl('tbody');
    const dt1 = makeEl('tr', { dataset: { id: '11' }, tabIndex: 0 });
    dt1.append(makeEl('input', { type: 'checkbox', classes: ['row-select-checkbox'], dataset: { id: '11' } }));
    const dt2 = makeEl('tr', { dataset: { id: '22' } });
    dt2.append(makeEl('input', { type: 'checkbox', classes: ['row-select-checkbox'], dataset: { id: '22' } }));
    const dt3 = makeEl('tr', { dataset: { id: '33' } });
    dtBody.append(dt1, dt2, dt3);
    dataTable.append(dtBody);

    // #catalogsGrid + #catalogSearchInput
    const catSearch = makeEl('input', { id: 'catalogSearchInput', type: 'search' });
    const catGrid = makeEl('table', { id: 'catalogsGrid', classes: ['win-table'] });
    const catBody = makeEl('tbody');
    const cat1 = makeEl('tr', { dataset: { rowId: '101' } });
    catBody.append(cat1);
    catGrid.append(catBody);

    // #usersTable, #formsManagerTable, #emailHistoryRecipientsTbody, #auditTableBody, #builderFieldsTable
    const usersTable = makeEl('table', { id: 'usersTable', classes: ['win-table'] });
    const uRow = makeEl('tr', { dataset: { userId: '7', userPending: '1' } });
    uRow.append(makeEl('td'));
    usersTable.append(makeEl('tbody').append(uRow));

    const mgrTable = makeEl('table', { id: 'formsManagerTable', classes: ['win-table'] });
    const mRow = makeEl('tr', { dataset: { formId: '3' } });
    mRow.append(makeEl('td').append(makeEl('button', { attrs: { onclick: 'openRenameFormBox(3)' } })));
    mgrTable.append(makeEl('tbody').append(mRow));

    const mailTable = makeEl('table', { classes: ['win-table'] });
    const mailBody = makeEl('tbody', { id: 'emailHistoryRecipientsTbody' });
    const mailRow = makeEl('tr', { dataset: { regId: '42' } });
    mailRow.append(makeEl('td'));
    mailBody.append(mailRow);
    mailTable.append(mailBody);

    const audTable = makeEl('table', { classes: ['win-table'] });
    const audBody = makeEl('tbody', { id: 'auditTableBody' });
    const audRow = makeEl('tr', { dataset: { regId: '55' } });
    audRow.append(makeEl('td'));
    audBody.append(audRow);
    audTable.append(audBody);

    const bldTable = makeEl('table', { id: 'builderFieldsTable', classes: ['win-table'] });
    const bldRow = makeEl('tr', { dataset: { fieldKey: 'email' } });
    bldTable.append(makeEl('tbody').append(bldRow));

    // .win-tabs
    const tabBar = makeEl('div', { classes: ['win-tabs'] });
    const tab1 = makeEl('button', { classes: ['win-tab'] });
    const tab2 = makeEl('button', { classes: ['win-tab'] });
    tabBar.append(tab1, tab2);

    // Regular input (should not steal Space/Delete/ArrowDown)
    const plainInput = makeEl('input', { id: 'plainInput', type: 'text' });

    root.append(dataTable, catSearch, catGrid, usersTable, mgrTable, mailTable, audTable, bldTable, tabBar, plainInput);
    installKeyboardNav();

    // ArrowDown / End / Home / Space / Enter on #dataTable
    doc.activeElement = dt1;
    handleGlobalKeydown(keyEv('ArrowDown', dt1));
    assert.equal(doc.activeElement, dt2);
    assert.equal(dt2.classList.contains('kb-row-active'), true);
    assert.equal(dt2.scrolled, 1);

    handleGlobalKeydown(keyEv('End', dt2));
    assert.equal(doc.activeElement, dt3);
    handleGlobalKeydown(keyEv('Home', dt3));
    assert.equal(doc.activeElement, dt1);

    handleGlobalKeydown(keyEv(' ', dt1));
    handleGlobalKeydown(keyEv('Delete', dt1));
    handleGlobalKeydown(keyEv('Enter', dt1));

    // ArrowDown from #catalogSearchInput -> #catalogsGrid first row, then Delete
    handleGlobalKeydown(keyEv('ArrowDown', catSearch));
    assert.equal(doc.activeElement, cat1);
    handleGlobalKeydown(keyEv('Delete', cat1));

    // dblclick & Enter across tables
    doc.dispatch('dblclick', { target: uRow.cells[0] });
    handleGlobalKeydown(keyEv('Enter', mRow));
    doc.dispatch('dblclick', { target: mailRow.cells[0] });
    doc.dispatch('dblclick', { target: audRow.cells[0] });
    handleGlobalKeydown(keyEv('Enter', bldRow));

    // .win-tabs ArrowRight
    handleGlobalKeydown(keyEv('ArrowRight', tab1));
    assert.equal(doc.activeElement, tab2);
    assert.equal(tab2.clicked, 1);

    // Typing protection
    assert.equal(handleGlobalKeydown(keyEv('ArrowDown', plainInput)), false);
    assert.equal(handleGlobalKeydown(keyEv(' ', plainInput)), false);
    assert.equal(handleGlobalKeydown(keyEv('Delete', plainInput)), false);

    assert.deepEqual(calls, [
      ['select', 11, true],
      ['record', 11, ''],
      ['catDelete'],
      ['user', 7, true],
      ['renameForm', 3],
      ['record', 42, 'modal-sec-notes-mail'],
      ['record', 55, ''],
      ['field', 'email']
    ]);
  });
});

test('Nedochází k duplicitě dblclick, fungují F2/PageUp/PageDown/Ctrl+PageDown/Shift+ArrowDown, zbylé tabulky i Ctrl+Enter v #srvFbAdminNoteInput', async () => {
  await withFakeDom(async ({ root, doc, win }) => {
    const calls = [];
    Object.assign(win, {
      openRecordEditModal: (id, tab) => calls.push(['record', id, tab || '']),
      openKioskParticipantModesModal: (id) => calls.push(['kioskModes', id]),
      selectKioskParticipant: (id) => calls.push(['kioskSelect', id]),
      openEditFieldModal: (key) => calls.push(['field', key]),
      toggleRowSelection: (id, checked) => calls.push(['select', id, checked]),
      nextPage: () => calls.push(['nextPage']),
      prevPage: () => calls.push(['prevPage']),
      selectServiceFeedbackTicket: async (id) => calls.push(['fbSelect', id]),
      selectServiceLog: (id) => calls.push(['logSelect', id])
    });

    const mkTable = (id, rows, tbodyId = '') => {
      const t = makeEl('table', { id, classes: ['win-table'] });
      const b = makeEl('tbody', { id: tbodyId });
      for (const r of rows) { r.append(makeEl('td')); b.append(r); }
      return t.append(b);
    };
    const dt1 = makeEl('tr', { dataset: { id: '1' } });
    dt1.append(makeEl('input', { type: 'checkbox', classes: ['row-select-checkbox'], dataset: { id: '1' } }));
    const dt2 = makeEl('tr', { dataset: { id: '2' } });
    dt2.append(makeEl('input', { type: 'checkbox', classes: ['row-select-checkbox'], dataset: { id: '2' } }));
    const dt3 = makeEl('tr', { dataset: { id: '3' } });
    const dataTable = mkTable('dataTable', [dt1, dt2, dt3]);

    const catRow = makeEl('tr', { dataset: { rowId: '9' } });
    const kioskRow = makeEl('tr', { dataset: { kioskId: '88' } });
    const kioskUid = makeEl('input', { id: 'kioskDetailUidInput', type: 'text' });
    const bldRow = makeEl('tr', { dataset: { fieldKey: 'phone' } });
    const fbRow = makeEl('tr', { dataset: { ticketId: '15' } });
    const logRow = makeEl('tr', { dataset: { logId: '25' } });
    const srvDetailPre = makeEl('pre', { id: 'srvDetailPre' });
    const liveMailRow = makeEl('tr', { dataset: { regId: '61' } });
    const auditRow = makeEl('tr', { dataset: { regId: '71' } });

    const copyAiBtn = makeEl('button', { classes: ['win-btn', 'btn-default'], attrs: { onclick: 'copyServiceFeedbackTicketForAi(15)' }, onClick: () => calls.push(['copyAi', 15]) });
    const srvNote = makeEl('textarea', { id: 'srvFbAdminNoteInput' });
    const saveFbBtn = makeEl('button', { classes: ['win-btn', 'btn-default'], attrs: { onclick: 'saveServiceFeedbackTicket(15)' }, onClick: () => calls.push(['saveFb', 15]) });

    root.append(
      dataTable, mkTable('catalogsGrid', [catRow]), mkTable('kioskParticipantsTable', [kioskRow]), kioskUid,
      mkTable('builderFieldsTable', [bldRow]), mkTable('', [fbRow], 'srvFbTableBody'),
      mkTable('', [logRow], 'srvLogsTableBody'), srvDetailPre,
      mkTable('', [liveMailRow], 'liveMailHistoryRecipientsTbody'), mkTable('', [auditRow], 'auditTableBody'),
      copyAiBtn, srvNote, saveFbBtn
    );
    installKeyboardNav();

    // dblclick na tabulkách s vlastním dblclickem nesmí spouštět akci podruhé
    for (const r of [dt1, catRow, kioskRow, bldRow]) doc.dispatch('dblclick', { target: r.cells[0] });
    assert.deepEqual(calls, []);

    handleGlobalKeydown(keyEv('ArrowDown', dt1, { shiftKey: true }));
    assert.equal(doc.activeElement, dt2);
    handleGlobalKeydown(keyEv('PageDown', dt1));
    assert.equal(doc.activeElement, dt3);
    handleGlobalKeydown(keyEv('PageUp', dt3));
    assert.equal(doc.activeElement, dt1);
    handleGlobalKeydown(keyEv('PageDown', dt1, { ctrlKey: true }));
    handleGlobalKeydown(keyEv('PageUp', dt1, { ctrlKey: true }));

    handleGlobalKeydown(keyEv('F2', kioskRow));
    assert.equal(doc.activeElement, kioskUid);
    handleGlobalKeydown(keyEv('Enter', kioskRow));

    handleGlobalKeydown(keyEv('Enter', fbRow));
    await Promise.resolve();
    handleGlobalKeydown(keyEv('Enter', logRow));
    assert.equal(doc.activeElement, srvDetailPre);
    doc.dispatch('dblclick', { target: liveMailRow.cells[0] });
    doc.dispatch('dblclick', { target: auditRow.cells[0] });
    handleGlobalKeydown(keyEv('Enter', srvNote, { ctrlKey: true }));

    assert.deepEqual(calls, [
      ['select', 2, true], ['nextPage'], ['prevPage'],
      ['kioskSelect', 88], ['kioskModes', 88], ['fbSelect', 15], ['logSelect', 25],
      ['record', 61, 'modal-sec-notes-mail'], ['record', 71, ''], ['saveFb', 15]
    ]);
  });
});

test('Rychlá úprava: klik, který otevřel editor buňky, nepřesune fokus na řádek (#398)', async () => {
  await withFakeDom(async ({ root, doc }) => {
    const table = makeEl('table', { id: 'dataTable', classes: ['win-table'] });
    const body = makeEl('tbody');
    const row = makeEl('tr', { dataset: { id: '1' } });
    const cell = makeEl('td', { classes: ['cell-editable'] });
    root.append(table.append(body.append(row.append(cell))));
    installKeyboardNav();

    const input = makeEl('select', { classes: ['inline-edit-input'] });
    cell.append(input);
    input.focus();
    doc.dispatch('click', { target: cell });
    assert.equal(doc.activeElement, input);

    cell.children.length = 0;
    doc.dispatch('click', { target: cell });
    assert.equal(doc.activeElement, row);
  });
});
