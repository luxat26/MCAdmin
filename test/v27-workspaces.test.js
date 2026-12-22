import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db, tx, runMigrations, getAppliedMigrations, deleteForm, deleteCustomField } from '../src/db.js';
import { permissions, publicUser } from '../src/auth.js';
import {
  parseDriveFolderId,
  getDriveBackupPublicStatus,
  saveDriveBackupTokens,
  updateDriveBackupSettings,
  disconnectDriveBackup
} from '../src/services/drive-backup.service.js';
import { seedParticipants } from '../src/services/seed.service.js';
import { nowLocal } from '../src/validate.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

function createTempUser(opts) {
  const {
    email, name = 'Temp User', role = 'admin', status = 'active',
    columns = ['first_name', 'last_name', 'email'],
    accessAdmin = 1, accessDatabases = 1, accessStudio = 1, accessKiosk = 1,
    canManageDatabases = 0, canManageStudio = 0, canEditKiosk = 0,
    canCreate = 0, canEdit = 0, canDelete = 0, canExport = 0,
    canSync = 0, canBackups = 0, canAudit = 0, canStats = 0, canEmail = 0, canService = 0, isTest = 1
  } = opts;
  const res = db.prepare(`
    INSERT INTO users (
      email, name, role, status, columns,
      access_admin, access_databases, access_studio, access_kiosk,
      can_manage_databases, can_manage_studio, can_edit_kiosk,
      can_create, can_edit, can_delete, can_export,
      can_sync, can_backups, can_audit, can_stats, can_email, can_service, is_test, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    email.toLowerCase(), name, role, status, JSON.stringify(columns),
    accessAdmin, accessDatabases, accessStudio, accessKiosk,
    canManageDatabases, canManageStudio, canEditKiosk,
    canCreate, canEdit, canDelete, canExport,
    canSync, canBackups, canAudit, canStats, canEmail, canService, isTest, nowLocal()
  );
  return Number(res.lastInsertRowid);
}

function cleanupUsers(ids) {
  for (const id of ids) {
    if (!id) continue;
    try { db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); } catch {}
    try { db.prepare('DELETE FROM users WHERE id = ?').run(id); } catch {}
  }
}

async function devLoginCookie(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email })
  });
  assert.equal(res.status, 200, `Dev login selhal pro ${email}`);
  const sid = (res.headers.get('set-cookie') || '').match(/mc_sid=([^;]+)/);
  assert.ok(sid, `Chybí mc_sid cookie pro ${email}`);
  return `mc_sid=${sid[1]}`;
}

function apiReq(p, { method = 'GET', cookie = '', body = null, csrf = true, redirect = 'follow' } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (csrf && method !== 'GET') headers['X-Requested-With'] = 'fetch';
  if (body !== null) headers['Content-Type'] = 'application/json';
  return fetch(`${BASE}${p}`, {
    method,
    headers,
    redirect,
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
}

test('Migrace 004_modular_permissions: idempotence, sloupce a výchozí hodnoty', () => {
  assert.deepEqual(runMigrations(db, tx), [], 'Opakované runMigrations() musí být no-op');
  assert.ok(getAppliedMigrations(db).map((m) => m.name).includes('004_modular_permissions'));

  const userCols = db.prepare('PRAGMA table_info(users)').all().map((r) => r.name);
  for (const col of [
    'access_admin', 'access_databases', 'access_studio', 'access_kiosk',
    'can_manage_databases', 'can_manage_studio', 'can_edit_kiosk'
  ]) {
    assert.ok(userCols.includes(col), `Chybí sloupec users.${col}`);
  }

  let tempId = null;
  try {
    const info = db.prepare(
      'INSERT INTO users (email, name, role, status, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(`mig004-${Date.now()}@test.local`, 'Default Cols User', 'admin', 'active', nowLocal());
    tempId = Number(info.lastInsertRowid);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(tempId);
    assert.equal(row.access_admin, 1);
    assert.equal(row.access_databases, 1);
    assert.equal(row.access_studio, 1);
    assert.equal(row.access_kiosk, 1);
    assert.equal(row.can_manage_databases, 0);
    assert.equal(row.can_manage_studio, 0);
    assert.equal(row.can_edit_kiosk, 0);
  } finally {
    cleanupUsers([tempId]);
  }
});

test('2-úrovňová oprávnění v permissions() a publicUser() včetně sjednoceného canService', () => {
  const anon = permissions(null);
  assert.equal(anon.accessAdmin, false);
  assert.equal(anon.canService, false);
  assert.equal(anon.canManageUsers, false);
  assert.deepEqual(anon.columns, []);

  const pending = permissions({ role: 'admin', status: 'pending', access_admin: 1, can_service: 1 });
  assert.equal(pending.accessAdmin, false);
  assert.equal(pending.canService, false);

  const superPerms = permissions({
    role: 'superadmin', status: 'active', access_admin: 0, access_databases: 0,
    access_studio: 0, access_kiosk: 0, can_service: 0
  });
  for (const key of [
    'accessAdmin', 'accessDatabases', 'accessStudio', 'accessKiosk', 'canService',
    'canManageUsers', 'canManageDatabases', 'canManageStudio', 'canEditKiosk',
    'canSync', 'canBackups', 'canAudit', 'superadmin'
  ]) {
    assert.equal(superPerms[key], true, `Superadmin musí mít ${key}=true`);
  }

  const row = {
    id: 404, email: 'svc@test.local', name: 'Servisní Admin', role: 'admin', status: 'active',
    columns: '["first_name","email"]', access_admin: 0, access_databases: 1, access_studio: 0,
    access_kiosk: 1, can_manage_databases: 1, can_manage_studio: 0, can_edit_kiosk: 1,
    can_service: 1, can_sync: 0, can_backups: 0, can_audit: 0
  };
  const svcPerms = permissions(row);
  assert.deepEqual(svcPerms.columns, ['first_name', 'email']);
  assert.equal(svcPerms.canService, true);
  assert.equal(svcPerms.canManageUsers, true);
  assert.equal(svcPerms.canSync, true);
  assert.equal(svcPerms.canBackups, true);
  assert.equal(svcPerms.canAudit, true);
  assert.equal(svcPerms.accessAdmin, false);
  assert.equal(svcPerms.accessDatabases, true);
  assert.equal(svcPerms.accessStudio, false);
  assert.equal(svcPerms.accessKiosk, true);
  assert.equal(svcPerms.canManageDatabases, true);
  assert.equal(svcPerms.canManageStudio, false);
  assert.equal(svcPerms.canEditKiosk, true);
  assert.equal(svcPerms.superadmin, false);

  const pub = publicUser(row);
  assert.equal(pub.canService, true);
  assert.equal(pub.canManageUsers, true);
  assert.equal(pub.accessAdmin, false);
  assert.equal(pub.accessDatabases, true);
  assert.equal(pub.accessStudio, false);
  assert.equal(pub.accessKiosk, true);
  assert.equal(pub.canManageDatabases, true);
  assert.equal(pub.canManageStudio, false);
  assert.equal(pub.canEditKiosk, true);
  assert.equal(pub.permissions.canSync, true);
  assert.equal(pub.permissions.canBackups, true);
  assert.equal(pub.permissions.canAudit, true);
});

test('HTTP /api/admin/users: admin s canService smí spravovat běžné adminy, ale nesmí měnit/mazat ani povýšit na superadmina (403)', async () => {
  const ts = Date.now();
  const createdIds = [];
  try {
    // #271: servisák smí nově přidělit jen to, co sám má
    const svcId = createTempUser({ email: `svc-${ts}@test.local`, name: 'Servisák', canService: 1, accessAdmin: 0, canManageDatabases: 1, canEditKiosk: 1 });
    const regId = createTempUser({ email: `reg-${ts}@test.local`, name: 'Běžný Admin' });
    const pendId = createTempUser({ email: `pend-${ts}@test.local`, name: 'Čekající', status: 'pending' });
    const supId = createTempUser({ email: `sup-${ts}@test.local`, name: 'Druhý Super', role: 'superadmin' });
    createdIds.push(svcId, regId, pendId, supId);

    const cookie = await devLoginCookie(`svc-${ts}@test.local`);
    const listRes = await apiReq('/api/admin/users', { cookie });
    assert.equal(listRes.status, 200);
    assert.ok((await listRes.json()).some((u) => u.id === regId));

    const patchReg = await apiReq(`/api/admin/users/${regId}`, {
      method: 'PATCH', cookie, body: { accessAdmin: false, canManageDatabases: true, canEditKiosk: true }
    });
    assert.equal(patchReg.status, 200);
    const updatedReg = await patchReg.json();
    assert.equal(updatedReg.accessAdmin, false);
    assert.equal(updatedReg.canManageDatabases, true);
    assert.equal(updatedReg.canEditKiosk, true);

    const approveBody = { role: 'admin', accessStudio: false, canManageDatabases: true, columns: ['first_name'], canExport: false, canEdit: false, canCreate: false };
    // #347: výchozí accessAdmin schvalující servisák sám nemá
    assert.equal((await apiReq(`/api/admin/users/${pendId}/approve`, { method: 'POST', cookie, body: approveBody })).status, 403);
    const approvePend = await apiReq(`/api/admin/users/${pendId}/approve`, {
      method: 'POST', cookie, body: { ...approveBody, accessAdmin: false }
    });
    assert.equal(approvePend.status, 200);
    const approved = await approvePend.json();
    assert.equal(approved.status, 'active');
    assert.equal(approved.accessStudio, false);

    assert.equal((await apiReq(`/api/admin/users/${supId}`, { method: 'PATCH', cookie, body: { canEdit: false } })).status, 403);
    assert.equal((await apiReq(`/api/admin/users/${supId}/approve`, { method: 'POST', cookie, body: { role: 'admin' } })).status, 403);
    assert.equal((await apiReq(`/api/admin/users/${supId}`, { method: 'DELETE', cookie })).status, 403);
    assert.equal((await apiReq(`/api/admin/users/${regId}`, { method: 'PATCH', cookie, body: { role: 'superadmin' } })).status, 403);
    assert.equal((await apiReq(`/api/admin/users/${pendId}/approve`, { method: 'POST', cookie, body: { role: 'superadmin' } })).status, 403);
  } finally {
    cleanupUsers(createdIds);
  }
});

test('Modulární access guardy: Administrativa, Kiosek, Studio (/), Databáze (/forms) a Vlastní pole (/custom-fields)', async () => {
  const ts = Date.now();
  const createdIds = [];
  let createdFormId = null;
  let createdFieldKey = null;
  let allowedCookie = '';
  try {
    const blockedId = createTempUser({
      email: `blocked-${ts}@test.local`, accessAdmin: 0, accessDatabases: 0, accessStudio: 0,
      accessKiosk: 0, canManageDatabases: 0, canManageStudio: 0, canEditKiosk: 0,
      canCreate: 0, canEdit: 0, canStats: 1, canEmail: 1
    });
    const allowedId = createTempUser({
      email: `allowed-${ts}@test.local`, accessAdmin: 1, accessDatabases: 1, accessStudio: 1,
      accessKiosk: 1, canManageDatabases: 1, canManageStudio: 1, canEditKiosk: 0
    });
    createdIds.push(blockedId, allowedId);

    const blockedCookie = await devLoginCookie(`blocked-${ts}@test.local`);
    allowedCookie = await devLoginCookie(`allowed-${ts}@test.local`);

    assert.equal((await apiReq('/api/admin/registrations', { cookie: blockedCookie })).status, 403);
    assert.equal((await apiReq('/api/admin/stats', { cookie: blockedCookie })).status, 403);
    assert.equal((await apiReq('/api/admin/registrations', { cookie: allowedCookie })).status, 200);

    assert.equal((await apiReq('/api/admin/kiosk/participants', { cookie: blockedCookie })).status, 403);
    assert.equal((await apiReq('/api/admin/kiosk/participants', { cookie: allowedCookie })).status, 200);
    assert.equal((await apiReq('/api/admin/kiosk/generate-uid', { method: 'POST', cookie: allowedCookie })).status, 403);

    const studioBlocked = await apiReq('/studio', { cookie: blockedCookie, redirect: 'manual' });
    assert.equal(studioBlocked.status, 302);
    assert.equal(studioBlocked.headers.get('location'), '/');

    const studioAllowed = await apiReq('/studio', { cookie: allowedCookie, redirect: 'manual' });
    assert.equal(studioAllowed.status, 200);

    const studioAnon = await apiReq('/studio', { redirect: 'manual' });
    assert.equal(studioAnon.status, 302);
    assert.equal(studioAnon.headers.get('location'), '/');

    const indexStatic = await apiReq('/index.html', { redirect: 'manual' });
    assert.equal(indexStatic.status, 302);
    assert.equal(indexStatic.headers.get('location'), '/studio');

    for (const moduleRoute of ['/', '/admin', '/databases', '/catalogs', '/nfc-kiosk', '/service']) {
      const routeRes = await apiReq(moduleRoute, { redirect: 'manual' });
      assert.equal(routeRes.status, 200, `${moduleRoute} musí vracet 200`);
      const html = await routeRes.text();
      assert.ok(html.includes('id="desktopArea"'), `${moduleRoute} musí vracet admin.html`);
    }

    const kioskPublicRes = await apiReq('/kiosk', { redirect: 'manual' });
    assert.equal(kioskPublicRes.status, 200);
    const kioskHtml = await kioskPublicRes.text();
    assert.equal(kioskHtml.includes('id="desktopArea"'), false, '/kiosk nesmí vracet admin.html');
    assert.ok(kioskHtml.includes('id="kioskTerminalWindow"'), '/kiosk musí dál vracet veřejný terminál kiosk.html');

    const formBlocked = await apiReq('/api/admin/forms', {
      method: 'POST', cookie: blockedCookie, body: { title: 'Zakázaný', slug: `forbidden-${ts}` }
    });
    assert.equal(formBlocked.status, 403);

    const formAllowed = await apiReq('/api/admin/forms', {
      method: 'POST', cookie: allowedCookie, body: { title: `Test DB ${ts}`, slug: `test-db-${ts}`, sheetTab: `Tab${ts}` }
    });
    assert.equal(formAllowed.status, 200);
    const formJson = await formAllowed.json();
    assert.equal(formJson.ok, true);
    createdFormId = formJson.form?.id || null;

    const cfBlocked = await apiReq('/api/admin/custom-fields', {
      method: 'POST', cookie: blockedCookie, body: { label: 'Zakázané pole', type: 'text' }
    });
    assert.equal(cfBlocked.status, 403);

    const cfAllowed = await apiReq('/api/admin/custom-fields', {
      method: 'POST', cookie: allowedCookie, body: { key: `cf_v27_${ts}`, label: 'Testovací pole v2.7', type: 'text' }
    });
    assert.equal(cfAllowed.status, 200);
    const cfJson = await cfAllowed.json();
    assert.equal(cfJson.ok, true);
    createdFieldKey = cfJson.key || null;
  } finally {
    if (createdFieldKey) {
      try { await apiReq(`/api/admin/custom-fields/${encodeURIComponent(createdFieldKey)}`, { method: 'DELETE', cookie: allowedCookie }); } catch {}
      try { deleteCustomField(createdFieldKey); } catch {}
    }
    if (createdFormId) {
      try { await apiReq(`/api/admin/forms/${createdFormId}`, { method: 'DELETE', cookie: allowedCookie }); } catch {}
      try { deleteForm(createdFormId); } catch {}
    }
    cleanupUsers(createdIds);
  }
});

test('Google Drive backup service: parseDriveFolderId, utajení refreshToken a HTTP endpointy', async () => {
  assert.equal(parseDriveFolderId(''), '');
  assert.equal(parseDriveFolderId('   '), '');
  assert.equal(parseDriveFolderId(null), '');
  assert.equal(parseDriveFolderId('1AbCdEfGhIjKlMnOpQrStUvWxYz012345'), '1AbCdEfGhIjKlMnOpQrStUvWxYz012345');
  assert.equal(parseDriveFolderId('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(parseDriveFolderId('https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrSt?usp=sharing'), '1AbCdEfGhIjKlMnOpQrSt');
  assert.equal(parseDriveFolderId('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrSt'), '1AbCdEfGhIjKlMnOpQrSt');
  assert.equal(parseDriveFolderId('https://example.com/not-a-drive-folder'), null);
  assert.equal(parseDriveFolderId('short'), null);

  const prevCfgRow = db.prepare('SELECT value FROM kv WHERE key = ?').get('drive_backup_config');
  const prevStatusRow = db.prepare('SELECT value FROM kv WHERE key = ?').get('drive_backup_status');
  const createdIds = [];
  try {
    const saved = saveDriveBackupTokens({ email: 'drive@test.local', refreshToken: 'secret-refresh-token-xyz' });
    assert.equal(saved.connected, true);
    assert.equal(saved.email, 'drive@test.local');
    assert.equal(Object.prototype.hasOwnProperty.call(saved, 'refreshToken'), false);
    assert.equal(JSON.stringify(saved).includes('secret-refresh-token-xyz'), false);

    const pub = getDriveBackupPublicStatus();
    assert.equal(Object.prototype.hasOwnProperty.call(pub, 'refreshToken'), false);
    assert.equal(JSON.stringify(pub).includes('secret-refresh-token-xyz'), false);

    assert.throws(() => updateDriveBackupSettings({ folderInput: 'https://bad.invalid/folder' }));
    assert.equal(disconnectDriveBackup().connected, false);

    const ts = Date.now();
    const noBackupId = createTempUser({ email: `nobkp-${ts}@test.local`, canBackups: 0, canService: 0 });
    const svcId = createTempUser({ email: `svcbkp-${ts}@test.local`, canService: 1, accessAdmin: 0 });
    createdIds.push(noBackupId, svcId);

    const noBackupCookie = await devLoginCookie(`nobkp-${ts}@test.local`);
    const svcCookie = await devLoginCookie(`svcbkp-${ts}@test.local`);

    assert.equal((await apiReq('/api/admin/backups/drive-status')).status, 401);
    assert.equal((await apiReq('/api/admin/backups/drive-status', { cookie: noBackupCookie })).status, 403);
    assert.equal(
      (await apiReq('/api/admin/backups/drive-config', {
        method: 'POST', cookie: noBackupCookie, body: { folderInput: '1ValidDriveFolder12345', autoUpload: true }
      })).status,
      403
    );

    const stRes = await apiReq('/api/admin/backups/drive-status', { cookie: svcCookie });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(stJson.drive, 'refreshToken'), false);

    const validRes = await apiReq('/api/admin/backups/drive-config', {
      method: 'POST',
      cookie: svcCookie,
      body: { folderInput: 'https://drive.google.com/drive/folders/1ValidDriveFolder98765', autoUpload: true }
    });
    assert.equal(validRes.status, 200);
    const validJson = await validRes.json();
    assert.equal(validJson.ok, true);
    assert.equal(validJson.drive.folderId, '1ValidDriveFolder98765');
    assert.equal(validJson.drive.autoUpload, true);

    assert.equal(
      (await apiReq('/api/admin/backups/drive-config', {
        method: 'POST', cookie: svcCookie, body: { folderInput: 'https://invalid.example.com/foo', autoUpload: false }
      })).status,
      400
    );
  } finally {
    cleanupUsers(createdIds);
    if (prevCfgRow) db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('drive_backup_config', prevCfgRow.value);
    else db.prepare('DELETE FROM kv WHERE key = ?').run('drive_backup_config');
    if (prevStatusRow) db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('drive_backup_status', prevStatusRow.value);
    else db.prepare('DELETE FROM kv WHERE key = ?').run('drive_backup_status');
  }
});

test('Seed service & POST /api/admin/service/seed: validní data, demo UIDs, zachování reálných uživatelů a RBAC', async () => {
  const ts = Date.now();
  const createdIds = [];
  try {
    const realId = createTempUser({ email: `real-${ts}@test.local`, name: 'Reálný Vedoucí', isTest: 0, canService: 0 });
    const noSvcId = createTempUser({ email: `nosvc-${ts}@test.local`, canBackups: 1, canService: 0 });
    const svcId = createTempUser({ email: `seedsvc-${ts}@test.local`, canService: 1, accessAdmin: 0 });
    createdIds.push(realId, noSvcId, svcId);

    const resUnit = seedParticipants({ count: 15, mode: 'replace', actor: 'Unit Test' });
    assert.equal(resUnit.ok, true);
    assert.equal(resUnit.count, 15);
    assert.equal(resUnit.ids.length, 15);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM registrations').get().n, 15);

    const card1 = db.prepare('SELECT * FROM registrations WHERE id = ?').get(resUnit.ids[0]);
    const card2 = db.prepare('SELECT * FROM registrations WHERE id = ?').get(resUnit.ids[1]);
    assert.equal(card1.nfc_uid, 'MC-A1B2C3D4');
    assert.ok(card1.kiosk_message.length > 0);
    assert.equal(card2.nfc_uid, 'MC-DEMO2026');
    assert.ok(card1.first_name && card1.last_name && card1.email.includes('@') && card1.phone.startsWith('+'));

    const realStill = db.prepare('SELECT * FROM users WHERE id = ?').get(realId);
    assert.equal(realStill?.email, `real-${ts}@test.local`);
    assert.equal(realStill?.is_test, 0);

    const noSvcCookie = await devLoginCookie(`nosvc-${ts}@test.local`);
    const svcCookie = await devLoginCookie(`seedsvc-${ts}@test.local`);

    assert.equal((await apiReq('/api/admin/service/seed', { method: 'POST', body: { count: 15 } })).status, 401);
    assert.equal((await apiReq('/api/admin/service/seed', { method: 'POST', cookie: noSvcCookie, body: { count: 15 } })).status, 403);
    assert.equal((await apiReq('/api/admin/service/seed', { method: 'POST', cookie: svcCookie, csrf: false, body: { count: 15 } })).status, 403);

    const seedRes = await apiReq('/api/admin/service/seed', { method: 'POST', cookie: svcCookie, body: { count: 15 } });
    assert.equal(seedRes.status, 200);
    const seedJson = await seedRes.json();
    assert.equal(seedJson.ok, true);
    assert.equal(seedJson.count, 15);
  } finally {
    try {
      db.exec('DELETE FROM registrations; DELETE FROM deleted_registrations; DELETE FROM audit_log;');
    } catch {}
    cleanupUsers(createdIds);
  }
});

test('HTML & UI struktura v2.7.0+: 5 modulových ikon, #adminTabs, #serviceWindow, bez spodní lišty, fullscreen okna, bez duplicit ID', () => {
  const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'auth-session.js'), 'utf8');
  const win98Css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'win98.css'), 'utf8');

  const tabsMatch = adminHtml.match(/<div class="win-tabs" id="adminTabs">([\s\S]*?)<\/div>/);
  assert.ok(tabsMatch, 'Chybí #adminTabs v public/admin.html');
  assert.deepEqual([...tabsMatch[1].matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]), ['registrations', 'stats', 'email', 'live-mail', 'payments']);

  const svcStart = adminHtml.indexOf('id="serviceWindow"');
  const svcEnd = adminHtml.indexOf('id="formModalBackdrop"');
  assert.ok(svcStart !== -1 && svcEnd > svcStart, 'Chybí samostatné okno #serviceWindow');
  const svcHtml = adminHtml.slice(svcStart, svcEnd);
  for (const id of ['view-service', 'view-users', 'view-sync', 'view-backups', 'view-audit', 'driveBackupFieldset', 'srvSeed500Btn']) {
    assert.ok(svcHtml.includes(`id="${id}"`), `#serviceWindow musí obsahovat #${id}`);
  }

  // Žádná spodní lišta ani Start menu ani tlačítka minimalizace
  assert.equal(adminHtml.includes('id="winTaskbar"'), false, 'public/admin.html nesmí obsahovat #winTaskbar');
  assert.equal(adminHtml.includes('id="startMenu"'), false, 'public/admin.html nesmí obsahovat #startMenu');
  assert.equal(adminHtml.includes('minimizeAdminWindow()'), false, '#adminWindow nesmí mít tlačítko minimalizace');
  assert.equal(adminHtml.includes('minimizeServiceWindow()'), false, '#serviceWindow nesmí mít tlačítko minimalizace');
  assert.equal(adminHtml.includes('onclick="closeNfcKioskWindow()">Zavřít okno<'), false, 'Kiosek nesmí mít spodní tlačítko Zavřít okno');
  assert.equal(adminHtml.includes('onclick="closeFormsManagerModal()">Zavřít<'), false, 'Databáze nesmí mít spodní tlačítko Zavřít');

  // Fullscreen pracovní okna
  assert.ok(adminHtml.includes('class="win-window fullscreen-workspace-window" id="formsManagerWindow"'));
  assert.ok(adminHtml.includes('class="win-window fullscreen-workspace-window" id="kioskAdminWindow"'));
  // Issue #170: duplicitní okno Databáze ve studiu nahrazeno odkazem na /databases
  assert.equal(indexHtml.includes('id="publicFormsWindow"'), false);

  for (const id of [
    'desktopIconReg', 'desktopIconForms', 'desktopIconAdmin', 'kioskDesktopIcon', 'desktopIconService', 'desktopIconLogout',
    'userPermModalBackdrop', 'permAccessAdmin', 'permAdminDetailsBox', 'permUserCanService',
    'permAccessKiosk', 'permCanEditKiosk', 'permAccessDatabases', 'permCanManageDatabases',
    'permAccessStudio', 'permCanManageStudio'
  ]) {
    assert.ok(adminHtml.includes(`id="${id}"`), `public/admin.html musí obsahovat #${id}`);
  }

  for (const id of [
    'studioDesktopIconReg', 'studioDesktopIconDatabases', 'studioDesktopIconAdmin',
    'studioDesktopIconKiosk', 'studioDesktopIconService'
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `public/index.html musí obsahovat #${id}`);
  }

  for (const rel of ['public/admin.html', 'public/index.html', 'public/participant.html', 'public/kiosk.html']) {
    const seen = new Set();
    for (const m of fs.readFileSync(path.join(process.cwd(), rel), 'utf8').matchAll(/\bid="([^"]+)"/g)) {
      assert.equal(seen.has(m[1]), false, `Duplicitní HTML id="${m[1]}" v ${rel}`);
      seen.add(m[1]);
    }
  }

  assert.ok(adminJs.includes('openServiceWindow'));
  assert.ok(adminJs.includes('getUserPermissionsFlags'));
  assert.ok(win98Css.includes('.fullscreen-workspace-window'));
  assert.ok(win98Css.includes('.drive-config-row'));
  assert.equal(win98Css.includes('calc(100vh - 30px)'), false, 'win98.css nesmí obsahovat mezeru pro spodní lištu');

  // Úklid mrtvého kódu (#131): žádný inline <style> ani issuesTable v admin.html, žádný taskbar/dead kiosk CSS, sdílené helpery ve form.js
  assert.equal(adminHtml.includes('<style>'), false, 'public/admin.html nesmí obsahovat inline <style>');
  assert.equal(adminHtml.includes('issuesTable'), false, 'public/admin.html nesmí obsahovat mrtvou tabulku issuesTable');
  assert.equal(win98Css.includes('.win-taskbar'), false, 'public/css/win98.css nesmí obsahovat mrtvý .win-taskbar');
  assert.equal(win98Css.includes('.kiosk-hero-box'), false, 'public/css/win98.css nesmí obsahovat mrtvé /kiosk styly (.kiosk-hero-box)');
  assert.ok(win98Css.includes('.kiosk-participant-row.selected'), 'public/css/win98.css musí zachovat .kiosk-participant-row.selected');
  const formJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'form.js'), 'utf8');
  assert.equal(formJs.includes('function escapeHtml'), false, 'public/js/form.js nesmí duplikovat function escapeHtml');
  assert.equal(formJs.includes('function showActionToast'), false, 'public/js/form.js nesmí duplikovat function showActionToast');
});
