// =============================================================================
//  Liquid Glass Custom Form Controls (Select Dropdowns & Date Picker)
//  Progressively enhances native <select> and <input type="date"> while keeping
//  native form elements synced for validation, submission, and unit tests.
// =============================================================================

import { CHEVRON_SVG, closeAllLiquidPopovers, isPopoverOpen, linkLabel, openPopover } from './liquid-shared.js';
import { enhanceSingleDateInput } from './liquid-date.js';

export { closeAllLiquidPopovers } from './liquid-shared.js';
export { formatIsoToCzechDate, parseFlexibleDateToIso } from './liquid-date.js';

const CHECK_SVG = `<svg class="lg-check-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.25 8.5L6.5 11.75L12.75 4.75" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function syncSelectTriggerDisplay(selectEl, triggerBtn) {
  const selectedOpt = selectEl.options[selectEl.selectedIndex];
  const hasValue = Boolean(selectEl.value);
  const placeholderOpt = Array.from(selectEl.options).find((o) => o.value === '');
  const labelText = hasValue && selectedOpt ? selectedOpt.textContent : (placeholderOpt?.textContent || 'Vyberte možnost…');

  const textSpan = triggerBtn.querySelector('.lg-select-value');
  if (textSpan) textSpan.textContent = labelText;
  triggerBtn.classList.toggle('is-placeholder', !hasValue);
  triggerBtn.classList.toggle('has-error', selectEl.classList.contains('has-error'));
}

function openSelectPopover(selectEl, triggerBtn) {
  if (triggerBtn.disabled) return;
  if (isPopoverOpen(triggerBtn)) {
    closeAllLiquidPopovers();
    return;
  }

  const options = Array.from(selectEl.options).filter((o) => !(o.disabled && o.value === ''));
  const popover = document.createElement('div');
  popover.className = 'lg-popover lg-select-popover';
  popover.setAttribute('role', 'listbox');
  popover.setAttribute('id', `${selectEl.id}-listbox`);
  popover.setAttribute('aria-labelledby', triggerBtn.getAttribute('aria-labelledby') || '');

  const list = document.createElement('div');
  list.className = 'lg-select-list';
  popover.appendChild(list);

  /** The nearest option that can be chosen, going round from `from` in the direction `dir`; -1 when there is none. */
  const findEnabled = (from, dir) => {
    for (let i = 1; i <= options.length; i++) {
      const idx = (from + dir * i + options.length * 2) % options.length;
      if (!options[idx].disabled) return idx;
    }
    return -1;
  };
  let highlightedIndex = options.findIndex((o) => o.value === selectEl.value && !o.disabled);
  if (highlightedIndex < 0) highlightedIndex = findEnabled(-1, 1);

  const highlight = (idx) => {
    highlightedIndex = idx;
    [...list.children].forEach((el, i) => el.classList.toggle('is-highlighted', i === idx));
    if (idx >= 0) triggerBtn.setAttribute('aria-activedescendant', list.children[idx].id);
  };

  const renderOptions = () => {
    list.innerHTML = '';
    options.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lg-select-option';
      const isSelected = opt.value === selectEl.value && selectEl.value !== '';
      if (isSelected) btn.classList.add('is-selected');
      btn.setAttribute('role', 'option');
      btn.setAttribute('id', `${selectEl.id}-option-${idx}`);
      btn.tabIndex = -1;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      if (opt.disabled) btn.disabled = true;

      const label = document.createElement('span');
      label.className = 'lg-select-option-label';
      label.textContent = opt.textContent;
      btn.appendChild(label);

      if (isSelected) {
        const iconWrap = document.createElement('span');
        iconWrap.className = 'lg-select-option-check';
        iconWrap.innerHTML = CHECK_SVG;
        btn.appendChild(iconWrap);
      }

      // Only a real move: a list opened by keyboard under a resting mouse keeps its highlighted option.
      btn.addEventListener('mousemove', (e) => { if ((e.movementX || e.movementY) && !opt.disabled) highlight(idx); });

      btn.addEventListener('click', () => {
        selectEl.value = opt.value;
        syncSelectTriggerDisplay(selectEl, triggerBtn);
        selectEl.dispatchEvent(new Event('input', { bubbles: true }));
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        closeAllLiquidPopovers();
        triggerBtn.focus();
      });

      list.appendChild(btn);
    });
  };

  renderOptions();
  highlight(highlightedIndex);

  const moves = {
    ArrowDown: () => findEnabled(highlightedIndex, 1),
    ArrowUp: () => findEnabled(highlightedIndex, -1),
    Home: () => findEnabled(-1, 1),
    End: () => findEnabled(options.length, -1),
  };
  const onKeyDown = (e) => {
    if (moves[e.key]) {
      e.preventDefault();
      highlight(moves[e.key]());
      list.children[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      list.children[highlightedIndex]?.click();
    } else if (e.key === 'Tab') {
      closeAllLiquidPopovers();
    }
  };
  triggerBtn.addEventListener('keydown', onKeyDown);

  openPopover({
    el: popover,
    anchor: triggerBtn,
    button: triggerBtn,
    onClose: () => {
      triggerBtn.removeEventListener('keydown', onKeyDown);
      triggerBtn.removeAttribute('aria-activedescendant');
    }
  }, { minWidth: 200, maxHeight: 280, matchAnchorWidth: true });

  requestAnimationFrame(() => {
    popover.classList.add('is-visible');
    list.children[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' });
  });
}

function enhanceSingleSelect(selectEl) {
  if (!selectEl || selectEl.dataset.lgEnhanced === '1') return;
  selectEl.dataset.lgEnhanced = '1';
  selectEl.classList.add('lg-native-hidden');
  selectEl.tabIndex = -1;
  selectEl.setAttribute('aria-hidden', 'true');

  const wrap = document.createElement('div');
  wrap.className = 'lg-select-wrap';
  selectEl.parentNode.insertBefore(wrap, selectEl);
  wrap.appendChild(selectEl);

  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'lg-select-trigger';
  triggerBtn.setAttribute('role', 'combobox');
  triggerBtn.setAttribute('aria-haspopup', 'listbox');
  triggerBtn.setAttribute('aria-controls', `${selectEl.id}-listbox`);
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerBtn.innerHTML = `<span class="lg-select-value"></span><span class="lg-select-chevron">${CHEVRON_SVG}</span>`;
  wrap.appendChild(triggerBtn);

  syncSelectTriggerDisplay(selectEl, triggerBtn);

  triggerBtn.addEventListener('click', () => openSelectPopover(selectEl, triggerBtn));
  triggerBtn.addEventListener('keydown', (e) => {
    if (!isPopoverOpen(triggerBtn) && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      openSelectPopover(selectEl, triggerBtn);
    }
  });

  linkLabel(selectEl, triggerBtn, () => {
    triggerBtn.focus();
    openSelectPopover(selectEl, triggerBtn);
  });

  selectEl._lgSync = () => {
    triggerBtn.disabled = selectEl.disabled;
    if (selectEl.disabled && isPopoverOpen(triggerBtn)) closeAllLiquidPopovers();
    syncSelectTriggerDisplay(selectEl, triggerBtn);
  };
  selectEl._lgSetError = (flag) => {
    triggerBtn.classList.toggle('has-error', Boolean(flag));
    triggerBtn.setAttribute('aria-invalid', String(Boolean(flag)));
  };
}

/**
 * Progressively enhances all <select.field-select> and <input[type="date"].field-input>
 * inside the given container into cohesive Liquid Glass controls.
 * @param {ParentNode} [root=document]
 */
export function enhanceLiquidControls(root = typeof document !== 'undefined' ? document : null) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('select.field-select').forEach(enhanceSingleSelect);
  root.querySelectorAll('input[type="date"].field-input').forEach(enhanceSingleDateInput);
}

/**
 * Re-syncs all enhanced Liquid Glass controls from their underlying native elements (e.g. after form.reset()).
 * @param {ParentNode} [root=document]
 */
export function syncLiquidControls(root = typeof document !== 'undefined' ? document : null) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('[data-lg-enhanced="1"]').forEach((el) => {
    if (typeof el._lgSync === 'function') el._lgSync();
  });
}

/**
 * Mirrors error highlight state onto an enhanced Liquid Glass control wrapper.
 * @param {Element|null} nativeEl
 * @param {boolean} hasError
 */
export function syncLiquidControlError(nativeEl, hasError) {
  if (nativeEl && typeof nativeEl._lgSetError === 'function') {
    nativeEl._lgSetError(hasError);
  }
}

/**
 * Error of what the visitor typed into an enhanced control and what cannot be sent, or '' (#385).
 * @param {Element|null|undefined} nativeEl
 * @returns {string}
 */
export function getLiquidControlError(nativeEl) {
  return nativeEl?._lgGetError?.() || '';
}
