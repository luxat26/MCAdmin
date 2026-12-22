// ==========================================================================
//  Participant Accommodation Map & Live Price Calculator (/f/:slug)
// ==========================================================================

import { computePrice } from '../shared/pricing.js';
import { getActiveRuleDiscounts, getLockedRuleValue } from './form-rules-ui.js';

/**
 * Shared state for the interactive accommodation picker.
 */
export const participantAccState = {
  houses: [],
  selectedHouseId: null,
  selectedBed: null,
  status: 'loading', // 'loading' | 'error' | 'ready' (#23)
  pricing: null, // Ceník ročníku z /api/forms/:slug (#243): { priceList, specialDiets }
};

/** Dnešní datum prohlížeče (`RRRR-MM-DD`) pro náhled cenové vlny; rozhoduje server. */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let escapeHtml = (str) => String(str ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * Fetches live accommodation houses, rooms, and bed occupancy for a form slug.
 * @param {string} slug
 * @param {Function} [escapeHtmlFn]
 * @returns {Promise<void>}
 */
export async function loadAccommodationData(slug, escapeHtmlFn) {
  if (typeof escapeHtmlFn === 'function') {
    escapeHtml = escapeHtmlFn;
  }
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}/rooms?_t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.houses)) throw new Error('Neplatná odpověď serveru');
    participantAccState.houses = data.houses;
    participantAccState.status = 'ready';
    if (!participantAccState.selectedHouseId && participantAccState.houses.length > 0) {
      participantAccState.selectedHouseId = participantAccState.houses[0].id;
    }
  } catch (err) {
    console.warn('Chyba při stahování obsazenosti pokojů:', err);
    if (!participantAccState.houses.length) participantAccState.status = 'error';
  }
  // An overview that became empty offers no way to cancel an earlier choice, so it is dropped here.
  if (isAccommodationEmpty() && participantAccState.selectedBed) clearSelectedBed();
  else renderAccommodationPicker();
}

/**
 * Tells whether the overview loaded successfully and the edition offers no house to choose from (#457).
 * While loading or after a failure the answer is false, so that the choice stays required.
 * @returns {boolean}
 */
export function isAccommodationEmpty() {
  return participantAccState.status === 'ready' && !participantAccState.houses.length;
}

/**
 * Switches the active house tab in the accommodation picker.
 * @param {string} houseId
 */
export function selectHouse(houseId) {
  participantAccState.selectedHouseId = houseId;
  renderAccommodationPicker();
}

/**
 * Selects a specific bed or unlimited accommodation option and updates form inputs.
 * @param {string} houseName
 * @param {string} bedLabel
 * @param {number|string} priceCzk
 * @param {number|string} priceEur
 * @param {string} roomName
 */
export function selectBed(houseName, bedLabel, priceCzk, priceEur, roomName) {
  participantAccState.selectedBed = {
    houseName,
    bedLabel,
    roomName,
    priceCzk: Number(priceCzk || 0),
    priceEur: Number(priceEur || 0),
  };

  const houseInput = document.getElementById('f_accommodation_house');
  const bedInput = document.getElementById('f_accommodation_bed');
  const accCb = document.getElementById('f_accommodation');

  if (houseInput) houseInput.value = houseName;
  if (bedInput) {
    bedInput.value = bedLabel;
    bedInput.classList.remove('has-error');
  }
  if (accCb) accCb.checked = (houseName !== 'Nepotřebuji ubytování' && bedLabel !== 'Bez ubytování');

  const errEl = document.getElementById('err-accommodation_bed');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.remove('visible');
  }

  renderAccommodationPicker();
  updateLivePriceTally();
  houseInput?.dispatchEvent?.(new Event('change', { bubbles: true }));
}

const AUDIENCE_GENDER = { 'Jen ženy': 'Žena', 'Jen muži': 'Muž' };

/**
 * Text omezení pokoje pro aktuálně zvolené pohlaví (issue #121), nebo '' když je pokoj volně přístupný.
 * Stejná pravidla vynucuje server (src/domain/room-audience.js).
 * @param {{ audience?: string }} room
 */
export function roomRestrictionFor(room) {
  const required = AUDIENCE_GENDER[room?.audience];
  if (!required) return '';
  const gender = document.getElementById('participantForm')?.elements?.gender?.value || '';
  if (gender === required) return '';
  return required === 'Žena' ? 'Jen pro ženy' : 'Jen pro muže';
}

