import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  db,
  kvGet,
  kvSet,
  createForm,
  deleteForm,
  insertRegistration,
  deleteRegistration,
} from '../src/db.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import {
  deleteCatalogAttachment,
  deleteLecturerAccount,
  findLecturerAccountByEmail,
} from '../src/db/repos/lecturer-portal.repo.js';
import { compileEmail } from '../src/email.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import { refreshCatalogOptions } from '../src/services/catalog-options.service.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function api(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
    },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

test('Issue #144: veřejné karty workshopů (optionsMeta, fotka, ADR-003, co_s_sebou & kiosk)', async (t) => {
  const stamp = Date.now();
  const admin = await devLogin('superadmin@test.local');
  const formSlug = `ws-cards-${stamp}`;
  const formId = createForm({ slug: formSlug, title: `Workshop Cards ${stamp}` });

  const prevLive = (await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled;
  const prevInProc = kvGet('catalogs_live', false);

  const createdAttachmentIds = [];
  const createdTermIds = [];
  const createdWorkshopIds = [];
  const createdLecturerIds = [];
  const createdAccountIds = [];
  let regId = null;

  const lecturerEmail = `tajny.lektor.${stamp}@test.local`;
  const lecturerName = `Lektor Karta ${stamp}`;
  const wsName = `Workshop Karta ${stamp}`;
  const whatToBring = `Bible a zápisník ${stamp}`;
  const secretProgrammeDetail = `TAJNY_PROGRAM_PRO_TYM_${stamp}`;
  const secretTechNote = `TAJNA_POZNAMKA_TECHNIKA_${stamp}`;
  const secretExternalLink = `https://interni-odkaz-${stamp}.invalid/plan`;

  try {
    // 1. Nahrajeme reálnou fotku lektora (PNG)
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAIAAAUAAXPEqz8AAAAASUVORK5CYII=', 'base64');
    const upRes = await fetch(`${BASE}/api/lecturer-portal/attachments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Forwarded-For': '10.77.1.1',
      },
      body: JSON.stringify({
        ownerSlug: 'lecturers',
        filename: 'lektor-karta.png',
        mimeType: 'image/png',
        dataBase64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(upRes.status, 200);
    const photoId = (await upRes.json()).attachment.id;
    createdAttachmentIds.push(photoId);

    // 2. Založíme lektora s e-mailem v lecturer_accounts a workshop přes lektorský portál
    const submitRes = await fetch(`${BASE}/api/lecturer-portal/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Forwarded-For': '10.77.1.2',
      },
      body: JSON.stringify({
        email: lecturerEmail,
        lecturer: {
          name: lecturerName,
          photo_attachment_id: photoId,
          note: `Interní poznámka lektora ${stamp}`,
        },
        workshops: [
          {
            name: wsName,
            category: 'Hands on',
            brief_description: `Krátký veřejný popis ${stamp}`,
            interaction_rate: 'High',
            target_audience: `Vedoucí mládeže ${stamp}`,
            what_to_bring: whatToBring,
            programme_detail: secretProgrammeDetail,
            desired_capacity: '30',
            preferred_slots: 'BLOK1',
            recording_consent: 'Ano',
            external_links: secretExternalLink,
          },
        ],
      }),
    });
    assert.equal(submitRes.status, 200);
    const submitBody = await submitRes.json();
    const lecturerId = submitBody.lecturer.id;
    const workshopId = submitBody.workshops[0].id;
    createdLecturerIds.push(lecturerId);
    createdWorkshopIds.push(workshopId);
    const acc = findLecturerAccountByEmail(lecturerEmail);
    assert.ok(acc);
    createdAccountIds.push(acc.id);

    // Doplníme interní poznámku pro techniku na workshop a navážeme termín do BLOK1
    assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/workshops/rows/${workshopId}`, {
      data: { note: secretTechNote },
    })).status, 200);

    const blocksCat = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
    const block1 = blocksCat.rows.find((r) => r.data.code === 'BLOK1');
    assert.ok(block1);

    const termRes = await api(admin, 'POST', '/api/admin/catalogs/workshop_terms/rows', {
      data: { block: block1.id, workshop: workshopId, capacity: 20 },
    });
    assert.equal(termRes.status, 200);
    createdTermIds.push((await termRes.json()).id);

    assert.equal((await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);

    // AC1: GET /api/forms/:slug vrací veřejná metadata karty + fotku a nepropouští interní údaje (ADR-003)
    await t.test('AC1: GET /api/forms/:slug vrací optionsMeta pro ws_block1, fotku lektora a blokuje interní pole (ADR-003)', async () => {
      const formRes = await fetch(`${BASE}/api/forms/${encodeURIComponent(formSlug)}`);
      assert.equal(formRes.status, 200);
      const rawJson = await formRes.text();
      const formBody = JSON.parse(rawJson);

      const ws1Field = formBody.fields.find((f) => f.key === 'ws_block1');
      assert.ok(ws1Field);
      assert.ok(Array.isArray(ws1Field.optionsMeta));

      const cardMeta = ws1Field.optionsMeta.find((item) => item.value === wsName);
      assert.ok(cardMeta, 'ws_block1.optionsMeta musí obsahovat nově přidaný workshop');
      assert.equal(cardMeta.lecturersLabel, lecturerName);
      assert.equal(cardMeta.category, 'Hands on');
      assert.equal(cardMeta.briefDescription, `Krátký veřejný popis ${stamp}`);
      assert.equal(cardMeta.interactionRate, 'High');
      assert.equal(cardMeta.targetAudience, `Vedoucí mládeže ${stamp}`);
      assert.equal(cardMeta.whatToBring, whatToBring);
      assert.equal(cardMeta.lecturerPhotoUrl, `/api/public/catalog-attachments/${photoId}`);

      // ADR-003: interní texty a e-mail lektora nesmí nikde v JSON odpovědi figurovat
      assert.equal(rawJson.includes(secretProgrammeDetail), false);
      assert.equal(rawJson.includes(secretTechNote), false);
      assert.equal(rawJson.includes(lecturerEmail), false);
      assert.equal(rawJson.includes(secretExternalLink), false);

      // Ověření stažení veřejné fotky lektora
      const photoRes = await fetch(`${BASE}${cardMeta.lecturerPhotoUrl}`);
      assert.equal(photoRes.status, 200);
      assert.equal(photoRes.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await photoRes.arrayBuffer()), pngBytes);
    });

    // AC2: {{ws_block1_co_s_sebou}}, {{ws_block1_bring}} a /api/kiosk/lookup + ADR-003
    await t.test('AC2: compileEmail, compileLiveMessage a /api/kiosk/lookup propisují whatToBring a respektují ADR-003', async () => {
      const nfcUid = `MC-WSC${String(stamp).slice(-5).toUpperCase()}`;
      regId = insertRegistration({
        first_name: 'Karel',
        last_name: 'Karta',
        email: `karel.karta.${stamp}@test.local`,
        ws_block1: wsName,
      }, { formId });
      db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(nfcUid, regId);

      // /api/kiosk/lookup při catalogs_live=true
      const kioskRes = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(nfcUid)}`);
      assert.equal(kioskRes.status, 200);
      const kioskData = await kioskRes.json();
      assert.equal(kioskData.ok, true);
      assert.equal(kioskData.card.workshop_details?.ws_block1?.whatToBring, whatToBring);

      // In-process služby compileEmail a compileLiveMessage
      kvSet('catalogs_live', true);
      refreshCatalogOptions();

      const reg = { id: regId, seq_id: regId, first_name: 'Karel', ws_block1: wsName };
      const tpl = {
        subject: 'S sebou: {{ws_block1_co_s_sebou}}',
        body: 'CZ={{ws_block1_co_s_sebou}}|EN={{ws_block1_bring}}',
      };

      const mailAllowed = await compileEmail({
        template: tpl,
        registration: reg,
        allowedColumns: ['first_name', 'ws_block1'],
      });
      assert.equal(mailAllowed.subject, `S sebou: ${whatToBring}`);
      assert.ok(mailAllowed.text.includes(`CZ=${whatToBring}|EN=${whatToBring}`));

      const mailBlocked = await compileEmail({
        template: tpl,
        registration: reg,
        allowedColumns: ['first_name'],
      });
      assert.equal(mailBlocked.subject, 'S sebou: {{ws_block1_co_s_sebou}}');
      assert.equal(mailBlocked.text.includes(whatToBring), false);

      const liveAllowed = compileLiveMessage({
        template: tpl,
        registration: reg,
        allowedColumns: ['first_name', 'ws_block1'],
      });
      assert.equal(liveAllowed.subject, `S sebou: ${whatToBring}`);
      assert.equal(liveAllowed.body, `CZ=${whatToBring}|EN=${whatToBring}`);

      const liveBlocked = compileLiveMessage({
        template: tpl,
        registration: reg,
        allowedColumns: ['first_name'],
      });
      assert.equal(liveBlocked.subject, 'S sebou: {{ws_block1_co_s_sebou}}');
      assert.equal(liveBlocked.body.includes(whatToBring), false);
    });
  } finally {
    if (regId) {
      try { deleteRegistration(regId); } catch {}
    }
    try { deleteForm(formId); } catch {}
    for (const termId of createdTermIds) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/workshop_terms/rows/${termId}`); } catch {}
      try { deleteRow('workshop_terms', termId, 'Test cleanup'); } catch {}
    }
    for (const attId of createdAttachmentIds) {
      try { deleteCatalogAttachment(attId); } catch {}
    }
    for (const wsId of createdWorkshopIds) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/workshops/rows/${wsId}`); } catch {}
      try { deleteRow('workshops', wsId, 'Test cleanup'); } catch {}
    }
    for (const accId of createdAccountIds) {
      try { deleteLecturerAccount(accId, { actor: 'Test cleanup' }); } catch {}
    }
    for (const lecId of createdLecturerIds) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/lecturers/rows/${lecId}`); } catch {}
      try { deleteRow('lecturers', lecId, 'Test cleanup'); } catch {}
    }
    try { await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: prevLive }); } catch {}
    kvSet('catalogs_live', prevInProc);
    refreshCatalogOptions();
  }
});
