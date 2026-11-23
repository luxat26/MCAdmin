// ==========================================================================
//  MCAdmin Core: Mobile Back-Navigation Stack (History API) – Issue #83
// ==========================================================================

/**
 * Why: on mobile the system Back button / back gesture used to leave `/admin`
 * entirely instead of closing the topmost UI layer. This module keeps a LIFO
 * stack of "closable" layers (modals, desktop windows, kiosk mobile detail,
 * admin sub-tabs); each `pushNavStep()` adds one `history.pushState()` entry,
 * and `popstate` closes exactly one layer per Back press.
 *
 * Desktop is untouched on purpose: `pushNavStep()` is a no-op above the mobile
 * breakpoint, so no history entries are created and no navigation loops or
 * duplicate reloads can appear (ADR-005, Issue #83 acceptance criteria).
 *
 * When the stack is empty nothing is intercepted, so Back then leaves `/admin`
 * normally — the page is never turned into a history trap.
 */

/** Mobile breakpoint, kept in sync with the `<= 900px` layout `@media` blocks in `win98.css`. */
export const MOBILE_NAV_MAX_WIDTH = 900;

/** @type {Array<{ key: string, close: () => void }>} */
const navStack = [];

/**
 * Number of upcoming `popstate` events that our own `history.go()` calls will
 * raise while unwinding UI-initiated closes, and which must not close another
 * layer. One traversal raises exactly one `popstate` no matter how many entries
 * it skips, so this counts `history.go()` calls — not entries removed.
 */
let pendingSelfPops = 0;
let popstateBound = false;

/**
 * True when the viewport is narrow enough for the mobile layout.
 * @returns {boolean}
 */
export function isMobileNavViewport() {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return !!window.matchMedia(`(max-width: ${MOBILE_NAV_MAX_WIDTH}px)`).matches;
  }
  return Number(window.innerWidth) > 0 && Number(window.innerWidth) <= MOBILE_NAV_MAX_WIDTH;
}

/**
 * Keys currently on the stack, bottom-up. Exposed for tests and debugging.
 * @returns {string[]}
 */
export function getNavStackKeys() {
  return navStack.map((entry) => entry.key);
}

/**
 * Registers an open UI layer so the next Back press closes it instead of
 * leaving the page. No-op on desktop and for a key that is already registered.
 * @param {string} key Stable identifier of the layer, e.g. `modal:colModalBackdrop`.
 * @param {() => void} close Closes the layer; must not itself push a new step.
 */
export function pushNavStep(key, close) {
  if (!key || typeof close !== 'function') return;
  if (!isMobileNavViewport()) return;
  if (navStack.some((entry) => entry.key === key)) return;
  navStack.push({ key, close });
  if (typeof window !== 'undefined' && window.history?.pushState) {
    window.history.pushState({ mcNavDepth: navStack.length }, '', window.location?.href);
  }
}

/**
 * Drops a layer that the UI closed on its own (title-bar X, Cancel, Escape),
 * rewinding the matching history entries so Back stays in sync. Layers opened
 * above `key` are dropped too, because they can no longer be reached.
 * @param {string} key
 */
export function dropNavStep(key) {
  const index = navStack.findIndex((entry) => entry.key === key);
  if (index === -1) return;
  const removed = navStack.length - index;
  navStack.splice(index);
  if (typeof window !== 'undefined' && window.history?.go) {
    pendingSelfPops += 1;
    window.history.go(-removed);
  }
}

/**
 * Forgets the whole stack without touching history (used on logout, where the
 * admin workspace is torn down anyway).
 */
export function clearNavSteps() {
  navStack.length = 0;
  pendingSelfPops = 0;
}

/**
 * Handles one Back press: closes the topmost registered layer, or lets the
 * browser navigate away when nothing is open.
 */
function onPopState() {
  if (pendingSelfPops > 0) {
    pendingSelfPops -= 1;
    return;
  }
  const entry = navStack.pop();
  if (!entry) return;
  try {
    entry.close();
  } catch (err) {
    if (typeof console !== 'undefined') console.error('[mobile-nav] close failed', entry.key, err);
  }
}

/**
 * Binds the single `popstate` listener. Safe to call more than once.
 */
export function initMobileHistoryNav() {
  if (popstateBound) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('popstate', onPopState);
  popstateBound = true;
}
