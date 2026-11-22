import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState } from '../public/js/admin/core/state.js';
import { updateLiveMailRecipientTargets, triggerLiveMailBulkSend } from '../public/js/admin/windows/live-mail.js';

test('Pošta Live: režim Vyfiltrovaní bere aktuálně zobrazené řádky (currentRegistrations), Celá databáze bere grandTotal', async () => {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevSetTimeout = globalThis.setTimeout;
  const prevRegs = adminState.currentRegistrations;
  const prevLastTotal = adminState.lastTotalMatchedRows;
  const prevGrandTotal = adminState.grandTotalRows;
  const prevFormId = adminState.currentFormId;
  const prevSelected = adminState.selectedRegistrationIds;

  const elements = new Map();
  const makeEl = (id, props = {}) => {
    const el = { id, textContent: '', value: '', checked: false, disabled: false, style: {}, ...props };
    elements.set(id, el);
    return el;
  };
  makeEl('liveMailTargetSelectedCount');
  makeEl('liveMailTargetFilteredCount');
  makeEl('liveMailTargetAllCount');
  makeEl('liveMailSendBulkBtn');
  makeEl('liveMailSendCountBadge');
  makeEl('liveMailNfcSummaryHint');
  makeEl('liveMailSkippedCountHint');
  makeEl('liveMailSubjectInput', { value: 'Test předmět' });
  makeEl('liveMailBodyInput', { value: 'Test tělo' });
  makeEl('liveMailTemplateSelect', { value: '' });
  makeEl('liveMailSkipAlreadySent', { checked: false });
  makeEl('searchInput', { value: '' });

  let activeMode = 'filtered';
  const fetchCalls = [];

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => ({
      tagName: tag,
      style: {},
      className: '',
      textContent: '',
      classList: { add: () => {}, remove: () => {} },
      remove: () => {},
    }),
    body: { appendChild: () => {} },
    querySelector: (sel) => {
      if (sel === 'input[name="liveMailTargetMode"]:checked') return { value: activeMode };
      return null;
    },
    querySelectorAll: () => [],
  };
  globalThis.window = { loadRegistrations: () => {} };
  globalThis.setTimeout = () => 0;
  globalThis.fetch = async (url, opts = {}) => {
    fetchCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).startsWith('/api/admin/registrations?pageSize=10000')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rows: Array.from({ length: 120 }, (_, i) => ({ id: i + 1 })),
        }),
      };
    }
    if (String(url).startsWith('/api/admin/live-mail/send-bulk')) {
      const parsed = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ sent: parsed.recipientIds.length, total: parsed.recipientIds.length, skipped: 0 }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ campaigns: [] }) };
  };

  try {
    const visible25 = Array.from({ length: 25 }, (_, i) => ({ id: 100 + i, has_nfc: i < 5 }));
    adminState.currentRegistrations = visible25;
    adminState.lastTotalMatchedRows = 120;
    adminState.grandTotalRows = 120;
    adminState.currentFormId = 1;
    adminState.selectedRegistrationIds = new Set();

    // 1) Režim "filtered" bez aktivního filtru při 25 řádcích na stránce a 120 v DB
    activeMode = 'filtered';
    updateLiveMailRecipientTargets();
    assert.equal(elements.get('liveMailTargetFilteredCount').textContent, '25');
    assert.equal(elements.get('liveMailTargetAllCount').textContent, '120');
    assert.equal(elements.get('liveMailSendCountBadge').textContent, '25');
    assert.ok(elements.get('liveMailSendBulkBtn').textContent.includes('(25)'));
    assert.equal(elements.get('liveMailNfcSummaryHint').textContent, '(z toho s NFC: 5)');

    await triggerLiveMailBulkSend();
    const bulkCallFiltered = fetchCalls.find((c) => c.url.startsWith('/api/admin/live-mail/send-bulk'));
    assert.ok(bulkCallFiltered);
    assert.equal(bulkCallFiltered.body.recipientIds.length, 25);
    assert.deepEqual(bulkCallFiltered.body.recipientIds, visible25.map((r) => r.id));
    assert.equal(
      fetchCalls.some((c) => c.url.startsWith('/api/admin/registrations?pageSize=10000')),
      false,
      'Režim filtered nesmí stahovat celou databázi přes pageSize=10000'
    );

    // 2) Režim "all" (Celá databáze) musí cílit na grandTotal (120) a dotáhnout všechny z DB
    fetchCalls.length = 0;
    activeMode = 'all';
    updateLiveMailRecipientTargets();
    assert.equal(elements.get('liveMailSendCountBadge').textContent, '120');
    assert.ok(elements.get('liveMailSendBulkBtn').textContent.includes('(120)'));

    await triggerLiveMailBulkSend();
    assert.equal(
      fetchCalls.some((c) => c.url.startsWith('/api/admin/registrations?pageSize=10000')),
      true,
      'Režim all musí stáhnout všechny registrace z aktivní databáze'
    );
    const bulkCallAll = fetchCalls.find((c) => c.url.startsWith('/api/admin/live-mail/send-bulk'));
    assert.equal(bulkCallAll.body.recipientIds.length, 120);
  } finally {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
    globalThis.setTimeout = prevSetTimeout;
    adminState.currentRegistrations = prevRegs;
    adminState.lastTotalMatchedRows = prevLastTotal;
    adminState.grandTotalRows = prevGrandTotal;
    adminState.currentFormId = prevFormId;
    adminState.selectedRegistrationIds = prevSelected;
  }
});
