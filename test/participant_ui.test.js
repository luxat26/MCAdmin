import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  participantAccState,
  selectHouse,
  selectBed,
  clearSelectedBed,
  renderAccommodationPicker,
  updateLivePriceTally
} from '../public/js/participant/accommodation-picker.js';
import {
  formatIsoToCzechDate,
  parseFlexibleDateToIso
} from '../public/js/participant/liquid-controls.js';
import {
  initParticipantForm,
  isStepComplete,
  changeWizardStep,
  jumpToWizardStep,
  onSubmitParticipantForm,
  getWizardState,
  setWizardStateForTest
} from '../public/js/participant.js';
import * as wizardUi from '../public/js/participant/wizard-ui.js';

describe('Issue #38: Participant Accommodation Picker & Live Price Tally (accommodation-picker.js)', () => {
  let domMap;

  beforeEach(() => {
    domMap = new Map();
    const makeEl = (id) => {
      const el = {
        id,
        value: '',
        checked: false,
        textContent: '',
        innerHTML: '',
        classList: {
          classes: new Set(),
          add(c) { this.classes.add(c); },
          remove(c) { this.classes.delete(c); },
          contains(c) { return this.classes.has(c); }
        },
        elements: {
          ticket_type: { value: 'Standard' },
          tshirt_wanted: { value: 'Ne' },
          team_role: { value: '' },
          hall_donation: { value: '0 Kč' },
          total_price: { value: '' }
        }
      };
      domMap.set(id, el);
      return el;
    };

    [
      'accommodationPickerRoot',
      'livePriceBreakdownRoot',
      'participantForm',
      'f_accommodation_house',
      'f_accommodation_bed',
      'f_accommodation',
      'err-accommodation_bed',
      'errorBanner'
    ].forEach(makeEl);

    globalThis.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelector: () => null
    };

    participantAccState.houses = [
      {
        id: 'rada',
        name: 'Hotel <script>alert(1)</script> Rada',
        shortName: 'Hotel <script>alert(1)</script> Rada',
        subtitle: 'Komfortní pokoje',
        priceCzk: 600,
        priceEur: 25,
        freeBeds: 1,
        rooms: [
          {
            name: 'Pokoj 101',
            badge: 'Ženy',
            badgeColor: '#e53935',
            priceCzk: 600,
            priceEur: 25,
            freeCount: 1,
            bedsCount: 2,
            beds: [
              { bedIndex: 1, bedLabel: 'Pokoj 101 / Lůžko 1', isOccupied: true, occupant: '<img src=x onerror=alert(1)>', gender: 'Žena' },
              { bedIndex: 2, bedLabel: 'Pokoj 101 / Lůžko 2', isOccupied: false }
            ]
          }
        ]
      },
      {
        id: 'nepotrebuji',
        name: 'Nepotřebuji ubytování',
        shortName: 'Bez ubytování',
        subtitle: 'Vlastní nocleh',
        priceCzk: 0,
        priceEur: 0,
        unlimited: true
      }
    ];
    participantAccState.selectedHouseId = 'rada';
    participantAccState.selectedBed = null;
  });

  afterEach(() => {
    participantAccState.houses = [];
    participantAccState.selectedHouseId = null;
    participantAccState.selectedBed = null;
    delete globalThis.document;
  });

  it('renders accommodation picker with escapeHtml XSS protection and semantic CSS classes', () => {
    renderAccommodationPicker();
    const html = domMap.get('accommodationPickerRoot').innerHTML;

    assert.ok(html.includes('acc-house-tile active'));
    assert.ok(html.includes('acc-room-card card-female'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(!html.includes('<img src=x'));
  });

  it('selects bed, clears validation error, updates live price tally, and clears selection', () => {
    const errEl = domMap.get('err-accommodation_bed');
    const bedInput = domMap.get('f_accommodation_bed');
    errEl.textContent = 'Vyberte lůžko';
    errEl.classList.add('visible');
    bedInput.classList.add('has-error');

    const form = domMap.get('participantForm');
    form.elements.tshirt_wanted.value = 'Ano';
    form.elements.hall_donation.value = '200 Kč';
    participantAccState.houses[0].name = 'Hotel Rada';

    selectBed('Hotel Rada', 'Pokoj 101 / Lůžko 2', 600, 25, 'Pokoj 101');

    assert.equal(domMap.get('f_accommodation_house').value, 'Hotel Rada');
    assert.equal(bedInput.value, 'Pokoj 101 / Lůžko 2');
    assert.equal(domMap.get('f_accommodation').checked, true);
    assert.equal(errEl.textContent, '');
    assert.equal(errEl.classList.contains('visible'), false);
    assert.equal(bedInput.classList.contains('has-error'), false);

    // 1100 (Standard) + 600 (acc) + 350 (tshirt) + 200 (hall) = 2250 Kč
    assert.equal(form.elements.total_price.value, '2250');
    const priceHtml = domMap.get('livePriceBreakdownRoot').innerHTML;
    assert.ok(priceHtml.includes('lg-price-card'));
    assert.ok(priceHtml.includes('2250 Kč'));

    selectHouse('nepotrebuji');
    assert.equal(participantAccState.selectedHouseId, 'nepotrebuji');
    assert.ok(domMap.get('accommodationPickerRoot').innerHTML.includes('card-unlimited'));

    clearSelectedBed();
    assert.equal(participantAccState.selectedBed, null);
    assert.equal(domMap.get('f_accommodation_house').value, '');
    assert.equal(domMap.get('f_accommodation_bed').value, '');
    assert.equal(domMap.get('f_accommodation').checked, false);
    // 1100 + 0 + 350 + 200 = 1650 Kč
    assert.equal(form.elements.total_price.value, '1650');
  });

  it('escapes ticketType and teamRole in updateLivePriceTally', () => {
    const form = domMap.get('participantForm');
    form.elements.ticket_type.value = '<script>xss</script>';
    form.elements.team_role.value = 'Vedoucí <b>team</b> (-50%)';
    updateLivePriceTally();

    const priceHtml = domMap.get('livePriceBreakdownRoot').innerHTML;
    assert.ok(priceHtml.includes('&lt;script&gt;xss&lt;/script&gt;'));
    assert.ok(priceHtml.includes('Vedoucí &lt;b&gt;team&lt;/b&gt;'));
    assert.ok(!priceHtml.includes('<script>xss</script>'));
    assert.equal(form.elements.total_price.value, '550');
  });
});

describe('Non-linear wizard phase jumping & submit validation (public/js/participant.js)', () => {
  let domMap;
  let originalFetch;

  const makeClassList = () => ({
    classes: new Set(),
    add(c) { this.classes.add(c); },
    remove(c) { this.classes.delete(c); },
    contains(c) { return this.classes.has(c); }
  });

  const makeEl = (id) => ({
    id,
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    className: '',
    style: { display: '', visibility: '' },
    classList: makeClassList(),
    elements: {}
  });

  beforeEach(() => {
    domMap = new Map();
    [
      'stepsProgressBar', 'prevStepBtn', 'nextStepBtn', 'submitBtnSteps', 'submitBtnSingle',
      'stepCounterLabel', 'errorBanner', 'participantForm', 'f_accommodation_bed',
      'f_accommodation_house', 'f_accommodation', 'err-accommodation_bed',
      'f_first_name', 'err-first_name', 'gdpr_consent', 'err-gdpr_consent'
    ].forEach((id) => domMap.set(id, makeEl(id)));

    const form = domMap.get('participantForm');
    form.elements = {
      first_name: domMap.get('f_first_name'),
      accommodation_house: domMap.get('f_accommodation_house'),
      accommodation_bed: domMap.get('f_accommodation_bed'),
      accommodation: domMap.get('f_accommodation'),
      gdpr_consent: domMap.get('gdpr_consent')
    };

    globalThis.document = {
      getElementById: (id) => domMap.get(id) || null,
      querySelectorAll: () => []
    };
    globalThis.window = { scrollTo() {} };
    originalFetch = globalThis.fetch;

    setWizardStateForTest({
      stepIndex: 0,
      meta: { id: 1, slug: 'hlavni-2026', layout_mode: 'steps', fields: [{ key: 'first_name', type: 'text', required: true }] },
      steps: [
        { id: 'sec-personal', title: 'Osobní údaje', element: makeEl('sec0'), fields: [{ key: 'first_name', type: 'text', required: true }] },
        { id: 'sec-accommodation', title: 'Ubytování', element: makeEl('sec1'), fields: [], isAccommodation: true },
        { id: 'consent', title: 'Dokončení', element: makeEl('sec2'), fields: [{ key: 'gdpr_consent', type: 'bool', required: true }] }
      ]
    });
  });

  afterEach(() => {
    setWizardStateForTest({ steps: [], stepIndex: 0, meta: null });
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    delete globalThis.window;
  });

  it('allows jumping straight to Accommodation before Personal info and moving forward/back freely', () => {
    // Step 0 has empty required first_name, yet jumping to step 1 (Accommodation) must succeed
    jumpToWizardStep(1);
    assert.equal(getWizardState().currentStepIndex, 1);
    assert.equal(domMap.get('stepCounterLabel').textContent, 'Krok 2 z 3');
    assert.equal(domMap.get('err-first_name').textContent, '');

    // Fill bed in step 1, then advance via changeWizardStep(1) to step 2 without filling step 0
    domMap.get('f_accommodation_bed').value = 'Pokoj 01 / Lůžko 1';
    changeWizardStep(1);
    assert.equal(getWizardState().currentStepIndex, 2);

    // Step 0 is incomplete, step 1 (Accommodation) shows completed checkmark in progress bar
    assert.equal(isStepComplete(0), false);
    assert.equal(isStepComplete(1), true);
    const barHtml = domMap.get('stepsProgressBar').innerHTML;
    assert.match(barHtml, /step-indicator completed[\s\S]*Ubytování/);
    assert.doesNotMatch(barHtml, /step-indicator completed[\s\S]*Osobní údaje/);
    assert.doesNotMatch(barHtml, /\b1\.\s*Osobní údaje/);
    assert.doesNotMatch(barHtml, /\b2\.\s*Ubytování/);
  });

  it('validates all phases on submit and jumps back to the first incomplete phase without calling fetch', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => { fetchCalled = true; return new Response('{}', { status: 200 }); };

    // Jump to final step with step 1 completed, but step 0 missing required first_name
    domMap.get('f_accommodation_bed').value = 'Pokoj 01 / Lůžko 1';
    domMap.get('gdpr_consent').checked = true;
    jumpToWizardStep(2);
    assert.equal(getWizardState().currentStepIndex, 2);

    await onSubmitParticipantForm({ preventDefault() {} });

    assert.equal(fetchCalled, false);
    assert.equal(getWizardState().currentStepIndex, 0);
    assert.equal(domMap.get('err-first_name').textContent, 'Toto pole je povinné.');
    assert.match(domMap.get('errorBanner').textContent, /doplňte povinná pole/i);
  });
});

