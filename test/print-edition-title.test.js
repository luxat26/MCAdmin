// #527: Název ročníku na všech vytištěných sestavách (včetně uložených pohledů a karet na dveře).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState } from '../public/js/admin/core/index.js';
import {
  PRINT_REPORTS, onPrintFormChange, openPrintCenter, printCurrentReport, setPrintReport,
} from '../public/js/admin/windows/print-center.js';

const VIEWS = [{ id: 10, name: 'Můj pohled', config: { columns: ['last_name'], q: 'view' } }];
const COLUMNS = [
  'first_name', 'last_name', 'accommodation', 'accommodation_house',
  'meals', 'diet', 'allergies', 'tshirt_wanted', 'tshirt_size', 'tshirt_color',
];

function makeForms(titleA = 'Ročník A', titleB = 'Ročník B') {
  return [
    { id: 1, title: titleA, is_current_edition: true },
    { id: 2, title: titleB },
  ];
}

function answer(url) {
  const { pathname, searchParams } = new URL(url, 'http://x');
  const formId = Number(searchParams.get('formId'));
  if (pathname.endsWith('/program-schedule')) {
    return {
      formId,
      days: ['Pátek'],
      rooms: [{ name: `Sál ${formId}` }],
      entries: [{ termId: 1, day: 'Pátek', blockCode: 'B1', roomName: `Sál ${formId}`, workshopName: `WS ${formId}`, taken: 1 }],
    };
  }
  if (pathname.endsWith('/program-roster')) {
    return { formId, byTermId: { 1: [{ firstName: 'Eva', lastName: `Člověk ${formId}` }] } };
  }
  if (pathname === '/api/admin/views') return VIEWS;
  if (pathname === '/api/admin/registrations') {
    const columns = searchParams.get('columns').split(',');
    return {
      columns,
      rows: [{
        first_name: 'Eva',
        last_name: `Osoba ${formId}`,
        accommodation: 'Ano',
        accommodation_house: 'Dům',
        meals: 'Pátek (O)',
        diet: 'Bezlepková',
        allergies: 'ořechy',
        tshirt_wanted: 'Ano',
        tshirt_size: 'M',
        tshirt_color: 'Bílé',
      }],
    };
  }
  return pathname === '/api/admin/forms' ? adminState.adminForms : {};
}

async function setup(t, forms = makeForms()) {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const make = (id = '') => ({
    id, value: '', textContent: '', innerHTML: '', style: {}, dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    remove() { elements.delete(this.id); },
    appendChild(child) { elements.set(child.id, child); },
  });
  const el = (id) => {
    if (['winActionToast', 'printArea', 'printPageStyle'].includes(id)) return elements.get(id) || null;
    if (!elements.has(id)) elements.set(id, make(id));
    return elements.get(id);
  };
  const printed = [];
  globalThis.document = {
    body: make('body'), head: make('head'), createElement: () => make(),
    getElementById: el, querySelector: () => null, querySelectorAll: () => [],
  };
  globalThis.window = {
    addEventListener() {}, removeEventListener() {},
    print: () => printed.push(el('printArea').innerHTML),
  };
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => answer(String(url)) });
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { superadmin: true } },
    currentFormId: 1,
    currentEditionFormId: 1,
    adminForms: forms,
    availableColumns: COLUMNS,
    selectedColumns: ['last_name'],
    allMetaColumns: [{ key: 'last_name', label: 'Příjmení' }],
    currentRegistrations: [],
    savedViews: [],
    currentViewId: null,
  });
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete globalThis.window;
  });
  await openPrintCenter();
  return () => {
    const before = printed.length;
    printCurrentReport();
    assert.ok(printed.length > before, 'sestava se měla vytisknout');
    return printed.at(-1);
  };
}

