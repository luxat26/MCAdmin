import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminState } from '../public/js/admin/core/index.js';
import {
  selectCatalog, selectCatalogRow, editSelectedCatalogRow, onCatalogsFormChange, onCatalogSearchInput, onCatalogArchivedToggle
} from '../public/js/admin/windows/catalogs.js';
import { closeCatalogDialog, deleteOrArchiveCatalogRow } from '../public/js/admin/windows/catalog-dialogs.js';
import { formatOccupancyCell } from '../public/js/admin/windows/catalog-occupancy.js';
import { openWorkshopPlanner, toggleWorkshopPlanCell, saveWorkshopPlanner, discardWorkshopPlanner } from '../public/js/admin/windows/workshop-planner.js';
import {
  autoGenerateSlug, openCreateFormModal, copyAdminParticipantLink, openImportEditionBox, submitRenameForm, submitImportEdition, deleteAdminForm
} from '../public/js/admin/windows/forms-manager.js';
import { renderEmailPreview } from '../public/js/admin/windows/email.js';
import { createForm, updateForm, getForm, deleteForm } from '../src/db.js';

const column = { key: 'name', label: 'Název', type: 'text', required: true };
const table = (id, slug, name) => ({ id, slug, name, isSystem: false, columns: [column], rows: [{ id: id * 10, data: { name: `Řádek ${name}` } }, { id: id * 10 + 1, data: { name: 'Stará' }, archived: true }] });
const T1 = table(1, 'custom_a', 'Áčko');
const T2 = table(2, 'custom_b', 'Béčko');
const T3 = table(3, 'custom_c', 'Céčko');
const listOf = (tables) => tables.map(({ id, slug, name }) => ({ id, slug, name, group: 'custom', activeRows: 1 }));

/** Minimal DOM and a fetch answered by `respond(url, opts)`; a returned promise holds the answer back. */
function setup(t, respond) {
  const realFetch = globalThis.fetch;
  const realWindow = globalThis.window;
  const elements = new Map();
  const make = () => ({
    value: '', textContent: '', innerHTML: '', checked: false, disabled: false, dataset: {}, style: {}, children: [],
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {}, appendChild(child) { this.children.push(child); }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], focus() {}, remove() {}
  });
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, make());
    return elements.get(id);
  };
  const parts = [make(), make()];
  const archivedBox = make();
  globalThis.document = {
    body: make(), createElement: make, getElementById: el,
    querySelector: (sel) => (sel === '#catalogArchivedToggle input' ? archivedBox : null),
    querySelectorAll: (sel) => (sel === 'input[name="importEditionPart"]' ? parts : sel === 'input[name="importEditionPart"]:checked' ? parts.filter((p) => p.checked) : [])
  };
  globalThis.window = { location: { origin: 'https://mc.test' } };
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET' });
    const answer = await respond(String(url), opts);
    if (answer?.html) return { ok: false, status: answer.status, headers: { get: () => null }, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => answer ?? {} };
  };
  Object.assign(adminState, {
    currentUser: { status: 'active', permissions: { superadmin: true, canCatalogs: true, canManageDatabases: true, columns: [] } },
    currentFormId: 1, currentEditionFormId: 1, adminForms: [{ id: 1, title: 'A', slug: 'a' }, { id: 2, title: 'B', slug: 'b' }],
    selectedRegistrationIds: new Set(), currentRegistrations: []
  });
  t.after(() => {
    globalThis.fetch = realFetch;
    globalThis.window = realWindow;
    delete globalThis.document;
  });
  const toasts = () => el('actionToastContainer');
  return { el, calls, parts, archivedBox, toasts };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

function catalogsApi(url) {
  if (url.includes('/api/admin/catalogs?')) return listOf(url.includes('formId=2') ? [T3] : [T1, T2]);
  const detail = [T1, T2, T3].find((x) => url.includes(`/catalogs/${x.id}?`));
  if (detail) return detail;
  return url.endsWith('/usage') ? [] : {};
}

test('#412: pozdní odpověď předchozího ročníku nepřepíše nový ročník a přepnutí smaže hledání i archivované', async (t) => {
  const slow = gate();
  let hold = true;
  const env = setup(t, async (url) => {
    if (hold && url.includes('/catalogs?formId=1')) { await slow.promise; return listOf([T1, T2]); }
    return catalogsApi(url);
  });
  adminState.currentFormId = 2;
  const first = onCatalogsFormChange(1);
  await tick();
  onCatalogSearchInput('něco');
  onCatalogArchivedToggle(true);
  env.el('catalogSearchInput').value = 'něco';
  env.archivedBox.checked = true;
  await onCatalogsFormChange(2);
  assert.match(env.el('catalogsGrid').innerHTML, /Řádek Céčko/);
  assert.doesNotMatch(env.el('catalogsGrid').innerHTML, /Stará/, 'archivované jsou po přepnutí skryté');
  assert.equal(env.el('catalogSearchInput').value, '');
  assert.equal(env.archivedBox.checked, false);
  slow.open();
  await first;
  assert.match(env.el('catalogsGrid').innerHTML, /Řádek Céčko/, 'pozdní odpověď ročníku 1 se zahodí');
  hold = false;
  await onCatalogsFormChange(1);
});

