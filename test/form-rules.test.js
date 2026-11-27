import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRules, evaluateCondition, resolveRules, buildFieldGroups, FORM_SECTIONS, RuleError,
} from '../src/domain/form-rules.js';

const FIELD_KEYS = ['gender', 'participant_group', 'sobotar_meals', 'ticket_type', 'tshirt_wanted', 'tshirt_size', 'diet', 'meals', 'note'];
const GROUPS = {
  gender: 'personal', participant_group: 'event', sobotar_meals: 'catering', ticket_type: 'finance',
  tshirt_wanted: 'merch', tshirt_size: 'merch', diet: 'catering', meals: 'catering', note: 'other',
};
const ctx = { fieldKeys: FIELD_KEYS };

test('normalizeRules: platné pravidlo projde a doplní id/enabled', () => {
  const out = normalizeRules([
    { when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['tshirt_size'] }] },
  ], ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'r1');
  assert.equal(out[0].enabled, true);
  assert.deepEqual(out[0].when, { field: 'gender', op: 'eq', value: 'Muž' });
});

test('normalizeRules: neznámé pole, operátor, akce nebo sekce vyhodí RuleError česky', () => {
  const bad = [
    [{ when: { field: 'nope', op: 'eq', value: 'x' }, then: [{ action: 'hide', fields: ['diet'] }] }],
    [{ when: { field: 'gender', op: 'regex', value: 'x' }, then: [{ action: 'hide', fields: ['diet'] }] }],
    [{ when: { field: 'gender', op: 'eq', value: 'x' }, then: [{ action: 'explode' }] }],
    [{ when: { field: 'gender', op: 'eq', value: 'x' }, then: [{ action: 'hide_section', section: 'sec-nope' }] }],
    [{ when: { field: 'gender', op: 'eq', value: 'x' }, then: [] }],
    [{ when: { field: 'gender', op: 'in', value: 'x' }, then: [{ action: 'hide', fields: ['diet'] }] }],
    [{ when: { field: 'gender', op: 'eq', value: 'x' }, then: [{ action: 'set', field: 'nope', value: 'a' }] }],
  ];
  for (const rules of bad) {
    assert.throws(() => normalizeRules(rules, ctx), (e) => e instanceof RuleError && /[ěščřžýáíéůú]/i.test(e.message));
  }
  assert.throws(() => normalizeRules('nic', ctx), RuleError);
});

test('normalizeRules: akce set má výchozí lock=false a oříznutou hodnotu', () => {
  const [r] = normalizeRules([{ when: { field: 'participant_group', op: 'contains', value: 'sobot' }, then: [{ action: 'set', field: 'ticket_type', value: ' Sobotár ' }] }], ctx);
  assert.deepEqual(r.then[0], { action: 'set', field: 'ticket_type', value: 'Sobotár', lock: false });
});

test('normalizeRules: formát je připravený na all/any (A+B) bez přestavby', () => {
  const [r] = normalizeRules([{
    when: { all: [{ field: 'gender', op: 'eq', value: 'Muž' }, { any: [{ field: 'diet', op: 'not_empty' }, { field: 'meals', op: 'empty' }] }] },
    then: [{ action: 'hide', fields: ['note'] }],
  }], ctx);
  assert.equal(r.when.all.length, 2);
  assert.equal(r.when.all[1].any.length, 2);
});

