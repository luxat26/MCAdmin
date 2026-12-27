import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { JWT } from 'google-auth-library';
import { config } from '../src/config.js';
import { db, tx, kvGet, kvSet, insertRegistration, deleteRegistration } from '../src/db.js';
import { COLUMN_BY_KEY } from '../src/fields.js';
import { nowLocal } from '../src/validate.js';
import { listViews, saveView, deleteView } from '../src/db/repos/views.repo.js';
import { autoDiscoverExistingSavedViewTabs, writeToExportedViewSheet } from '../src/services/sheets-views.js';
import { adminRouter } from '../src/routes/admin.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';
const run = `v345${Date.now()}`;
const FOREIGN_SHEET = `sheet-${run}`;
const label = (key) => COLUMN_BY_KEY[key].label;

/** Fake Google Sheets: spreadsheetId -> tab title -> rows. No request leaves the process. */
const tabs = new Map();
const fakeGoogleRequest = async ({ method, url, data }) => {
  const u = new URL(url);
  const [, id, rest = ''] = u.pathname.match(/\/spreadsheets\/([^/:]+)(.*)$/);
  if (!tabs.has(id)) tabs.set(id, new Map());
  const sheet = tabs.get(id);
  if (rest === ':batchUpdate') {
    const { title } = data.requests[0].addSheet.properties;
    sheet.set(title, []);
    return { data: { replies: [{ addSheet: { properties: { title, sheetId: sheet.size } } }] } };
  }
  if (rest.startsWith('/values/')) {
    const title = decodeURIComponent(rest.slice(8)).replace(/:clear$/, '').replace(/!A1$/, '').slice(1, -1);
    if (method === 'GET') return { data: { values: sheet.get(title) } };
    sheet.set(title, method === 'PUT' ? data.values : []);
    return { data: {} };
  }
  return { data: { sheets: [...sheet.keys()].map((title, i) => ({ properties: { title, sheetId: i + 1 } })) } };
};

function createUser(name, { columns = [], canExport = 0, role = 'admin', status = 'active' } = {}) {
  const email = `${name}.${run}@test.local`;
  const { lastInsertRowid } = tx(() => db.prepare(`
    INSERT INTO users (email, name, role, status, columns, access_admin, can_export, is_test, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, 1, ?)
  `).run(email, name, role, status, JSON.stringify(columns), canExport, nowLocal()));
  return { id: Number(lastInsertRowid), email };
}

const setUser = (id, column, value) => tx(() => db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(value, id));

async function login(user) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email }),
  });
  assert.equal(res.status, 200);
  return `mc_sid=${(res.headers.get('set-cookie') || '').match(/mc_sid=([^;]+)/)[1]}`;
}

async function api(user, method, url, body, base = BASE) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: user.cookie, 'X-Test-User': String(user.id) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}

const synced = () => kvGet('synced_view_sheets', []);
const setSynced = (list) => kvSet('synced_view_sheets', list);
const makeSynced = (extra) => ({
  id: `${FOREIGN_SHEET}::${String(extra.tabName).toLowerCase()}`, spreadsheetId: FOREIGN_SHEET, sheetId: 1,
  viewId: null, formId: 1, columns: ['first_name', 'last_name'], filters: {}, q: '', sort: 'id', dir: 'asc', rowSnapshots: null,
  ...extra,
});

/** Runs the write phase of the sync over a tab and returns its rows. */
async function syncTabRows(sv, current = []) {
  const sheet = tabs.get(sv.spreadsheetId) || tabs.set(sv.spreadsheetId, new Map()).get(sv.spreadsheetId);
  sheet.set(sv.tabName, current);
  await writeToExportedViewSheet({ sv, actualTabName: sv.tabName, currentSheetRows: current });
  return sheet.get(sv.tabName);
}

