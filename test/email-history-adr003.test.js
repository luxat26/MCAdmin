// #478: Historie e-mailů (seznam, detail, karta registrace, preview, _email_history filtr) musí ctít ADR-003.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration, getEmailConfig, saveEmailConfig } from '../src/db.js';
import { recordEmailCampaign, deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { COLUMN_KEYS } from '../src/fields.js';
import { adminState } from '../public/js/admin/core/index.js';
import { emailHistoryState, selectEmailHistoryCampaign, renderParticipantEmailHistory } from '../public/js/admin/windows/email-history.js';
import { buildEmailHoverTooltipHtml } from '../public/js/admin/core/toast.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = `${process.pid}${Date.now()}`.replace(/\d/g, (d) => 'abcdefghij'[d]);

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function getJson(cookie, url) {
  const res = await fetch(`${BASE}${url}`, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: res.status, data: await res.json() };
}

test('#478: historie e-mailů respektuje oprávnění ke sloupcům (ADR-003)', async (t) => {
  const prevCfg = getEmailConfig();
  saveEmailConfig({ simulationMode: true });

  const userIds = [];
  const regIds = [];
  const campIds = [];

  t.after(() => {
    saveEmailConfig(prevCfg);
    for (const cid of campIds) { try { deleteEmailCampaign(cid, 'test-478'); } catch {} }
    for (const rid of regIds) { try { deleteRegistration(rid); } catch {} }
    for (const uid of userIds) { db.prepare('DELETE FROM users WHERE id = ?').run(uid); }
  });

  const addAdmin = (label, columns, { canEmail = 1, canCatalogs = 0 } = {}) => {
    const email = `hist478-${label}-${RUN}@test.local`;
    const id = Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_email, can_catalogs, access_admin, is_test, created_at)
      VALUES (?, ?, 'admin', 'active', ?, ?, ?, 1, 1, datetime('now'))
    `).run(email, label, JSON.stringify(columns), canEmail, canCatalogs).lastInsertRowid);
    userIds.push(id);
    return email;
  };

  const first = `Tajnejmeno${RUN}`;
  const last = `Tajneprijmeni${RUN}`;
  const emailAddr = `tajny-${RUN}@test.local`;
  const price = '47891';
  const regId = insertRegistration({ first_name: first, last_name: last, email: emailAddr, total_price: price });
  regIds.push(regId);

  const bulkSubject = `Kampan-${RUN}-${first}-${price}`;
  const bulkBody = `Ahoj ${first} ${last} (${emailAddr}), zaplať ${price} Kč.`;
  const bulkCamp = recordEmailCampaign({
    kind: 'bulk',
    templateKey: '',
    templateName: `Sab-${RUN}`,
    subject: bulkSubject,
    body: bulkBody,
    actor: 'superadmin',
    simulated: true,
    items: [{
      registrationId: regId,
      recipientEmail: emailAddr,
      recipientName: `${first} ${last}`,
      subject: bulkSubject,
      body: bulkBody,
      templateKey: '',
      status: 'sent',
      error: `Err ${emailAddr}`,
      simulated: true,
    }],
  });
  campIds.push(bulkCamp.campaignId);

  const autoSubject = `Auto-${RUN}-${first}-${price}`;
  const autoBody = `Potvrzení ${first} ${last} ${price} Kč`;
  const autoCamp = recordEmailCampaign({
    kind: 'autoconfirm',
    templateKey: 'registration_confirm',
    templateName: 'Potvrzení registrace',
    subject: autoSubject,
    body: autoBody,
    actor: 'Systém (Auto-e-mail)',
    simulated: true,
    items: [{
      registrationId: regId,
      recipientEmail: emailAddr,
      recipientName: `${first} ${last}`,
      subject: autoSubject,
      body: autoBody,
      templateKey: 'registration_confirm',
      status: 'sent',
      simulated: true,
    }],
  });
  campIds.push(autoCamp.campaignId);

  const lecEmail = `lektor-${RUN}@test.local`;
  const lecName = `Lektor${RUN}`;
  const lecCamp = recordEmailCampaign({
    kind: 'lecturer_auto',
    templateKey: 'lecturer_confirm_cs',
    templateName: 'Lektor potvrzení',
    subject: `LektorSubject-${RUN}`,
    body: `LektorBody-${RUN} ${lecName}`,
    actor: 'Systém (Lektorský portál)',
    simulated: true,
    items: [{
      registrationId: null,
      recipientEmail: lecEmail,
      recipientName: lecName,
      subject: `LektorSubject-${RUN}`,
      body: `LektorBody-${RUN} ${lecName}`,
      templateKey: 'lecturer_confirm_cs',
      status: 'sent',
      simulated: true,
    }],
  });
  campIds.push(lecCamp.campaignId);

  const lecRemEmail = `lektor-rem-${RUN}@test.local`;
  const lecRemName = `LektorRem${RUN}`;
  const lecRemCamp = recordEmailCampaign({
    kind: 'lecturer_reminder:1',
    templateKey: 'lecturer_reminder_cs',
    templateName: 'Lektor upomínka',
    subject: `LektorRemSubject-${RUN}`,
    body: `LektorRemBody-${RUN} ${lecRemName}`,
    actor: 'Systém (Lektorský portál)',
    simulated: true,
    items: [{
      registrationId: null,
      recipientEmail: lecRemEmail,
      recipientName: lecRemName,
      subject: `LektorRemSubject-${RUN}`,
      body: `LektorRemBody-${RUN} ${lecRemName}`,
      templateKey: 'lecturer_reminder_cs',
      status: 'sent',
      simulated: true,
    }],
  });
  campIds.push(lecRemCamp.campaignId);

  const noMailCookie = await devLogin(addAdmin('nomail', ['first_name', 'last_name', 'email'], { canEmail: 0 }));
  const emptyColsCookie = await devLogin(addAdmin('empty', []));
  const firstOnlyCookie = await devLogin(addAdmin('first', ['first_name']));
  const noPriceCookie = await devLogin(addAdmin('noprice', ['first_name', 'last_name', 'email']));
  const allColsNoCatCookie = await devLogin(addAdmin('allnocat', [...COLUMN_KEYS], { canCatalogs: 0 }));
  const superCookie = await devLogin('superadmin@test.local');

  await t.test('401 nepřihlášený, 403 bez canEmail na /email/history a /email/history/:id', async () => {
    assert.equal((await getJson(null, '/api/admin/email/history')).status, 401);
    assert.equal((await getJson(null, `/api/admin/email/history/${bulkCamp.campaignId}`)).status, 401);
    assert.equal((await getJson(noMailCookie, '/api/admin/email/history')).status, 403);
    assert.equal((await getJson(noMailCookie, `/api/admin/email/history/${bulkCamp.campaignId}`)).status, 403);
  });

  await t.test('admin s canEmail a columns: [] nevidí jména, e-maily, cenu ani hotové texty, ale vidí metadata', async () => {
    const hist = await getJson(emptyColsCookie, '/api/admin/email/history');
    assert.equal(hist.status, 200);
    const bulkList = hist.data.campaigns.find((c) => c.id === bulkCamp.campaignId);
    const autoList = hist.data.campaigns.find((c) => c.id === autoCamp.campaignId);
    assert.ok(bulkList && autoList);
    assert.equal('subject' in bulkList, false);
    assert.equal('body' in bulkList, false);
    assert.equal(bulkList.template_name, `Sab-${RUN}`);
    assert.equal(bulkList.sent_count, 1);
    assert.equal(bulkList.recipient_count, 1);
    assert.equal(bulkList.simulated, true);
    assert.ok(bulkList.created_at);
    assert.deepEqual(hist.data.sentMap.bySubject, {});

    const detail = await getJson(emptyColsCookie, `/api/admin/email/history/${bulkCamp.campaignId}`);
    assert.equal(detail.status, 200);
    assert.equal('subject' in detail.data.campaign, false);
    assert.equal('body' in detail.data.campaign, false);
    const rec = detail.data.recipients[0];
    assert.equal('recipient_name' in rec, false);
    assert.equal('recipient_email' in rec, false);
    assert.equal('subject' in rec, false);
    assert.equal('body' in rec, false);
    assert.equal('error' in rec, false);
    assert.ok(rec.reg_seq_id);
    assert.equal(rec.status, 'sent');

    const autoDetail = await getJson(emptyColsCookie, `/api/admin/email/history/${autoCamp.campaignId}`);
    assert.equal(autoDetail.status, 200);

    const regDetail = await getJson(emptyColsCookie, `/api/admin/registrations/${regId}`);
    assert.equal(regDetail.status, 200);
    assert.equal(regDetail.data.email_history.length, 2);

    const regList = await getJson(emptyColsCookie, `/api/admin/registrations?ids=${regId}`);
    assert.equal(regList.status, 200);
    const row = regList.data.rows.find((r) => r.id === regId);
    assert.equal(row.email_count, 2);
    assert.equal('subject' in row.email_preview[0], false);

    const colVals = await getJson(emptyColsCookie, '/api/admin/column-values');
    assert.equal(colVals.status, 200);
    assert.equal(colVals.data._email_history.some((o) => o.value.startsWith('subj:')), false);

    for (const mode of ['sent', 'not_sent']) {
      const forbiddenFilter = encodeURIComponent(JSON.stringify({ _email_history: { mode, values: [`subj:${bulkSubject}`] } }));
      const filtered = await getJson(emptyColsCookie, `/api/admin/registrations?ids=${regId}&filters=${forbiddenFilter}`);
      assert.deepEqual(filtered.data.rows, [], `filtr podle skrytého předmětu (${mode}) nesmí vrátit nic`);

      const mixedFilter = encodeURIComponent(JSON.stringify({ _email_history: { mode, values: [`subj:${bulkSubject}`, 'tpl:registration_confirm'] } }));
      const mixed = await getJson(emptyColsCookie, `/api/admin/registrations?ids=${regId}&filters=${mixedFilter}`);
      assert.deepEqual(mixed.data.rows, [], `smíšený filtr (${mode}) musí selhat bezpečně`);
    }

    const nonStringFilter = encodeURIComponent(JSON.stringify({ _email_history: { mode: 'sent', values: [null, 123, '__any__'] } }));
    const nonStrRes = await getJson(emptyColsCookie, `/api/admin/registrations?ids=${regId}&filters=${nonStringFilter}`);
    assert.equal(nonStrRes.status, 200);

    const allBlob = JSON.stringify([hist.data, detail.data, autoDetail.data, regDetail.data, regList.data, colVals.data]);
    for (const secret of [first, last, emailAddr, price, bulkSubject, bulkBody, autoSubject, autoBody, lecName, lecEmail, `LektorSubject-${RUN}`, lecRemName, lecRemEmail, `LektorRemSubject-${RUN}`]) {
      assert.equal(allBlob.includes(secret), false, `unikl údaj: ${secret}`);
    }
  });

  await t.test('admin jen s first_name vidí jen křestní jméno (ne příjmení, e-mail ani texty)', async () => {
    const detail = await getJson(firstOnlyCookie, `/api/admin/email/history/${bulkCamp.campaignId}`);
    assert.equal(detail.status, 200);
    const rec = detail.data.recipients[0];
    assert.equal(rec.recipient_name, first);
    assert.equal('recipient_email' in rec, false);
    assert.equal('subject' in rec, false);
    assert.equal('body' in rec, false);
    assert.equal(JSON.stringify(detail.data).includes(last), false);
    assert.equal(JSON.stringify(detail.data).includes(emailAddr), false);
    assert.equal(JSON.stringify(detail.data).includes(price), false);
  });

  await t.test('admin s first_name, last_name, email (bez total_price) vidí jméno i e-mail, ne text s cenou', async () => {
    const detail = await getJson(noPriceCookie, `/api/admin/email/history/${bulkCamp.campaignId}`);
    assert.equal(detail.status, 200);
    const rec = detail.data.recipients[0];
    assert.equal(rec.recipient_name, `${first} ${last}`);
    assert.equal(rec.recipient_email, emailAddr);
    assert.equal('subject' in detail.data.campaign, false);
    assert.equal('body' in detail.data.campaign, false);
    assert.equal('subject' in rec, false);
    assert.equal('body' in rec, false);
    assert.equal(JSON.stringify(detail.data).includes(price), false);
  });

  await t.test('admin se všemi sloupci, ale bez canCatalogs, nevidí text ani identitu lektorských kampaní', async () => {
    for (const [cid, secrets] of [
      [lecCamp.campaignId, [lecName, lecEmail, `LektorSubject-${RUN}`, `LektorBody-${RUN}`]],
      [lecRemCamp.campaignId, [lecRemName, lecRemEmail, `LektorRemSubject-${RUN}`, `LektorRemBody-${RUN}`]],
    ]) {
      const lecDetail = await getJson(allColsNoCatCookie, `/api/admin/email/history/${cid}`);
      assert.equal(lecDetail.status, 200);
      assert.equal('subject' in lecDetail.data.campaign, false);
      assert.equal('body' in lecDetail.data.campaign, false);
      assert.equal('recipient_name' in lecDetail.data.recipients[0], false);
      assert.equal('recipient_email' in lecDetail.data.recipients[0], false);
      const blob = JSON.stringify(lecDetail.data);
      for (const secret of secrets) {
        assert.equal(blob.includes(secret), false, `unikl údaj lektora: ${secret}`);
      }
    }
  });

  await t.test('superadmin vidí plnou historii beze změny', async () => {
    const hist = await getJson(superCookie, '/api/admin/email/history');
    assert.equal(hist.status, 200);
    assert.equal(hist.data.campaigns.find((c) => c.id === bulkCamp.campaignId).subject, bulkSubject);
    assert.ok(Object.keys(hist.data.sentMap.bySubject).length > 0);

    const detail = await getJson(superCookie, `/api/admin/email/history/${bulkCamp.campaignId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.campaign.body, bulkBody);
    assert.equal(detail.data.recipients[0].recipient_name, `${first} ${last}`);
    assert.equal(detail.data.recipients[0].recipient_email, emailAddr);
    assert.equal(detail.data.recipients[0].body, bulkBody);

    const colVals = await getJson(superCookie, '/api/admin/column-values');
    assert.ok(colVals.data._email_history.some((o) => o.value === `subj:${bulkSubject}`));
  });
});

