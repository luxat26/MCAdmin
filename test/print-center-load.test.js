// #408: Tiskárna nesmí zobrazit ani vytisknout sestavu předchozího ročníku a tlačítko Tisk musí říct, proč netiskne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState } from '../public/js/admin/core/index.js';
import {
  onPrintFormChange, openPrintCenter, printCurrentReport, refreshPrintCenter, setPrintReport, setPrintView
} from '../public/js/admin/windows/print-center.js';

const FORMS = [{ id: 1, title: 'Ročník A', is_current_edition: true }, { id: 2, title: 'Ročník B' }];
const VIEWS = [{ id: 5, name: 'První', config: { columns: ['last_name'], q: 'prvni' } }, { id: 6, name: 'Druhý', config: { columns: ['last_name'], q: 'druhy' } }];
const COLUMNS = ['first_name', 'last_name', 'accommodation', 'accommodation_house', 'meals', 'diet'];
const tick = () => new Promise((r) => setTimeout(r, 0));

function deferred() {
  const d = {};
  d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject }));
  return d;
}

/** Answer that tells which edition, report and saved view it belongs to. */
function answer(url) {
  const { pathname, searchParams } = new URL(url, 'http://x');
  const formId = Number(searchParams.get('formId'));
  if (pathname.endsWith('/program-schedule')) {
    return { formId, days: ['Pátek'], rooms: [{ name: `Sál-${formId}` }], entries: [{ termId: 1, day: 'Pátek', blockCode: 'B1', roomName: `Sál-${formId}`, workshopName: `Workshop-${formId}`, taken: 1 }] };
  }
  if (pathname.endsWith('/program-roster')) return { formId, byTermId: { 1: [{ firstName: 'Eva', lastName: `Rozpis-${formId}` }] } };
  if (pathname === '/api/admin/views') return VIEWS;
  if (pathname === '/api/admin/registrations') {
    const columns = searchParams.get('columns').split(',');
    const last = `Osoba-${formId}-${searchParams.get('q') || (columns.includes('meals') ? 'kuchyne' : 'ubytovani')}`;
    return { columns, rows: [{ first_name: 'Eva', last_name: last, accommodation: 'Ano', accommodation_house: 'Dům', meals: 'Pátek (O)', diet: 'Vegan' }] };
  }
  return pathname === '/api/admin/forms' ? FORMS : {};
}

/** Minimal DOM and fetch; `state.respond(url)` may hold, fail or replace an answer. */
async function setup(t, report = 'ws-rooms') {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const make = (id = '') => ({
    id, value: '', textContent: '', innerHTML: '', style: {}, dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], remove() { elements.delete(this.id); },
    appendChild(child) { elements.set(child.id, child); },
  });
  const el = (id) => {
    if (['winActionToast', 'printArea', 'printPageStyle'].includes(id)) return elements.get(id) || null;
    if (!elements.has(id)) elements.set(id, make(id));
    return elements.get(id);
  };
  const state = {
    respond: null, printed: [],
    preview: () => el('printContent').innerHTML,
    status: () => el('printStatus').innerHTML,
    toast: () => el('winActionToast')?.innerHTML || '',
  };
  globalThis.document = {
    body: make('body'), head: make('head'), createElement: () => make(), getElementById: el, querySelector: () => null, querySelectorAll: () => [],
  };
  globalThis.window = { addEventListener() {}, removeEventListener() {}, print: () => state.printed.push(el('printArea').innerHTML) };
  globalThis.fetch = async (url) => {
    const custom = await state.respond?.(String(url));
    if (custom?.status) return { ok: false, status: custom.status, json: async () => ({ error: custom.error }) };
    return { ok: true, status: 200, json: async () => custom ?? answer(String(url)) };
  };
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { superadmin: true } }, currentFormId: 1, currentEditionFormId: 1, adminForms: FORMS,
    availableColumns: COLUMNS, selectedColumns: ['last_name'], allMetaColumns: [], currentRegistrations: [], savedViews: [], currentViewId: null,
  });
  t.after(async () => {
    await tick();
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete globalThis.window;
  });
  await openPrintCenter();
  await setPrintReport(report);
  return state;
}

/** Click on 🖨️ Tisk: returns the printed HTML, or null when nothing was printed. */
function clickPrint(state) {
  const before = state.printed.length;
  printCurrentReport();
  return state.printed.length > before ? state.printed.at(-1) : null;
}

const isPeople = (url) => url.startsWith('/api/admin/registrations?');

test('#408: chyba seznamu lidí nezablokuje tisk rozpisu workshopů', async (t) => {
  const s = await setup(t);
  s.respond = (url) => (isPeople(url) ? { status: 500, error: 'Databáze je zamčená' } : null);
  await setPrintReport('accommodation');
  assert.match(s.preview(), /Databáze je zamčená/);
  assert.doesNotMatch(s.status(), /osob/, 'po chybě se nehlásí 0 osob');
  assert.equal(clickPrint(s), null);
  assert.match(s.toast(), /Sestavu se nepodařilo načíst: Databáze je zamčená/);

  for (const id of ['ws-rooms', 'ws-blocks', 'ws-doors', 'ws-names']) {
    await setPrintReport(id);
    assert.match(clickPrint(s) || '', /Workshop-1/, id);
  }
});

