// #409: tiskové CSS musí vydržet do vykreslení (i opožděného) a po tisku nesmí zůstat pro další Ctrl+P.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState } from '../public/js/admin/core/index.js';
import { closePrintCenter, openPrintCenter, printCurrentReport, setPrintOption } from '../public/js/admin/windows/print-center.js';
import { renderPeopleTable } from '../public/js/admin/windows/print-people.js';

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

test('#409: tiskové tabulky bez sticky hlavičky a stínu, dlouhé texty se zalamují', () => {
  const css = fs.readFileSync('public/css/win98.css', 'utf8').replace(/\r\n/g, '\n');
  const cells = css.match(/#printArea \.win-table th,\n\s*#printArea \.win-table td \{([^}]*)\}/)?.[1] || '';
  for (const rule of ['position: static', 'box-shadow: none', 'max-width: none', 'white-space: normal']) assert.ok(cells.includes(rule), rule);
  assert.match(css, /#printArea \.win-table \.print-long,[^{]*\{ overflow-wrap: anywhere; \}/);

  const html = renderPeopleTable([{ a: 'nekdo.dlouhy@priklad.example', b: 'Nováková-Svobodová' }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]);
  assert.match(html, /<td class="print-long">nekdo\.dlouhy@priklad\.example<\/td><td>Nováková-Svobodová<\/td>/);

  const classes = (count, value) => {
    const columns = Array.from({ length: count }, (_, i) => ({ key: `c${i}`, label: `S${i}` }));
    return renderPeopleTable([Object.fromEntries(columns.map((c) => [c.key, value]))], columns).match(/<table class="([^"]*)"/)[1];
  };
  assert.equal(classes(4, 'Bartoloměj'), 'win-table ws-roster-table');
  assert.equal(classes(12, 'Účastník'), 'win-table ws-roster-table print-wide');
  assert.equal(classes(18, 'Vegetariánská'), 'win-table ws-roster-table print-wide print-tight', 'celá slova by přetekla přes papír');

  const many = Array.from({ length: 3000 }, () => ({ c0: 'slovo '.repeat(60) }));
  assert.equal(renderPeopleTable(many, [{ key: 'c0', label: 'Poznámka' }]).match(/<tr>/g).length, 3001, 'velká tabulka s dlouhými texty');
});
