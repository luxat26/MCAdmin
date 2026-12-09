import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db, tx, runMigrations, getAppliedMigrations } from '../src/db.js';
import { adminState, updateAdminState } from '../public/js/admin/core/state.js';
import { switchServiceTab } from '../public/js/admin/windows/service-window.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_STATUSES,
  MAX_ATTACHMENT_DATA_URL_LENGTH,
  validateFeedbackAttachments,
  createFeedbackTicket,
  findFeedbackTicketById,
  listMyFeedbackTickets,
  queryFeedbackTickets,
  updateFeedbackTicket,
  deleteFeedbackTicket,
  formatFeedbackTicketForAi
} from '../src/db/repos/feedback.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';
const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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

function apiFetch(url, { method = 'GET', cookie = '', body, ajax = true } = {}) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(ajax ? { 'X-Requested-With': 'fetch' } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
}

test('Migrace 009_feedback_tickets: idempotence a schéma tabulky feedback_tickets', () => {
  const mem = new DatabaseSync(':memory:');
  let txDepth = 0;
  const memTx = (fn) => {
    if (txDepth > 0) return fn();
    txDepth += 1;
    mem.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      mem.exec('COMMIT');
      return r;
    } catch (e) {
      try { mem.exec('ROLLBACK'); } catch {}
      throw e;
    } finally {
      txDepth -= 1;
    }
  };

  try {
    const preMigrations = MIGRATIONS.filter((m) => m.name !== '009_feedback_tickets');
    runMigrations(mem, memTx, preMigrations);

    const applied = runMigrations(mem, memTx, MIGRATIONS);
    assert.ok(applied.some((m) => m.name === '009_feedback_tickets'));
    assert.equal(runMigrations(mem, memTx, MIGRATIONS).length, 0, 'Opakovaný běh musí být no-op');

    const cols = new Set(mem.prepare('PRAGMA table_info(feedback_tickets)').all().map((c) => c.name));
    for (const expectedCol of [
      'id', 'user_id', 'author_email', 'author_name', 'category', 'subject',
      'description', 'attachments_json', 'context_json', 'status', 'admin_note',
      'resolved_by', 'created_at', 'updated_at'
    ]) {
      assert.ok(cols.has(expectedCol), `Chybí sloupec feedback_tickets.${expectedCol}`);
    }
  } finally {
    mem.close();
  }

  const appliedLive = getAppliedMigrations(db).map((m) => m.name);
  assert.ok(appliedLive.includes('009_feedback_tickets'));
});