for (const [report, mine] of [['ws-rooms', 'Workshop'], ['ws-names', 'Rozpis'], ['accommodation', 'Osoba'], ['kitchen-diets', 'Osoba'], ['view', 'Osoba']]) {
  test(`#408: přepnutí ročníku (${report}) hned skryje starou sestavu, pomalou ani chybnou nejde vytisknout`, async (t) => {
    const s = await setup(t, report);
    assert.match(s.preview(), new RegExp(`${mine}-1`));

    const gate = deferred();
    s.respond = () => gate.promise;
    const change = onPrintFormChange('2');
    assert.doesNotMatch(s.preview(), /-1/, 'ještě před první odpovědí');
    assert.doesNotMatch(s.status(), /Ročník A/);
    assert.equal(clickPrint(s), null);
    assert.match(s.toast(), /načítá/);
    s.respond = null;
    gate.resolve(null);
    await change;
    assert.match(clickPrint(s) || '', new RegExp(`${mine}-2`));

    s.respond = () => ({ status: 500, error: 'Výpadek' });
    await onPrintFormChange('1');
    assert.match(s.preview(), /Výpadek/);
    assert.doesNotMatch(s.preview(), /-2/);
    assert.equal(clickPrint(s), null);
    assert.match(s.toast(), /Výpadek/);

    s.respond = null;
    await refreshPrintCenter();
    assert.match(clickPrint(s) || '', new RegExp(`${mine}-1`), 'Obnovit po chybě sestavu vrátí');
  });
}

test('#408: odpovědi mimo pořadí po rychlém A → B → A i pozdní chyba se zahodí', async (t) => {
  const s = await setup(t, 'accommodation');
  const slow = deferred();
  s.respond = (url) => (isPeople(url) && url.includes('formId=2') ? slow.promise : null);
  const toB = onPrintFormChange('2');
  await tick();
  await onPrintFormChange('1');
  assert.match(s.preview(), /Osoba-1/);
  const before = s.toast();
  slow.resolve({ status: 500, error: 'Pozdní chyba' });
  await toB;
  assert.match(s.preview(), /Osoba-1/);
  assert.equal(s.toast(), before, 'chyba opuštěného ročníku se nehlásí');
  assert.match(clickPrint(s) || '', /Osoba-1/);
});

test('#408: starší odpověď téhož ročníku nepřepíše novější po Obnovit', async (t) => {
  const s = await setup(t, 'ws-rooms');
  const slow = deferred();
  s.respond = () => slow.promise;
  const older = refreshPrintCenter();
  await tick();
  s.respond = null;
  await refreshPrintCenter();
  slow.resolve({ formId: 1, days: [], rooms: [], entries: [{ termId: 9, blockCode: 'B1', workshopName: 'Zastaralý' }] });
  await older;
  assert.doesNotMatch(s.preview(), /Zastaralý/);
  assert.match(clickPrint(s) || '', /Workshop-1/);
});

test('#408: rychlé přepínání sestav a pohledů – platí poslední volba', async (t) => {
  const s = await setup(t, 'ws-rooms');
  const roster = deferred();
  const lodging = deferred();
  s.respond = (url) => (url.includes('program-roster') ? roster.promise : isPeople(url) && !url.includes('meals') ? lodging.promise : null);
  const names = setPrintReport('ws-names');
  const accommodation = setPrintReport('accommodation');
  await setPrintReport('kitchen-diets');
  roster.resolve({ status: 500, error: 'Pozdní rozpis' });
  lodging.resolve(null);
  await Promise.all([names, accommodation]);
  assert.match(clickPrint(s) || '', /Osoba-1-kuchyne/, 'pozdní chyba rozpisu sestavu nepřepne');

  s.respond = null;
  await setPrintReport('view');
  const first = deferred();
  s.respond = (url) => (url.includes('q=druhy') ? first.promise : null);
  const second = setPrintView('6');
  assert.equal(clickPrint(s), null, 'pohled, který se teprve načítá');
  await setPrintView('5');
  first.resolve(null);
  await second;
  const html = clickPrint(s) || '';
  assert.match(html, /<h1 class="print-title">První <span class="print-edition">· Ročník A<\/span><\/h1>/);
  assert.match(html, /Osoba-1-prvni/);
});

test('#408: chyba načtení pohledů se nevydává za „žádný pohled“, prázdný seznam má hlášku', async (t) => {
  const s = await setup(t);
  s.respond = (url) => (url.startsWith('/api/admin/views') ? { status: 500, error: 'Výpadek pohledů' } : null);
  await refreshPrintCenter();
  assert.match(clickPrint(s) || '', /Workshop-1/, 'ostatní sestavy chyba pohledů neblokuje');
  await setPrintReport('view');
  assert.match(s.preview(), /Výpadek pohledů/);

  s.respond = (url) => (url.startsWith('/api/admin/views') ? [] : null);
  await setPrintReport('view');
  assert.match(s.preview(), /Zatím nemáte žádný uložený pohled/);
  assert.equal(clickPrint(s), null);
  assert.match(s.toast(), /Zatím nemáte žádný uložený pohled/);
});

test('#408: ročník změněný v jiném okně nenechá v Tiskárně tisknutelnou starou sestavu', async (t) => {
  const s = await setup(t, 'ws-rooms');
  adminState.currentFormId = 2;
  assert.equal(clickPrint(s), null);
  await openPrintCenter();
  assert.match(clickPrint(s) || '', /Workshop-2/);
});
