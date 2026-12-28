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
  const closestFor = (map) => (sel) => {
    const m = sel.match(/^\[data-(ri|ai|ci)\]$/);
    if (!m || map[m[1]] === undefined) return null;
    return { dataset: { [m[1]]: String(map[m[1]]) } };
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
    assert.match(root.innerHTML, /Poznámka \(nedostupná\)/);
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
    assert.doesNotMatch(root.innerHTML, /data-act="add-cond"/);
    assert.doesNotMatch(root.innerHTML, /data-act="del-cond"/);
    assert.match(root.innerHTML, /může upravovat jen správce/);
    fire('click', 'add-rule');
    fire('click', 'add-cond', { closest: closestFor({ ri: 0 }) });
    fire('change', 'when-join', { value: 'any', closest: closestFor({ ri: 0 }) });
    fire('change', 'action-type', { value: 'discount', closest: closestFor({ ri: 0, ai: 0 }) });
    assert.equal((root.innerHTML.match(/class="rules-card"/g) || []).length, 1);
    assert.doesNotMatch(root.innerHTML, /data-act="when-join"/);
    assert.doesNotMatch(root.innerHTML, /data-act="discount-value"/);
  });

  it('složené podmínky all/any: přidání, přepnutí na any, úprava data-ci="1", odebrání a zachování vnořené skupiny', async () => {
    await renderRulesEditor({ form: { id: 905, slug: 'test-editor-5' }, fields: FIELDS, canEdit: true });
    assert.match(root.innerHTML, /data-act="add-cond"/);

    fire('click', 'add-cond', { closest: closestFor({ ri: 0 }) });
    assert.match(root.innerHTML, /data-act="when-join"/);
    assert.equal((root.innerHTML.match(/class="rules-cond"/g) || []).length, 2);

    fire('change', 'when-join', { value: 'any', closest: closestFor({ ri: 0 }) });
    fire('change', 'when-field', { value: 'phone', closest: closestFor({ ri: 0, ci: 1 }) });
    fire('change', 'when-value', { value: '777', closest: closestFor({ ri: 0, ci: 1 }) });

    await fire('click', 'save');
    let sent = JSON.parse(calls.findLast((c) => c.opts.method === 'PUT').opts.body).rules;
    assert.deepEqual(sent[0].when, {
      any: [
        { field: 'gender', op: 'eq', value: 'Muž' },
        { field: 'phone', op: 'eq', value: '777' },
      ],
    });

    // Odebrání jedné ze 2 podmínek rozbalí skupinu zpět na list
    fire('click', 'del-cond', { closest: closestFor({ ri: 0, ci: 0 }) });
    assert.doesNotMatch(root.innerHTML, /data-act="when-join"/);
    await fire('click', 'save');
    sent = JSON.parse(calls.findLast((c) => c.opts.method === 'PUT').opts.body).rules;
    assert.deepEqual(sent[0].when, { field: 'phone', op: 'eq', value: '777' });

    // Vnořená skupina z API se vykreslí bez pádu a při uložení se zachová
    const nestedRule = {
      id: 'r-nested',
      enabled: true,
      when: {
        all: [
          { field: 'gender', op: 'eq', value: 'Žena' },
          { any: [{ field: 'phone', op: 'not_empty' }, { field: 'note', op: 'not_empty' }] },
        ],
      },
      then: [{ action: 'hide', fields: ['note'] }],
    };
    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), opts });
      if (opts.method === 'PUT') return new Response(JSON.stringify({ ok: true, rules: JSON.parse(opts.body).rules }), { status: 200 });
      return new Response(JSON.stringify({ rules: [nestedRule] }), { status: 200 });
    };
    await renderRulesEditor({ form: { id: 906, slug: 'test-editor-6' }, fields: FIELDS, canEdit: true });
    assert.match(root.innerHTML, /Vnořená skupina/);
    await fire('click', 'save');
    sent = JSON.parse(calls.findLast((c) => c.opts.method === 'PUT').opts.body).rules;
    assert.deepEqual(sent[0].when, nestedRule.when);
  });

  it('akce discount: částka v Kč i %, XSS-escapovaný popisek a uložení přes PUT', async () => {
    await renderRulesEditor({ form: { id: 907, slug: 'test-editor-7' }, fields: FIELDS, canEdit: true });
    fire('change', 'action-type', { value: 'discount', closest: closestFor({ ri: 0, ai: 0 }) });
    assert.match(root.innerHTML, /data-act="discount-value"/);
    assert.match(root.innerHTML, /data-act="discount-mode"/);
    assert.match(root.innerHTML, /data-act="discount-label"/);

    fire('change', 'discount-value', { value: '25', closest: closestFor({ ri: 0, ai: 0 }) });
    fire('change', 'discount-mode', { value: 'percent', closest: closestFor({ ri: 0, ai: 0 }) });
    fire('change', 'discount-label', { value: 'Student <img src=x onerror=alert(1)>', closest: closestFor({ ri: 0, ai: 0 }) });

    // Překreslení musí escapovat XSS v atributu value
    fire('change', 'toggle', { checked: true, closest: closestFor({ ri: 0 }) });
    assert.match(root.innerHTML, /Student &lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(root.innerHTML, /<img src=x/);

    await fire('click', 'save');
    const put = calls.findLast((c) => c.opts.method === 'PUT');
    assert.equal(put.opts.headers['X-Requested-With'], 'fetch');
    const sent = JSON.parse(put.opts.body).rules;
    assert.deepEqual(sent[0].then[0], { action: 'discount', label: 'Student <img src=x onerror=alert(1)>', percent: 25 });
  });

  it('označí otázku vypnutou v ročníku jako nedostupnou a přidá štítek pravidlu', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ rules: [{ id: 'r1', enabled: true, when: { field: 'deleted_question', op: 'eq', value: 'Ano' }, then: [{ action: 'hide', fields: ['note'] }] }] }), { status: 200 });
    await renderRulesEditor({ form: { id: 908, slug: 'test-editor-8' }, fields: [{ key: 'deleted_question', label: 'Smazaná otázka', enabled: false }, ...FIELDS], canEdit: true });
    assert.match(root.innerHTML, /⚠️ Smazaná otázka \(nedostupná\)/);
    assert.match(root.innerHTML, /data-role="unavailable-badge"[^>]*>⚠️ Neplatí \(nedostupná otázka\)<\/span>/);
  });

  it('označí interní pole referral v podmínce jako nedostupné, ale platné pravidlo bez štítku', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({
      rules: [
        { id: 'r1', enabled: true, when: { field: 'referral', op: 'neq', value: 'Ne' }, then: [{ action: 'discount', label: 'Ref', amount: 100 }] },
        { id: 'r2', enabled: true, when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['note'] }] },
      ],
    }), { status: 200 });
    await renderRulesEditor({ form: { id: 909, slug: 'test-editor-9' }, fields: [{ key: 'referral', label: 'Doporučení', enabled: true }, ...FIELDS], canEdit: true });
    assert.match(root.innerHTML, /⚠️ Doporučení \(nedostupná\)/);
    assert.equal((root.innerHTML.match(/data-role="unavailable-badge"/g) || []).length, 1);
  });
});
