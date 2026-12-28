// #432: Editor podmínek — zachování prvního kliknutí na Uložit při přechodu dirty,
// zámek dvojkliku a race condition v save(), a viditelné označení smazaných polí.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { renderRulesEditor } from '../public/js/form/rules-editor.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('#432: opravy editoru podmínek ve Form Studiu (rules-editor.js)', () => {
  let root;
  let listeners;
  let badge;
  let saveBtn;
  let renderCount;
  let calls;
  let toasts;

  const FIELDS = [
    { key: 'gender', label: 'Pohlaví', type: 'select', options: ['Muž', 'Žena'], enabled: true },
    { key: 'phone', label: 'Telefon', type: 'tel', enabled: true },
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
    toasts = [];
    listeners = {};
    renderCount = 0;
    badge = { hidden: true, textContent: '' };
    saveBtn = { disabled: false };
    let html = '';
    root = {
      dataset: {},
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v); renderCount += 1; },
      addEventListener: (t, fn) => { listeners[t] = fn; },
      querySelector: (sel) => {
        if (sel === '[data-role="dirty-badge"]') return badge;
        if (sel === 'button[data-act="save"]') return saveBtn;
        return null;
      },
    };
    globalThis.document = { getElementById: (id) => (id === 'rulesEditorRoot' ? root : null) };
    globalThis.window = { showActionToast: (msg, type = 'ok') => toasts.push({ msg, type }) };
  });

  afterEach(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.fetch;
  });

  it('změna discount-label a when-value v čistém stavu nepřekreslí DOM a 1 klik na Uložit uloží změny', async () => {
    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), opts });
      if (opts.method === 'PUT') {
        const body = JSON.parse(opts.body);
        return new Response(JSON.stringify({ ok: true, rules: body.rules }), { status: 200 });
      }
      return new Response(JSON.stringify({
        rules: [{
          id: 'r1',
          enabled: true,
          when: { field: 'gender', op: 'eq', value: 'Muž' },
          then: [{ action: 'discount', label: '', amount: 200 }],
        }],
      }), { status: 200 });
    };

    await renderRulesEditor({ form: { id: 911, slug: 'rules-dirty-a' }, fields: FIELDS, canEdit: true });
    const rendersAfterLoad = renderCount;
    assert.match(root.innerHTML, /data-role="dirty-badge"[^>]*hidden/);

    fire('change', 'discount-label', { value: 'Student', closest: closestFor({ ri: 0, ai: 0 }) });
    assert.equal(renderCount, rendersAfterLoad, 'přechod na dirty nesmí přepsat innerHTML a zničit tlačítko Uložit');
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, 'Neuložené změny');

    // Přímý jeden klik na save okamžitě uloží upravený discount-label
    await fire('click', 'save');
    const put = calls.find((c) => c.opts.method === 'PUT');
    assert.ok(put, 'první klik na save musí odeslat PUT');
    assert.equal(JSON.parse(put.opts.body).rules[0].then[0].label, 'Student');

    // Stejné ověření pro when-value po opětovném vyčištění stavu
    const rendersAfterSave = renderCount;
    badge.hidden = true;
    badge.textContent = '';
    fire('change', 'when-value', { value: 'Žena', closest: closestFor({ ri: 0, ci: 0 }) });
    assert.equal(renderCount, rendersAfterSave, 'when-value nesmí přepsat innerHTML při přechodu na dirty');
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, 'Neuložené změny');
  });

  it('save() brání dvojkliku a ignoruje pozdní úspěšnou i chybovou odpověď po přepnutí ročníku', async () => {
    const putA = deferred();
    const putB = deferred();
    const putAErr = deferred();
    let putNum = 0;

    globalThis.fetch = async (url, opts = {}) => {
      calls.push({ url: String(url), opts });
      if (opts.method === 'PUT') {
        putNum += 1;
        if (String(url).includes('/921/')) return putNum === 1 ? putA.promise : putAErr.promise;
        if (String(url).includes('/922/')) return putB.promise;
      }
      if (String(url).includes('form-a')) {
        return new Response(JSON.stringify({
          rules: [{ id: 'ra', enabled: true, when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['phone'] }] }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        rules: [{ id: 'rb', enabled: true, when: { field: 'phone', op: 'not_empty' }, then: [{ action: 'hide', fields: ['gender'] }] }],
      }), { status: 200 });
    };

    await renderRulesEditor({ form: { id: 921, slug: 'form-a' }, fields: FIELDS, canEdit: true });

    // Dvojklik na save -> jen 1 PUT a tlačítko je disabled
    const p1 = fire('click', 'save');
    const p2 = fire('click', 'save');
    assert.equal(calls.filter((c) => c.opts.method === 'PUT').length, 1, 'dvojklik nesmí poslat dva PUT požadavky');
    assert.equal(saveBtn.disabled, true, 'tlačítko save musí být během ukládání disabled');

    // Přepnutí na form-b před dokončením PUT pro form-a
    await renderRulesEditor({ form: { id: 922, slug: 'form-b' }, fields: FIELDS, canEdit: true });
    const htmlOnB = root.innerHTML;
    assert.match(htmlOnB, /data-act="when-field"[\s\S]*?<option value="phone" selected>/);

    // Spustíme ukládání pro form-b a během něj doběhne pozdní odpověď pro form-a
    const pB = fire('click', 'save');
    assert.equal(calls.filter((c) => c.opts.method === 'PUT' && c.url.includes('/922/')).length, 1);

    toasts.length = 0;
    putA.resolve(new Response(JSON.stringify({
      ok: true,
      rules: [{ id: 'ra-stale', enabled: true, when: { field: 'gender', op: 'eq', value: 'Žena' }, then: [] }],
    }), { status: 200 }));
    await Promise.all([p1, p2]);

    assert.equal(toasts.length, 0, 'pozdní úspěšná odpověď pro starý formulář nesmí zobrazit toast');
    // Další klik na save u form-b musí být pořád zablokovaný (form-a nesmí odemknout form-b!)
    await fire('click', 'save');
    assert.equal(calls.filter((c) => c.opts.method === 'PUT' && c.url.includes('/922/')).length, 1, 'pozdní odpověď pro 921 nesmí odemknout saving u 922');

    // Dokončení form-b
    putB.resolve(new Response(JSON.stringify({
      ok: true,
      rules: [{ id: 'rb', enabled: true, when: { field: 'phone', op: 'not_empty' }, then: [{ action: 'hide', fields: ['gender'] }] }],
    }), { status: 200 }));
    await pB;
    assert.match(root.innerHTML, /<option value="phone" selected>/);

    // Pozdní CHYBOVÁ odpověď pro jiný formulář také nesmí poškodit stav
    await renderRulesEditor({ form: { id: 921, slug: 'form-a' }, fields: FIELDS, canEdit: true });
    const pAErr = fire('click', 'save');
    await renderRulesEditor({ form: { id: 922, slug: 'form-b' }, fields: FIELDS, canEdit: true });
    toasts.length = 0;
    putAErr.resolve(new Response(JSON.stringify({ error: 'Chyba A' }), { status: 500 }));
    await pAErr;
    assert.equal(toasts.length, 0, 'pozdní chyba pro starý formulář nesmí zobrazit toast');
    assert.doesNotMatch(root.innerHTML, /Chyba A/, 'pozdní chyba pro starý formulář se nesmí vykreslit do nového');
  });

  it('pravidlo odkazující na smazané pole zobrazí varování (smazáno) a escapuje HTML znaky', async () => {
    const xssKey = 'del_<script>x</script>';
    globalThis.fetch = async () => new Response(JSON.stringify({
      rules: [
        {
          id: 'r-del-leaf',
          enabled: true,
          when: { field: 'deleted_q', op: 'eq', value: 'x' },
          then: [
            { action: 'set', field: 'deleted_target', value: '1', lock: false },
            { action: 'hide', fields: [xssKey, 'phone'] },
          ],
        },
        {
          id: 'r-del-group',
          enabled: true,
          when: { all: [{ field: 'deleted_in_group', op: 'not_empty' }, { field: 'gender', op: 'eq', value: 'Muž' }] },
          then: [],
        },
      ],
    }), { status: 200 });

    await renderRulesEditor({ form: { id: 931, slug: 'rules-deleted' }, fields: FIELDS, canEdit: true });
    assert.match(root.innerHTML, /<option value="deleted_q" selected>⚠️ deleted_q \(smazáno\)<\/option>/);
    assert.match(root.innerHTML, /<option value="deleted_target" selected>⚠️ deleted_target \(smazáno\)<\/option>/);
    assert.match(root.innerHTML, /<option value="deleted_in_group" selected>⚠️ deleted_in_group \(smazáno\)<\/option>/);
    assert.match(root.innerHTML, /<option value="del_&lt;script&gt;x&lt;\/script&gt;" selected>⚠️ del_&lt;script&gt;x&lt;\/script&gt; \(smazáno\)<\/option>/);
    assert.doesNotMatch(root.innerHTML, /<script>x<\/script>/);
  });
});