test('#478: frontend historie pošty a tooltip vykreslí metadata i bez textů/příjemců', async (t) => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevUser = adminState.currentUser;
  const prevCampaigns = emailHistoryState.campaigns;
  const prevDetail = emailHistoryState.campaignDetail;
  const prevSelected = emailHistoryState.selectedCampaignId;

  const makeEl = () => ({ innerHTML: '', textContent: '', style: { display: '' } });
  const elements = {
    emailHistoryCampaignsList: makeEl(),
    emailHistoryTotalCount: makeEl(),
    emailHistoryDetailPane: makeEl(),
    emailHistoryRecipientsTbody: makeEl(),
    participantEmailHistorySection: makeEl(),
    participantEmailHistoryList: makeEl(),
    participantEmailHistoryCount: makeEl(),
  };

  globalThis.document = { getElementById: (id) => elements[id] || null };
  adminState.currentUser = { permissions: { canEmail: true, superadmin: false, columns: [] } };
  emailHistoryState.campaigns = [{
    id: 55, kind: 'bulk', template_name: 'Info šablona', created_at: '2026-12-01 10:00', sent_count: 1, recipient_count: 1, simulated: true,
  }];
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    campaign: { id: 55, kind: 'bulk', template_name: 'Info šablona', created_at: '2026-12-01 10:00', actor: 'Super', sent_count: 1, failed_count: 0, simulated: true },
    recipients: [{ id: 1, registration_id: 7, reg_seq_id: 42, status: 'sent', simulated: true, sent_at: '2026-12-01 10:00' }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    adminState.currentUser = prevUser;
    emailHistoryState.campaigns = prevCampaigns;
    emailHistoryState.campaignDetail = prevDetail;
    emailHistoryState.selectedCampaignId = prevSelected;
  });

  await selectEmailHistoryCampaign(55);
  assert.ok(elements.emailHistoryCampaignsList.innerHTML.includes('Info šablona'));
  assert.equal(elements.emailHistoryCampaignsList.innerHTML.includes('(Bez předmětu)'), false);
  assert.equal(elements.emailHistoryDetailPane.innerHTML.includes('Zobrazit text odeslané zprávy'), false);
  assert.equal(elements.emailHistoryDetailPane.innerHTML.includes('<th>Příjemce</th>'), false);
  assert.equal(elements.emailHistoryDetailPane.innerHTML.includes('<th>E-mail</th>'), false);
  assert.ok(elements.emailHistoryRecipientsTbody.innerHTML.includes('openParticipantMailHistoryTab(7)'));

  // Lektorská kampaň bez canCatalogs skryje sloupce Příjemce a E-mail i při právech na sloupce registrací
  adminState.currentUser = { permissions: { canEmail: true, canCatalogs: false, superadmin: false, columns: ['first_name', 'last_name', 'email'] } };
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    campaign: { id: 56, kind: 'lecturer_reminder:1', template_name: 'Upomínka', created_at: '2026-12-01 10:00', actor: 'Super', sent_count: 1, failed_count: 0, simulated: true },
    recipients: [{ id: 2, registration_id: null, status: 'sent', simulated: true, sent_at: '2026-12-01 10:00' }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  await selectEmailHistoryCampaign(56);
  assert.equal(elements.emailHistoryDetailPane.innerHTML.includes('<th>Příjemce</th>'), false);
  assert.equal(elements.emailHistoryDetailPane.innerHTML.includes('<th>E-mail</th>'), false);
  assert.ok(elements.emailHistoryDetailPane.innerHTML.includes('Upomínka lektorům'));

  renderParticipantEmailHistory([{ kind: 'autoconfirm', template_name: 'Potvrzení', sent_at: '2026-12-01', status: 'sent', simulated: true }], true);
  assert.ok(elements.participantEmailHistoryList.innerHTML.includes('Potvrzení'));
  assert.equal(elements.participantEmailHistoryList.innerHTML.includes('(Bez předmětu)'), false);

  const tooltip = buildEmailHoverTooltipHtml({
    email_count: 1,
    email_preview: [{ id: 1, template_name: 'Upomínka', sent_at: '2026-12-01', simulated: false }],
  });
  assert.ok(tooltip.includes('Upomínka'));
  assert.equal(tooltip.includes('(Bez předmětu)'), false);
});
