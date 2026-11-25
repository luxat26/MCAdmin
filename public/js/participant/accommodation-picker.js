// ==========================================================================
//  Participant Accommodation Map & Live Price Calculator (/f/:slug)
// ==========================================================================

/**
 * Shared state for the interactive accommodation picker.
 */
export const participantAccState = {
  houses: [],
  selectedHouseId: null,
  selectedBed: null,
};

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
    if (!res.ok) return;
    const data = await res.json();
    if (data.houses && Array.isArray(data.houses)) {
      participantAccState.houses = data.houses;
      if (!participantAccState.selectedHouseId && participantAccState.houses.length > 0) {
        participantAccState.selectedHouseId = participantAccState.houses[0].id;
      }
      renderAccommodationPicker();
    }
  } catch (err) {
    console.warn('Chyba při stahování obsazenosti pokojů:', err);
  }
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
        <div class="acc-bed-item">
          <div class="acc-bed-arch selected" title="Vámi vybrané lůžko">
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

  const { houses, selectedHouseId, selectedBed } = participantAccState;
  if (!houses.length) {
    root.innerHTML = '<div class="acc-loading-state">Načítám přehled ubytovacích kapacit a volných lůžek…</div>';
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
          <button type="button" class="btn ${isChosen ? 'btn-secondary' : 'btn-primary'}" onclick="selectBed('${escapeHtml(curHouse.name)}', '${escapeHtml(unlimitedBedLabel)}', 0, 0, '${escapeHtml(curHouse.name)}')">
            ${isChosen ? '✓ Tato možnost je vybrána' : `Zvolit ${escapeHtml(curHouse.shortName || curHouse.name)}`}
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

/**
 * Recomputes the live registration price breakdown and updates the hidden total_price input.
 */
export function updateLivePriceTally() {
  const root = document.getElementById('livePriceBreakdownRoot');
  const form = document.getElementById('participantForm');
  if (!form) return;

  const ticketType = form.elements.ticket_type?.value || 'Standard';
  const tshirtWanted = form.elements.tshirt_wanted?.value === 'Ano';
  const teamRole = form.elements.team_role?.value || '';
  const hallDonationRaw = form.elements.hall_donation?.value || '0 Kč';

  let baseFee = 1100;
  if (ticketType.toLowerCase().includes('sobot') || ticketType === 'Sobotár') {
    baseFee = 350;
  }

  let discountAmount = 0;
  let discountLabel = '';
  if (teamRole.includes('-100%')) {
    discountAmount = baseFee;
    discountLabel = `${teamRole} (-100%)`;
  } else if (teamRole.includes('-50%')) {
    discountAmount = Math.round(baseFee * 0.5);
    discountLabel = `${teamRole} (-50%)`;
  } else if (teamRole.includes('-200 Kč')) {
    discountAmount = Math.min(baseFee, 200);
    discountLabel = `${teamRole} (-200 Kč)`;
  }

  const effectiveConferenceFee = Math.max(0, baseFee - discountAmount);
  const accFee = participantAccState.selectedBed ? Number(participantAccState.selectedBed.priceCzk || 0) : 0;
  const tshirtFee = tshirtWanted ? 350 : 0;
  const hallMatch = hallDonationRaw.match(/(\d+)/);
  const hallDonationFee = hallMatch ? Number(hallMatch[1]) : 0;
  const totalSum = effectiveConferenceFee + accFee + tshirtFee + hallDonationFee;

  const priceInput = form.elements.total_price;
  if (priceInput) priceInput.value = `${totalSum} Kč`;

  if (!root) return;

  root.innerHTML = `
    <div class="lg-price-card">
      <div class="lg-price-header">
        <span>💰 Předběžná cena</span>
      </div>
      <div class="lg-price-list">
        <div class="lg-price-row">
          <span class="lg-price-row-label">Základní konferenční poplatek (${escapeHtml(ticketType)}):</span>
          <span class="lg-price-row-val">${baseFee} Kč</span>
        </div>
        ${discountAmount > 0 ? `
          <div class="lg-price-row lg-price-discount">
            <span>Sleva (${escapeHtml(discountLabel)}):</span>
            <span class="lg-price-row-val">-${discountAmount} Kč</span>
          </div>
        ` : ''}
        <div class="lg-price-row">
          <span class="lg-price-row-label">Ubytování (${escapeHtml(participantAccState.selectedBed?.houseName || 'Zatím nevybráno')}):</span>
          <span class="lg-price-row-val">${accFee} Kč</span>
        </div>
        ${tshirtWanted ? `
          <div class="lg-price-row">
            <span class="lg-price-row-label">Oficiální tričko MC2026:</span>
            <span class="lg-price-row-val">350 Kč</span>
          </div>
        ` : ''}
        ${hallDonationFee > 0 ? `
          <div class="lg-price-row">
            <span class="lg-price-row-label">Dobrovolný dar na provoz haly:</span>
            <span class="lg-price-row-val">+${hallDonationFee} Kč</span>
          </div>
        ` : ''}
        <div class="lg-price-total">
          <span>Celkem k úhradě:</span>
          <span class="lg-price-total-val">${totalSum} Kč</span>
        </div>
      </div>
    </div>
  `;
}
