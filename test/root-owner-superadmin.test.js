import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../src/db.js';
import { ROOT_OWNER_EMAIL, isRootOwner, permissions, publicUser } from '../src/auth.js';
import {
  ROOT_OWNER_EMAIL as CLIENT_ROOT_OWNER_EMAIL,
  isRootOwnerUser,
  applyRootOwnerBadge,
  formatDesktopUserRoleLabel,
  applyDesktopUserWindow,
} from '../public/js/admin/core/api.js';
import { adminState, updateAdminState } from '../public/js/admin/core/state.js';
import { openServiceWindow } from '../public/js/admin/windows/service-window.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie, 'Session cookie must exist');
  return cookie;
}

function createTempUser({ email, name, role = 'admin', status = 'active', canService = 0 }) {
  const r = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_service, access_admin, is_test, created_at)
    VALUES (?, ?, ?, ?, '["first_name","last_name","email"]', ?, 1, 1, datetime('now'))
  `).run(email.toLowerCase(), name, role, status, canService ? 1 : 0);
  return Number(r.lastInsertRowid);
}

test('Unit: ROOT_OWNER_EMAIL, isRootOwner, permissions & publicUser', () => {
  assert.equal(ROOT_OWNER_EMAIL, 'tomasekluksik@gmail.com');
  assert.equal(isRootOwner({ email: 'tomasekluksik@gmail.com' }), true);
  assert.equal(isRootOwner({ email: '  TomasekLuksik@gmail.com ' }), true);
  assert.equal(isRootOwner({ email: 'superadmin@test.local' }), false);
  assert.equal(isRootOwner(null), false);

  const rootPerm = permissions({ email: 'tomasekluksik@gmail.com', role: 'admin', status: 'active' });
  assert.equal(rootPerm.superadmin, true);
  assert.equal(rootPerm.isRootOwner, true);
  assert.equal(rootPerm.canService, true);

  const regularSuperPerm = permissions({ email: 'superadmin@test.local', role: 'superadmin', status: 'active' });
  assert.equal(regularSuperPerm.superadmin, true);
  assert.equal(regularSuperPerm.isRootOwner, false);

  const inactiveRootPerm = permissions({ email: 'tomasekluksik@gmail.com', role: 'superadmin', status: 'disabled' });
  assert.equal(inactiveRootPerm.isRootOwner, false);
  assert.equal(inactiveRootPerm.superadmin, false);

  const pubRoot = publicUser({ id: 999, email: 'tomasekluksik@gmail.com', name: 'Tomáš', role: 'admin', status: 'active', columns: '[]' });
  assert.equal(pubRoot.role, 'superadmin');
  assert.equal(pubRoot.isRootOwner, true);
  assert.equal(pubRoot.permissions.isRootOwner, true);

  assert.equal(CLIENT_ROOT_OWNER_EMAIL, ROOT_OWNER_EMAIL);
  assert.equal(isRootOwnerUser({ email: 'TomasekLuksik@gmail.com' }), true);
  assert.equal(isRootOwnerUser({ isRootOwner: true, email: 'x@test.local' }), true);
  assert.equal(isRootOwnerUser({ email: 'superadmin@test.local' }), false);

  const makeMockEl = () => {
    const classes = new Set();
    return {
      textContent: '',
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    };
  };
  const badgeEl = makeMockEl();
  applyRootOwnerBadge(badgeEl, { name: 'Tomáš', email: 'tomasekluksik@gmail.com', isRootOwner: true });
  assert.equal(badgeEl.textContent, '👑 Tomáš (tomasekluksik@gmail.com)');
  assert.equal(badgeEl.classList.contains('root-owner-frame'), true);

  applyRootOwnerBadge(badgeEl, { name: 'Pepík', email: 'pepik@test.local', isRootOwner: false });
  assert.equal(badgeEl.textContent, 'Pepík (pepik@test.local)');
  assert.equal(badgeEl.classList.contains('root-owner-frame'), false);
});

test('API: Root Owner (superadmin^2) ochrana a vzájemná izolace superadminů', async (t) => {
  const ts = Date.now();
  const createdIds = [];
  let rootId = null;
  let createdTempRoot = false;

  const existingRoot = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(ROOT_OWNER_EMAIL);
  if (existingRoot) {
    rootId = existingRoot.id;
  } else {
    rootId = createTempUser({ email: ROOT_OWNER_EMAIL, name: 'Tomáš Lukšík', role: 'superadmin', status: 'active', canService: 1 });
    createdTempRoot = true;
    createdIds.push(rootId);
  }

  const otherSuperId = createTempUser({ email: `other-super-${ts}@test.local`, name: 'Druhý Superadmin', role: 'superadmin', status: 'active', canService: 1 });
  const regularAdminId = createTempUser({ email: `reg-admin-${ts}@test.local`, name: 'Běžný Admin', role: 'admin', status: 'active', canService: 0 });
  const pendingUserId = createTempUser({ email: `pending-${ts}@test.local`, name: 'Čekající', role: 'admin', status: 'pending', canService: 0 });
  const svcAdminId = createTempUser({ email: `svc-admin-${ts}@test.local`, name: 'Servis Admin', role: 'admin', status: 'active', canService: 1 });
  createdIds.push(otherSuperId, regularAdminId, pendingUserId, svcAdminId);

  t.after(() => {
    for (const id of createdIds) {
      if (id === rootId && !createdTempRoot) continue;
      try { db.prepare('DELETE FROM users WHERE id = ?').run(id); } catch {}
    }
  });

  const rootCookie = await devLogin(ROOT_OWNER_EMAIL);
  const superCookie = await devLogin('superadmin@test.local');
  const svcCookie = await devLogin(`svc-admin-${ts}@test.local`);

  const headersWith = (cookie) => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    Cookie: cookie,
  });

  await t.test('Security: 401 bez přihlášení a 403 bez X-Requested-With na /api/admin/users', async () => {
    const unauthRes = await fetch(`${BASE}/api/admin/users`);
    assert.equal(unauthRes.status, 401);

    const noCsrfRes = await fetch(`${BASE}/api/admin/users/${regularAdminId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: rootCookie },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(noCsrfRes.status, 403);
  });

  await t.test('Nikdo nemůže upravit, schválit ani smazat Root Ownera (403)', async () => {
    for (const actorCookie of [superCookie, svcCookie, rootCookie]) {
      const patchRes = await fetch(`${BASE}/api/admin/users/${rootId}`, {
        method: 'PATCH',
        headers: headersWith(actorCookie),
        body: JSON.stringify({ role: 'admin', status: 'disabled', canEdit: false }),
      });
      assert.equal(patchRes.status, 403);

      const approveRes = await fetch(`${BASE}/api/admin/users/${rootId}/approve`, {
        method: 'POST',
        headers: headersWith(actorCookie),
        body: JSON.stringify({ role: 'admin' }),
      });
      assert.equal(approveRes.status, 403);

      const delRes = await fetch(`${BASE}/api/admin/users/${rootId}`, {
        method: 'DELETE',
        headers: headersWith(actorCookie),
      });
      assert.equal(delRes.status, 403);
    }
  });

  await t.test('Běžný superadmin nemůže spravovat jiné superadminy ani povyšovat na superadmina (403)', async () => {
    const patchOtherSuper = await fetch(`${BASE}/api/admin/users/${otherSuperId}`, {
      method: 'PATCH',
      headers: headersWith(superCookie),
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(patchOtherSuper.status, 403);

    const disableOtherSuper = await fetch(`${BASE}/api/admin/users/${otherSuperId}`, {
      method: 'PATCH',
      headers: headersWith(superCookie),
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(disableOtherSuper.status, 403);

    const approveOtherSuper = await fetch(`${BASE}/api/admin/users/${otherSuperId}/approve`, {
      method: 'POST',
      headers: headersWith(superCookie),
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(approveOtherSuper.status, 403);

    const delOtherSuper = await fetch(`${BASE}/api/admin/users/${otherSuperId}`, {
      method: 'DELETE',
      headers: headersWith(superCookie),
    });
    assert.equal(delOtherSuper.status, 403);

    const promoteAdmin = await fetch(`${BASE}/api/admin/users/${regularAdminId}`, {
      method: 'PATCH',
      headers: headersWith(superCookie),
      body: JSON.stringify({ role: 'superadmin' }),
    });
    assert.equal(promoteAdmin.status, 403);

    const approveAsSuper = await fetch(`${BASE}/api/admin/users/${pendingUserId}/approve`, {
      method: 'POST',
      headers: headersWith(superCookie),
      body: JSON.stringify({ role: 'superadmin' }),
    });
    assert.equal(approveAsSuper.status, 403);
  });

  await t.test('Root Owner smí povýšit na superadmina, upravit jiného superadmina i jej smazat (200)', async () => {
    // Root Owner promotes regularAdmin to superadmin
    const promoteRes = await fetch(`${BASE}/api/admin/users/${regularAdminId}`, {
      method: 'PATCH',
      headers: headersWith(rootCookie),
      body: JSON.stringify({ role: 'superadmin', status: 'active' }),
    });
    assert.equal(promoteRes.status, 200);
    const promoted = await promoteRes.json();
    assert.equal(promoted.role, 'superadmin');
    assert.equal(promoted.isRootOwner, false);

    // Root Owner demotes otherSuper back to admin & disables -> audit_log + sessions cleared
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
      `sess-test-${ts}`,
      otherSuperId,
      Date.now() + 60_000
    );
    const demoteRes = await fetch(`${BASE}/api/admin/users/${otherSuperId}`, {
      method: 'PATCH',
      headers: headersWith(rootCookie),
      body: JSON.stringify({ role: 'admin', status: 'disabled' }),
    });
    assert.equal(demoteRes.status, 200);
    const demoted = await demoteRes.json();
    assert.equal(demoted.role, 'admin');
    assert.equal(demoted.status, 'disabled');

    const remainingSessions = db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ?').get(otherSuperId).cnt;
    assert.equal(remainingSessions, 0, 'Disabled user sessions must be destroyed');

    const auditPerm = db.prepare("SELECT * FROM audit_log WHERE action = 'user_permissions' AND note LIKE ? ORDER BY id DESC LIMIT 1")
      .get(`%other-super-${ts}@test.local%`);
    assert.ok(auditPerm, 'audit_log must record user_permissions change');

    // Root Owner promotes pending user directly to superadmin on approve
    const approveRes = await fetch(`${BASE}/api/admin/users/${pendingUserId}/approve`, {
      method: 'POST',
      headers: headersWith(rootCookie),
      body: JSON.stringify({ role: 'superadmin' }),
    });
    assert.equal(approveRes.status, 200);
    const approved = await approveRes.json();
    assert.equal(approved.role, 'superadmin');

    // Root Owner deletes promoted superadmin -> audit_log user_deleted
    const delRes = await fetch(`${BASE}/api/admin/users/${regularAdminId}`, {
      method: 'DELETE',
      headers: headersWith(rootCookie),
    });
    assert.equal(delRes.status, 200);
    const auditDel = db.prepare("SELECT * FROM audit_log WHERE action = 'user_deleted' AND note LIKE ? ORDER BY id DESC LIMIT 1")
      .get(`%reg-admin-${ts}@test.local%`);
    assert.ok(auditDel, 'audit_log must record user_deleted');
  });

  await t.test('Frontend CSS, HTML, JS a openServiceWindow() zobrazují uživatele a odhlášení jen na hlavní ploše se zlatým rámečkem', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'win98.css'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'auth-session.js'), 'utf8');
    const formJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'form.js'), 'utf8');
    const svcJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'service-window.js'), 'utf8');
    const usersJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'users.js'), 'utf8');

    assert.ok(css.includes('.root-owner-frame'), 'win98.css must define .root-owner-frame');
    assert.ok(css.includes('.desktop-user-window'), 'win98.css must define .desktop-user-window');
    assert.ok(usersJs.includes('root-owner-frame'), 'windows/users.js must apply .root-owner-frame');
    assert.ok(usersJs.includes('isRootOwnerUser'), 'windows/users.js must use isRootOwnerUser helper');
    assert.ok(usersJs.includes('actorIsRootOwner'), 'windows/users.js users table must lock superadmin controls behind actorIsRootOwner');
    assert.ok(js.includes('syncDesktopUserWindow(adminState.currentUser)'), 'checkAuth must update desktop user window');
    assert.ok(js.includes('syncDesktopUserWindow(null)'), 'logout and unauthenticated paths must hide desktop user window');
    assert.ok(formJs.includes("from './admin/core/api.js'"), 'form.js must import shared desktop user helper from ./admin/core/api.js');
    assert.ok(formJs.includes('applyDesktopUserWindow('), 'form.js must use applyDesktopUserWindow');
    assert.equal(formJs.includes(ROOT_OWNER_EMAIL), false, 'form.js must not duplicate ROOT_OWNER_EMAIL');
    assert.ok(svcJs.includes('applyRootOwnerBadge(badgeEl, user)'), 'syncServiceWindowHeader must call applyRootOwnerBadge');

    // Unit tests for shared formatDesktopUserRoleLabel & applyDesktopUserWindow
    assert.equal(formatDesktopUserRoleLabel({ email: ROOT_OWNER_EMAIL, isRootOwner: true }), '👑 Hlavní vlastník (Superadmin²)');
    assert.equal(formatDesktopUserRoleLabel({ email: 'super@test.local', permissions: { superadmin: true } }), '👑 Superadmin');
    assert.equal(formatDesktopUserRoleLabel({ email: 'admin@test.local', permissions: { superadmin: false } }), '🛡️ Administrátor');
    assert.equal(formatDesktopUserRoleLabel(null), '');

    const makeMockEl = () => {
      const classes = new Set();
      return {
        textContent: '',
        style: {},
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          contains: (c) => classes.has(c),
        },
      };
    };
    const mockWin = makeMockEl();
    const mockBadge = makeMockEl();
    const mockRole = makeMockEl();
    applyDesktopUserWindow({
      winEl: mockWin,
      badgeEl: mockBadge,
      roleEl: mockRole,
      user: { name: 'Tomáš Lukšík', email: ROOT_OWNER_EMAIL, isRootOwner: true, status: 'active' },
    });
    assert.equal(mockWin.style.display, 'block');
    assert.equal(mockBadge.textContent, `👑 Tomáš Lukšík (${ROOT_OWNER_EMAIL})`);
    assert.equal(mockBadge.classList.contains('root-owner-frame'), true);
    assert.equal(mockRole.textContent, '👑 Hlavní vlastník (Superadmin²)');

    applyDesktopUserWindow({
      winEl: mockWin,
      badgeEl: mockBadge,
      roleEl: mockRole,
      user: { name: 'Jan Novák', email: 'super@test.local', permissions: { superadmin: true }, status: 'active' },
    });
    assert.equal(mockWin.style.display, 'block');
    assert.equal(mockBadge.textContent, 'Jan Novák (super@test.local)');
    assert.equal(mockBadge.classList.contains('root-owner-frame'), false);
    assert.equal(mockRole.textContent, '👑 Superadmin');

    applyDesktopUserWindow({
      winEl: mockWin,
      badgeEl: mockBadge,
      roleEl: mockRole,
      user: { name: 'Pepík Novák', email: 'pepik@test.local', permissions: { superadmin: false }, status: 'active' },
    });
    assert.equal(mockWin.style.display, 'block');
    assert.equal(mockBadge.textContent, 'Pepík Novák (pepik@test.local)');
    assert.equal(mockBadge.classList.contains('root-owner-frame'), false);
    assert.equal(mockRole.textContent, '🛡️ Administrátor');

    applyDesktopUserWindow({
      winEl: mockWin,
      badgeEl: mockBadge,
      roleEl: mockRole,
      user: { name: 'Čekající', email: 'pending@test.local', status: 'pending' },
    });
    assert.equal(mockWin.style.display, 'none');
    assert.equal(mockBadge.textContent, '');
    assert.equal(mockRole.textContent, '');

    applyDesktopUserWindow({ winEl: mockWin, badgeEl: mockBadge, roleEl: mockRole, user: null });
    assert.equal(mockWin.style.display, 'none');
    assert.equal(mockBadge.textContent, '');
    assert.equal(mockBadge.classList.contains('root-owner-frame'), false);
    assert.equal(mockRole.textContent, '');

    // AC1 & AC2: Logout only on desktop/pending alert, no user badge or logout inside module panels
    for (const id of ['desktopUserWindow', 'desktopUserBadge', 'desktopUserRole', 'desktopIconLogout']) {
      assert.ok(adminHtml.includes(`id="${id}"`), `public/admin.html must contain #${id}`);
    }
    for (const removedId of ['logoutBtn', 'serviceLogoutBtn', 'userBadgeEmail', 'serviceUserBadge', 'formsManagerUserBadge']) {
      assert.equal(adminHtml.includes(`id="${removedId}"`), false, `public/admin.html must NOT contain #${removedId}`);
    }
    const serviceWinSlice = adminHtml.slice(
      adminHtml.indexOf('id="serviceWindow"'),
      adminHtml.indexOf('id="serviceTabs"')
    );
    assert.equal(serviceWinSlice.includes('win-header-bar'), false, '#serviceWindow must not contain empty .win-header-bar');

    const formsMgrSlice = adminHtml.slice(
      adminHtml.indexOf('id="formsManagerModalBackdrop"'),
      adminHtml.indexOf('id="formsManagerTableBody"')
    );
    assert.equal(formsMgrSlice.includes('logout()'), false, '#formsManagerModalBackdrop must not contain logout()');

    const pendingSlice = adminHtml.slice(
      adminHtml.indexOf('id="pendingAlert"'),
      adminHtml.indexOf('id="devLoginBox"')
    );
    assert.ok(pendingSlice.includes('onclick="logout()"'), '#pendingAlert must keep logout button for pending accounts');

    for (const id of ['studioDesktopIconLogout', 'studioDesktopUserWindow', 'studioDesktopUserBadge', 'studioDesktopUserRole']) {
      assert.ok(indexHtml.includes(`id="${id}"`), `public/index.html must contain #${id}`);
    }

    // Runtime test for openServiceWindow() keeping clean title and golden badge on #desktopUserBadge
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevUser = adminState.currentUser;
    const makeEl = () => {
      const classes = new Set();
      return {
        textContent: '',
        style: {},
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          contains: (c) => classes.has(c),
        },
      };
    };
    const elements = {
      serviceWindowTitle: makeEl(),
      desktopUserBadge: makeEl(),
      serviceWindow: makeEl(),
      'view-users': makeEl(),
    };
    try {
      globalThis.document = {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
      };
      globalThis.window = { loadUsers: () => {} };
      updateAdminState({
        currentUser: {
          name: 'Tomáš Lukšík',
          email: ROOT_OWNER_EMAIL,
          isRootOwner: true,
          permissions: { superadmin: true, canService: true, isRootOwner: true },
        },
      });
      const opened = openServiceWindow('users');
      assert.equal(opened, true);
      assert.equal(elements.serviceWindowTitle.textContent, 'Servis');
      assert.equal(elements.desktopUserBadge.textContent, `👑 Tomáš Lukšík (${ROOT_OWNER_EMAIL})`);
      assert.equal(elements.desktopUserBadge.classList.contains('root-owner-frame'), true);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      updateAdminState({ currentUser: prevUser });
    }
  });
});
