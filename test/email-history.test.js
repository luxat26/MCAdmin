import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db, tx, insertRegistration, deleteRegistration, getEmailConfig, saveEmailConfig } from '../src/db.js';
import { MIGRATIONS, runMigrations } from '../src/db/migrations.js';
import {
  recordEmailCampaign,
  getRegistrationEmailSummaries,
  getRegistrationEmailHistory,
  listEmailCampaigns,
  getEmailCampaignDetail,
  deleteEmailCampaign,
  clearSimulatedEmailCampaigns,
  getAlreadySentRegistrationIds,
  getEmailHistoryFilterOptions,
  filterRowsByEmailHistory,
} from '../src/db/repos/email-history.repo.js';
import { sendBulkEmails, sendAutoConfirmEmail } from '../src/email.js';
import {
  emailHistoryState,
  renderParticipantEmailHistory,
  countAlreadySentForCompose,
} from '../public/js/admin/windows/email-history.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie);
  return cookie;
}

test('Migration 007_email_history: idempotence and table/index creation', () => {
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
  const first = runMigrations(mem, memTx, MIGRATIONS);
  assert.ok(first.some((m) => m.name === '007_email_history'));
  const second = runMigrations(mem, memTx, MIGRATIONS);
  assert.equal(second.length, 0);

  const tables = new Set(mem.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  assert.ok(tables.has('email_campaigns'));
  assert.ok(tables.has('email_logs'));
  const indexes = new Set(mem.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name));
  assert.ok(indexes.has('idx_email_logs_campaign'));
  assert.ok(indexes.has('idx_email_logs_reg'));
  assert.ok(indexes.has('idx_email_logs_tpl'));
  mem.close();
});

