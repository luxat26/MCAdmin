// Tabulka registrací, uložené pohledy, sloupce, okna a drobnosti jádra administrace (#402, #403, #404, #407, #410).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState, apiFetch } from '../public/js/admin/core/index.js';
import { parseSortableNumber, sortIndexes } from '../public/js/admin/core/table-sort.js';
import { openModal, bringToFront, showDesktop } from '../public/js/admin/core/window-manager.js';
import { loadRegistrations, renderTableRows } from '../public/js/admin/windows/registrations-grid.js';
import { openColumnSelectorModal, renderActiveColumnFiltersBar, setColPreset } from '../public/js/admin/windows/column-filters-modal.js';
import { confirmSaveView, deleteCurrentView, onSelectView } from '../public/js/admin/windows/saved-views.js';
import { deleteRow } from '../public/js/admin/windows/fast-cell-edit.js';
import { updateManualSelectionUI } from '../public/js/admin/windows/registrations-selection.js';
import { devSwitchTo } from '../public/js/admin/windows/auth-session.js';
import { availableReports, openPrintCenter } from '../public/js/admin/windows/print-center.js';

const read = (rel) => fs.readFileSync(rel, 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const page = (id) => ({ rows: [{ id, first_name: `R${id}` }], columns: ['first_name'], total: 1, grandTotal: 1, page: 1, pages: 1 });

function setup(t, respond = () => json({})) {
  const saved = { fetch: globalThis.fetch, confirm: globalThis.confirm };
  const elements = new Map(), created = [], calls = [];
  const make = (id = '') => ({
    id, value: '', textContent: '', innerHTML: '', checked: false, dataset: {}, style: {}, className: '',
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, appendChild() {}, removeChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], focus() {}, remove() {},
  });
  const el = (id) => { if (!elements.has(id)) elements.set(id, make(id)); return elements.get(id); };
  globalThis.document = {
    body: make('body'), createElement: () => { const e = make(); created.push(e); return e; }, getElementById: el, querySelector: () => null, querySelectorAll: () => [],
  };
  globalThis.window = {};
  globalThis.confirm = () => true;
  globalThis.fetch = async (url, opts = {}) => { calls.push({ url: String(url), opts }); return respond(String(url), opts); };
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { superadmin: true } }, currentFormId: 1, currentEditionFormId: 1, adminForms: [], currentPage: 1,
    allMetaColumns: [], availableColumns: ['first_name', 'last_name', 'x_old'], selectedColumns: ['first_name'], fieldOptionsByForm: { 1: { x_old: { hidden: true } } },
    currentRegistrations: [], selectedRegistrationIds: new Set(), onlySelectedFilterActive: false, lastCheckedIndex: null,
    columnFilters: {}, draftColumnFilters: {}, columnDistinctValues: {}, columnFilterMeta: {}, savedViews: [], currentViewId: null,
  });
  t.after(() => { Object.assign(globalThis, saved); delete globalThis.document; delete globalThis.window; });
  const toasts = () => [...elements.values(), ...created].map((e) => `${e.textContent}${e.innerHTML}`).join('\n');
  return { el, calls, toasts };
}

test('#402: starší odpověď nepřepíše novější řádky ani hodnoty filtrů', async (t) => {
  const waiting = [];
  setup(t, () => new Promise((resolve) => waiting.push(resolve)));
  const first = loadRegistrations(), second = loadRegistrations();
  waiting[1](json(page(2)));
  await second;
  waiting[0](json(page(1)));
  await first;
  assert.deepEqual(adminState.currentRegistrations.map((r) => r.id), [2]);

  waiting.length = 0;
  const older = openColumnSelectorModal(), newer = openColumnSelectorModal();
  waiting[1](json({ first_name: [{ value: 'nová', count: 1 }] }));
  await newer;
  waiting[0](json({ first_name: [{ value: 'stará', count: 1 }] }));
  await older;
  assert.equal(adminState.columnDistinctValues.first_name[0].value, 'nová');
});

