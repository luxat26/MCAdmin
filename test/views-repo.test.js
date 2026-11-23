import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { nowLocal } from '../src/validate.js';
import { listViews, saveView, deleteView } from '../src/db/repos/views.repo.js';

// ADR-001: každý DB zápis musí běžet v tx() (BEGIN IMMEDIATE).
function recordBegins(fn) {
  const original = db.exec;
  const begins = [];
  db.exec = function patchedExec(sql, ...rest) {
    if (/^\s*BEGIN IMMEDIATE/i.test(String(sql))) begins.push(sql);
    return original.call(this, sql, ...rest);
  };
  try {
    fn();
  } finally {
    delete db.exec;
  }
  return begins.length;
}

test('views.repo: zápisy běží v tx() (ADR-001)', async (t) => {
  const email = `views.${Date.now()}@example.com`;
  const userId = Number(
    db.prepare("INSERT INTO users (email, name, role, status, created_at) VALUES (?, 'Views Test', 'admin', 'active', ?)").run(email, nowLocal()).lastInsertRowid
  );

  try {
    await t.test('saveView (insert) otevře transakci', () => {
      let id;
      const begins = recordBegins(() => { id = saveView(userId, 'Pohled A', { a: 1 }); });
      assert.equal(begins, 1);
      assert.ok(id > 0);
    });

    await t.test('saveView (update stejného jména) otevře transakci a zachová ID', () => {
      const before = listViews(userId)[0];
      let id;
      const begins = recordBegins(() => { id = saveView(userId, 'Pohled A', { a: 2 }); });
      assert.equal(begins, 1);
      assert.equal(id, before.id);
      assert.deepEqual(listViews(userId)[0].config, { a: 2 });
    });

    await t.test('deleteView otevře transakci a smaže jen vlastní pohled', () => {
      const view = listViews(userId)[0];
      const begins = recordBegins(() => deleteView(view.id, userId + 9999));
      assert.equal(begins, 1);
      assert.equal(listViews(userId).length, 1);
      const begins2 = recordBegins(() => deleteView(view.id, userId));
      assert.equal(begins2, 1);
      assert.equal(listViews(userId).length, 0);
    });
  } finally {
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }
});
