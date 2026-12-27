// #431: dialog Oprávnění uživatele nesmí při uložení tiše přidat ani odebrat žádné právo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../src/db.js';
import { COLUMNS, COLUMN_KEYS } from '../src/fields.js';
import { ROOT_OWNER_EMAIL } from '../src/auth.js';
import { adminState } from '../public/js/admin/core/index.js';
import { loadUsers, openUserPermModal, saveUserPermChanges, onModulePermToggle } from '../public/js/admin/windows/users.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const realFetch = globalThis.fetch;
const FLAG_COLUMNS = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name).filter((n) => /^(can|access)_/.test(n));
const camel = (name) => name.replace(/_(\w)/g, (_m, ch) => ch.toUpperCase());
const CHECKBOX_BY_FLAG = {
  access_admin: 'permAccessAdmin', access_kiosk: 'permAccessKiosk', access_databases: 'permAccessDatabases', access_studio: 'permAccessStudio',
  can_edit_kiosk: 'permCanEditKiosk', can_manage_databases: 'permCanManageDatabases', can_manage_studio: 'permCanManageStudio',
};
const checkboxId = (flag) => CHECKBOX_BY_FLAG[flag] || `permUser${camel(`_${flag}`)}`;
const getUser = (id) => ({ ...db.prepare('SELECT * FROM users WHERE id = ?').get(id) });

/** Minimal DOM of the dialog, built from the real markup in admin.html. */
function buildDom() {
  const html = fs.readFileSync('public/admin.html', 'utf8');
  const modal = html.slice(html.indexOf('id="userPermModalBackdrop"'), html.indexOf('MODAL: NOVÝ FORMULÁŘ A DATABÁZE'));
  const elements = new Map();
  const make = (id) => {
    const el = {
      id, value: '', checked: false, disabled: false, textContent: '', innerHTML: '', style: {}, dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      querySelector: () => null, querySelectorAll: () => [], appendChild() {}, addEventListener() {}, removeEventListener() {}, focus() {},
    };
    elements.set(id, el);
    return el;
  };
  for (const [, id] of modal.matchAll(/ id="([^"]+)"/g)) make(id);
  for (const id of ['userPermModalBackdrop', 'usersTableBody', 'winActionToast']) make(id);
  let columnChecks = [];
  const grid = elements.get('permUserColsGrid');
  Object.defineProperty(grid, 'innerHTML', {
    set(value) {
      columnChecks = [...value.matchAll(/value="([^"]*)" (checked)?/g)].map((m) => ({ value: m[1], checked: Boolean(m[2]), disabled: false }));
    },
  });
  const idsInBox = (boxId) => {
    const start = modal.indexOf(`id="${boxId}"`);
    return start < 0 ? [] : [...modal.slice(start, modal.indexOf('</fieldset>', start)).matchAll(/<input[^>]* id="([^"]+)"/g)].map((m) => m[1]);
  };
  for (const [id, el] of elements) {
    if (id.endsWith('DetailsBox')) {
      el.querySelectorAll = () => [...idsInBox(id).map((x) => elements.get(x)), ...(id === 'permAdminDetailsBox' ? columnChecks : [])];
    }
  }
  return {
    el: (id) => elements.get(id),
    column: (key) => columnChecks.find((c) => c.value === key),
    toast: () => elements.get('winActionToast').innerHTML,
    isOpen: () => elements.get('userPermModalBackdrop').style.display === 'flex',
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: (sel) => (sel.startsWith('.user-perm-col-check') ? columnChecks.filter((c) => !sel.includes(':checked') || c.checked) : []),
      createElement: () => make('tmp'), addEventListener() {}, body: { appendChild() {}, classList: { add() {}, remove() {}, toggle() {} } },
    },
  };
}