test('#402: obnovování na pozadí mlčí, když je záložka skrytá', () => {
  const interval = /setInterval\(\(\) => \{([\s\S]*?)\}, 15000\)/.exec(read('public/js/admin.js'))[1];
  const run = (hidden) => {
    let loads = 0;
    const doc = { hidden, getElementById: () => ({ style: { display: 'flex' } }), querySelector: () => null };
    new Function('document', 'adminState', 'getUserPermissionsFlags', 'loadRegistrations', interval)(
      doc, { currentUser: { status: 'active' } }, () => ({ accessAdmin: true }), () => { loads++; });
    return loads;
  };
  assert.equal(run(true), 0);
  assert.equal(run(false), 1);
});

test('#403: modul přes celou obrazovku se otevře nad okny a okna nikdy nepřerostou dialogy', (t) => {
  const { el } = setup(t);
  const z = (id) => Number(el(id).style.zIndex);
  bringToFront('adminWindow');
  bringToFront('serviceWindow');
  openModal('catalogsModalBackdrop');
  assert.ok(z('catalogsModalBackdrop') > z('serviceWindow'));
  for (let i = 0; i < 2000; i++) bringToFront(i % 2 ? 'adminWindow' : 'serviceWindow');
  assert.ok(z('adminWindow') < 1000 && z('serviceWindow') < 1000);
  assert.ok(z('adminWindow') > z('serviceWindow') && z('serviceWindow') > z('catalogsModalBackdrop'), 'pořadí oken zůstává');
});

