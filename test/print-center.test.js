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
  assert.deepEqual(ids(['first_name', 'last_name', 'accommodation', 'accommodation_house', 'meals', 'diet', 'tshirt_size', 'tshirt_color'], { superadmin: true }), PRINT_REPORTS.map((r) => r.id));
  assert.ok(ids(['first_name', 'last_name'], { accessAdmin: true, canPrint: true }).includes('ws-names'));
  assert.ok(!ids(['first_name'], { accessAdmin: true, canPrint: true }).includes('ws-names'), 'bez příjmení žádný seznam lidí');
  assert.ok(ids([], { canPrint: true }).includes('ws-doors'));
  assert.match(pageStyleCss('landscape'), /size: A4 landscape/);
  assert.match(pageStyleCss('cokoli'), /size: A4 portrait/);
});

test('Ubytování: objekt → pokoj/postel, „Nepřiřazení“ na konci, bez zájemců „Ne“', async () => {
  const { groupAccommodation, renderAccommodationHtml, UNASSIGNED_HOUSE } = await import('../public/js/admin/windows/print-people.js');
  const rows = [
    { first_name: 'Eva', last_name: 'Bílá', accommodation: 'Ano', accommodation_house: 'Sbory', accommodation_bed: 'Pokoj 10 / Lůžko 1' },
    { first_name: 'Jan', last_name: 'Adam', accommodation: 'Ano', accommodation_house: 'Sbory', accommodation_bed: 'Pokoj 2 / Lůžko 1' },
    { first_name: 'Ota', last_name: 'Čech', accommodation: 'Ano', accommodation_house: '' },
    { first_name: 'Iva', last_name: 'Nová', accommodation: 'Ne', accommodation_house: 'Nepotřebuji ubytování' },
    { first_name: 'Petr', last_name: 'Zítek', accommodation: '', accommodation_house: '' },
    { first_name: 'Ája', last_name: 'Dub', accommodation: 'Ano', accommodation_house: 'Domov mládeže', accommodation_bed: '' },
  ];
  const groups = groupAccommodation(rows);
  assert.deepEqual(groups.map((g) => g.house), ['Domov mládeže', 'Sbory', UNASSIGNED_HOUSE]);
  assert.deepEqual(groups[1].rows.map((r) => r.last_name), ['Adam', 'Bílá'], 'Pokoj 2 před Pokoj 10');

  const html = renderAccommodationHtml([{ ...rows[0], first_name: '<img onerror=x>' }], ['first_name', 'last_name', 'accommodation_house'], { signature: true });
  assert.ok(!html.includes('<img') && html.includes('&lt;img'));
  assert.ok(!html.includes('Pokoj / postel'), 'skrytý sloupec se nevypisuje');
  assert.match(html, /<th class="print-sign-col">Podpis<\/th>/);
  assert.equal((html.match(/class="ws-log-group ws-roster-card"/g) || []).length, 1, 'stránka na objekt');
  assert.match(renderAccommodationHtml([], []), /Nikdo nemá zájem/);
});

test('Uložený pohled: URL nese sloupce, filtry, řazení a hledání; render s popisky', async () => {
  const { peopleUrl, availableReports } = await import('../public/js/admin/windows/print-center.js');
  const { renderViewHtml } = await import('../public/js/admin/windows/print-people.js');
  const url = new URL(peopleUrl('view', 7, { columns: ['last_name', 'diet'], filters: { diet: { values: ['Vegan'] } }, sortBy: 'last_name', sortDir: 'desc', q: 'Nov' }), 'http://x');
  assert.equal(url.pathname, '/api/admin/registrations');
  assert.equal(url.searchParams.get('pageSize'), 'all');
  assert.equal(url.searchParams.get('formId'), '7');
  assert.equal(url.searchParams.get('columns'), 'last_name,diet');
  assert.deepEqual(JSON.parse(url.searchParams.get('filters')), { diet: { values: ['Vegan'] } });
  assert.equal(url.searchParams.get('dir'), 'desc');
  assert.equal(url.searchParams.get('q'), 'Nov');
  assert.match(peopleUrl('accommodation', 1), /columns=first_name%2Clast_name%2Caccommodation/);

  const html = renderViewHtml([{ last_name: 'Nová', _payment_color: 'red' }], ['last_name', '_payment_color'], [{ key: 'last_name', label: 'Příjmení' }]);
  assert.match(html, /<th>Příjmení<\/th>/);
  assert.ok(!html.includes('red'), 'interní klíče s podtržítkem se netisknou');
  assert.match(renderViewHtml([], ['last_name'], []), /žádný záznam/);

  const ids = (cols, perms) => availableReports(cols, perms).map((r) => r.id);
  assert.ok(ids(['first_name', 'last_name', 'accommodation', 'accommodation_house'], { accessAdmin: true, canPrint: true }).includes('accommodation'));
  assert.ok(!ids(['first_name', 'last_name'], { accessAdmin: true, canPrint: true }).includes('accommodation'), 'bez objektu žádné ubytování');
  assert.ok(!ids(['first_name', 'last_name', 'accommodation_house'], { canPrint: true }).includes('view'), 'bez Administrativy žádné registrace');
  assert.match(read('public/admin.html'), /id="printViewSelect"[^>]*onchange="setPrintView\(this\.value\)"/);
});