describe('Public form rendering: internal hidden fields & concise step titles (public/js/participant.js)', () => {
  let domMap;
  let originalFetch;

  const makeClassList = () => ({
    classes: new Set(),
    add(c) { this.classes.add(c); },
    remove(c) { this.classes.delete(c); },
    toggle(c, force) {
      if (force === undefined) {
        if (this.classes.has(c)) this.classes.delete(c);
        else this.classes.add(c);
      } else if (force) {
        this.classes.add(c);
      } else {
        this.classes.delete(c);
      }
    },
    contains(c) { return this.classes.has(c); }
  });

  const makeEl = (id) => ({
    id,
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    className: '',
    dataset: {},
    style: { display: '', visibility: '' },
    children: [],
    classList: makeClassList(),
    elements: {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    querySelector() { return null; },
    appendChild(child) {
      this.children.push(child);
      this.innerHTML += child.innerHTML || '';
    }
  });

  beforeEach(() => {
    domMap = new Map();
    [
      'loadingCard', 'closedCard', 'closedTitle', 'closedText', 'activeFormView',
      'eventTitle', 'eventDesc', 'participantThemeToggleBtn', 'sectionsContainer',
      'extraConsentsContainer', 'consentSection', 'participantForm', 'stepsProgressBar',
      'singlePageFooter', 'stepsFooter', 'prevStepBtn', 'nextStepBtn', 'submitBtnSteps',
      'stepCounterLabel', 'accommodationPickerRoot', 'livePriceBreakdownRoot',
      'f_accommodation_house', 'f_accommodation_bed', 'f_accommodation', 'err-accommodation_bed'
    ].forEach((id) => domMap.set(id, makeEl(id)));

    globalThis.document = {
      documentElement: makeEl('html'),
      getElementById: (id) => domMap.get(id) || null,
      createElement: () => makeEl('section'),
      querySelectorAll: () => []
    };
    globalThis.window = {
      location: { pathname: '/f/hlavni-2026', search: '' },
      scrollTo() {}
    };
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    setWizardStateForTest({ steps: [], stepIndex: 0, meta: null });
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    delete globalThis.window;
  });

  it('omits internal fields from visible #sectionsContainer inputs while keeping hidden #f_total_price and concise step titles', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/rooms')) {
        return new Response(JSON.stringify({ houses: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: 1,
        slug: 'hlavni-2026',
        title: 'Mission Camp 2026',
        description: '',
        is_active: true,
        layout_mode: 'steps',
        fields: [
          { key: 'first_name', label: 'Jméno', type: 'text', group: 'personal', required: true },
          { key: 'accommodation_bed', label: 'Lůžko', type: 'text', group: 'accommodation', required: false },
          { key: 'diet', label: 'Strava', type: 'text', group: 'catering', required: false },
          { key: 'ws_block1', label: 'Blok 1', type: 'text', group: 'workshops', required: false },
          { key: 'ticket_type', label: 'Vstupné', type: 'select', options: ['Standard'], group: 'finance', required: true },
          { key: 'total_price', label: 'Celková cena', type: 'text', group: 'finance', required: false },
          { key: 'payment_status', label: 'Stav platby', type: 'select', options: ['Nezaplaceno'], group: 'finance', required: false },
          { key: 'variable_symbol', label: 'Variabilní symbol', type: 'text', group: 'finance', required: false },
          { key: 'referral', label: 'Jak ses dozvěděl', type: 'text', group: 'other', required: false }
        ]
      }), { status: 200 });
    };

    await initParticipantForm();

    const sectionsHtml = domMap.get('sectionsContainer').innerHTML;
    assert.match(sectionsHtml, /<input type="hidden" id="f_total_price" name="total_price" value="">/);
    assert.doesNotMatch(sectionsHtml, /data-field-key="total_price"/);
    assert.doesNotMatch(sectionsHtml, /id="f_payment_status"/);
    assert.doesNotMatch(sectionsHtml, /id="f_variable_symbol"/);
    assert.doesNotMatch(sectionsHtml, /id="f_referral"/);

    assert.equal(getWizardState().stepCount, 6);

    const barHtml = domMap.get('stepsProgressBar').innerHTML;
    for (const title of ['Osobní údaje', 'Ubytování', 'Strava', 'Workshopy', 'Platba &amp; tričko', 'Dokončení']) {
      assert.ok(barHtml.includes(title), `Chybí název kroku "${title}" v #stepsProgressBar`);
    }
    assert.doesNotMatch(barHtml, /\b\d+\.\s*(Osobní údaje|Ubytování|Strava|Workshopy|Platba)/);
    assert.doesNotMatch(sectionsHtml, /<h2 class="section-title">\s*\d+\./);
  });
});

