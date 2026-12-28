// #526: Pošta Live nesmí omezenému správci vydat ani dát uhodnout hodnotu nepovoleného sloupce (ADR-003).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration, updateRegistrationField, getRegistration } from '../src/db.js';
import { deleteLiveMailCampaign, recordLiveMailCampaign, getRegistrationLiveMailHistory, getLiveMailCampaignDetail } from '../src/db/repos/live-mail.repo.js';
import { updateKioskData } from '../src/db/repos/kiosk.repo.js';
import { sendBulkLiveMessages } from '../src/services/live-mail.service.js';
import { COLUMN_KEYS } from '../src/fields.js';
import {
  liveMailHistoryState, renderLiveMailHistoryCampaignsList, renderLiveMailHistoryDetailPane, renderParticipantLiveMailHistory
} from '../public/js/admin/windows/live-mail-history.js';
import { buildLiveMailHoverTooltipHtml } from '../public/js/admin/core/toast.js';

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

async function call(cookie, method, url, body) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text };
}
const get = (cookie, url) => call(cookie, 'GET', url);

/** Opens an SSE stream, runs `act` and returns everything received within a short window. */
async function readSse(cookie, url, act) {
  const ctrl = new AbortController();
  const res = await fetch(`${BASE}${url}`, { headers: { Cookie: cookie }, signal: ctrl.signal });
  assert.equal(res.status, 200);
  let out = '';
  const pump = (async () => {
    try { for await (const chunk of res.body) out += Buffer.from(chunk).toString('utf8'); } catch {}
  })();
  await act();
  for (let i = 0; i < 50 && !/_change/.test(out); i++) await new Promise((r) => setTimeout(r, 20));
  ctrl.abort();
  await pump;
  return out;
}

