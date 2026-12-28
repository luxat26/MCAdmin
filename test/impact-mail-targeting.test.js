import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState } from '../public/js/admin/core/index.js';
import { impactDialogButtons } from '../public/js/admin/windows/catalog-impact-modal.js';
import { loadRegistrations } from '../public/js/admin/windows/registrations-grid.js';
import { updateEmailRecipientTargets, triggerBulkSend } from '../public/js/admin/windows/email.js';
import { autoAnswerBulkSend } from './helpers/bulk-send-dialog.js';
import { switchToTab } from '../public/js/admin/windows/auth-session.js';

// #411: „Archivovat a oslovit v Poště“ musí cílit přesně na přihlášené v bloku, ať bylo předtím v tabulce cokoli.
const BLOCK = { fieldKey: 'ws_block1', blockCode: 'BLOK1', label: 'Pátek', count: 3, values: ['WS', 'WS - Lektor'] };
const PEOPLE = [
  { id: 1, form_id: 1, first_name: 'Novák', email: 'a@test.local', ws_block1: 'WS' },
  { id: 2, form_id: 1, first_name: 'Dvořák', email: 'b@test.local', ws_block1: 'WS - Lektor' },
  { id: 3, form_id: 1, first_name: 'Malá', email: 'c@test.local', ws_block1: 'WS' },
  { id: 4, form_id: 1, first_name: 'Jiná', email: 'd@test.local', ws_block1: 'Jiný' },
  { id: 5, form_id: 2, first_name: 'Cizí', email: 'e@test.local', ws_block1: 'WS' },
];

/** Admin DOM stub and a registrations endpoint that honours the parameters the way the server does. */
function setup(t, { people = PEOPLE, permissions = { superadmin: true }, fail = false } = {}) {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const make = (id) => ({
    id, value: '', textContent: '', innerHTML: '', checked: false, disabled: false, dataset: {}, style: {}, clicks: 0,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, appendChild() {}, removeChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    focus() {}, remove() {}, click() { this.clicks += 1; },
  });
  const el = (id) => elements.get(id) || elements.set(id, make(id)).get(id);
  const filteredRadio = { value: 'filtered', checked: false };
  const state = { sent: [], tabClicks: 0 };
  globalThis.document = {
    body: make('body'), createElement: () => make('created'), getElementById: el, querySelectorAll: () => [],
    querySelector: (sel) => {
      if (/catalogImpactBlock/.test(sel)) return { value: BLOCK.fieldKey };
      if (/emailTargetMode"\]\[value="filtered"/.test(sel)) return filteredRadio;
      if (/emailTargetMode"\]:checked/.test(sel)) return filteredRadio.checked ? filteredRadio : { value: 'all' };
      if (/data-view="email"/.test(sel)) return { click() { state.tabClicks += 1; } };
      return null;
    },
  };
  globalThis.window = { switchToTab, loadRegistrations, updateEmailRecipientTargets };
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url, 'http://test.local');
    let body = {};
    if (u.pathname === '/api/admin/views') body = [];
    if (u.pathname === '/api/admin/registrations') {
      const p = u.searchParams;
      if (fail) return { ok: false, status: 500, json: async () => ({ error: 'offline' }) };
      const filters = Object.entries(JSON.parse(p.get('filters') || '{}'));
      const hit = people.filter((r) => (!p.get('formId') || r.form_id === Number(p.get('formId')))
        && filters.every(([k, f]) => f.values.includes(r[k]))
        && (!p.get('q') || r.first_name.includes(p.get('q'))));
      const page = p.get('pageSize') === 'all' ? hit : hit.slice(0, Number(p.get('pageSize')));
      const cols = p.get('columns').split(',');
      const rows = page.map((r) => Object.fromEntries(['id', 'form_id', ...cols].map((k) => [k, r[k]])));
      body = { rows, columns: cols, total: hit.length, grandTotal: people.length, page: 1, pages: 1,
        mailTargets: { matchedIds: hit.map((r) => r.id), allIds: people.map((r) => r.id), emailIds: people.filter((r) => r.email.trim()).map((r) => r.id) } };
    }
    if (u.pathname === '/api/admin/email/send-bulk') {
      const { recipientIds, expectedCount } = JSON.parse(opts.body);
      if (expectedCount !== recipientIds.length) {
        return { ok: false, status: 409, json: async () => ({ code: 'RECIPIENT_COUNT_CHANGED', count: recipientIds.length, simulated: true }) };
      }
      state.sent.push(recipientIds);
      body = { sent: 0, total: 0, simulated: true };
    }
    return { ok: true, status: 200, json: async () => body };
  };
  const columns = ['first_name', 'email', 'ws_block1'];
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { ...permissions, columns } },
    currentFormId: 1, currentEditionFormId: 1, adminForms: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }],
    allMetaColumns: [], availableColumns: columns, selectedColumns: [...columns], currentRegistrations: [PEOPLE[3]],
    lastTotalMatchedRows: 1, currentPage: 2, currentPageSize: 1, currentSort: 'id', currentDir: 'asc',
    selectedRegistrationIds: new Set([4]), onlySelectedFilterActive: true, columnFilters: {}, savedViews: [], currentViewId: null,
  });
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete globalThis.window;
  });
  const run = async (formId = 1) => {
    t.mock.method(globalThis, 'setTimeout', () => 0);
    const archived = [];
    await impactDialogButtons(async (v) => archived.push(v), [BLOCK], formId)[1].onClick();
    assert.deepEqual(archived, [true]);
    return el('winActionToast').textContent || el('winActionToast').innerHTML;
  };
  return { el, state, run, filteredRadio, dialogs: autoAnswerBulkSend(el) };
}

