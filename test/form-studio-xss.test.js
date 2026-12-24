// #429: Form Studio / XSS — eliminace inline onclick/ondblclick s escapovanými řetězci a innerHTML v form.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function makeEl(id = '') {
  const listeners = new Map();
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    style: {},
    dataset: {},
    className: '',
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    scrollIntoView() {},
    focus() {},
    appendChild() {},
    closest() { return null; },
  };
}

function installDom(t, ids) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const elements = new Map(ids.map((id) => [id, makeEl(id)]));
  const win = {
    location: { origin: 'http://127.0.0.1:3000', pathname: '/studio' },
    addEventListener() {},
  };
  globalThis.window = win;
  globalThis.document = {
    documentElement: makeEl('html'),
    getElementById: (id) => elements.get(id) || null,
    createElement: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: makeEl('body'),
    addEventListener() {},
  };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  });
  return { elements, win };
}

test('#429: Form Studio escapuje apostrofy/tagy a nepoužívá nebezpečné inline handlery ani innerHTML', async (t) => {
  const EVIL = `O'Brien "Room" \\ <script>alert(1)</script>`;
  const EVIL_KEY = `k');alert(1);//<img src=x>`;

  await t.test('accommodation-studio.js escapuje názvy i title a klikání funguje přes data-acc-action', async (st) => {
    const { elements } = installDom(st, ['builderAccommodationPickerRoot', 'builderAccStatsBadge']);
    const house1 = {
      id: `h-${EVIL}`,
      name: `Dům ${EVIL}`,
      shortName: `Krátký ${EVIL}`,
      subtitle: `Sub ${EVIL}`,
      priceCzk: 1200,
      priceEur: 50,
      totalBeds: 2,
      freeBeds: 1,
      unlimited: false,
      rooms: [{
        name: `Pokoj ${EVIL}`,
        badge: `Badge ${EVIL}`,
        badgeColor: '#039be5',
        priceCzk: 1200,
        priceEur: 50,
        freeCount: 1,
        bedsCount: 2,
        beds: [
          { bedIndex: 1, isOccupied: false, bedLabel: `Lůžko ${EVIL}` },
          { bedIndex: 2, isOccupied: true, occupant: `Host ${EVIL}`, gender: 'Muž', bedLabel: `Obsazené ${EVIL}` },
        ],
      }],
    };
    const house2 = {
      id: 'vlastni',
      name: `Vlastní ${EVIL}`,
      shortName: `Vlastní ${EVIL}`,
      subtitle: `Info ${EVIL}`,
      priceCzk: 0,
      priceEur: 0,
      unlimited: true,
      rooms: [],
    };
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ houses: [house1, house2] }),
    });

    const { loadInternalAccommodation } = await import('../public/js/form/accommodation-studio.js');
    await loadInternalAccommodation('xss-test-slug');
    const root = elements.get('builderAccommodationPickerRoot');
    const html = root.innerHTML;

    assert.equal(html.includes('<script>'), false, 'raw <script> nesmí být v HTML');
    assert.equal(html.includes('onclick="selectInternal'), false, 'inline selectInternal onclick nesmí existovat');
    assert.equal(html.includes('onclick="clearInternal'), false, 'inline clearInternal onclick nesmí existovat');
    assert.ok(html.includes('title="Kliknutím vybrat lůžko Lůžko O&#39;Brien &quot;Room&quot; \\ &lt;script&gt;alert(1)&lt;/script&gt;"'), 'title lůžka musí být HTML-escapovaný');
    assert.ok(html.includes('data-acc-action="select-house"'));
    assert.ok(html.includes('data-acc-action="select-bed"'));

    // Kliknutí na volné lůžko uloží přesný původní název a přepne na banner s data-acc-action="clear"
    const bedBtn = {
      dataset: {
        accAction: 'select-bed',
        houseName: house1.name,
        bedLabel: house1.rooms[0].beds[0].bedLabel,
        priceCzk: '1200',
        priceEur: '50',
        roomName: house1.rooms[0].name,
      },
    };
    root.dispatch('click', { target: { closest: (sel) => (sel === '[data-acc-action]' ? bedBtn : null) } });
    assert.equal(root.dataset.accEventsBound, '1', 'delegovaný click listener musí být navázán jen jednou');
    assert.ok(root.innerHTML.includes('data-acc-action="clear"'), 'po výběru lůžka se musí zobrazit tlačítko Zrušit s data-acc-action="clear"');
    assert.ok(root.innerHTML.includes('Lůžko O&#39;Brien &quot;Room&quot; \\ &lt;script&gt;alert(1)&lt;/script&gt;'), 'vybraný banner musí bezpečně zobrazit přesný název lůžka');
    assert.equal(root.innerHTML.includes('<script>'), false);

    // Zrušení výběru
    const clearBtn = { dataset: { accAction: 'clear' } };
    root.dispatch('click', { target: { closest: (sel) => (sel === '[data-acc-action]' ? clearBtn : null) } });
    assert.equal(root.innerHTML.includes('data-acc-action="clear"'), false);

    // Přepnutí na druhý dům (unlimited)
    const houseBtn = { dataset: { accAction: 'select-house', houseId: house2.id } };
    root.dispatch('click', { target: { closest: (sel) => (sel === '[data-acc-action]' ? houseBtn : null) } });
    assert.ok(root.innerHTML.includes('data-acc-action="select-bed"'));
    assert.equal(root.innerHTML.includes('onclick="selectInternal'), false);
    assert.equal(root.innerHTML.includes('<script>'), false);
  });

  await t.test('builder-fields.js nepoužívá inline ondblclick/onclick a delegované akce fungují', async (st) => {
    const { elements } = installDom(st, [
      'builderActiveFormBadge', 'builderFormTitle', 'builderFormDesc', 'builderLayoutMode',
      'builderIsActive', 'builderFieldsTableBody', 'editFieldKey', 'editFieldKeyBadge',
      'editFieldOriginBadge', 'editFieldLabel', 'editFieldPlaceholder', 'editFieldGroup',
      'editFieldType', 'editFieldOptions', 'editFieldRequired', 'editFieldEnabled',
      'editFieldModalTitle', 'editFieldModalBackdrop', 'editFieldDeleteBtn', 'editFieldOptionsGroup',
    ]);
    const { studio } = await import('../public/js/form/studio-state.js');
    const prevForm = studio.currentForm;
    const prevFields = studio.currentFormFieldsByKey;
    const prevSystemFields = studio.allSystemFields;
    const prevUser = studio.currentUser;
    const evilField = { key: EVIL_KEY, label: `Popisek ${EVIL}`, type: 'text', group: 'other', enabled: true, required: false, isCustom: true };
    studio.currentUser = { permissions: { superadmin: true, canManageStudio: true } };
    studio.currentForm = { id: 1, title: 'Test', sheet_tab: 'Registrace', is_active: 1, fieldsConfig: {} };
    studio.allSystemFields = [evilField];
    studio.currentFormFieldsByKey = { [EVIL_KEY]: evilField };
    st.after(() => {
      studio.currentForm = prevForm;
      studio.currentFormFieldsByKey = prevFields;
      studio.allSystemFields = prevSystemFields;
      studio.currentUser = prevUser;
    });

    const deletedUrls = [];
    globalThis.fetch = async (url, opts = {}) => {
      if (opts.method === 'DELETE') deletedUrls.push(String(url));
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const { renderFormBuilder } = await import('../public/js/form/builder-fields.js');
    renderFormBuilder();
    const tbody = elements.get('builderFieldsTableBody');
    const html = tbody.innerHTML;

    assert.equal(html.includes('ondblclick="openEditFieldModal'), false, 'inline ondblclick nesmí existovat');
    assert.equal(html.includes('onclick="openEditFieldModal'), false, 'inline onclick edit nesmí existovat');
    assert.equal(html.includes('onclick="deleteFieldFromBuilder'), false, 'inline onclick delete nesmí existovat');
    assert.equal(html.includes('<img src=x'), false, 'raw <img nesmí být v HTML');
    assert.ok(html.includes('data-builder-action="edit"'));
    assert.ok(html.includes('data-builder-action="delete"'));

    const tr = { dataset: { fieldKey: EVIL_KEY } };
    const editBtn = { dataset: { builderAction: 'edit' }, closest: (sel) => (sel === 'tr' ? tr : null) };
    tbody.dispatch('click', { target: { closest: (sel) => (sel === 'button[data-builder-action]' ? editBtn : null) } });
    assert.equal(elements.get('editFieldKey').value, EVIL_KEY, 'klik na edit musí předat přesný klíč pole');

    assert.equal(tbody.dataset.builderEventsBound, '1', 'delegované listenery musí být navázány jen jednou');

    elements.get('editFieldKey').value = '';
    tbody.dispatch('dblclick', { target: { closest: (sel) => (sel === 'button, input, select, textarea' ? {} : null) } });
    assert.equal(elements.get('editFieldKey').value, '', 'dblclick uvnitř interaktivního prvku nesmí otevřít modal');

    tbody.dispatch('dblclick', { target: { closest: (sel) => (sel === 'tr[data-field-key]' ? tr : null) } });
    assert.equal(elements.get('editFieldKey').value, EVIL_KEY, 'dblclick na řádek musí otevřít přesný klíč pole');

    renderFormBuilder();
    const delBtn = { dataset: { builderAction: 'delete' }, closest: (sel) => (sel === 'tr' ? tr : null) };
    tbody.dispatch('click', { target: { closest: (sel) => (sel === 'button[data-builder-action]' ? delBtn : null) } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(deletedUrls.length, 1, 'po překreslení musí klik na delete zavolat DELETE právě jednou');
    assert.ok(deletedUrls.some((u) => u.includes(encodeURIComponent(EVIL_KEY))), 'klik na delete musí volat DELETE se správným klíčem');
  });

  await t.test('form.js používá textContent místo innerHTML v showModal', () => {
    const formJs = fs.readFileSync(path.resolve('public/js/form.js'), 'utf8');
    assert.equal(formJs.includes("document.getElementById('modalBody').innerHTML = text"), false);
    assert.ok(formJs.includes("document.getElementById('modalBody').textContent = text"));
  });
});
