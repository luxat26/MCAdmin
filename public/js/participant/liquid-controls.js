// =============================================================================
//  Liquid Glass Custom Form Controls (Select Dropdowns & Date Picker)
//  Progressively enhances native <select> and <input type="date"> while keeping
//  native form elements synced for validation, submission, and unit tests.
// =============================================================================

const CZECH_MONTHS = [
  'Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen',
  'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'
];
const CZECH_WEEKDAYS = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];

const CHEVRON_SVG = `<svg class="lg-chevron-svg" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6.25L8 10.25L12 6.25" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CHECK_SVG = `<svg class="lg-check-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.25 8.5L6.5 11.75L12.75 4.75" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CALENDAR_SVG = `<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="3" stroke="currentColor" stroke-width="1.7"/><path d="M3 8.5H17M6.8 2.8V5.4M13.2 2.8V5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;

let activePopover = null;
let globalListenersAttached = false;

/**
 * Formats an ISO date string (YYYY-MM-DD) into Czech display format (DD. MM. RRRR).
 * @param {string} iso
 * @returns {string}
 */
export function formatIsoToCzechDate(iso) {
  const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${m[3]}. ${m[2]}. ${m[1]}`;
}

/**
 * Parses Czech (D.M.RRRR / DD. MM. RRRR) or ISO (RRRR-MM-DD) date input into valid YYYY-MM-DD, or ''.
 * @param {string} raw
 * @returns {string}
 */
export function parseFlexibleDateToIso(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  let y = 0;
  let mo = 0;
  let d = 0;

  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const czMatch = str.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/);
  if (isoMatch) {
    y = Number(isoMatch[1]);
    mo = Number(isoMatch[2]);
    d = Number(isoMatch[3]);
  } else if (czMatch) {
    d = Number(czMatch[1]);
    mo = Number(czMatch[2]);
    y = Number(czMatch[3]);
  } else {
    return '';
  }

  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Closes any currently open Liquid Glass select or calendar popover.
 */
export function closeAllLiquidPopovers() {
  if (!activePopover) return;
  const { el, anchor, onClose } = activePopover;
  activePopover = null;
  if (anchor) {
    anchor.classList.remove('is-open');
    anchor.setAttribute('aria-expanded', 'false');
  }
  if (el && el.parentNode) {
    el.parentNode.removeChild(el);
  }
  if (typeof onClose === 'function') onClose();
}

