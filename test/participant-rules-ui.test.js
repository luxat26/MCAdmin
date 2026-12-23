import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { updateConditionalFields, readFormValues, getActiveRuleDiscounts, isFieldInDiscountRule } from '../public/js/participant/form-rules-ui.js';
import {
  participantAccState, roomRestrictionFor, revalidateSelectedBedForGender, renderAccommodationPicker,
} from '../public/js/participant/accommodation-picker.js';

function fakeClassList() {
  const set = new Set();
  return {
    set,
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, force) => { const on = force === undefined ? !set.has(c) : force; if (on) set.add(c); else set.delete(c); return on; },
  };
}

function buildForm(values) {
  const items = {};
  const elements = {};
  for (const [key, value] of Object.entries(values)) {
    items[key] = { dataset: { fieldKey: key }, classList: fakeClassList() };
    elements[key] = { value, checked: false, dataset: {}, disabled: false };
  }
  return {
    items,
    elements,
    querySelector(sel) {
      const m = sel.match(/data-field-key="([^"]+)"/);
      return m ? items[m[1]] || null : null;
    },
    querySelectorAll(sel) {
      return sel === '[data-field-key]' ? Object.values(items) : [];
    },
  };
}

const FIELDS = [
  { key: 'participant_group', type: 'select', group: 'event' },
  { key: 'diet', type: 'select', group: 'catering' },
  { key: 'ticket_type', type: 'select', group: 'event' },
  { key: 'note', type: 'text', group: 'other' },
  { key: 'gender', type: 'select', group: 'personal' },
];
const RULES = [{
  id: 'r1', enabled: true,
  when: { field: 'participant_group', op: 'contains', value: 'sobot' },
  then: [
    { action: 'hide', fields: ['diet'] },
    { action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true },
    { action: 'set', field: 'note', value: 'Jen sobota', lock: false },
  ],
}];