test('Unit testy feedback.repo.js: CRUD, validace, filtry, summary a AI export', () => {
  const createdIds = [];
  try {
    assert.deepEqual(FEEDBACK_CATEGORIES, ['idea', 'bug', 'change']);
    assert.deepEqual(FEEDBACK_STATUSES, ['new', 'in_progress', 'resolved', 'rejected']);

    // Validace předmětu a popisu
    assert.throws(() => createFeedbackTicket({ subject: 'A', description: 'Dostatečně dlouhý popis' }), /alespoň 2 znaky/);
    assert.throws(() => createFeedbackTicket({ subject: 'Validní předmět', description: 'ab' }), /Vyplňte popis/);

    // Validace příloh
    const validAtt = validateFeedbackAttachments([
      { name: 'screen.png', dataUrl: TINY_PNG_DATA_URL }
    ]);
    assert.equal(validAtt.length, 1);
    assert.equal(validAtt[0].mimeType, 'image/png');
    assert.equal(validAtt[0].name, 'screen.png');

    assert.throws(
      () => validateFeedbackAttachments([TINY_PNG_DATA_URL, TINY_PNG_DATA_URL, TINY_PNG_DATA_URL, TINY_PNG_DATA_URL]),
      /maximálně 3 obrázky/
    );
    assert.throws(
      () => validateFeedbackAttachments(['data:text/html;base64,PGgxPkZha2U8L2gxPg==']),
      /Nepodporovaný formát obrázku/
    );
    assert.throws(
      () => validateFeedbackAttachments([`data:image/png;base64,${'A'.repeat(MAX_ATTACHMENT_DATA_URL_LENGTH)}`]),
      /maximální povolenou velikost/
    );

    const t1 = createFeedbackTicket({
      userId: 101,
      authorEmail: 'unit-a@test.local',
      authorName: 'Tester Alfa',
      category: 'bug',
      subject: 'Rozbité tlačítko tisku',
      description: 'Po kliknutí na tisk se nic nestane v okně detailu.',
      attachments: [{ name: 'chyba.png', dataUrl: TINY_PNG_DATA_URL }],
      context: {
        activeWindow: 'Registrace',
        url: 'http://localhost:3456/admin',
        viewport: '1440x900',
        userAgent: 'TestRunner/1.0',
        appVersion: '2.7.0'
      }
    });
    createdIds.push(t1.id);

    const t2 = createFeedbackTicket({
      userId: 102,
      authorEmail: 'unit-b@test.local',
      authorName: 'Tester Beta',
      category: 'unknown_cat',
      subject: 'Přidat klávesovou zkratku',
      description: 'Hodila by se zkratka Ctrl+K pro rychlé hledání.'
    });
    createdIds.push(t2.id);

    assert.equal(t1.category, 'bug');
    assert.equal(t1.status, 'new');
    assert.equal(t1.attachmentCount, 1);
    assert.equal(t1.attachments.length, 1);
    assert.equal(t2.category, 'idea', 'Neznámá kategorie spadne na výchozí idea');

    const withoutAtt = findFeedbackTicketById(t1.id, { includeAttachments: false });
    assert.equal(withoutAtt.attachmentCount, 1);
    assert.equal(withoutAtt.attachments, undefined);

    const mineA = listMyFeedbackTickets('UNIT-A@test.local');
    assert.equal(mineA.length, 1);
    assert.equal(mineA[0].id, t1.id);

    const updated = updateFeedbackTicket(t1.id, {
      status: 'resolved',
      adminNote: 'Opraveno v commit xyz',
      resolvedBy: 'Test Superadmin <superadmin@test.local>'
    });
    assert.equal(updated.status, 'resolved');
    assert.equal(updated.admin_note, 'Opraveno v commit xyz');

    assert.throws(() => updateFeedbackTicket(t1.id, { status: 'invalid_state' }), /Neplatný stav ticketu/);
    assert.equal(updateFeedbackTicket(999999, { status: 'new' }), null);

    // Filtrování + summary přes všechny tickety bez ohledu na aktivní filtr
    const qBug = queryFeedbackTickets({ category: 'bug', search: 'tlacitko' });
    assert.ok(qBug.rows.some((r) => r.id === t1.id));
    assert.ok(!qBug.rows.some((r) => r.id === t2.id));
    assert.ok(qBug.summary.total >= 2);
    assert.ok(qBug.summary.resolvedCount >= 1);
    assert.ok(qBug.summary.newCount >= 1);

    const t3 = createFeedbackTicket({ userId: 103, authorEmail: 'unit-c@test.local', authorName: 'Tester Gamma', category: 'change', subject: 'V řešení ticket', description: 'Ověření in_progress.' });
    createdIds.push(t3.id);
    updateFeedbackTicket(t3.id, { status: 'in_progress' });

    const qOpen = queryFeedbackTickets({ status: 'open' });
    assert.ok(qOpen.rows.some((r) => r.id === t2.id) && qOpen.rows.some((r) => r.id === t3.id));
    assert.ok(!qOpen.rows.some((r) => r.id === t1.id) && qOpen.summary.resolvedCount >= 1);
    assert.ok(queryFeedbackTickets().rows.some((r) => r.id === t1.id));

    const aiPrompt = formatFeedbackTicketForAi(updated, { appVersion: '2.7.0' });
    assert.ok(aiPrompt.includes(`# 🎫 Feedback Ticket #${t1.id}: Rozbité tlačítko tisku`));
    assert.ok(aiPrompt.includes('🐛 Chyba (`bug`)'));
    assert.ok(aiPrompt.includes('✅ Vyřešeno (`resolved`)'));
    assert.ok(aiPrompt.includes('## 🛠️ Poznámka / zadání správce'));
    assert.ok(aiPrompt.includes('Opraveno v commit xyz'));
    assert.ok(aiPrompt.includes('chyba.png (image/png)'));
    assert.ok(aiPrompt.includes('Verze aplikace:** 2.7.0'));

    assert.equal(deleteFeedbackTicket(t1.id), true);
    assert.equal(findFeedbackTicketById(t1.id), null);
    assert.equal(deleteFeedbackTicket(t1.id), false);
  } finally {
    for (const id of createdIds) {
      try { deleteFeedbackTicket(id); } catch {}
    }
  }
});