function attachGlobalPopoverListeners() {
  if (globalListenersAttached || typeof document === 'undefined' || typeof window === 'undefined') return;
  globalListenersAttached = true;

  document.addEventListener('pointerdown', (e) => {
    if (!activePopover) return;
    const target = e.target;
    if (activePopover.el.contains(target) || activePopover.anchor.contains(target)) return;
    closeAllLiquidPopovers();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activePopover) {
      const anchor = activePopover.anchor;
      closeAllLiquidPopovers();
      anchor?.focus?.();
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

function positionPopover(popoverEl, anchorEl, { minWidth = 220, maxHeight = 290, matchAnchorWidth = true } = {}) {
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
  const available = Math.max(140, Math.min(maxHeight, openUp ? spaceAbove : spaceBelow));

  popoverEl.style.width = `${Math.round(clampedWidth)}px`;
  popoverEl.style.left = `${Math.round(left)}px`;
  popoverEl.style.setProperty('--lg-pop-max-h', `${Math.round(available)}px`);

  if (openUp) {
    popoverEl.classList.add('is-top');
    popoverEl.style.bottom = `${Math.round(vh - rect.top + gap)}px`;
    popoverEl.style.top = 'auto';
  } else {
    popoverEl.classList.remove('is-top');
    popoverEl.style.top = `${Math.round(rect.bottom + gap)}px`;
    popoverEl.style.bottom = 'auto';
  }
}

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
  if (activePopover && activePopover.anchor === triggerBtn) {
    closeAllLiquidPopovers();
    return;
  }
  closeAllLiquidPopovers();
  attachGlobalPopoverListeners();

  const options = Array.from(selectEl.options).filter((o) => !(o.disabled && o.value === ''));
  const popover = document.createElement('div');
  popover.className = 'lg-popover lg-select-popover';
  popover.setAttribute('role', 'listbox');

  const list = document.createElement('div');
  list.className = 'lg-select-list';
  popover.appendChild(list);

  let highlightedIndex = Math.max(0, options.findIndex((o) => o.value === selectEl.value));

  const renderOptions = () => {
    list.innerHTML = '';
    options.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lg-select-option';
      const isSelected = opt.value === selectEl.value && selectEl.value !== '';
      if (isSelected) btn.classList.add('is-selected');
      if (idx === highlightedIndex) btn.classList.add('is-highlighted');
      btn.setAttribute('role', 'option');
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

      btn.addEventListener('mouseenter', () => {
        highlightedIndex = idx;
        list.querySelectorAll('.lg-select-option').forEach((el, i) => el.classList.toggle('is-highlighted', i === idx));
      });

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
  document.body.appendChild(popover);
  positionPopover(popover, triggerBtn, { minWidth: 200, maxHeight: 280, matchAnchorWidth: true });

  triggerBtn.classList.add('is-open');
  triggerBtn.setAttribute('aria-expanded', 'true');

  const onKeyDown = (e) => {
    if (!options.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      highlightedIndex = (highlightedIndex + 1) % options.length;
      renderOptions();
      list.children[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      highlightedIndex = (highlightedIndex - 1 + options.length) % options.length;
      renderOptions();
      list.children[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      list.children[highlightedIndex]?.click();
    } else if (e.key === 'Tab') {
      closeAllLiquidPopovers();
    }
  };
  triggerBtn.addEventListener('keydown', onKeyDown);

  activePopover = {
    el: popover,
    anchor: triggerBtn,
    onClose: () => triggerBtn.removeEventListener('keydown', onKeyDown)
  };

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
  triggerBtn.setAttribute('aria-haspopup', 'listbox');
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerBtn.innerHTML = `<span class="lg-select-value"></span><span class="lg-select-chevron">${CHEVRON_SVG}</span>`;
  wrap.appendChild(triggerBtn);

  syncSelectTriggerDisplay(selectEl, triggerBtn);

  triggerBtn.addEventListener('click', () => openSelectPopover(selectEl, triggerBtn));
  triggerBtn.addEventListener('keydown', (e) => {
    if (!activePopover && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      openSelectPopover(selectEl, triggerBtn);
    }
  });

  if (selectEl.id) {
    const label = document.querySelector(`label[for="${selectEl.id}"]`);
    if (label && label.dataset.lgLabelBound !== '1') {
      label.dataset.lgLabelBound = '1';
      label.addEventListener('click', (e) => {
        e.preventDefault();
        triggerBtn.focus();
        openSelectPopover(selectEl, triggerBtn);
      });
    }
  }

  selectEl._lgSync = () => syncSelectTriggerDisplay(selectEl, triggerBtn);
  selectEl._lgSetError = (flag) => triggerBtn.classList.toggle('has-error', Boolean(flag));
}

function openDatePopover(nativeInput, wrapEl, displayInput) {
  if (activePopover && activePopover.anchor === wrapEl) {
    closeAllLiquidPopovers();
    return;
  }
  closeAllLiquidPopovers();
  attachGlobalPopoverListeners();

  const now = new Date();
  const currentIso = parseFlexibleDateToIso(nativeInput.value);
  let viewYear = currentIso ? Number(currentIso.slice(0, 4)) : (nativeInput.name === 'birth_date' ? 2006 : now.getFullYear());
  let viewMonth = currentIso ? Number(currentIso.slice(5, 7)) - 1 : now.getMonth();
  let mode = 'days'; // 'days' | 'years'

  const popover = document.createElement('div');
  popover.className = 'lg-popover lg-calendar-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Výběr data');

  const commitDate = (iso) => {
    nativeInput.value = iso;
    displayInput.value = formatIsoToCzechDate(iso);
    nativeInput.dispatchEvent(new Event('input', { bubbles: true }));
    nativeInput.dispatchEvent(new Event('change', { bubbles: true }));
    closeAllLiquidPopovers();
    displayInput.focus();
  };

  const renderCalendar = () => {
    popover.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'lg-cal-header';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'lg-cal-nav-btn';
    prevBtn.setAttribute('aria-label', 'Předchozí měsíc');
    prevBtn.textContent = '‹';
    prevBtn.addEventListener('click', () => {
      if (mode === 'years') { mode = 'days'; }
      else {
        viewMonth -= 1;
        if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
      }
      renderCalendar();
    });

    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'lg-cal-title-btn';
    titleBtn.innerHTML = `<span>${CZECH_MONTHS[viewMonth]} ${viewYear}</span>${CHEVRON_SVG}`;
    titleBtn.classList.toggle('is-year-mode', mode === 'years');
    titleBtn.addEventListener('click', () => {
      mode = mode === 'days' ? 'years' : 'days';
      renderCalendar();
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'lg-cal-nav-btn';
    nextBtn.setAttribute('aria-label', 'Další měsíc');
    nextBtn.textContent = '›';
    nextBtn.addEventListener('click', () => {
      if (mode === 'years') { mode = 'days'; }
      else {
        viewMonth += 1;
        if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
      }
      renderCalendar();
    });

    header.append(prevBtn, titleBtn, nextBtn);
    popover.appendChild(header);

    if (mode === 'years') {
      const yearGrid = document.createElement('div');
      yearGrid.className = 'lg-cal-year-grid';
      const maxYear = now.getFullYear() + 2;
      for (let y = maxYear; y >= 1935; y--) {
        const yb = document.createElement('button');
        yb.type = 'button';
        yb.className = 'lg-cal-year-btn';
        if (y === viewYear) yb.classList.add('is-selected');
        yb.textContent = String(y);
        yb.addEventListener('click', () => {
          viewYear = y;
          mode = 'days';
          renderCalendar();
        });
        yearGrid.appendChild(yb);
      }
      popover.appendChild(yearGrid);
      requestAnimationFrame(() => {
        yearGrid.querySelector('.is-selected')?.scrollIntoView?.({ block: 'center' });
      });
    } else {
      const weekRow = document.createElement('div');
      weekRow.className = 'lg-cal-weekdays';
      CZECH_WEEKDAYS.forEach((wd) => {
        const sp = document.createElement('span');
        sp.textContent = wd;
        weekRow.appendChild(sp);
      });
      popover.appendChild(weekRow);

      const grid = document.createElement('div');
      grid.className = 'lg-cal-days-grid';
      const firstDayJs = new Date(viewYear, viewMonth, 1).getDay();
      const offset = (firstDayJs + 6) % 7; // Monday = 0
      const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
      const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const selectedIso = parseFlexibleDateToIso(nativeInput.value);

      for (let i = 0; i < offset; i++) {
        const blank = document.createElement('span');
        blank.className = 'lg-cal-day-empty';
        grid.appendChild(blank);
      }

      for (let day = 1; day <= daysInMonth; day++) {
        const iso = `${String(viewYear).padStart(4, '0')}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const db = document.createElement('button');
        db.type = 'button';
        db.className = 'lg-cal-day-btn';
        if (iso === todayIso) db.classList.add('is-today');
        if (iso === selectedIso) db.classList.add('is-selected');
        db.textContent = String(day);
        db.addEventListener('click', () => commitDate(iso));
        grid.appendChild(db);
      }
      popover.appendChild(grid);
    }

    const footer = document.createElement('div');
    footer.className = 'lg-cal-footer';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'lg-cal-foot-btn';
    clearBtn.textContent = 'Vymazat';
    clearBtn.addEventListener('click', () => commitDate(''));

    const todayBtn = document.createElement('button');
    todayBtn.type = 'button';
    todayBtn.className = 'lg-cal-foot-btn is-accent';
    todayBtn.textContent = 'Dnes';
    todayBtn.addEventListener('click', () => {
      const t = new Date();
      commitDate(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`);
    });
    footer.append(clearBtn, todayBtn);
    popover.appendChild(footer);
  };

  renderCalendar();
  document.body.appendChild(popover);
  positionPopover(popover, wrapEl, { minWidth: 296, maxHeight: 360, matchAnchorWidth: false });
  wrapEl.classList.add('is-open');

  activePopover = { el: popover, anchor: wrapEl, onClose: null };
  requestAnimationFrame(() => popover.classList.add('is-visible'));
}

function enhanceSingleDateInput(nativeInput) {
  if (!nativeInput || nativeInput.dataset.lgEnhanced === '1') return;
  nativeInput.dataset.lgEnhanced = '1';
  nativeInput.classList.add('lg-native-hidden');
  nativeInput.tabIndex = -1;
  nativeInput.setAttribute('aria-hidden', 'true');

  const wrap = document.createElement('div');
  wrap.className = 'lg-date-wrap';
  nativeInput.parentNode.insertBefore(wrap, nativeInput);
  wrap.appendChild(nativeInput);

  const displayInput = document.createElement('input');
  displayInput.type = 'text';
  displayInput.className = 'lg-date-input';
  displayInput.placeholder = 'DD. MM. RRRR';
  displayInput.inputMode = 'numeric';
  displayInput.autocomplete = 'off';
  displayInput.value = formatIsoToCzechDate(nativeInput.value);

  const calBtn = document.createElement('button');
  calBtn.type = 'button';
  calBtn.className = 'lg-date-trigger-btn';
  calBtn.setAttribute('aria-label', 'Otevřít kalendář');
  calBtn.innerHTML = CALENDAR_SVG;

  wrap.append(displayInput, calBtn);

  const syncFromTyping = () => {
    const raw = displayInput.value.trim();
    if (!raw) {
      nativeInput.value = '';
      nativeInput.dispatchEvent(new Event('input', { bubbles: true }));
      nativeInput.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const iso = parseFlexibleDateToIso(raw);
    if (iso) {
      nativeInput.value = iso;
      nativeInput.dispatchEvent(new Event('input', { bubbles: true }));
      nativeInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  displayInput.addEventListener('input', syncFromTyping);
  displayInput.addEventListener('blur', () => {
    const iso = parseFlexibleDateToIso(displayInput.value);
    if (iso) displayInput.value = formatIsoToCzechDate(iso);
  });
  calBtn.addEventListener('click', () => openDatePopover(nativeInput, wrap, displayInput));

  if (nativeInput.id) {
    const label = document.querySelector(`label[for="${nativeInput.id}"]`);
    if (label && label.dataset.lgLabelBound !== '1') {
      label.dataset.lgLabelBound = '1';
      label.addEventListener('click', (e) => {
        e.preventDefault();
        displayInput.focus();
      });
    }
  }

  nativeInput._lgSync = () => {
    displayInput.value = formatIsoToCzechDate(nativeInput.value);
    wrap.classList.toggle('has-error', nativeInput.classList.contains('has-error'));
  };
  nativeInput._lgSetError = (flag) => wrap.classList.toggle('has-error', Boolean(flag));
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
