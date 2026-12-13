// Minimal DOM / window / localStorage mock shared by lecturer portal UI tests.

/** @param {string} [initialSearch=''] */
export function createMockDom(initialSearch = '') {
  const domMap = new Map();
  const makeClassList = () => ({
    set: new Set(),
    add(c) { this.set.add(c); },
    remove(c) { this.set.delete(c); },
    toggle(c, force) { force === undefined ? (this.set.has(c) ? this.set.delete(c) : this.set.add(c)) : (force ? this.set.add(c) : this.set.delete(c)); },
    contains(c) { return this.set.has(c); },
  });
  const makeEl = (id) => ({
    id, value: '', checked: false, textContent: '', innerHTML: '', className: '', disabled: false,
    placeholder: '', style: { display: '' }, listeners: {}, classList: makeClassList(),
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    removeAttribute(k) { this.attrs.delete(k); },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    querySelectorAll() { return []; },
  });

  const ids = [
    'lecLangCsBtn', 'lecLangEnBtn', 'lecThemeToggleBtn', 'lecLoadingCard', 'lecLoadingText',
    'lecTokenErrorCard', 'lecTokenErrorTitle', 'lecTokenErrorText', 'lecRecoveryForm',
    'lecRecoveryEmailLabel', 'lecRecoveryEmailInput', 'lecRecoveryError', 'lecRecoverySubmitBtn', 'lecRecoveryBackBtn',
    'lecLookupView', 'lecIntroCard', 'lecIntroEyebrow', 'lecIntroTitle', 'lecIntroBody',
    'lecLookupCard', 'lecLookupTitle', 'lecLookupSubtitle', 'lecLookupForm', 'lecHoneypot',
    'lecLookupEmailLabel', 'lecLookupEmailInput', 'lecLookupError', 'lecLookupSubmitBtn',
    'lecMagicSentCard', 'lecMagicSentTitle', 'lecMagicSentText', 'lecTryAnotherEmailBtn',
    'lecFormView', 'lecFormHeader', 'lecFormEyebrow', 'lecFormTitle', 'lecFormSubtitle', 'lecModeBadge',
    'lecRequiredLegend', 'lecErrorBanner', 'lecPortalForm', 'lecProfileContainer', 'lecWorkshopsContainer',
    'lecAddWorkshopBtn', 'lecSubmitBtn', 'lecSuccessCard', 'lecSuccessTitle', 'lecSuccessSubtitle',
    'lecSuccessMailStatus', 'lecSummaryBox', 'lecContinueEditBtn',
  ];
  for (const id of ids) domMap.set(id, makeEl(id));

  const documentMock = {
    title: '',
    readyState: 'complete',
    documentElement: makeEl('html'),
    getElementById: (id) => domMap.get(id) || null,
    createElement: (tag) => makeEl(tag),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const windowMock = {
    location: { href: `http://localhost/lektori${initialSearch}`, search: initialSearch },
    history: { replaceState(_s, _t, nextUrl) { windowMock.location.href = nextUrl; windowMock.location.search = new URL(nextUrl).search; } },
    scrollTo() {},
  };
  const storage = new Map();
  const localStorageMock = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  return { domMap, makeEl, documentMock, windowMock, localStorageMock };
}