test('Repo & Email Service: tracking campaigns, autoconfirm, skipAlreadySent, and cleanup', async (t) => {
  const prevCfg = getEmailConfig();
  saveEmailConfig({ simulationMode: true, autoConfirmEnabled: true });

  const ts = Date.now();
  const r1 = insertRegistration({ first_name: 'EmailA', last_name: 'Test', email: `emaila-${ts}@example.com` });
  const r2 = insertRegistration({ first_name: 'EmailB', last_name: 'Test', email: `emailb-${ts}@example.com` });
  const r3 = insertRegistration({ first_name: 'EmailC', last_name: 'Test', email: `emailc-${ts}@example.com` });
  const createdCampaignIds = [];

  t.after(() => {
    saveEmailConfig(prevCfg);
    for (const cid of createdCampaignIds) {
      try { deleteEmailCampaign(cid, 'test-cleanup'); } catch {}
    }
    for (const rid of [r1, r2, r3]) {
      try { deleteRegistration(rid); } catch {}
    }
  });

  await t.test('sendBulkEmails() records campaign and per-recipient logs, and skipAlreadySent avoids duplicates', async () => {
    const tpl = {
      key: `tpl_track_${ts}`,
      name: 'Test Tracker Šablona',
      subject: `Pozvánka ${ts} – {{first_name}}`,
      body: 'Ahoj {{first_name}}, těšíme se!',
    };
    const res1 = await sendBulkEmails({
      recipients: [
        { id: r1, seq_id: 1, first_name: 'EmailA', last_name: 'Test', email: `emaila-${ts}@example.com` },
        { id: r2, seq_id: 2, first_name: 'EmailB', last_name: 'Test', email: `emailb-${ts}@example.com` },
      ],
      template: tpl,
      actor: 'tester',
    });
    assert.equal(res1.sent, 2);
    assert.equal(res1.skipped, 0);
    assert.ok(res1.campaignId);
    createdCampaignIds.push(res1.campaignId);

    const summaries = getRegistrationEmailSummaries();
    assert.equal(summaries.get(r1)?.count, 1);
    assert.equal(summaries.get(r2)?.count, 1);
    assert.equal(summaries.get(r3), undefined);

    const alreadySet = getAlreadySentRegistrationIds({ templateKey: tpl.key });
    assert.equal(alreadySet.has(r1), true);
    assert.equal(alreadySet.has(r2), true);
    assert.equal(alreadySet.has(r3), false);

    // Send again with skipAlreadySent = true including r1, r2, and new r3 -> only r3 gets sent
    const res2 = await sendBulkEmails({
      recipients: [
        { id: r1, seq_id: 1, first_name: 'EmailA', last_name: 'Test', email: `emaila-${ts}@example.com` },
        { id: r2, seq_id: 2, first_name: 'EmailB', last_name: 'Test', email: `emailb-${ts}@example.com` },
        { id: r3, seq_id: 3, first_name: 'EmailC', last_name: 'Test', email: `emailc-${ts}@example.com` },
      ],
      template: tpl,
      actor: 'tester',
      skipAlreadySent: true,
    });
    assert.equal(res2.sent, 1);
    assert.equal(res2.skipped, 2);
    assert.ok(res2.campaignId);
    createdCampaignIds.push(res2.campaignId);

    const histR3 = getRegistrationEmailHistory(r3);
    assert.equal(histR3.length, 1);
    assert.equal(histR3[0].template_key, tpl.key);
    assert.equal(histR3[0].simulated, true);

    // Filter helpers: not_sent vs sent
    const allRows = [{ id: r1 }, { id: r2 }, { id: r3 }];
    const onlyR3MissingCustom = filterRowsByEmailHistory(allRows, { mode: 'not_sent', values: [`tpl:${tpl.key}`] });
    assert.equal(onlyR3MissingCustom.length, 0);

    // Add an extra registration that never got any email
    const r4 = insertRegistration({ first_name: 'EmailD', last_name: 'Test', email: `emaild-${ts}@example.com` });
    try {
      const missingAny = filterRowsByEmailHistory([...allRows, { id: r4 }], { mode: 'not_sent', values: ['__any__'] });
      assert.deepEqual(missingAny.map((x) => x.id), [r4]);
      const gotTpl = filterRowsByEmailHistory([...allRows, { id: r4 }], { mode: 'sent', values: [`tpl:${tpl.key}`] });
      assert.deepEqual(gotTpl.map((x) => x.id), [r1, r2, r3]);
    } finally {
      deleteRegistration(r4);
    }
  });

  await t.test('sendAutoConfirmEmail() logs autoconfirm into email_campaigns & email_logs', async () => {
    const beforeCount = getRegistrationEmailHistory(r3).length;
    const res = await sendAutoConfirmEmail({
      id: r3,
      seq_id: 3,
      form_id: 1,
      first_name: 'EmailC',
      last_name: 'Test',
      email: `emailc-${ts}@example.com`,
      ticket_type: 'Standard',
    });
    assert.equal(res.ok, true);
    const afterHist = getRegistrationEmailHistory(r3);
    assert.equal(afterHist.length, beforeCount + 1);
    assert.equal(afterHist[0].kind, 'autoconfirm');
    createdCampaignIds.push(afterHist[0].campaign_id);
  });
});