test('HTTP integrace /api/admin/feedback/*: 401/403 CSRF & RBAC, limit 6MB, životní cyklus ticketu', async () => {
  const createdTicketIds = [];
  const testEmails = ['limited-feedback@test.local', 'other-feedback@test.local', 'service-feedback@test.local'];

  tx(() => {
    const ins = db.prepare(`
      INSERT INTO users (email, name, role, status, is_test, columns, can_service, created_at)
      VALUES (?, ?, 'admin', 'active', 1, '["first_name","last_name"]', ?, datetime('now'))
      ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, status = excluded.status, can_service = excluded.can_service, is_test = 1
    `);
    ins.run('limited-feedback@test.local', 'Omezený Feedback Tester', 0);
    ins.run('other-feedback@test.local', 'Cizí Feedback Tester', 0);
    ins.run('service-feedback@test.local', 'Servisní Feedback Admin', 1);
  });

  try {
    // 1. Nepřihlášený požadavek -> 401
    const unauth1 = await apiFetch('/api/admin/feedback/mine');
    assert.equal(unauth1.status, 401);
    const unauth2 = await apiFetch('/api/admin/feedback', {
      method: 'POST',
      body: { subject: 'Test', description: 'Testovací popis' }
    });
    assert.equal(unauth2.status, 401);

    const limitedCookie = await devLoginCookie('limited-feedback@test.local');
    const otherCookie = await devLoginCookie('other-feedback@test.local');
    const serviceCookie = await devLoginCookie('service-feedback@test.local');
    const superCookie = await devLoginCookie('superadmin@test.local');

    // 2. CSRF bez X-Requested-With -> 403
    const noCsrf = await apiFetch('/api/admin/feedback', {
      method: 'POST',
      cookie: limitedCookie,
      ajax: false,
      body: { subject: 'Bez CSRF', description: 'Testovací popis bez hlavičky' }
    });
    assert.equal(noCsrf.status, 403);

    // 3. Běžný admin bez canService: vytvoří ticket s obrázkem > 220 KB (ověření limit: '6mb')
    const largePngDataUrl = `data:image/png;base64,${'A'.repeat(240_000)}`;
    const createRes = await apiFetch('/api/admin/feedback', {
      method: 'POST',
      cookie: limitedCookie,
      body: {
        category: 'change',
        subject: 'Zvětšit písmo v hlavičce',
        description: 'Na malém notebooku je písmo v hlavičce hůře čitelné.',
        attachments: [{ name: 'velky-screen.png', dataUrl: largePngDataUrl }],
        context: { activeWindow: 'Tabulka registrací', viewport: '1280x720' }
      }
    });
    assert.equal(createRes.status, 200);
    const createJson = await createRes.json();
    assert.equal(createJson.ok, true);
    assert.equal(createJson.ticket.attachmentCount, 1);
    const ticketId = createJson.ticket.id;
    createdTicketIds.push(ticketId);

    // Nevalidní ticket -> 400
    const badRes = await apiFetch('/api/admin/feedback', {
      method: 'POST',
      cookie: limitedCookie,
      body: { subject: 'X', description: 'Krátké' }
    });
    assert.equal(badRes.status, 400);

    // Autor vidí svůj ticket v /mine a detailu /:id
    const mineRes = await apiFetch('/api/admin/feedback/mine', { cookie: limitedCookie });
    assert.equal(mineRes.status, 200);
    const mineJson = await mineRes.json();
    assert.ok(mineJson.rows.some((r) => r.id === ticketId));

    const ownDetail = await apiFetch(`/api/admin/feedback/${ticketId}`, { cookie: limitedCookie });
    assert.equal(ownDetail.status, 200);
    const ownDetailJson = await ownDetail.json();
    assert.ok(ownDetailJson.aiPrompt.includes(`#${ticketId}`));

    // Cizí běžný admin dostane 403 na cizí detail
    const otherDetail = await apiFetch(`/api/admin/feedback/${ticketId}`, { cookie: otherCookie });
    assert.equal(otherDetail.status, 403);

    // Běžný admin bez canService dostane 403 na GET /feedback, PATCH /feedback/:id a DELETE /feedback/:id
    const listForbidden = await apiFetch('/api/admin/feedback', { cookie: limitedCookie });
    assert.equal(listForbidden.status, 403);

    const patchForbidden = await apiFetch(`/api/admin/feedback/${ticketId}`, {
      method: 'PATCH',
      cookie: limitedCookie,
      body: { status: 'resolved' }
    });
    assert.equal(patchForbidden.status, 403);

    const deleteForbidden = await apiFetch(`/api/admin/feedback/${ticketId}`, {
      method: 'DELETE',
      cookie: limitedCookie
    });
    assert.equal(deleteForbidden.status, 403);

    // 4. Servisní admin (canService = 1) vidí všechny tickety včetně summary.newCount a může ticket upravit
    const listRes = await apiFetch('/api/admin/feedback?status=new', { cookie: serviceCookie });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    assert.ok(listJson.summary.newCount >= 1);
    assert.ok(listJson.rows.some((r) => r.id === ticketId));

    const patchRes = await apiFetch(`/api/admin/feedback/${ticketId}`, {
      method: 'PATCH',
      cookie: serviceCookie,
      body: { status: 'in_progress', adminNote: 'Zařazeno do nejbližší úpravy UI.' }
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.ticket.status, 'in_progress');
    assert.equal(patchJson.ticket.admin_note, 'Zařazeno do nejbližší úpravy UI.');
    assert.ok(patchJson.aiPrompt.includes('Zařazeno do nejbližší úpravy UI.'));

    // Autor vidí aktualizovaný stav a admin_note ve svém /mine
    const mineAfter = await apiFetch('/api/admin/feedback/mine', { cookie: limitedCookie });
    const mineAfterJson = await mineAfter.json();
    const updatedMine = mineAfterJson.rows.find((r) => r.id === ticketId);
    assert.equal(updatedMine.status, 'in_progress');
    assert.equal(updatedMine.admin_note, 'Zařazeno do nejbližší úpravy UI.');

    // 5. Superadmin ticket smaže
    const delRes = await apiFetch(`/api/admin/feedback/${ticketId}`, {
      method: 'DELETE',
      cookie: superCookie
    });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.deletedId, ticketId);

    const notFoundAfterDel = await apiFetch(`/api/admin/feedback/${ticketId}`, { cookie: superCookie });
    assert.equal(notFoundAfterDel.status, 404);
  } finally {
    for (const id of createdTicketIds) {
      try { deleteFeedbackTicket(id); } catch {}
    }
    tx(() => {
      const delSess = db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ?)');
      const delUser = db.prepare('DELETE FROM users WHERE email = ?');
      for (const email of testEmails) {
        delSess.run(email);
        delUser.run(email);
      }
    });
  }
});

