// ==========================================================================
//  MCAdmin Core: Mobile Back-Navigation Stack (History API) – Issue #83
// ==========================================================================

/**
 * Why: on mobile the system Back button / back gesture used to leave `/admin`
 * entirely instead of closing the topmost UI layer. This module keeps a LIFO
 * stack of "closable" layers (modals, desktop windows, kiosk mobile detail,
 * admin sub-tabs); each `pushNavStep()` adds one `history.pushState()` entry
 * tagged with the stack depth it represents.
 *
 * On `popstate` the stack is reconciled against `history.state.mcNavDepth`
 * rather than against a count of events: every layer above the depth we landed
 * on is closed. That is self-correcting by construction — it does not care how
 * many `popstate` events a single `history.go(-n)` raises, it survives a
 * reload or a traversal past the end of the history, and Forward cannot close
 * anything because the target depth is then higher than the stack.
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

/**
 * Identifies the entries this page load pushed. History entries survive a
 * reload while the stack does not, so a depth tagged by an earlier page load
 * says nothing about what is open now and is read as depth 0 — otherwise a
 * leftover higher depth would make the first Back press do nothing.
 */
const NAV_SESSION_ID = `mcnav-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** @type {Array<{ key: string, close: () => void }>} */
const navStack = [];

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
    window.history.pushState(
      { mcNavSession: NAV_SESSION_ID, mcNavDepth: navStack.length },
      '',
      window.location?.href
    );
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
    window.history.go(-removed);
  }
}

/** Depth stored in a history entry; 0 for entries of another page load or without a tag. */
function depthOf(state) {
  const depth = state?.mcNavSession === NAV_SESSION_ID ? Number(state.mcNavDepth) : 0;
  return Number.isFinite(depth) && depth > 0 ? depth : 0;
}

/**
 * Resolves once the rewind requested by `dropNavStep()` has landed. `history.go()` is asynchronous,
 * so a layer or tab opened right after closing another one would be closed again by its `popstate`.
 * @returns {Promise<void>}
 */
export async function whenNavSettled() {
  const deadline = Date.now() + 500;
  while (typeof window !== 'undefined' && window.history && depthOf(window.history.state) > navStack.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * Forgets the whole stack without touching history (used on logout, where the
 * admin workspace is torn down anyway).
 */
export function clearNavSteps() {
  navStack.length = 0;
}

/**
 * Reconciles the stack with the history entry we landed on: closes every layer
 * above `history.state.mcNavDepth`, topmost first. A plain Back closes one
 * layer; a traversal that skips several closes several; a `history.go()` from
 * `dropNavStep()` closes nothing, because the stack was trimmed before the
 * jump; Forward closes nothing, because the target depth is higher.
 * @param {{ state?: { mcNavSession?: string, mcNavDepth?: number } | null }} [event]
 */
function onPopState(event) {
  const targetDepth = depthOf(event?.state);
  while (navStack.length > targetDepth) {
    const entry = navStack.pop();
    if (!entry) break;
    try {
      entry.close();
    } catch (err) {
      if (typeof console !== 'undefined') console.error('[mobile-nav] close failed', entry.key, err);
    }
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
