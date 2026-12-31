// =============================================================================
//  Shared by the Liquid Glass select and date field: label and error of the native control, floating popover.
// =============================================================================

export const CHEVRON_SVG = `<svg class="lg-chevron-svg" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6.25L8 10.25L12 6.25" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

let activePopover = null;
let listeningDocument = null;

/**
 * Is the open popover the one of this control?
 * @param {Element} anchor
 * @returns {boolean}
 */
export function isPopoverOpen(anchor) {
  return !!activePopover && activePopover.anchor === anchor;
}

/**
 * Closes any currently open Liquid Glass select or calendar popover.
 */
export function closeAllLiquidPopovers() {
  if (!activePopover) return;
  const { el, anchor, button, onClose } = activePopover;
  activePopover = null;
  anchor.classList.remove('is-open');
  button.setAttribute('aria-expanded', 'false');
  el.remove();
  onClose?.();
}

/**
 * Shows a popover next to its control. Escape closes it and returns the focus to `button`.
 * @param {{ el: HTMLElement, anchor: HTMLElement, button: HTMLElement, onClose?: Function }} popover
 * @param {{ minWidth?: number, minHeight?: number, maxHeight?: number, matchAnchorWidth?: boolean }} size
 */
export function openPopover(popover, size) {
  closeAllLiquidPopovers();
  attachGlobalPopoverListeners();
  const { el, anchor, button } = popover;
  document.body.appendChild(el);
  positionPopover(el, anchor, size);
  anchor.classList.add('is-open');
  button.setAttribute('aria-expanded', 'true');
  activePopover = { ...popover, size };
}

/** Moves the open popover back to its control after the page around it has shifted, e.g. by an error text. */
export function repositionPopover() {
  if (activePopover) positionPopover(activePopover.el, activePopover.anchor, activePopover.size);
}

function attachGlobalPopoverListeners() {
  if (listeningDocument === document) return;
  listeningDocument = document;

  document.addEventListener('pointerdown', (e) => {
    if (!activePopover) return;
    const target = e.target;
    if (activePopover.el.contains(target) || activePopover.anchor.contains(target)) return;
    closeAllLiquidPopovers();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activePopover) {
      const { button } = activePopover;
      closeAllLiquidPopovers();
      button.focus();
    }
  });

  window.addEventListener('resize', closeAllLiquidPopovers, { passive: true });
  window.addEventListener(
    'scroll',
    (e) => {
      if (!activePopover) return;
      if (e.target && activePopover.el.contains(e.target)) return;
      closeAllLiquidPopovers();
    },
    { passive: true, capture: true }
  );
}

function positionPopover(popoverEl, anchorEl, { minWidth = 220, minHeight = 140, maxHeight = 290, matchAnchorWidth = true } = {}) {
  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const gap = 8;

  const width = matchAnchorWidth ? Math.max(rect.width, minWidth) : Math.max(minWidth, Math.min(310, vw - 24));
  const clampedWidth = Math.min(width, vw - 20);

  let left = rect.left;
  if (left + clampedWidth > vw - 10) left = Math.max(10, vw - clampedWidth - 10);
  if (left < 10) left = 10;

  const spaceBelow = vh - rect.bottom - gap - 12;
  const spaceAbove = rect.top - gap - 12;
  const openUp = spaceBelow < 210 && spaceAbove > spaceBelow;
  // On a low screen the popover rather covers its control than leaves the window (#387).
  const available = Math.min(vh - 2 * gap, Math.max(minHeight, Math.min(maxHeight, openUp ? spaceAbove : spaceBelow)));
  const furthest = vh - gap - available;

  popoverEl.style.width = `${Math.round(clampedWidth)}px`;
  popoverEl.style.left = `${Math.round(left)}px`;
  popoverEl.style.setProperty('--lg-pop-max-h', `${Math.round(available)}px`);

  if (openUp) {
    popoverEl.classList.add('is-top');
    popoverEl.style.bottom = `${Math.round(Math.max(gap, Math.min(vh - rect.top + gap, furthest)))}px`;
    popoverEl.style.top = 'auto';
  } else {
    popoverEl.classList.remove('is-top');
    popoverEl.style.top = `${Math.round(Math.max(gap, Math.min(rect.bottom + gap, furthest)))}px`;
    popoverEl.style.bottom = 'auto';
  }
}

/**
 * Gives the visible control the name, the error text and the label clicks of the hidden native one.
 * @param {HTMLElement} nativeEl
 * @param {HTMLElement} control
 * @param {() => void} onLabelClick
 * @returns {string} id of the label, or ''
 */
export function linkLabel(nativeEl, control, onLabelClick) {
  control.setAttribute('aria-describedby', `err-${nativeEl.name}`);
  if (nativeEl.getAttribute('required') !== null) control.setAttribute('aria-required', 'true');
  const label = nativeEl.id ? document.querySelector(`label[for="${nativeEl.id}"]`) : null;
  if (!label) return '';
  if (!label.id) label.setAttribute('id', `${nativeEl.id}-label`);
  control.setAttribute('aria-labelledby', label.id);
  if (label.dataset.lgLabelBound !== '1') {
    label.dataset.lgLabelBound = '1';
    label.addEventListener('click', (e) => {
      e.preventDefault();
      onLabelClick();
    });
  }
  return label.id;
}
