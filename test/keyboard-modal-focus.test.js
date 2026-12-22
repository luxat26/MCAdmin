import test from 'node:test';
import assert from 'node:assert/strict';
import { handleGlobalKeydown } from '../public/js/admin/core/keyboard-nav.js';

function makeEl(tag, classes = [], style = {}) {
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    disabled: false,
    hidden: false,
    style,
    parentElement: null,
    classList: { contains: (name) => classes.includes(name) },
    getAttribute: () => null,
    focus() { globalThis.document.activeElement = el; },
    append(...nodes) {
      nodes.forEach((node) => { node.parentElement = el; children.push(node); });
    },
    matches(selector) {
      return selector.split(',').some((part) => part.trim() === tag || part.trim() === 'button:not(:disabled)');
    },
    closest(selector) {
      let current = el;
      while (current) {
        if (selector === '.win-modal-backdrop' && current.classList.contains('win-modal-backdrop')) return current;
        current = current.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      return selector.includes('win-modal-backdrop') ? children.filter((node) => node.classList.contains('win-modal-backdrop')) : children;
    }
  };
  return el;
}

function withFakeDom(fn) {
  const previous = globalThis.document;
  const root = makeEl('html');
  globalThis.document = {
    activeElement: null,
    querySelectorAll: (selector) => root.querySelectorAll(selector)
  };
  try { return fn(root); } finally { globalThis.document = previous; }
}

function keyEvent(key, target, shiftKey = false) {
  let prevented = false;
  return { key, target, shiftKey, isComposing: false, preventDefault() { prevented = true; }, get defaultPrevented() { return prevented; } };
}

test('Tab a Shift+Tab cyklí fokus uvnitř nejvyššího modalu', () => withFakeDom((root) => {
  const modal = makeEl('div', ['win-modal-backdrop'], { display: 'flex' });
  const first = makeEl('button');
  const last = makeEl('button');
  modal.append(first, last);
  const outside = makeEl('button');
  root.append(modal, outside);

  document.activeElement = first;
  const forward = keyEvent('Tab', first);
  handleGlobalKeydown(forward);
  assert.equal(document.activeElement, last);
  assert.equal(forward.defaultPrevented, true);

  const wrappedForward = keyEvent('Tab', last);
  handleGlobalKeydown(wrappedForward);
  assert.equal(document.activeElement, first);

  document.activeElement = first;
  handleGlobalKeydown(keyEvent('Tab', first, true));
  assert.equal(document.activeElement, last);

  document.activeElement = outside;
  handleGlobalKeydown(keyEvent('Tab', outside));
  assert.equal(document.activeElement, first);
}));

test('focus trap vybere modal s vyšším computed z-indexem', () => withFakeDom((root) => {
  const lower = makeEl('div', ['win-modal-backdrop'], { display: 'flex', zIndex: '1000' });
  const higher = makeEl('div', ['win-modal-backdrop'], { display: 'flex', zIndex: '10' });
  const lowerButton = makeEl('button');
  const higherButton = makeEl('button');
  lower.append(lowerButton);
  higher.append(higherButton);
  root.append(lower, higher);
  globalThis.window = { getComputedStyle: (modal) => ({ zIndex: modal === higher ? '1200' : modal.style.zIndex }) };

  document.activeElement = higherButton;
  handleGlobalKeydown(keyEvent('Tab', higherButton));
  assert.equal(document.activeElement, higherButton);
  delete globalThis.window;
}));