async function assertTargets(ctx, ids) {
  assert.equal(ctx.filteredRadio.checked, true);
  assert.equal(ctx.el('emailTargetFilteredCount').textContent, ids.length);
  await triggerBulkSend();
  assert.deepEqual(ctx.state.sent, [ids]);
  assert.deepEqual(ctx.dialogs.map((d) => d.count), [ids.length]);
}

const LEFTOVERS = {
  'hledaný text': ({ el }) => { el('searchInput').value = 'Novák'; },
  'filtr jiného sloupce': () => { adminState.columnFilters = { first_name: { values: ['Novák'] } }; },
  'sloupce bez e-mailu': () => { adminState.selectedColumns = ['first_name']; },
  'uložený pohled s hledáním a bez e-mailu': ({ el }) => {
    el('searchInput').value = 'Novák';
    Object.assign(adminState, { currentViewId: 5, savedViews: [{ id: 5, name: 'P', config: {} }], selectedColumns: ['first_name'], columnFilters: { first_name: { values: ['Novák'] } } });
  },
  'vybraný jiný ročník': () => { adminState.currentFormId = 2; },
  'všechny ročníky': () => { adminState.currentFormId = null; },
  'stránka po 1 řádku, ruční výběr a „jen vybrané“': () => {},
};

for (const [name, prepare] of Object.entries(LEFTOVERS)) {
  test(`#411: Pošta cílí na všechny přihlášené v bloku (${name})`, async (t) => {
    const ctx = setup(t);
    prepare(ctx);
    const toast = await ctx.run();
    assert.match(toast, /BLOK1 \(3\)/);
    assert.equal(ctx.el('searchInput').value, '');
    assert.equal(adminState.currentViewId, null);
    assert.equal(adminState.currentFormId, 1);
    assert.equal(adminState.selectedRegistrationIds.size, 0);
    assert.equal(adminState.onlySelectedFilterActive, false);
    await assertTargets(ctx, [1, 2, 3]);
  });
}

test('#411: hlášení uvádí skutečný počet příjemců, lidi bez e-mailu zvlášť', async (t) => {
  const ctx = setup(t, { people: PEOPLE.map((p) => (p.id === 3 ? { ...p, email: ' ' } : p)) });
  assert.match(await ctx.run(), /BLOK1 \(2, bez e-mailu 1\)/);
  await assertTargets(ctx, [1, 2]);
});

test('#411: když se účastníci nenačtou, Pošta nemá koho oslovit a hlášení neuvádí úspěch', async (t) => {
  const ctx = setup(t, { fail: true });
  assert.match(await ctx.run(), /Archivováno, ale .*nepodařilo načíst/);
  await triggerBulkSend();
  assert.deepEqual(ctx.state.sent, []);
});

test('#411: bez Administrativy se tabulka nemění a chyba zůstane viditelná', async (t) => {
  const ctx = setup(t, { permissions: { canCatalogs: true, canEmail: true, accessAdmin: false } });
  ctx.el('searchInput').value = 'Novák';
  assert.match(await ctx.run(), /Nemáte oprávnění k modulu Administrativa/);
  assert.equal(ctx.state.tabClicks, 0);
  assert.equal(ctx.el('searchInput').value, 'Novák');
  assert.deepEqual(adminState.columnFilters, {});
});
