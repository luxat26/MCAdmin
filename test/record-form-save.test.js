import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderRecordField, recordInputError } from '../public/js/admin/windows/record-form-builder.js';
import { adminState, closeModal } from '../public/js/admin/core/index.js';
import { openRecordEditModal, openNewRegistrationModal, closeFormModal, saveRecordForm } from '../public/js/admin/windows/form-modal.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const COLUMNS = [
  { key: 'email', label: 'E-mail', type: 'email', group: 'personal' },
  { key: 'birth_date', label: 'Datum narození', type: 'date', group: 'personal' },
  { key: 'donation', label: 'Dar', type: 'number', group: 'finance' },
];

/** Minimal DOM: elements are created on first lookup, field panels follow the column group. */
function installDom() {
  const elements = new Map();
  const make = (id) => ({
    id, value: '', textContent: '', innerHTML: '', type: 'text', disabled: false, dataset: {}, style: {}, focused: false,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    insertAdjacentHTML() {}, setAttribute() {}, reset() {}, querySelector: () => null, querySelectorAll: () => [],
    focus() { this.focused = true; }, scrollIntoView() {},
    closest() { return { id: this.panel }; },
  });
  const shownTabs = [];
  globalThis.document = {
    body: make('body'),
    createElement: () => make('created'),
    querySelectorAll: () => [],
    querySelector: (sel) => {
      const id = /data-modaltab="([^"]+)"/.exec(sel)?.[1];
      if (id) shownTabs.push(id);
      return id ? Object.assign(make(`tab-${id}`), { dataset: { modaltab: id } }) : null;
    },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, make(id));
      return elements.get(id);
    },
  };
  const el = (id) => globalThis.document.getElementById(id);
  for (const c of COLUMNS) el(`m_${c.key}`).panel = c.group === 'finance' ? 'modal-sec-finance' : 'modal-sec-personal';
  return { el, shownTabs };
}

async function setup(t, respond) {
  const realFetch = globalThis.fetch;
  const requests = [];
  const { el, shownTabs } = installDom();
  globalThis.window = {};
  Object.assign(adminState, {
    currentUser: { permissions: { superadmin: true } }, currentFormId: 1, adminForms: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }],
    allMetaColumns: COLUMNS, availableColumns: COLUMNS.map((c) => c.key), fieldOptionsByForm: { 1: {}, 2: {} },
  });
  globalThis.fetch = async (url, opts = {}) => {
    if (!opts.method || opts.method === 'GET') return { ok: true, status: 200, json: async () => { const id = Number(/registrations\/(\d+)/.exec(url)?.[1]); return { id, seq_id: id, form_id: 2 }; } };
    requests.push({ method: opts.method, body: JSON.parse(opts.body) });
    return respond();
  };
  t.after(() => { globalThis.fetch = realFetch; delete globalThis.document; delete globalThis.window; });
  el('formModalBackdrop').style.display = 'none';
  return { el, shownTabs, requests };
}
const okResponse = () => ({ ok: true, status: 200, json: async () => ({ ok: true, id: 7, seq_id: 7 }) });

test('okno registrace nemá nativní validaci, číslo přijme desetiny', () => {
  assert.match(read('public/admin.html'), /<form id="recordEditForm"[^>]*\bnovalidate\b/);
  assert.match(read('public/css/win98.css'), /\.record-form-error \{\s*position: sticky;/, 'na telefonu je okno delší než displej');
  assert.match(renderRecordField(COLUMNS[2], '12.5'), /type="number" step="any" value="12\.5"/);
  assert.equal(renderRecordField(COLUMNS[0], 'x').includes('step='), false);
});

test('nečitelný text v čísle a datu je chyba, prázdné a platné pole ne', () => {
  assert.equal(recordInputError({ type: 'number', value: '', validity: { badInput: true } }), 'Zadejte platné číslo.');
  assert.equal(recordInputError({ type: 'date', value: '', validity: { badInput: true } }), 'Neplatné datum.');
  assert.equal(recordInputError({ type: 'number', value: '', validity: { badInput: false } }), null);
  assert.equal(recordInputError({ type: 'select-one', value: '' }), null);
});

for (const [mode, open] of [['úprava', () => openRecordEditModal(7, 'modal-sec-notes-mail')], ['nová registrace', openNewRegistrationModal]]) {
  test(`${mode}: nečitelné číslo se neodešle jako prázdné, chyba jmenuje pole a otevře jeho záložku`, async (t) => {
    const { el, shownTabs, requests } = await setup(t, okResponse);
    el('m_donation').value = '100';
    await open();
    Object.assign(el('m_donation'), { type: 'number', value: '', validity: { badInput: true } });
    await saveRecordForm();
    assert.equal(requests.length, 0);
    assert.equal(el('recordFormError').textContent, 'Dar: Zadejte platné číslo.');
    assert.equal(shownTabs.at(-1), 'modal-sec-finance');
    assert.equal(el('m_donation').focused, true);

    Object.assign(el('m_donation'), { value: '12.5', validity: { badInput: false } });
    await saveRecordForm();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.data.donation, '12.5');
    assert.equal(el('recordFormError').textContent, '');
  });

  test(`${mode}: chyby serveru zůstanou v okně s názvy polí a otevře se záložka prvního z nich`, async (t) => {
    const { el, shownTabs } = await setup(t, () => ({
      ok: false, status: 400, json: async () => ({ error: 'Neplatná data', errors: { donation: 'Zadejte platné číslo.', email: 'Neplatný e-mail.' } }),
    }));
    await open();
    await saveRecordForm();
    assert.equal(el('recordFormError').textContent, 'Dar: Zadejte platné číslo.\nE-mail: Neplatný e-mail.');
    assert.equal(shownTabs.at(-1), 'modal-sec-personal');
    assert.equal(el('m_email').focused, true);
    assert.equal(el('saveRecordBtn').disabled, false);

    await open();
    assert.equal(el('recordFormError').textContent, '', 'nové otevření okna starou chybu smaže');
  });
}

