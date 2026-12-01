import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState, getColumnsForForm } from '../public/js/admin/core/state.js';
import { studio, getEffectiveFieldsForCurrentForm } from '../public/js/form/studio-state.js';
import {
  fetchCatalogDetail,
  loadUsableCatalogs,
  clearCatalogSourceCache,
  setCatalogSourceFormId,
} from '../public/js/form/catalog-source.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

test('Phase 3 – getColumnsForForm vrací per-form volby bez mutace adminState.allMetaColumns', () => {
  const origCols = adminState.allMetaColumns;
  const origByForm = adminState.fieldOptionsByForm;
  const origFormId = adminState.currentFormId;
  try {
    const baseDiet = { key: 'diet', label: 'Strava', type: 'select', options: ['Výchozí'], optionsFromCatalog: false };
    const baseName = { key: 'first_name', label: 'Jméno', type: 'text' };
    adminState.allMetaColumns = [baseName, baseDiet];
    adminState.fieldOptionsByForm = {
      1: { diet: { options: ['Bez lepku 2026', 'Normální 2026'], optionsFromCatalog: true } },
      2: { diet: { options: ['Vegetariánská 2027'], optionsFromCatalog: true } },
    };
    adminState.currentFormId = 2;

    const colsForm1 = getColumnsForForm(1);
    const colsForm2 = getColumnsForForm();
    const colsForm3 = getColumnsForForm(3);

    assert.deepEqual(colsForm1.find((c) => c.key === 'diet').options, ['Bez lepku 2026', 'Normální 2026']);
    assert.equal(colsForm1.find((c) => c.key === 'diet').optionsFromCatalog, true);
    assert.deepEqual(colsForm2.find((c) => c.key === 'diet').options, ['Vegetariánská 2027']);
    assert.deepEqual(colsForm3.find((c) => c.key === 'diet').options, ['Výchozí']);
    assert.equal(colsForm3.find((c) => c.key === 'diet').optionsFromCatalog, false);

    // Mutace vráceného pole nesmí změnit adminState.allMetaColumns ani fieldOptionsByForm
    colsForm1.find((c) => c.key === 'diet').options.push('Extra');
    assert.deepEqual(baseDiet.options, ['Výchozí']);
    assert.equal(baseDiet.optionsFromCatalog, false);
    assert.deepEqual(adminState.fieldOptionsByForm[1].diet.options, ['Bez lepku 2026', 'Normální 2026']);
    assert.notEqual(colsForm1[0], baseName);
  } finally {
    adminState.allMetaColumns = origCols;
    adminState.fieldOptionsByForm = origByForm;
    adminState.currentFormId = origFormId;
  }
});

test('Phase 3 – studio-state.js bere options, optionsFromCatalog a catalogSource per formulář', () => {
  const origSystem = studio.allSystemFields;
  const origForm = studio.currentForm;
  const origFieldsByKey = studio.currentFormFieldsByKey;
  const origStatic = studio.staticOptions;
  try {
    studio.staticOptions = { diet: ['Ruční výchozí'] };
    studio.allSystemFields = [
      {
        key: 'diet',
        label: 'Strava',
        type: 'select',
        group: 'catering',
        order: 1,
        options: ['Globální /config'],
        optionsFromCatalog: false,
        catalogSource: { catalog: 'diets', column: 'name' },
      },
      {
        key: 'custom_team',
        label: 'Tým',
        type: 'select',
        group: 'event',
        order: 2,
        isCustom: true,
        options: ['A'],
        optionsFromCatalog: true,
        catalogSource: { catalog: 'teams_2026', column: 'name' },
      },
    ];
    studio.currentForm = {
      id: 2,
      slug: 'mc-2027',
      fieldsConfig: {
        custom_team: { catalogSource: { catalog: 'teams_2027', column: 'title' } },
      },
    };
    studio.currentFormFieldsByKey = {
      diet: { key: 'diet', options: ['Strava 2027'], optionsFromCatalog: true },
      custom_team: { key: 'custom_team', options: ['Tým 2027'], optionsFromCatalog: true },
    };

    const effective = getEffectiveFieldsForCurrentForm();
    const diet = effective.find((f) => f.key === 'diet');
    const team = effective.find((f) => f.key === 'custom_team');
    assert.deepEqual(diet.options, ['Strava 2027']);
    assert.equal(diet.optionsFromCatalog, true);
    assert.deepEqual(team.options, ['Tým 2027']);
    assert.deepEqual(team.catalogSource, { catalog: 'teams_2027', column: 'title' });

    // Ruční override ve stejném formuláři musí přebít číselník
    studio.currentForm.fieldsConfig.diet = { optionsSource: 'manual', options: ['Jen ruční 2027'] };
    assert.deepEqual(getEffectiveFieldsForCurrentForm().find((f) => f.key === 'diet').options, ['Jen ruční 2027']);
  } finally {
    studio.allSystemFields = origSystem;
    studio.currentForm = origForm;
    studio.currentFormFieldsByKey = origFieldsByKey;
    studio.staticOptions = origStatic;
  }
});