/** Po změně pohlaví uvolní vybrané lůžko, které už neodpovídá, a překreslí mapu. */
export function revalidateSelectedBedForGender() {
  const sel = participantAccState.selectedBed;
  const house = sel && participantAccState.houses.find((h) => h.name === sel.houseName);
  const room = house?.rooms?.find((r) => (r.beds || []).some((b) => b.bedLabel === sel.bedLabel));
  if (room && roomRestrictionFor(room)) clearSelectedBed();
  else renderAccommodationPicker();
}

/**
 * Clears the currently selected bed and resets accommodation hidden inputs.
 */
export function clearSelectedBed() {
  participantAccState.selectedBed = null;
  const houseInput = document.getElementById('f_accommodation_house');
  const bedInput = document.getElementById('f_accommodation_bed');
  const accCb = document.getElementById('f_accommodation');

  if (houseInput) houseInput.value = '';
  if (bedInput) bedInput.value = '';
  if (accCb) accCb.checked = false;

  renderAccommodationPicker();
  updateLivePriceTally();
  houseInput?.dispatchEvent?.(new Event('change', { bubbles: true }));
}

function renderRoomCard(room, houseName, curSelectedBed) {
  let cardClass = 'acc-room-card';
  if (room.badgeColor === '#e53935') cardClass += ' card-female';
  else if (room.badgeColor === '#039be5') cardClass += ' card-male';
  else if (room.badgeColor === '#5e35b1') cardClass += ' card-family';
  const restriction = roomRestrictionFor(room);

  const bedsHtml = (room.beds || []).map((bed) => {
    if (bed.isOccupied) {
      const genderIcon = bed.gender === 'Žena' ? ' ♀' : (bed.gender === 'Muž' ? ' ♂' : '');
      const tooltipText = `${bed.occupant}${genderIcon}`;
      return `
        <div class="acc-bed-item is-occupied" data-tooltip="${escapeHtml(tooltipText)}">
          <div class="acc-bed-arch occupied" title="${escapeHtml(tooltipText)}"></div>
          <span class="acc-bed-label">${escapeHtml(bed.occupant)}</span>
        </div>
      `;
    }

    const isSelected = curSelectedBed
      && curSelectedBed.houseName === houseName
      && curSelectedBed.bedLabel === bed.bedLabel;
    if (isSelected) {
      return `
        <div class="acc-bed-item" onclick="clearSelectedBed()" title="Kliknutím výběr zrušíte">
          <div class="acc-bed-arch selected" title="Vámi vybrané lůžko – kliknutím výběr zrušíte">
            <span class="acc-bed-check">✓</span>
          </div>
          <span class="acc-bed-label acc-bed-label-selected">Lůžko ${escapeHtml(bed.bedIndex)}</span>
        </div>
      `;
    }

    if (restriction) {
      return `
        <div class="acc-bed-item is-restricted" title="${escapeHtml(restriction)}">
          <div class="acc-bed-arch restricted"></div>
          <span class="acc-bed-label">${escapeHtml(restriction)}</span>
        </div>
      `;
    }

    return `
      <div class="acc-bed-item" onclick="selectBed('${escapeHtml(houseName)}', '${escapeHtml(bed.bedLabel)}', ${Number(room.priceCzk || 0)}, ${Number(room.priceEur || 0)}, '${escapeHtml(room.name)}')">
        <div class="acc-bed-arch available" title="Kliknutím zarezervovat lůžko">
          <span class="acc-bed-plus">+</span>
        </div>
        <span class="acc-bed-label">Lůžko ${escapeHtml(bed.bedIndex)}</span>
      </div>
    `;
  }).join('');

  return `
    <div class="${cardClass}">
      <div class="acc-room-header">
        <div class="acc-room-header-main">
          <span class="acc-room-name">${escapeHtml(room.name)}</span>
          ${room.badge ? `<span class="acc-room-badge">${escapeHtml(room.badge)}</span>` : ''}
        </div>
        <span class="acc-room-price">${Number(room.priceCzk || 0)} Kč &bull; ${Number(room.freeCount || 0)} / ${Number(room.bedsCount || 0)} volno</span>
      </div>
      <div class="acc-beds-row">
        ${bedsHtml}
      </div>
    </div>
  `;
}