test('#527: všech 9 sestav vytiskne přesný název ročníku pro oba ročníky', async (t) => {
  const printNow = await setup(t);
  for (const report of PRINT_REPORTS) {
    await onPrintFormChange('1');
    await setPrintReport(report.id);
    const htmlA = printNow();
    assert.ok(htmlA.includes('Ročník A'), `${report.id} (A) musí obsahovat Ročník A`);
    assert.ok(!htmlA.includes('Ročník B'), `${report.id} (A) nesmí obsahovat Ročník B`);

    await onPrintFormChange('2');
    await setPrintReport(report.id);
    const htmlB = printNow();
    assert.ok(htmlB.includes('Ročník B'), `${report.id} (B) musí obsahovat Ročník B`);
    assert.ok(!htmlB.includes('Ročník A'), `${report.id} (B) nesmí obsahovat Ročník A`);
  }
});

test('#527: název ročníku se zachytí při načtení dat a nezmění se po přejmenování v adminForms', async (t) => {
  const printNow = await setup(t, makeForms('Původní název 2026', 'Druhý 2027'));
  await setPrintReport('ws-rooms');
  await setPrintReport('accommodation');
  adminState.adminForms[0].title = 'Změněný název';
  const html = printNow();
  assert.match(html, /Původní název 2026/);
  assert.doesNotMatch(html, /Změněný název/);

  await setPrintReport('ws-rooms');
  assert.match(printNow(), /Původní název 2026/, 'už načtený rozpis si drží původní název ročníku');
  assert.doesNotMatch(printNow(), /Změněný název/);
});

test('#527: název ročníku se escapuje proti XSS v nadpisu i na kartách na dveře', async (t) => {
  const printNow = await setup(t, makeForms('MC 2026 <img src=x onerror=1>', 'B'));
  await setPrintReport('ws-rooms');
  const roomsHtml = printNow();
  assert.doesNotMatch(roomsHtml, /<img src=x/);
  assert.match(roomsHtml, /MC 2026 &lt;img src=x onerror=1&gt;/);

  await setPrintReport('ws-doors');
  const doorsHtml = printNow();
  assert.doesNotMatch(doorsHtml, /<img src=x/);
  assert.match(doorsHtml, /<p class="ws-door-edition">MC 2026 &lt;img src=x onerror=1&gt;<\/p>/);
});

test('#527: karty na dveře nepřidají stránku navíc a CSS zachová velikost hlavního textu i zalamování', async (t) => {
  const printNow = await setup(t, makeForms('Velmi dlouhý název ročníku 2026 s mnoha slovy pro ověření zalomení'));
  await setPrintReport('ws-doors');
  const html = printNow();
  assert.doesNotMatch(html, /<h1 class="print-title">/, 'ws-doors nesmí mít h1.print-title před kartami');
  assert.match(html, /<article class="ws-door-card"><p class="ws-door-edition">Velmi dlouhý název ročníku 2026/);

  const css = fs.readFileSync('public/css/win98.css', 'utf8').replace(/\r\n/g, '\n');
  const printTitleRule = css.match(/#printArea \.print-title \{([^}]*)\}/)?.[1] || '';
  assert.match(printTitleRule, /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(printTitleRule, /white-space:\s*nowrap|overflow:\s*hidden/);

  const doorEditionRule = css.match(/#printArea \.ws-door-edition \{([^}]*)\}/)?.[1] || '';
  assert.match(doorEditionRule, /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(doorEditionRule, /white-space:\s*nowrap|overflow:\s*hidden/);

  assert.match(css, /#printArea \.ws-door-card \{[^}]*padding-top:\s*4mm;/);
  assert.match(css, /#printArea \.ws-door-card h1 \{ font-size: 44px;/);
  assert.match(css, /#printArea \.ws-door-where \{ font-size: 18px;/);
  assert.match(css, /#printArea \.ws-door-card h2 \{ font-size: 22px;/);
  assert.match(css, /#printArea \.ws-door-card table \{[^}]*font-size: 18px;/);
  assert.match(css, /#printArea \.print-title \+ \.win-table tbody tr:first-child \{ break-inside: auto; \}/);
  assert.match(css, /#printArea \.print-title \+ \.ws-log-group \{ break-inside: auto; \}/);
});