describe('Issue #121 PR2: pravidla ve veřejném formuláři (form-rules-ui.js)', () => {
  let form;
  const meta = { fields: FIELDS, rules: RULES };

  beforeEach(() => {
    form = buildForm({ participant_group: '', diet: 'Bez omezení', ticket_type: 'VIP', note: '', gender: '' });
    globalThis.document = { getElementById: (id) => (id === 'participantForm' ? form : null) };
  });
  afterEach(() => { delete globalThis.document; });

  it('bez splněné podmínky nic neskryje ani nezamkne', () => {
    updateConditionalFields(meta);
    assert.equal(form.items.diet.classList.contains('lg-rule-hidden'), false);
    assert.equal(form.elements.ticket_type.value, 'VIP');
    assert.equal(form.elements.ticket_type.disabled, false);
  });

  it('splněná podmínka skryje pole, vyplní a zamkne jednoznačnou hodnotu, jinak jen předvyplní', () => {
    form.elements.participant_group.value = 'Přijedu jen na sobotu';
    updateConditionalFields(meta);
    assert.equal(form.items.diet.classList.contains('lg-rule-hidden'), true);
    assert.equal(form.elements.ticket_type.value, 'Sobotár');
    assert.equal(form.elements.ticket_type.disabled, true);
    assert.equal(form.items.ticket_type.classList.contains('lg-rule-locked'), true);
    assert.equal(form.elements.note.value, 'Jen sobota');
    assert.equal(form.elements.note.disabled, false, 'předvyplněné pole jde změnit');

    form.elements.note.value = 'Vlastní text';
    updateConditionalFields(meta);
    assert.equal(form.elements.note.value, 'Vlastní text', 'předvyplnění nepřepíše úpravu účastníka');
  });

  it('po zrušení podmínky se pole odemkne a znovu ukáže', () => {
    form.elements.participant_group.value = 'Přijedu jen na sobotu';
    updateConditionalFields(meta);
    form.elements.participant_group.value = 'Jsem účastník MC (přijedu na celou dobu)';
    updateConditionalFields(meta);
    assert.equal(form.items.diet.classList.contains('lg-rule-hidden'), false);
    assert.equal(form.elements.ticket_type.disabled, false);
  });

  it('readFormValues čte bool jako Ano/Ne; vynechá pole mimo ročník a interní, nezobrazené je prázdné', () => {
    const f = buildForm({ photo: '' });
    f.elements.photo.checked = true;
    f.elements.accommodation_house = { value: 'Hotel Rada' };
    f.elements.total_price = { value: '900' };
    const photo = { key: 'photo', type: 'bool' };
    assert.deepEqual(readFormValues(f, [photo, { key: 'total_price' }, { key: 'referral' }, { key: 'extra', type: 'bool' }]), { photo: 'Ano', referral: '', extra: 'Ne' });
    assert.equal(readFormValues(f, [photo, { key: 'accommodation_house' }]).accommodation_house, 'Hotel Rada');
  });

  it('ukládá getActiveRuleDiscounts(form) pro slevová pravidla (vč. all/any) a po zrušení podmínky slevu vymaže', () => {
    const discountMeta = {
      fields: FIELDS,
      rules: [
        {
          id: 'd-all',
          enabled: true,
          when: {
            all: [
              { field: 'participant_group', op: 'contains', value: 'sobot' },
              { any: [{ field: 'gender', op: 'eq', value: 'Žena' }, { field: 'note', op: 'not_empty' }] },
            ],
          },
          then: [{ action: 'discount', label: 'Sleva all/any', amount: 150 }],
        },
      ],
    };
    form.elements.participant_group.value = 'Přijedu jen na sobotu';
    form.elements.gender.value = 'Žena';
    updateConditionalFields(discountMeta);
    assert.deepEqual(getActiveRuleDiscounts(form), [{ label: 'Sleva all/any', amount: 150 }]);

    form.elements.gender.value = 'Muž';
    updateConditionalFields(discountMeta);
    assert.deepEqual(getActiveRuleDiscounts(form), []);
  });

  it('isFieldInDiscountRule rozpozná pole uvnitř all/any a ignoruje vypnutá pravidla', () => {
    const discountRules = [
      { id: 'off', enabled: false, when: { field: 'diet', op: 'eq', value: 'Vegan' }, then: [{ action: 'discount', label: 'Off', amount: 100 }] },
      { id: 'hide-only', enabled: true, when: { field: 'ticket_type', op: 'eq', value: 'VIP' }, then: [{ action: 'hide', fields: ['note'] }] },
      {
        id: 'compound',
        enabled: true,
        when: {
          any: [
            { field: 'note', op: 'contains', value: 'SLEVA' },
            { all: [{ field: 'gender', op: 'eq', value: 'Žena' }, { field: 'participant_group', op: 'not_empty' }] },
          ],
        },
        then: [{ action: 'discount', label: 'Compound', percent: 10 }],
      },
    ];
    assert.equal(isFieldInDiscountRule(discountRules, 'note'), true);
    assert.equal(isFieldInDiscountRule(discountRules, 'gender'), true);
    assert.equal(isFieldInDiscountRule(discountRules, 'participant_group'), true);
    assert.equal(isFieldInDiscountRule(discountRules, 'diet'), false);
    assert.equal(isFieldInDiscountRule(discountRules, 'ticket_type'), false);
    assert.equal(isFieldInDiscountRule(discountRules, 'unknown'), false);
  });
});