test('evaluateCondition: operátory bez ohledu na velikost písmen a mezery', () => {
  const v = { gender: ' muž ', meals: 'Pátek (S, O), Sobota (O)', diet: '', tshirt_wanted: true };
  assert.equal(evaluateCondition({ field: 'gender', op: 'eq', value: 'Muž' }, v), true);
  assert.equal(evaluateCondition({ field: 'gender', op: 'neq', value: 'Muž' }, v), false);
  assert.equal(evaluateCondition({ field: 'gender', op: 'in', value: ['Žena', 'MUŽ'] }, v), true);
  assert.equal(evaluateCondition({ field: 'meals', op: 'contains', value: 'sobota' }, v), true);
  assert.equal(evaluateCondition({ field: 'diet', op: 'empty' }, v), true);
  assert.equal(evaluateCondition({ field: 'diet', op: 'not_empty' }, v), false);
  assert.equal(evaluateCondition({ field: 'tshirt_wanted', op: 'eq', value: 'Ano' }, v), true, 'bool true = Ano');
  assert.equal(evaluateCondition({ all: [{ field: 'gender', op: 'eq', value: 'Muž' }, { field: 'diet', op: 'empty' }] }, v), true);
  assert.equal(evaluateCondition({ any: [{ field: 'gender', op: 'eq', value: 'Žena' }, { field: 'diet', op: 'not_empty' }] }, v), false);
});

test('resolveRules: skrytí polí, celé sekce a vyplnění se zámkem', () => {
  const rules = normalizeRules([
    { when: { field: 'participant_group', op: 'contains', value: 'sobot' }, then: [
      { action: 'hide_section', section: 'sec-workshops' },
      { action: 'hide', fields: ['tshirt_size'] },
      { action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true },
    ] },
    { when: { field: 'gender', op: 'eq', value: 'Žena' }, then: [{ action: 'hide', fields: ['note'] }], enabled: false },
  ], ctx);
  const groups = { ...GROUPS, ws_block1: 'workshops' };
  const res = resolveRules(rules, { participant_group: 'Přijedu jen na sobotu', gender: 'Žena' }, groups);
  assert.ok(res.hiddenFields.has('tshirt_size'));
  assert.ok(res.hiddenFields.has('ws_block1'), 'celá sekce Workshopy');
  assert.ok(!res.hiddenFields.has('note'), 'vypnuté pravidlo se nevyhodnocuje');
  assert.deepEqual(res.sets.ticket_type, { value: 'Sobotár', lock: true });
  assert.equal(res.values.ticket_type, 'Sobotár');
});

test('resolveRules: skryté pole se vyprázdní a pravidla na něm závislá se vypnou (řetězení)', () => {
  const rules = normalizeRules([
    { when: { field: 'tshirt_wanted', op: 'eq', value: 'Ne' }, then: [{ action: 'hide', fields: ['tshirt_size'] }] },
    { when: { field: 'tshirt_size', op: 'not_empty' }, then: [{ action: 'set', field: 'note', value: 'tričko', lock: true }] },
  ], ctx);
  const res = resolveRules(rules, { tshirt_wanted: 'Ne', tshirt_size: 'XL' }, GROUPS);
  assert.equal(res.values.tshirt_size, '');
  assert.equal(res.sets.note, undefined);
});

test('resolveRules: nekonečné přepínání se zastaví a vrátí stabilní výsledek', () => {
  const rules = normalizeRules([
    { when: { field: 'diet', op: 'empty' }, then: [{ action: 'set', field: 'diet', value: 'Bez omezení', lock: true }] },
    { when: { field: 'diet', op: 'not_empty' }, then: [{ action: 'hide', fields: ['diet'] }] },
  ], ctx);
  const res = resolveRules(rules, { diet: '' }, GROUPS);
  assert.ok(res.values && typeof res.values === 'object');
});

test('buildFieldGroups respektuje přesun pole do jiné skupiny ve fieldsConfig', () => {
  const groups = buildFieldGroups([{ key: 'diet', group: 'catering' }, { key: 'note', group: 'other' }], { note: { group: 'catering' } });
  assert.deepEqual(groups, { diet: 'catering', note: 'catering' });
  assert.ok(FORM_SECTIONS.some((s) => s.id === 'sec-catering' && s.groups.includes('catering')));
});

