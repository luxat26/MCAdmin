import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db, tx, txForeignKeysOff, insertRegistration, deleteRegistration, getRegistration, revertAuditAction, audit } from '../src/db.js';
import { MIGRATIONS, runMigrations } from '../src/db/migrations.js';
import { interpolateTemplate } from '../src/domain/template-vars.js';
import { compileEmail } from '../src/email.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import {
  deleteLiveMailCampaign,
  getRegistrationLiveMailHistory,
  filterRowsByLiveMailHistory
} from '../src/db/repos/live-mail.repo.js';
import { updateKioskData } from '../src/db/repos/kiosk.repo.js';
import { renderKioskLiveMessagesHtml } from '../public/js/kiosk-live-mail.js';
import { escapeHtml } from '../public/js/kiosk.js';
import { buildLiveMailHoverTooltipHtml } from '../public/js/admin/core/toast.js';
import { normalizeClientFiltersState, formatClientFilterSummary } from '../public/js/admin/core/filter-controls.js';
import { insertVariableIntoField } from '../public/js/admin/core/template-var-picker.js';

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

test('Migrace 008_live_mail: idempotence, šablony, can_live_mail a převod legacy kiosk_message', () => {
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

  // Run migrations 001..007 first so we can seed a legacy kiosk_message before 008
  const idx008 = MIGRATIONS.findIndex((m) => m.name === '008_live_mail');
  const preMigrations = MIGRATIONS.slice(0, idx008);
  runMigrations(mem, memTx, preMigrations);
  mem.prepare("INSERT INTO registrations (created_at, updated_at, first_name, last_name, kiosk_message) VALUES ('2026-06-01 10:00:00', '2026-06-01 10:00:00', 'Legacy', 'Karel', 'Vítej ze staré verze!')").run();

  const applied008 = runMigrations(mem, memTx, MIGRATIONS, txForeignKeysOff);
  assert.ok(applied008.some((m) => m.name === '008_live_mail'));
  assert.equal(runMigrations(mem, memTx, MIGRATIONS, txForeignKeysOff).length, 0);

  const userCols = new Set(mem.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  assert.ok(userCols.has('can_live_mail'));

  const tables = new Set(mem.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  assert.ok(tables.has('live_mail_templates'));
  assert.ok(tables.has('live_mail_campaigns'));
  assert.ok(tables.has('live_mail_messages'));

  const tpls = mem.prepare('SELECT key FROM live_mail_templates').all().map((t) => t.key);
  assert.ok(tpls.includes('general_info'));
  assert.ok(tpls.includes('program_change'));
  assert.ok(tpls.includes('accommodation_info'));

  const migratedMsgs = mem.prepare('SELECT * FROM live_mail_messages').all();
  assert.equal(migratedMsgs.length, 1);
  assert.equal(migratedMsgs[0].body, 'Vítej ze staré verze!');
  assert.equal(migratedMsgs[0].recipient_name, 'Legacy Karel');
  assert.equal(migratedMsgs[0].read_at, '');
  mem.close();
});

test('L0 interpolateTemplate & ADR-003 sloupcová slepota v compileEmail i compileLiveMessage', async () => {
  const reg = {
    id: 50,
    seq_id: 50,
    first_name: 'Jan',
    last_name: 'Ochrana',
    email: 'jan@example.com',
    accommodation_bed: 'Pokoj 05 / Lůžko 2',
    custom_shirt_note: 'Bez potisku $& $1',
    allergies: 'TAJNA_ALERGIE_ARASIDY',
    phone: '+420 999 888 777',
    missing_col: null,
  };

  const out = interpolateTemplate('Ahoj {{first_name}}, lůžko {{accommodation_bed}}, poznámka {{custom_shirt_note}}, prázdné=[{{missing_col}}], tajné={{allergies}}', reg, {
    allowedColumns: ['first_name', 'accommodation_bed', 'custom_shirt_note', 'missing_col'],
  });
  assert.ok(out.includes('Ahoj Jan'));
  assert.ok(out.includes('Pokoj 05 / Lůžko 2'));
  assert.ok(out.includes('Bez potisku $& $1'));
  assert.ok(out.includes('prázdné=[]'));
  assert.equal(out.includes('TAJNA_ALERGIE_ARASIDY'), false);

  const liveCompiled = compileLiveMessage({
    template: { subject: 'Info {{first_name}}', body: 'Pokoj: {{accommodation_bed}}, Alergie: {{allergies}}' },
    registration: reg,
    allowedColumns: ['first_name', 'accommodation_bed'],
  });
  assert.equal(liveCompiled.subject, 'Info Jan');
  assert.ok(liveCompiled.body.includes('Pokoj 05 / Lůžko 2'));
  assert.equal(liveCompiled.body.includes('TAJNA_ALERGIE_ARASIDY'), false);

  const emailCompiled = await compileEmail({
    template: { subject: 'E-mail {{first_name}}', body: 'Vlastní: {{custom_shirt_note}} | Alergie: {{allergies}}' },
    registration: reg,
    allowedColumns: ['first_name', 'custom_shirt_note'],
  });
  assert.ok(emailCompiled.text.includes('Bez potisku $& $1'));
  assert.equal(emailCompiled.text.includes('TAJNA_ALERGIE_ARASIDY'), false);
});

test('Live Mail API, RBAC, bulk rozesílka, filtry, mazání, Time-Travel, veřejná karta & SSE', async (t) => {
  const ts = Date.now();
  const regPairedId = insertRegistration({
    first_name: 'Lucie',
    last_name: 'Kiosková',
    email: `lucie.live.${ts}@example.com`,
    allergies: 'CITLIVA_ALERGIE_LIVE',
    accommodation_house: 'Hotel Rada',
    accommodation_bed: 'Pokoj 02 / Lůžko 1',
    tshirt_size: 'M',
  });
  const regUnpairedId = insertRegistration({
    first_name: 'Marek',
    last_name: 'BezCipu',
    email: `marek.live.${ts}@example.com`,
    accommodation_house: 'Domov mládeže',
    accommodation_bed: 'Pokoj 04 / Lůžko 2',
  });
  const uidPaired = `MC-LM${ts.toString(16).slice(-6).toUpperCase()}`;
  updateKioskData(regPairedId, { nfcUid: uidPaired, actor: 'test' });

  const userRes = db.prepare(`
    INSERT INTO users (email, name, role, status, is_test, columns, can_edit, can_email, can_live_mail, created_at)
    VALUES (?, 'Live Mail Admin', 'admin', 'active', 1, ?, 0, 0, 0, datetime('now'))
  `).run(`livemail.admin.${ts}@test.local`, JSON.stringify(['first_name', 'last_name', 'accommodation_bed']));
  const liveAdminId = Number(userRes.lastInsertRowid);

  const createdCampaignIds = [];
  const createdTplIds = [];

  t.after(() => {
    for (const cid of createdCampaignIds) {
      try { deleteLiveMailCampaign(cid, 'test-cleanup'); } catch {}
    }
    for (const tid of createdTplIds) {
      try { db.prepare('DELETE FROM live_mail_templates WHERE id = ?').run(tid); } catch {}
    }
    for (const rid of [regPairedId, regUnpairedId]) {
      try { deleteRegistration(rid); } catch {}
      try {
        const msgIds = db.prepare('SELECT DISTINCT campaign_id FROM live_mail_messages WHERE registration_id = ?').all(rid);
        db.prepare('DELETE FROM live_mail_messages WHERE registration_id = ?').run(rid);
        for (const m of msgIds) {
          const left = db.prepare('SELECT COUNT(*) AS cnt FROM live_mail_messages WHERE campaign_id = ?').get(m.campaign_id)?.cnt || 0;
          if (left === 0) db.prepare('DELETE FROM live_mail_campaigns WHERE id = ?').run(m.campaign_id);
        }
      } catch {}
    }
    try { db.prepare('DELETE FROM users WHERE id = ?').run(liveAdminId); } catch {}
  });

  const superCookie = await devLogin({ email: 'superadmin@test.local' });
  const pepikCookie = await devLogin({ email: 'pepik@test.local' });
  const liveAdminCookie = await devLogin({ userId: liveAdminId });

  await t.test('401 nepřihlášený, 403 bez canLiveMail a 403 bez CSRF hlavičky', async () => {
    assert.equal((await apiReq('/api/admin/live-mail/templates')).status, 401);
    assert.equal((await apiReq('/api/admin/live-mail/preview', { method: 'POST', body: { customSubject: 'X', customBody: 'Y' } })).status, 401);

    for (const [method, url, body] of [
      ['GET', '/api/admin/live-mail/history'],
      ['GET', '/api/admin/live-mail/history/1'],
      ['POST', '/api/admin/live-mail/templates', { name: 'X', subject: 'Y' }],
      ['DELETE', '/api/admin/live-mail/templates/1'],
      ['POST', '/api/admin/live-mail/preview', { customSubject: 'X', customBody: 'Y' }],
      ['POST', '/api/admin/live-mail/send-bulk', { recipientIds: [regPairedId], customSubject: 'X', customBody: 'Y' }],
      ['DELETE', '/api/admin/live-mail/history/1'],
      ['DELETE', '/api/admin/live-mail/messages/1'],
    ]) {
      assert.equal((await apiReq(url, { method, cookie: pepikCookie, body })).status, 403, `Expected 403 for pepik on ${method} ${url}`);
    }
    assert.equal((await apiReq('/api/admin/live-mail/templates', { cookie: liveAdminCookie })).status, 403);
    assert.equal(
      (await fetch(`${BASE}/api/admin/live-mail/send-bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ recipientIds: [regPairedId], customSubject: 'X', customBody: 'Y' }),
      })).status,
      403
    );
  });

  await t.test('POST /users/:id/approve s canLiveMail + ADR-003 náhled bez registrationId i v /email/preview', async () => {
    const pendId = Number(db.prepare(
      "INSERT INTO users (email, name, role, status, is_test, columns, created_at) VALUES (?, 'Pending Live User', 'admin', 'pending', 1, '[]', datetime('now'))"
    ).run(`pending.live.${ts}@test.local`).lastInsertRowid);
    try {
      const appRes = await apiReq(`/api/admin/users/${pendId}/approve`, {
        method: 'POST',
        cookie: superCookie,
        body: { role: 'admin', columns: ['first_name'], accessAdmin: true, canEmail: true, canLiveMail: true },
      });
      assert.equal(appRes.status, 200);
      const row = db.prepare('SELECT can_live_mail, status FROM users WHERE id = ?').get(pendId);
      assert.equal(row.status, 'active');
      assert.equal(row.can_live_mail, 1);

      const pendCookie = await devLogin({ userId: pendId });
      const livePrev = await (await apiReq('/api/admin/live-mail/preview', {
        method: 'POST', cookie: pendCookie, body: { customSubject: 'Ahoj {{first_name}}', customBody: 'Alergie={{allergies}}' },
      })).json();
      assert.equal(livePrev.preview.subject, 'Ahoj Jan');
      assert.equal(livePrev.preview.body.includes('Bez laktózy'), false);

      const emailPrev = await (await apiReq('/api/admin/email/preview', {
        method: 'POST', cookie: pendCookie, body: { registrationId: regPairedId, customSubject: 'Mail {{first_name}}', customBody: 'Tajné={{allergies}}' },
      })).json();
      assert.equal(emailPrev.preview.text.includes('CITLIVA_ALERGIE_LIVE'), false);
    } finally {
      try { db.prepare('DELETE FROM users WHERE id = ?').run(pendId); } catch {}
    }
  });

  await t.test('Superadmin přidělí canLiveMail přes PATCH /users/:id; admin bez canEmail má přístup k Poště Live a respektuje ADR-003', async () => {
    const patchRes = await apiReq(`/api/admin/users/${liveAdminId}`, { method: 'PATCH', cookie: superCookie, body: { canLiveMail: true } });
    assert.equal(patchRes.status, 200);
    const updatedUser = await patchRes.json();
    assert.equal(updatedUser.canLiveMail, true);
    assert.equal(updatedUser.permissions.canLiveMail, true);

    assert.equal((await apiReq('/api/admin/live-mail/templates', { cookie: liveAdminCookie })).status, 200);
    assert.equal((await apiReq('/api/admin/email/config', { cookie: liveAdminCookie })).status, 403);

    const prevRes = await apiReq('/api/admin/live-mail/preview', {
      method: 'POST', cookie: liveAdminCookie,
      body: { registrationId: regPairedId, customSubject: 'Pokoj {{first_name}}', customBody: 'Lůžko={{accommodation_bed}}, Alergie={{allergies}}' },
    });
    assert.equal(prevRes.status, 200);
    const prevData = await prevRes.json();
    assert.ok(prevData.preview.body.includes('Pokoj 02 / Lůžko 1'));
    assert.equal(prevData.preview.body.includes('CITLIVA_ALERGIE_LIVE'), false);
  });

  let customTplKey = `live_custom_${ts}`;
  let customTplId = null;

  await t.test('CRUD vlastních Live šablon + ochrana systémové šablony', async () => {
    const tpls = (await (await apiReq('/api/admin/live-mail/templates', { cookie: liveAdminCookie })).json()).templates;
    const sysTpl = tpls.find((x) => x.is_system === 1);
    assert.ok(sysTpl);
    assert.equal((await apiReq(`/api/admin/live-mail/templates/${sysTpl.id}`, { method: 'DELETE', cookie: liveAdminCookie })).status, 400);
    assert.equal((await apiReq('/api/admin/live-mail/templates', { method: 'POST', cookie: liveAdminCookie, body: { name: '', subject: '' } })).status, 400);

    const saveRes = await apiReq('/api/admin/live-mail/templates', {
      method: 'POST', cookie: liveAdminCookie,
      body: { key: customTplKey, name: `Test Šablona ${ts}`, subject: `Změna ${ts} pro {{first_name}}`, body: 'Postel: {{accommodation_bed}}' },
    });
    assert.equal(saveRes.status, 200);
    customTplId = (await saveRes.json()).template.id;
    createdTplIds.push(customTplId);

    const updRes = await apiReq('/api/admin/live-mail/templates', {
      method: 'POST', cookie: liveAdminCookie,
      body: { id: customTplId, name: `Test Šablona Upd ${ts}`, subject: `Změna ${ts} pro {{first_name}}`, body: 'Postel: {{accommodation_bed}}!' },
    });
    assert.equal(updRes.status, 200);
    assert.equal((await updRes.json()).template.name, `Test Šablona Upd ${ts}`);
  });

  let bulkCampId1 = null;
  let bulkCampId2 = null;

  await t.test('Bulk rozesílka všem (s NFC i bez NFC), skipAlreadySent, historie, _live_mail_history filtr a ADR-003 skrytí', async () => {
    const send1 = await apiReq('/api/admin/live-mail/send-bulk', {
      method: 'POST', cookie: liveAdminCookie,
      body: { recipientIds: [regPairedId], templateKey: customTplKey, customSubject: `Pokoj info ${ts}`, customBody: 'Ahoj {{first_name}}, tvé lůžko je {{accommodation_bed}}.' },
    });
    assert.equal(send1.status, 200);
    const d1 = await send1.json();
    assert.equal(d1.sent, 1);
    assert.equal(d1.pairedCount, 1);
    bulkCampId1 = d1.campaignId;
    createdCampaignIds.push(bulkCampId1);

    const send2 = await apiReq('/api/admin/live-mail/send-bulk', {
      method: 'POST', cookie: liveAdminCookie,
      body: { recipientIds: [regPairedId, regUnpairedId], templateKey: customTplKey, customSubject: `Pokoj info ${ts}`, customBody: 'Ahoj {{first_name}}, tvé lůžko je {{accommodation_bed}}.', skipAlreadySent: true },
    });
    assert.equal(send2.status, 200);
    const d2 = await send2.json();
    assert.equal(d2.sent, 1);
    assert.equal(d2.skipped, 1);
    assert.equal(d2.pairedCount, 0);
    bulkCampId2 = d2.campaignId;
    createdCampaignIds.push(bulkCampId2);

    const send3 = await apiReq('/api/admin/live-mail/send-bulk', {
      method: 'POST', cookie: superCookie,
      body: { recipientIds: [regPairedId], customSubject: `Druhá zpráva ${ts}`, customBody: 'Sraz u vchodu v 18:00.' },
    });
    assert.equal(send3.status, 200);
    createdCampaignIds.push((await send3.json()).campaignId);

    // Verify /registrations and /:id projections + ADR-003 hiding for pepik
    const regsAllowed = await (await fetch(`${BASE}/api/admin/registrations?ids=${regPairedId},${regUnpairedId}`, { headers: { Cookie: liveAdminCookie } })).json();
    const rowPaired = regsAllowed.rows.find((r) => r.id === regPairedId);
    assert.equal(rowPaired.live_mail_count, 2);
    assert.equal(rowPaired.has_nfc, true);

    const regsPepik = await (await fetch(`${BASE}/api/admin/registrations?ids=${regPairedId}`, { headers: { Cookie: pepikCookie } })).json();
    const pepikRow = regsPepik.rows.find((r) => r.id === regPairedId);
    assert.equal(Object.prototype.hasOwnProperty.call(pepikRow, 'live_mail_count'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(pepikRow, 'live_mail_preview'), false);

    const detailAllowed = await (await fetch(`${BASE}/api/admin/registrations/${regPairedId}`, { headers: { Cookie: liveAdminCookie } })).json();
    assert.equal(detailAllowed.live_mail_history.length, 2);
    const detailPepik = await (await fetch(`${BASE}/api/admin/registrations/${regPairedId}`, { headers: { Cookie: pepikCookie } })).json();
    assert.equal(Object.prototype.hasOwnProperty.call(detailPepik, 'live_mail_history'), false);

    // Filter _live_mail_history via /registrations and repo helper
    const colValsAllowed = await (await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: liveAdminCookie } })).json();
    assert.ok(Array.isArray(colValsAllowed._live_mail_history));
    const colValsPepik = await (await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: pepikCookie } })).json();
    assert.equal(colValsPepik._live_mail_history, undefined);

    const sentFilter = encodeURIComponent(JSON.stringify({ _live_mail_history: { mode: 'sent', values: [`subj:Druhá zpráva ${ts}`] } }));
    const filteredSent = await (await fetch(`${BASE}/api/admin/registrations?ids=${regPairedId},${regUnpairedId}&filters=${sentFilter}`, { headers: { Cookie: superCookie } })).json();
    assert.deepEqual(filteredSent.rows.map((r) => r.id), [regPairedId]);
    // Správce bez všech sloupců podle předmětu nefiltruje: předmět může nést skrytou hodnotu (#526).
    const filteredLimited = await (await fetch(`${BASE}/api/admin/registrations?ids=${regPairedId},${regUnpairedId}&filters=${sentFilter}`, { headers: { Cookie: liveAdminCookie } })).json();
    assert.deepEqual(filteredLimited.rows, []);

    const tplFilter = encodeURIComponent(JSON.stringify({ _live_mail_history: { mode: 'sent', values: [`tpl:${customTplKey}`] } }));
    const filteredTpl = await (await fetch(`${BASE}/api/admin/registrations?ids=${regPairedId},${regUnpairedId}&filters=${tplFilter}`, { headers: { Cookie: liveAdminCookie } })).json();
    assert.equal(filteredTpl.rows.length, 2);

    // Pepík bez canLiveMail nesmí filtr použít: nevrátí nic, aby se seznam nerozšířil (#344)
    const pepikFiltered = await (await fetch(`${BASE}/api/admin/registrations?ids=${regPairedId},${regUnpairedId}&filters=${sentFilter}`, { headers: { Cookie: pepikCookie } })).json();
    assert.equal(pepikFiltered.rows.length, 0);

    const notSentRows = filterRowsByLiveMailHistory([{ id: regPairedId }, { id: regUnpairedId }], { mode: 'not_sent', values: [`subj:Druhá zpráva ${ts}`] });
    assert.deepEqual(notSentRows.map((r) => r.id), [regUnpairedId]);

    // GET /history a /history/:id
    const histListRes = await fetch(`${BASE}/api/admin/live-mail/history`, { headers: { Cookie: liveAdminCookie } });
    assert.equal(histListRes.status, 200);
    const histList = await histListRes.json();
    assert.ok(Array.isArray(histList.campaigns) && histList.campaigns.some((c) => c.id === bulkCampId1));

    const histDetRes = await fetch(`${BASE}/api/admin/live-mail/history/${bulkCampId1}`, { headers: { Cookie: liveAdminCookie } });
    assert.equal(histDetRes.status, 200);
    const histDet = await histDetRes.json();
    assert.equal(histDet.recipients[0].has_nfc, true);
    assert.equal((await fetch(`${BASE}/api/admin/live-mail/history/99999999`, { headers: { Cookie: liveAdminCookie } })).status, 404);
  });

  await t.test('Veřejný /api/kiosk/lookup + renderKioskLiveMessagesHtml + SSE /api/kiosk/card-events bez PII', async () => {
    const cardRes = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uidPaired)}`);
    assert.equal(cardRes.status, 200);
    const { card } = await cardRes.json();
    assert.equal(card.live_messages.length, 2);
    assert.equal(card.live_messages[0].subject, `Druhá zpráva ${ts}`);
    assert.equal(Object.prototype.hasOwnProperty.call(card, 'email'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(card, 'allergies'), false);

    const html = renderKioskLiveMessagesHtml(card, escapeHtml);
    assert.ok(html.includes('id="kioskPersonalMessageBox"'));
    assert.ok(html.includes(`Druhá zpráva ${ts}`));
    assert.ok(html.includes('id="kioskOlderMessagesBox"'));
    assert.ok(html.includes('Starší zprávy (1)'));

    // SSE negative checks
    assert.equal((await fetch(`${BASE}/api/kiosk/card-events`)).status, 400);
    assert.equal((await fetch(`${BASE}/api/kiosk/card-events?uid=MC-NEEXISTUJE`)).status, 404);

    // SSE live ping check (zero PII)
    const sseUrl = new URL(`${BASE}/api/kiosk/card-events?uid=${encodeURIComponent(uidPaired)}`);
    const receivedFrames = await new Promise((resolve, reject) => {
      const req = http.get(sseUrl, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'] || '', /text\/event-stream/);
        let buf = '';
        let triggered = false;
        res.on('data', async (chunk) => {
          buf += chunk.toString('utf8');
          if (!triggered && buf.includes('event: connected')) {
            triggered = true;
            const pushRes = await fetch(`${BASE}/api/admin/live-mail/send-bulk`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
              body: JSON.stringify({
                recipientIds: [regPairedId],
                customSubject: `SSE Ping ${ts}`,
                customBody: 'Živá aktualizace bez PII',
              }),
            });
            createdCampaignIds.push((await pushRes.json()).campaignId);
          }
          if (buf.includes('event: card_updated')) {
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
        reject(new Error('SSE timeout waiting for card_updated'));
      }, 4000);
    });

    assert.ok(receivedFrames.includes('event: card_updated'));
    assert.equal(receivedFrames.includes('Lucie'), false, 'SSE ping nesmí obsahovat žádná PII!');
    assert.equal(receivedFrames.includes('Živá aktualizace'), false);
  });

  await t.test('Mazání jednotlivé zprávy, celé kampaně a sjednocení s NFC Kioskem + Time-Travel (ADR-002)', async () => {
    const histBefore = getRegistrationLiveMailHistory(regPairedId);
    const newestMsgId = histBefore[0].id;

    // Delete single message
    const delMsgRes = await fetch(`${BASE}/api/admin/live-mail/messages/${newestMsgId}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: liveAdminCookie },
    });
    assert.equal(delMsgRes.status, 200);

    const cardAfterMsgDel = (await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uidPaired)}`)).json()).card;
    assert.equal(cardAfterMsgDel.live_messages.length, histBefore.length - 1);

    // Delete bulk campaign 1
    const delCampRes = await fetch(`${BASE}/api/admin/live-mail/history/${bulkCampId1}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: liveAdminCookie },
    });
    assert.equal(delCampRes.status, 200);

    // NFC Kiosk 1:1 message unifies with live_messages
    const kioskPatchRes = await fetch(`${BASE}/api/admin/kiosk/participants/${regPairedId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
      body: JSON.stringify({ kioskMessage: 'Vzkaz přímo z NFC Kiosku' }),
    });
    assert.equal(kioskPatchRes.status, 200);

    const cardAfterKiosk = (await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uidPaired)}`)).json()).card;
    assert.ok(cardAfterKiosk.live_messages.some((m) => m.body === 'Vzkaz přímo z NFC Kiosku'));

    // Vymazání vzkazu z Kiosku smaže jen kiosk_single a ponechá hromadné zprávy
    const kioskClearRes = await fetch(`${BASE}/api/admin/kiosk/participants/${regPairedId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
      body: JSON.stringify({ kioskMessage: '' }),
    });
    assert.equal(kioskClearRes.status, 200);
    const cardAfterClear = (await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uidPaired)}`)).json()).card;
    assert.equal(cardAfterClear.live_messages.some((m) => m.body === 'Vzkaz přímo z NFC Kiosku'), false);

    // 404 při mazání neexistující kampaně/zprávy + odstranění prázdné kampaně po smazání poslední zprávy
    assert.equal((await fetch(`${BASE}/api/admin/live-mail/history/99999999`, { method: 'DELETE', headers: { 'X-Requested-With': 'fetch', Cookie: liveAdminCookie } })).status, 404);
    assert.equal((await fetch(`${BASE}/api/admin/live-mail/messages/99999999`, { method: 'DELETE', headers: { 'X-Requested-With': 'fetch', Cookie: liveAdminCookie } })).status, 404);

    const unpairedMsgs = getRegistrationLiveMailHistory(regUnpairedId);
    assert.equal(unpairedMsgs.length, 1);
    const delLastMsg = await fetch(`${BASE}/api/admin/live-mail/messages/${unpairedMsgs[0].id}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: liveAdminCookie },
    });
    assert.equal(delLastMsg.status, 200);
    assert.equal((await fetch(`${BASE}/api/admin/live-mail/history/${bulkCampId2}`, { headers: { Cookie: liveAdminCookie } })).status, 404);
    assert.equal(getRegistration(regUnpairedId).kiosk_message, '');

    // Smazání vlastní šablony -> 200
    assert.equal((await fetch(`${BASE}/api/admin/live-mail/templates/${customTplId}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: liveAdminCookie },
    })).status, 200);

    // ADR-002 Time-Travel delete & restore keeps Live Mail history intact
    const snapshot = deleteRegistration(regPairedId);
    audit({ actor: 'test', action: 'delete', registrationId: regPairedId, oldValue: JSON.stringify(snapshot), note: 'ADR-002 test' });
    const delAudit = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND action = 'delete' ORDER BY id DESC LIMIT 1").get(regPairedId);
    revertAuditAction(delAudit.id, 'test');
    assert.ok(getRegistration(regPairedId));
    assert.ok(getRegistrationLiveMailHistory(regPairedId).some((m) => m.subject === `Druhá zpráva ${ts}`));
  });

  await t.test('Admin HTML, frontend helpery (filtr, var-picker, kiosk-inbox) a XSS tooltip sanity check', () => {
    const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
    for (const id of [
      'tabLiveMail', 'view-live-mail', 'switchLiveMailHistory', 'btnLiveMailSelected',
      'emailTableVarSelect', 'liveMailTableVarSelect', 'participantLiveMailHistorySection', 'permUserCanLiveMail'
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Chybí element #${id} v admin.html`);
    }
    const tipHtml = buildLiveMailHoverTooltipHtml({
      live_mail_count: 1,
      live_mail_preview: [{ subject: '<img onerror=alert(1)>', body: '<script>x</script>', sent_at: '2026-06-01' }],
    });
    assert.equal(tipHtml.includes('<script>'), false);
    assert.ok(tipHtml.includes('&lt;img onerror=alert(1)&gt;'));

    const norm = normalizeClientFiltersState({ _live_mail_history: { mode: 'sent', values: ['__any__'] } });
    assert.deepEqual(norm._live_mail_history, { values: ['__any__'], text: '', mode: 'sent' });
    assert.ok(formatClientFilterSummary('_live_mail_history', norm._live_mail_history).startsWith('Už dostali:'));

    const mockInput = { value: 'Ahoj !', selectionStart: 5, selectionEnd: 5 };
    insertVariableIntoField(mockInput, 'custom_var');
    assert.equal(mockInput.value, 'Ahoj {{custom_var}}!');
    assert.equal(mockInput.selectionStart, 19);

    assert.equal(renderKioskLiveMessagesHtml({}, escapeHtml), '');
    const singleHtml = renderKioskLiveMessagesHtml({ live_messages: [{ id: 1, subject: 'S', body: 'B', sent_at: '10:00' }] }, escapeHtml);
    assert.equal(singleHtml.includes('kioskOlderMessagesBox'), false);
  });
});
