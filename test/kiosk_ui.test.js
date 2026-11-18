import test from 'node:test';
import assert from 'node:assert/strict';
import {
  kioskState,
  renderParticipantCardHtml,
  initKioskTerminal,
  resetKioskToWelcome,
  stopKioskCountdown
} from '../public/js/kiosk.js';

test('NFC Kiosek UI – renderParticipantCardHtml vynechává prázdné workshopy a ?uid= přímý pass přeskakuje 25s odpočet', async () => {
  const oneWorkshopHtml = renderParticipantCardHtml({
    id: 1,
    seq_id: 12,
    first_name: 'Jan',
    last_name: 'Workshopový',
    ws_block1: 'Síla biblického příběhu - Jana Polehna',
    ws_block2: '',
    ws_block3: '   '
  });
  assert.ok(oneWorkshopHtml.includes('Síla biblického příběhu - Jana Polehna'));
  assert.equal(oneWorkshopHtml.includes('— Nevybráno —'), false);
  assert.equal(oneWorkshopHtml.includes('Blok 2'), false);
  assert.equal(oneWorkshopHtml.includes('Blok 3'), false);

  const zeroWorkshopsHtml = renderParticipantCardHtml({
    id: 2,
    seq_id: 13,
    first_name: 'Petr',
    last_name: 'BezWorkshopu'
  });
  assert.equal(zeroWorkshopsHtml.includes('— Nevybráno —'), false);
  assert.equal(zeroWorkshopsHtml.includes('lg-ws-row-active'), false);
  assert.equal(zeroWorkshopsHtml.includes('Časový blok'), false);
  assert.ok(zeroWorkshopsHtml.includes('Zatím nemáte zvolený žádný workshop.'));

  const domMap = new Map();
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    style: { display: 'none' },
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; }
  });
  [
    'kioskThemeToggleBtn', 'kioskExampleOriginUrl', 'kioskWebNfcSection',
    'kioskErrorBox', 'kioskWelcomeView', 'kioskCardContent', 'kioskCardView',
    'kioskTopStatusBar', 'kioskTitleResetBtn', 'kioskCountdownContainer',
    'kioskCountdownSeconds', 'kioskCountdownLabel', 'kioskCountdownBar',
    'kioskPauseCountdownBtn'
  ].forEach((id) => domMap.set(id, makeEl(id)));

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;

  try {
    globalThis.document = {
      documentElement: makeEl('html'),
      getElementById: (id) => domMap.get(id) || null
    };
    globalThis.window = {
      location: { origin: 'http://127.0.0.1:3000', search: '?uid=MC-DIRECT01' },
      history: { replaceState() {} },
      addEventListener() {},
      removeEventListener() {}
    };
    globalThis.fetch = async () => new Response(JSON.stringify({
      ok: true,
      card: { id: 99, seq_id: 99, first_name: 'Mobilní', last_name: 'Pass', is_checked_in: true }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    initKioskTerminal();
    assert.equal(kioskState.isDirectPassMode, true);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(kioskState.isDirectPassMode, true);
    assert.equal(kioskState.countdownTimer, null);
    assert.equal(domMap.get('kioskTopStatusBar').style.display, 'none');
    assert.equal(domMap.get('kioskTitleResetBtn').style.display, 'none');
    assert.equal(domMap.get('kioskCardContent').innerHTML.includes('kioskCardBottomCloseBtn'), false);

    resetKioskToWelcome();
    assert.equal(kioskState.isDirectPassMode, false);
  } finally {
    stopKioskCountdown();
    kioskState.isDirectPassMode = false;
    kioskState.currentCard = null;
    kioskState.currentUid = '';
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  }
});
