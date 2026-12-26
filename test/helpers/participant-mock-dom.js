// Minimal DOM that runs the real public form page (/f/:slug) in Node: parses participant.html and the markup
// its modules render, supports the selectors they use, event bubbling and native form control semantics.
import fs from 'node:fs';

const VOID_TAGS = new Set(['input', 'meta', 'link', 'img', 'br', 'hr', 'path', 'rect']);
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const unescapeHtml = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m]);
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** Grows with every change of the tree, so that lookups by name can be cached. */
let revision = 0;
let parsesPicker = false;
let focused = null;

/** Compiles a selector list (tag, .class, #id, [attr], [attr="value"]; no combinators). */
const compiled = new Map();
function compile(selector) {
  if (!compiled.has(selector)) {
    compiled.set(selector, selector.split(',').map((part) => {
      const [, tag, rest] = part.trim().match(/^([a-z0-9]*)(.*)$/i);
      const tests = [...rest.matchAll(/\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)].map(([, cls, id, attr, val]) => {
        if (cls) return (e) => e.classes.has(cls);
        if (id) return (e) => e.id === id;
        const read = attr.startsWith('data-') ? (e) => e.dataset[camel(attr.slice(5))] : (e) => e.attrs[attr];
        return val === undefined ? (e) => read(e) !== undefined : (e) => read(e) === val;
      });
      return { tag: tag.toUpperCase(), tests };
    }));
  }
  return compiled.get(selector);
}

