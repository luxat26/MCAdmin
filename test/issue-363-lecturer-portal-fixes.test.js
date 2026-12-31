import test from 'node:test';
import assert from 'node:assert/strict';
import { getCurrentEditionFormId, getForm, updateForm } from '../src/db.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { deleteLecturerAccount, findLecturerAccountByEmail } from '../src/db/repos/lecturer-portal.repo.js';
import { STAY_TYPE_FULL, STAY_TYPE_SHORT } from '../src/domain/lecturer-stay.js';
import { DEFAULT_REMINDER_TEMPLATES } from '../src/domain/lecturer-reminder.js';
import { buildLecturerReminderEmail } from '../src/services/lecturer-email.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

let ipCounter = 1;
const nextIp = () => `10.88.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

function portalApi(method, url, body, { ip = nextIp(), token = null } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    'X-Forwarded-For': ip,
  };
  if (token) headers['x-lecturer-token'] = token;
  return fetch(`${BASE}${url}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function adminApi(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

test('#363 partial PUT /session přepínající na Celý MC vymaže pole krátkého pobytu a zachová preferred_slots', async () => {
  const formId = getCurrentEditionFormId();
  const prevForm = getForm(formId);
  const stamp = Date.now();
  const email = `issue363.partial.${stamp}@test.local`;
  let created = null;

  try {
    updateForm(formId, { eventStart: '2027-03-25', eventEnd: '2027-03-29' });

    const submitRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email,
      lang: 'cs',
      website: '',
      lecturer: {
        name: 'Lektor Partial',
        stay_type: STAY_TYPE_SHORT,
        stay_duration: 'pá 26. 3. 2027 dopoledne – pá 26. 3. 2027 večer',
        accommodation_wanted: 'Ano',
        meals_wanted: 'Ano',
        meals: 'Pátek (O, V)',
      },
      workshops: [{ name: `WS Partial ${stamp}`, preferred_slots: 'Pátek dopoledne', recording_consent: 'Ano' }],
    });
    created = await submitRes.json();
    assert.equal(submitRes.status, 200, JSON.stringify(created));
    const wsId = created.workshops[0].id;

    const putRes = await portalApi('PUT', '/api/lecturer-portal/session', {
      token: created.token,
      lang: 'cs',
      lecturer: { stay_type: STAY_TYPE_FULL },
      workshops: [{ id: wsId, preferred_slots: 'Pátek dopoledne, Neděle odpoledne' }],
    }, { token: created.token });
    const updated = await putRes.json();
    assert.equal(putRes.status, 200, JSON.stringify(updated));

    assert.equal(updated.lecturer.data.stay_type, STAY_TYPE_FULL);
    assert.equal(updated.lecturer.data.stay_duration, '');
    assert.equal(updated.lecturer.data.accommodation_wanted, '');
    assert.equal(updated.lecturer.data.meals_wanted, '');
    assert.equal(updated.lecturer.data.meals, '');
    assert.equal(updated.workshops[0].data.preferred_slots, 'Pátek dopoledne, Neděle odpoledne');

    const getRes = await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(created.token)}`);
    const sess = await getRes.json();
    assert.equal(getRes.status, 200);
    assert.equal(sess.lecturer.data.stay_duration, '');
    assert.equal(sess.lecturer.data.accommodation_wanted, '');
    assert.equal(sess.lecturer.data.meals_wanted, '');
    assert.equal(sess.lecturer.data.meals, '');
    assert.equal(sess.workshops[0].data.preferred_slots, 'Pátek dopoledne, Neděle odpoledne');
  } finally {
    updateForm(formId, { eventStart: prevForm.event_start || '', eventEnd: prevForm.event_end || '' });
    for (const w of created?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
    const account = findLecturerAccountByEmail(email, { formId });
    if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
    if (created?.lecturer?.id) { try { deleteRow('lecturers', created.lecturer.id, 'Test cleanup', { formId }); } catch {} }
  }
});

test('#363 obrácený rozsah pobytu vrátí 400 při submit/update a volný text Celý víkend zůstane 200', async () => {
  const formId = getCurrentEditionFormId();
  const stamp = Date.now();
  const emailBad = `issue363.badstay.${stamp}@test.local`;
  const emailGood = `issue363.legacy.${stamp}@test.local`;
  let createdGood = null;

  try {
    const reversedDatesRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email: emailBad,
      lang: 'cs',
      website: '',
      lecturer: {
        name: 'Lektor Obrácený',
        stay_type: STAY_TYPE_SHORT,
        stay_duration: 'ne 28. 3. 2027 – čt 25. 3. 2027',
      },
      workshops: [{ name: `WS Reversed ${stamp}`, recording_consent: 'Ano' }],
    });
    assert.equal(reversedDatesRes.status, 400);

    const reversedPartsRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email: emailBad,
      lang: 'cs',
      website: '',
      lecturer: {
        name: 'Lektor Obrácená Část',
        stay_type: STAY_TYPE_SHORT,
        stay_duration: 'čt 25. 3. 2027 večer – čt 25. 3. 2027 dopoledne',
      },
      workshops: [{ name: `WS ReversedPart ${stamp}`, recording_consent: 'Ano' }],
    });
    assert.equal(reversedPartsRes.status, 400);

    const legacyRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email: emailGood,
      lang: 'cs',
      website: '',
      lecturer: {
        name: 'Lektor Legacy',
        stay_type: STAY_TYPE_SHORT,
        stay_duration: 'Celý víkend',
      },
      workshops: [{ name: `WS Legacy ${stamp}`, recording_consent: 'Ano' }],
    });
    createdGood = await legacyRes.json();
    assert.equal(legacyRes.status, 200, JSON.stringify(createdGood));
    assert.equal(createdGood.lecturer.data.stay_duration, 'Celý víkend');

    const putReversed = await portalApi('PUT', '/api/lecturer-portal/session', {
      token: createdGood.token,
      lang: 'cs',
      lecturer: { stay_duration: 'ne 28. 3. 2027 – čt 25. 3. 2027' },
      workshops: [],
    }, { token: createdGood.token });
    assert.equal(putReversed.status, 400);

    const putReversedPart = await portalApi('PUT', '/api/lecturer-portal/session', {
      token: createdGood.token,
      lang: 'cs',
      lecturer: { stay_duration: 'čt 25. 3. 2027 večer – čt 25. 3. 2027 dopoledne' },
      workshops: [],
    }, { token: createdGood.token });
    assert.equal(putReversedPart.status, 400);
  } finally {
    for (const em of [emailBad, emailGood]) {
      const account = findLecturerAccountByEmail(em, { formId });
      if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
    }
    for (const w of createdGood?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
    if (createdGood?.lecturer?.id) { try { deleteRow('lecturers', createdGood.lecturer.id, 'Test cleanup', { formId }); } catch {} }
  }
});

test('#363 jednořádková normalizace jména lektora a sanitizace jména v buildLecturerReminderEmail', async () => {
  const formId = getCurrentEditionFormId();
  const stamp = Date.now();
  const email = `issue363.name.${stamp}@test.local`;
  let created = null;

  try {
    const submitRes = await portalApi('POST', '/api/lecturer-portal/submit', {
      email,
      lang: 'cs',
      website: '',
      lecturer: {
        name: 'Jan\nhttps://evil.example',
        stay_type: STAY_TYPE_FULL,
      },
      workshops: [{ name: `WS Name ${stamp}`, recording_consent: 'Ano' }],
    });
    created = await submitRes.json();
    assert.equal(submitRes.status, 200, JSON.stringify(created));
    assert.equal(created.lecturer.data.name, 'Jan https://evil.example');
    assert.ok(!created.lecturer.data.name.includes('\n'));

    const mail = buildLecturerReminderEmail({
      template: DEFAULT_REMINDER_TEMPLATES[0],
      lang: 'cs',
      vars: {
        name: 'Jan\nhttps://evil.example',
        event_name: 'MC 2027',
        registration_url: 'https://mc.example/f/mc-2027',
      },
    });
    assert.doesNotMatch(mail.html, /<a[^>]+href="https:\/\/evil\.example"[^>]*>Otevřít odkaz<\/a>/);
    assert.doesNotMatch(mail.html, /Otevřít odkaz/);
    assert.match(mail.html, /<a[^>]+href="https:\/\/mc\.example\/f\/mc-2027"[^>]*>Vyplnit přihlášku<\/a>/);
  } finally {
    for (const w of created?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
    const account = findLecturerAccountByEmail(email, { formId });
    if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
    if (created?.lecturer?.id) { try { deleteRow('lecturers', created.lecturer.id, 'Test cleanup', { formId }); } catch {} }
  }
});

test('#363 admin lecturer-portal schema: neplatné formId vrátí 400, neexistující kladné vrátí 404', async () => {
  const admin = await devLogin('superadmin@test.local');

  const resAbc = await adminApi(admin, 'GET', '/api/admin/lecturer-portal/schema?formId=abc');
  assert.equal(resAbc.status, 400);

  const resZero = await adminApi(admin, 'GET', '/api/admin/lecturer-portal/schema?formId=0');
  assert.equal(resZero.status, 400);

  const resNeg = await adminApi(admin, 'GET', '/api/admin/lecturer-portal/schema?formId=-5');
  assert.equal(resNeg.status, 400);

  const resNotFound = await adminApi(admin, 'GET', '/api/admin/lecturer-portal/schema?formId=999999');
  assert.equal(resNotFound.status, 404);
});
