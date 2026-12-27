import test from 'node:test';
import assert from 'node:assert/strict';
import { mountMultiRangeSlider } from '../public/js/admin/core/multi-range-slider.js';
import { handleGlobalKeydown } from '../public/js/admin/core/keyboard-nav.js';

const MODAL_SEL = '.win-modal-backdrop:not(.fullscreen-modal-backdrop)';

/** Minimal DOM: one open modal with ✔ Použít and ×, a slider host inside it and the global key handler on document. */
function withOpenFilterModal(sliderConfig, fn) {
  const previous = globalThis.document;
  const clicks = { apply: 0, close: 0 };
  const applyBtn = { disabled: false, click() { clicks.apply += 1; } };
  const closeBtn = { click() { clicks.close += 1; } };
  const modal = {
    id: 'colModalBackdrop',
    style: { display: 'flex' },
    querySelector: (sel) => (sel === '.win-titlebar-controls .win-btn-control' ? closeBtn : null),
    querySelectorAll: (sel) => (sel.startsWith('.btn-default') ? [applyBtn] : []),
  };
  const makeNode = (extra) => {
    const handlers = {};
    return {
      attached: true,
      closest(sel) { return this.attached && sel === MODAL_SEL ? modal : null; },
      focus() {},
      addEventListener(type, handler) { (handlers[type] ||= []).push(handler); },
      fire(type, event = {}) { (handlers[type] || []).forEach((handler) => handler(event)); },
      ...extra,
    };
  };
  let chips = [];
  let input = null;
  const host = {
    set innerHTML(html) {
      this.html = html;
      const hadInput = input;
      input = null;
      chips = ['from', 'to'].map((edge) => makeNode({
        dataset: { segIdx: '0', edge },
        replaceWith(el) { input = el; },
      }));
      if (hadInput) {
        hadInput.attached = false;
        // Removing a focused element fires blur on it.
        hadInput.fire('blur');
      }
    },
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.win-range-chip-val' ? chips : []),
  };
  const press = (key, target) => {
    const event = {
      key,
      target,
      defaultPrevented: false,
      stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    target.fire?.('keydown', event);
    if (!event.stopped) handleGlobalKeydown(event);
    return event;
  };

  globalThis.document = {
    createElement: (tag) => makeNode({ tagName: tag.toUpperCase(), value: '' }),
    getElementById: () => null,
    querySelectorAll: (sel) => (sel === MODAL_SEL ? [modal] : []),
  };
  try {
    const emitted = [];
    mountMultiRangeSlider(host, { ...sliderConfig, onChange: (patch) => emitted.push(patch.ranges) });
    fn({
      clicks, emitted, host, press,
      body: makeNode({ tagName: 'BODY', attached: false }),
      edit(edge) { chips.find((chip) => chip.dataset.edge === edge).fire('click'); return input; },
      isEditing: () => input !== null,
    });
  } finally {
    globalThis.document = previous;
  }
}

const CASES = [
  { mode: 'number', min: 0, max: 1000, range: { from: 100, to: 500 }, typed: '250', expected: { from: 250, to: 500 } },
  { mode: 'age', min: 10, max: 80, range: { from: 18, to: 30 }, typed: '20', expected: { from: 20, to: 30 } },
  {
    mode: 'date', min: '2027-01-01', max: '2027-12-31',
    range: { from: '2027-03-01', to: '2027-03-31' }, typed: '2027-03-10', expected: { from: '2027-03-10', to: '2027-03-31' },
  },
];

for (const { mode, min, max, range, typed, expected } of CASES) {
  const config = { mode, min, max, step: 1, ranges: [range] };

  test(`Enter při úpravě meze (${mode}) potvrdí jen mez a okno filtrů nechá otevřené`, () => {
    withOpenFilterModal(config, ({ clicks, emitted, press, edit, isEditing }) => {
      const input = edit('from');
      input.value = typed;
      const event = press('Enter', input);
      assert.equal(event.defaultPrevented, true);
      assert.equal(event.stopped, true, 'Enter editoru nesmí dojít do globální navigace');
      assert.deepEqual(emitted, [[expected]]);
      assert.equal(isEditing(), false);
      assert.deepEqual(clicks, { apply: 0, close: 0 });
    });
  });

  test(`Escape při úpravě meze (${mode}) vrátí původní hodnotu; okno zavře až další Escape`, () => {
    withOpenFilterModal(config, ({ clicks, emitted, host, press, edit, isEditing, body }) => {
      const original = host.html;
      const input = edit('from');
      input.value = typed;
      press('Escape', input);
      input.fire('blur');
      assert.deepEqual(emitted, [], 'blur po Escape nesmí hodnotu uložit');
      assert.equal(host.html, original);
      assert.equal(isEditing(), false);
      assert.deepEqual(clicks, { apply: 0, close: 0 });

      press('Escape', body);
      assert.deepEqual(clicks, { apply: 0, close: 1 });
    });
  });
}

test('Ostatní klávesy v editoru meze se dál předávají globální navigaci', () => {
  withOpenFilterModal({ mode: 'number', min: 0, max: 10, ranges: [{ from: 1, to: 5 }] }, ({ press, edit }) => {
    assert.equal(press('Tab', edit('to')).stopped, false);
  });
});