describe('Liquid Glass native-chrome replacement (liquid-controls.js, participant.css, kiosk.css)', () => {
  it('parses and formats Czech and ISO dates accurately and rejects impossible calendar dates', () => {
    assert.equal(formatIsoToCzechDate('2004-04-09'), '09. 04. 2004');
    assert.equal(formatIsoToCzechDate(''), '');
    assert.equal(parseFlexibleDateToIso('9. 4. 2004'), '2004-04-09');
    assert.equal(parseFlexibleDateToIso('15.11.1999'), '1999-11-15');
    assert.equal(parseFlexibleDateToIso('2026-06-03'), '2026-06-03');
    assert.equal(parseFlexibleDateToIso('31. 02. 2026'), '');
    assert.equal(parseFlexibleDateToIso('neplatné'), '');
  });

  it('styles Liquid Glass scrollbars, custom select/date popovers, custom checkboxes, autofill and color-scheme in public CSS', () => {
    const participantCss = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'participant.css'), 'utf8');
    const kioskCss = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'kiosk.css'), 'utf8');

    for (const token of [
      'color-scheme: light;',
      'color-scheme: dark;',
      '::-webkit-scrollbar',
      '::-webkit-scrollbar-thumb',
      'scrollbar-width: thin;',
      ':-webkit-autofill',
      'appearance: none;',
      '.lg-select-trigger',
      '.lg-popover',
      '.lg-select-list',
      '.lg-select-option',
      '.lg-calendar-popover',
      '.lg-cal-year-grid'
    ]) {
      assert.ok(participantCss.includes(token), `participant.css postrádá "${token}"`);
    }

    for (const token of [
      'color-scheme: light;',
      'color-scheme: dark;',
      '::-webkit-scrollbar',
      '::-webkit-scrollbar-thumb',
      'scrollbar-width: thin;',
      ':-webkit-autofill'
    ]) {
      assert.ok(kioskCss.includes(token), `kiosk.css postrádá "${token}"`);
    }
  });

  it('lets long select values truncate instead of stretching the two-column field grid out of the card', () => {
    const participantCss = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'participant.css'), 'utf8');
    assert.match(participantCss, /\.fields-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(participantCss, /\.field-item\s*\{[^}]*min-width:\s*0/);
  });
});

