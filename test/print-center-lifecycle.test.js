// #409: tiskové CSS musí vydržet do vykreslení (i opožděného) a po tisku nesmí zůstat pro další Ctrl+P.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState } from '../public/js/admin/core/index.js';
import { closePrintCenter, openPrintCenter, printCurrentReport, setPrintOption } from '../public/js/admin/windows/print-center.js';
import { SIGNATURE_WIDTH } from '../public/js/admin/windows/print-layout.js';
import { renderPeopleTable } from '../public/js/admin/windows/print-people.js';
import { renderRosterHtml } from '../public/js/admin/windows/workshop-logistics.js';

const tick = () => new Promise((r) => setTimeout(r, 5));

/** Minimal DOM with a real event target as `window`; `print()` returns at once like on mobile. */
async function setup(t, print = () => {}) {
  const realFetch = globalThis.fetch;
  const elements = new Map();
  const headStyles = [];
  const make = (id = '') => ({
    id, innerHTML: '', textContent: '', style: {}, dataset: {}, setAttribute() {}, querySelectorAll: () => [],
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    remove() { headStyles.splice(headStyles.indexOf(this), 1); },
    appendChild(child) { elements.set(child.id, child); },
  });
  const head = { appendChild: (el) => headStyles.push(el) };
  const el = (id) => {
    if (id === 'printPageStyle') return headStyles.find((s) => s.id === id) || null;
    if (['winActionToast', 'printArea'].includes(id)) return elements.get(id) || null;
    if (!elements.has(id)) elements.set(id, make(id));
    return elements.get(id);
  };
  const body = make('body');
  globalThis.document = { body, head, createElement: () => make(), getElementById: el, querySelector: () => null, querySelectorAll: () => [] };
  globalThis.window = Object.assign(new EventTarget(), { print });
  globalThis.fetch = async (url) => ({
    ok: true, status: 200,
    json: async () => (String(url).includes('program-schedule')
      ? { formId: 1, days: [], rooms: [], entries: [{ termId: 1, blockCode: 'B1', roomName: 'Sál', workshopName: 'Hudba' }] } : {}),
  });
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { superadmin: true } }, currentFormId: 1, currentEditionFormId: 1,
    adminForms: [{ id: 1, title: 'A' }], availableColumns: [], allMetaColumns: [],
  });
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
    delete globalThis.window;
  });
  await openPrintCenter();
  setPrintOption('orientation', 'landscape');
  return {
    fire: (type) => window.dispatchEvent(new Event(type)),
    printing: () => {
      assert.ok(headStyles.length <= 1, 'jediný <style> s orientací');
      assert.equal(Boolean(body.dataset.print), headStyles.length === 1);
      return headStyles[0]?.textContent.includes('landscape') || false;
    },
  };
}

test('#409: neblokující print() – tiskové CSS vydrží do afterprint, i když tisk začne později', async (t) => {
  const s = await setup(t);
  printCurrentReport();
  await tick();
  assert.equal(s.printing(), true);
  s.fire('beforeprint');
  assert.equal(s.printing(), true);
  s.fire('afterprint');
  assert.equal(s.printing(), false);
});

test('#409: změna papíru v dialogu vykreslí sestavu znovu, po akci na stránce už Ctrl+P tiskne stránku', async (t) => {
  const s = await setup(t);
  printCurrentReport();
  for (let i = 0; i < 2; i += 1) {
    s.fire('beforeprint');
    assert.equal(s.printing(), true, `vykreslení ${i + 1}`);
    s.fire('afterprint');
  }
  s.fire('keydown');
  s.fire('beforeprint');
  assert.equal(s.printing(), false);
});

for (const type of ['pointerdown', 'keydown', 'popstate']) {
  test(`#409: bez afterprint uklidí tisk první akce uživatele (${type})`, async (t) => {
    const s = await setup(t);
    printCurrentReport();
    s.fire(type);
    assert.equal(s.printing(), false);
    s.fire('beforeprint');
    assert.equal(s.printing(), false);
  });
}