async function devLogin(email) {
  const res = await realFetch(`${BASE}/auth/dev/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

/** Opens the real dialog module over the test server; `t` cleans up. */
async function setup(t) {
  const prev = { document: globalThis.document, user: adminState.currentUser, columns: adminState.allMetaColumns };
  const ids = [];
  const prefix = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const addUser = (label, fields = {}) => {
    const row = {
      email: `${prefix}-${label}@test.local`, name: label, role: 'admin', status: 'active', columns: '["first_name","last_name","email"]',
      is_test: 1, created_at: '2026-01-01 00:00:00', ...fields,
    };
    const keys = Object.keys(row);
    ids.push(Number(db.prepare(`INSERT INTO users (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row)).lastInsertRowid));
    return ids.at(-1);
  };
  const dom = buildDom();
  const state = { cookie: '', requests: [], intercept: null };
  globalThis.document = dom.document;
  globalThis.fetch = async (url, options = {}) => {
    if (!String(url).includes('/api/admin/users')) return new Response('{}');
    const method = options.method || 'GET';
    if (method !== 'GET') state.requests.push({ method, url: String(url).split('?')[0], body: options.body && JSON.parse(options.body) });
    const faked = await state.intercept?.(method);
    if (faked) return faked;
    return realFetch(`${BASE}${url}`, { ...options, headers: { ...options.headers, Cookie: state.cookie } });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
    globalThis.document = prev.document;
    adminState.currentUser = prev.user;
    adminState.allMetaColumns = prev.columns;
    adminState.userPermEdit = null;
    for (const id of ids) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  });
  adminState.allMetaColumns = COLUMNS.map((c) => ({ key: c.key, label: c.label, sensitive: c.sensitive }));
  const actAs = async (email, extra = {}) => {
    state.cookie = await devLogin(email);
    adminState.currentUser = { email, permissions: { superadmin: true }, ...extra };
  };
  await actAs('superadmin@test.local');
  const click = (id, checked) => {
    assert.equal(dom.el(id).disabled, false, `${id} je zamčené`);
    dom.el(id).checked = checked;
    onModulePermToggle();
  };
  const setRole = (role) => { dom.el('permUserRole').value = role; onModulePermToggle(); };
  const patchAs = (id, body) => realFetch(`${BASE}/api/admin/users/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: state.cookie }, body: JSON.stringify(body),
  });
  return { dom, state, addUser, actAs, click, setRole, patchAs };
}

test('#431: otevření a uložení beze změny nechá uložený řádek přesně tak, jak byl', async (t) => {
  const { dom, state, addUser } = await setup(t);
  const none = Object.fromEntries(FLAG_COLUMNS.map((f) => [f, 0]));
  const all = Object.fromEntries(FLAG_COLUMNS.map((f) => [f, 1]));
  const variants = [none, all, {}];
  for (const flag of FLAG_COLUMNS) variants.push({ ...none, [flag]: 1 }, { ...all, [flag]: 0 });
  // Neznámý sloupec a jiné pořadí nesmí uložení změnit
  variants.push({ columns: '["email","deleted_question","first_name"]' }, { status: 'disabled' }, { status: 'pending' });
  for (const [i, fields] of variants.entries()) {
    const id = addUser(`same-${i}`, fields);
    const before = getUser(id);
    await openUserPermModal(id);
    assert.ok(dom.isOpen());
    await saveUserPermChanges();
    assert.equal(dom.isOpen(), false);
    assert.deepEqual(getUser(id), before, JSON.stringify(fields));
  }
  assert.deepEqual(state.requests, []);
});

test('#431: každé právo jde v dialogu zapnout i vypnout a jiné se tím nezmění', async (t) => {
  const { dom, addUser, click } = await setup(t);
  const parents = {
    access_admin: ['can_create', 'can_edit', 'can_delete', 'can_export', 'can_stats', 'can_email', 'can_live_mail', 'can_payments', 'can_print'],
    access_kiosk: ['can_edit_kiosk'], access_databases: ['can_manage_databases'], access_studio: ['can_manage_studio'],
  };
  const modulesOn = Object.fromEntries(FLAG_COLUMNS.map((f) => [f, f.startsWith('access_') ? 1 : 0]));
  for (const flag of FLAG_COLUMNS) {
    assert.ok(dom.el(checkboxId(flag)), `dialog nemá zaškrtávátko pro ${flag}`);
    const start = flag.startsWith('access_') ? { ...modulesOn, [flag]: 0 } : modulesOn;
    const id = addUser(`one-${flag}`, start);
    const before = getUser(id);
    const implied = flag === 'can_service' ? { can_sync: 1, can_backups: 1, can_audit: 1 } : {};
    await openUserPermModal(id);
    click(checkboxId(flag), true);
    await saveUserPermChanges();
    assert.deepEqual(getUser(id), { ...before, ...implied, [flag]: 1 }, `${flag} zapnout`);
    await openUserPermModal(id);
    click(checkboxId(flag), false);
    await saveUserPermChanges();
    assert.deepEqual(getUser(id), before, `${flag} vypnout`);
  }
  // Vypnutý modul vypne i práva uvnitř
  for (const [module, children] of Object.entries(parents)) {
    const all = Object.fromEntries(FLAG_COLUMNS.map((f) => [f, 1]));
    const id = addUser(`off-${module}`, all);
    const before = getUser(id);
    await openUserPermModal(id);
    click(checkboxId(module), false);
    await saveUserPermChanges();
    assert.deepEqual(getUser(id), { ...before, [module]: 0, ...Object.fromEntries(children.map((c) => [c, 0])) });
  }
});

test('#431: samostatné Zálohy přežijí uložení i překliknutí Servisu, vypnutý Servis nenechá skrytá práva', async (t) => {
  const { dom, addUser, click } = await setup(t);
  const trio = ['permUserCanSync', 'permUserCanBackups', 'permUserCanAudit'];
  const values = () => trio.map((id) => dom.el(id).checked);
  const id = addUser('backups', { can_backups: 1 });
  await openUserPermModal(id);
  assert.deepEqual(values(), [false, true, false]);
  click('permUserCanService', true);
  assert.deepEqual(values(), [true, true, true]);
  assert.ok(trio.every((x) => dom.el(x).disabled));
  click('permUserCanService', false);
  assert.deepEqual(values(), [false, true, false]);
  click('permUserCanDelete', true);
  await saveUserPermChanges();
  let row = getUser(id);
  assert.deepEqual([row.can_delete, row.can_service, row.can_sync, row.can_backups, row.can_audit], [1, 0, 0, 1, 0]);

  const service = addUser('service', { can_service: 1, can_sync: 0, can_backups: 1, can_audit: 1 });
  await openUserPermModal(service);
  assert.deepEqual(values(), [true, true, true]);
  click('permUserCanService', false);
  assert.deepEqual(values(), [false, false, false]);
  click('permUserCanBackups', true);
  await saveUserPermChanges();
  row = getUser(service);
  assert.deepEqual([row.can_service, row.can_sync, row.can_backups, row.can_audit], [0, 0, 1, 0]);
});

test('#431: sloupce – změní se jen přepnuté, neznámý zůstane, neznámé klíče server odmítne', async (t) => {
  const { dom, addUser, patchAs } = await setup(t);
  const id = addUser('cols', { columns: '["email","deleted_question","first_name"]' });
  await openUserPermModal(id);
  dom.column('email').checked = false;
  dom.column('birth_date').checked = true;
  await saveUserPermChanges();
  assert.equal(getUser(id).columns, '["deleted_question","first_name","birth_date"]');

  const before = getUser(id);
  for (const body of [{ canFly: true }, { columns: ['email', 'nope'] }, { addColumns: ['nope'] }]) {
    const res = await patchAs(id, body);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Neznám/);
  }
  assert.deepEqual(getUser(id), before);
  assert.equal((await patchAs(id, { columns: ['email'] })).status, 200);
  assert.equal(getUser(id).columns, '["email","deleted_question"]');
  // Nezměněný canService nesmí přepsat samostatná práva
  const backups = addUser('api-backups', { can_backups: 1 });
  assert.equal((await patchAs(backups, { canService: false })).status, 200);
  assert.equal(getUser(backups).can_backups, 1);
});

test('#431: přepnutí role admin → superadmin → admin vrátí původní zaškrtnutí, povýšení nepřepíše uložená práva', async (t) => {
  const { dom, state, addUser, actAs, setRole, click } = await setup(t);
  const ids = FLAG_COLUMNS.map(checkboxId);
  const snapshot = () => [...ids.map((id) => dom.el(id).checked), ...COLUMN_KEYS.map((k) => dom.column(k).checked)];
  const id = addUser('role', { can_edit: 1, can_backups: 1, access_studio: 0, can_catalogs: 0 });
  await openUserPermModal(id);
  const original = snapshot();
  setRole('superadmin');
  assert.ok(snapshot().every(Boolean));
  assert.ok(ids.every((x) => dom.el(x).disabled));
  setRole('admin');
  assert.deepEqual(snapshot(), original);
  assert.equal(dom.el('permUserCanCatalogs').disabled, false);
  await saveUserPermChanges();
  assert.deepEqual(state.requests, []);

  const rootBefore = db.prepare('SELECT id FROM users WHERE email = ?').get(ROOT_OWNER_EMAIL);
  if (!rootBefore) addUser('root', { email: ROOT_OWNER_EMAIL, role: 'superadmin' });
  await actAs(ROOT_OWNER_EMAIL, { isRootOwner: true });
  const before = getUser(id);
  await openUserPermModal(id);
  setRole('superadmin');
  await saveUserPermChanges();
  assert.deepEqual(getUser(id), { ...before, role: 'superadmin' });
  await openUserPermModal(id);
  assert.ok(snapshot().every(Boolean));
  setRole('admin');
  assert.deepEqual(snapshot(), original);
  click('permUserCanDelete', true);
  await saveUserPermChanges();
  assert.deepEqual(getUser(id), { ...before, can_delete: 1 });
});

test('#431: vlastní účet je v dialogu jen ke čtení', async (t) => {
  const { dom, state, addUser, actAs } = await setup(t);
  const id = addUser('self', { can_service: 1 });
  await actAs(getUser(id).email, { id, permissions: { canService: true } });
  await openUserPermModal(id);
  for (const x of ['permUserRole', 'permUserStatus', 'permUserSaveBtn', ...FLAG_COLUMNS.map(checkboxId)]) assert.equal(dom.el(x).disabled, true, x);
  assert.ok(COLUMN_KEYS.every((k) => dom.column(k).disabled));
  await saveUserPermChanges();
  assert.deepEqual(state.requests, []);
  await openUserPermModal(addUser('other'));
  for (const x of ['permUserRole', 'permUserStatus', 'permUserSaveBtn', 'permUserCanDelete']) assert.equal(dom.el(x).disabled, false, x);
});

test('#431: dva správci najednou – uložení nevrátí změnu toho druhého', async (t) => {
  const { dom, addUser, click, patchAs } = await setup(t);
  const id = addUser('race', { can_payments: 1, can_backups: 1, can_export: 1 });
  await openUserPermModal(id);
  assert.equal((await patchAs(id, { canPayments: false, canBackups: false, canDelete: true, status: 'disabled', columns: ['first_name', 'last_name', 'birth_date'] })).status, 200);
  click('permUserCanEdit', false);
  dom.column('last_name').checked = false;
  dom.column('city').checked = true;
  await saveUserPermChanges();
  const row = getUser(id);
  assert.deepEqual([row.can_payments, row.can_backups, row.can_delete, row.can_edit, row.status], [0, 0, 1, 0, 'disabled']);
  assert.equal(row.columns, '["first_name","birth_date","city"]');

  // Žádost mezitím vyřídil někdo jiný
  const pending = addUser('pending', { status: 'pending', columns: '[]' });
  await openUserPermModal(pending, true);
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(pending);
  await saveUserPermChanges();
  assert.equal(getUser(pending).status, 'disabled');
  assert.ok(dom.isOpen());
  assert.match(dom.toast(), /čeká na schválení/);
  const approved = addUser('approved', { can_edit: 0, columns: '["email"]' });
  const before = getUser(approved);
  await openUserPermModal(approved, true);
  await saveUserPermChanges();
  assert.deepEqual(getUser(approved), before);
});

test('#431: schválení uloží přesně to, co dialog ukazuje', async (t) => {
  const { state, addUser, click } = await setup(t);
  const id = addUser('approve', { status: 'pending', columns: '[]' });
  await openUserPermModal(id, true);
  click('permUserCanAudit', true);
  await saveUserPermChanges();
  assert.equal(state.requests[0].method, 'POST');
  const row = getUser(id);
  assert.equal(row.status, 'active');
  const on = FLAG_COLUMNS.filter((f) => row[f]).sort();
  assert.deepEqual(on, ['access_admin', 'access_databases', 'access_kiosk', 'access_studio', 'can_audit', 'can_create', 'can_edit', 'can_edit_kiosk',
    'can_email', 'can_export', 'can_live_mail', 'can_payments', 'can_stats']);
  assert.deepEqual(JSON.parse(row.columns), COLUMNS.filter((c) => !c.sensitive).map((c) => c.key));
});

test('#431: chyby serveru i sítě ukážou hlášku a dialog se zadanými hodnotami zůstane, dvojklik uloží jednou', async (t) => {
  const { dom, state, addUser, click } = await setup(t);
  const id = addUser('errors');
  const before = getUser(id);
  const json = (status, body) => new Response(JSON.stringify(body), { status });
  const failures = [
    [() => json(400, { error: 'Chyba 400' }), /Chyba 400/],
    [() => json(403, { error: 'Bez práva' }), /Bez práva/],
    [() => new Response('<h1>500</h1>', { status: 500 }), /Oprávnění se nepodařilo uložit/],
    [() => { throw new TypeError('Failed to fetch'); }, /Server není dostupný/],
  ];
  await openUserPermModal(id);
  click('permUserCanDelete', true);
  dom.column('city').checked = true;
  for (const [reply, message] of failures) {
    state.intercept = (method) => (method === 'PATCH' ? reply() : null);
    await saveUserPermChanges();
    assert.match(dom.toast(), message);
    assert.ok(dom.isOpen());
    assert.equal(dom.el('permUserCanDelete').checked, true);
    assert.equal(dom.column('city').checked, true);
    assert.equal(dom.el('permUserSaveBtn').disabled, false);
  }
  assert.deepEqual(getUser(id), before);
  state.intercept = null;
  state.requests.length = 0;
  const saving = saveUserPermChanges();
  assert.equal(dom.el('permUserSaveBtn').disabled, true);
  await Promise.all([saving, saveUserPermChanges()]);
  assert.equal(state.requests.length, 1);
  assert.equal(getUser(id).can_delete, 1);
  assert.equal(dom.isOpen(), false);

  for (const [reply, message] of [[failures[1][0], /Bez práva/], [failures[2][0], /Nepodařilo se načíst uživatele/], [failures[3][0], /Server není dostupný/]]) {
    state.intercept = reply;
    await openUserPermModal(id);
    assert.equal(dom.isOpen(), false);
    assert.match(dom.toast(), message);
    dom.el('winActionToast').innerHTML = '';
    await loadUsers();
    assert.match(dom.toast(), message);
  }
});

test('#431: řádek uživatele ukáže samostatná práva a tlačítka se nespouští dvakrát', async (t) => {
  const { dom, addUser } = await setup(t);
  const id = addUser('badge', { can_backups: 1, can_export: 0, can_edit: 0, can_create: 0 });
  await loadUsers();
  const row = dom.el('usersTableBody').innerHTML.split('<tr').find((x) => x.includes(`data-user-id="${id}"`));
  assert.match(row, /💾 Zálohy/);
  assert.doesNotMatch(row, /Pouze čtení|📜 Audit|onclick=/);
  assert.match(row, /data-action="edit-perm"/);
});