test('#403: Plocha zavře každý dialog z admin.html', (t) => {
  const { el } = setup(t);
  const ids = [...read('public/admin.html').matchAll(/class="win-modal-backdrop[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length > 15);
  for (const id of ids) el(id).style.display = 'flex';
  showDesktop();
  assert.deepEqual(ids.filter((id) => el(id).style.display !== 'none'), []);
});

test('#404: neúspěšné smazání pohledu nechá pohled vybraný a ukáže chybu', async (t) => {
  const { toasts } = setup(t, () => json({ error: 'Pohled nenalezen.' }, 404));
  Object.assign(adminState, { savedViews: [{ id: 5, name: 'P', config: {} }], currentViewId: 5 });
  await deleteCurrentView();
  assert.equal(adminState.currentViewId, 5);
  assert.match(toasts(), /Pohled nenalezen/);
  assert.doesNotMatch(toasts(), /byl smazán/);
});

test('#404: pohled jen se zakázanými sloupci ukáže povolené, jeho filtr zůstane a má štítek', async (t) => {
  const { el, calls } = setup(t, () => json(page(1)));
  adminState.savedViews = [{ id: 5, name: 'P', config: { columns: ['total_price'], filters: { total_price: { values: ['100'], text: '' } } } }];
  onSelectView('5');
  await new Promise((resolve) => setTimeout(resolve, 5)); // the table reload runs on its own
  assert.deepEqual(adminState.selectedColumns, ['first_name', 'last_name']);
  assert.match(decodeURIComponent(calls[0].url), /"total_price"/, 'filtr odejde na server, výběr se nerozšíří');
  assert.match(el('activeColumnFiltersBar').innerHTML, /badge-tag badge-red">bez oprávnění</);
  adminState.columnFilters = { last_name: { values: ['N'], text: '' } };
  renderActiveColumnFiltersBar();
  assert.doesNotMatch(el('activeColumnFiltersBar').innerHTML, /bez oprávnění/);
});

test('#404: uložený pohled se vybere podle vráceného id a patří aktuálnímu ročníku', async (t) => {
  const { el, calls } = setup(t, (url, opts) => json(opts.method === 'POST' ? { ok: true, id: 9 } : [{ id: 3, name: 'Můj' }, { id: 9, name: 'Můj' }]));
  Object.assign(adminState, { currentFormId: null, currentEditionFormId: 7 });
  el('newViewNameInput').value = 'Můj';
  await confirmSaveView();
  assert.equal(JSON.parse(calls[0].opts.body).config.formId, 7);
  assert.equal(adminState.currentViewId, 9);
});

test('#407: smazaný řádek zmizí z výběru, prázdná tabulka odškrtne „vybrat vše“ a zapomene začátek rozsahu', async (t) => {
  const { el } = setup(t, (url) => json(url.includes('/registrations?') ? page(2) : {}));
  Object.assign(adminState, { selectedRegistrationIds: new Set([1, 2]), currentRegistrations: [{ id: 1 }, { id: 2 }] });
  updateManualSelectionUI();
  assert.equal(el('manualSelectedCount').textContent, 2);
  await deleteRow(1);
  assert.deepEqual([...adminState.selectedRegistrationIds], [2]);
  assert.equal(el('manualSelectedCount').textContent, 1);

  adminState.lastCheckedIndex = 0;
  renderTableRows([{ id: 2 }], ['first_name']);
  assert.equal(adminState.lastCheckedIndex, 0, 'tiché obnovení stejných řádků rozsah neruší');
  el('selectAllRowsCheckbox').checked = true;
  renderTableRows([], ['first_name']);
  assert.equal(adminState.lastCheckedIndex, null);
  assert.equal(el('selectAllRowsCheckbox').checked, false);
});

test('#407: předvolba „všechny sloupce“ vynechá sloupce skryté v ročníku', (t) => {
  setup(t);
  setColPreset('all');
  assert.deepEqual(adminState.draftSelectedColumns, ['first_name', 'last_name']);
});

test('#407: přepnutí role při odpovědi bez JSON ukáže stav HTTP', async (t) => {
  const { toasts } = setup(t, () => new Response('<html>Forbidden</html>', { status: 403 }));
  await devSwitchTo('pepik@test.local');
  assert.match(toasts(), /HTTP 403/);
  assert.doesNotMatch(toasts(), /JSON|Unexpected/);
});

test('#407: Content-Type JSON jen u změn, které neposílají FormData', async (t) => {
  const { calls } = setup(t);
  await apiFetch('/x');
  await apiFetch('/x', { method: 'POST', body: new FormData() });
  await apiFetch('/x', { method: 'PATCH', body: '{}' });
  assert.deepEqual(calls.map((c) => c.opts.headers['Content-Type']), [undefined, undefined, 'application/json']);
  assert.ok(calls.every((c) => c.opts.headers['X-Requested-With'] === 'fetch'));
});

test('#407: řazení rozumí tisícům s mezerou', () => {
  assert.deepEqual(sortIndexes(['1 200', '200', '12\u00a0000,5']), [1, 0, 2]);
  assert.equal(parseSortableNumber('1 200'), 1200);
  assert.equal(parseSortableNumber('12 34'), null);
});

test('#410: ubytování bez sloupce zájmu se nenabízí a bez práva Tisk se Tiskárna neotevře', async (t) => {
  const { el, calls } = setup(t);
  const ids = (cols, perms) => availableReports(cols, perms).map((r) => r.id);
  const cols = ['first_name', 'last_name', 'accommodation_house'];
  assert.ok(!ids(cols, { accessAdmin: true, canPrint: true }).includes('accommodation'));
  assert.ok(ids([...cols, 'accommodation'], { accessAdmin: true, canPrint: true }).includes('accommodation'));
  assert.deepEqual(ids([...cols, 'accommodation'], { accessAdmin: true, canPrint: false }), []);
  adminState.currentUser = { status: 'active', permissions: { accessAdmin: true, canPrint: false } };
  await openPrintCenter();
  assert.notEqual(el('printCenterBackdrop').style.display, 'flex');
  assert.equal(calls.length, 0);
});