describe('Issue #133 Blok 3: wizard-ui.js exports & < 500 line cap', () => {
  it('exports all UI helpers from wizard-ui.js without admin imports and keeps participant.js + wizard-ui.js under 500 lines', () => {
    const expectedExports = [
      'escapeHtml', 'applyParticipantTheme', 'toggleParticipantTheme', 'getSavedTheme',
      'getSlugFromLocation', 'renderFieldControl', 'renderWizardStepView', 'applyWizardLayoutMode',
      'clearAllErrors', 'clearSingleFieldError', 'setFieldError', 'showErrorBanner',
      'hideErrorBanner', 'renderSuccessConfirmation'
    ];
    for (const name of expectedExports) {
      assert.equal(typeof wizardUi[name], 'function', `wizard-ui.js musí exportovat ${name}`);
    }

    for (const rel of ['public/js/participant.js', 'public/js/participant/wizard-ui.js']) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      const lines = src.split(/\r?\n/).length;
      assert.ok(lines < 500, `${rel} má ${lines} řádků (limit < 500)`);
      assert.doesNotMatch(src, /js\/admin\//, `${rel} nesmí importovat z public/js/admin/`);
      assert.doesNotMatch(src, /\b(alert|confirm|prompt)\(/, `${rel} nesmí volat alert/confirm/prompt`);
    }

    const participantHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'participant.html'), 'utf8');
    assert.match(participantHtml, /\/js\/participant\.js\?v=15/);
  });

  it('renderSuccessConfirmation formats numeric total_price including 0 with Kč without doubling', () => {
    const origDocument = globalThis.document;
    const origWindow = globalThis.window;
    const makeNode = () => ({ style: { display: '' }, innerHTML: '' });
    const nodes = { activeFormView: makeNode(), successCard: makeNode(), regSummaryBox: makeNode() };
    globalThis.document = { getElementById: (id) => nodes[id] || null };
    globalThis.window = { scrollTo() {} };
    try {
      wizardUi.renderSuccessConfirmation({ regId: 42, payload: { total_price: '1700' }, formTitle: 'MC 2026' });
      assert.match(nodes.regSummaryBox.innerHTML, /<span class="reg-summary-val">1700 Kč<\/span>/);

      wizardUi.renderSuccessConfirmation({ regId: 43, payload: { total_price: '0' }, formTitle: 'MC 2026' });
      assert.match(nodes.regSummaryBox.innerHTML, /<span class="reg-summary-val">0 Kč<\/span>/);

      wizardUi.renderSuccessConfirmation({ regId: 44, payload: { total_price: '1700 Kč' }, formTitle: 'MC 2026' });
      assert.match(nodes.regSummaryBox.innerHTML, /<span class="reg-summary-val">1700 Kč<\/span>/);
      assert.doesNotMatch(nodes.regSummaryBox.innerHTML, /Kč\s+Kč/);
    } finally {
      globalThis.document = origDocument;
      globalThis.window = origWindow;
    }
  });
});
