import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields, validateLecturerPortalSchema,
} from '../src/domain/lecturer-portal-schema.js';
import { groupPortalBlocks } from '../public/js/lecturer/schema-fields.js';
import { portalState, resetPortalStateForTest, renderCurrentView } from '../public/js/lecturer.js';
import { createMockDom } from './helpers/lecturer-mock-dom.js';

const blockOf = (schema, entity, key) => schema.fields.find((f) => f.entity === entity && f.key === key).block;

describe('Lecturer portal numbered form blocks', () => {
  it('default schema starts the blocks Osobní informace, Popis workshopu, Technické zajištění', () => {
    const schema = buildDefaultLecturerPortalSchema();
    assert.deepEqual(blockOf(schema, 'lecturer', 'name'), { cs: 'Osobní informace', en: 'Personal information' });
    assert.deepEqual(blockOf(schema, 'workshop', 'name'), { cs: 'Popis workshopu', en: 'Workshop description' });
    assert.deepEqual(blockOf(schema, 'workshop', 'preferred_slots'), { cs: 'Technické zajištění', en: 'Technical arrangements' });
    assert.deepEqual(blockOf(schema, 'workshop', 'category'), { cs: '', en: '' });
  });

  it('legacy stored schema without `block` gets the default blocks; saved block (also empty) is kept', () => {
    const legacy = buildDefaultLecturerPortalSchema();
    for (const f of legacy.fields) delete f.block;
    const result = validateLecturerPortalSchema(legacy);
    assert.equal(result.valid, true, result.errors.join('; '));
    assert.equal(blockOf(result.data, 'workshop', 'name').cs, 'Popis workshopu');

    const edited = buildDefaultLecturerPortalSchema();
    edited.fields.find((f) => f.entity === 'workshop' && f.key === 'name').block = { cs: '', en: '' };
    edited.fields.find((f) => f.entity === 'workshop' && f.key === 'note').block = { cs: ' Technika ', en: 'x'.repeat(300) };
    const saved = validateLecturerPortalSchema(edited).data;
    assert.deepEqual(blockOf(saved, 'workshop', 'name'), { cs: '', en: '' });
    assert.deepEqual(blockOf(saved, 'workshop', 'note'), { cs: 'Technika', en: 'x'.repeat(200) });
  });

  it('a hidden field passes its block title to the next visible field of the same entity', () => {
    const schema = buildDefaultLecturerPortalSchema();
    schema.fields.find((f) => f.entity === 'workshop' && f.key === 'preferred_slots').visible = false;
    const visible = listVisibleLecturerPortalFields(schema, 'workshop');
    assert.equal(visible.find((f) => f.key === 'note').block.cs, 'Technické zajištění');
    assert.equal(schema.fields.find((f) => f.key === 'note').block.cs, '', 'schema is not mutated');
  });

  it('groupPortalBlocks numbers titled blocks, drops empty ones and keeps leading untitled fields', () => {
    const f = (key, cs = '') => ({ key, block: { cs, en: '' } });
    const fields = [f('a'), f('b', 'První'), f('c'), f('d', 'Prázdný'), f('e', 'Třetí')];
    const shown = fields.filter((x) => x.key !== 'd');
    const blocks = groupPortalBlocks(fields, shown, { firstNumber: 2 });
    assert.deepEqual(blocks.map((b) => [b.heading, b.fields.map((x) => x.key)]), [['', ['a']], ['2. První', ['b', 'c']], ['3. Třetí', ['e']]]);
    assert.equal(groupPortalBlocks([f('x', 'Jen CS')], undefined, { lang: 'en' })[0].heading, '1. Jen CS');
    assert.equal(groupPortalBlocks([{ key: 'y', block: { cs: '', en: 'EN only' } }], undefined, { lang: 'cs' })[0].heading, '1. EN only');
  });
});

describe('Lecturer portal form renders numbered blocks', () => {
  let ctx, origDoc, origWin, origStorage;
  beforeEach(() => {
    [origDoc, origWin, origStorage] = [globalThis.document, globalThis.window, globalThis.localStorage];
    ctx = createMockDom();
    globalThis.document = ctx.documentMock;
    globalThis.window = ctx.windowMock;
    globalThis.localStorage = ctx.localStorageMock;
    resetPortalStateForTest('cs', listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema()));
  });
  afterEach(() => {
    [globalThis.document, globalThis.window, globalThis.localStorage] = [origDoc, origWin, origStorage];
    resetPortalStateForTest('cs');
  });

  it('shows 1. Osobní informace for the lecturer and 2./3. blocks in every workshop card', () => {
    portalState.mode = 'form';
    renderCurrentView();
    const prof = ctx.domMap.get('lecProfileContainer').innerHTML;
    const ws = ctx.domMap.get('lecWorkshopsContainer').innerHTML;
    assert.match(prof, /<h2 class="section-title">1\. Osobní informace<\/h2>/);
    assert.match(ws, /<h3 class="lec-block-title">2\. Popis workshopu<\/h3>/);
    assert.match(ws, /<h3 class="lec-block-title">3\. Technické zajištění<\/h3>/);
    assert.ok(ws.indexOf('2. Popis workshopu') < ws.indexOf('name="lec-ws0-category"'));
    assert.ok(ws.indexOf('3. Technické zajištění') < ws.indexOf('data-slot-of="lec-ws0-preferred_slots"'));
  });
});
