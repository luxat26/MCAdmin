import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState } from '../public/js/admin/core/index.js';
import { onAdminFormChange, selectFormFromManager, deleteAdminForm, submitCreateForm } from '../public/js/admin/windows/forms-manager.js';
import { onCatalogsFormChange } from '../public/js/admin/windows/catalogs.js';
import { onPrintFormChange } from '../public/js/admin/windows/print-center.js';
import { loadRegistrations } from '../public/js/admin/windows/registrations-grid.js';
import { openColumnSelectorModal } from '../public/js/admin/windows/column-filters-modal.js';
import {
  exportSelectedData, deleteSelectedRegistrations, openMailForSelected, toggleOnlySelectedFilter
} from '../public/js/admin/windows/registrations-selection.js';
import { triggerBulkSend } from '../public/js/admin/windows/email.js';
import { triggerLiveMailBulkSend } from '../public/js/admin/windows/live-mail.js';

// #400: hromadné akce po přepnutí ročníku nesmí mířit na registrace předchozího ročníku.
const FORMS = [{ id: 1, title: 'A', is_current_edition: true }, { id: 2, title: 'B' }];
const OLD_ROW = { id: 11, first_name: 'Stará', email: 'old@test.local' };
const NEW_ROW = { id: 22, first_name: 'Nová', email: 'new@test.local' };

/** Minimal DOM (elements appear on first lookup) and a fetch that answers per edition. */
function setup(t, { mode = 'selected', respond } = {}) {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const make = (id) => ({
    id, value: '', textContent: '', innerHTML: '', checked: false, disabled: false, dataset: {}, style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, appendChild() {}, removeChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    focus() {}, remove() {}, click() { links.push(this.href); },
  });
  const links = [];
  const calls = [];
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, make(id));
    return elements.get(id);
  };
  globalThis.document = {
    body: make('body'),
    createElement: () => make('created'),
    getElementById: el,
    querySelector: (sel) => (/TargetMode/.test(sel) ? { value: mode } : null),
    querySelectorAll: () => [],
  };
  globalThis.window = {};
  const answer = (url) => {
    if (url.startsWith('/api/admin/registrations?')) {
      const row = /formId=2/.test(url) ? NEW_ROW : OLD_ROW;
      return { rows: [row], columns: ['first_name'], total: 1, grandTotal: 1, page: 1, pages: 1, mailTargets: { matchedIds: [row.id], allIds: [row.id], emailIds: [row.id], nfcIds: [] } };
    }
    if (url.startsWith('/api/admin/forms') && !url.includes('/field-options')) return FORMS;
    return {};
  };
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    const custom = await respond?.(String(url), opts);
    return { ok: true, status: 200, json: async () => custom ?? answer(String(url)) };
  };
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { superadmin: true, columns: ['first_name', 'last_name'] } },
    currentFormId: 1, currentEditionFormId: 1, adminForms: FORMS, currentPage: 3,
    allMetaColumns: [], availableColumns: ['first_name', 'last_name'], selectedColumns: ['first_name'],
    currentRegistrations: [OLD_ROW], lastTotalMatchedRows: 1, grandTotalRows: 1,
    selectedRegistrationIds: new Set([11]), onlySelectedFilterActive: true, lastCheckedIndex: 0,
    columnFilters: { first_name: { values: ['Stará'], text: '' } }, draftColumnFilters: { first_name: { values: ['Stará'], text: '' } },
    draftSelectedColumns: ['first_name'], columnDistinctValues: { first_name: [{ value: 'Stará', count: 1 }] },
    columnFilterMeta: { first_name: {} }, expandedFilterColKey: 'first_name',
    savedViews: [{ id: 5, name: 'P', config: {} }], currentViewId: 5, currentSort: 'last_name', currentDir: 'desc',
  });
  el('searchInput').value = 'hledaný text pohledu';
  el('savedViewsSelect').value = '5';
  el('delViewBtn').style.display = 'inline-block';
  el('selectAllRowsCheckbox').checked = true;
  el('tableBody').innerHTML = '<tr data-id="11"></tr>';
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete globalThis.window;
  });
  return { el, calls, links };
}

function assertCleared(el) {
  assert.equal(adminState.selectedRegistrationIds.size, 0, 'výběr řádků');
  assert.equal(adminState.onlySelectedFilterActive, false);
  assert.equal(adminState.lastCheckedIndex, null);
  for (const key of ['columnFilters', 'draftColumnFilters', 'columnDistinctValues', 'columnFilterMeta']) assert.deepEqual(adminState[key], {}, key);
  assert.deepEqual(adminState.draftSelectedColumns, []);
  assert.equal(adminState.expandedFilterColKey, null);
  assert.equal(adminState.currentViewId, null);
  assert.equal(adminState.currentPage, 1);
  assert.equal(el('savedViewsSelect').value, '');
  assert.equal(el('delViewBtn').style.display, 'none');
  assert.equal(el('manualSelectionBar').style.display, 'none');
  assert.equal(el('selectAllRowsCheckbox').checked, false);
  assert.equal(el('btnToggleOnlySelected').textContent, '👁️ Zobrazit jen vybrané');
}

const SWITCHES = {
  'výběr databáze v Administrativě': () => onAdminFormChange('2'),
  'okno Databáze': () => selectFormFromManager(2),
  'okno Číselníky': () => onCatalogsFormChange('2'),
  'okno Tiskárna': () => onPrintFormChange('2'),
};

