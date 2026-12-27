// Issue #485: a synced sheet holds exactly the rows its view shows; a filter that cannot be evaluated pauses it.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../src/config.js';
import {
  db, tx, kvGet, kvSet, createForm, deleteForm, insertRegistration, deleteRegistration, createCustomField, deleteCustomField,
} from '../src/db.js';
import { COLUMN_KEYS } from '../src/fields.js';
import { hasForbiddenFilter } from '../src/domain/view-permissions.js';
import { recordEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { recordLiveMailCampaign } from '../src/db/repos/live-mail.repo.js';
import { saveView, listViews } from '../src/db/repos/views.repo.js';
import { nowLocal } from '../src/validate.js';
import { runSync, sheetsStatus } from '../src/sheets.js';
import { adminRouter } from '../src/routes/admin.js';
import { FOREIGN, filled, withSheets } from './helpers/fake-sheets.js';

const run = `v485${Date.now()}`;
const PEOPLE = [
  { first_name: 'Alfa', city: 'Brno', gender: 'Žena', birth_date: '2000-01-10', total_price: '1700', payment_status: 'Zaplaceno', allergies: 'Celiakie, pyl' },
  { first_name: 'Beta', city: 'Praha', gender: 'Muž', birth_date: '1980-01-10', total_price: '900', payment_status: 'Čeká na platbu' },
  { first_name: 'Gama', city: '', gender: 'Muž', birth_date: '2015-05-05', total_price: '300', payment_status: 'Čeká na platbu' },
  { first_name: 'Delta', city: 'Ostrava', gender: '', birth_date: '', total_price: '', payment_status: '' },
];

/** Admin API in this process (so it talks to the fake Google), a temporary edition with PEOPLE and a sent message each. */
const withViews = (fn) => withSheets(async ({ fake, userId, cleanups }) => {
  config.disableSheetsSync = false;
  kvSet('sync_status', {});
  const formId = createForm({ slug: `${run}${cleanups.length}${Math.floor(Math.random() * 1e6)}`, title: `Filtry ${run}` });
  cleanups.push(() => deleteForm(formId));
  const add = (person) => {
    const id = insertRegistration({ last_name: run, email: `${person.first_name}.${run}${Math.random()}@test.local`, ...person }, { formId });
    cleanups.push(() => deleteRegistration(id));
    return id;
  };
  const ids = PEOPLE.map(add);
  tx(() => db.prepare("UPDATE registrations SET created_at = '2020-01-01 10:00:00' WHERE id = ?").run(ids[1]));
  tx(() => db.prepare("UPDATE registrations SET internal_note = 'tajemstvi' WHERE id = ?").run(ids[2]));
  // Only history rows; nothing is sent.
  const mail = (id) => {
    const { campaignId } = recordEmailCampaign({ templateKey: 'welcome', subject: `Mail ${run}`, simulated: true, items: [{ registrationId: id, recipientEmail: `${id}@test.local`, status: 'sent' }] });
    cleanups.push(() => {
      db.prepare('DELETE FROM email_logs WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM email_campaigns WHERE id = ?').run(campaignId);
    });
  };
  const live = (id) => {
    const { campaignId } = recordLiveMailCampaign({ templateKey: 'info', subject: `Live ${run}`, items: [{ registrationId: id, body: 'x' }] });
    cleanups.push(() => {
      db.prepare('DELETE FROM live_mail_messages WHERE campaign_id = ?').run(campaignId);
      db.prepare('DELETE FROM live_mail_campaigns WHERE id = ?').run(campaignId);
    });
  };
  mail(ids[0]);
  live(ids[1]);

  const app = express();
  app.use((req, _res, next) => {
    req.user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.get('X-Test-User')));
    next();
  });
  app.use('/api/admin', adminRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const as = (user) => async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Test-User': String(user) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const addAdmin = (columns, extra = {}) => {
    const flags = { can_email: 0, can_live_mail: 0, ...extra };
    const id = Number(tx(() => db.prepare(`
      INSERT INTO users (email, name, role, status, columns, access_admin, can_export, can_email, can_live_mail, is_test, created_at)
      VALUES (?, 'Test 485', 'admin', 'active', ?, 1, 1, ?, ?, 1, ?)
    `).run(`${run}.${Math.random()}@test.local`, JSON.stringify(columns), flags.can_email, flags.can_live_mail, nowLocal())).lastInsertRowid);
    cleanups.push(() => db.prepare('DELETE FROM users WHERE id = ?').run(id));
    return id;
  };
  /** Rows of the view in the app; the same query as the registrations grid. */
  const shown = async (user, { filters = {}, q = '', sort = 'id', dir = 'asc' } = {}) => {
    const qs = new URLSearchParams({ formId, pageSize: 'all', filters: JSON.stringify(filters), q, sort, dir });
    const { body } = await as(user)('GET', `/registrations?${qs}`);
    return body.rows.map((r) => String(r.seq_id));
  };
  const exportSheet = (user, tabName, view = {}) => as(user)('POST', '/export/sheets', {
    sheetUrl: FOREIGN, tabName, formId, columns: 'first_name', filters: {}, q: '', sort: 'id', dir: 'asc', ...view,
  });
  const sheet = (tabName) => fake.tab(FOREIGN, tabName).rows.slice(1).map((r) => r[0]).filter(Boolean);
  const stored = (tabName) => kvGet('synced_view_sheets', []).find((sv) => sv.tabName === tabName);
  const audits = (tabName) => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'view_sync_paused' AND note LIKE ?").get(`%„${tabName}“%`).n;
  try {
    await fn({ fake, userId, formId, ids, add, mail, live, as, addAdmin, shown, exportSheet, sheet, stored, audits });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('#485 pohled, export i synchronizace mají u každého druhu filtru stejné řádky ve stejném pořadí', () => withViews(async ({ userId, shown, exportSheet, sheet, stored }) => {
  const cases = {
    bez: [{}, 4],
    hodnota: [{ filters: { gender: { values: ['Žena'] } } }, 1],
    'víc hodnot': [{ filters: { city: { values: ['Brno', 'Ostrava'] } } }, 2],
    pole: [{ filters: { city: ['Praha'] } }, 1],
    'jen prázdné': [{ filters: { city: { includeEmpty: true, values: [] }, gender: { values: ['Muž'] }, allergies: { mode: 'empty' } } }, 2],
    'hodnota nebo prázdné': [{ filters: { gender: { values: ['Žena'], includeEmpty: true } } }, 2],
    prázdné: [{ filters: { city: { mode: 'empty' } } }, 1],
    vyplněné: [{ filters: { city: { mode: 'not_empty' } } }, 3],
    text: [{ filters: { allergies: { text: 'CELIAKIE' } } }, 1],
    neobsahuje: [{ filters: { city: { mode: 'not_contains', text: 'brno,praha' } } }, 2],
    'začíná na': [{ filters: { city: { mode: 'starts_with', text: 'o' } } }, 1],
    ceny: [{ filters: { total_price: { ranges: [{ from: 0, to: 500 }, { from: 1000, to: 2000 }] } } }, 2],
    'cena nebo prázdná': [{ filters: { total_price: { ranges: [{ from: 0, to: 500 }], includeEmpty: true } } }, 2],
    data: [{ filters: { birth_date: { ranges: [{ from: '1979-01-01', to: '2001-01-01' }] } } }, 2],
    věk: [{ filters: { birth_date: { rangeMode: 'age', ranges: [{ from: 18, to: 99 }] } } }, 2],
    'více sloupců': [{ filters: { gender: { values: ['Muž'] }, city: { values: ['Praha'] } } }, 1],
    'barva platby': [{ filters: { _payment_color: { values: ['green'] } } }, 1],
    'platba po splatnosti': [{ filters: { _payment_color: { values: ['red'] } } }, 1],
    'pošta dostali': [{ filters: { _email_history: { mode: 'sent', values: [`subj:Mail ${run}`] } } }, 1],
    'pošta nedostali': [{ filters: { _email_history: { mode: 'not_sent', values: ['tpl:welcome'] } } }, 3],
    'Live dostali': [{ filters: { _live_mail_history: { mode: 'sent', values: [`subj:Live ${run}`] } } }, 1],
    'Live nedostali': [{ filters: { _live_mail_history: { mode: 'not_sent', values: ['__any__'] } } }, 3],
    hledání: [{ q: 'praha' }, 1],
    'hledání jména': [{ q: `alfa ${run}` }, 1],
    'hledání čísla přihlášky': [{ q: '4' }],
    'hledání v poznámce': [{ q: 'tajemstvi' }, 1],
    'hledání a filtr': [{ q: run, filters: { gender: { values: ['Muž'] } } }, 2],
    'řazení textu': [{ sort: 'city', dir: 'desc' }, 4],
    'řazení data': [{ sort: 'birth_date' }, 4],
    'řazení podle pošty': [{ sort: '_email_history', dir: 'desc' }, 4],
    'řazení podle poznámky': [{ sort: 'internal_note' }, 4],
  };
  const expected = {};
  for (const [name, [view, count]] of Object.entries(cases)) {
    expected[name] = await shown(userId, view);
    assert.equal(expected[name].length, count ?? expected[name].length, `${name}: pohled`);
    assert.ok(expected[name].length, name);
    const res = await exportSheet(userId, name, view);
    assert.equal(res.status, 200, res.body.error);
    assert.deepEqual(sheet(name), expected[name], `${name}: export`);
  }
  await runSync();
  for (const name of Object.keys(cases)) {
    assert.deepEqual(sheet(name), expected[name], `${name}: synchronizace`);
    assert.equal(stored(name).paused, undefined, name);
  }
}));

test('#485 účastník, který přestane filtru odpovídat, z listu zmizí a z databáze ne; po návratu je zpět', () => withViews(async ({ fake, userId, ids, exportSheet, sheet }) => {
  const city = (value) => tx(() => db.prepare('UPDATE registrations SET city = ? WHERE id = ?').run(value, ids[0]));
  await exportSheet(userId, 'Brno', { filters: { city: { values: ['Brno'] } }, columns: 'first_name,city' });
  fake.tab(FOREIGN, 'Brno').rows[1][2] = 'Přepsáno v listu';
  const deleted = () => db.prepare('SELECT COUNT(*) AS n FROM deleted_registrations').get().n;
  const before = deleted();
  city('Praha');
  await runSync();
  assert.deepEqual(sheet('Brno'), []);
  assert.deepEqual([db.prepare('SELECT city FROM registrations WHERE id = ?').get(ids[0]).city, deleted()], ['Praha', before]);
  city('Brno');
  await runSync();
  assert.deepEqual(sheet('Brno'), ['1']);
  assert.equal(fake.tab(FOREIGN, 'Brno').rows[1][2], 'Brno');
}));

test('#485 smazaná otázka: list s vlastníkem zůstane beze změny a Servis ukáže důvod; nový filtr ho obnoví', () => withViews(async (ctx) => {
  const { fake, userId, formId, ids, add, as, addAdmin, shown, exportSheet, sheet, stored, audits } = ctx;
  for (const answered of [true, false]) {
    const name = `Otázka ${answered} ${run}`;
    const key = createCustomField({ label: `Otazka ${answered} ${run}`, formId });
    const owner = answered ? userId : addAdmin(['first_name', 'last_name', 'city', key]);
    if (answered) tx(() => db.prepare(`UPDATE registrations SET "${key}" = 'Ano' WHERE id = ?`).run(ids[0]));
    const filters = { [key]: answered ? { values: ['Ano'] } : { mode: 'empty' }, city: { values: ['Brno'] } };
    const viewId = saveView(owner, name, { formId, columns: ['first_name', key], filters, sortBy: 'id' });
    assert.equal((await exportSheet(owner, name, { viewId, filters, columns: `first_name,${key}` })).status, 200);
    await exportSheet(owner, `Bez ${name}`, { columns: `first_name,${key}` });
    const before = structuredClone(filled(fake.tab(FOREIGN, name)));
    assert.deepEqual(sheet(name), await shown(owner, { filters }));
    assert.ok(before.length > 1);

    assert.equal(deleteCustomField(key, { formId }).removed, true);
    add({ first_name: `Nova${answered}`, city: 'Brno' });
    for (let i = 0; i < 2; i += 1) await runSync();
    assert.deepEqual(filled(fake.tab(FOREIGN, name)), before, 'nikdo nepřibyl a list není prázdný');
    assert.equal(stored(name).paused, true);
    assert.equal(audits(name), 1);
    const status = sheetsStatus().pausedViews.find((v) => v.tabName === name);
    assert.match(status.reason, /otázk/);
    assert.ok(!JSON.stringify(status).includes(key));
    assert.deepEqual(sheet(`Bez ${name}`), await shown(owner), 'list bez filtru běží dál');

    // The saved view must not widen either: it keeps the filter and shows nobody until the filter is removed.
    const { config: view } = listViews(owner).find((v) => v.id === viewId);
    assert.deepEqual([view.filters, view.columns], [filters, ['first_name']]);
    assert.deepEqual(await shown(owner, view), []);
    assert.equal((await exportSheet(owner, 'Znovu', { filters: view.filters })).status, 403);
    const targets = await as(owner)('GET', `/registrations?formId=${formId}&mailTargets=1&filters=${encodeURIComponent(JSON.stringify(view.filters))}`);
    assert.deepEqual(targets.body.mailTargets?.matchedIds ?? [], [], 'rozesílka z pohledu nemá příjemce');

    // The view cannot be saved with the dead filter and the sheet stays paused; with a working filter it resumes.
    assert.equal((await as(owner)('POST', '/views', { name, config: view })).status, 403);
    await runSync();
    assert.deepEqual([filled(fake.tab(FOREIGN, name)), stored(name).paused], [before, true]);
    const next = { city: { values: ['Brno'] } };
    await as(owner)('POST', '/views', { name, config: { ...view, filters: next } });
    await runSync();
    assert.deepEqual(sheet(name), await shown(owner, { filters: next }));
    assert.deepEqual([stored(name).paused, stored(name).pausedReason], [undefined, undefined]);
    assert.ok(!sheetsStatus().pausedViews.some((v) => v.tabName === name));
  }
}));

test('#485 práva vlastníka: filtr, který už nesmí vyhodnotit, list pozastaví a po vrácení práva zase zapíše', () => withViews(async ({ fake, as, add, addAdmin, shown, exportSheet, sheet, stored }) => {
  const set = (id, column, value) => tx(() => db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(value, id));
  const all = JSON.stringify(COLUMN_KEYS);
  const cases = [
    ['Sloupec', { city: { values: ['Praha'] } }, 'columns', '["first_name"]', all],
    ['Platba', { _payment_color: { values: ['green'] } }, 'columns', '["first_name"]', all],
    ['Pošta', { _email_history: { mode: 'sent', values: ['__any__'] } }, 'can_email', 0, 1],
    ['Pošta předmět', { _email_history: { mode: 'sent', values: [`subj:Mail ${run}`] } }, 'columns', '["first_name"]', all],
    ['Live', { _live_mail_history: { mode: 'sent', values: ['__any__'] } }, 'can_live_mail', 0, 1],
    ['Live předmět', { _live_mail_history: { mode: 'sent', values: [`subj:Live ${run}`] } }, 'columns', '["first_name"]', all],
  ];
  for (const [name, filters, column, off, on] of cases) {
    const owner = addAdmin(COLUMN_KEYS, { can_email: 1, can_live_mail: 1 });
    assert.equal((await exportSheet(owner, name, { filters })).status, 200, name);
    const before = structuredClone(filled(fake.tab(FOREIGN, name)));
    assert.equal(before.length, 2, name);
    set(owner, column, off);
    add({ first_name: `Navic ${name}` });
    await runSync();
    assert.deepEqual(filled(fake.tab(FOREIGN, name)), before, name);
    assert.equal(stored(name).paused, true, name);
    assert.deepEqual(await shown(owner, { filters }), [], name);
    assert.equal((await as(owner)('POST', '/views', { name, config: { filters } })).status, 403, name);
    assert.deepEqual(listViews(owner), [], name);
    set(owner, column, on);
    await runSync();
    assert.equal(stored(name).paused, undefined, name);
    assert.deepEqual(sheet(name), await shown(owner, { filters }), name);
  }
}));

test('#485 odeslaná zpráva nebo uplynutí splatnosti změní list i bez úpravy registrací', () => withViews(async ({ fake, userId, ids, mail, live, shown, exportSheet, sheet }) => {
  const views = {
    Pošta: { _email_history: { mode: 'not_sent', values: ['__any__'] } },
    Live: { _live_mail_history: { mode: 'not_sent', values: ['__any__'] } },
    Splatnost: { _payment_color: { values: ['red'] } },
  };
  for (const [name, filters] of Object.entries(views)) await exportSheet(userId, name, { filters });
  await runSync();
  assert.equal((await runSync({ force: false })).skipped, true, 'beze změny se nic neposílá');
  const changes = {
    Pošta: () => mail(ids[2]),
    Live: () => live(ids[2]),
    Splatnost: () => db.prepare("UPDATE registrations SET created_at = '2020-01-01 10:00:00' WHERE id = ?").run(ids[2]),
  };
  for (const [name, change] of Object.entries(changes)) {
    const before = sheet(name);
    change();
    assert.notEqual((await runSync({ force: false })).skipped, true, name);
    assert.notDeepEqual(sheet(name), before, name);
    assert.deepEqual(sheet(name), await shown(userId, { filters: views[name] }), name);
    assert.equal((await runSync({ force: false })).skipped, true, `${name}: dál už nic`);
  }

  // A sheet that cannot be written waits for a change or a manual run instead of retrying every minute (#370).
  fake.fail = (kind, file) => (file === FOREIGN ? Object.assign(new Error('zakázáno'), { statusCode: 403 }) : null);
  mail(ids[3]);
  assert.equal((await runSync({ force: false })).lastResult, 'error');
  assert.equal((await runSync({ force: false })).skipped, true);
}));

test('#485 hasForbiddenFilter: aktivní filtr podle neexistující otázky nejde vyhodnotit ani superadminovi', () => {
  for (const perms of [{ columns: ['city'], superadmin: false }, { columns: COLUMN_KEYS, superadmin: true }]) {
    assert.equal(hasForbiddenFilter({ smazana_otazka: ['x'] }, perms), true);
    assert.equal(hasForbiddenFilter({ _neznamy: { values: ['x'] } }, perms), true);
    assert.equal(hasForbiddenFilter({ smazana_otazka: { text: ' ' }, city: ['Brno'] }, perms), false);
  }
});
