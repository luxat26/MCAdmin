// Runs the real public form page modules against the test server, on a temporary edition (#375).
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, getForm, getRegistration, kvGet, kvSet } from '../../src/db.js';
import { findCatalog } from '../../src/db/repos/catalogs.repo.js';
import { updateRow } from '../../src/db/repos/catalog-rows.repo.js';
import { saveFormRules } from '../../src/db/repos/form-rules.repo.js';
import { participantAccState, selectBed } from '../../public/js/participant/accommodation-picker.js';
import { initParticipantForm, onSubmitParticipantForm, setWizardStateForTest } from '../../public/js/participant.js';
import { createParticipantDocument } from './participant-mock-dom.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const realFetch = globalThis.fetch;
export const NO_BED = { accommodation: 'Ne', accommodation_house: 'Nepotřebuji ubytování', accommodation_bed: 'Bez ubytování' };

let ipCounter = 0;
const nextIp = () => `10.75.${Math.floor((ipCounter += 1) / 250)}.${ipCounter % 250}`;

let adminCookie = '';
export async function admin(method, url, body) {
  if (!adminCookie) {
    const res = await realFetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    assert.equal(res.status, 200);
    adminCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  }
  return realFetch(`${BASE}${url}`, {
    method, headers: { Cookie: adminCookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body && JSON.stringify(body),
  });
}

/** Runs `fn` with a temporary edition (optionally with a price list) and removes it with its registrations. */
export async function withEdition({ fieldsConfig = {}, rules = [], prices = null }, fn) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const formId = createForm({ slug: `cond-375-${stamp}`, title: `Podmínky ${stamp}`, fieldsConfig });
  const { slug } = getForm(formId);
  let counter = 0;
  // No simulated confirmations: the runner does not read the server's log while tests run, a full pipe would stop the server.
  const emailConfig = kvGet('email_config', {});
  kvSet('email_config', { ...emailConfig, autoConfirmEnabled: false });
  try {
    if (rules.length) tx(() => saveFormRules(formId, rules));
    if (prices) {
      const pricing = findCatalog('pricing', { formId });
      for (const row of db.prepare('SELECT id, data FROM catalog_rows WHERE catalog_id = ?').all(pricing.id)) {
        const amount = prices[JSON.parse(row.data).code];
        if (amount !== undefined) updateRow(pricing.id, row.id, { amount_czk: String(amount) }, 'Test', { formId });
      }
    }
    const email = () => `cond375.${(counter += 1)}.${stamp}@test.local`;
    const post = async (data) => {
      const res = await realFetch(`${BASE}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': nextIp() },
        body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Podmínka', email: email(), ...data }),
      });
      const body = await res.json();
      return { status: res.status, body, row: res.ok ? getRegistration(body.internalId) : null };
    };
    await fn({ formId, slug, email, post });
  } finally {
    kvSet('email_config', emailConfig);
    deleteForm(formId);
  }
}

/** Opens the real page modules over the real participant.html; requests go to the test server. `fill: false` leaves the page as loaded. */
export async function withPage({ slug, email }, fn, { parsePicker = false, fill = true, onForm = (meta) => meta } = {}) {
  const original = { document: globalThis.document, window: globalThis.window, raf: globalThis.requestAnimationFrame, acc: { ...participantAccState } };
  const document = createParticipantDocument({ parsePicker });
  const page = { document, posts: [], responses: [], form: document.getElementById('participantForm') };
  globalThis.document = document;
  globalThis.window = { location: { pathname: `/f/${slug}`, search: '' }, scrollTo() {}, addEventListener() {} };
  globalThis.requestAnimationFrame = () => {};
  globalThis.fetch = async (url, opts = {}) => {
    const res = await realFetch(`${BASE}${url}`, { ...opts, headers: { ...opts.headers, 'X-Forwarded-For': nextIp() } });
    let text = await res.text();
    if (/^\/api\/forms\/[^/]+\?/.test(url)) text = JSON.stringify(onForm(JSON.parse(text)));
    if (opts.method === 'POST') {
      page.posts.push(JSON.parse(opts.body));
      page.responses.push({ status: res.status, body: JSON.parse(text) });
    }
    return new Response(text, { status: res.status });
  };
  page.el = (key) => page.form.elements[key];
  page.item = (key) => document.querySelector(`[data-field-key="${key}"]`);
  page.hidden = (key) => page.item(key).classList.contains('lg-rule-hidden');
  page.summary = () => document.getElementById('regSummaryBox').textContent;
  page.price = () => page.el('total_price').value;
  page.answer = (key, value) => {
    const el = page.el(key);
    if (el.type === 'checkbox') el.checked = value === 'Ano';
    else el.value = value;
    el.dispatchEvent({ type: 'input', bubbles: true });
    el.dispatchEvent({ type: 'change', bubbles: true });
  };
  page.meals = () => document.querySelectorAll('input[data-meal-day]');
  page.checkedMeals = () => page.meals().filter((b) => b.checked).map((b) => `${b.dataset.mealDay} ${b.dataset.mealType}`);
  page.clickMeal = (day, type) => {
    const box = page.meals().find((b) => b.dataset.mealDay === day && b.dataset.mealType === type);
    assert.equal(box.disabled, false);
    box.checked = !box.checked;
    box.dispatchEvent({ type: 'change', bubbles: true });
  };
  page.fillBasics = () => {
    page.answer('first_name', 'Test');
    page.answer('last_name', 'Podmínka');
    page.answer('email', email());
    page.el('gdpr_consent').checked = true;
  };
  page.submit = async () => {
    const before = page.responses.length;
    await onSubmitParticipantForm({ preventDefault() {} });
    assert.equal(page.responses.length, before + 1, `not sent: ${document.querySelectorAll('.visible').map((e) => `${e.id} ${e.textContent}`)}`);
    const res = page.responses.at(-1);
    return { ...res, row: res.status === 200 ? getRegistration(res.body.internalId) : null, sent: page.posts.at(-1) };
  };
  try {
    Object.assign(participantAccState, { houses: [], selectedHouseId: null, selectedBed: null, status: 'loading', pricing: null, bedOffered: true, dayShiftMs: 0 });
    await initParticipantForm();
    if (fill) {
      page.fillBasics();
      selectBed(NO_BED.accommodation_house, NO_BED.accommodation_bed);
    }
    await fn(page);
  } finally {
    setWizardStateForTest({ steps: [], stepIndex: 0, meta: null });
    Object.assign(participantAccState, original.acc);
    globalThis.fetch = realFetch;
    for (const [key, value] of [['document', original.document], ['window', original.window], ['requestAnimationFrame', original.raf]]) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
}
