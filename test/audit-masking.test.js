// Audit log neukáže ani nedá uhodnout hodnoty sloupců, na které správce nemá právo (ADR-003, #350).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db, audit, insertRegistration, updateRegistrationField, getRegistration, deleteRegistration } from '../src/db.js';
import { COLUMN_KEYS } from '../src/fields.js';
import { maskAuditRows } from '../src/domain/audit-visibility.js';
import { recordEmailCampaign, deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const RUN = Date.now();
const MASK = '•••';

const call = async (cookie, method, url, body) => {
  const res = await fetch(`${BASE}/api/admin${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, data: JSON.parse(text) };
};

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

const row = (action, extra = {}) => ({
  id: 1, ts: '2026-01-01 10:00:00', actor: 'Admin <admin@test.local>', action, registration_id: null, field: null,
  old_value: null, new_value: null, note: null, reverted_at: null, reverted_by: null, ...extra,
});
const without = (...hidden) => ({ columns: COLUMN_KEYS.filter((k) => !hidden.includes(k)) });
const NOTHING = { columns: [] };
const maskOne = (r, perms) => maskAuditRows([r], perms)[0];

// Skutečné tvary záznamů; TAJ… je vždy hodnota některého sloupce registrace.
const reg = { registration_id: 7 };
const SAMPLES = [
  row('create', { ...reg, note: 'TAJjmeno TAJprijmeni (MC (jaro) #5)' }),
  row('create', { ...reg, note: 'TAJjmeno TAJprijmeni (MC #5)' }),
  row('create', { ...reg, note: 'TAJmail@x.cz (MC #5)' }),
  row('create', { ...reg, note: 'Vytvořeno v adminu: TAJjmeno TAJprijmeni (MC #5)' }),
  row('delete', { ...reg, old_value: '{"id":7,"last_name":"TAJprijmeni"}', note: 'TAJjmeno TAJprijmeni (#5)' }),
  row('delete', { ...reg, old_value: '{"id":7}', note: 'Hromadné smazání: TAJjmeno TAJprijmeni (#5)' }),
  row('delete', { ...reg, old_value: '{"id":7}', note: 'Smazání databáze #2: TAJjmeno TAJprijmeni (#5)' }),
  row('update', { ...reg, field: 'diet', old_value: 'TAJa', new_value: 'TAJb' }),
  row('update', { ...reg, field: 'checked_in_at', old_value: '', new_value: 'x', note: 'TAJjmeno: TAJprijmeni: Kiosk check-in' }),
  row('update', { ...reg, field: 'nfc_uid', old_value: '', new_value: 'U1', note: 'TAJjmeno: NFC UID (prázdné → U1)' }),
  row('update', { ...reg, field: 'kiosk_message', old_value: 'TAJa', new_value: 'TAJb', note: 'TAJjmeno: Osobní vzkaz na kiosek' }),
  row('conflict', { ...reg, field: 'diet', old_value: 'TAJa', new_value: 'TAJb', note: 'Konflikt (MC): na webu změněno na „TAJc“, vyhrála hodnota ze Sheets' }),
  row('revert', { ...reg, field: 'diet', old_value: 'TAJa', new_value: 'TAJb', note: 'Vrácena změna pole „diet“ na hodnotu „TAJb“ z auditu #3' }),
  row('revert', { ...reg, note: 'Obnoven smazaný účastník #5 (TAJjmeno (TAJa) TAJprijmeni) z auditu #3 – bez NFC visačky, mezitím patří jinému účastníkovi' }),
  row('kiosk_meal', { ...reg, field: 'kiosk_meal', old_value: '', new_value: 'Pátek:lunch', note: 'TAJjmeno TAJprijmeni: výdej Pátek – Oběd (výjimka)' }),
  row('kiosk_mode_scan', { ...reg, field: 'mode:x', old_value: '', new_value: 't (Výjimka: Nesplňuje podmínku „Strava“ (hodnota: TAJa).)', note: 'TAJjmeno TAJprijmeni: Režim' }),
  row('email_autoconfirm', { ...reg, note: 'Potvrzovací e-mail odeslán na TAJmail@x.cz (VS: TAJvs, TAJcena Kč)' }),
  row('email_autoconfirm', { ...reg, note: '[Simulace] Potvrzovací e-mail pro TAJmail@x.cz jen simulován – nic neodesláno (VS: TAJvs, TAJcena Kč)' }),
  row('live_mail_message_delete', { ...reg, note: 'Smazána Live Mail zpráva #3 („Ahoj TAJjmeno“)' }),
  row('live_mail_history_delete', { note: 'Smazána Live Mail kampaň #3 („Ahoj TAJjmeno“, 2 příjemců)' }),
  row('email_history_delete', { note: 'Smazána e-mailová kampaň #3 („Ahoj „TAJjmeno“, TAJa“, 1 příjemců)' }),
  row('email_test', { note: 'Testovací e-mail odeslán na TAJmail@x.cz' }),
  row('user_signup', { note: 'Nový účet TAJmail@x.cz (čeká na schválení)' }),
  row('user_permissions', { note: 'TAJmail@x.cz: can_edit: 0 → 1' }),
  row('payments_assign', { note: 'Platba #3 (TAJprijmeni (dcera)) přiřazena ručně' }),
  row('payments_ignore', { note: 'Platba #3 (TAJprijmeni) ignorována' }),
  row('lecturer_portal_submit', { actor: 'Lektor (TAJmail@x.cz)', field: 'lecturer_accounts', new_value: '{"accountId":1}', note: 'Odeslání lektorského portálu: TAJjmeno TAJprijmeni (2 workshopů)' }),
  row('lecturer_portal_update', { actor: 'Lektor (TAJmail@x.cz)', note: 'Aktualizace lektorského portálu: TAJjmeno TAJprijmeni' }),
  row('catalog_attachment_share', { field: 'catalog_attachments', note: 'Sdíleno s účastníky: „TAJprijmeni.pdf“ (workshop #3)' }),
  row('catalog_attachment_delete', { field: 'catalog_attachments', old_value: '[{"id":1,"filename":"TAJprijmeni.pdf","sizeBytes":123}]', note: 'Smazané přílohy: „TAJprijmeni.pdf“, „b.pdf“' }),
  row('catalog_change', { field: 'catalog:1:diets', old_value: '{"data":{"name":"TAJa"}}', new_value: '{"data":{"name":"TAJb"}}', note: 'Číselník „Strava“: upraven záznam „TAJb“' }),
  row('catalog_change', { field: 'catalog:1:lecturers', new_value: '{"data":{"name":"TAJjmeno"}}', note: 'Číselník „Lektoři“: přidán záznam „TAJjmeno“' }),
  row('catalog_change', { field: 'catalog:1:vlastni', new_value: '"TAJa"', note: 'Číselník „Vlastní“: přidán záznam „TAJa“' }),
  row('catalog_cascade', { field: 'catalog:diets', old_value: '[{"field":"diet","from":"TAJa","to":"TAJb","count":3,"ids":[7]}]', new_value: 'TAJb', note: 'Číselník „Strava“: přejmenování „TAJa“ → „TAJb“ přepsáno u 3 hodnot v registracích.' }),
  row('zcela_nova_akce', { ...reg, field: 'phone', old_value: 'TAJa', new_value: 'TAJb', note: 'TAJc' }),
  row('zcela_nova_akce', { new_value: 'TAJb', note: 'TAJc' }),
];

test('Audit: žádný typ záznamu neukáže omezenému správci skrytou hodnotu', () => {
  for (const sample of SAMPLES) {
    const raw = JSON.stringify(maskOne(sample, NOTHING));
    assert.doesNotMatch(raw, /TAJ/, `${sample.action}: ${sample.note}`);
  }
  const system = row('backup', { note: 'Záloha a.db (5 registrací)' });
  assert.deepEqual(maskOne(system, NOTHING), system, 'provozní záznam zůstává čitelný');
});

test('Audit: superadmin a správce se všemi sloupci vidí uložený záznam beze změny', () => {
  const stored = structuredClone(SAMPLES);
  assert.deepEqual(maskAuditRows(SAMPLES, { superadmin: true, columns: [] }), stored);
  const shown = maskAuditRows(SAMPLES, { columns: COLUMN_KEYS });
  shown.forEach((r, i) => assert.deepEqual(r, stored[i]));
  maskAuditRows(SAMPLES, NOTHING);
  assert.deepEqual(SAMPLES, stored, 'maskování nemění předané řádky');
});

test('Audit: skryje se jen to, co patří ke skrytému sloupci', () => {
  const auto = SAMPLES.find((r) => r.action === 'email_autoconfirm');
  assert.equal(maskOne(auto, without('total_price')).note, `Potvrzovací e-mail odeslán na TAJmail@x.cz (VS: TAJvs, ${MASK} Kč)`);
  assert.equal(maskOne(auto, without('email')).note, `Potvrzovací e-mail odeslán na ${MASK} (VS: TAJvs, TAJcena Kč)`);
  const scan = row('update', { ...reg, field: 'checked_in_at', old_value: '', new_value: 'x', note: 'TAJjmeno: Kiosk check-in' });
  assert.deepEqual(maskOne(scan, without('diet')), scan);
  assert.equal(maskOne(scan, without('last_name')).note, `${MASK}: Kiosk check-in`);
  assert.equal(maskOne(SAMPLES[2], without('email')).note, `${MASK} (MC #5)`);
  assert.equal(maskOne(SAMPLES[1], without('email')).note, SAMPLES[1].note);
  const diets = SAMPLES.find((r) => r.field === 'catalog:1:diets');
  assert.deepEqual(maskOne(diets, without('phone')), diets);
  assert.equal(maskOne(diets, without('diet')).note, `Číselník „Strava“: ${MASK}`);
  const delAtt = SAMPLES.find((r) => r.action === 'catalog_attachment_delete');
  assert.equal(maskOne(delAtt, { columns: [], canCatalogs: false }).old_value, MASK);
  assert.equal(maskOne(delAtt, { columns: [], canCatalogs: false }).note, `Smazané přílohy: ${MASK}`);
  assert.deepEqual(maskOne(delAtt, { columns: [], canCatalogs: true }), delAtt);
});

test('Audit: kaskáda ukáže jen část za viditelné sloupce včetně počtu', () => {
  const items = [
    { field: 'accommodation_house', from: 'A', to: 'B', count: 2, ids: [1, 2] },
    { field: 'diet', from: 'TAJa', to: 'TAJb', count: 40, ids: [3] },
  ];
  const renamed = row('catalog_cascade', { old_value: JSON.stringify(items), new_value: 'B', note: 'Číselník „X“: přejmenování „A“ → „B“ přepsáno u 42 hodnot v registracích.' });
  const shown = maskOne(renamed, without('diet'));
  assert.deepEqual(JSON.parse(shown.old_value), [items[0]]);
  assert.deepEqual([shown.new_value, shown.note], ['B', 'Číselník „X“: přejmenování „A“ → „B“ přepsáno u 2 hodnot v registracích.']);
  const other = maskOne(renamed, without('accommodation_house'));
  assert.deepEqual([other.new_value, other.note], ['TAJb', 'Číselník „X“: přejmenování „TAJa“ → „TAJb“ přepsáno u 40 hodnot v registracích.']);
  const aliases = row('catalog_cascade', { old_value: JSON.stringify(items), note: 'Vrácení auditu #9: 42 starých názvů z číselníků přeloženo na aktuální.' });
  assert.equal(maskOne(aliases, without('diet')).note, 'Vrácení auditu #9: 2 starých názvů z číselníků přeloženo na aktuální.');
  assert.equal(maskOne(aliases, NOTHING).note, `Vrácení auditu #9: ${MASK}`);
});

test('Audit: každá akce zapisovaná v src/ má určeno, co z ní smí omezený správce číst', async () => {
  const { isKnownAuditAction } = await import('../src/domain/audit-note-rules.js');
  const files = fs.readdirSync('src', { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  const actions = new Set();
  for (const file of files) {
    for (const [, block] of fs.readFileSync(file, 'utf8').matchAll(/(?<!function )\b(?:audit|insertAuditEntry)\(\{([\s\S]*?)\}\);/g)) {
      const action = block.match(/action: '([a-z_]+)'/)?.[1];
      assert.ok(action, `${file}: akce auditu musí být řetězec`);
      actions.add(action);
    }
  }
  assert.ok(actions.size > 50, `nalezeno jen ${actions.size} akcí`);
  assert.deepEqual([...actions].filter((a) => !isKnownAuditAction(a)), [], 'novou akci zařaďte v src/domain/audit-note-rules.js');
});

test('Audit přes API: dřívější hodnoty, číselníky, předmět kampaně a ověřování tipů', async (t) => {
  const actor = `audit350-${RUN}`;
  const userIds = [];
  const regIds = [];
  let dietRowId = 0;
  const addAdmin = async (label, columns) => {
    const email = `a350-${label}-${RUN}@test.local`;
    userIds.push(Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_audit, can_edit, access_admin, is_test, created_at)
      VALUES (?, ?, 'admin', 'active', ?, 1, 1, 1, 1, datetime('now'))
    `).run(email, `A350 ${label}`, JSON.stringify(columns)).lastInsertRowid));
    return devLogin(email);
  };
  const superCookie = await devLogin('superadmin@test.local');
  const wasLive = (await call(superCookie, 'GET', '/catalogs/live')).data.enabled;
  t.after(async () => {
    for (const id of regIds) { try { deleteRegistration(id); } catch {} }
    if (dietRowId) await call(superCookie, 'DELETE', `/catalogs/diets/rows/${dietRowId}`);
    await call(superCookie, 'PUT', '/catalogs/live', { enabled: wasLive });
    for (const id of regIds) db.prepare('DELETE FROM audit_log WHERE registration_id = ?').run(id);
    db.prepare('DELETE FROM audit_log WHERE actor = ? OR actor LIKE ?').run(actor, `%${RUN}%`);
    for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  });

  const noName = await addAdmin('noname', COLUMN_KEYS.filter((k) => !['last_name', 'email'].includes(k)));
  const noDiet = await addAdmin('nodiet', COLUMN_KEYS.filter((k) => k !== 'diet'));
  const allCols = await addAdmin('all', [...COLUMN_KEYS]);

  await t.test('dřívější příjmení a e-mail zůstanou skryté i bez záznamu o jejich změně', async () => {
    const last = `Puvodni${RUN}`;
    const mail = `puvodni.${RUN}@test.local`;
    const id = insertRegistration({ first_name: 'Jana', last_name: last, email: mail });
    regIds.push(id);
    audit({ actor, action: 'create', registrationId: id, note: `Jana ${last} (MC #1)` });
    audit({ actor, action: 'email_autoconfirm', registrationId: id, note: `Potvrzovací e-mail odeslán na ${mail} (VS: 1, 900 Kč)` });
    updateRegistrationField(id, 'last_name', `Nove${RUN}`);
    updateRegistrationField(id, 'email', `nove.${RUN}@test.local`);
    const seen = await call(noName, 'GET', `/audit?registrationId=${id}`);
    assert.equal(seen.data.rows.length, 2);
    assert.equal(seen.text.includes(last) || seen.text.includes(mail), false);
    for (const cookie of [allCols, superCookie]) {
      const full = await call(cookie, 'GET', `/audit?registrationId=${id}`);
      assert.deepEqual(full.data.rows, db.prepare('SELECT * FROM audit_log WHERE registration_id = ? ORDER BY id DESC').all(id).map((r) => ({ ...r })));
    }
  });

  await t.test('přejmenování diety neukáže starý ani nový název a návrat v čase funguje', async () => {
    assert.equal((await call(superCookie, 'PUT', '/catalogs/live', { enabled: true })).status, 200);
    const from = `Dietastara${RUN}`;
    const to = `Dietanova${RUN}`;
    const added = await call(superCookie, 'POST', '/catalogs/diets/rows', { data: { name: from } });
    assert.equal(added.status, 200, added.text);
    dietRowId = added.data.id;
    const id = insertRegistration({ first_name: 'Petr', last_name: 'Dieta', email: `dieta.${RUN}@test.local`, diet: from });
    regIds.push(id);
    const renamed = await call(superCookie, 'PATCH', `/catalogs/diets/rows/${added.data.id}`, { data: { ...added.data.data, name: to } });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(getRegistration(id).diet, to);
    const seen = await call(noDiet, 'GET', '/audit');
    assert.ok(seen.data.rows.some((r) => r.action === 'catalog_cascade'));
    assert.equal(seen.text.includes(from) || seen.text.includes(to), false);
    for (const cookie of [allCols, superCookie]) assert.ok((await call(cookie, 'GET', '/audit')).text.includes(`„${from}“ → „${to}“`));

    assert.equal((await call(superCookie, 'DELETE', `/registrations/${id}`)).status, 200);
    const entry = db.prepare("SELECT id FROM audit_log WHERE action = 'delete' AND registration_id = ? ORDER BY id DESC").get(id);
    assert.equal((await call(noDiet, 'GET', `/audit?registrationId=${id}`)).text.includes(to), false);
    assert.equal((await call(superCookie, 'POST', `/audit/${entry.id}/revert`)).status, 200);
    assert.equal(getRegistration(id).diet, to, 'snapshot v auditu zůstal celý');
  });

  await t.test('smazaná e-mailová kampaň neukáže zkompilovaný předmět', async () => {
    const subject = `Potvrzeni ${RUN} Dlouhá, „strava“ (TAJ)`;
    const { campaignId } = recordEmailCampaign({ kind: 'autoconfirm', subject, body: '', actor, simulated: true, items: [{ recipientEmail: 'x@test.local', subject, status: 'sent', simulated: true }] });
    assert.equal(deleteEmailCampaign(campaignId, actor), true);
    const find = async (cookie) => (await call(cookie, 'GET', `/audit?actor=${actor}`)).data.rows.find((r) => r.action === 'email_history_delete').note;
    assert.equal(await find(noDiet), `Smazána e-mailová kampaň #${campaignId} („${MASK}“, 1 příjemců)`);
    for (const cookie of [allCols, superCookie]) assert.ok((await find(cookie)).includes(subject));
  });

  await t.test('správný a špatný tip nejde rozlišit z textu, hledání ani počtu', async () => {
    // Název režimu volí správce; nesmí se zamaskovat jen tehdy, když se trefí do skryté hodnoty.
    const id = insertRegistration({ first_name: 'Eva', last_name: 'Tip', email: `tip.${RUN}@test.local`, diet: 'Bezlepková' });
    regIds.push(id);
    for (const guess of ['Bezlepková', 'Veganská']) audit({ actor, action: 'kiosk_mode_toggle', registrationId: id, field: 'mode:tip', newValue: 'x', note: `Ruční označení: ${guess}` });
    const notes = (await call(noDiet, 'GET', `/audit?registrationId=${id}`)).data.rows.map((r) => r.note);
    assert.deepEqual(notes, ['Ruční označení: Veganská', 'Ruční označení: Bezlepková']);

    const lecturer = `lektor.${RUN}@test.local`;
    audit({ actor: `Lektor (${lecturer})`, action: 'lecturer_token_rotated', note: 'Rotace přístupového tokenu lektora #1' });
    const total = async (cookie, guess) => (await call(cookie, 'GET', `/audit?actor=${encodeURIComponent(guess)}`)).data.total;
    assert.equal(await total(noName, lecturer), 0);
    assert.equal(await total(noName, `Lektor (${lecturer.slice(0, 9)}`), 0);
    assert.ok(await total(noName, 'Lektor (') >= 1);
    assert.equal((await call(noName, 'GET', '/audit')).text.includes(lecturer), false);
    for (const cookie of [allCols, superCookie]) assert.equal(await total(cookie, lecturer), 1);
  });
});
