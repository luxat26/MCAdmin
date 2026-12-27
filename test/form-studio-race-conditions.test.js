// #433: Form Studio — race conditions při přepínání ročníku/režimu/náhledu číselníku, active stav portálu, res.ok a fallback formId.
import test from 'node:test';
import assert from 'node:assert/strict';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeEl(id = '') {
  const classes = new Set();
  const attrs = new Map();
  return {
    id,
    innerHTML: '',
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
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    insertAdjacentHTML(_pos, html) { this.innerHTML = html + this.innerHTML; },
    scrollIntoView() {},
    focus() {},
    appendChild() {},
    closest() { return null; },
  };
}

function installDom(t, ids = []) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const elements = new Map(ids.map((id) => [id, makeEl(id)]));
  const win = {
    location: { origin: 'http://127.0.0.1:3000', pathname: '/studio', search: '' },
    addEventListener() {},
  };
  globalThis.window = win;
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
  });
  return { elements, win };
}

test('#433: Form Studio race conditions, active stav portálu, res.ok a formId fallback', async (t) => {
  const { elements } = installDom(t, [
    'studioModeFormBtn', 'studioModePortalBtn', 'builderModeView', 'lecturerPortalView',
    'portalLecturerTbody', 'portalWorkshopTbody', 'portalEditionBadge', 'participantShareUrl',
    'quickStatusToggleBtn', 'activeSheetTabLabel', 'windowTitle', 'builderActiveFormBadge',
    'builderFormTitle', 'builderFormDesc', 'builderLayoutMode', 'builderIsActive',
    'builderFieldsTableBody', 'builderAccommodationPickerRoot', 'builderAccStatsBadge',
    'editFieldSourceGroup', 'editFieldCustomCatalogRow', 'editFieldSourceCatalogName',
    'editFieldFullModeRow', 'editFieldFullMode', 'editFieldSourceNote',
    'editFieldCatalogPreview', 'editFieldCatalogPreviewWrap', 'editFieldType', 'editFieldOptionsGroup',
  ]);
  const { studio } = await import('../public/js/form/studio-state.js');
  const prevState = {
    availableForms: studio.availableForms,
    allSystemFields: studio.allSystemFields,
    currentForm: studio.currentForm,
    currentFormFieldsByKey: studio.currentFormFieldsByKey,
    currentUser: studio.currentUser,
  };
  t.after(() => {
    Object.assign(studio, prevState);
  });

  studio.currentUser = { permissions: { superadmin: true, canManageStudio: true } };
  studio.allSystemFields = [{ key: 'first_name', label: 'Jméno', type: 'text', group: 'personal', required: true }];
  studio.availableForms = [
    { id: 1, slug: 'edition-a', title: 'Ročník A', sheet_tab: 'A', is_active: 1, is_current_edition: false, fieldsConfig: {} },
    { id: 2, slug: 'edition-b', title: 'Ročník B', sheet_tab: 'B', is_active: 1, is_current_edition: true, fieldsConfig: {} },
  ];
  studio.currentForm = studio.availableForms[0];

  const shell = await import('../public/js/form/studio-shell.js');
  const portal = await import('../public/js/form/lecturer-portal-studio.js');
  const catalogSrc = await import('../public/js/form/catalog-source.js');

  await t.test('pomalá odpověď z ročníku A po přepnutí na B nepřepíše pole ani tabulku', async () => {
    const defA = deferred();
    const defB = deferred();
    globalThis.fetch = (url) => {
      const u = String(url);
      if (u.includes('/api/forms/edition-a/rooms')) return Promise.resolve({ ok: true, json: async () => ({ houses: [] }) });
      if (u.includes('/api/forms/edition-b/rooms')) return Promise.resolve({ ok: true, json: async () => ({ houses: [] }) });
      if (u.includes('/api/forms/edition-a')) return defA.promise;
      if (u.includes('/api/forms/edition-b')) return defB.promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    };

    const pA = shell.onSelectPublicForm('edition-a');
    const pB = shell.onSelectPublicForm('edition-b');

    defB.resolve({ ok: true, json: async () => ({ fields: [{ key: 'first_name', label: 'Jméno', options: ['B'] }] }) });
    await pB;
    assert.deepEqual(studio.currentFormFieldsByKey.first_name?.options, ['B']);

    defA.resolve({ ok: true, json: async () => ({ fields: [{ key: 'first_name', label: 'Jméno', options: ['A'] }] }) });
    await pA;
    assert.deepEqual(studio.currentFormFieldsByKey.first_name?.options, ['B'], 'zastaralá odpověď z ročníku A nesmí přepsat B');
  });

  await t.test('chyba načtení schématu portálu ponechá aktivní tlačítko Účastnický formulář', async () => {
    portal.hideLecturerPortalEditor();
    const formBtn = elements.get('studioModeFormBtn');
    const portalBtn = elements.get('studioModePortalBtn');
    formBtn.classList.add('active');
    formBtn.setAttribute('aria-pressed', 'true');
    portalBtn.classList.remove('active');
    portalBtn.setAttribute('aria-pressed', 'false');

    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/admin/lecturer-portal/schema')) {
        return { ok: false, status: 500, json: async () => ({ error: 'Boom' }) };
      }
      return { ok: true, json: async () => ({}) };
    };

    studio.currentForm = studio.availableForms[1];
    await shell.onSelectStudioMode('portal');
    assert.equal(portal.isLecturerPortalActive(), false);
    assert.equal(formBtn.classList.contains('active'), true, 'formBtn musí zůstat aktivní při chybě');
    assert.equal(formBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(portalBtn.classList.contains('active'), false, 'portalBtn nesmí být aktivní při chybě');
    assert.equal(portalBtn.getAttribute('aria-pressed'), 'false');
  });

  await t.test('pomalá odpověď portálu po návratu na formulář nepřepne zpět do portálu', async () => {
    portal.hideLecturerPortalEditor();
    const defSchema = deferred();
    globalThis.fetch = (url) => {
      const u = String(url);
      if (u.includes('/api/admin/lecturer-portal/schema')) return defSchema.promise;
      if (u.includes('/api/forms/')) return Promise.resolve({ ok: true, json: async () => ({ fields: [] }) });
      return Promise.resolve({ ok: true, json: async () => ({ houses: [] }) });
    };

    const pPortal = shell.onSelectStudioMode('portal');
    await shell.onSelectStudioMode('form');
    defSchema.resolve({
      ok: true,
      json: async () => ({ fields: [{ entity: 'lecturer', key: 'name', type: 'text', order: 1, visible: true, required: true, label: { cs: 'Jméno', en: 'Name' } }], isOpen: true }),
    });
    await pPortal;

    assert.equal(portal.isLecturerPortalActive(), false, 'pomalý portál nesmí přepsat režim formuláře');
    assert.equal(elements.get('studioModeFormBtn').classList.contains('active'), true);
    assert.equal(elements.get('studioModePortalBtn').classList.contains('active'), false);
  });

  await t.test('pomalá odpověď schématu portálu ročníku A nepřepíše ročník B', async () => {
    portal.hideLecturerPortalEditor();
    const defA = deferred();
    const defB = deferred();
    globalThis.fetch = (url) => {
      const u = String(url);
      if (u.includes('formId=1')) return defA.promise;
      if (u.includes('formId=2')) return defB.promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    };

    studio.currentForm = studio.availableForms[0];
    const pA = portal.showLecturerPortalEditor();
    studio.currentForm = studio.availableForms[1];
    const pB = portal.showLecturerPortalEditor();

    defB.resolve({
      ok: true,
      json: async () => ({ fields: [{ entity: 'lecturer', key: 'name', type: 'text', order: 1, visible: true, required: true, label: { cs: 'PORTAL_B', en: 'B' } }], isOpen: true }),
    });
    assert.equal(await pB, true);
    assert.ok(elements.get('portalLecturerTbody').innerHTML.includes('PORTAL_B'));

    defA.resolve({
      ok: true,
      json: async () => ({ fields: [{ entity: 'lecturer', key: 'name', type: 'text', order: 1, visible: true, required: true, label: { cs: 'PORTAL_A', en: 'A' } }], isOpen: true }),
    });
    assert.equal(await pA, false);
    assert.ok(elements.get('portalLecturerTbody').innerHTML.includes('PORTAL_B'));
    assert.equal(elements.get('portalLecturerTbody').innerHTML.includes('PORTAL_A'), false);
  });

  await t.test('catalog-source loadCatalogPreview zahodí zastaralou odpověď a kontroluje res.ok', async () => {
    const def1 = deferred();
    const def2 = deferred();
    let calls = 0;
    globalThis.fetch = () => (++calls === 1 ? def1.promise : def2.promise);

    elements.get('editFieldType').value = 'select';
    catalogSrc.setupCatalogSource(
      { key: 'diet', type: 'select', catalogSource: { catalog: 'diets', column: 'name' }, optionsFromCatalog: true, options: ['Old'] },
      {},
      { formId: 2, formSlug: 'edition-b' },
    );
    catalogSrc.setupCatalogSource(
      { key: 'tshirt_size', type: 'select', catalogSource: { catalog: 'tshirts', column: 'name' }, optionsFromCatalog: true, options: ['M'] },
      {},
      { formId: 2, formSlug: 'edition-b' },
    );

    def2.resolve({
      ok: true,
      json: async () => ({ allFields: [{ key: 'tshirt_size', optionsMeta: [{ value: 'XL_B', label: 'XL_B' }] }] }),
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(elements.get('editFieldCatalogPreview').innerHTML.includes('XL_B'));

    def1.resolve({
      ok: true,
      json: async () => ({ allFields: [{ key: 'diet', optionsMeta: [{ value: 'DIET_A', label: 'DIET_A' }] }] }),
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(elements.get('editFieldCatalogPreview').innerHTML.includes('DIET_A'), false);

    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'fail' }) });
    catalogSrc.setupCatalogSource(
      { key: 'diet_err', type: 'select', catalogSource: { catalog: 'diets', column: 'name' }, optionsFromCatalog: true, options: ['Old'] },
      {},
      { formId: 2, formSlug: 'edition-b' },
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(elements.get('editFieldCatalogPreview').textContent, 'Náhled se nepodařilo načíst.');
  });

  await t.test('catalog-source resolveFormId nesmí spadnout na pevné formId=1', async () => {
    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      return { ok: true, json: async () => [] };
    };
    catalogSrc.setCatalogSourceFormId(null);
    catalogSrc.clearCatalogSourceCache();
    studio.currentForm = { id: 2, slug: 'edition-b', title: 'B' };
    await catalogSrc.loadUsableCatalogs();
    assert.ok(requestedUrls.some((u) => u.includes('formId=2')), `očekáváno formId=2, dostáno: ${requestedUrls.join(', ')}`);
    assert.equal(requestedUrls.some((u) => u.includes('formId=1')), false);

    requestedUrls.length = 0;
    catalogSrc.clearCatalogSourceCache();
    studio.currentForm = null;
    studio.availableForms = [{ id: 3, slug: 'ed-3', is_current_edition: true }];
    await catalogSrc.loadUsableCatalogs();
    assert.ok(requestedUrls.some((u) => u.includes('formId=3')), `očekáváno formId=3, dostáno: ${requestedUrls.join(', ')}`);
    assert.equal(requestedUrls.some((u) => u.includes('formId=1')), false);

    requestedUrls.length = 0;
    catalogSrc.clearCatalogSourceCache();
    studio.availableForms = [];
    await catalogSrc.loadUsableCatalogs();
    assert.equal(requestedUrls.some((u) => u.includes('formId=1')), false, 'nesmí použít pevný fallback formId=1');
  });
});