test('odpověď bez JSON (např. 502 při nasazení) skončí srozumitelnou chybou v okně', async (t) => {
  const { el } = await setup(t, () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } }));
  await openRecordEditModal(7);
  await saveRecordForm();
  assert.equal(el('recordFormError').textContent, 'Chyba při ukládání (502).');
});

test('nová registrace patří do ročníku, pro který se okno otevřelo, i po přepnutí ročníku', async (t) => {
  let respond = () => ({ ok: false, status: 400, json: async () => ({ errors: { donation: 'Zadejte platné číslo.' } }) });
  const { el, requests } = await setup(t, () => respond());
  // Otázku „Dar“ ročník 1 nepoužívá: bez správného ročníku by se v chybě ukázal její klíč.
  adminState.fieldOptionsByForm = { 1: { donation: { hidden: true } }, 2: {} };
  adminState.currentFormId = 2;
  await openNewRegistrationModal();
  adminState.currentFormId = 1;
  await saveRecordForm();
  assert.equal(requests[0].body.formId, 2);
  assert.equal(el('recordFormError').textContent, 'Dar: Zadejte platné číslo.');
  respond = okResponse;
  await saveRecordForm();
  assert.equal(requests[1].body.formId, 2);
  assert.equal(el('formModalBackdrop').style.display, 'none');
});

/** Starts saving record 7 and returns the function that finishes the request. */
async function startSave(t) {
  const pending = [];
  const ctx = await setup(t, () => new Promise((resolve) => { pending.push(resolve); }));
  await openRecordEditModal(7);
  const saving = saveRecordForm();
  return { ...ctx, pending, finish: async (res) => { pending[0](res); await saving; } };
}
const toastHtml = (el) => el('winActionToast').innerHTML;
const fieldFailure = { ok: false, status: 400, json: async () => ({ errors: { email: 'Neplatný e-mail.' } }) };

for (const [how, close] of [['křížkem', closeFormModal], ['tlačítkem Zpět', () => closeModal('formModalBackdrop')]]) {
  test(`okno zavřené ${how} během ukládání: chyba se ukáže jako hláška s číslem registrace`, async (t) => {
    const { el, finish } = await startSave(t);
    close();
    await finish(fieldFailure);
    assert.match(toastHtml(el), /Registrace #7 neuložena – E-mail: Neplatný e-mail\./);
    assert.equal(el('recordFormError').textContent, '');
    assert.equal(el('m_email').focused, false);
  });
}

test('chyba dřívějšího ukládání nezasáhne okno jiné registrace', async (t) => {
  const { el, shownTabs, pending, finish } = await startSave(t);
  closeFormModal();
  await openRecordEditModal(8, 'modal-sec-finance');
  const savingB = saveRecordForm();
  await finish(fieldFailure);
  assert.match(toastHtml(el), /Registrace #7 neuložena/);
  assert.equal(el('recordFormError').textContent, '');
  assert.equal(el('m_email').focused, false);
  assert.equal(shownTabs.at(-1), 'modal-sec-finance');
  assert.equal(el('saveRecordBtn').disabled, true, 'probíhající uložení druhé registrace dál blokuje tlačítko');
  pending[1](okResponse());
  await savingB;
  assert.equal(el('formModalBackdrop').style.display, 'none');
});

test('výpadek spojení po zavření okna skončí hláškou, ne chybou v dalším okně', async (t) => {
  const { el, finish } = await startSave(t);
  closeFormModal();
  await openRecordEditModal(8);
  await finish({ ok: true, status: 200, json: async () => { throw new Error('network'); } });
  assert.match(toastHtml(el), /Registrace #7 neuložena – Chyba při ukládání: network/);
  assert.equal(el('recordFormError').textContent, '');
});

test('pozdní úspěch dřívějšího ukládání nezavře okno jiné registrace, tabulka se obnoví', async (t) => {
  const { el, finish } = await startSave(t);
  let reloads = 0;
  globalThis.window.loadRegistrations = async () => { reloads += 1; };
  closeFormModal();
  await openRecordEditModal(8);
  await finish(okResponse());
  assert.equal(el('formModalBackdrop').style.display, 'flex');
  assert.equal(el('editRecordId').value, 8);
  assert.match(toastHtml(el), /Registrace #7 uložena/);
  assert.equal(reloads, 1);
});