class MiniElement {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), attrs: {}, nodes: [], parentNode: null, listeners: {}, dataset: {}, classes: new Set(), disabled: false, checked: false });
    this.style = { setProperty() {} };
    const { classes } = this;
    this.classList = {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => { if (on) classes.add(c); else classes.delete(c); return on; },
    };
  }

  get id() { return this.attrs.id || ''; }
  get name() { return this.attrs.name || ''; }
  get type() { return this.attrs.type || { INPUT: 'text', SELECT: 'select-one', TEXTAREA: 'textarea' }[this.tagName]; }
  set type(v) { this.attrs.type = v; }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c)); }
  get children() { return this.nodes.filter((n) => n instanceof MiniElement); }
  get textContent() { return this.nodes.map((n) => (n instanceof MiniElement ? n.textContent : n)).join(''); }
  set textContent(v) { this.nodes = [String(v)]; }
  get innerHTML() { return this.html ?? ''; }

  set innerHTML(html) {
    this.html = html;
    this.nodes = [];
    revision += 1;
    // The default bed map has hundreds of nodes and is redrawn all the time: only tests that click in it parse it.
    if (parsesPicker || this.id !== 'accommodationPickerRoot') parseInto(this, html);
  }

  get options() { return this.tagName === 'SELECT' ? this.descendants().filter((e) => e.tagName === 'OPTION') : undefined; }
  get selectedIndex() { return this.selected ?? this.options.findIndex((o) => 'selected' in o.attrs); }

  get value() {
    if (this.tagName === 'SELECT') return this.options[this.selectedIndex]?.value ?? '';
    return this.tagName === 'OPTION' ? this.attrs.value ?? this.textContent : this.rawValue ?? this.attrs.value ?? '';
  }

  set value(v) {
    // Like a browser: a select takes only an exact option value, otherwise nothing stays selected.
    if (this.tagName === 'SELECT') this.selected = this.options.findIndex((o) => o.value === String(v));
    else this.rawValue = String(v);
  }

  get elements() {
    if (this.controls?.revision !== revision) {
      const map = new Map();
      for (const e of this.walk()) {
        if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.tagName)) continue;
        for (const key of [e.attrs.name, e.attrs.id]) if (key && !map.has(key)) map.set(key, e);
      }
      this.controls = { revision, map };
    }
    const { map } = this.controls;
    return new Proxy({}, { get: (_, key) => map.get(key) });
  }

  * walk() {
    for (const node of this.nodes) {
      if (!(node instanceof MiniElement)) continue;
      yield node;
      yield* node.walk();
    }
  }

  find(test) {
    for (const el of this.walk()) if (test(el)) return el;
    return undefined;
  }

  descendants() { return [...this.walk()]; }

  setAttribute(k, v) {
    if (k === 'class') this.className = v;
    else this.attrs[k] = String(v);
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
  }

  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }

  insertBefore(node, ref) {
    node.remove();
    node.parentNode = this;
    revision += 1;
    this.nodes.splice(ref ? this.nodes.indexOf(ref) : this.nodes.length, 0, node);
    return node;
  }

  appendChild(node) { return this.insertBefore(node, null); }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }

  after(node) {
    node.remove();
    this.parentNode.insertBefore(node, this.parentNode.nodes[this.parentNode.nodes.indexOf(this) + 1]);
  }

  insertAdjacentElement(where, node) {
    if (where !== 'afterend') throw new Error(`Unsupported position ${where}`);
    this.after(node);
  }

  remove() {
    if (this.parentNode) this.parentNode.nodes = this.parentNode.nodes.filter((n) => n !== this);
    this.parentNode = null;
    revision += 1;
  }

  // Like a browser: a disabled control takes neither the focus nor a click, and the field losing the focus is told.
  focus() {
    if (this.disabled || focused === this) return;
    const previous = focused;
    focused = this;
    previous?.dispatchEvent({ type: 'blur' });
  }

  click() { if (!this.disabled) this.dispatchEvent({ type: 'click', bubbles: true }); }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, width: 0 }; }
  scrollIntoView() {}
  contains(el) { return el === this || this.descendants().includes(el); }

  matches(selector) {
    return compile(selector).some(({ tag, tests }) => (!tag || tag === this.tagName) && tests.every((matches) => matches(this)));
  }

  querySelectorAll(selector) { return this.descendants().filter((e) => e.matches(selector)); }
  querySelector(selector) { return this.find((e) => e.matches(selector)) || null; }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
  // Like a browser: the same listener is registered only once.
  addEventListener(type, fn) { if (!(this.listeners[type] ||= []).includes(fn)) this.listeners[type].push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((x) => x !== fn); }

  dispatchEvent({ type, bubbles, key }) {
    const event = { type, bubbles, key, target: this, preventDefault() {} };
    for (let el = this; el; el = bubbles ? el.parentNode : null) for (const fn of [...(el.listeners[type] || [])]) fn(event);
    return true;
  }

  reset() {
    for (const el of this.descendants()) {
      el.checked = false;
      el.selected = undefined;
      if (el.type !== 'hidden') el.rawValue = undefined; // a hidden input keeps its value on reset
    }
  }
}

function parseInto(root, html) {
  let parent = root;
  const source = String(html).replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, '');
  for (const [, close, tag, attrText, text] of source.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|[^>"])*)>|([^<]+)/gi)) {
    if (text !== undefined) {
      if (text.trim()) parent.nodes.push(unescapeHtml(text));
      continue;
    }
    if (close) {
      if (parent !== root) parent = parent.parentNode;
      continue;
    }
    const el = new MiniElement(tag);
    for (const [, name, value = ''] of attrText.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(name, unescapeHtml(value));
    el.disabled = 'disabled' in el.attrs;
    parent.appendChild(el);
    if (!VOID_TAGS.has(tag.toLowerCase())) parent = el;
  }
}

/** Builds a document from the real participant.html; `parsePicker` also builds the controls of the bed map. */
export function createParticipantDocument({ parsePicker = false } = {}) {
  parsesPicker = parsePicker;
  focused = null;
  const root = new MiniElement('document');
  parseInto(root, fs.readFileSync(new URL('../../public/participant.html', import.meta.url), 'utf8'));
  return {
    get activeElement() { return focused; },
    documentElement: root.querySelector('html'),
    body: root.querySelector('body'),
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => root.find((e) => e.attrs.id === id) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: (type, fn) => root.addEventListener(type, fn),
  };
}