test('API: Email History endpoints, ADR-003 permissions, /email/test exclusion & UI structure', async (t) => {
  const prevCfg = getEmailConfig();
  saveEmailConfig({ simulationMode: true });

  const superCookie = await devLogin('superadmin@test.local');
  const pepikCookie = await devLogin('pepik@test.local'); // pepik has can_email = 0

  const ts = Date.now();
  const rA = insertRegistration({ first_name: 'HistA', last_name: 'Novak', email: `hista-${ts}@example.com` });
  const rB = insertRegistration({ first_name: 'HistB', last_name: 'Svoboda', email: `histb-${ts}@example.com` });
  const createdCampaignIds = [];

  t.after(() => {
    saveEmailConfig(prevCfg);
    for (const cid of createdCampaignIds) {
      try { deleteEmailCampaign(cid, 'test-cleanup'); } catch {}
    }
    for (const rid of [rA, rB]) {
      try { deleteRegistration(rid); } catch {}
    }
  });

  await t.test('Security: 401 unauthenticated and 403 for user without canEmail / missing CSRF', async () => {
    assert.equal((await fetch(`${BASE}/api/admin/email/history`)).status, 401);
    assert.equal((await fetch(`${BASE}/api/admin/email/history`, { headers: { Cookie: pepikCookie } })).status, 403);
    assert.equal(
      (await fetch(`${BASE}/api/admin/email/history/clear-simulated`, {
        method: 'POST',
        headers: { Cookie: superCookie }, // missing X-Requested-With
      })).status,
      403
    );
  });

  await t.test('POST /email/test does NOT add participant email history', async () => {
    const testRes = await fetch(`${BASE}/api/admin/email/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
      body: JSON.stringify({
        targetEmail: `hista-${ts}@example.com`,
        customSubject: `Test Only ${ts}`,
        customBody: 'Test body',
        registrationId: rA,
      }),
    });
    assert.equal(testRes.status, 200);
    assert.equal(getRegistrationEmailHistory(rA).length, 0);
  });

  await t.test('POST /email/send-bulk -> history list/detail, ADR-003 hiding for pepik, _email_history filter & delete', async () => {
    const bulkRes = await fetch(`${BASE}/api/admin/email/send-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
      body: JSON.stringify({
        recipientIds: [rA],
        customSubject: `Kampaň ${ts}`,
        customBody: 'Ahoj {{first_name}}',
      }),
    });
    assert.equal(bulkRes.status, 200);
    const bulkData = await bulkRes.json();
    assert.equal(bulkData.sent, 1);
    assert.ok(bulkData.campaignId);
    createdCampaignIds.push(bulkData.campaignId);

    // Superadmin gets email_count & email_preview in /registrations and email_history in /:id
    const regListRes = await fetch(`${BASE}/api/admin/registrations?ids=${rA},${rB}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(regListRes.status, 200);
    const regList = await regListRes.json();
    const rowA = regList.rows.find((x) => x.id === rA);
    const rowB = regList.rows.find((x) => x.id === rB);
    assert.equal(rowA.email_count, 1);
    assert.equal(rowA.email_preview.length, 1);
    assert.equal(rowA.email_preview[0].subject, `Kampaň ${ts}`);
    assert.equal(rowB.email_count, 0);

    const regDetailRes = await fetch(`${BASE}/api/admin/registrations/${rA}`, {
      headers: { Cookie: superCookie },
    });
    const regDetail = await regDetailRes.json();
    assert.equal(regDetail.email_history.length, 1);

    // ADR-003: Pepik (without canEmail) NEVER gets email_count, email_preview, email_history, or _email_history
    const pepikList = await (await fetch(`${BASE}/api/admin/registrations?ids=${rA},${rB}`, {
      headers: { Cookie: pepikCookie },
    })).json();
    assert.equal(pepikList.rows[0].email_count, undefined);
    assert.equal(pepikList.rows[0].email_preview, undefined);

    const pepikDetail = await (await fetch(`${BASE}/api/admin/registrations/${rA}`, {
      headers: { Cookie: pepikCookie },
    })).json();
    assert.equal(pepikDetail.email_history, undefined);

    const pepikVals = await (await fetch(`${BASE}/api/admin/column-values`, {
      headers: { Cookie: pepikCookie },
    })).json();
    assert.equal(pepikVals._email_history, undefined);

    // Superadmin filters by _email_history mode 'not_sent' -> finds only rB
    const filterNotSent = encodeURIComponent(
      JSON.stringify({ _email_history: { mode: 'not_sent', values: [`subj:Kampaň ${ts}`] } })
    );
    const filteredNotSent = await (await fetch(`${BASE}/api/admin/registrations?ids=${rA},${rB}&filters=${filterNotSent}`, {
      headers: { Cookie: superCookie },
    })).json();
    assert.deepEqual(filteredNotSent.rows.map((x) => x.id), [rB]);

    // Superadmin sends with skipAlreadySent: true to [rA, rB] -> skips rA, sends to rB!
    const bulkSkipRes = await fetch(`${BASE}/api/admin/email/send-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: superCookie },
      body: JSON.stringify({
        recipientIds: [rA, rB],
        customSubject: `Kampaň ${ts}`,
        customBody: 'Ahoj {{first_name}}',
        skipAlreadySent: true,
      }),
    });
    const bulkSkipData = await bulkSkipRes.json();
    assert.equal(bulkSkipRes.status, 200);
    assert.equal(bulkSkipData.sent, 1);
    assert.equal(bulkSkipData.skipped, 1);
    createdCampaignIds.push(bulkSkipData.campaignId);

    // History list & detail & delete & 404 & audit_log
    const histRes = await (await fetch(`${BASE}/api/admin/email/history`, {
      headers: { Cookie: superCookie },
    })).json();
    assert.equal(histRes.ok, true);
    assert.ok(histRes.campaigns.some((c) => c.id === bulkData.campaignId));

    const detailRes = await (await fetch(`${BASE}/api/admin/email/history/${bulkData.campaignId}`, {
      headers: { Cookie: superCookie },
    })).json();
    assert.equal(detailRes.ok, true);
    assert.equal(detailRes.recipients.length, 1);

    const notFoundGet = await fetch(`${BASE}/api/admin/email/history/9999999`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(notFoundGet.status, 404);

    const notFoundDel = await fetch(`${BASE}/api/admin/email/history/9999999`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: superCookie },
    });
    assert.equal(notFoundDel.status, 404);

    const delRes = await fetch(`${BASE}/api/admin/email/history/${bulkData.campaignId}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: superCookie },
    });
    assert.equal(delRes.status, 200);
    assert.equal(getEmailCampaignDetail(bulkData.campaignId), null);

    const delAudit = db.prepare("SELECT action, note FROM audit_log WHERE action = 'email_history_delete' ORDER BY id DESC LIMIT 1").get();
    assert.ok(delAudit && delAudit.note.includes(`#${bulkData.campaignId}`), 'audit_log must record email_history_delete');

    // _email_history filter in 'sent' mode (__any__) and ADR-003 rejection for pepik
    const filterSentAny = encodeURIComponent(JSON.stringify({ _email_history: { mode: 'sent', values: ['__any__'] } }));
    const superSentAny = await (await fetch(`${BASE}/api/admin/registrations?ids=${rA},${rB}&filters=${filterSentAny}`, {
      headers: { Cookie: superCookie },
    })).json();
    assert.deepEqual(superSentAny.rows.map((x) => x.id), [rB]);

    const pepikBypassAttempt = await (await fetch(`${BASE}/api/admin/registrations?ids=${rA},${rB}&filters=${filterSentAny}`, {
      headers: { Cookie: pepikCookie },
    })).json();
    assert.deepEqual(pepikBypassAttempt.rows.map((x) => x.id), [rA, rB]);
  });

  await t.test('Admin with canEmail (non-superadmin) gets 200 OK & clear-simulated cleans simulated only with audit_log', async () => {
    const emailAdminAddr = `email-admin-${ts}@test.local`;
    db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_email, access_admin, is_test, created_at)
      VALUES (?, 'Email Admin', 'admin', 'active', '["first_name","last_name","email"]', 1, 1, 1, datetime('now'))
    `).run(emailAdminAddr);

    let realCampId = null;
    try {
      const mailerCookie = await devLogin(emailAdminAddr);

      // Admin WITH canEmail can access /email/history and sees email_count, email_history, _email_history
      const histRes = await fetch(`${BASE}/api/admin/email/history`, { headers: { Cookie: mailerCookie } });
      assert.equal(histRes.status, 200);

      const listRes = await (await fetch(`${BASE}/api/admin/registrations?ids=${rA},${rB}`, {
        headers: { Cookie: mailerCookie },
      })).json();
      assert.ok(typeof listRes.rows[0].email_count === 'number');
      assert.ok(Array.isArray(listRes.rows[0].email_preview));

      const detailRes = await (await fetch(`${BASE}/api/admin/registrations/${rB}`, {
        headers: { Cookie: mailerCookie },
      })).json();
      assert.ok(Array.isArray(detailRes.email_history));

      const valsRes = await (await fetch(`${BASE}/api/admin/column-values`, {
        headers: { Cookie: mailerCookie },
      })).json();
      assert.ok(Array.isArray(valsRes._email_history));

      // Create one non-simulated campaign and verify clear-simulated preserves it
      const realCamp = recordEmailCampaign({
        kind: 'bulk',
        templateKey: '',
        subject: `Ostra kampan ${ts}`,
        body: 'Ostrý text',
        actor: 'qa-test',
        simulated: false,
        items: [{ registrationId: rA, recipientEmail: `hista-${ts}@example.com`, status: 'sent', simulated: false }],
      });
      realCampId = realCamp.campaignId;

      const clearRes = await fetch(`${BASE}/api/admin/email/history/clear-simulated`, {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch', Cookie: mailerCookie },
      });
      assert.equal(clearRes.status, 200);
      const clearData = await clearRes.json();
      assert.equal(clearData.ok, true);
      assert.ok(clearData.deletedCount >= 1);

      // Non-simulated campaign still exists; audit_log recorded clear_sim
      assert.ok(getEmailCampaignDetail(realCampId) !== null);
      const clearAudit = db.prepare("SELECT action, note FROM audit_log WHERE action = 'email_history_clear_sim' ORDER BY id DESC LIMIT 1").get();
      assert.ok(clearAudit, 'audit_log must record email_history_clear_sim');
    } finally {
      if (realCampId) {
        try { deleteEmailCampaign(realCampId, 'test-cleanup'); } catch {}
      }
      try {
        const u = db.prepare('SELECT id FROM users WHERE email = ?').get(emailAdminAddr);
        if (u) {
          db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
          db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
        }
      } catch {}
    }
  });

  await t.test('Frontend HTML, Tab 7 internal_note move, countAlreadySentForCompose & XSS checks (AC2-AC4)', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
    assert.ok(html.includes('id="switchEmailHistory"'), '3rd switch Email History must exist');
    assert.ok(html.includes('data-emailtab="history"'), 'Historie sub-tab in Pošta must exist');
    assert.ok(html.includes('id="email-subtab-history"'), 'Historie sub-tab panel must exist');
    assert.ok(html.includes('id="emailSkipAlreadySent"'), 'Duplicate skip checkbox must exist');
    assert.ok(html.includes('data-modaltab="modal-sec-notes-mail"'), '7th participant tab must exist');
    assert.ok(html.includes('id="modal-sec-notes-mail"'), '7th tab panel must exist');
    assert.ok(html.includes('id="participantEmailHistorySection"'), 'Participant email history section must exist');

    // Verify m_internal_note moved from Tab 1 (#modal-sec-personal) into Tab 7 (#modal-sec-notes-mail)
    const tab1Start = html.indexOf('id="modal-sec-personal"');
    const tab2Start = html.indexOf('id="modal-sec-catering"');
    const tab7Start = html.indexOf('id="modal-sec-notes-mail"');
    assert.ok(tab1Start > 0 && tab2Start > tab1Start && tab7Start > tab2Start);
    const tab1Html = html.slice(tab1Start, tab2Start);
    const tab7Html = html.slice(tab7Start);
    assert.equal(tab1Html.includes('id="m_internal_note"'), false, 'm_internal_note must not remain in Tab 1');
    assert.ok(tab7Html.includes('id="m_internal_note"'), 'm_internal_note must be inside Tab 7');

    // Verify countAlreadySentForCompose helper
    const prevSentMap = emailHistoryState.sentMap;
    try {
      emailHistoryState.sentMap = {
        byTemplate: { registration_confirm: [10, 20] },
        bySubject: { 'custom subj': [20, 30] },
      };
      assert.equal(countAlreadySentForCompose({ templateKey: 'registration_confirm', candidateIds: [10, 15, 20] }), 2);
      assert.equal(countAlreadySentForCompose({ templateKey: 'custom', subject: '  Custom Subj ', candidateIds: [10, 20, 30] }), 2);
      assert.equal(countAlreadySentForCompose({ templateKey: 'registration_confirm', candidateIds: [] }), 0);
    } finally {
      emailHistoryState.sentMap = prevSentMap;
    }

    const prevDoc = globalThis.document;
    const elements = {
      participantEmailHistorySection: { style: { display: 'none' } },
      participantEmailHistoryList: { innerHTML: '' },
      participantEmailHistoryCount: { textContent: '0' },
    };
    try {
      globalThis.document = { getElementById: (id) => elements[id] || null };
      renderParticipantEmailHistory([{ subject: 'Test XSS <img src=x>', sent_at: '2026-11-22', status: 'sent', simulated: true }], false);
      assert.equal(elements.participantEmailHistorySection.style.display, 'none');
      assert.equal(elements.participantEmailHistoryList.innerHTML, '');

      renderParticipantEmailHistory([{ subject: 'Test XSS <img src=x>', sent_at: '2026-11-22', status: 'sent', simulated: true }], true);
      assert.equal(elements.participantEmailHistorySection.style.display, 'block');
      assert.equal(elements.participantEmailHistoryCount.textContent, '1');
      assert.ok(elements.participantEmailHistoryList.innerHTML.includes('&lt;img src=x&gt;'));
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
