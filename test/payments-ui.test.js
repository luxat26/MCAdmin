import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (...p) => fs.readFileSync(path.join(process.cwd(), ...p), 'utf8').replace(/\r\n/g, '\n');

const MODULES = ['payments.js', 'payments-sections.js', 'payments-assign.js'];
const sources = Object.fromEntries(MODULES.map((m) => [m, read('public', 'js', 'admin', 'windows', m)]));
const adminHtml = read('public', 'admin.html');
const winCss = read('public', 'css', 'win98.css');

test('#190 záložka Platby: HTML, oprávnění a napojení', async (t) => {
  await t.test('tlačítko záložky existuje a je ve výchozím stavu skryté', () => {
    assert.match(adminHtml, /<button class="win-tab super-only" data-view="payments" id="tabPayments" style="display:none;">💰 Platby<\/button>/);
    assert.match(adminHtml, /<div id="view-payments" class="view-panel" style="display:\s*none;/);
  });

  await t.test('dialog přiřazení platby je v admin.html', () => {
    assert.match(adminHtml, /id="paymentAssignModalBackdrop"/);
  });

  await t.test('Pošta: tlačítka proměnných plateb (zaplaceno, doplatek, přeplatek, výpis k)', () => {
    for (const v of ['paid_amount', 'amount_due', 'overpayment', 'payments_as_of']) {
      assert.match(adminHtml, new RegExp(`onclick="insertEmailVariable\\('${v}'\\)"`), v);
    }
    assert.match(adminHtml, /💵 Zaplaceno/);
    assert.match(adminHtml, /➖ Doplatek/);
    assert.match(adminHtml, /➕ Přeplatek/);
    assert.match(adminHtml, /📅 Výpis k/);
  });

  await t.test('viditelnost záložky řídí příznak canPayments (superadmin nebo oprávnění)', () => {
    const auth = read('public', 'js', 'admin', 'windows', 'auth-session.js');
    assert.match(auth, /canPayments: isSuper \|\| !!perms\.canPayments/);
    assert.match(auth, /data-view="payments"[\s\S]{0,200}flags\.canPayments/);
  });

  await t.test('initTabs načte modul Platby', () => {
    const adminJs = read('public', 'js', 'admin.js');
    assert.match(adminJs, /if \(view === 'payments'\) loadPaymentsModule\(\);/);
  });
});

test('#190 moduly Platby: pravidla projektu', async (t) => {
  for (const [name, src] of Object.entries(sources)) {
    await t.test(`${name}: < 600 řádků a bez blokujících dialogů`, () => {
      assert.ok(src.split('\n').length < 600);
      assert.equal(/\bconfirm\s*\(/.test(src), false, 'confirm() je zakázán');
      assert.equal(/\balert\s*\(/.test(src), false, 'alert() je zakázán');
      assert.equal(/\bfetch\s*\(\s*['"`]\/api\/admin/.test(src), false, 'použij apiFetch()');
      assert.equal(src.includes('\uFFFD'), false);
    });
  }

  await t.test('používají escapeHtml, apiFetch a openModal', () => {
    assert.match(sources['payments.js'], /escapeHtml/);
    assert.match(sources['payments.js'], /apiFetch/);
    assert.match(sources['payments-assign.js'], /openModal\(MODAL_ID\)/);
    assert.match(sources['payments-assign.js'], /closeModal\(MODAL_ID\)/);
  });

  await t.test('sdílené jádro se importuje z /js/shared/payment-matching.js', () => {
    for (const name of ['payments.js', 'payments-sections.js', 'payments-assign.js']) {
      assert.match(sources[name], /from '\/js\/shared\/payment-matching\.js'/, name);
    }
  });

  await t.test('dvoukrokové vrácení importu místo confirm()', () => {
    assert.match(sources['payments-sections.js'], /Opravdu vrátit\?/);
  });

  await t.test('e-mail info: mailEligible a templateKeys v payments-sections.js', () => {
    assert.match(sources['payments-sections.js'], /mailEligible/);
    assert.match(sources['payments-sections.js'], /templateKeys/);
    assert.match(sources['payments-sections.js'], /Poslední e-mail/);
    assert.match(sources['payments-sections.js'], /pay-row-muted/);
  });

  await t.test('styl přeškrtnutých (již mailovaných) řádků v win98.css', () => {
    assert.match(winCss, /\.pay-row-muted td \{ color: #808080; \}/);
  });

  await t.test('#427 zbylé opravy plateb chrání před dvojklikem a zachovají ruční částku', () => {
    assert.match(sources['payments.js'], /paySaveDueBtn[\s\S]*?finally[\s\S]*?payRecheckBtn/);
    assert.match(sources['payments.js'], /payPreview button\[data-pay-action="apply"\]/);
    assert.match(sources['payments-sections.js'], /action === 'ignore'[\s\S]*?btn\.disabled = true/);
    assert.match(sources['payments-sections.js'], /canEmail[\s\S]*?showMail = canEmail/);
    assert.match(sources['payments-assign.js'], /ctx\.amounts\.has\(r\.id\)/);
    assert.match(sources['payments-assign.js'], /ctx\.formId !== 'all'/);
  });
});

test('#190 API: GET /js/shared/payment-matching.js vrací sdílený modul', async () => {
  const res = await fetch(`${BASE}/js/shared/payment-matching.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /javascript/);
  const served = await res.text();
  assert.equal(served, fs.readFileSync(path.join(process.cwd(), 'src', 'domain', 'payment-matching.js'), 'utf8'));
  assert.equal(/^\s*import\b/m.test(served), false, 'L0 browser modul nesmí obsahovat import');
});

test('#379 přepnutí ročníku s otevřenou záložkou hned zahodí náhled a načte nový přehled', async () => {
  const src = sources['payments.js'].replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const els = {};
  const el = (id) => (els[id] ||= { innerHTML: '', dataset: { ready: '1' }, value: '' });
  let isOpen = true;
  const calls = [];
  const adminState = { currentFormId: 1, payments: { overview: null, preview: null, file: null, decisions: {} } };
  const window = {};
  vm.runInNewContext(src, {
    window, adminState, Number, Date, JSON,
    document: { getElementById: el, querySelector: () => (isOpen ? {} : null), activeElement: null },
    escapeHtml: String, formatCzDate: String, formatCzk: String, formatDiff: String, showActionToast() {}, renderOverviewSections() {},
    apiFetch: (url) => new Promise((resolve) => { calls.push({ url, done: (asOf) => resolve({ ok: true, json: async () => ({ asOf }) }) }); }),
  });
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });

  const first = window.loadPaymentsModule();
  calls[0].done('A');
  await first;
  assert.equal(adminState.payments.overview.asOf, 'A');
  window.onPaymentsEditionChange();
  assert.equal(calls.length, 1, 'stejný ročník se znovu nenačítá');

  Object.assign(adminState.payments, { preview: { rows: [] }, file: { formId: 1 } });
  el('payPreview').innerHTML = 'náhled';
  adminState.currentFormId = 2;
  window.onPaymentsEditionChange();
  assert.equal(adminState.payments.preview, null);
  assert.equal(adminState.payments.file, null);
  assert.equal(adminState.payments.overview, null);
  assert.equal(el('payPreview').innerHTML, '');
  assert.match(calls[1].url, /formId=2$/);

  // Pomalejší odpověď předchozího ročníku nepřepíše nový.
  adminState.currentFormId = 3;
  window.onPaymentsEditionChange();
  calls[2].done('C');
  await settle();
  calls[1].done('B');
  await settle();
  assert.equal(adminState.payments.overview.asOf, 'C');

  isOpen = false;
  adminState.currentFormId = 1;
  window.onPaymentsEditionChange();
  assert.equal(calls.length, 3, 'zavřená záložka nic nenačítá');
  assert.match(read('public', 'js', 'admin', 'windows', 'forms-manager.js').match(/export function syncFormSelectors\(\) \{[\s\S]*?\n\}/)[0], /window\.onPaymentsEditionChange\?\.\(\)/);
});
