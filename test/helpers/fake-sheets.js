// In-memory Google Sheets for tests; no request leaves the process.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { JWT } from 'google-auth-library';
import { config } from '../../src/config.js';
import { db, tx, kvGet, kvSet } from '../../src/db.js';
import { nowLocal } from '../../src/validate.js';
import { enqueueSheetsJob } from '../../src/services/sheets-client.js';
import { stopSyncScheduler } from '../../src/sheets.js';

// A run that outlives its test must never reach the real Google API.
JWT.prototype.request = async () => { throw new Error('Test nesmí volat Google API'); };

const run = `sheets${Date.now()}`;
export const PRIMARY = `primary-${run}`;
export const FOREIGN = `foreign-${run}`;
export const MISSING_FILE = path.join(os.tmpdir(), `${run}-missing.json`);
const KV_KEYS = ['synced_view_sheets', 'unlinked_view_sheet_ids', 'sheets_sync_rev', 'sync_status'];

const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
});
export const CREDENTIALS = JSON.stringify({ type: 'service_account', client_email: 'sheets@test.local', private_key: privateKey });

const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** In-memory Google Sheets with real grid limits; no request leaves the process. */
class FakeSheets {
  constructor() {
    this.files = new Map();
    this.calls = [];
    /** Kind of the request to reject, or (kind, file) => Error | null. */
    this.fail = null;
    this.gates = [];
    this.nextId = 1;
  }

  add(file, title, { rows = [], columnCount = 26, rowCount = 1000 } = {}) {
    if (!this.files.has(file)) this.files.set(file, []);
    const tab = { sheetId: this.nextId++, title, columnCount, rowCount, rows: rows.map((r) => [...r]) };
    this.files.get(file).push(tab);
    return tab;
  }

  tab(file, title) {
    const found = (this.files.get(file) || []).find((t) => t.title.toLowerCase() === title.toLowerCase());
    if (!found) throw new Error(`Unable to parse range: ${title}`);
    return found;
  }

  range(file, a1) {
    const [, title, from = '', row = '1', to = ''] = a1.match(/^'(.*)'(?:!([A-Z]+)(\d+)(?::([A-Z]+))?)?$/);
    return { tab: this.tab(file, title.replaceAll("''", "'")), col: from ? colIndex(from) : 0, row: Number(row) - 1, lastCol: to ? colIndex(to) : Infinity };
  }

  clear(file, a1) {
    const { tab, col, row, lastCol } = this.range(file, a1);
    assert.ok(row < tab.rowCount && col < tab.columnCount, `clear mimo mřížku: ${a1}`);
    tab.rows = tab.rows.map((r, i) => (i < row ? r : r.map((v, j) => (j >= col && j <= lastCol ? '' : v))));
  }

  write(file, a1, values) {
    const { tab, col, row } = this.range(file, a1);
    if (row + values.length > tab.rowCount || values.some((r) => col + r.length > tab.columnCount)) {
      throw new Error(`Range (${a1}) exceeds grid limits`);
    }
    values.forEach((r, i) => {
      const target = (tab.rows[row + i] ??= []);
      r.forEach((v, j) => { target[col + j] = v; });
    });
  }