describe('Issue #121 PR2: lůžka podle pohlaví (accommodation-picker.js)', () => {
  let gender;
  const dom = new Map();
  beforeEach(() => {
    gender = '';
    dom.clear();
    const el = (id) => ({ id, value: '', checked: false, innerHTML: '', textContent: '', classList: fakeClassList() });
    ['accommodationPickerRoot', 'f_accommodation_house', 'f_accommodation_bed', 'f_accommodation', 'err-accommodation_bed', 'livePriceBreakdownRoot']
      .forEach((id) => dom.set(id, el(id)));
    dom.set('participantForm', { elements: { get gender() { return { value: gender }; }, ticket_type: { value: 'Standard' }, tshirt_wanted: { value: 'Ne' }, team_role: { value: '' }, hall_donation: { value: '0 Kč' }, total_price: { value: '' } } });
    globalThis.document = { getElementById: (id) => dom.get(id) || null };
    participantAccState.houses = [{
      id: 'sbory_zeny', name: 'Sbory - ženy', shortName: 'Sbory (ženy)', priceCzk: 800, priceEur: 32, freeBeds: 2,
      rooms: [{ name: 'Ostrava-Zábřeh', audience: 'Jen ženy', bedsCount: 2, freeCount: 2, priceCzk: 800, priceEur: 32,
        beds: [{ bedIndex: 1, bedLabel: 'Ostrava-Zábřeh / Lůžko 1', isOccupied: false }, { bedIndex: 2, bedLabel: 'Ostrava-Zábřeh / Lůžko 2', isOccupied: false }] }],
    }];
    participantAccState.selectedHouseId = 'sbory_zeny';
    participantAccState.selectedBed = null;
  });
  afterEach(() => { delete globalThis.document; });

  it('roomRestrictionFor: ženský pokoj je pro muže i nevyplněné pohlaví zavřený', () => {
    const room = participantAccState.houses[0].rooms[0];
    assert.equal(roomRestrictionFor(room), 'Jen pro ženy');
    gender = 'Muž';
    assert.equal(roomRestrictionFor(room), 'Jen pro ženy');
    gender = 'Žena';
    assert.equal(roomRestrictionFor(room), '');
    assert.equal(roomRestrictionFor({ audience: 'Rodiny' }), '');
  });

  it('mapa lůžek: nevhodná lůžka jsou zašedlá a nejdou vybrat', () => {
    gender = 'Muž';
    renderAccommodationPicker();
    const html = dom.get('accommodationPickerRoot').innerHTML;
    assert.match(html, /is-restricted/);
    assert.doesNotMatch(html, /onclick="selectBed\('Sbory - ženy'/);
    gender = 'Žena';
    renderAccommodationPicker();
    assert.match(dom.get('accommodationPickerRoot').innerHTML, /onclick="selectBed\('Sbory - ženy'/);
  });

  it('změna pohlaví uvolní vybrané lůžko v nevhodném pokoji', () => {
    gender = 'Žena';
    participantAccState.selectedBed = { houseName: 'Sbory - ženy', bedLabel: 'Ostrava-Zábřeh / Lůžko 1', priceCzk: 800, priceEur: 32 };
    revalidateSelectedBedForGender();
    assert.ok(participantAccState.selectedBed, 'žena lůžko drží');
    gender = 'Muž';
    revalidateSelectedBedForGender();
    assert.equal(participantAccState.selectedBed, null);
  });
});

describe('Issue #121 PR2: napojení v participant.js', () => {
  const src = fs.readFileSync(new URL('../public/js/participant.js', import.meta.url), 'utf8');
  it('validace kroků přeskakuje pole skrytá pravidly a skrytý výběr ubytování', () => {
    assert.match(src, /function isFieldSkipped\(key, el\) \{\s*return !el \|\| !!el\.closest\?\.\('\.lg-rule-hidden'\)/);
    assert.equal((src.match(/if \(isFieldSkipped\(f\.key, el\)\) continue;/g) || []).length, 2);
    assert.match(src, /accommodationPickerRoot'\)\?\.closest\?\.\('\.lg-rule-hidden'\)/);
  });
  it('pravidla se přepočítají po každé změně a pohlaví přepočítá lůžka', () => {
    assert.match(src, /if \(name\) updateConditionalFields\(formMeta\)/);
    assert.match(src, /if \(name === 'gender'\) revalidateSelectedBedForGender\(\)/);
  });
});