/**
 * Renders the interactive accommodation house selector and room/bed map.
 */
export function renderAccommodationPicker() {
  const root = document.getElementById('accommodationPickerRoot');
  if (!root) return;

  const { houses, selectedHouseId, selectedBed, status } = participantAccState;
  if (!houses.length) {
    const message = {
      loading: 'Načítám přehled ubytovacích kapacit a volných lůžek…',
      error: 'Přehled ubytování se nepodařilo načíst. Zkuste prosím obnovit stránku.',
      ready: 'Ubytování zatím není k dispozici.',
    }[status] || '';
    root.innerHTML = `<div class="acc-loading-state">${escapeHtml(message)}</div>`;
    return;
  }

  const curHouse = houses.find((h) => h.id === selectedHouseId) || houses[0];

  const selectionBannerHtml = selectedBed
    ? `
      <div class="acc-selection-banner">
        <div class="acc-selection-info">
          <span class="acc-selection-icon">🛏️</span>
          <div>
            <strong>Vybráno:</strong> ${escapeHtml(selectedBed.houseName)} &bull; ${escapeHtml(selectedBed.bedLabel)}
            <span class="acc-selection-price">(${selectedBed.priceCzk} Kč / ${selectedBed.priceEur} €)</span>
          </div>
        </div>
        <button type="button" class="btn btn-secondary acc-selection-clear-btn" onclick="clearSelectedBed()">Změnit</button>
      </div>
    `
    : `
      <div class="acc-selection-banner is-empty">
        <div class="acc-selection-info">
          <span class="acc-selection-icon">ℹ️</span>
          <span>Vyberte objekt a volné lůžko (+), nebo zvolte vlastní ubytování.</span>
        </div>
      </div>
    `;

  const houseTilesHtml = houses.map((h) => {
    const isActive = h.id === curHouse.id;
    const isSelectedInThisHouse = selectedBed && selectedBed.houseName === h.name;
    const priceText = h.priceCzk ? `${h.priceCzk} Kč / ${h.priceEur} €` : 'Zdarma';
    const capText = h.unlimited ? 'Neomezeno' : (h.freeBeds > 0 ? `${h.freeBeds} volných` : 'Vyprodáno');

    return `
      <div class="acc-house-tile ${isActive ? 'active' : ''}" onclick="selectHouse('${escapeHtml(h.id)}')">
        <div>
          <div class="acc-house-tile-title">
            ${escapeHtml(h.shortName || h.name)}
            ${isSelectedInThisHouse ? ' <span class="acc-house-tile-selected-badge">✓</span>' : ''}
          </div>
          <div class="acc-house-tile-sub">${escapeHtml(h.subtitle || '')}</div>
        </div>
        <div class="acc-house-tile-meta">
          <span class="acc-house-price">${escapeHtml(priceText)}</span>
          <span class="acc-house-cap">${escapeHtml(capText)}</span>
        </div>
      </div>
    `;
  }).join('');

  let canvasHtml = '';
  if (curHouse.unlimited) {
    const isChosen = selectedBed && selectedBed.houseName === curHouse.name;
    const unlimitedBedLabel = curHouse.id === 'nepotrebuji' ? 'Bez ubytování' : 'Vlastní ubytování';
    canvasHtml = `
      <div class="acc-rooms-canvas">
        <div class="acc-room-card card-unlimited">
          <h3 class="acc-unlimited-title">${escapeHtml(curHouse.name)}</h3>
          <p class="acc-unlimited-desc">
            ${escapeHtml(curHouse.subtitle || 'Pokud si zajišťujete nocleh sami nebo na akci dojíždíte, zvolte tuto možnost.')}
          </p>
          <button type="button" class="btn ${isChosen ? 'btn-secondary' : 'btn-primary'}" onclick="${isChosen
            ? 'clearSelectedBed()'
            : `selectBed('${escapeHtml(curHouse.name)}', '${escapeHtml(unlimitedBedLabel)}', 0, 0, '${escapeHtml(curHouse.name)}')`}">
            ${isChosen ? '✓ Vybráno (kliknutím zrušit)' : `Zvolit ${escapeHtml(curHouse.shortName || curHouse.name)}`}
          </button>
        </div>
      </div>
    `;
  } else {
    const roomCardsHtml = (curHouse.rooms || []).map((r) => renderRoomCard(r, curHouse.name, selectedBed)).join('');
    canvasHtml = `<div class="acc-rooms-canvas">${roomCardsHtml}</div>`;
  }

  root.innerHTML = `
    ${selectionBannerHtml}
    <div class="acc-house-selector">${houseTilesHtml}</div>
    ${canvasHtml}
  `;
}

