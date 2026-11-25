import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { renderRulesEditor } from '../public/js/form/rules-editor.js';

describe('Issue #121 PR3: editor podmínek ve Form Studiu (rules-editor.js)', () => {
  let root;
  let calls;
  let listeners;
  const FIELDS = [
    { key: 'gender', label: 'Pohlaví <b>', type: 'select', options: ['Muž', 'Žena'], enabled: true },
    { key: 'phone', label: 'Telefon', type: 'tel', enabled: true },
    { key: 'note', label: 'Poznámka', type: 'text', enabled: false },
  ];
  const fire = (type, act, extra = {}) => {
    const target = { dataset: { act }, closest: () => null, ...extra };
    return listeners[type]({ type, target });
  };

  beforeEach(() => {
    calls = [];
    listeners = {};
    root = { dataset: {}, innerHTML: '', addEventListener: (t, fn) => { listeners[t] = fn; } };
    globalThis.document = { getElementById: (id) => (id === 'rulesEditorRoot' ? root : null) };
    globalThis.window = { showActionToast: () => {} };
    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), opts });
      if (opts.method === 'PUT') {
        const body = JSON.parse(opts.body);
        return new Response(JSON.stringify({ ok: true, rules: body.rules }), { status: 200 });
      }
      return new Response(JSON.stringify({ rules: [{ id: 'r1', enabled: true, when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'set', field: 'note', value: 'x', lock: false }] }] }), { status: 200 });
    };
  });
  afterEach(() => { delete globalThis.document; delete globalThis.window; delete globalThis.fetch; });

  it('načte pravidla formuláře, vykreslí je a escapuje popisky', async () => {
    await renderRulesEditor({ form: { id: 901, slug: 'test-editor' }, fields: FIELDS, canEdit: true });
    assert.match(calls[0].url, /\/api\/forms\/test-editor/);
    assert.equal((root.innerHTML.match(/class="rules-card"/g) || []).length, 1);
    assert.match(root.innerHTML, /Pohlaví &lt;b&gt;/);
    assert.doesNotMatch(root.innerHTML, /Pohlaví <b>/);
    assert.match(root.innerHTML, /Poznámka \(vypnuto\)/);
  });

  it('nová podmínka a uložení posílá PUT s X-Requested-With', async () => {
    await renderRulesEditor({ form: { id: 902, slug: 'test-editor-2' }, fields: FIELDS, canEdit: true });
    fire('click', 'add-rule');
    assert.equal((root.innerHTML.match(/class="rules-card"/g) || []).length, 2);
    assert.match(root.innerHTML, /Neuložené změny/);
    await fire('click', 'save');
    const put = calls.find((c) => c.opts.method === 'PUT');
    assert.match(put.url, /\/api\/admin\/forms\/902\/rules$/);
    assert.equal(put.opts.headers['X-Requested-With'], 'fetch');
    const sent = JSON.parse(put.opts.body).rules;
    assert.equal(sent.length, 2);
    assert.equal(sent[1].when.field, 'gender', 'nová podmínka začne na první otázce s možnostmi');
    assert.doesNotMatch(root.innerHTML, /Neuložené změny/);
  });

  it('neúspěšné načtení zablokuje úpravy (uložení by jinak smazalo existující pravidla)', async () => {
    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), opts });
      return new Response('chyba', { status: 500 });
    };
    await renderRulesEditor({ form: { id: 904, slug: 'test-editor-4' }, fields: FIELDS, canEdit: true });
    assert.match(root.innerHTML, /nepodařilo načíst/);
    assert.doesNotMatch(root.innerHTML, /data-act="save"/);
    fire('click', 'add-rule');
    await fire('click', 'save');
    assert.equal(calls.filter((c) => c.opts.method === 'PUT').length, 0);
  });

  it('bez práva správy jsou ovládací prvky zakázané a nic neuloží', async () => {
    await renderRulesEditor({ form: { id: 903, slug: 'test-editor-3' }, fields: FIELDS, canEdit: false });
    assert.doesNotMatch(root.innerHTML, /data-act="save"/);
    assert.match(root.innerHTML, /může upravovat jen správce/);
    fire('click', 'add-rule');
    assert.equal((root.innerHTML.match(/class="rules-card"/g) || []).length, 1);
  });
});
