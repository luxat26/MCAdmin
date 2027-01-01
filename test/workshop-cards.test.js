import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import {
  hasWorkshopCardDetails,
  formatCategoryLabel,
  formatInteractionLabel,
  sanitizeLecturerPhotoUrl,
  renderWorkshopCardHtml,
  renderBlockWorkshopPanelHtml,
  enhanceWorkshopCards,
  syncWorkshopCards,
} from '../public/js/participant/workshop-cards.js';
import { renderParticipantCardHtml } from '../public/js/kiosk.js';
import { adminState } from '../public/js/admin/core/state.js';
import { populateTableVariableSelects } from '../public/js/admin/core/template-var-picker.js';
import {
  db,
  kvGet,
  kvSet,
  getForm,
  getCurrentEditionFormId,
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
const EDITION_FORM_ID = getCurrentEditionFormId();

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
  const formId = EDITION_FORM_ID;
  const formSlug = getForm(EDITION_FORM_ID).slug;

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
    const { attachment: { id: photoId }, claimToken } = await upRes.json();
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
        claimTokens: { [photoId]: claimToken },
      }),
    });
    assert.equal(submitRes.status, 200);
    const submitBody = await submitRes.json();
    const lecturerId = submitBody.lecturer.id;
    const workshopId = submitBody.workshops[0].id;
    createdLecturerIds.push(lecturerId);
    createdWorkshopIds.push(workshopId);
    const acc = findLecturerAccountByEmail(lecturerEmail, { formId: EDITION_FORM_ID });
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
    for (const termId of createdTermIds) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/workshop_terms/rows/${termId}`); } catch {}
      try { deleteRow('workshop_terms', termId, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {}
    }
    for (const attId of createdAttachmentIds) {
      try { deleteCatalogAttachment(attId); } catch {}
    }
    for (const wsId of createdWorkshopIds) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/workshops/rows/${wsId}`); } catch {}
      try { deleteRow('workshops', wsId, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {}
    }
    for (const accId of createdAccountIds) {
      try { deleteLecturerAccount(accId, { actor: 'Test cleanup' }); } catch {}
    }
    for (const lecId of createdLecturerIds) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/lecturers/rows/${lecId}`); } catch {}
      try { deleteRow('lecturers', lecId, 'Test cleanup', { formId: EDITION_FORM_ID }); } catch {}
    }
    try { await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: prevLive }); } catch {}
    kvSet('catalogs_live', prevInProc);
    refreshCatalogOptions();
  }
});

test('Issue #144 Frontend: workshop-cards.js čisté helpery, XSS ochrana a skrývání prázdných polí', () => {
  assert.equal(hasWorkshopCardDetails(null), false);
  assert.equal(hasWorkshopCardDetails({ value: 'W1', label: 'W1', category: '   ' }), false);
  assert.equal(hasWorkshopCardDetails({ briefDescription: 'Anotace' }), true);
  assert.equal(hasWorkshopCardDetails({ whatToBring: 'Tužka' }), true);
  assert.equal(hasWorkshopCardDetails({ lecturerPhotoUrl: '/api/public/catalog-attachments/7' }), true);

  assert.equal(formatCategoryLabel('Lifestyle'), 'Lifestyle');
  assert.equal(formatCategoryLabel('Testimonies'), 'Svědectví');
  assert.equal(formatCategoryLabel('Bible gems'), 'Biblické poklady');
  assert.equal(formatCategoryLabel('Hands on'), 'Praktická dílna');
  assert.equal(formatCategoryLabel('  Vlastní '), 'Vlastní');

  assert.equal(formatInteractionLabel('Low'), 'Nízká interakce');
  assert.equal(formatInteractionLabel('Moderate'), 'Střední interakce');
  assert.equal(formatInteractionLabel('High'), 'Vysoká interakce');
  assert.equal(formatInteractionLabel('  Custom '), 'Custom');

  assert.equal(sanitizeLecturerPhotoUrl(' /api/public/catalog-attachments/42 '), '/api/public/catalog-attachments/42');
  assert.equal(sanitizeLecturerPhotoUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeLecturerPhotoUrl('https://evil.example/a.png'), '');
  assert.equal(sanitizeLecturerPhotoUrl('/api/public/catalog-attachments/42/extra'), '');

  const fullHtml = renderWorkshopCardHtml({
    value: 'Workshop <script>1</script>',
    lecturersLabel: 'Jan "XSS" <Novák>',
    category: 'Hands on',
    interactionRate: 'High',
    briefDescription: 'Krátký <b>popis</b>',
    targetAudience: 'Pro <i>všechny</i>',
    whatToBring: 'Bible & <sešit>',
    lecturerPhotoUrl: '/api/public/catalog-attachments/15',
  }, { isSelected: false, canChoose: true });

  assert.ok(fullHtml.includes('Workshop &lt;script&gt;1&lt;/script&gt;'));
  assert.ok(fullHtml.includes('Jan &quot;XSS&quot; &lt;Novák&gt;'));
  assert.ok(fullHtml.includes('Praktická dílna'));
  assert.ok(fullHtml.includes('Vysoká interakce'));
  assert.ok(fullHtml.includes('Krátký &lt;b&gt;popis&lt;/b&gt;'));
  assert.ok(fullHtml.includes('👥 Pro koho:</strong> Pro &lt;i&gt;všechny&lt;/i&gt;'));
  assert.ok(fullHtml.includes('🎒 Co s sebou:</strong> Bible &amp; &lt;sešit&gt;'));
  assert.ok(fullHtml.includes('<img class="ws-card-photo" src="/api/public/catalog-attachments/15"'));
  assert.ok(fullHtml.includes('data-ws-choose="Workshop &lt;script&gt;1&lt;/script&gt;"'));
  assert.equal(fullHtml.includes('<script>1</script>'), false);

  const minimalHtml = renderWorkshopCardHtml({
    value: 'Minimal',
    briefDescription: 'Jen popis',
    lecturerPhotoUrl: 'javascript:alert(1)',
    full: true,
  }, { isSelected: true, canChoose: true });

  assert.ok(minimalHtml.includes('class="ws-card is-selected"'));
  assert.equal(minimalHtml.includes('<img'), false);
  assert.equal(minimalHtml.includes('Pro koho:'), false);
  assert.equal(minimalHtml.includes('Co s sebou:'), false);
  assert.equal(minimalHtml.includes('data-ws-choose'), false);

  const panelSelectedOnly = renderBlockWorkshopPanelHtml({
    fullMode: 'hide',
    optionsMeta: [
      { value: 'W1', briefDescription: 'Popis 1' },
      { value: 'W2', briefDescription: 'Popis 2' },
      { value: 'W3', briefDescription: 'Skrytý plný', full: true },
      { value: 'W4' },
    ],
  }, { selectedValue: 'W1', showAll: false, isLocked: false });

  assert.ok(panelSelectedOnly.includes('Popis 1'));
  assert.equal(panelSelectedOnly.includes('Popis 2'), false);
  assert.equal(panelSelectedOnly.includes('Skrytý plný'), false);
  assert.ok(panelSelectedOnly.includes('data-ws-show-all="1"'));

  const panelAll = renderBlockWorkshopPanelHtml({
    fullMode: 'hide',
    optionsMeta: [
      { value: 'W1', briefDescription: 'Popis 1' },
      { value: 'W2', briefDescription: 'Popis 2' },
    ],
  }, { selectedValue: 'W1', showAll: true, isLocked: false });

  assert.ok(panelAll.includes('Popis 1'));
  assert.ok(panelAll.includes('Popis 2'));
  assert.ok(panelAll.includes('data-ws-show-selected="1"'));
});

test('Issue #144 Frontend: interaktivní enhanceWorkshopCards, rozbalení, výběr, zámek a statické limity', () => {
  // Guard proti minimálním mockům bez pádů
  enhanceWorkshopCards(null, []);
  syncWorkshopCards({}, []);

  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;

  const makeMockEl = (tag) => {
    const classSet = new Set();
    const el = {
      tagName: String(tag).toUpperCase(), hidden: false, disabled: false, value: '',
      textContent: '', innerHTML: '', dataset: {}, attrs: {}, children: [], parentNode: null, listeners: {},
      get className() { return [...classSet].join(' '); },
      set className(v) { classSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c)); },
      classList: {
        add(...cs) { cs.forEach((c) => classSet.add(c)); },
        remove(...cs) { cs.forEach((c) => classSet.delete(c)); },
        toggle(c, force) { const on = force === undefined ? !classSet.has(c) : Boolean(force); if (on) classSet.add(c); else classSet.delete(c); },
        contains(c) { return classSet.has(c); },
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      dispatchEvent(ev) { (this.listeners[ev.type] || []).forEach((fn) => fn(ev)); return true; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      insertBefore(child, ref) {
        child.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child); else this.children.push(child);
        return child;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const res = [];
        const match = (node) => {
          if (sel === '.ws-cards-root') return node.classList.contains('ws-cards-root');
          if (sel === 'select') return node.tagName === 'SELECT';
          if (sel.startsWith('#')) return node.id === sel.slice(1);
          const m = sel.match(/^\.field-item\[data-field-key="([^"]+)"\]$/);
          return Boolean(m && node.classList.contains('field-item') && node.dataset.fieldKey === m[1]);
        };
        const walk = (node) => { for (const ch of node.children) { if (match(ch)) res.push(ch); walk(ch); } };
        walk(this);
        return res;
      },
    };
    return el;
  };

  globalThis.document = { createElement: (tag) => makeMockEl(tag) };
  globalThis.Event = class MockEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
    }
  };

  try {
    const form = makeMockEl('form');
    const fieldItem = makeMockEl('div');
    fieldItem.classList.add('field-item');
    fieldItem.dataset.fieldKey = 'ws_block1';

    const selectEl = makeMockEl('select');
    let lgSyncCount = 0;
    const dispatched = [];
    selectEl._lgSync = () => { lgSyncCount += 1; };
    selectEl.addEventListener('input', (e) => dispatched.push(`input:${e.bubbles}`));
    selectEl.addEventListener('change', (e) => dispatched.push(`change:${e.bubbles}`));

    const errEl = makeMockEl('div');
    errEl.id = 'err-ws_block1';

    fieldItem.appendChild(selectEl);
    fieldItem.appendChild(errEl);
    form.appendChild(fieldItem);
    form.elements = { ws_block1: selectEl };

    const fields = [{
      key: 'ws_block1',
      optionsMeta: [
        { value: 'W1', briefDescription: 'První dílna' },
        { value: 'W2', briefDescription: 'Druhá dílna' },
      ],
    }];

    enhanceWorkshopCards(form, fields);
    const root = fieldItem.children[1];
    assert.equal(root.classList.contains('ws-cards-root'), true);
    assert.equal(fieldItem.children[2], errEl, 'vizitky se vkládají před #err-ws_block1');

    const [toggleBtn, panel] = root.children;
    assert.equal(panel.hidden, true);
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

    // Rozbalení
    toggleBtn.dispatchEvent({ type: 'click' });
    assert.equal(panel.hidden, false);
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
    assert.ok(panel.innerHTML.includes('První dílna'));
    assert.ok(panel.innerHTML.includes('Druhá dílna'));

    // 1-klik výběr workshopu W2
    const makeBtnTarget = (attrs) => ({
      closest: (sel) => {
        if (sel === '[data-ws-choose]' && attrs['data-ws-choose']) {
          return { getAttribute: (k) => attrs[k] ?? null, dataset: { wsChoose: attrs['data-ws-choose'] } };
        }
        if (sel === '[data-ws-show-all]' && attrs['data-ws-show-all']) return {};
        if (sel === '[data-ws-show-selected]' && attrs['data-ws-show-selected']) return {};
        return null;
      },
    });

    panel.dispatchEvent({ type: 'click', target: makeBtnTarget({ 'data-ws-choose': 'W2' }) });
    assert.equal(selectEl.value, 'W2');
    assert.equal(lgSyncCount, 1);
    assert.deepEqual(dispatched, ['input:true', 'change:true']);
    assert.ok(panel.innerHTML.includes('Druhá dílna'));
    assert.equal(panel.innerHTML.includes('První dílna'), false);
    assert.ok(panel.innerHTML.includes('data-ws-show-all="1"'));

    // Přepnutí zpět na všechny
    panel.dispatchEvent({ type: 'click', target: makeBtnTarget({ 'data-ws-show-all': '1' }) });
    assert.ok(panel.innerHTML.includes('První dílna'));
    assert.ok(panel.innerHTML.includes('Druhá dílna'));

    // Zamčené pole (.lg-rule-locked) blokuje 1-klik výběr
    fieldItem.classList.add('lg-rule-locked');
    syncWorkshopCards(form, fields);
    assert.equal(panel.innerHTML.includes('data-ws-choose'), false);
    panel.dispatchEvent({ type: 'click', target: makeBtnTarget({ 'data-ws-choose': 'W1' }) });
    assert.equal(selectEl.value, 'W2');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevEvent === undefined) delete globalThis.Event;
    else globalThis.Event = prevEvent;
  }

  // Statické kontroly limitů řádků a izolace (ADR-005)
  const wsSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'participant', 'workshop-cards.js'), 'utf8');
  assert.ok(wsSrc.split(/\r?\n/).length < 250, 'workshop-cards.js musí mít < 250 řádků');
  assert.doesNotMatch(wsSrc, /js\/admin\//);
  assert.doesNotMatch(wsSrc, /\b(alert|confirm|prompt)\(/);

  const partSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'participant.js'), 'utf8');
  assert.ok(partSrc.split(/\r?\n/).length < 500, 'participant.js musí mít < 500 řádků');

  const kioskSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'kiosk.js'), 'utf8');
  assert.ok(kioskSrc.split(/\r?\n/).length < 600, 'kiosk.js musí mít < 600 řádků');
});

test('Issue #144 Frontend: kiosk renderParticipantCardHtml zobrazí 🎒 S sebou s XSS ochranou a vynechá prázdné', () => {
  const withBring = renderParticipantCardHtml({
    id: 1, seq_id: 5, first_name: 'Petr', last_name: 'Kiosek', ws_block1: 'Dílna',
    workshop_details: {
      ws_block1: { title: 'Dílna', label: 'Dílna – Lektor', time: '10:00', room: 'Sál', whatToBring: 'Notebook <script>x</script> & nabíječka' },
    },
  });
  assert.ok(withBring.includes('🎒 S sebou: Notebook &lt;script&gt;x&lt;/script&gt; &amp; nabíječka'));
  assert.equal(withBring.includes('<script>x</script>'), false);

  const withoutBring = renderParticipantCardHtml({
    id: 2, seq_id: 6, first_name: 'Anna', last_name: 'Bez', ws_block1: 'Dílna',
    workshop_details: { ws_block1: { title: 'Dílna', label: 'Dílna', whatToBring: '   ' } },
  });
  assert.equal(withoutBring.includes('🎒 S sebou:'), false);
});

test('Issue #144 Frontend: populateTableVariableSelects přidá ws_block1_co_s_sebou jen při povoleném ws_block1 (ADR-003)', () => {
  const prevDoc = globalThis.document;
  const prevAvail = adminState.availableColumns;
  const prevMeta = adminState.allMetaColumns;
  const selectEl = { innerHTML: '', value: 'stale' };
  globalThis.document = { querySelectorAll: (sel) => (sel === 'select[data-table-var-select="1"]' ? [selectEl] : []) };
  try {
    adminState.allMetaColumns = [{ key: 'first_name', label: 'Jméno', isCustom: false }, { key: 'ws_block1', label: 'Blok 1', isCustom: false }];
    adminState.availableColumns = ['first_name', 'ws_block1'];
    populateTableVariableSelects();
    assert.ok(selectEl.innerHTML.includes('value="ws_block1_co_s_sebou"'));
    assert.ok(selectEl.innerHTML.includes('Blok 1 – co si vzít s sebou ({{ws_block1_co_s_sebou}})'));

    adminState.availableColumns = ['first_name'];
    populateTableVariableSelects();
    assert.equal(selectEl.innerHTML.includes('ws_block1_co_s_sebou'), false);
  } finally {
    adminState.availableColumns = prevAvail;
    adminState.allMetaColumns = prevMeta;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }
});

test('#388 vizitka ukáže PLNO nebo poslední volná místa a rozbitou fotku skryje', () => {
  const card = (extra) => renderWorkshopCardHtml({ value: 'Dílna', briefDescription: 'Popis', ...extra }, { canChoose: true });
  assert.match(card({ full: true, left: 0 }), /<span class="ws-badge is-full">PLNO<\/span>/);
  assert.match(card({ full: false, left: 1 }), />zbývá 1 místo</);
  assert.match(card({ full: false, left: 5 }), />zbývá 5 míst</);
  for (const left of [6, null, undefined]) assert.doesNotMatch(card({ full: false, left }), /zbývá|PLNO/);
  assert.match(card({ lecturerPhotoUrl: '/api/public/catalog-attachments/3' }), /onerror="this\.remove\(\)"/);
});