test('#526: Pošta Live respektuje oprávnění ke sloupcům (ADR-003)', async (t) => {
  const userIds = [];
  const regIds = [];
  t.after(() => {
    for (const { campaign_id: cid } of db.prepare(`SELECT DISTINCT campaign_id FROM live_mail_messages WHERE registration_id IN (${regIds.join(',') || 0})`).all()) {
      deleteLiveMailCampaign(cid, 'test-526');
    }
    for (const id of regIds) { try { deleteRegistration(id); } catch {} }
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  });

  const addAdmin = async (label, columns) => {
    const email = `live526-${label}-${RUN}@test.local`;
    userIds.push(Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_live_mail, can_audit, can_export, can_edit, can_edit_kiosk, access_admin, is_test, created_at)
      VALUES (?, ?, 'admin', 'active', ?, 1, 1, 1, 1, 1, 1, 1, datetime('now'))
    `).run(email, label, JSON.stringify(columns)).lastInsertRowid));
    return devLogin(email);
  };

  const first = `Tajnejmeno${RUN}`;
  const last = `Tajneprijmeni${RUN}`;
  const city = `Tajnemesto${RUN}`;
  const secrets = [first, last, city];
  const uid = `MC-526-${RUN}`;
  const regId = insertRegistration({ first_name: first, last_name: last, email: `t-${RUN}@test.local`, city });
  regIds.push(regId);
  updateKioskData(regId, { nfcUid: uid, actor: 'test' });

  const rawSubject = `Zprava-${RUN} {{city}}`;
  const subject = `Zprava-${RUN} ${city}`;
  const body = `Ahoj ${first} ${last} z ${city}`;
  const send = (key = 'general_info', name = 'Info') => sendBulkLiveMessages({
    recipients: [getRegistration(regId)], template: { key, name, subject: rawSubject, body: 'Ahoj {{first_name}} {{last_name}} z {{city}}' }, actor: 'superadmin',
  }).campaignId;
  const campaignId = send();

  const empty = await addAdmin('empty', []);
  const firstOnly = await addAdmin('first', ['first_name']);
  const noCity = await addAdmin('nocity', COLUMN_KEYS.filter((k) => k !== 'city'));
  const allCols = await addAdmin('all', [...COLUMN_KEYS]);
  const superCookie = await devLogin('superadmin@test.local');
  const filterOf = (value, mode) => encodeURIComponent(JSON.stringify({ _live_mail_history: { mode, values: [].concat(value) } }));
  const noSecrets = (res, label, list = secrets) => {
    assert.equal(res.status, 200, label);
    for (const s of list) assert.equal(res.text.toLowerCase().includes(s.toLowerCase()), false, `${label}: unikl údaj ${s}`);
  };

  const READS = {
    'seznam registrací': `/api/admin/registrations?ids=${regId}`,
    'seznam s řazením': `/api/admin/registrations?ids=${regId}&sort=_live_mail_history&dir=desc&columns=live_mail_preview,kiosk_message`,
    'karta registrace': `/api/admin/registrations/${regId}`,
    'hodnoty filtrů': '/api/admin/column-values',
    'seznam kampaní': '/api/admin/live-mail/history',
    'detail kampaně': `/api/admin/live-mail/history/${campaignId}`,
    'kiosek': `/api/admin/kiosk/participants?q=${uid}`,
    'pohledy': '/api/admin/views',
    'audit': `/api/admin/audit?registrationId=${regId}`,
  };

  for (const [label, url] of Object.entries(READS)) {
    await t.test(`omezený správce nedostane skryté hodnoty: ${label}`, async () => {
      noSecrets(await get(empty, url), 'bez sloupců');
      noSecrets(await get(firstOnly, url), 'jen first_name', [last, city]);
      // Adresa a další sloupce jsou povolené, skryté je jen město.
      noSecrets(await get(noCity, url), 'vše kromě města', [city]);
    });
  }

  await t.test('omezený správce dostane metadata a jen povolenou část jména', async () => {
    const row = (await get(empty, READS['seznam registrací'])).data.rows[0];
    assert.equal(row.live_mail_count, 1);
    assert.deepEqual(Object.keys(row.live_mail_preview[0]).sort(), ['id', 'sent_at', 'template_name']);
    const camp = (await get(empty, READS['seznam kampaní'])).data.campaigns.find((c) => c.id === campaignId);
    assert.equal('subject' in camp || 'body' in camp, false);
    assert.deepEqual([camp.template_name, camp.recipient_count, camp.read_count], ['Info', 1, 0]);
    const recipient = async (cookie) => (await get(cookie, READS['detail kampaně'])).data.recipients[0];
    const r = await recipient(empty);
    assert.equal('recipient_name' in r, false);
    assert.deepEqual([r.registration_id, r.is_read, r.has_nfc, r.read_at], [regId, false, true, '']);
    assert.equal((await recipient(firstOnly)).recipient_name, first);
    assert.equal((await recipient(noCity)).recipient_name, `${first} ${last}`);
    const card = (await get(firstOnly, READS['karta registrace'])).data.live_mail_history[0];
    assert.deepEqual([card.kind, card.template_name, card.recipient_name], ['bulk', 'Info', first]);
  });

  await t.test('filtr podle předmětu nerozliší správný a špatný odhad (seznam i export)', async () => {
    for (const mode of ['sent', 'not_sent']) {
      for (const guess of [`subj:${subject}`, `subj:Zprava-${RUN} Jinde`, [`subj:${subject}`, '__any__'], [`subj:Zprava-${RUN} Jinde`, '__any__']]) {
        for (const cookie of [empty, noCity]) {
          const res = await get(cookie, `/api/admin/registrations?ids=${regId}&filters=${filterOf(guess, mode)}`);
          assert.deepEqual([res.data.rows, res.data.total], [[], 0], `${mode} ${guess}`);
        }
      }
      const csv = async (guess) => {
        const res = await get(noCity, `/api/admin/export?format=csv&ids=${regId}&filters=${filterOf(`subj:${guess}`, mode)}`);
        assert.equal(res.status, 200);
        assert.equal(res.text.includes(last), false);
        return res.text;
      };
      assert.equal(await csv(subject), await csv(`Zprava-${RUN} Jinde`));
    }
    const any = await get(empty, `/api/admin/registrations?ids=${regId}&filters=${filterOf([null, 5, '__any__'], 'sent')}`);
    assert.equal(any.data.rows.length, 1, 'filtr bez předmětu dál funguje');
    const tpl = await get(empty, `/api/admin/registrations?ids=${regId}&filters=${filterOf('tpl:general_info', 'sent')}`);
    assert.equal(tpl.data.rows.length, 1);
    assert.equal((await get(empty, `/api/admin/registrations?q=${encodeURIComponent(city)}`)).data.total, 0, 'hledání');
  });

  await t.test('náhled na telefonu správce a hromadné odeslání skrytou hodnotu neprozradí', async () => {
    const preview = await call(empty, 'POST', '/api/admin/live-mail/preview', { registrationId: regId, customSubject: rawSubject, customBody: '{{first_name}} {{last_name}} {{city}}' });
    noSecrets(preview, 'náhled');
    const probe = (guess) => call(empty, 'POST', '/api/admin/live-mail/send-bulk', { recipientIds: [regId], customSubject: guess, customBody: 'x', skipAlreadySent: true, expectedCount: 99 });
    const [right, wrong] = [await probe(subject), await probe(`Zprava-${RUN} Jinde`)];
    assert.deepEqual([right.status, right.data], [wrong.status, wrong.data]);
    assert.equal(right.status, 409);
  });

  await t.test('SSE Pošty Live a kiosku nesou jen identifikátory', async () => {
    for (const url of ['/api/admin/live-mail/events', '/api/admin/kiosk/events']) {
      const frames = await readSse(empty, url, () => call(superCookie, 'POST', '/api/admin/live-mail/send-bulk', {
        recipientIds: [regId], customSubject: rawSubject, customBody: '{{first_name}} {{last_name}}',
      }));
      assert.match(frames, /_change/);
      for (const s of secrets) assert.equal(frames.includes(s), false);
    }
    for (const row of getRegistrationLiveMailHistory(regId)) if (row.campaign_id !== campaignId) deleteLiveMailCampaign(row.campaign_id, 'test');
  });

  await t.test('kiosek: text z Pošty Live je skrytý, vzkaz napsaný v kiosku čitelný a odhad textu se nepozná', async () => {
    const participant = async (cookie) => (await get(cookie, READS.kiosek)).data.participants.find((p) => p.id === regId);
    assert.deepEqual([(await participant(noCity)).kiosk_message, (await participant(noCity)).live_message_count], ['', 1]);
    assert.equal((await participant(allCols)).kiosk_message, body);
    assert.equal((await participant(superCookie)).kiosk_message, body);
    noSecrets(await call(noCity, 'POST', '/api/admin/kiosk/scan', { uid }), 'sken', [city]);
    noSecrets(await call(noCity, 'POST', '/api/admin/kiosk/modes/checkin/scan', { uid }), 'režim', [city]);
    noSecrets(await call(noCity, 'PATCH', `/api/admin/kiosk/participants/${regId}`, { checkedIn: false }), 'úprava', [city]);

    const auditCount = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE registration_id = ? AND field = 'kiosk_message'").get(regId).n;
    const results = [];
    for (const guess of [body, `Ahoj ${first} ${last} odjinud`]) {
      const before = auditCount();
      const res = await call(noCity, 'PATCH', `/api/admin/kiosk/participants/${regId}`, { kioskMessage: guess });
      const after = await participant(noCity);
      results.push([res.status, res.data.participant.kiosk_message === guess, after.kiosk_message === guess, after.live_message_count, auditCount() - before]);
      const log = await get(noCity, READS.audit);
      assert.equal(log.data.rows.some((r) => r.field === 'kiosk_message' && r.old_value === body), false);
      // Smazání vzkazu vrátí na kartu text z Pošty Live.
      const cleared = await call(noCity, 'PATCH', `/api/admin/kiosk/participants/${regId}`, { kioskMessage: '' });
      assert.equal(cleared.data.participant.kiosk_message, '');
      assert.equal((await participant(superCookie)).kiosk_message, body);
    }
    assert.deepEqual(results[0], [200, true, true, 2, 1]);
    assert.deepEqual(results[0], results[1]);

    const entry = db.prepare("SELECT id FROM audit_log WHERE registration_id = ? AND field = 'kiosk_message' ORDER BY id DESC LIMIT 1").get(regId);
    assert.equal((await call(noCity, 'POST', `/api/admin/audit/${entry.id}/revert`)).status, 403);
    noSecrets(await get(noCity, READS.audit), 'audit vzkazů', [city]);
    assert.ok((await get(allCols, READS.audit)).data.rows.some((r) => r.field === 'kiosk_message' && r.old_value === body));

    // Superadmin uložením beze změny nevytvoří novou zprávu.
    await call(superCookie, 'PATCH', `/api/admin/kiosk/participants/${regId}`, { kioskMessage: body });
    assert.equal((await participant(superCookie)).live_message_count, 1);
  });

  await t.test('kiosek: text bez dohledatelné zprávy (obnovená registrace) zůstane skrytý', async () => {
    const other = insertRegistration({ first_name: 'Obnova', last_name: RUN });
    regIds.push(other);
    db.prepare('UPDATE registrations SET kiosk_message = ? WHERE id = ?').run(body, other);
    const res = await get(noCity, `/api/admin/kiosk/participants?q=${encodeURIComponent(`Obnova ${RUN}`)}`);
    assert.equal(res.data.participants.length, 1);
    assert.equal(res.text.includes(city), false);
  });

  await t.test('audit smazané zprávy neukáže její předmět ani po změně hodnoty', async () => {
    const extra = send();
    const msg = getLiveMailCampaignDetail(extra).recipients[0];
    assert.equal((await call(superCookie, 'DELETE', `/api/admin/live-mail/messages/${msg.id}`)).status, 200);
    updateRegistrationField(regId, 'city', 'Nové');
    try {
      noSecrets(await get(noCity, READS.audit), 'audit', [city]);
      for (const cookie of [allCols, superCookie]) assert.ok((await get(cookie, READS.audit)).text.includes(subject));
    } finally {
      updateRegistrationField(regId, 'city', city);
    }
  });

  await t.test('superadmin i správce se všemi sloupci vidí totéž co dosud', async () => {
    for (const cookie of [allCols, superCookie]) {
      const row = (await get(cookie, READS['seznam registrací'])).data.rows[0];
      assert.deepEqual([row.live_mail_preview[0].subject, row.live_mail_preview[0].body], [subject, body]);
      assert.deepEqual((await get(cookie, READS['karta registrace'])).data.live_mail_history, JSON.parse(JSON.stringify(getRegistrationLiveMailHistory(regId))));
      const camp = (await get(cookie, READS['seznam kampaní'])).data.campaigns.find((c) => c.id === campaignId);
      assert.equal(camp.subject, rawSubject);
      const detail = (await get(cookie, READS['detail kampaně'])).data;
      assert.deepEqual(detail.campaign, { ...camp });
      assert.deepEqual(Object.keys(detail.recipients[0]).sort(), [
        'body', 'campaign_id', 'has_nfc', 'id', 'is_read', 'read_at', 'recipient_name', 'reg_seq_id', 'registration_id', 'sent_at', 'subject', 'template_key',
      ]);
      assert.deepEqual([detail.recipients[0].recipient_name, detail.recipients[0].subject, detail.recipients[0].body], [`${first} ${last}`, subject, body]);
      assert.ok((await get(cookie, READS['hodnoty filtrů'])).data._live_mail_history.some((o) => o.value === `subj:${subject}`));
      const hit = await get(cookie, `/api/admin/registrations?ids=${regId}&filters=${filterOf(`subj:${subject}`, 'sent')}`);
      assert.equal(hit.data.rows.length, 1);
    }
  });

  await t.test('účastník na své kartě vidí zprávu beze změny', async () => {
    const card = (await get('', `/api/kiosk/lookup?uid=${uid}`)).data.card;
    assert.deepEqual([card.live_messages[0].subject, card.live_messages[0].body, card.kiosk_message], [subject, body, body]);
  });

  await t.test('smazaná registrace: uložené jméno a texty zůstanou skryté', async () => {
    const orphan = recordLiveMailCampaign({ subject: 'x', items: [{ registrationId: null, recipientName: `${first} ${last}`, subject, body }] }).campaignId;
    try {
      noSecrets(await get(firstOnly, `/api/admin/live-mail/history/${orphan}`), 'bez registrace');
    } finally {
      deleteLiveMailCampaign(orphan, 'test');
    }
  });
});

test('#526: historie Pošty Live a nápověda vykreslí metadata i bez textů a jmen', (t) => {
  const prevDoc = globalThis.document;
  const prevState = { ...liveMailHistoryState };
  const el = () => ({ innerHTML: '', textContent: '', style: {} });
  const elements = Object.fromEntries([
    'liveMailHistoryCampaignsList', 'liveMailHistoryDetailPane', 'liveMailHistoryRecipientsTbody', 'participantLiveMailHistorySection', 'participantLiveMailHistoryList',
  ].map((id) => [id, el()]));
  globalThis.document = { getElementById: (id) => elements[id] || null };
  t.after(() => { globalThis.document = prevDoc; Object.assign(liveMailHistoryState, prevState); });

  const campaign = { id: 7, kind: 'bulk', template_name: 'Info šablona', recipient_count: 1, read_count: 0 };
  Object.assign(liveMailHistoryState, { campaigns: [campaign], campaignDetail: { campaign, recipients: [{ id: 1, registration_id: 9, reg_seq_id: 4 }] }, recipientFilter: '', readFilter: 'all' });
  renderLiveMailHistoryCampaignsList();
  renderLiveMailHistoryDetailPane();
  renderParticipantLiveMailHistory([{ id: 1, kind: 'bulk', template_name: 'Info šablona' }, { id: 2, kind: 'kiosk_single' }], true);
  const tooltip = buildLiveMailHoverTooltipHtml({ live_mail_count: 1, live_mail_preview: [{ id: 1, template_name: 'Info šablona' }] });
  for (const html of [elements.liveMailHistoryCampaignsList.innerHTML, elements.liveMailHistoryDetailPane.innerHTML, elements.participantLiveMailHistoryList.innerHTML, tooltip]) {
    assert.match(html, /Info šablona/);
    assert.doesNotMatch(html, /Bez předmětu|undefined|Text šablony není uložen/);
  }
  assert.match(elements.liveMailHistoryRecipientsTbody.innerHTML, /Účastník/);
});
