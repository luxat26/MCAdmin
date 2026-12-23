import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatOccupancyCell, occupancyConfig } from '../public/js/admin/windows/catalog-occupancy.js';
import { catalogOptionText, selectOptionsHtml } from '../public/js/participant/catalog-options.js';
import { resolveStudioFieldOptions } from '../public/js/form/catalog-source.js';
import { resolveFieldOptions, STATIC_OPTIONS, BASE_FIELDS } from '../src/fields.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

test('PR3 UI – buňka Obsazeno: počet / limit, PLNO, prázdný limit = bez omezení', () => {
  assert.equal(occupancyConfig({ slug: 'workshop_terms' }).label, 'Obsazeno');
  assert.equal(occupancyConfig({ slug: 'tshirts' }).limitKey, 'stock');
  assert.equal(occupancyConfig({ slug: 'diets' }), null);

  assert.match(formatOccupancyCell(3, null), /Bez omezení[^>]*>3</);
  const half = formatOccupancyCell(5, 10);
  assert.match(half, /5\/10/);
  assert.match(half, /width:50%/);
  assert.doesNotMatch(half, /PLNO/);
  const full = formatOccupancyCell(12, 10);
  assert.match(full, /catalog-meter full/);
  assert.match(full, /12\/10 <span class="catalog-full">PLNO</);
  assert.match(formatOccupancyCell(0, 0, 'VYPRODÁNO'), /VYPRODÁNO/);
});

test('PR3 UI – text možnosti ve veřejném formuláři', () => {
  assert.equal(catalogOptionText({ label: 'Škola hrou – Lukáš Jureček', full: true, left: 0 }), 'Škola hrou – Lukáš Jureček – PLNO');
  assert.equal(catalogOptionText({ label: 'A', full: false, left: 1 }), 'A (zbývá 1 místo)');
  assert.equal(catalogOptionText({ label: 'A', full: false, left: 3 }), 'A (zbývá 3 místa)');
  assert.equal(catalogOptionText({ label: 'A', full: false, left: 5 }), 'A (zbývá 5 míst)');
  assert.equal(catalogOptionText({ label: 'A', full: false, left: 6 }), 'A');
  assert.equal(catalogOptionText({ label: 'A', full: false, left: null }), 'A');

  const esc = (v) => String(v).replace(/</g, '&lt;');
  const meta = [{ value: 'A', label: 'A – X', full: true, left: 0 }, { value: 'B', label: 'B – Y', full: false, left: null }];
  const disabled = selectOptionsHtml({ optionsMeta: meta, fullMode: 'disable' }, esc);
  assert.match(disabled, /<option value="A" disabled>A – X – PLNO<\/option>/);
  assert.match(disabled, /<option value="B">B – Y<\/option>/);
  assert.doesNotMatch(selectOptionsHtml({ optionsMeta: meta, fullMode: 'hide' }, esc), /value="A"/);
  assert.equal(selectOptionsHtml({ options: ['<x>'] }, esc), '<option value="&lt;x>">&lt;x></option>');
});

test('PR3 – zdroj možností: Form Studio počítá stejně jako server', () => {
  const diet = BASE_FIELDS.find((f) => f.key === 'diet');
  const live = { ...diet, options: ['Z číselníku'], optionsFromCatalog: true };
  const off = { ...diet, optionsFromCatalog: false };
  const cases = [
    [live, null],
    [live, { options: ['Ručně'] }],
    [live, { optionsSource: 'manual', options: ['Ručně'] }],
    [live, { optionsSource: 'manual' }],
    [off, null],
    [off, { options: ['Ručně'] }],
  ];
  for (const [field, override] of cases) {
    assert.deepEqual(resolveStudioFieldOptions(field, override, STATIC_OPTIONS), resolveFieldOptions(field, override));
  }
  assert.deepEqual(resolveFieldOptions(live, null), ['Z číselníku']);
  assert.deepEqual(resolveFieldOptions(live, { options: ['Ručně'] }), ['Z číselníku'], 'starý ruční seznam se při zdroji číselník ignoruje');
  assert.deepEqual(resolveFieldOptions(live, { optionsSource: 'manual' }), [...STATIC_OPTIONS.diet]);
  assert.deepEqual(resolveFieldOptions(off, { options: ['Ručně'] }), ['Ručně']);
});