test('normalizeRules: akce discount přijme amount (celé Kč) i percent (0 < p <= 100) s volitelným label', () => {
  const out = normalizeRules([
    { when: { field: 'gender', op: 'eq', value: 'Žena' }, then: [{ action: 'discount', amount: 250, label: '  Sisters  ' }] },
    { when: { field: 'diet', op: 'not_empty' }, then: [{ action: 'discount', percent: 12.5 }] },
    { when: { field: 'note', op: 'empty' }, then: [{ action: 'discount', percent: 100, label: 'Plná sleva' }] },
  ], ctx);
  assert.deepEqual(out[0].then[0], { action: 'discount', label: 'Sisters', amount: 250 });
  assert.deepEqual(out[1].then[0], { action: 'discount', label: '', percent: 12.5 });
  assert.deepEqual(out[2].then[0], { action: 'discount', label: 'Plná sleva', percent: 100 });
});

test('normalizeRules: neplatná akce discount vyhodí RuleError česky s diakritikou', () => {
  const badActions = [
    { action: 'discount', amount: 100, percent: 10 },
    { action: 'discount' },
    { action: 'discount', amount: 0 },
    { action: 'discount', amount: -50 },
    { action: 'discount', amount: 12.5 },
    { action: 'discount', amount: 100001 },
    { action: 'discount', percent: 0 },
    { action: 'discount', percent: -5 },
    { action: 'discount', percent: 101 },
    { action: 'discount', amount: Number.NaN },
    { action: 'discount', percent: Number.NaN },
    { action: 'discount', amount: 100, label: 'x'.repeat(201) },
  ];
  for (const act of badActions) {
    const rules = [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [act] }];
    assert.throws(
      () => normalizeRules(rules, ctx),
      (e) => e instanceof RuleError && /[ěščřžýáíéůú]/i.test(e.message),
      `Mělo selhat pro ${JSON.stringify(act)}`,
    );
  }
});

test('resolveRules: vrací discounts v pořadí pravidel, podporuje all/any, řetězení set -> discount a skrytí pole', () => {
  const rules = normalizeRules([
    {
      id: 'd1',
      when: { field: 'participant_group', op: 'contains', value: 'sobot' },
      then: [{ action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true }],
    },
    {
      id: 'd2',
      when: { all: [{ field: 'ticket_type', op: 'eq', value: 'Sobotár' }, { any: [{ field: 'gender', op: 'eq', value: 'Žena' }, { field: 'diet', op: 'not_empty' }] }] },
      then: [{ action: 'discount', amount: 100, label: 'Sobotářka' }],
    },
    {
      id: 'd3-disabled',
      enabled: false,
      when: { field: 'gender', op: 'eq', value: 'Žena' },
      then: [{ action: 'discount', percent: 50, label: 'Vypnuto' }],
    },
    {
      id: 'd4-hide',
      when: { field: 'tshirt_wanted', op: 'eq', value: 'Ne' },
      then: [{ action: 'hide', fields: ['tshirt_size'] }],
    },
    {
      id: 'd5-hidden-dep',
      when: { field: 'tshirt_size', op: 'not_empty' },
      then: [{ action: 'discount', amount: 50, label: 'Jen s tričkem' }],
    },
    {
      id: 'd6-pct',
      when: { field: 'gender', op: 'eq', value: 'Žena' },
      then: [{ action: 'discount', percent: 10, label: 'Dodatečná' }],
    },
  ], ctx);

  const res = resolveRules(rules, {
    participant_group: 'Přijedu jen na sobotu',
    ticket_type: 'Standard',
    gender: 'Žena',
    tshirt_wanted: 'Ne',
    tshirt_size: 'L',
  }, GROUPS);

  assert.equal(res.values.ticket_type, 'Sobotár');
  assert.equal(res.values.tshirt_size, '');
  assert.deepEqual(res.discounts, [
    { label: 'Sobotářka', amount: 100 },
    { label: 'Dodatečná', percent: 10 },
  ]);
});
