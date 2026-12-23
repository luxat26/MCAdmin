// Fast cell edit (#398): leaving a cell without a change never sends a PATCH, whatever is stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startInlineEdit } from '../public/js/admin/windows/fast-cell-edit.js';
import { adminState } from '../public/js/admin/core/index.js';

const ORIGINAL_HTML = '<span>cell</span><button class="note-add-btn">+💬</button>';
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Input/select with browser semantics: first option wins, date and text inputs sanitize the value. */
function fakeElement(tag) {
  const listeners = {};
  let html = '';
  let value = '';
  const el = {
    tagName: tag.toUpperCase(),
    type: '',
    options: [],
    addEventListener: (type, fn) => { listeners[type] = fn; },
    fire: (type, event = {}) => listeners[type]?.({ preventDefault() {}, stopPropagation() {}, ...event }),
    focus() {},
    blur: () => listeners.blur?.(),
  };
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set(next) {
      html = next;
      el.options = [...next.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(([, attrs, text]) => ({
        value: unescape(/value="([^"]*)"/.exec(attrs)[1]), text: unescape(text), selected: /\sselected/.test(attrs),
      }));
      value = (el.options.find((o) => o.selected) || el.options[0])?.value ?? '';
    },
  });
  Object.defineProperty(el, 'value', {
    get: () => value,
    set(next) {
      const text = String(next);
      if (el.type === 'date') value = /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
      else value = tag === 'input' ? text.replace(/[\r\n]/g, '') : text;
    },
  });
  return el;
}

function fakeCell(field, stored) {
  return {
    innerHTML: ORIGINAL_HTML,
    dataset: { field, rawVal: String(stored) },
    textContent: '—',
    input: null,
    querySelector: () => null,
    closest: () => null,
    appendChild(el) { this.input = el; },
  };
}

const COLUMNS = [
  { key: 'accommodation', type: 'bool' },
  { key: 'diet', type: 'select', options: ['Vegetariánská', 'Bez omezení'] },
  { key: 'with_blank', type: 'select', options: ['', 'A'] },
  { key: 'birth_date', type: 'date' },
  { key: 'allergies', type: 'textarea' },
  { key: 'city', type: 'text' },
  { key: 'total_price', type: 'number' },
];

async function withEditor(field, stored, run, { respond, noRecord = false } = {}) {
  const saved = { fetch: globalThis.fetch, document: globalThis.document, state: { ...adminState } };
  const calls = [];
  const toastEl = { textContent: '', style: {}, classList: { add() {}, remove() {} }, setAttribute() {} };
  globalThis.document = {
    createElement: fakeElement,
    getElementById: (id) => (id === 'winActionToast' ? toastEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url: url.split('?')[0], method: opts.method, body });
    const { status = 200, data = { ok: true, value: body.value } } = respond?.(body) || {};
    return { ok: status < 400, status, json: async () => data, headers: { get: () => null } };
  };
  const record = { id: 5, form_id: 1, [field]: stored };
  Object.assign(adminState, {
    fastCellEditActive: true,
    currentUser: { permissions: { canEdit: true } },
    allMetaColumns: COLUMNS,
    fieldOptionsByForm: {},
    currentFormId: 1,
    currentRegistrations: noRecord ? [] : [record],
  });
  const cell = fakeCell(field, stored ?? '');
  try {
    startInlineEdit(5, field, cell);
    await run({ cell, input: cell.input, calls, record, toast: () => JSON.stringify(toastEl) });
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.document = saved.document;
    Object.assign(adminState, saved.state);
  }
}

const UNCHANGED = [
  ['accommodation', ''], ['accommodation', null], ['accommodation', 'Ano'], ['accommodation', 'Ne'],
  ['accommodation', 'ano'], ['accommodation', 'možná'],
  ['diet', ''], ['diet', 'Bez omezení'], ['diet', 'bez omezení'], ['diet', ' Bez omezení '], ['diet', 'Bezlepková & "raw"'],
  ['with_blank', ''], ['with_blank', 'B'],
  ['birth_date', ''], ['birth_date', '1990-02-01'], ['birth_date', '1. 2. 1990'],
  ['allergies', 'ořechy\nmléko'], ['city', '  Brno '], ['city', ''], ['total_price', 900],
];

