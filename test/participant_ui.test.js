import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  participantAccState,
  selectHouse,
  selectBed,
  clearSelectedBed,
  renderAccommodationPicker,
  updateLivePriceTally
} from '../public/js/participant/accommodation-picker.js';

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
      'err-accommodation_bed'
    ].forEach(makeEl);

    globalThis.document = {
      getElementById: (id) => domMap.get(id) || null
    };

    participantAccState.houses = [
      {
        id: 'rada',
        name: 'Hotel <script>alert(1)</script> Rada',
        shortName: 'Hotel Rada',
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

    selectBed('Hotel Rada', 'Pokoj 101 / Lůžko 2', 600, 25, 'Pokoj 101');

    assert.equal(domMap.get('f_accommodation_house').value, 'Hotel Rada');
    assert.equal(bedInput.value, 'Pokoj 101 / Lůžko 2');
    assert.equal(domMap.get('f_accommodation').checked, true);
    assert.equal(errEl.textContent, '');
    assert.equal(errEl.classList.contains('visible'), false);
    assert.equal(bedInput.classList.contains('has-error'), false);

    // 1100 (Standard) + 600 (acc) + 350 (tshirt) + 200 (hall) = 2250 Kč
    assert.equal(form.elements.total_price.value, '2250 Kč');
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
    assert.equal(form.elements.total_price.value, '1650 Kč');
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
    assert.equal(form.elements.total_price.value, '550 Kč');
  });
});
