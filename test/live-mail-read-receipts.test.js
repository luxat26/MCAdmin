import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { db, insertRegistration, deleteRegistration } from '../src/db.js';
import { MIGRATIONS, runMigrations } from '../src/db/migrations.js';
import { deleteLiveMailCampaign } from '../src/db/repos/live-mail.repo.js';
import { updateKioskData } from '../src/db/repos/kiosk.repo.js';
import {
  liveMailHistoryState,
  renderLiveMailHistoryCampaignsList,
  renderLiveMailHistoryDetailPane,
  setLiveMailHistoryReadFilter,
  filterLiveMailHistoryRecipients,
} from '../public/js/admin/windows/live-mail-history.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(payload) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 200);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie);
  return cookie;
}

const apiReq = (url, { method = 'GET', cookie = '', body } = {}) =>
  fetch(`${BASE}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(method !== 'GET' ? { 'X-Requested-With': 'fetch' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

test('Migrace 010_live_mail_read_receipts: upgrade z 009, výchozí read_at, index a idempotence', () => {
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

  const idx010 = MIGRATIONS.findIndex((m) => m.name === '010_live_mail_read_receipts');
  assert.ok(idx010 > 0);
  runMigrations(mem, memTx, MIGRATIONS.slice(0, idx010));
  const colsBefore = new Set(mem.prepare('PRAGMA table_info(live_mail_messages)').all().map((c) => c.name));
  assert.equal(colsBefore.has('read_at'), false);

  const cId = Number(mem.prepare(
    "INSERT INTO live_mail_campaigns (kind, subject, body, actor, recipient_count, created_at) VALUES ('bulk', 'S', 'B', 'test', 1, '2026-06-01 10:00:00')"
  ).run().lastInsertRowid);
  mem.prepare(
    "INSERT INTO live_mail_messages (campaign_id, registration_id, recipient_name, subject, body, template_key, sent_at) VALUES (?, 1, 'Test', 'S', 'B', '', '2026-06-01 10:00:00')"
  ).run(cId);

  const upTo010 = MIGRATIONS.slice(0, idx010 + 1);
  const applied010 = runMigrations(mem, memTx, upTo010);
  assert.deepEqual(applied010.map((m) => m.name), ['010_live_mail_read_receipts']);
  assert.equal(runMigrations(mem, memTx, upTo010).length, 0);

  const colsAfter = new Set(mem.prepare('PRAGMA table_info(live_mail_messages)').all().map((c) => c.name));
  assert.ok(colsAfter.has('read_at'));
  const msg = mem.prepare('SELECT read_at FROM live_mail_messages WHERE campaign_id = ?').get(cId);
  assert.equal(msg.read_at, '');
  const idx = mem.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_live_mail_messages_reg_read'").get();
  assert.ok(idx);
  mem.close();
});

test('Read receipts: POST /api/kiosk/live-mail/read, history read_count a Admin SSE /api/admin/live-mail/events', async (t) => {
  const ts = Date.now();
  const regId = insertRegistration({
    first_name: 'Karolína',
    last_name: 'Čtenářová',
    email: `karolina.read.${ts}@example.com`,
    accommodation_house: 'Hotel Rada',
    accommodation_bed: 'Pokoj 03 / Lůžko 1',
  });
  const uid = `MC-RR${ts.toString(16).slice(-6).toUpperCase()}`;
  updateKioskData(regId, { nfcUid: uid, actor: 'test' });

  const userRes = db.prepare(`
    INSERT INTO users (email, name, role, status, is_test, columns, can_edit, can_email, can_live_mail, created_at)
    VALUES (?, 'Live Read Admin', 'admin', 'active', 1, ?, 0, 0, 1, datetime('now'))
  `).run(`liveread.admin.${ts}@test.local`, JSON.stringify(['first_name', 'last_name']));
  const liveAdminId = Number(userRes.lastInsertRowid);
  const createdCampaignIds = [];

  t.after(() => {
    for (const cid of createdCampaignIds) {
      try { deleteLiveMailCampaign(cid, 'test-cleanup'); } catch {}
    }
    try { deleteRegistration(regId); } catch {}
    try { db.prepare('DELETE FROM live_mail_messages WHERE registration_id = ?').run(regId); } catch {}
    try { db.prepare('DELETE FROM users WHERE id = ?').run(liveAdminId); } catch {}
  });

  const pepikCookie = await devLogin({ email: 'pepik@test.local' });
  const liveAdminCookie = await devLogin({ userId: liveAdminId });

  assert.equal((await apiReq('/api/kiosk/live-mail/read', { method: 'POST', body: {} })).status, 400);
  assert.equal((await apiReq('/api/kiosk/live-mail/read', { method: 'POST', body: { uid: 'MC-NEEXISTUJE-999' } })).status, 404);

  // Send 2 unread messages in two campaigns
  const s1 = await apiReq('/api/admin/live-mail/send-bulk', {
    method: 'POST',
    cookie: liveAdminCookie,
    body: { recipientIds: [regId], customSubject: `První ${ts}`, customBody: 'Obsah 1' },
  });
  assert.equal(s1.status, 200);
  const camp1Id = (await s1.json()).campaignId;
  createdCampaignIds.push(camp1Id);

  const s2 = await apiReq('/api/admin/live-mail/send-bulk', {
    method: 'POST',
    cookie: liveAdminCookie,
    body: { recipientIds: [regId], customSubject: `Druhá ${ts}`, customBody: 'Obsah 2' },
  });
  assert.equal(s2.status, 200);
  const camp2Id = (await s2.json()).campaignId;
  createdCampaignIds.push(camp2Id);

  // Before reading: is_read = false, read_count = 0
  const lookupBefore = (await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uid)}`)).json()).card;
  assert.equal(lookupBefore.live_messages.length, 2);
  assert.ok(lookupBefore.live_messages.every((m) => m.is_read === false));

  const detBefore = await (await fetch(`${BASE}/api/admin/live-mail/history/${camp1Id}`, { headers: { Cookie: liveAdminCookie } })).json();
  assert.equal(detBefore.campaign.read_count, 0);
  assert.equal(detBefore.recipients[0].is_read, false);
  assert.equal(detBefore.recipients[0].read_at, '');

  // Mark both unread messages as read at once
  const readRes1 = await apiReq('/api/kiosk/live-mail/read', { method: 'POST', body: { uid } });
  assert.equal(readRes1.status, 200);
  const read1 = await readRes1.json();
  assert.equal(read1.ok, true);
  assert.equal(read1.updatedCount, 2);
  assert.ok(read1.readAt);
  const firstReadAt = read1.readAt;

  // Verify propagation to lookup, history list and history detail
  const lookupAfter = (await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uid)}`)).json()).card;
  assert.ok(lookupAfter.live_messages.every((m) => m.is_read === true));

  const histAfter = await (await fetch(`${BASE}/api/admin/live-mail/history`, { headers: { Cookie: liveAdminCookie } })).json();
  assert.equal(histAfter.campaigns.find((c) => c.id === camp1Id).read_count, 1);
  assert.equal(histAfter.campaigns.find((c) => c.id === camp2Id).read_count, 1);

  const detAfter = await (await fetch(`${BASE}/api/admin/live-mail/history/${camp1Id}`, { headers: { Cookie: liveAdminCookie } })).json();
  assert.equal(detAfter.campaign.read_count, 1);
  assert.equal(detAfter.recipients[0].is_read, true);
  assert.equal(detAfter.recipients[0].read_at, firstReadAt);

  // Repeated call is a no-op and preserves original read_at
  const readRes2 = await apiReq('/api/kiosk/live-mail/read', { method: 'POST', body: { uid } });
  assert.equal(readRes2.status, 200);
  const read2 = await readRes2.json();
  assert.equal(read2.updatedCount, 0);
  assert.equal(read2.readAt, '');
  const detRepeat = await (await fetch(`${BASE}/api/admin/live-mail/history/${camp1Id}`, { headers: { Cookie: liveAdminCookie } })).json();
  assert.equal(detRepeat.recipients[0].read_at, firstReadAt);

  // RBAC on Admin Live Mail SSE
  assert.equal((await fetch(`${BASE}/api/admin/live-mail/events`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/live-mail/events`, { headers: { Cookie: pepikCookie } })).status, 403);

  // Send a 3rd message and verify only it gets marked + SSE receives event: live_mail_change (zero PII)
  const s3 = await apiReq('/api/admin/live-mail/send-bulk', {
    method: 'POST',
    cookie: liveAdminCookie,
    body: { recipientIds: [regId], customSubject: `Třetí SSE ${ts}`, customBody: 'Nová nepřečtená zpráva' },
  });
  assert.equal(s3.status, 200);
  const camp3Id = (await s3.json()).campaignId;
  createdCampaignIds.push(camp3Id);

  const sseFrames = await new Promise((resolve, reject) => {
    const sseUrl = new URL(`${BASE}/api/admin/live-mail/events`);
    const req = http.get(sseUrl, { headers: { Cookie: liveAdminCookie } }, (res) => {
      assert.equal(res.statusCode, 200);
      assert.match(res.headers['content-type'] || '', /text\/event-stream/);
      let buf = '';
      let triggered = false;
      res.on('data', async (chunk) => {
        buf += chunk.toString('utf8');
        if (!triggered && buf.includes('event: connected')) {
          triggered = true;
          const r = await apiReq('/api/kiosk/live-mail/read', { method: 'POST', body: { uid } });
          assert.equal(r.status, 200);
          const rd = await r.json();
          assert.equal(rd.updatedCount, 1);
        }
        if (buf.includes('event: live_mail_change')) {
          req.destroy();
          resolve(buf);
        }
      });
      res.on('error', () => {});
    });
    req.on('error', (err) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    setTimeout(() => {
      req.destroy();
      reject(new Error('SSE timeout waiting for live_mail_change'));
    }, 4000);
  });

  assert.ok(sseFrames.includes('event: live_mail_change'));
  const dataLine = sseFrames.split('\n').find((l) => l.startsWith('data: ') && l.includes('"read"'));
  assert.ok(dataLine);
  const parsed = JSON.parse(dataLine.slice(6));
  assert.equal(parsed.type, 'read');
  assert.equal(parsed.registrationId, regId);
  assert.equal(parsed.updatedCount, 1);
  assert.deepEqual(parsed.campaignIds, [camp3Id]);
  assert.equal(sseFrames.includes('Karolína'), false, 'Admin Live Mail SSE nesmí obsahovat PII!');
  assert.equal(sseFrames.includes('Nová nepřečtená'), false);

  // Original message still holds its original read_at
  const detFinal = await (await fetch(`${BASE}/api/admin/live-mail/history/${camp1Id}`, { headers: { Cookie: liveAdminCookie } })).json();
  assert.equal(detFinal.recipients[0].read_at, firstReadAt);
});