function readVisibleControlValue(form, key) {
  const el = form.elements?.[key];
  if (!el || el.closest?.('.lg-rule-hidden')) return '';
  if (el.type === 'checkbox') return el.checked ? 'Ano' : ''; // otázka přepnutá ve Studiu na zaškrtávátko
  return String(el.value ?? '').trim();
}

function readVisibleCheckbox(form, key) {
  const el = form.elements?.[key];
  if (!el || el.closest?.('.lg-rule-hidden')) return '';
  if (el.type && el.type !== 'checkbox') return String(el.value ?? '').trim();
  return el.checked ? 'Ano' : '';
}

/**
 * Recomputes the live registration price breakdown and updates the hidden total_price input.
 * @param {{ discounts?: Array<object> }} [options]
 */
export function updateLivePriceTally({ discounts } = {}) {
  const root = document.getElementById('livePriceBreakdownRoot');
  const form = document.getElementById('participantForm');
  if (!form) return;

  const accHidden = !!document.getElementById('accommodationPickerRoot')?.closest?.('.field-item')?.classList?.contains?.('lg-rule-hidden');
  const accommodationHouse = accHidden
    ? ''
    : (getLockedRuleValue(form, 'accommodation_house') ?? form.elements?.accommodation_house?.value ?? document.getElementById('f_accommodation_house')?.value ?? '');
  const accommodationBed = accHidden
    ? ''
    : (getLockedRuleValue(form, 'accommodation_bed') ?? form.elements?.accommodation_bed?.value ?? document.getElementById('f_accommodation_bed')?.value ?? '');
  const activeDiscounts = Array.isArray(discounts) ? discounts : getActiveRuleDiscounts(form);

  const pricing = participantAccState.pricing || {};
  const { total, items } = computePrice({
    ticket_type: readVisibleControlValue(form, 'ticket_type') || 'Standard',
    tshirt_wanted: readVisibleControlValue(form, 'tshirt_wanted'),
    team_role: readVisibleControlValue(form, 'team_role'),
    hall_donation: readVisibleControlValue(form, 'hall_donation'),
    accommodation_house: accommodationHouse,
    accommodation_bed: accommodationBed,
    meals: readVisibleControlValue(form, 'meals'),
    diet: readVisibleControlValue(form, 'diet'),
    is_student: readVisibleCheckbox(form, 'is_student'),
    sibling_discount: readVisibleCheckbox(form, 'sibling_discount'),
    first_time: readVisibleCheckbox(form, 'first_time'),
  }, {
    accommodationHouses: participantAccState.houses,
    discounts: activeDiscounts,
    priceList: pricing.priceList || null,
    today: localToday(),
    specialDiets: pricing.specialDiets || [],
  });

  const priceInput = form.elements?.total_price;
  if (priceInput) priceInput.value = String(total);

  if (!root) return;

  const rowsHtml = items.map((item) => {
    if (item.amount < 0) {
      return `
        <div class="lg-price-row lg-price-discount">
          <span>${escapeHtml(item.label)}:</span>
          <span class="lg-price-row-val">-${Math.abs(item.amount)} Kč</span>
        </div>`;
    }
    const valText = item.kind === 'donation' ? `+${item.amount} Kč` : `${item.amount} Kč`;
    return `
      <div class="lg-price-row">
        <span class="lg-price-row-label">${escapeHtml(item.label)}:</span>
        <span class="lg-price-row-val">${valText}</span>
      </div>`;
  }).join('');

  root.innerHTML = `
    <div class="lg-price-card">
      <div class="lg-price-header">
        <span>💰 Předběžná cena</span>
      </div>
      <div class="lg-price-list">
        ${rowsHtml}
        <div class="lg-price-total">
          <span>Celkem k úhradě:</span>
          <span class="lg-price-total-val">${total} Kč</span>
        </div>
      </div>
    </div>
  `;
}