for (const [name, change] of Object.entries(SWITCHES)) {
  test(`#400: přepnutí ročníku (${name}) vyčistí výběr, filtry i uložený pohled`, async (t) => {
    const { el } = setup(t);
    await change();
    assert.equal(adminState.currentFormId, 2);
    assertCleared(el);
    assert.deepEqual(adminState.selectedColumns, ['first_name', 'last_name'], 'sloupce výchozího pohledu');
    assert.equal(adminState.currentSort, 'id');
    assert.equal(el('searchInput').value, '');
    assert.ok(!adminState.currentRegistrations.some((r) => r.id === OLD_ROW.id), 'řádky předchozího ročníku');
    assert.doesNotMatch(el('tableBody').innerHTML, /data-id="11"/);
  });
}

test('#400: smazání zobrazeného ročníku a vytvoření nového vyčistí výběr', async (t) => {
  const { el } = setup(t, { respond: (url, opts) => (opts.method === 'POST' ? { form: { id: 2 } } : null) });
  globalThis.confirm = () => true;
  t.after(() => { delete globalThis.confirm; });
  adminState.currentFormId = 2;
  await deleteAdminForm(2);
  assert.equal(adminState.currentFormId, 1);
  assertCleared(el);

  adminState.selectedRegistrationIds.add(11);
  for (const id of ['newFormTitle', 'newFormSlug', 'newFormSheetTab']) el(id).value = 'b';
  await submitCreateForm({ preventDefault() {} });
  assert.equal(adminState.currentFormId, 2);
  assert.equal(adminState.selectedRegistrationIds.size, 0);
  await new Promise((resolve) => setTimeout(resolve, 20)); // okno Databáze se po vytvoření dočítá na pozadí
});

test('#400: bez uloženého pohledu zůstanou zvolené sloupce, řazení a hledaný text', async (t) => {
  const { el } = setup(t);
  adminState.currentViewId = null;
  await onAdminFormChange('2');
  assert.deepEqual(adminState.selectedColumns, ['first_name']);
  assert.equal(adminState.currentSort, 'last_name');
  assert.equal(el('searchInput').value, 'hledaný text pohledu');
});

test('#400: znovu zvolený stejný ročník výběr nezahodí, hodnota "all" není NaN', async (t) => {
  setup(t);
  await selectFormFromManager(1);
  assert.deepEqual([...adminState.selectedRegistrationIds], [11]);
  await onAdminFormChange('all');
  assert.equal(adminState.currentFormId, null);
  assert.equal(adminState.selectedRegistrationIds.size, 0);
});

test('#400: hromadné akce po přepnutí ročníku neodešlou ID předchozího ročníku', async (t) => {
  const { calls, links } = setup(t);
  await onAdminFormChange('2');
  calls.length = 0;
  exportSelectedData('csv');
  await deleteSelectedRegistrations();
  openMailForSelected();
  await triggerBulkSend();
  await triggerLiveMailBulkSend();
  toggleOnlySelectedFilter();
  assert.deepEqual(links, []);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
  assert.equal(adminState.onlySelectedFilterActive, false);
});

test('#400: rozdělané načítání předchozího ročníku nevrátí jeho řádky do tabulky ani do příjemců', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { el, calls } = setup(t, { mode: 'filtered', respond: async (url) => { if (/registrations\?.*formId=1/.test(url)) await gate; return null; } });
  const late = loadRegistrations();
  await onAdminFormChange('2');
  release();
  await late;
  assert.deepEqual(adminState.currentRegistrations.map((r) => r.id), [22]);
  assert.doesNotMatch(el('tableBody').innerHTML, /data-id="11"/);
  assert.match(el('emailSendBulkLabel').textContent, /vyfiltrovaným/);
  assert.equal(el('emailSendCountBadge').textContent, 1);
  calls.length = 0;
  t.mock.method(globalThis, 'setTimeout', () => 0);
  await triggerBulkSend();
  assert.deepEqual(calls.find((c) => c.url.includes('/send-bulk')).body.recipientIds, [22]);
});

test('#400: když se nový ročník nenačte, řádky předchozího v tabulce nezůstanou', async (t) => {
  const { el } = setup(t, { respond: (url) => { if (/registrations\?.*formId=2/.test(url)) throw new Error('offline'); return null; } });
  await onAdminFormChange('2');
  assert.deepEqual(adminState.currentRegistrations, []);
  assert.equal(el('tableBody').innerHTML, '');
});

test('#400: pozdní hodnoty filtrů předchozího ročníku se zahodí', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  setup(t, { respond: async (url) => { if (!url.includes('column-values')) return null; await gate; return { first_name: [{ value: 'Stará', count: 1 }] }; } });
  const late = openColumnSelectorModal();
  await onAdminFormChange('2');
  release();
  await late;
  assert.deepEqual(adminState.columnDistinctValues, {});
});

test('#400: export vybraných posílá formId zobrazeného ročníku', (t) => {
  const { links } = setup(t);
  exportSelectedData('xlsx');
  assert.equal(links.length, 1);
  const params = new URL(links[0], 'http://test.local').searchParams;
  assert.equal(params.get('formId'), '1');
  assert.equal(params.get('ids'), '11');
});
