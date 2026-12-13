import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CATALOG_TYPE_LABELS,
  groupCatalogs,
  catalogRowLabel,
  catalogLinkLabels,
  formatCatalogCell,
  filterCatalogRows,
  describeCatalogColumn
} from '../public/js/admin/windows/catalogs.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const blocks = {
  id: 1, name: 'Časové bloky',
  columns: [{ key: 'code', label: 'Označení', type: 'text', required: true }],
  rows: [{ id: 11, data: { code: 'BLOK1' } }]
};
const lecturers = {
  id: 2, name: 'Lektoři',
  columns: [{ key: 'name', label: 'Jméno', type: 'text', required: true }],
  rows: [{ id: 21, data: { name: 'Jan Majer' } }, { id: 22, data: { name: 'Jana <b>Polehna</b>' } }]
};
const workshops = {
  id: 3, name: 'Workshopy',
  columns: [
    { key: 'name', label: 'Název', type: 'text', required: true },
    { key: 'lecturers', label: 'Lektoři', type: 'link', linkCatalogId: 2, multi: true }
  ],
  rows: [{ id: 31, data: { name: 'Síla příběhu', lecturers: [21, 22] } }]
};
const terms = {
  id: 4, name: 'Termíny workshopů',
  columns: [
    { key: 'block', label: 'Blok', type: 'link', linkCatalogId: 1, required: true },
    { key: 'workshop', label: 'Workshop', type: 'link', linkCatalogId: 3, required: true },
    { key: 'capacity', label: 'Kapacita', type: 'number' }
  ],
  rows: [
    { id: 41, data: { block: 11, workshop: 31, capacity: 30 } },
    { id: 42, data: { block: 11, workshop: 99, capacity: null }, archived: true }
  ]
};
const all = new Map([blocks, lecturers, workshops, terms].map((d) => [d.id, d]));
const lookup = (id) => all.get(Number(id)) || null;

test('Číselníky UI – tabulky se seskupí podle skupiny v pořadí ze serveru', () => {
  const groups = groupCatalogs([
    { id: 1, group: 'Program' }, { id: 2, group: 'Služby' }, { id: 3, group: 'Program' }, { id: 4, group: '' }
  ]);
  assert.deepEqual(groups.map((g) => [g.group, g.items.map((i) => i.id)]), [
    ['Program', [1, 3]], ['Služby', [2]], ['Ostatní', [4]]
  ]);
});

test('Číselníky UI – popisek řádku: povinný text, jinak povinné odkazy, jinak #id', () => {
  const rooms = { columns: [
    { key: 'code', type: 'text', required: true },
    { key: 'name', type: 'text', required: true },
    { key: 'location', type: 'text' }
  ] };
  assert.equal(catalogRowLabel(rooms, { id: 1, data: { code: 'A1', name: 'Učebna A1', location: 'přízemí' } }), 'A1 – Učebna A1');
  assert.equal(catalogRowLabel(terms, terms.rows[0], lookup), 'BLOK1 · Síla příběhu');
  assert.equal(catalogRowLabel(terms, terms.rows[1], lookup), 'BLOK1 · #99', 'chybějící cíl se ukáže jako #id');
  assert.equal(catalogRowLabel({ columns: [] }, { id: 7, data: {} }), '#7');
});