test('#412: pozdní použití záznamu neotevře editor po zavření dialogu nebo přepnutí tabulky', async (t) => {
  let usage = gate();
  const env = setup(t, async (url) => {
    if (url.endsWith('/usage')) { await usage.promise; return []; }
    return catalogsApi(url);
  });
  adminState.currentFormId = 2;
  await onCatalogsFormChange(1);
  await selectCatalog(T1.id);
  selectCatalogRow(10);
  env.el('catalogDialogTitle').textContent = '';
  editSelectedCatalogRow();
  await selectCatalog(T2.id);
  usage.open();
  await tick();
  assert.equal(env.el('catalogDialogTitle').textContent, '', 'mezitím přepnutá tabulka');

  usage = gate();
  selectCatalogRow(20);
  editSelectedCatalogRow();
  closeCatalogDialog();
  usage.open();
  await tick();
  assert.equal(env.el('catalogDialogTitle').textContent, '', 'mezitím zavřený dialog');

  selectCatalogRow(20);
  editSelectedCatalogRow();
  await tick();
  assert.notEqual(env.el('catalogDialogTitle').textContent, '');
});

test('#412: obnovení vrací úspěch jen když se povedlo, jinak dialog zůstane otevřený', async (t) => {
  let fail = true;
  setup(t, async (url, opts) => {
    if (opts.method === 'PATCH' || opts.method === 'PUT' || opts.method === 'POST') return fail ? { html: true, status: 500 } : {};
    return catalogsApi(url);
  });
  adminState.currentFormId = 2;
  await onCatalogsFormChange(1);
  await selectCatalog(T1.id);
  assert.equal(Boolean(await deleteOrArchiveCatalogRow({ catalogId: 1, rowId: 11 })), false);
  fail = false;
  assert.equal(await deleteOrArchiveCatalogRow({ catalogId: 1, rowId: 11 }), true);
});

test('#412: nečíselná kapacita neukáže NaN', () => {
  assert.doesNotMatch(JSON.stringify(formatOccupancyCell(3, 'abc')), /NaN/);
});

const PLAN = { blocks: [{ id: 1, name: 'Blok 1', day: 'Pátek' }, { id: 2, name: 'Blok 2', day: 'Pátek' }], workshops: [{ id: 200, name: 'WS', lecturerIds: [] }], lecturers: [], terms: [], roomCount: 0 };
const cellIsAdded = (html) => /is-added/.test(html);

test('#413: koncept rozvrhu patří ročníku, buňky jsou při ukládání zamčené a uloží se správný ročník', async (t) => {
  const saving = gate();
  const env = setup(t, async (url, opts) => {
    if (opts.method === 'POST') { await saving.promise; return { added: 1 }; }
    return PLAN;
  });
  const grid = () => env.el('wsPlanContent').innerHTML;
  await openWorkshopPlanner({ formId: 1 });
  toggleWorkshopPlanCell(200, 1);
  assert.ok(cellIsAdded(grid()));
  await openWorkshopPlanner({ formId: 2 });
  assert.ok(!cellIsAdded(grid()), 'jiný ročník koncept nepřevezme');
  await openWorkshopPlanner({ formId: 1 });
  assert.ok(cellIsAdded(grid()), 'návrat na ročník koncept vrátí');

  const save = saveWorkshopPlanner();
  assert.match(grid(), /<button[^>]*disabled/);
  toggleWorkshopPlanCell(200, 2);
  await openWorkshopPlanner({ formId: 2 });
  saving.open();
  await save;
  assert.deepEqual(env.calls.filter((c) => c.method === 'POST').map((c) => /formId=(\d+)/.exec(c.url)[1]), ['1']);
  assert.doesNotMatch(grid(), /<button[^>]*disabled/, 'po uložení jdou buňky znovu upravit');
  await openWorkshopPlanner({ formId: 1 });
  assert.ok(!cellIsAdded(grid()), 'uložený koncept se už nevrátí');
  discardWorkshopPlanner();
});

