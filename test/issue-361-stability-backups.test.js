import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { config } from '../src/config.js';
import { loadUser, parseCookies, permissions } from '../src/auth.js';
import { db, tx } from '../src/db.js';
import { createUserSession, deleteUserById, deleteUserSessions } from '../src/db/repos/users.repo.js';
import { createFeedbackTicket, deleteFeedbackTicket } from '../src/db/repos/feedback.repo.js';
import { adminRouter } from '../src/routes/admin.js';
import { feedbackRouter } from '../src/routes/admin/feedback.routes.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

async function devLoginCookie(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email })
  });
  assert.equal(res.status, 200, `Dev login pro ${email} selhal`);
  const sidMatch = (res.headers.get('set-cookie') || '').match(/mc_sid=([^;]+)/);
  assert.ok(sidMatch, 'Chybí session cookie mc_sid');
  return `mc_sid=${sidMatch[1]}`;
}

async function withServer(app, fn) {
  const srv = await new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
  const addr = srv.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

test('auth-policy: GET /api/me s poškozenou Cookie vrátí 200 a parseCookies zachová platné cookies', async () => {
  const res = await fetch(`${BASE}/api/me`, {
    headers: { Cookie: 'bad=%E0%A4%A' }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.user, null);

  const resMixed = await fetch(`${BASE}/api/me`, {
    headers: { Cookie: 'bad=%E0%A4%A; mc_admin=ok' }
  });
  assert.equal(resMixed.status, 200);

  assert.deepEqual(
    parseCookies({ headers: { cookie: 'bad=%E0%A4%A; mc_admin=ok; encoded=a%20b' } }),
    { bad: '%E0%A4%A', mc_admin: 'ok', encoded: 'a b' }
  );
});

test('auth-policy: permissions() nevyhodí TypeError při ne-polovém user.columns', () => {
  for (const badColumns of ['{}', '123', 'null', '"text"', 'invalid-json']) {
    const perms = permissions({ status: 'active', role: 'admin', columns: badColumns });
    assert.deepEqual(perms.columns, [], `columns=${badColumns} musí vrátit prázdné pole`);
  }
});

test('system.routes: GET /api/admin/backups/:name/:file funguje s tečkovou složkou v config.backupDir', async () => {
  const prevBackupDir = config.backupDir;
  const dotDir = fs.mkdtempSync(path.join(os.tmpdir(), '.tmp-backups-'));
  const backupName = '2026-12-31_100000-test';
  const fileName = 'registrace.json';
  const stamp = Date.now();
  const backupUserEmail = `backup-dotfile-${stamp}@test.local`;
  const noPermUserEmail = `no-backup-${stamp}@test.local`;
  const tokenAllowed = crypto.randomBytes(16).toString('hex');
  const tokenForbidden = crypto.randomBytes(16).toString('hex');
  const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

  let allowedUserId = null;
  let forbiddenUserId = null;

  try {
    fs.mkdirSync(path.join(dotDir, backupName), { recursive: true });
    fs.writeFileSync(path.join(dotDir, backupName, fileName), '{"ok":true}', 'utf8');
    config.backupDir = dotDir;

    tx(() => {
      const ins = db.prepare(`
        INSERT INTO users (email, name, role, status, is_test, columns, can_backups, created_at)
        VALUES (?, ?, 'admin', 'active', 1, '[]', ?, datetime('now'))
      `);
      allowedUserId = Number(ins.run(backupUserEmail, 'Backup Tester', 1).lastInsertRowid);
      forbiddenUserId = Number(ins.run(noPermUserEmail, 'No Backup Tester', 0).lastInsertRowid);
    });
    const expiresAt = Date.now() + 3600_000;
    createUserSession({ tokenHash: sha256(tokenAllowed), userId: allowedUserId, expiresAt, loginAt: '2026-12-31 10:00:00' });
    createUserSession({ tokenHash: sha256(tokenForbidden), userId: forbiddenUserId, expiresAt, loginAt: '2026-12-31 10:00:00' });

    const app = express();
    app.use(loadUser);
    app.use('/api/admin', adminRouter);

    await withServer(app, async (localBase) => {
      const unauth = await fetch(`${localBase}/api/admin/backups/${backupName}/${fileName}`);
      assert.equal(unauth.status, 401);

      const forbidden = await fetch(`${localBase}/api/admin/backups/${backupName}/${fileName}`, {
        headers: { Cookie: `mc_sid=${tokenForbidden}` }
      });
      assert.equal(forbidden.status, 403);

      const okRes = await fetch(`${localBase}/api/admin/backups/${backupName}/${fileName}`, {
        headers: { Cookie: `mc_sid=${tokenAllowed}` }
      });
      assert.equal(okRes.status, 200);
      assert.equal(await okRes.text(), '{"ok":true}');
      assert.match(okRes.headers.get('content-disposition') || '', /2026-12-31_100000-test_registrace\.json/);
    });
  } finally {
    config.backupDir = prevBackupDir;
    fs.rmSync(dotDir, { recursive: true, force: true });
    if (allowedUserId) {
      try { deleteUserSessions(allowedUserId); } catch {}
      try { deleteUserById(allowedUserId); } catch {}
    }
    if (forbiddenUserId) {
      try { deleteUserSessions(forbiddenUserId); } catch {}
      try { deleteUserById(forbiddenUserId); } catch {}
    }
  }
});

test('feedback: ticket s prázdným author_email vrátí 403 cizímu uživateli bez canService/superadmin', async () => {
  const createdIds = [];
  try {
    const ticket = createFeedbackTicket({
      userId: null,
      authorEmail: '',
      authorName: 'Anonym',
      category: 'bug',
      subject: 'Ticket bez e-mailu autora',
      description: 'Test ochrany proti prázdnému author_email.'
    });
    createdIds.push(ticket.id);
    assert.equal(ticket.author_email, '');

    const pepikCookie = await devLoginCookie('pepik@test.local');
    const liveRes = await fetch(`${BASE}/api/admin/feedback/${ticket.id}`, {
      headers: { Cookie: pepikCookie }
    });
    assert.equal(liveRes.status, 403);

    const app = express();
    app.use((req, _res, next) => {
      req.user = { id: 999999, email: '' };
      req.perms = { canService: false, superadmin: false };
      next();
    });
    app.use('/api/admin', feedbackRouter);

    await withServer(app, async (localBase) => {
      const emptyUserEmailRes = await fetch(`${localBase}/api/admin/feedback/${ticket.id}`);
      assert.equal(emptyUserEmailRes.status, 403);
    });
  } finally {
    for (const id of createdIds) {
      try { deleteFeedbackTicket(id); } catch {}
    }
  }
});

test('feedback.repo: createFeedbackTicket sanitizuje context podle whitelistu a délky 300 znaků', () => {
  const createdIds = [];
  try {
    const longView = `  ${'X'.repeat(350)}  `;
    const ticket = createFeedbackTicket({
      authorEmail: 'context-test@test.local',
      authorName: 'Context Tester',
      category: 'idea',
      subject: 'Sanitizace kontextu',
      description: 'Ověření odstranění neznámých klíčů a ořezání hodnot.',
      context: {
        activeWindow: '  Registrace  ',
        activeView: longView,
        view: 42,
        url: true,
        path: '/admin',
        viewport: { w: 1280 },
        resolution: ['1920x1080'],
        screen: '   ',
        userAgent: null,
        ua: 'TestUA',
        appVersion: '2.8.0',
        unknownKey: 'nesmí se uložit',
        nestedObj: { huge: 'y'.repeat(5000) },
        nestedArr: [1, 2, 3]
      }
    });
    createdIds.push(ticket.id);

    assert.deepEqual(ticket.context, {
      activeWindow: 'Registrace',
      activeView: 'X'.repeat(300),
      view: '42',
      url: 'true',
      path: '/admin',
      ua: 'TestUA',
      appVersion: '2.8.0'
    });

    const ticketArrayCtx = createFeedbackTicket({
      authorEmail: 'context-test@test.local',
      subject: 'Nevalidní typ kontextu',
      description: 'Pole místo objektu v context musí spadnout na prázdný objekt.',
      context: ['not', 'an', 'object']
    });
    createdIds.push(ticketArrayCtx.id);
    assert.deepEqual(ticketArrayCtx.context, {});
  } finally {
    for (const id of createdIds) {
      try { deleteFeedbackTicket(id); } catch {}
    }
  }
});
