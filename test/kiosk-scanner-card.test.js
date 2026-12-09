import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState } from '../public/js/admin/core/index.js';

test('NFC Kiosek skener – výsledek skenu nabízí 🪪 Karta (náhled &preview=1), neznámá karta ne', async () => {
  const { executeKioskModeScan, openKioskCardPreview } = await import('../public/js/admin/windows/nfc-scanner.js');
  const card = { id: 'kioskScanResultCard', className: '', innerHTML: '' };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevView = adminState.kioskActiveView;
  const opened = [];
  let nextResult = null;
  try {
    globalThis.document = { getElementById: (id) => (id === 'kioskScanResultCard' ? card : null) };
    globalThis.window = { open: (...args) => opened.push(args), navigator: {} };
    globalThis.fetch = async () => new Response(JSON.stringify(nextResult), { status: 200, headers: { 'Content-Type': 'application/json' } });
    adminState.kioskActiveView = 'tshirt';

    nextResult = { status: 'already_done', fullName: 'Eva "Test"', nfcUid: 'MC-1"2', message: 'Už vydáno', paid: true };
    await executeKioskModeScan('MC-1"2');
    assert.match(card.innerHTML, /data-uid="MC-1&quot;2"[^>]*onclick="openKioskCardPreview\(this\.dataset\.uid\)"[^>]*>🪪 Karta<\/button>/);

    nextResult = { status: 'not_found', nfcUid: 'MC-NOPE', message: 'Nenalezeno' };
    await executeKioskModeScan('MC-NOPE');
    assert.doesNotMatch(card.innerHTML, /🪪 Karta/);

    openKioskCardPreview('MC-1"2');
    assert.deepEqual(opened[0].slice(0, 2), ['/kiosk?uid=MC-1%222&preview=1', 'mcKioskCardPreview']);
    openKioskCardPreview('  ');
    assert.equal(opened.length, 1);
  } finally {
    adminState.kioskActiveView = prevView;
    globalThis.fetch = prevFetch;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  }
});