test('Live Mail History UI – počty přečtení, procento, filtr přečteno/nepřečteno, zachování stavu a XSS escapování', () => {
  const prevDoc = globalThis.document;
  const domMap = new Map();
  const makeEl = (id) => ({
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    open: false,
    selectionStart: 0,
    selectionEnd: 0,
    focus() { globalThis.document.activeElement = this; },
    setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; },
  });
  [
    'liveMailHistoryCampaignsList',
    'liveMailHistoryTotalCount',
    'liveMailHistoryDetailPane',
    'liveMailHistoryRecipientsTbody',
    'liveMailHistoryBodyDetails',
    'liveMailHistoryRecipientSearch',
  ].forEach((id) => domMap.set(id, makeEl(id)));

  const filterButtons = ['all', 'read', 'unread'].map((mode) => ({
    dataset: { liveReadFilter: mode },
    classList: {
      classes: new Set(mode === 'all' ? ['win-btn', 'active-preset'] : ['win-btn']),
      toggle(cls, force) {
        if (force) this.classes.add(cls);
        else this.classes.delete(cls);
      },
      contains(cls) { return this.classes.has(cls); },
    },
  }));

  try {
    globalThis.document = {
      activeElement: null,
      getElementById: (id) => domMap.get(id) || null,
      querySelectorAll: (sel) => (sel === '[data-live-read-filter]' ? filterButtons : []),
    };

    liveMailHistoryState.campaigns = [
      {
        id: 1,
        kind: 'bulk',
        subject: 'Pozvánka <script>alert(1)</script>',
        created_at: '2026-06-01 10:00',
        recipient_count: 2,
        read_count: 2,
        template_name: 'Uvítání <b>X</b>',
      },
      {
        id: 2,
        kind: 'kiosk_single',
        subject: 'Vzkaz',
        created_at: '2026-06-01 11:00',
        recipient_count: 3,
        read_count: 1,
      },
    ];
    liveMailHistoryState.selectedCampaignId = 2;
    renderLiveMailHistoryCampaignsList();

    const listHtml = domMap.get('liveMailHistoryCampaignsList').innerHTML;
    assert.equal(domMap.get('liveMailHistoryTotalCount').textContent, '2');
    assert.ok(listHtml.includes('✔ 2'));
    assert.ok(listHtml.includes('👁️ 2/2'));
    assert.ok(listHtml.includes('color: #007000'));
    assert.ok(listHtml.includes('👁️ 1/3'));
    assert.equal(listHtml.includes('<script>alert(1)</script>'), false);
    assert.ok(listHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    liveMailHistoryState.readFilter = 'all';
    liveMailHistoryState.recipientFilter = '';
    liveMailHistoryState.campaignDetail = {
      campaign: {
        id: 2,
        kind: 'bulk',
        subject: 'Kontrola <img src=x onerror=alert(1)>',
        body: 'Obsah zprávy',
        created_at: '2026-06-01 11:00',
        actor: 'admin',
        recipient_count: 2,
      },
      recipients: [
        {
          id: 101,
          registration_id: 11,
          reg_seq_id: 11,
          recipient_name: 'Jan <script>xss</script>',
          has_nfc: true,
          is_read: true,
          read_at: '2026-06-01 11:05:00<x>',
          sent_at: '2026-06-01 11:00:00',
        },
        {
          id: 102,
          registration_id: 12,
          reg_seq_id: 12,
          recipient_name: 'Marie Čekající',
          has_nfc: false,
          is_read: false,
          read_at: '',
          sent_at: '2026-06-01 11:00:00',
        },
      ],
    };

    // Simulate open details + focused search input prior to SSE re-render
    domMap.get('liveMailHistoryBodyDetails').open = true;
    const searchEl = domMap.get('liveMailHistoryRecipientSearch');
    searchEl.focus();
    searchEl.setSelectionRange(2, 4);

    renderLiveMailHistoryDetailPane();

    const paneHtml = domMap.get('liveMailHistoryDetailPane').innerHTML;
    assert.ok(paneHtml.includes('id="liveMailHistoryReadSummaryBadge"'));
    assert.ok(paneHtml.includes('👁️ Přečteno: <b>1 / 2</b> (50 %)'));
    assert.ok(paneHtml.includes('Všichni (2)'));
    assert.ok(paneHtml.includes('👁️ Přečteno (1)'));
    assert.ok(paneHtml.includes('⏳ Nepřečteno (1)'));
    assert.ok(paneHtml.includes('>Stav</th>'));
    assert.equal(paneHtml.includes('<img src=x onerror=alert(1)>'), false);
    assert.equal(domMap.get('liveMailHistoryBodyDetails').open, true);
    assert.equal(globalThis.document.activeElement, searchEl);
    assert.equal(searchEl.selectionStart, 2);
    assert.equal(searchEl.selectionEnd, 4);

    const tbodyAll = domMap.get('liveMailHistoryRecipientsTbody').innerHTML;
    assert.ok(tbodyAll.includes('👁️ Přečteno'));
    assert.ok(tbodyAll.includes('2026-06-01 11:05:00&lt;x&gt;'));
    assert.ok(tbodyAll.includes('⏳ Nepřečteno'));
    assert.equal(tbodyAll.includes('<script>xss</script>'), false);

    // Filter unread
    setLiveMailHistoryReadFilter('unread');
    assert.equal(liveMailHistoryState.readFilter, 'unread');
    assert.equal(filterButtons[2].classList.contains('active-preset'), true);
    assert.equal(filterButtons[0].classList.contains('active-preset'), false);
    const tbodyUnread = domMap.get('liveMailHistoryRecipientsTbody').innerHTML;
    assert.ok(tbodyUnread.includes('Marie Čekající'));
    assert.equal(tbodyUnread.includes('Jan &lt;script&gt;'), false);

    // Filter read
    setLiveMailHistoryReadFilter('read');
    const tbodyRead = domMap.get('liveMailHistoryRecipientsTbody').innerHTML;
    assert.ok(tbodyRead.includes('Jan &lt;script&gt;'));
    assert.equal(tbodyRead.includes('Marie Čekající'), false);

    // Empty state uses colspan="6"
    filterLiveMailHistoryRecipients('neexistujici-jmeno');
    assert.ok(domMap.get('liveMailHistoryRecipientsTbody').innerHTML.includes('colspan="6"'));

    setLiveMailHistoryReadFilter('all');
    filterLiveMailHistoryRecipients('');
    assert.ok(domMap.get('liveMailHistoryRecipientsTbody').innerHTML.includes('Marie Čekající'));
  } finally {
    liveMailHistoryState.campaigns = [];
    liveMailHistoryState.campaignDetail = null;
    liveMailHistoryState.readFilter = 'all';
    liveMailHistoryState.recipientFilter = '';
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
