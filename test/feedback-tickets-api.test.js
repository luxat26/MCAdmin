import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeedbackTicket, deleteFeedbackTicket } from '../src/db/repos/feedback.repo.js';
import { verifyTicketsBearerToken, requireFeedbackAuth } from '../src/routes/admin/middleware.js';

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

test('Unit testy scoped Bearer auth (verifyTicketsBearerToken & requireFeedbackAuth)', () => {
  const validToken = 'test-tickets-api-token-0123456789abcdef';

  // Fail-closed pro prázdný, chybějící nebo krátký token (< 16 znaků)
  assert.equal(verifyTicketsBearerToken(`Bearer ${validToken}`, ''), false);
  assert.equal(verifyTicketsBearerToken(`Bearer ${validToken}`, undefined), false);
  assert.equal(verifyTicketsBearerToken('Bearer short-token', 'short-token'), false);
  assert.equal(verifyTicketsBearerToken('Basic abcdef0123456789', validToken), false);
  assert.equal(verifyTicketsBearerToken('Bearer wrong-token-0123456789abcdef', validToken), false);
  assert.equal(verifyTicketsBearerToken(`Bearer ${validToken}`, validToken), true);
  assert.equal(verifyTicketsBearerToken(`bearer   ${validToken}  `, validToken), true);

  const makeMockRes = () => {
    const out = { statusCode: 200, body: null };
    return {
      out,
      status(code) { out.statusCode = code; return this; },
      json(payload) { out.body = payload; return this; }
    };
  };

  const res401 = makeMockRes();
  let calledNext = false;
  requireFeedbackAuth(
    { method: 'GET', get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer invalid-token' : '') },
    res401,
    () => { calledNext = true; }
  );
  assert.equal(calledNext, false);
  assert.equal(res401.out.statusCode, 401);

  const prevEnvToken = process.env.TICKETS_API_TOKEN;
  process.env.TICKETS_API_TOKEN = validToken;
  try {
    const res403 = makeMockRes();
    let delNext = false;
    requireFeedbackAuth(
      { method: 'DELETE', get: (h) => (h.toLowerCase() === 'authorization' ? `Bearer ${validToken}` : '') },
      res403,
      () => { delNext = true; }
    );
    assert.equal(delNext, false);
    assert.equal(res403.out.statusCode, 403);

    const resNoAuth = makeMockRes();
    let cookieNext = false;
    requireFeedbackAuth(
      { method: 'POST', get: () => '' },
      resNoAuth,
      () => { cookieNext = true; }
    );
    assert.equal(cookieNext, false);
    assert.equal(resNoAuth.out.statusCode, 403);
  } finally {
    if (prevEnvToken === undefined) delete process.env.TICKETS_API_TOKEN;
    else process.env.TICKETS_API_TOKEN = prevEnvToken;
  }
});

test('HTTP integrace scoped TICKETS_API_TOKEN a includeAttachments=0', async () => {
  const token = process.env.TICKETS_API_TOKEN;
  assert.ok(token && token.length >= 16, 'Test runner musí nastavit TICKETS_API_TOKEN');
  const createdIds = [];

  try {
    const created = createFeedbackTicket({
      userId: null,
      authorEmail: 'bearer-test@test.local',
      authorName: 'Bearer Tester',
      category: 'bug',
      subject: 'Ticket pro Bearer API test',
      description: 'Ověření čtení bez příloh, detailu s přílohou a PATCH aktualizace.',
      attachments: [{ name: 'screen.png', dataUrl: TINY_PNG_DATA_URL }],
      context: { activeWindow: 'Registrace', viewport: '1280x800' }
    });
    createdIds.push(created.id);

    const bearerFetch = (url, { method = 'GET', authToken = token, body, ajax = true } = {}) =>
      fetch(`${BASE}${url}`, {
        method,
        headers: {
          Authorization: `Bearer ${authToken}`,
          ...(ajax ? { 'X-Requested-With': 'fetch' } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });

    // 1. Kompaktní výpis bez base64 příloh
    const listRes = await bearerFetch('/api/admin/feedback?includeAttachments=0');
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    const listed = listJson.rows.find((r) => r.id === created.id);
    assert.ok(listed);
    assert.equal(listed.attachmentCount, 1);
    assert.equal(Object.hasOwn(listed, 'attachments'), false, 'includeAttachments=0 nesmí vracet base64 pole');

    // 2. Detail včetně příloh a AI promptu
    const detailRes = await bearerFetch(`/api/admin/feedback/${created.id}`);
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.ticket.attachments.length, 1);
    assert.ok(detailJson.aiPrompt.includes(`#${created.id}`));

    // 3. PATCH bez session cookie (s platným Bearer tokenem)
    const patchRes = await bearerFetch(`/api/admin/feedback/${created.id}`, {
      method: 'PATCH',
      ajax: false,
      body: { status: 'in_progress', adminNote: 'Převzato AI agentem přes scoped API.' }
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.ticket.status, 'in_progress');
    assert.equal(patchJson.ticket.admin_note, 'Převzato AI agentem přes scoped API.');
    assert.equal(patchJson.ticket.resolved_by, 'AI Agent (API) <ai-agent@mcadmin.local>');

    // 4. DELETE je pro API token zakázáno (403)
    const delRes = await bearerFetch(`/api/admin/feedback/${created.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 403);

    // 5. Špatný Bearer token -> 401
    const badBearer = await bearerFetch('/api/admin/feedback', { authToken: 'wrong-token-0123456789abcdef' });
    assert.equal(badBearer.status, 401);

    // 6. Přísná izolace: Bearer token nesmí získat přístup k jiným admin routám (GDPR/PII/uživatelé)
    const regsRes = await bearerFetch('/api/admin/registrations');
    assert.equal(regsRes.status, 401);
    const usersRes = await bearerFetch('/api/admin/users');
    assert.equal(usersRes.status, 401);

    // 7. Cookie auth bez X-Requested-With na PATCH zůstává zablokováno (403)
    const superCookie = await devLoginCookie('superadmin@test.local');
    const csrfBlocked = await fetch(`${BASE}/api/admin/feedback/${created.id}`, {
      method: 'PATCH',
      headers: { Cookie: superCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'resolved' })
    });
    assert.equal(csrfBlocked.status, 403);
  } finally {
    for (const id of createdIds) {
      try { deleteFeedbackTicket(id); } catch {}
    }
  }
});