test('Issue #345: pohledy a jejich listy v Google Sheets respektují oprávnění a vlastnictví', async (t) => {
  const keys = ['synced_view_sheets', 'unlinked_view_sheet_ids', 'sheets_sync_rev'];
  const previousKv = keys.map((k) => [k, kvGet(k, null)]);
  const previousConfig = { file: config.serviceAccountFile, json: config.serviceAccountJson, sheetId: config.sheetId };
  const previousRequest = JWT.prototype.request;
  const keyFile = path.join(os.tmpdir(), `${run}.json`);
  const userIds = [];
  const regIds = [];
  let server = null;

  try {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const credentials = JSON.stringify({ type: 'service_account', client_email: 'sheets@test.local', private_key: privateKey });
    fs.writeFileSync(keyFile, credentials);
    config.serviceAccountFile = keyFile;
    config.serviceAccountJson = credentials;
    config.sheetId = `primary-${run}`;
    JWT.prototype.request = fakeGoogleRequest;

    const add = (name, opts) => {
      const user = createUser(name, opts);
      userIds.push(user.id);
      return user;
    };
    const boss = add('boss', { role: 'superadmin' });
    const owner = add('owner', { columns: ['first_name', 'last_name', 'city'], canExport: 1 });
    const limited = add('limited', { columns: ['first_name', 'last_name', 'city'] });
    for (const u of [boss, owner, limited]) u.cookie = await login(u);

    // Oba účastníci mají shodné příjmení; liší se jen skrytým sloupcem allergies.
    for (const [first, allergies, city] of [['Alfa', `Orech${run}`, 'Brno'], ['Beta', '', 'Praha']]) {
      regIds.push(insertRegistration({ first_name: first, last_name: run, email: `${first}.${run}@test.local`, city, allergies }));
    }
    const names = (rows) => {
      const col = rows[0].indexOf(label('first_name'));
      const lastCol = rows[0].indexOf(label('last_name'));
      return rows.slice(1).filter((r) => r[lastCol] === run).map((r) => r[col]).sort();
    };

    // Router v tomto procesu, aby export mluvil s falešným Google API.
    const app = express();
    app.use((req, _res, next) => {
      req.user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.get('X-Test-User')));
      next();
    });
    app.use('/api/admin', adminRouter);
    server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const local = `http://127.0.0.1:${server.address().port}`;
    const exportSheet = (user, body) => api(user, 'POST', '/api/admin/export/sheets', { sheetUrl: FOREIGN_SHEET, formId: 1, ...body }, local);

    await t.test('AC1: POST /views nezmění cizí synchronizovaný list a uloží jen povolené sloupce a filtry', async () => {
      const bossView = saveView(boss.id, `Zdravi ${run}`, { columns: ['first_name', 'allergies'] });
      const before = [
        makeSynced({ tabName: `Zdravi ${run}`, viewId: bossView, ownerUserId: boss.id, columns: ['first_name', 'allergies'] }),
        makeSynced({ tabName: `Adhoc ${run}` }),
      ];
      setSynced(before);
      for (const user of [limited, owner]) {
        for (const { tabName } of before) {
          const save = (filters) => api(user, 'POST', '/api/admin/views', {
            name: tabName, config: { formId: 1, columns: ['first_name', 'allergies', 'email'], filters: { city: { values: ['Brno'] }, ...filters } },
          });
          // Zahozený filtr by uložený pohled rozšířil na všechny (#485).
          for (const filters of [{ allergies: { text: 'a' } }, { _payment_color: { values: ['green'] } }, { _email_history: { values: ['1'] } }]) {
            assert.equal((await save(filters)).status, 403);
          }
          assert.ok(!listViews(user.id).some((v) => v.name === tabName));
          const res = await save({ allergies: { text: '' }, _payment_color: { values: [] } });
          assert.equal(res.status, 200);
          assert.deepEqual(synced(), before);
          const saved = listViews(user.id).find((v) => v.id === res.body.id).config;
          assert.deepEqual(saved.columns, ['first_name']);
          assert.deepEqual(saved.filters, { city: { values: ['Brno'] } });
        }
      }
    });

    await t.test('AC1: odvozený filtr platby zůstane tomu, kdo vidí stav platby', async () => {
      setUser(limited.id, 'columns', '["first_name","payment_status"]');
      const res = await api(limited, 'POST', '/api/admin/views', {
        name: `Platby ${run}`, config: { columns: ['first_name'], filters: { _payment_color: { values: ['green'] } } },
      });
      setUser(limited.id, 'columns', '["first_name","last_name","city"]');
      assert.deepEqual(listViews(limited.id).find((v) => v.id === res.body.id).config.filters, { _payment_color: { values: ['green'] } });
    });

    await t.test('Vlastník s exportem i superadmin dál upraví svůj propojený list; bez canExport ne', async () => {
      for (const [user, columns] of [[owner, ['first_name', 'city']], [boss, ['first_name', 'allergies']], [limited, null]]) {
        const name = `Vlastni ${user.id}`;
        const viewId = saveView(user.id, name, { columns: ['last_name'] });
        // Záznam bez ownerUserId = uložený před #345.
        setSynced([makeSynced({ tabName: 'Jiný název listu', viewId, columns: ['last_name'] })]);
        const res = await api(user, 'POST', '/api/admin/views', {
          name, config: { formId: 1, columns: ['first_name', columns?.[1] || 'city'], filters: { city: { values: ['Brno'] } }, q: 'x', sortBy: 'city', sortDir: 'desc' },
        });
        assert.equal(res.body.id, viewId);
        const [sv] = synced();
        if (!columns) {
          assert.deepEqual(sv.columns, ['last_name']);
          continue;
        }
        assert.deepEqual(sv.columns, columns);
        assert.deepEqual([sv.filters, sv.q, sv.sort, sv.dir, sv.ownerUserId], [{ city: { values: ['Brno'] } }, 'x', 'city', 'desc', user.id]);
      }
    });

    await t.test('AC2: DELETE /views/:id cizího pohledu nic neodpojí, vlastník svůj pohled odpojí', async () => {
      const viewId = saveView(boss.id, `Mazani ${run}`, {});
      const before = [makeSynced({ tabName: `Mazani ${run}`, viewId, ownerUserId: boss.id })];
      setSynced(before);
      assert.equal(deleteView(viewId, limited.id), false);
      const denied = await api(limited, 'DELETE', `/api/admin/views/${viewId}`);
      assert.equal(denied.status, 404);
      assert.deepEqual(synced(), before);
      assert.ok(listViews(boss.id).some((v) => v.id === viewId));

      assert.equal((await api(boss, 'DELETE', `/api/admin/views/${viewId}`)).status, 200);
      assert.deepEqual(synced(), []);
      assert.ok(kvGet('unlinked_view_sheet_ids', []).includes(before[0].id));
    });

    await t.test('AC3: export se zakázaným filtrem se odmítne (#344); hledání a řazení podle zakázaného sloupce sync ignoruje', async () => {
      setSynced([]);
      const bossView = saveView(boss.id, `Cizi ${run}`, {});
      const request = { tabName: 'Filtr', columns: 'first_name,last_name,allergies', viewId: bossView, sort: 'allergies' };
      const refused = await exportSheet(owner, { ...request, filters: { allergies: { text: 'orech' }, last_name: { text: run } } });
      assert.equal(refused.status, 403);
      assert.deepEqual(synced(), [], 'odmítnutý export nic nepropojí');
      const res = await exportSheet(owner, { ...request, filters: { last_name: { text: run } } });
      assert.equal(res.status, 200, res.body.error);
      const [sv] = synced();
      assert.deepEqual(Object.keys(sv.filters), ['last_name']);
      assert.equal(sv.ownerUserId, owner.id);
      assert.equal(sv.viewId, null, 'cizí pohled se k exportu nepřipojí');
      assert.deepEqual([...sv.allowedColumns].sort(), ['city', 'first_name', 'last_name']);

      // Zakázaný filtr v uloženém záznamu výběr nerozšíří: list se nezapíše (#485).
      assert.deepEqual(await syncTabRows({ ...sv, filters: { ...sv.filters, allergies: { text: 'orech' } } }), []);
      const rows = await syncTabRows(sv);
      assert.deepEqual(names(rows), ['Alfa', 'Beta']);
      assert.deepEqual(rows[0], ['ID', label('first_name'), label('last_name')]);

      await exportSheet(owner, { tabName: 'Hledani', columns: 'first_name,last_name', q: `Orech${run}` });
      const searched = synced().find((x) => x.tabName === 'Hledani');
      assert.deepEqual(names(await syncTabRows(searched)), []);
    });

    await t.test('Superadmin: export s filtrem i hledáním přes všechny sloupce funguje jako dřív', async () => {
      setSynced([]);
      const viewId = saveView(boss.id, `Bossuv ${run}`, {});
      const res = await exportSheet(boss, {
        tabName: 'Boss', columns: 'first_name,last_name,allergies', viewId, filters: { allergies: { text: 'orech' } }, q: `Orech${run}`,
      });
      assert.equal(res.status, 200, res.body.error);
      const [sv] = synced();
      assert.equal(sv.viewId, viewId);
      const rows = await syncTabRows(sv);
      assert.deepEqual(names(rows), ['Alfa']);
      assert.ok(rows[0].includes(label('allergies')));
    });

    await t.test('Platí aktuální práva vlastníka: odebraný sloupec z listu zmizí, odebraný export sync pozastaví', async () => {
      const sv = makeSynced({ tabName: 'Prava', ownerUserId: owner.id, allowedColumns: ['first_name', 'last_name', 'city'], columns: ['first_name', 'last_name', 'city'] });
      setSynced([sv]);
      const full = await syncTabRows(sv);
      assert.ok(full[0].includes(label('city')));

      setUser(owner.id, 'columns', '["first_name","last_name"]');
      const trimmed = await syncTabRows(sv, full);
      assert.deepEqual(trimmed[0], ['ID', label('first_name'), label('last_name')]);
      assert.ok(!trimmed.some((r) => r.includes('Brno')));

      const pausedAudits = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'view_sync_paused' AND note LIKE '%„Prava“%'").get().n;
      for (const [column, off, on] of [['can_export', 0, 1], ['status', 'disabled', 'active']]) {
        setUser(owner.id, column, off);
        const auditsBefore = pausedAudits();
        assert.deepEqual(await syncTabRows(sv, [['beze změny']]), [['beze změny']]);
        await syncTabRows(synced()[0], [['beze změny']]);
        assert.equal(pausedAudits(), auditsBefore + 1, 'pozastavení se zapíše do auditu jen jednou');
        setUser(owner.id, column, on);
        assert.deepEqual(names(await syncTabRows(sv)), ['Alfa', 'Beta']);
        setSynced([sv]);
      }
      setUser(owner.id, 'columns', '["first_name","last_name","city"]');
    });

    await t.test('Záznamy z doby před #345: superadminův pohled běží dál, neznámý vlastník nic neprozradí', async () => {
      const viewId = saveView(boss.id, `Stary ${run}`, {});
      const legacy = makeSynced({ tabName: 'Stary', viewId, columns: ['first_name', 'last_name', 'allergies'], filters: { allergies: { text: 'orech' } } });
      assert.deepEqual(names(await syncTabRows(legacy)), ['Alfa']);

      const limitedView = saveView(limited.id, `Stary ${run}`, {});
      assert.deepEqual(await syncTabRows({ ...legacy, viewId: limitedView }), [], 'vlastník bez exportu');
      assert.deepEqual(await syncTabRows({ ...legacy, viewId: 999999999 }), [], 'neexistující pohled');

      const adhoc = makeSynced({ tabName: 'Bez pohledu', filters: { last_name: { text: run } } });
      assert.deepEqual(names(await syncTabRows(adhoc)), ['Alfa', 'Beta']);
      assert.deepEqual(await syncTabRows({ ...adhoc, filters: { allergies: { text: 'orech' } } }), [], 'filtr na neexportovaný sloupec');
      assert.deepEqual(await syncTabRows({ ...adhoc, q: `Orech${run}` }), [], 'hledání v neexportovaném sloupci');
    });

    await t.test('autoDiscover propojí jen pohled vlastníka s exportem a přístupem ke sloupcům', async () => {
      setSynced([]);
      const cases = [
        [limited, 'BezExportu', ['first_name'], false],
        [owner, 'CiziSloupec', ['first_name', 'allergies'], false],
        [owner, 'Povoleny', ['first_name', 'city'], true],
        [boss, 'Superadmin', ['first_name', 'allergies'], true],
      ];
      const sheet = new Map();
      tabs.set(config.sheetId, sheet);
      for (const [user, name, columns] of cases) {
        saveView(user.id, `${name} ${run}`, { columns });
        sheet.set(`${name} ${run}`, []);
      }
      const disabled = add('disabled', { columns: ['first_name'], canExport: 1, status: 'disabled' });
      saveView(disabled.id, `Vypnuty ${run}`, { columns: ['first_name'] });
      sheet.set(`Vypnuty ${run}`, []);

      await autoDiscoverExistingSavedViewTabs([]);
      assert.deepEqual(
        synced().map((sv) => [sv.tabName, sv.ownerUserId]).sort(),
        cases.filter((c) => c[3]).map(([user, name]) => [`${name} ${run}`, user.id]).sort()
      );
    });

    await t.test('listViews() přežije poškozený JSON konfigurace', () => {
      const id = saveView(limited.id, `Poskozeny ${run}`, {});
      tx(() => db.prepare("UPDATE saved_views SET config = '{x' WHERE id = ?").run(id));
      assert.deepEqual(listViews(limited.id).find((v) => v.id === id).config, {});
    });
  } finally {
    JWT.prototype.request = previousRequest;
    Object.assign(config, { serviceAccountFile: previousConfig.file, serviceAccountJson: previousConfig.json, sheetId: previousConfig.sheetId });
    fs.rmSync(keyFile, { force: true });
    if (server) { server.closeAllConnections(); server.close(); }
    tx(() => {
      for (const id of regIds) deleteRegistration(id);
      for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
      for (const [key, value] of previousKv) {
        if (value === null) db.prepare('DELETE FROM kv WHERE key = ?').run(key);
        else kvSet(key, value);
      }
    });
  }
});
