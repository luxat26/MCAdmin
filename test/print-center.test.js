// Tiskárna (issue #335, ticket #30): právo Tisk (can_print), API rozpisu jen s ním a zapojení okna.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, getCurrentEditionFormId } from '../src/db.js';
import { permissions } from '../src/auth.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

const api = (cookie, method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

function insertUser(email, canPrint) {
  return Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_print, access_admin, is_test, created_at)
    VALUES (?, 'Print Test', 'admin', 'active', '["first_name","last_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canPrint).lastInsertRowid);
}

test('Právo Tisk: sloupec can_print, výchozí 0, permissions() a superadmin', () => {
  const col = db.prepare('PRAGMA table_info(users)').all().find((c) => c.name === 'can_print');
  assert.ok(col, 'users.can_print existuje');
  assert.equal(String(col.dflt_value), '0');
  assert.equal(permissions({ status: 'active', role: 'admin', columns: '[]', can_print: 0 }).canPrint, false);
  assert.equal(permissions({ status: 'active', role: 'admin', columns: '[]', can_print: 1 }).canPrint, true);
  assert.equal(permissions({ status: 'active', role: 'superadmin', columns: '[]' }).canPrint, true);
  assert.equal(permissions(null).canPrint, false);
});

test('API: rozpis i jmenný rozpis jen s právem Tisk, superadmin ho přidělí přes PATCH', async () => {
  const stamp = Date.now();
  const formId = getCurrentEditionFormId();
  const noEmail = `print.no.${stamp}@test.local`;
  const yesEmail = `print.yes.${stamp}@test.local`;
  const ids = [insertUser(noEmail, 0), insertUser(yesEmail, 1)];
  try {
    const no = await devLogin(noEmail);
    assert.equal((await api(no, 'GET', `/api/admin/catalogs/program-schedule?formId=${formId}`)).status, 403);
    assert.equal((await api(no, 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`)).status, 403);

    const yes = await devLogin(yesEmail);
    assert.equal((await api(yes, 'GET', `/api/admin/catalogs/program-schedule?formId=${formId}`)).status, 200);
    assert.equal((await api(yes, 'GET', `/api/admin/catalogs/program-roster?formId=${formId}`)).status, 200);

    const admin = await devLogin('superadmin@test.local');
    const patched = await api(admin, 'PATCH', `/api/admin/users/${ids[0]}`, { canPrint: true });
    assert.equal(patched.status, 200);
    assert.equal((await patched.json()).canPrint, true);
    assert.equal(db.prepare('SELECT can_print FROM users WHERE id = ?').get(ids[0]).can_print, 1);
  } finally {
    for (const id of ids) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
});

test('Tiskárna UI: ikona, okno přes openModal, zrušený Rozpis místností, právo v modalu uživatele', () => {
  const html = read('public/admin.html');
  assert.match(html, /id="desktopIconPrint" onclick="openPrintCenter\(\)" style="display: none;"/);
  assert.match(html, /id="printCenterBackdrop"/);
  assert.match(html, /id="permUserCanPrint"/);
  assert.ok(!html.includes('desktopIconSchedule') && !html.includes('workshopLogisticsBackdrop'), 'okno Rozpis místností zrušeno');
  assert.match(html, /id="printSignatureCol"/);
  assert.match(html, /id="printOrientation"/);

  const mod = read('public/js/admin/windows/print-center.js');
  assert.match(mod, /openModal\(BACKDROP_ID\)/);
  assert.match(mod, /closeModal\(BACKDROP_ID\)/);
  assert.ok(!/\bconfirm\(/.test(mod));
  assert.ok(mod.split('\n').length < 600);
  assert.match(read('public/js/admin.js'), /import '\.\/admin\/windows\/print-center\.js'/);
  assert.match(read('public/js/admin/windows/auth-session.js'), /setVisibleFlex\('desktopIconPrint', flags\.canPrint\)/);

  const css = read('public/css/win98.css');
  assert.match(css, /@media print \{[\s\S]*body\[data-print\] > \*:not\(#printArea\)/);
  assert.match(css, /#printArea \.ws-roster-card \{ break-after: page;/);
});

test('Tiskárna: sestavy podle práv a orientace stránky', async () => {
  const { availableReports, pageStyleCss, PRINT_REPORTS } = await import('../public/js/admin/windows/print-center.js');
  const ids = (cols, perms) => availableReports(cols, perms).map((r) => r.id);
  assert.deepEqual(ids(['first_name', 'last_name'], { superadmin: true }), PRINT_REPORTS.map((r) => r.id));
  assert.ok(ids(['first_name', 'last_name'], { accessAdmin: true, canPrint: true }).includes('ws-names'));
  assert.ok(!ids(['first_name'], { accessAdmin: true, canPrint: true }).includes('ws-names'), 'bez příjmení žádný seznam lidí');
  assert.ok(ids([], { canPrint: true }).includes('ws-doors'));
  assert.match(pageStyleCss('landscape'), /size: A4 landscape/);
  assert.match(pageStyleCss('cokoli'), /size: A4 portrait/);
});