test('Phase 3 – catalog-source.js izoluje cache číselníků podle formId a posílá ?formId=', async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  clearCatalogSourceCache();
  setCatalogSourceFormId(null);

  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const u = new URL(url, 'http://localhost');
    const fid = Number(u.searchParams.get('formId'));
    if (u.pathname === '/api/admin/catalogs') {
      return new Response(JSON.stringify([{ id: fid * 10, slug: 'diets', name: `Strava ${fid}` }]), { status: 200 });
    }
    if (u.pathname.startsWith('/api/admin/catalogs/')) {
      return new Response(JSON.stringify({
        id: fid * 10,
        slug: 'diets',
        name: `Strava ${fid}`,
        columns: [{ key: 'name', label: 'Název', type: 'text' }],
        rows: [],
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const c1 = await loadUsableCatalogs(1);
    const c2 = await loadUsableCatalogs(2);
    assert.equal(c1[0].name, 'Strava 1');
    assert.equal(c2[0].name, 'Strava 2');
    assert.ok(calls.some((u) => u.includes('/api/admin/catalogs?formId=1')));
    assert.ok(calls.some((u) => u.includes('/api/admin/catalogs?formId=2')));

    // Opětovné čtení jde z per-form cache (žádné nové fetch volání)
    const before = calls.length;
    assert.equal((await fetchCatalogDetail('diets', 1)).name, 'Strava 1');
    assert.equal((await fetchCatalogDetail('diets', 2)).name, 'Strava 2');
    assert.equal(calls.length, before);

    // Smazání cache pro formId=1 nesmí smazat formId=2
    clearCatalogSourceCache(1);
    assert.equal((await fetchCatalogDetail('diets', 2)).name, 'Strava 2');
    assert.equal(calls.length, before);
    assert.equal((await fetchCatalogDetail('diets', 1)).name, 'Strava 1');
    assert.equal(calls.length, before + 1);
  } finally {
    clearCatalogSourceCache();
    setCatalogSourceFormId(null);
    globalThis.fetch = origFetch;
  }
});

test('Phase 3 – HTML & JS napojení: přepínače ročníku, režim Studia, cloneCatalogsFrom a setCurrentEdition', () => {
  const adminHtml = read('public/admin.html');
  assert.match(adminHtml, /id="newFormCloneSource"/);
  assert.match(adminHtml, /id="catalogsFormSelect"[^>]*onchange="onCatalogsFormChange\(this\.value\)"/);
  assert.match(adminHtml, /id="wsLogisticsFormSelect"[^>]*onchange="onWsLogisticsFormChange\(this\.value\)"/);
  assert.match(adminHtml, /id="catalogsWindowTitle"/);

  const indexHtml = read('public/index.html');
  assert.match(indexHtml, /id="studioModeSwitch"/);
  assert.match(indexHtml, /id="studioModeFormBtn"[^>]*onclick="onSelectStudioMode\('form'\)"/);
  assert.match(indexHtml, /id="studioModePortalBtn"[^>]*onclick="onSelectStudioMode\('portal'\)"/);

  const studioShell = read('public/js/form/studio-shell.js');
  assert.doesNotMatch(studioShell, /PORTAL_SELECT_VALUE/, '#formSelector už neobsahuje __lecturer_portal__');
  assert.match(studioShell, /export async function loadEffectiveFormFields\(/);
  assert.match(studioShell, /export async function onSelectStudioMode\(/);

  const formJs = read('public/js/form.js');
  assert.match(formJs, /window\.onSelectStudioMode = onSelectStudioMode;/);

  const builderJs = read('public/js/form/builder-fields.js');
  assert.doesNotMatch(builderJs, /method:\s*'PATCH'[\s\S]{0,120}\/api\/admin\/custom-fields\//, 'úprava custom pole nesmí globálně přepsat custom_fields');
  assert.match(builderJs, /catalogSource/);

  const adminJs = read('public/js/admin.js');
  assert.match(adminJs, /window\.setCurrentEdition = setCurrentEdition;/);

  const formsMgr = read('public/js/admin/windows/forms-manager.js');
  assert.match(formsMgr, /\/api\/admin\/forms\/\$\{numId\}\/current-edition/);
  assert.match(formsMgr, /cloneCatalogsFrom/);

  const catalogsJs = read('public/js/admin/windows/catalogs.js');
  const dialogsJs = read('public/js/admin/windows/catalog-dialogs.js');
  assert.match(catalogsJs, /\?formId=\$\{formId\}/);
  assert.match(catalogsJs, /delete adminState\.fieldOptionsByForm\[formId\]/);
  assert.match(dialogsJs, /formId:\s*getActiveFormId\(\)/);
});