test('#409: zavření Tiskárny a opakovaný tisk po sobě neuchovají staré tiskové CSS', async (t) => {
  const s = await setup(t);
  printCurrentReport();
  printCurrentReport();
  assert.equal(s.printing(), true);
  closePrintCenter();
  assert.equal(s.printing(), false);
  s.fire('beforeprint');
  assert.equal(s.printing(), false);
});

test('#409: blokující print() vykreslí sestavu a po návratu je uklizeno', async (t) => {
  let during;
  const s = await setup(t, () => {
    s.fire('beforeprint');
    during = s.printing();
    s.fire('afterprint');
  });
  printCurrentReport();
  assert.equal(during, true);
  assert.equal(s.printing(), false);
});

const css = fs.readFileSync('public/css/win98.css', 'utf8').replace(/\r\n/g, '\n');
const table = (count, value, options, rows = 1) => {
  const columns = Array.from({ length: count }, (_, i) => ({ key: `c${i}`, label: `S${i}` }));
  const html = renderPeopleTable(Array.from({ length: rows }, () => Object.fromEntries(columns.map((c) => [c.key, value]))), columns, options);
  return { html, classes: html.match(/<table class="win-table ws-roster-table([^"]*)"/)[1].trim() };
};

test('#409: tiskové tabulky bez sticky hlavičky a stínu', () => {
  const cells = css.match(/#printArea \.win-table th,\n\s*#printArea \.win-table td \{([^}]*)\}/)?.[1] || '';
  for (const rule of ['position: static', 'box-shadow: none', 'max-width: none', 'white-space: normal']) assert.ok(cells.includes(rule), rule);
});

test('#409: co se vejde na A4, zůstane na jednom řádku; širší tabulka se zalomí, dlouhý text vždy', () => {
  assert.match(css, /\.print-fit td:not\(\.print-long\) \{ white-space: nowrap; \}/);
  assert.match(css, /\.print-long \{ overflow-wrap: anywhere;/);
  assert.equal(table(4, 'Pokoj 1 / Lůžko 1').classes, 'print-fit');
  assert.equal(table(9, 'Pokoj 1 / Lůžko 1', { orientation: 'portrait' }).classes, 'print-wide');
  assert.equal(table(9, 'Pokoj 1 / Lůžko 1', { orientation: 'landscape' }).classes, 'print-fit', 'na šířku se vejde víc');
  assert.equal(table(70, 'Ano').classes, 'print-wide print-dense');
  assert.doesNotMatch(table(4, 'Nováková-Svobodová').html, /print-long/);
  assert.match(table(4, 'dlouhá poznámka '.repeat(9)).html, /<td class="print-long">/);
  assert.match(table(12, 'velmi.dlouhy.email.adresa@priklad.example').html, /<td class="print-long">/);
  assert.equal(table(1, 'slovo '.repeat(60), {}, 3000).html.match(/<tr>/g).length, 3001, 'velká tabulka s dlouhými texty');
});

test('#409: sloupec Podpis má místo na podpis, ale nenutí ostatní buňky k zalomení', () => {
  const rule = css.match(/#printArea \.ws-roster-table \.print-sign-col \{ width: (\d+)%; min-width: (\d+)px; \}/);
  assert.ok(rule, 'tiskové pravidlo sloupce Podpis');
  assert.ok(Number(rule[1]) <= 25, 'užší než na obrazovce (35 %)');
  assert.equal(Number(rule[2]), SIGNATURE_WIDTH);
  const signed = table(4, 'Pokoj 1 / Lůžko 1', { signature: true });
  assert.equal(signed.classes, 'print-fit');
  assert.match(signed.html, /<th class="print-sign-col">Podpis<\/th>/);
  // Podpis se počítá do šířky papíru: 7 sloupců se vejde samo, s podpisem už ne.
  assert.equal(table(7, 'x'.repeat(16)).classes, 'print-fit');
  assert.notEqual(table(7, 'x'.repeat(16), { signature: true }).classes, 'print-fit');

  const roster = renderRosterHtml([{ termId: 1, workshopName: 'Hudba', taken: 1 }], { 1: [{ firstName: 'Eva', lastName: 'Malá' }] }, { signature: true });
  assert.match(roster, /class="win-table ws-roster-table print-fit"/, 'jmenný rozpis má stejné rozvržení');
});