test('Číselníky UI – odkazy se vykreslí jako escapované štítky', () => {
  const col = workshops.columns[1];
  assert.deepEqual(catalogLinkLabels(col, [21, 22], lookup), ['Jan Majer', 'Jana <b>Polehna</b>']);
  const html = formatCatalogCell(col, [21, 22], lookup);
  assert.match(html, /<span class="catalog-chip">Jan Majer<\/span>/);
  assert.match(html, /Jana &lt;b&gt;Polehna&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(formatCatalogCell(col, [], lookup), /—/);
  assert.equal(formatCatalogCell({ type: 'bool' }, true), '✔');
  assert.equal(formatCatalogCell({ type: 'number' }, null), '');
  assert.equal(formatCatalogCell({ type: 'text' }, '<script>'), '&lt;script&gt;');
});

test('Číselníky UI – fotka lektora jako miniatura, která se rozklikne', () => {
  const col = { key: 'photo_attachment_id', type: 'number' };
  const html = formatCatalogCell(col, 5, lookup, { name: 'Jana <b>Z</b>' });
  assert.match(html, /<img class="catalog-photo-thumb" src="\/api\/public\/catalog-attachments\/5"/);
  assert.match(html, /data-lightbox-src="\/api\/public\/catalog-attachments\/5" data-lightbox-name="Jana &lt;b&gt;Z&lt;\/b&gt;"/);
  assert.equal(formatCatalogCell(col, null, lookup), '');
  assert.equal(formatCatalogCell(col, 'abc', lookup), 'abc');
});

test('Číselníky UI – hledání ignoruje diakritiku a prohledává popisky odkazů; archivované jen na přání', () => {
  assert.deepEqual(filterCatalogRows(terms, {}, lookup).map((r) => r.id), [41]);
  assert.deepEqual(filterCatalogRows(terms, { showArchived: true }, lookup).map((r) => r.id), [41, 42]);
  assert.deepEqual(filterCatalogRows(terms, { search: 'sila pribehu' }, lookup).map((r) => r.id), [41]);
  assert.deepEqual(filterCatalogRows(workshops, { search: 'majer' }, lookup).map((r) => r.id), [31]);
  assert.deepEqual(filterCatalogRows(workshops, { search: 'nic takoveho' }, lookup), []);
});

test('Číselníky UI – popis typu sloupce v dialogu Sloupce', () => {
  assert.equal(describeCatalogColumn(workshops.columns[1], lookup), 'Odkaz na tabulku → Lektoři (více)');
  assert.equal(describeCatalogColumn({ type: 'select', options: ['Pátek', 'Sobota'] }), 'Výběr: Pátek, Sobota');
  assert.equal(describeCatalogColumn({ type: 'number' }), 'Číslo');
});

test('Číselníky UI – napojení: ikona na ploše dle canCatalogs, okno, přepínač práva ve správě uživatelů', () => {
  const html = read('public/admin.html');
  const adminJs = read('public/js/admin.js');
  const authJs = read('public/js/admin/windows/auth-session.js');
  const usersJs = read('public/js/admin/windows/users.js');

  assert.match(html, /id="desktopIconCatalogs" onclick="openCatalogsWindow\(\)" style="display: none;"/);
  assert.match(html, /id="catalogsModalBackdrop"/);
  assert.match(html, /id="catalogDialogBackdrop"/);
  assert.match(html, /id="permUserCanCatalogs"/);

  assert.match(adminJs, /import '\.\/admin\/windows\/catalogs\.js'/);
  assert.match(authJs, /canCatalogs: isSuper \|\| !!perms\.canCatalogs/);
  assert.match(authJs, /setVisibleFlex\('desktopIconCatalogs', flags\.canCatalogs\)/);

  assert.match(usersJs, /setChk\('permUserCanCatalogs', !!u\.canCatalogs\)/);
  assert.match(usersJs, /canCatalogs: !!document\.getElementById\('permUserCanCatalogs'\)\?\.checked/);
});

test('Číselníky UI – dialogy jdou přes openModal/closeModal (mobilní Zpět) a bez blokujícího confirm()', () => {
  const src = read('public/js/admin/windows/catalogs.js');
  const dialogsSrc = read('public/js/admin/windows/catalog-dialogs.js');
  assert.match(src, /openModal\('catalogsModalBackdrop'\)/);
  assert.match(dialogsSrc, /openModal\('catalogDialogBackdrop'\)/);
  assert.doesNotMatch(src, /\bconfirm\(|\balert\(|\bprompt\(/);
  assert.doesNotMatch(dialogsSrc, /\bconfirm\(|\balert\(|\bprompt\(/);
  assert.ok(src.split('\n').length <= 600, 'catalogs.js musí mít max 600 řádků');
  assert.ok(dialogsSrc.split('\n').length <= 600, 'catalog-dialogs.js musí mít max 600 řádků');
});

test('Číselníky UI – mobilní pravidla okna jsou jen v @media (<= 900px)', () => {
  const css = read('public/css/win98.css');
  const mobile = css.slice(css.indexOf('@media (max-width: 900px)'));
  assert.match(mobile, /\.admin-content-area\.catalogs-layout\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
  const desktop = css.slice(0, css.indexOf('/* Mobile Layout (Issue #82)'));
  assert.match(desktop, /\.admin-content-area\.catalogs-layout\s*\{[^}]*grid-template-columns:\s*220px minmax\(0, 1fr\)/);
});

test('Číselníky UI – podpora typu textarea (štítek, buňka s náhledem i XSS, editor, <= 600 ř.)', () => {
  assert.equal(CATALOG_TYPE_LABELS.textarea, 'Dlouhý text');
  assert.equal(describeCatalogColumn({ type: 'textarea' }), 'Dlouhý text');
  assert.equal(formatCatalogCell({ type: 'textarea' }, ''), '');
  assert.equal(formatCatalogCell({ type: 'textarea' }, 'Krátký text'), 'Krátký text');

  const longText = 'A'.repeat(85) + ' "uvozovky"';
  const longHtml = formatCatalogCell({ type: 'textarea' }, longText);
  assert.match(longHtml, new RegExp(`^<span title="A{85} &quot;uvozovky&quot;">A{80}…</span>$`));

  const xssHtml = formatCatalogCell({ type: 'textarea' }, 'Řádek 1\n<script>alert(1)</script>');
  assert.doesNotMatch(xssHtml, /<script>/);
  assert.match(xssHtml, /^<span title="Řádek 1\n&lt;script&gt;alert\(1\)&lt;\/script&gt;">Řádek 1 &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/span>$/);

  const src = read('public/js/admin/windows/catalogs.js');
  const dialogsSrc = read('public/js/admin/windows/catalog-dialogs.js');
  assert.match(dialogsSrc, /<textarea class="win-input" rows="4" maxlength="4000"/);
  assert.ok(src.split('\n').length <= 600, 'catalogs.js musí mít max 600 řádků');
  assert.ok(dialogsSrc.split('\n').length <= 600, 'catalog-dialogs.js musí mít max 600 řádků');
});
