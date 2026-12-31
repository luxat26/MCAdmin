// =============================================================================
//  Liquid Glass date field: typed Czech date + calendar over a native <input type="date">.
//  A typed text is either the value of the native input or an error, never silently something else (#385).
// =============================================================================

import { clearSingleFieldError, setFieldError } from './wizard-ui.js';
import { CHEVRON_SVG, closeAllLiquidPopovers, isPopoverOpen, linkLabel, openPopover } from './liquid-shared.js';

const CZECH_MONTHS = [
  'Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen',
  'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'
];
const CZECH_WEEKDAYS = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];

const CALENDAR_SVG = `<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="3" stroke="currentColor" stroke-width="1.7"/><path d="M3 8.5H17M6.8 2.8V5.4M13.2 2.8V5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;

/** Time in which a touch turns into a click. */
const TAP_MS = 100;

let isPointerDown = false;
let pointerDocument = null;

/** An error shown in the middle of a click would move the page and the click would miss its button. */
function trackPointer() {
  if (pointerDocument === document) return;
  pointerDocument = document;
  isPointerDown = false;
  document.addEventListener('pointerdown', () => { isPointerDown = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { isPointerDown = false; }, true);
}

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
 * Parses Czech (D.M.RRRR / DD. MM. RRRR, or DDMMRRRR as some phone keyboards have no dot) or ISO (RRRR-MM-DD) date input
 * into valid YYYY-MM-DD, or ''.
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
  const czMatch = str.match(/^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})$/) || str.match(/^(\d{2})(\d{2})(\d{4})$/);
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

/** Czech error of a typed date, or '' when it can be sent. The allowed range is in the `min` and `max` of the native input. */
function describeDateError(nativeInput, text) {
  if (!text.trim()) return '';
  const iso = parseFlexibleDateToIso(text);
  if (!iso) return 'Zadejte platné datum ve formátu DD. MM. RRRR.';
  const [min, max] = ['min', 'max'].map((name) => nativeInput.getAttribute(name));
  if (max && iso > max) return `Zadejte datum nejpozději ${formatIsoToCzechDate(max)}.`;
  if (min && iso < min) return `Zadejte datum nejdříve ${formatIsoToCzechDate(min)}.`;
  return '';
}

function openDatePopover(nativeInput, wrapEl, displayInput, calBtn, onClose) {
  if (isPopoverOpen(wrapEl)) {
    closeAllLiquidPopovers();
    return;
  }

  const now = new Date();
  const currentIso = parseFlexibleDateToIso(nativeInput.value);
  let viewYear = currentIso ? Number(currentIso.slice(0, 4)) : (nativeInput.name === 'birth_date' ? 2006 : now.getFullYear());
  let viewMonth = currentIso ? Number(currentIso.slice(5, 7)) - 1 : now.getMonth();
  let mode = 'days'; // 'days' | 'years'
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const isAllowed = (iso) => !describeDateError(nativeInput, iso);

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
        db.disabled = !isAllowed(iso);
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
    todayBtn.disabled = !isAllowed(todayIso);
    footer.append(clearBtn, todayBtn);
    popover.appendChild(footer);
  };

  renderCalendar();
  openPopover({ el: popover, anchor: wrapEl, button: calBtn, onClose }, { minWidth: 296, minHeight: 330, maxHeight: 360, matchAnchorWidth: false });
  requestAnimationFrame(() => popover.classList.add('is-visible'));
}

/**
 * Puts the typed field and the calendar over a native date input.
 * @param {HTMLInputElement} nativeInput
 */
export function enhanceSingleDateInput(nativeInput) {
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

  const labelId = linkLabel(nativeInput, displayInput, () => displayInput.focus());
  if (labelId) {
    calBtn.setAttribute('id', `${nativeInput.id}-calendar`);
    calBtn.setAttribute('aria-labelledby', `${nativeInput.id}-calendar ${labelId}`);
  }
  calBtn.setAttribute('aria-haspopup', 'dialog');
  calBtn.setAttribute('aria-expanded', 'false');

  let isLocked = false;
  let isWrong = false; // the typed text is an error, the native input is empty
  let ownText = ''; // what the visitor typed before a rule locked the field
  const getError = () => (isLocked ? '' : describeDateError(nativeInput, displayInput.value));
  const showError = () => { if (getError()) setFieldError(nativeInput.name, getError()); };

  /** Not when the visitor is back in the field or picks from the calendar. */
  const showErrorIfLeft = () => { if (document.activeElement !== displayInput && !isPopoverOpen(wrap)) showError(); };
  const onLeave = () => {
    if (isPointerDown) document.addEventListener('pointerup', () => setTimeout(showErrorIfLeft, TAP_MS), { once: true });
    else setTimeout(showErrorIfLeft);
  };

  trackPointer();
  displayInput.addEventListener('input', () => {
    const previous = nativeInput.value;
    const wasWrong = isWrong;
    isWrong = !!getError();
    nativeInput.value = isWrong ? '' : parseFlexibleDateToIso(displayInput.value);
    nativeInput.dispatchEvent(new Event('input', { bubbles: true }));
    if (nativeInput.value !== previous || (wasWrong && !isWrong)) nativeInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  displayInput.addEventListener('blur', () => {
    const iso = parseFlexibleDateToIso(displayInput.value);
    if (iso || !displayInput.value.trim()) displayInput.value = formatIsoToCzechDate(iso);
    onLeave();
  });
  calBtn.addEventListener('click', () => openDatePopover(nativeInput, wrap, displayInput, calBtn, onLeave));

  nativeInput._lgSync = () => {
    const wasLocked = isLocked;
    isLocked = nativeInput.disabled;
    if (isLocked && !wasLocked) {
      if (isPopoverOpen(wrap)) closeAllLiquidPopovers();
      ownText = displayInput.value;
      if (describeDateError(nativeInput, ownText)) clearSingleFieldError(nativeInput.name);
    }
    for (const el of [displayInput, calBtn]) el.disabled = isLocked;
    if (wasLocked && !isLocked) displayInput.value = ownText;
    // A half-typed or wrong text stays as it is while the native input is empty.
    const typed = getError() ? '' : parseFlexibleDateToIso(displayInput.value);
    if (isLocked || typed !== nativeInput.value) displayInput.value = formatIsoToCzechDate(nativeInput.value);
    if (wasLocked && !isLocked) showError();
    nativeInput._lgSetError(nativeInput.classList.contains('has-error'));
  };
  nativeInput._lgSetError = (flag) => {
    wrap.classList.toggle('has-error', Boolean(flag));
    displayInput.setAttribute('aria-invalid', String(Boolean(flag)));
  };
  nativeInput._lgGetError = getError;
}