test('Kuchyně: počty jídel po dnech, rozpad podle diety, výběr obědů a seznam diet', async () => {
  const k = await import('../public/js/admin/windows/print-kitchen.js');
  const rows = [
    { first_name: 'Eva', last_name: 'Bílá', diet: 'Vegetariánská', meals: 'Pátek (O, V), Sobota (S)', lunch_friday: 'Mac and cheese', allergies: '' },
    { first_name: 'Jan', last_name: 'Adam', diet: 'Bez omezení', meals: 'Pátek (S, O), Sobota (S)', lunch_friday: 'Kuličky', allergies: 'ořechy <b>' },
    { first_name: 'Ota', last_name: 'Čech', diet: 'Bez omezení', meals: '', sobotar_meals: 'Ano, oběd i večeře' },
    { first_name: 'Iva', last_name: 'Nová', diet: 'Bezlepková', meals: '' },
  ];
  const { days, diets } = k.countMeals(rows);
  assert.deepEqual(days.map((d) => d.day), ['Pátek', 'Sobota']);
  assert.deepEqual(days[0].meals.map((m) => [m.label, m.total]), [['Snídaně', 1], ['Oběd', 2], ['Večeře', 1]]);
  assert.deepEqual(days[1].meals.map((m) => [m.label, m.total]), [['Snídaně', 2], ['Oběd', 1], ['Večeře', 1]], 'sobotář se počítá');
  assert.deepEqual(days[0].meals[1].byDiet, { Vegetariánská: 1, 'Bez omezení': 1 });
  assert.equal(days[0].meals[1].dishes.length, 2);
  assert.ok(!diets.some((d) => d.label === 'Bezlepková'), 'kdo nemá jídlo, se do diet nepočítá');

  const counts = k.renderKitchenCountsHtml(rows, ['diet', 'meals']);
  assert.match(counts, /Počty jídel po dnech/);
  assert.match(counts, /Počty podle diety/);
  assert.ok(!k.renderKitchenCountsHtml(rows, ['meals']).includes('Počty podle diety'), 'bez sloupce diety bez rozpadu');
  assert.match(k.renderKitchenCountsHtml([], []), /Nikdo nemá objednané jídlo/);

  assert.deepEqual(k.groupSpecialDiets(rows).map((g) => [g.diet, g.rows.map((r) => r.last_name)]),
    [['Bez omezení', ['Adam']], ['Bezlepková', ['Nová']], ['Vegetariánská', ['Bílá']]]);
  const list = k.renderDietListHtml(rows, ['first_name', 'last_name', 'allergies'], { signature: true });
  assert.ok(!list.includes('<b>ořechy') && list.includes('ořechy &lt;b&gt;'));
  assert.match(list, /Alergie a omezení/);
  assert.ok(!k.renderDietListHtml(rows, ['first_name', 'last_name']).includes('Alergie a omezení'), 'skrytý sloupec alergií se nevypíše');
});

test('Trička: matice velikost × barva se součty, jen objednaná', async () => {
  const k = await import('../public/js/admin/windows/print-kitchen.js');
  const rows = [
    { tshirt_wanted: 'Ano', tshirt_size: 'L', tshirt_color: 'Zelené' },
    { tshirt_wanted: 'Ano', tshirt_size: 'S', tshirt_color: 'Bílé' },
    { tshirt_wanted: 'Ano', tshirt_size: 'S', tshirt_color: 'Zelené' },
    { tshirt_wanted: 'Ne', tshirt_size: 'M', tshirt_color: 'Bílé' },
    { tshirt_wanted: 'Ano', tshirt_size: '', tshirt_color: 'Bílé' },
  ];
  const m = k.tshirtMatrix(rows, ['tshirt_wanted', 'tshirt_size', 'tshirt_color']);
  assert.deepEqual(m.rows.map((r) => r.size), ['S', 'L', 'Neuvedeno']);
  assert.deepEqual(m.colors, ['Bílé', 'Zelené']);
  assert.equal(m.rows[0].total, 2);
  const html = k.renderTshirtMatrixHtml(rows, ['tshirt_wanted', 'tshirt_size', 'tshirt_color']);
  assert.match(html, /<tr class="print-total"><th>Celkem<\/th><td class="print-num">2<\/td><td class="print-num">2<\/td><td class="print-num"><b>4<\/b>/);
  assert.equal(k.tshirtMatrix(rows, ['tshirt_size', 'tshirt_color']).rows.reduce((n, r) => n + r.total, 0), 5, 'bez sloupce zájmu každý s velikostí/barvou');
  assert.match(k.renderTshirtMatrixHtml([], []), /Nikdo si neobjednal/);

  const { availableReports, peopleUrl } = await import('../public/js/admin/windows/print-center.js');
  const ids = (cols) => availableReports(cols, { accessAdmin: true, canPrint: true }).map((r) => r.id);
  assert.ok(ids(['meals']).includes('kitchen-counts'));
  assert.ok(!ids(['meals']).includes('kitchen-diets'), 'seznam diet jen se jménem a příjmením');
  assert.ok(ids(['first_name', 'last_name', 'allergies']).includes('kitchen-diets'));
  assert.ok(ids(['tshirt_size', 'tshirt_color']).includes('tshirts'));
  assert.ok(!ids(['tshirt_size']).includes('tshirts'));
  assert.match(peopleUrl('tshirts', 1), /columns=tshirt_wanted%2Ctshirt_size%2Ctshirt_color/);
});