  request = async ({ method, url, data }) => {
    const [, file, rest] = new URL(url).pathname.match(/\/spreadsheets\/([^/:]+)(.*)$/);
    const kind = rest === ':batchUpdate' ? Object.keys(data.requests[0])[0]
      : rest.startsWith('/values') ? `${method} ${rest.match(/:(\w+)$/)?.[1] ?? 'values'}` : 'meta';
    this.calls.push({ file, kind, data });
    const gate = this.gates.find((g) => !g.used && g.match(kind, file));
    if (gate) {
      gate.used = true;
      gate.arrive();
      await gate.opened;
    }
    const error = typeof this.fail === 'function' ? this.fail(kind, file) : this.fail === kind && new Error(`fake ${kind} failure`);
    if (error) throw error;
    const a1 = decodeURIComponent(rest.replace(/^\/values\//, '').replace(/:(clear|append)$/, ''));
    if (kind === 'meta') {
      return { data: { sheets: (this.files.get(file) || []).map(({ sheetId, title, rowCount, columnCount }) => ({ properties: { sheetId, title, gridProperties: { rowCount, columnCount } } })) } };
    }
    if (kind === 'addSheet') {
      const { sheetId, title, rowCount, columnCount } = this.add(file, data.requests[0].addSheet.properties.title);
      return { data: { replies: [{ addSheet: { properties: { sheetId, title, gridProperties: { rowCount, columnCount } } } }] } };
    }
    if (kind === 'appendDimension' || kind === 'deleteDimension') {
      for (const { appendDimension: a, deleteDimension: d } of data.requests) {
        const tab = this.files.get(file).find((t) => t.sheetId === (a ?? d.range).sheetId);
        if (a) tab[a.dimension === 'ROWS' ? 'rowCount' : 'columnCount'] += a.length;
        else tab.rows.splice(d.range.startIndex, 1);
      }
      return { data: {} };
    }
    if (kind === 'GET values') return { data: { values: this.range(file, a1).tab.rows.map((r) => [...r]) } };
    if (kind === 'PUT values') this.write(file, a1, data.values);
    else if (kind === 'POST clear') this.clear(file, a1);
    else if (kind === 'POST batchClear') data.ranges.forEach((r) => this.clear(file, r));
    else if (kind === 'POST append') { const { tab } = this.range(file, a1); tab.rows.push(...data.values); }
    else if (kind === 'POST batchUpdate') data.data.forEach((d) => this.write(file, d.range, d.values));
    else throw new Error(`neznámý požadavek ${kind}`);
    return { data: {} };
  };

  /** Holds back the next matching request: `await gate.reached`, then `gate.open()`. */
  hold(match) {
    const gate = { match, used: false };
    gate.reached = new Promise((resolve) => { gate.arrive = resolve; });
    gate.opened = new Promise((resolve) => { gate.open = resolve; });
    this.gates.push(gate);
    return gate;
  }

  kinds() { return this.calls.map((c) => c.kind); }
}

export const filled = (tab) => tab.rows.map((r) => r.filter((v) => v !== '')).filter((r) => r.length);

/** Runs a test against FakeSheets with made-up credentials and restores the DB, config and transport. */
export async function withSheets(fn) {
  const previousKv = KV_KEYS.map((k) => [k, kvGet(k, null)]);
  const previousConfig = Object.fromEntries(['serviceAccountFile', 'serviceAccountJson', 'sheetId', 'sheetTab', 'disableSheetsSync'].map((k) => [k, config[k]]));
  const previousRequest = JWT.prototype.request;
  const fake = new FakeSheets();
  const cleanups = [];
  try {
    Object.assign(config, { serviceAccountFile: MISSING_FILE, serviceAccountJson: CREDENTIALS, sheetId: PRIMARY });
    JWT.prototype.request = fake.request;
    kvSet('synced_view_sheets', []);
    kvSet('unlinked_view_sheet_ids', []);
    const userId = Number(tx(() => db.prepare(`
      INSERT INTO users (email, name, role, status, columns, access_admin, can_export, is_test, created_at)
      VALUES (?, 'Test Sheets', 'superadmin', 'active', '[]', 1, 1, 1, ?)
    `).run(`${run}.${Math.random()}@test.local`, nowLocal())).lastInsertRowid);
    cleanups.push(() => db.prepare('DELETE FROM users WHERE id = ?').run(userId));
    await fn({ fake, userId, cleanups });
  } finally {
    for (const gate of fake.gates) gate.open();
    stopSyncScheduler();
    await enqueueSheetsJob(() => {});
    JWT.prototype.request = previousRequest;
    Object.assign(config, previousConfig);
    for (const cleanup of cleanups.reverse()) cleanup();
    tx(() => {
      for (const [key, value] of previousKv) {
        if (value === null) db.prepare('DELETE FROM kv WHERE key = ?').run(key);
        else kvSet(key, value);
      }
    });
  }
}

export const syncedView = (userId, spreadsheetId, tabName, columns = ['first_name']) => ({
  id: `${spreadsheetId}::${tabName.toLowerCase()}`, spreadsheetId, tabName, sheetId: 1, viewId: null, ownerUserId: userId,
  formId: 1, columns, filters: {}, q: '', sort: 'id', dir: 'asc', rowSnapshots: null,
});