test('Frontend kontrakty feedback-tickets: DOM ID, adminState, service-window a window.* bridge', async () => {
  const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public/admin.html'), 'utf8');
  for (const id of [
    'desktopRightStack',
    'desktopUserWindow',
    'desktopFeedbackWindow',
    'fbTabNewBtn',
    'fbTabMineBtn',
    'fbDesktopNewPane',
    'fbDesktopMinePane',
    'fbInputCategory',
    'fbInputSubject',
    'fbInputDescription',
    'fbInputAttachment',
    'fbDraftAttachmentsBox',
    'fbShowResolvedChk',
    'fbMyTicketsList',
    'srvTabTickets',
    'view-tickets',
    'srvFbKpiTotal',
    'srvFbKpiNew',
    'srvFbKpiInProgress',
    'srvFbKpiResolved',
    'srvFbKpiRejected',
    'srvFbFilterStatus',
    'srvFbFilterCategory',
    'srvFbFilterSearch',
    'srvFbTable',
    'srvFbTableBody',
    'srvFbDetailPane',
    'fbImageModalBackdrop'
  ]) {
    assert.ok(adminHtml.includes(`id="${id}"`), `public/admin.html musí obsahovat #${id}`);
  }

  assert.ok(adminHtml.includes('<option value="open"'), 'public/admin.html musí obsahovat výchozí filtr open');

  for (const key of [
    'feedbackMyTickets',
    'feedbackDesktopTab',
    'feedbackDraftAttachments',
    'feedbackShowResolved',
    'serviceFeedbackTickets',
    'serviceFeedbackSummary',
    'serviceFeedbackSelectedId',
    'serviceFeedbackStatus',
    'serviceFeedbackCategory',
    'serviceFeedbackSearch'
  ]) {
    assert.ok(Object.hasOwn(adminState, key), `adminState musí obsahovat klíč ${key}`);
  }
  assert.equal(adminState.serviceFeedbackStatus, 'open');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevSnapshot = {
    feedbackMyTickets: adminState.feedbackMyTickets,
    feedbackDesktopTab: adminState.feedbackDesktopTab,
    feedbackDraftAttachments: adminState.feedbackDraftAttachments,
    feedbackShowResolved: adminState.feedbackShowResolved,
    serviceFeedbackTickets: adminState.serviceFeedbackTickets,
    serviceFeedbackSummary: adminState.serviceFeedbackSummary,
    serviceFeedbackSelectedId: adminState.serviceFeedbackSelectedId
  };

  const makeMockEl = (extra = {}) => {
    const classes = new Set();
    return {
      style: {},
      textContent: '',
      innerHTML: '',
      value: '',
      dataset: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains: (c) => classes.has(c)
      },
      querySelectorAll: () => [],
      ...extra
    };
  };

  const mockElements = {
    desktopFeedbackWindow: makeMockEl(),
    fbTabNewBtn: makeMockEl(),
    fbTabMineBtn: makeMockEl(),
    fbDesktopNewPane: makeMockEl(),
    fbDesktopMinePane: makeMockEl(),
    fbDraftAttachmentsBox: makeMockEl(),
    fbShowResolvedChk: makeMockEl({ checked: false }),
    fbMyTicketsList: makeMockEl(),
    srvTabTickets: makeMockEl({ dataset: { srvview: 'tickets' } }),
    'view-tickets': makeMockEl(),
    srvFbKpiTotal: makeMockEl(),
    srvFbKpiNew: makeMockEl(),
    srvFbKpiInProgress: makeMockEl(),
    srvFbKpiResolved: makeMockEl(),
    srvFbKpiRejected: makeMockEl(),
    srvFbTableBody: makeMockEl(),
    srvFbDetailPane: makeMockEl()
  };

  try {
    globalThis.window = { location: { pathname: '/admin', href: '' }, innerWidth: 1280, innerHeight: 800 };
    globalThis.document = {
      getElementById: (id) => mockElements[id] || null,
      querySelectorAll: (sel) => {
        if (sel === '#serviceTabs .win-tab') return [mockElements.srvTabTickets];
        if (sel === '#serviceWindow .view-panel') return [mockElements['view-tickets']];
        return [];
      }
    };
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        rows: [],
        summary: { total: 2, newCount: 2, inProgressCount: 0, resolvedCount: 0, rejectedCount: 0 }
      })
    });

    const fbMod = await import(`../public/js/admin/windows/feedback-tickets.js?contractTest=${Date.now()}`);
    const expectedFns = [
      'syncDesktopFeedbackWindow',
      'switchDesktopFeedbackTab',
      'compressFeedbackImageFile',
      'addFeedbackDraftFiles',
      'onFeedbackAttachmentInputChanged',
      'onDesktopFeedbackPaste',
      'removeFeedbackDraftAttachment',
      'renderFeedbackDraftAttachments',
      'submitDesktopFeedbackTicket',
      'loadMyFeedbackTickets',
      'renderMyFeedbackTickets',
      'toggleMyResolvedTickets',
      'updateServiceTicketsTabBadge',
      'loadServiceFeedbackBadge',
      'loadServiceFeedbackTickets',
      'onServiceFeedbackFilterChange',
      'clearServiceFeedbackSearch',
      'selectServiceFeedbackTicket',
      'renderServiceFeedbackDetail',
      'saveServiceFeedbackTicket',
      'deleteServiceFeedbackTicket',
      'copyServiceFeedbackTicketForAi',
      'openFeedbackImageModal',
      'closeFeedbackImageModal',
      'copyFeedbackImageToClipboard'
    ];
    for (const fnName of expectedFns) {
      assert.equal(typeof fbMod[fnName], 'function', `feedback-tickets.js musí exportovat ${fnName}()`);
      assert.equal(typeof globalThis.window[fnName], 'function', `feedback-tickets.js musí vystavit window.${fnName}()`);
    }

    fbMod.syncDesktopFeedbackWindow({ status: 'pending', permissions: {} });
    assert.equal(mockElements.desktopFeedbackWindow.style.display, 'none');

    fbMod.syncDesktopFeedbackWindow({ status: 'active', permissions: { canService: false } });
    assert.equal(mockElements.desktopFeedbackWindow.style.display, 'block');

    fbMod.switchDesktopFeedbackTab('mine');
    assert.equal(mockElements.fbTabMineBtn.classList.contains('active'), true);
    assert.equal(mockElements.fbDesktopMinePane.style.display, 'block');
    assert.equal(mockElements.fbDesktopNewPane.style.display, 'none');

    updateAdminState({
      feedbackShowResolved: false,
      feedbackMyTickets: [
        { id: 1, category: 'bug', status: 'new', subject: 'Otevřený', description: 'Popis 1', created_at: '2026-12-09 10:00:00' },
        { id: 3, category: 'change', status: 'in_progress', subject: 'Rozpracovaný', description: 'Popis 3', created_at: '2026-12-09 09:30:00' },
        { id: 2, category: 'idea', status: 'resolved', subject: 'Vyřešený', description: 'Popis 2', created_at: '2026-12-09 09:00:00' },
        { id: 4, category: 'idea', status: 'rejected', subject: 'Zamítnutý', description: 'Popis 4', created_at: '2026-12-09 08:00:00' }
      ]
    });
    fbMod.renderMyFeedbackTickets();
    assert.equal(mockElements.fbTabMineBtn.textContent, '📋 Moje tickety (2)');
    assert.ok(mockElements.fbMyTicketsList.innerHTML.includes('Otevřený') && mockElements.fbMyTicketsList.innerHTML.includes('Rozpracovaný'));
    assert.equal(mockElements.fbMyTicketsList.innerHTML.includes('Vyřešený') || mockElements.fbMyTicketsList.innerHTML.includes('Zamítnutý'), false);

    fbMod.toggleMyResolvedTickets(true);
    assert.ok(mockElements.fbMyTicketsList.innerHTML.includes('Vyřešený') && mockElements.fbMyTicketsList.innerHTML.includes('Zamítnutý'));

    updateAdminState({
      feedbackMyTickets: [
        { id: 2, category: 'idea', status: 'resolved', subject: 'Vyřešený', description: 'Popis 2', created_at: '2026-12-09 09:00:00' }
      ]
    });
    fbMod.toggleMyResolvedTickets(false);
    assert.ok(mockElements.fbMyTicketsList.innerHTML.includes('Všechny vaše tickety jsou vyřešené.'));

    fbMod.updateServiceTicketsTabBadge(3);
    assert.equal(mockElements.srvTabTickets.textContent, '🎫 Tickety (3)');
    fbMod.updateServiceTicketsTabBadge(0);
    assert.equal(mockElements.srvTabTickets.textContent, '🎫 Tickety');

    fbMod.renderServiceFeedbackDetail({
      id: 42,
      category: 'bug',
      status: 'new',
      subject: 'XSS <script>alert(1)</script>',
      description: 'Testovací popis',
      author_name: 'Tester',
      author_email: 'tester@test.local',
      admin_note: '',
      attachments: [],
      context: { path: '/admin', viewport: '1280x800' }
    });
    assert.ok(mockElements.srvFbDetailPane.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.equal(mockElements.srvFbDetailPane.innerHTML.includes('<script>'), false);

    switchServiceTab('tickets');
    assert.equal(mockElements['view-tickets'].style.display, 'flex');
    assert.equal(mockElements.srvTabTickets.classList.contains('active'), true);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
    updateAdminState(prevSnapshot);
  }
});