for (const [field, stored] of UNCHANGED) {
  test(`click and leave sends nothing: ${field} = ${JSON.stringify(stored)}`, async () => {
    for (const leave of [(i) => i.blur(), (i) => i.fire('keydown', { key: 'Tab' }), (i) => i.fire('keydown', { key: 'Enter' }), (i) => i.fire('keydown', { key: 'Escape' })]) {
      await withEditor(field, stored, async ({ cell, input, calls, record }) => {
        await leave(input);
        await input.blur();
        assert.deepEqual(calls, []);
        assert.equal(record[field], stored);
        assert.equal(cell.innerHTML, ORIGINAL_HTML, 'the cell keeps its note button');
      });
    }
  });
}

test('empty and legacy values are offered and selected like in the record form', async () => {
  await withEditor('accommodation', '', ({ input }) => {
    assert.deepEqual(input.options.map((o) => o.value), ['', 'Ano', 'Ne']);
    assert.equal(input.options[0].text, '(Nevybráno)');
  });
  await withEditor('accommodation', 'Ne', ({ input }) => {
    assert.deepEqual(input.options.map((o) => o.value), ['Ano', 'Ne'], 'the server cannot store an empty bool');
  });
  await withEditor('diet', 'Bezlepková', ({ input }) => {
    assert.deepEqual(input.options.map((o) => o.value), ['', 'Vegetariánská', 'Bez omezení', 'Bezlepková']);
    assert.equal(input.value, 'Bezlepková');
    assert.match(input.options.at(-1).text, /mimo seznam/);
  });
  await withEditor('with_blank', 'A', ({ input }) => assert.deepEqual(input.options.map((o) => o.value), ['', 'A']));
  await withEditor('birth_date', '1. 2. 1990', ({ input }) => {
    assert.equal(input.type, 'text', 'an unreadable date must stay visible');
    assert.equal(input.value, '1. 2. 1990');
  });
});

test('a real change and clearing are saved', async () => {
  for (const [field, stored, next] of [['accommodation', '', 'Ne'], ['diet', 'Bezlepková', 'Bez omezení'], ['diet', 'Bez omezení', ''], ['city', 'Brno', 'Praha']]) {
    await withEditor(field, stored, async ({ input, calls, record }) => {
      input.value = next;
      await input.blur();
      assert.deepEqual(calls, [{ url: '/api/admin/registrations/5', method: 'PATCH', body: { field, value: next } }]);
      assert.equal(record[field], next);
    });
  }
});

test('a refused value shows the field error and keeps the stored value', async () => {
  const respond = () => ({ status: 400, data: { error: 'Neplatná data', errors: { diet: 'Povinné pole.' } } });
  await withEditor('diet', 'Bez omezení', async ({ cell, input, calls, record, toast }) => {
    input.value = '';
    await input.blur();
    assert.equal(calls.length, 1);
    assert.equal(record.diet, 'Bez omezení');
    assert.equal(cell.innerHTML, ORIGINAL_HTML);
    assert.match(toast(), /Povinné pole\./);
  }, { respond });
});

test('a half-typed date does not erase the stored one', async () => {
  await withEditor('birth_date', '1990-02-01', async ({ cell, input, calls }) => {
    input.value = '';
    input.validity = { badInput: true };
    await input.blur();
    assert.deepEqual(calls, []);
    assert.equal(cell.innerHTML, ORIGINAL_HTML);
  });
});

test('a row missing from the loaded page is edited from its stored value, not from the dash', async () => {
  await withEditor('city', '', ({ input }) => assert.equal(input.value, ''), { noRecord: true });
});