test('PR3 – napojená pole v fields.js a moduly do 600 řádků bez confirm()', () => {
  const sources = BASE_FIELDS.filter((f) => f.catalogSource).map((f) => f.key);
  assert.deepEqual(sources, ['tshirt_size', 'tshirt_color', 'diet', 'accommodation_house',
    'ws_block1', 'ws_block2', 'ws_block3', 'ws_block4', 'ws_block5', 'ws_block6', 'ws_block7', 'ws_block8', 'ws_block9']);

  for (const file of [
    'public/js/admin/windows/catalogs.js',
    'public/js/admin/windows/catalog-columns.js',
    'public/js/admin/windows/catalog-occupancy.js',
    'public/js/form/catalog-source.js',
    'public/js/participant.js',
    'src/services/catalog-options.service.js',
    'src/routes/admin.js',
  ]) {
    const src = read(file);
    assert.ok(src.split('\n').length <= 600, `${file} musí mít max 600 řádků`);
    assert.doesNotMatch(src, /\bconfirm\(|\balert\(|\bprompt\(/, file);
  }

  const studioHtml = read('public/index.html');
  assert.match(studioHtml, /id="editFieldSourceGroup"/);
  assert.match(studioHtml, /name="editFieldSource" value="catalog" onchange="onEditFieldSourceChange\(\)"/);
  assert.match(studioHtml, /id="editFieldFullMode"/);
  assert.match(read('public/js/form.js'), /window\.onEditFieldSourceChange = onEditFieldSourceChange;/);
  assert.match(read('public/js/participant.js'), /status === 409 && !Object\.keys\(errors\)\.length/);
});

test('PR3 – vlastní pole s číselníkem: resolveStudioFieldOptions 1:1 & UI prvky (#148)', () => {
  const customLive = {
    key: 'custom_trida',
    type: 'select',
    isCustom: true,
    manualOptions: ['A', 'B'],
    catalogSource: { catalog: 'tridy', column: 'name' },
    options: ['1.A', '2.B'],
    optionsFromCatalog: true,
  };
  const customOff = {
    ...customLive,
    options: ['A', 'B'],
    optionsFromCatalog: false,
  };
  for (const [field, override] of [
    [customLive, null],
    [customLive, { options: ['Starý'] }],
    [customLive, { optionsSource: 'manual' }],
    [customLive, { optionsSource: 'manual', options: ['Override'] }],
    [customOff, null],
    [customOff, { options: ['Override'] }],
  ]) {
    assert.deepEqual(resolveStudioFieldOptions(field, override, STATIC_OPTIONS), resolveFieldOptions(field, override));
  }
  assert.deepEqual(resolveStudioFieldOptions(customLive, { optionsSource: 'manual' }, STATIC_OPTIONS), ['A', 'B']);
  assert.deepEqual(resolveStudioFieldOptions(customLive, null, STATIC_OPTIONS), ['1.A', '2.B']);

  const studioHtml = read('public/index.html');
  assert.match(studioHtml, /name="cfOptionsSource" value="manual" checked onchange="onCustomFieldSourceChange\(\)"/);
  assert.match(studioHtml, /name="cfOptionsSource" value="catalog" onchange="onCustomFieldSourceChange\(\)"/);
  assert.match(studioHtml, /id="cfManualOptionsRow"/);
  assert.match(studioHtml, /id="cfCatalogSourceRow"/);
  assert.match(studioHtml, /id="cfCatalogSelect"[^>]*onchange="onCustomFieldCatalogChange\(\)"/);
  assert.match(studioHtml, /id="cfCatalogColumn"/);
  assert.match(studioHtml, /id="editFieldCustomCatalogRow"/);
  assert.match(studioHtml, /id="editFieldCatalogSelect"[^>]*onchange="onEditFieldCatalogChange\(\)"/);
  assert.match(studioHtml, /id="editFieldCatalogColumn"[^>]*onchange="onEditFieldCatalogColumnChange\(\)"/);
  assert.match(studioHtml, /\/js\/form\.js\?v=(3[7-9]|[4-9]\d)/);

  const catalogSourceJs = read('public/js/form/catalog-source.js');
  assert.ok(catalogSourceJs.split('\n').length < 350, 'public/js/form/catalog-source.js musí mít < 350 řádků');
  for (const fn of [
    'getSelectedCustomCatalogSource',
    'onEditFieldCatalogChange',
    'onEditFieldCatalogColumnChange',
    'setupNewCustomFieldCatalogUI',
    'onCustomFieldSourceChange',
    'onCustomFieldCatalogChange',
    'getNewCustomFieldCatalogSource',
  ]) {
    assert.match(catalogSourceJs, new RegExp(`export (?:async )?function ${fn}\\(`));
  }

  const formJs = ['public/js/form.js', ...fs.readdirSync('public/js/form').map((n) => `public/js/form/${n}`)].map(read).join('\n');
  assert.match(formJs, /window\.onEditFieldCatalogChange = onEditFieldCatalogChange;/);
  assert.match(formJs, /window\.onEditFieldCatalogColumnChange = onEditFieldCatalogColumnChange;/);
  assert.match(formJs, /window\.onCustomFieldSourceChange = onCustomFieldSourceChange;/);
  assert.match(formJs, /window\.onCustomFieldCatalogChange = onCustomFieldCatalogChange;/);
  assert.match(formJs, /\/api\/admin\/custom-fields\/\$\{encodeURIComponent\(key\)\}/);
});
