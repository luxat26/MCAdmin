// #434: Form Studio — zachování podsekce, bez falešného success toastu / ztráty editací při chybě,
// splice(-1, 1) guard v editoru portálu, .b-required pro isAlwaysOn, volba s čárkou a zámky ukládání.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function makeEl(id = '', onInnerHtml = null) {
  const classes = new Set();
  let html = '';
  return {
    id,
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); if (onInnerHtml) onInnerHtml(html); },
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    style: {},
    dataset: {},
    className: '',
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        const on = force !== undefined ? Boolean(force) : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() {},
    appendChild() {},
    closest() { return null; },
  };
}

function installDom(t, ids = []) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  const toasts = [];
  const elements = new Map(ids.map((id) => [id, makeEl(id)]));
  elements.set('winActionToast', makeEl('winActionToast', (h) => toasts.push(h)));

  const win = {
    location: { origin: 'http://127.0.0.1:3000', pathname: '/studio', search: '' },
    addEventListener() {},
  };
  globalThis.window = win;
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  globalThis.document = {
    documentElement: makeEl('html'),
    getElementById: (id) => elements.get(id) || null,
    createElement: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: makeEl('body'),
    addEventListener() {},
  };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
  });
  return { elements, toasts };
}

test('#434: opravy úprav polí a schématu ve Form Studiu', async (t) => {
  const { elements, toasts } = installDom(t, [
    'builderActiveFormBadge', 'builderFormTitle', 'builderFormDesc', 'builderLayoutMode',
    'builderIsActive', 'builderFieldsTableBody', 'editFieldKey', 'editFieldKeyBadge',
    'editFieldOriginBadge', 'editFieldLabel', 'editFieldGroup', 'editFieldType',
    'editFieldOptions', 'editFieldOptionsCount', 'editFieldOptionsGroup', 'editFieldPlaceholder',
    'editFieldEnabled', 'editFieldRequired', 'editFieldDeleteBtn', 'editFieldModalBackdrop',
    'editFieldSourceGroup', 'editFieldCustomCatalogRow', 'editFieldSourceCatalogName',
    'editFieldFullModeRow', 'editFieldFullMode', 'editFieldSourceNote', 'editFieldCatalogPreview',
    'editFieldCatalogPreviewWrap',
    'pfModalTitle', 'pfEntity', 'pfType', 'pfKeyInfo', 'pfLabelCs', 'pfLabelEn', 'pfBlockCs',
    'pfBlockEn', 'pfHelpCs', 'pfHelpEn', 'pfPlaceholderCs', 'pfPlaceholderEn', 'pfOptions',
    'pfMaxWords', 'pfVisible', 'pfRequired', 'pfRemoveBtn', 'pfSubmitBtn', 'pfOptionsGroup',
    'pfMaxWordsGroup', 'portalLecturerTbody', 'portalWorkshopTbody', 'portalEditionBadge',
    'participantShareUrl', 'quickStatusToggleBtn', 'builderModeView', 'lecturerPortalView',
  ]);
  const { studio } = await import('../public/js/form/studio-state.js');
  const prevState = {
    availableForms: studio.availableForms,
    allSystemFields: studio.allSystemFields,
    currentForm: studio.currentForm,
    currentFormFieldsByKey: studio.currentFormFieldsByKey,
    currentUser: studio.currentUser,
  };
  t.after(() => { Object.assign(studio, prevState); });

  studio.currentUser = { permissions: { superadmin: true, canManageStudio: true } };
  studio.allSystemFields = [
    { key: 'first_name', label: 'Jméno', type: 'text', group: 'personal', required: true, defaultEnabled: true },
    { key: 'casd_member', label: 'Člen CASD', type: 'text', group: 'casd', placeholder: 'Původní', defaultEnabled: true },
    { key: 'tshirt_opt', label: 'Tričko', type: 'select', group: 'merch', options: ['Ano, chci tričko'], defaultEnabled: true },
    { key: 'ice', label: 'Kontakt', type: 'text', group: 'emergency', defaultEnabled: true },
  ];
  studio.availableForms = [{ id: 2, slug: 'ed-2', title: 'Ročník 2', sheet_tab: 'R2', is_active: 1, fieldsConfig: {} }];
  studio.currentForm = studio.availableForms[0];
  studio.currentFormFieldsByKey = {};

  elements.get('builderFormTitle').value = 'Ročník 2';
  elements.get('builderIsActive').value = '1';

  const builder = await import('../public/js/form/builder-fields.js');
  const catalogSrc = await import('../public/js/form/catalog-source.js');
  const portal = await import('../public/js/form/lecturer-portal-studio.js');

  const baseFields = studio.allSystemFields;
  await t.test('úprava jen placeholderu zachová podsekci casd/merch/emergency; změna selectu ji aktualizuje', async () => {
    let lastPatchBody = null;
    globalThis.fetch = async (url, opts = {}) => {
      if (opts.method === 'PATCH') {
        lastPatchBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ form: { ...studio.currentForm, fieldsConfig: lastPatchBody.fieldsConfig } }) };
      }
      if (String(url).includes('/api/admin/forms')) return { ok: true, json: async () => [{ ...studio.currentForm }] };
      if (String(url).includes('/api/config')) return { ok: true, json: async () => ({ fields: baseFields, houses: [] }) };
      return { ok: true, json: async () => ({ fields: [], houses: [] }) };
    };

    for (const [key, expectedGroup] of [['casd_member', 'casd'], ['ice', 'emergency']]) {
      builder.openEditFieldModal(key);
      elements.get('editFieldPlaceholder').value = 'Nová nápověda';
      await builder.submitEditFieldModal({ preventDefault() {} });
      assert.equal(lastPatchBody.fieldsConfig[key].group, expectedGroup, `podsekce ${expectedGroup} musí zůstat zachována`);
    }

    // Explicitní změna skupiny
    builder.openEditFieldModal('casd_member');
    elements.get('editFieldGroup').value = 'other';
    await builder.submitEditFieldModal({ preventDefault() {} });
    assert.equal(lastPatchBody.fieldsConfig.casd_member.group, 'other');
  });

  await t.test('selhání PATCH vrátí false, ukáže jen chybu a nepřemaže neuložené úpravy ani fieldsConfig', async () => {
    studio.allSystemFields = baseFields;
    studio.currentForm.fieldsConfig = { casd_member: { group: 'casd', placeholder: 'Stará' } };
    builder.renderFormBuilder();
    const tableHtmlBefore = elements.get('builderFieldsTableBody').innerHTML;

    toasts.length = 0;
    globalThis.fetch = async (_url, opts = {}) => {
      if (opts.method === 'PATCH') {
        return { ok: false, status: 500, json: async () => { throw new Error('not json'); } };
      }
      return { ok: true, json: async () => ({}) };
    };

    builder.openEditFieldModal('casd_member');
    elements.get('editFieldPlaceholder').value = 'Rozbitá změna';
    await builder.submitEditFieldModal({ preventDefault() {} });

    assert.equal(studio.currentForm.fieldsConfig.casd_member.placeholder, 'Stará', 'fieldsConfig nesmí být změněn před uložením');
    assert.equal(elements.get('builderFieldsTableBody').innerHTML, tableHtmlBefore, 'tabulka se nesmí překreslit při chybě');
    assert.equal(toasts.some((h) => h.includes('byla upravena')), false, 'nesmí se zobrazit falešný success toast');
    assert.equal(toasts.some((h) => h.includes('Chyba')), true, 'musí se zobrazit chybový toast');
    assert.equal(await builder.saveFormBuilderConfig(), false);
  });

  await t.test('.b-required je deaktivované pro isAlwaysOn a jediná volba s čárkou se nerozdělí', async () => {
    studio.allSystemFields = baseFields;
    builder.renderFormBuilder();
    const html = elements.get('builderFieldsTableBody').innerHTML;
    const firstNameRow = html.match(/<tr data-field-key="first_name"[\s\S]*?<\/tr>/)?.[0] || '';
    assert.match(firstNameRow, /class="win-checkbox b-required"[^>]*disabled/, '.b-required u first_name musí být disabled');

    builder.updateOptionsCounter('Ano, chci tričko');
    assert.equal(elements.get('editFieldOptionsCount').textContent, '1 možnost');

    let savedOpts = null;
    globalThis.fetch = async (url, opts = {}) => {
      if (opts.method === 'PATCH') {
        savedOpts = JSON.parse(opts.body).fieldsConfig.tshirt_opt.options;
        return { ok: true, json: async () => ({ form: { ...studio.currentForm, fieldsConfig: JSON.parse(opts.body).fieldsConfig } }) };
      }
      if (String(url).includes('/api/config')) return { ok: true, json: async () => ({ fields: baseFields, houses: [] }) };
      return { ok: true, json: async () => ({ fields: [], houses: [] }) };
    };
    builder.openEditFieldModal('tshirt_opt');
    elements.get('editFieldOptions').value = 'Ano, chci tričko';
    await builder.submitEditFieldModal({ preventDefault() {} });
    assert.deepEqual(savedOpts, ['Ano, chci tričko']);
    assert.deepEqual(catalogSrc.getManualOptionsList(), ['Ano, chci tričko']);
  });

  await t.test('submitLecturerPortalFieldModal při chybě putSchema a indexOf === -1 nesmaže poslední pole', async () => {
    const keptFields = [
      { entity: 'lecturer', key: 'name', type: 'text', order: 1, visible: true, required: true, label: { cs: 'Jméno', en: 'Name' } },
      { entity: 'workshop', key: 'extra', type: 'text', order: 2, visible: true, required: false, label: { cs: 'Extra', en: 'Extra' } },
    ];
    globalThis.fetch = async (_url, opts = {}) => {
      if (opts.method === 'PUT') {
        // Simuluj přepsání pole/změnu reference během await, takže draft už není v původním poli
        return { ok: false, status: 500, json: async () => ({ error: 'PUT failed' }) };
      }
      return { ok: true, json: async () => ({ fields: keptFields.map((f) => ({ ...f })), isOpen: true }) };
    };

    await portal.showLecturerPortalEditor();
    portal.openNewLecturerPortalQuestion();
    elements.get('pfLabelCs').value = 'Nová otázka';
    // Nahraď putSchema odpověď: během PUT vyvoláme reset/reload bez draftu?
    // Ověříme přímo v kódu + simulací selhání PUT s jiným fetch:
    let putCalls = 0;
    globalThis.fetch = async (_url, opts = {}) => {
      if (opts.method === 'PUT' && ++putCalls === 1) {
        // Před odmítnutím simuluj jiný reload schématu (změní pole portal.schema.fields → indexOf === -1)
        await portal.showLecturerPortalEditor();
        return { ok: false, status: 500, json: async () => ({ error: 'PUT failed' }) };
      }
      return { ok: true, json: async () => ({ fields: keptFields.map((f) => ({ ...f })), isOpen: true }) };
    };
    await portal.submitLecturerPortalFieldModal({ preventDefault() {} });
    assert.ok(elements.get('portalWorkshopTbody').innerHTML.includes('Extra'), 'poslední pole Extra nesmí být smazáno při indexOf === -1');

    const src = fs.readFileSync(path.resolve('public/js/form/lecturer-portal-studio.js'), 'utf8');
    assert.match(src, /const idx = fields\.indexOf\(draft\);\s*if \(idx >= 0\) fields\.splice\(idx, 1\);/);
  });

  await t.test('form.js toggleFormActiveQuick a custom-field-modal.js ošetřují res.json().catch a double-click', () => {
    const formJs = fs.readFileSync(path.resolve('public/js/form.js'), 'utf8');
    assert.match(formJs, /res\.json\(\)\.catch\(\(\) => \(\{\}\)\)/);
    assert.match(formJs, /isTogglingFormActive/);
    const customJs = fs.readFileSync(path.resolve('public/js/form/custom-field-modal.js'), 'utf8');
    assert.equal((customJs.match(/res\.json\(\)\.catch\(\(\) => \(\{\}\)\)/g) || []).length >= 2, true);
  });
});