test('#413: odhlášení zavře Tiskové centrum i Rozvrh', () => {
  const src = fs.readFileSync('public/js/admin/windows/auth-session.js', 'utf8');
  assert.match(src, /window\.closePrintCenter\?\.\(\);\s*window\.closeWorkshopPlanner\?\.\(\);/);
});

test('#414: URL kód a list následují název, dokud je uživatel nepřepíše', (t) => {
  const env = setup(t, async () => ({}));
  openCreateFormModal();
  for (const title of ['L', 'Letní', 'Letní kemp 2027 s hodně dlouhým názvem']) autoGenerateSlug(title);
  assert.equal(env.el('newFormSlug').value, 'letni-kemp-2027-s-hodne-dlouhym-nazvem');
  assert.equal(env.el('newFormSheetTab').value, 'Letní kemp 2027 s hodně dlouhým názvem'.slice(0, 30));
  env.el('newFormSlug').value = 'muj-kod';
  autoGenerateSlug('Zimní kemp');
  assert.equal(env.el('newFormSlug').value, 'muj-kod');
  assert.equal(env.el('newFormSheetTab').value, 'Zimní kemp');
  openCreateFormModal();
  autoGenerateSlug('Nový');
  assert.equal(env.el('newFormSlug').value, 'novy', 'nové otevření zase generuje');
});

test('#414: odkaz pro účastníky kóduje slug, převzetí začíná se všemi částmi a smazání ročníku ho zavře', async (t) => {
  const env = setup(t, async (url) => (url === '/api/admin/forms' ? adminState.adminForms : {}));
  let copied = '';
  // copy-link.js writes the link in a `copy` event handler.
  let onCopy = null;
  Object.assign(globalThis.document, {
    addEventListener: (type, fn) => { if (type === 'copy') onCopy = fn; },
    removeEventListener() {},
    execCommand: () => { onCopy?.({ clipboardData: { setData: (_type, text) => { copied += text; } }, preventDefault() {} }); return true; }
  });
  globalThis.confirm = () => true;
  t.after(() => { delete globalThis.confirm; });
  await copyAdminParticipantLink('a b/č');
  assert.match(copied, /\/f\/a%20b%2F%C4%8D/);
  env.parts[0].checked = false;
  openImportEditionBox(2);
  assert.ok(env.parts.every((p) => p.checked));
  assert.equal(env.el('importEditionBox').style.display, 'block');
  await deleteAdminForm(2);
  assert.equal(env.el('importEditionBox').style.display, 'none');
});

test('#414: updateForm odmítne URL kód bez použitelných znaků', () => {
  const id = createForm({ title: 'Test slug', slug: `test-slug-${Date.now()}` });
  try {
    const { slug } = getForm(id);
    assert.throws(() => updateForm(id, { slug: '!!!' }), /URL kód/);
    assert.equal(getForm(id).slug, slug);
    assert.equal(updateForm(id, { slug: '' }).slug, slug, 'prázdný = beze změny');
  } finally {
    deleteForm(id);
  }
});

test('#415: dvojklik na Uložit pošle jeden PATCH, HTML chyba je česky a převzetí bez zdroje se neodešle', async (t) => {
  const env = setup(t, async (url, opts) => (opts.method === 'PATCH' ? { html: true, status: 500 } : {}));
  const messages = [];
  const container = env.toasts();
  container.appendChild = (toast) => messages.push(toast.textContent || toast.innerHTML);
  env.el('renameFormId').value = '1';
  for (const id of ['renameFormTitle', 'renameFormSlug', 'renameFormSheetTab']) env.el(id).value = 'x';
  await Promise.all([submitRenameForm(), submitRenameForm()]);
  assert.equal(env.calls.filter((c) => c.method === 'PATCH').length, 1);
  assert.equal(env.el('submitRenameFormBtn').disabled, false);
  env.parts[0].checked = true;
  await submitImportEdition();
  assert.equal(env.calls.filter((c) => c.url.includes('/import-from')).length, 0);
  const src = fs.readFileSync('public/js/admin/windows/forms-manager.js', 'utf8');
  assert.doesNotMatch(src, /[^i]fetch\('?`?\/api|await fetch\(/);
  assert.match(src, /failText\} \(HTTP \$\{res\.status\}\)/);
});

test('#421: náhled e-mailu je v iframe sandbox a HTML zprávy se do stránky nevloží', async (t) => {
  const env = setup(t, async () => ({ ok: true, preview: { subject: 's', html: '<body><img src=x onerror=alert(1)><script>alert(1)</script></body>', amount: 1 } }));
  await renderEmailPreview();
  const html = env.el('emailLivePreview').innerHTML;
  assert.match(html, /<iframe[^>]*sandbox=""[^>]*srcdoc="/);
  assert.doesNotMatch(html, /<img|<script/);
});
