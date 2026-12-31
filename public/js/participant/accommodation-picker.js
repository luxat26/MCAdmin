// ==========================================================================
//  Participant Accommodation Map & Live Price Calculator (/f/:slug)
// ==========================================================================

import { bedKey, computePrice, findRoomBed, isNoLodgingHouse, pragueToday, resolveAccommodationPrice } from '../shared/pricing.js';
import { getActiveRuleDiscounts, getLockedPlace, getLockedRuleValue, readVisibleCheckbox, readVisibleControlValue } from './form-rules-ui.js';
import { clearSingleFieldError } from './wizard-ui.js';

/**
 * Shared state for the interactive accommodation picker.
 */
export const participantAccState = {
  houses: [],
  selectedHouseId: null,
  selectedBed: null,
  status: 'loading', // 'loading' | 'error' | 'ready' (#23)
  pricing: null, // Ceník ročníku z /api/forms/:slug (#243): { priceList, specialDiets }
  bedOffered: true, // false when the edition has no bed question: the visitor chooses just a house (#376)
  requiredKeys: new Set(), // required fields of the edition
  dayShiftMs: 0, // server date minus browser date when the form was loaded (#376)
};

/**
 * Remembers the server's date for the price wave. The browser only counts the days that pass while the page stays open.
 * @param {string|undefined} today `RRRR-MM-DD` from /api/forms/:slug; without it the browser clock in Prague time is used
 */
export function setServerToday(today) {
  participantAccState.dayShiftMs = (Date.parse(today) - Date.parse(pragueToday())) || 0;
}

/** Does any limited house offer a shared room, where the visitor takes a place but no concrete bed (#477)? */
export const hasSharedRoom = () => participantAccState.houses.some((h) => !h.unlimited && (h.rooms || []).some((r) => r.shared));

/** Form field that holds the visitor's choice and shows its error. */
export const accChoiceKey = () => (participantAccState.bedOffered ? 'accommodation_bed' : 'accommodation_house');

const priceDay = () => new Date(Date.parse(pragueToday()) + participantAccState.dayShiftMs).toISOString().slice(0, 10);

let escapeHtml = (str) => String(str ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/** Shown instead of a call to choose when the rules leave nothing that can be chosen. */
const PLACE_UNAVAILABLE = 'Určené ubytování teď není k dispozici, obraťte se prosím na organizátory.';

const lockedPlace = () => getLockedPlace(document.getElementById('participantForm'));

function isHouseAllowed(house) {
  const { accommodation_house: locked } = lockedPlace();
  return locked === undefined || locked.trim().toLowerCase() === house.name.trim().toLowerCase();
}

/** Would the server store this place under the locks of the rules (#385)? Reads the texts like checkAccommodationBedChoice(). */
function isPlaceAllowed(house, bedLabel) {
  if (!isHouseAllowed(house)) return false;
  const { accommodation_bed: lockedBed } = lockedPlace();
  if (lockedBed === undefined) return true;
  const key = bedKey(lockedBed);
  if (!key || key === 'bez ubytování') return isNoLodgingHouse(house) || (!key && !!house.unlimited);
  if (house.unlimited) return true;
  const locked = findRoomBed(house, lockedBed);
  const offered = findRoomBed(house, bedLabel);
  if (!locked || locked.room !== offered?.room) return false;
  return !!locked.room.shared || (locked.bedIndex !== null && locked.bedIndex === offered.bedIndex);
}

/** Free places the visitor can choose now; `isAnyGender` adds those that only the gender in the form rules out. */
function listOpenPlaces({ isAnyGender = false } = {}) {
  const { houses, bedOffered } = participantAccState;
  const freeBeds = (h) => (h.rooms || []).filter((r) => isAnyGender || !roomRestrictionFor(r))
    .flatMap((r) => (r.beds || []).filter((b) => !b.isOccupied).map((b) => [b.bedLabel, roomRestrictionFor(r)]));
  return houses.flatMap((h) => (h.unlimited || !bedOffered ? [[bedOffered ? unlimitedBedLabel(h) : '', '']] : freeBeds(h))
    .filter(([bedLabel]) => isPlaceAllowed(h, bedLabel)).map(([bedLabel, restriction]) => ({ houseName: h.name, bedLabel, restriction })));
}

/** Do the rules lock the accommodation so that nothing is left to choose? Then the choice is not required and the server decides. */
export function isPlaceUnavailable() {
  const form = document.getElementById('participantForm');
  const isLocked = ['accommodation_house', 'accommodation_bed'].some((key) => getLockedRuleValue(form, key) !== undefined);
  return isLocked && participantAccState.houses.length > 0 && !listOpenPlaces().length;
}

/**
 * What to tell the visitor when the rules leave no place to choose: only the gender is in the way, or nobody can have it.
 * @param {string} [refusal] what the server said; its hint about the gender is more precise when the bed is locked as well
 */
export function describeUnavailablePlace(refusal = '') {
  const gender = document.getElementById('participantForm')?.elements?.gender;
  const canFixGender = !!gender && !gender.disabled && !gender.closest?.('.lg-rule-hidden');
  const restrictions = canFixGender ? [...new Set(listOpenPlaces({ isAnyGender: true }).map((p) => p.restriction.toLowerCase()))] : [];
  if (!restrictions.length) return PLACE_UNAVAILABLE;
  if (refusal && lockedPlace().accommodation_bed !== undefined) return refusal;
  return `Volné místo v určeném ubytování je ${restrictions.join(' nebo ')}. Zkontrolujte prosím pohlaví, případně se obraťte na organizátory.`;
}

/** The place that counts: a choice against the locks waits for their end, a locked bed takes its place meanwhile. */
function currentChoice() {
  const { selectedBed, houses } = participantAccState;
  const { accommodation_house: lockedHouse, accommodation_bed: lockedBed } = lockedPlace();
  if (!selectedBed || (lockedHouse === undefined && lockedBed === undefined)) return selectedBed;
  if (houses.some((h) => h.name === selectedBed.houseName && isPlaceAllowed(h, selectedBed.bedLabel))) return selectedBed;
  return (lockedHouse !== undefined && lockedBed !== undefined && listOpenPlaces()[0]) || null;
}

/**
 * Writes the place that counts into the form inputs. Under a lock the visitor cannot satisfy the required questions
 * about the interest and the bed otherwise, so the lock answers them.
 * @returns {boolean} has anything changed?
 */
function writeChoice() {
  const { houses, requiredKeys } = participantAccState;
  const choice = currentChoice();
  const lock = lockedPlace();
  const isWithoutBed = choice?.houseName === 'Nepotřebuji ubytování' || choice?.bedLabel === 'Bez ubytování'
    || houses.some((h) => h.name === choice?.houseName && h.unlimited && unlimitedBedLabel(h) === 'Bez ubytování');
  const bedFallback = lock.accommodation_house === '' && requiredKeys.has('accommodation_bed') ? 'Bez ubytování' : '';
  const isInterested = (!!choice && !isWithoutBed) || (Object.keys(lock).length > 0 && requiredKeys.has('accommodation'));

  let isChanged = false;
  for (const [key, prop, value] of [
    ['accommodation_house', 'value', choice?.houseName ?? ''],
    ['accommodation_bed', 'value', choice?.bedLabel ?? bedFallback],
    ['accommodation', 'checked', isInterested],
  ]) {
    const el = document.getElementById(`f_${key}`);
    if (!el || el[prop] === value) continue;
    el[prop] = value;
    isChanged = true;
  }
  return isChanged;
}

const announceChoice = () => document.getElementById('f_accommodation_house')?.dispatchEvent?.(new Event('change', { bubbles: true }));

let latestLoad = 0;
let loadedSlug = '';

/** Forgets the chosen place and the loaded occupancy; an overview still on its way is ignored (#383). */
export function resetAccommodation() {
  latestLoad += 1;
  Object.assign(participantAccState, { houses: [], selectedHouseId: null, selectedBed: null, status: 'loading' });
}

/**
 * Finds the chosen place after the organizers renamed its house: the house keeps its id, the room and the bed their place (#387).
 * @param {object[]} oldHouses overview the visitor chose from
 */
function followRenamedHouse(oldHouses) {
  const { selectedBed, houses } = participantAccState;
  const old = selectedBed && oldHouses.find((h) => h.name === selectedBed.houseName);
  const house = old && !houses.some((h) => h.name === old.name) && houses.find((h) => h.id === old.id);
  if (!house) return;
  const findBed = (rooms, isWanted) => (rooms || []).flatMap((r) => (r.beds || []).map((b) => ({ ...b, room: r.name }))).find(isWanted);
  const oldBed = findBed(old.rooms, (b) => b.bedLabel === selectedBed.bedLabel);
  const bed = oldBed && findBed(house.rooms, (b) => b.room === oldBed.room && b.bedIndex === oldBed.bedIndex);
  participantAccState.selectedBed = { houseName: house.name, bedLabel: bed?.bedLabel ?? selectedBed.bedLabel };
  writeChoice();
}

/** Does the loaded overview still offer the chosen place (#384)? */
function isChoiceOffered({ houseName, bedLabel }) {
  const { houses, bedOffered } = participantAccState;
  const house = houses.find((h) => h.name === houseName);
  if (!house || !bedOffered || house.unlimited) return !!house;
  const room = (house.rooms || []).find((r) => (r.beds || []).some((b) => b.bedLabel === bedLabel && !b.isOccupied));
  return !!room && !roomRestrictionFor(room);
}

/**
 * Fetches live accommodation houses, rooms, and bed occupancy for a form slug. A choice that is no longer offered is dropped.
 * @param {string} slug
 * @param {Function} [escapeHtmlFn]
 * @param {{ isRefused?: boolean, signal?: AbortSignal }} [opts] `isRefused`: the server refused the accommodation, the old overview is not kept when loading fails
 * @returns {Promise<boolean>} was a choice dropped?
 */
export async function loadAccommodationData(slug, escapeHtmlFn, { isRefused = false, signal } = {}) {
  if (typeof escapeHtmlFn === 'function') escapeHtml = escapeHtmlFn;
  loadedSlug = slug;
  const load = (latestLoad += 1);
  if (participantAccState.status === 'loading') renderAccommodationPicker();
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}/rooms?_t=${Date.now()}`, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (load !== latestLoad) return false;
    if (!Array.isArray(data.houses)) throw new Error('Neplatná odpověď serveru');
    const oldHouses = participantAccState.houses;
    participantAccState.houses = data.houses;
    participantAccState.status = 'ready';
    followRenamedHouse(oldHouses);
    if (!participantAccState.selectedHouseId && participantAccState.houses.length > 0) {
      participantAccState.selectedHouseId = participantAccState.houses[0].id;
    }
  } catch (err) {
    if (load !== latestLoad) return false;
    console.warn('Chyba při stahování obsazenosti pokojů:', err);
    if (isRefused) participantAccState.houses = [];
    if (!participantAccState.houses.length) participantAccState.status = 'error';
  }
  const { selectedBed } = participantAccState;
  const isDropped = !!selectedBed && !isChoiceOffered(selectedBed);
  if (isDropped) clearSelectedBed();
  else renderAccommodationPicker();
  return isDropped;
}

/** Another attempt after the overview failed to load, the answers in the form stay. */
async function reloadAccommodation() {
  participantAccState.status = 'loading';
  renderAccommodationPicker();
  await loadAccommodationData(loadedSlug);
  if (isAccommodationEmpty()) clearSingleFieldError(accChoiceKey());
  updateLivePriceTally();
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
 * @param {string} bedLabel not stored when the edition has no bed question
 */
export function selectBed(houseName, bedLabel) {
  const storedBed = participantAccState.bedOffered ? bedLabel : '';
  participantAccState.selectedBed = { houseName, bedLabel: storedBed };
  writeChoice();
  clearSingleFieldError(accChoiceKey());
  renderAccommodationPicker();
  updateLivePriceTally();
  announceChoice();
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
  if (Object.keys(lockedPlace()).length) clearSingleFieldError(accChoiceKey()); // it may have been about the gender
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
  writeChoice();
  renderAccommodationPicker();
  updateLivePriceTally();
  announceChoice();
}

const unlimitedBedLabel = (house) => (house.id === 'nepotrebuji' && house.unlimited ? 'Bez ubytování' : 'Vlastní ubytování');

/** Price of a choice as the server charges it, in both currencies. */
function choicePrice(houseName, bedLabel) {
  const values = { accommodation_house: houseName, accommodation_bed: bedLabel };
  const houses = participantAccState.houses.filter((h) => h.name === houseName);
  const inEur = houses.map((h) => ({ ...h, priceCzk: h.priceEur, rooms: (h.rooms || []).map((r) => ({ ...r, priceCzk: r.priceEur })) }));
  const { bedOffered } = participantAccState;
  return { czk: resolveAccommodationPrice(values, houses, { bedOffered }).amount, eur: resolveAccommodationPrice(values, inEur, { bedOffered }).amount };
}

/**
 * The only click handler of the picker. Controls carry positions in `participantAccState.houses` (`bed:house:room:bed`),
 * so names from the catalog never get into code and the form receives them unchanged (#376).
 */
function onPickerClick(e) {
  const key = e.target.closest('[data-acc]')?.dataset.acc;
  if (!key) return;
  const root = document.getElementById('accommodationPickerRoot');
  const hadFocus = root.contains(document.activeElement);
  if (key === 'reload') {
    reloadAccommodation().then(() => { if (hadFocus) root.querySelector('[data-acc]')?.focus(); });
    return;
  }
  const [type, houseIdx, roomIdx, bedIdx] = key.split(':');
  const { houses } = participantAccState;
  const selectedBed = currentChoice();
  const house = houses[houseIdx];

  if (type === 'house') selectHouse(house.id);
  else if (type === 'clear') clearSelectedBed();
  else {
    const isOwn = type === 'own';
    const bedLabel = isOwn ? unlimitedBedLabel(house) : house.rooms[roomIdx].beds[bedIdx].bedLabel;
    const isChosen = selectedBed?.houseName === house.name && (isOwn || selectedBed.bedLabel === bedLabel);
    if (isChosen) clearSelectedBed();
    else if (isPlaceAllowed(house, bedLabel)) selectBed(house.name, bedLabel);
  }
  // The redraw replaced the focused control, so keyboard users get its successor back.
  if (hadFocus) (root.querySelector(`[data-acc="${key}"]`) || root.querySelector('.acc-house-tile.active'))?.focus();
}

/**
 * The single control of a shared room (#477). The server offers it as the only item of `beds`, labelled by the room name.
 */
function renderSharedRoomButton(room, accKey, isSelected, restriction, isAllowed) {
  const [bed] = room.beds || [];
  if (!bed) return '';
  const button = (text, attrs, style) => `<button type="button" class="btn ${style}" ${attrs} aria-label="${escapeHtml(`${text} – ${bed.bedLabel}`)}">${escapeHtml(text)}</button>`;
  const isBlocked = bed.isOccupied || (restriction && !isSelected);
  if (isBlocked) return button(bed.isOccupied ? 'Obsazeno' : restriction, 'disabled', 'btn-secondary');
  return isSelected
    ? button('✓ Vybráno (kliknutím zrušit)', `data-acc="${accKey}" aria-pressed="true"`, 'btn-secondary')
    : button(`Vybrat místo (volno ${Number(room.freeCount || 0)})`, `data-acc="${accKey}" aria-pressed="false"${isAllowed ? '' : ' disabled'}`, 'btn-primary');
}

function renderRoomCard(room, roomIdx, houseIdx, house, curSelectedBed) {
  const houseName = house.name;
  let cardClass = 'acc-room-card';
  if (room.badgeColor === '#e53935') cardClass += ' card-female';
  else if (room.badgeColor === '#039be5') cardClass += ' card-male';
  else if (room.badgeColor === '#5e35b1') cardClass += ' card-family';
  const restriction = roomRestrictionFor(room);

  const isShared = room.shared === true;
  const isSharedSelected = isShared && curSelectedBed?.houseName === houseName && curSelectedBed.bedLabel === room.beds?.[0]?.bedLabel;
  const bedsHtml = isShared ? renderSharedRoomButton(room, `bed:${houseIdx}:${roomIdx}:0`, isSharedSelected, restriction, isPlaceAllowed(house, room.beds?.[0]?.bedLabel)) : (room.beds || []).map((bed, bedIdx) => {
    const accKey = `bed:${houseIdx}:${roomIdx}:${bedIdx}`;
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
        <button type="button" class="acc-bed-item" data-acc="${accKey}" aria-pressed="true" aria-label="${escapeHtml(bed.bedLabel)}" title="Kliknutím výběr zrušíte">
          <div class="acc-bed-arch selected" title="Vámi vybrané lůžko – kliknutím výběr zrušíte">
            <span class="acc-bed-check">✓</span>
          </div>
          <span class="acc-bed-label acc-bed-label-selected">Lůžko ${escapeHtml(bed.bedIndex)}</span>
        </button>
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
      <button type="button" class="acc-bed-item" data-acc="${accKey}" aria-pressed="false" aria-label="${escapeHtml(bed.bedLabel)}"${isPlaceAllowed(house, bed.bedLabel) ? '' : ' disabled'}>
        <div class="acc-bed-arch available" title="Kliknutím zarezervovat lůžko">
          <span class="acc-bed-plus">+</span>
        </div>
        <span class="acc-bed-label">Lůžko ${escapeHtml(bed.bedIndex)}</span>
      </button>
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

let renderedLock = '{}';
let writtenLock = '{}';

/**
 * Renders the interactive accommodation house selector and room/bed map.
 */
export function renderAccommodationPicker() {
  const root = document.getElementById('accommodationPickerRoot');
  if (!root) return;
  root.addEventListener?.('click', onPickerClick); // the same listener is registered only once, redraws do not add more

  const { houses, selectedHouseId, status, bedOffered } = participantAccState;
  const selectedBed = currentChoice();
  renderedLock = JSON.stringify(lockedPlace());
  if (!houses.length) {
    const message = {
      loading: 'Načítám přehled ubytovacích kapacit a volných lůžek…',
      error: 'Přehled ubytování se nepodařilo načíst.',
      ready: 'Ubytování zatím není k dispozici.',
    }[status] || '';
    const retryHtml = status === 'error' ? '<p><button type="button" class="btn btn-secondary" data-acc="reload">Načíst znovu</button></p>' : '';
    root.innerHTML = `<div class="acc-loading-state">${escapeHtml(message)}${retryHtml}</div>`;
    return;
  }

  const curHouse = houses.find((h) => h.id === selectedHouseId && isHouseAllowed(h)) || houses.find(isHouseAllowed) || houses[0];
  const curHouseIdx = houses.indexOf(curHouse);
  const selectedPrice = selectedBed && choicePrice(selectedBed.houseName, selectedBed.bedLabel);

  const bedPrompt = isPlaceUnavailable() ? describeUnavailablePlace() : `Vyberte objekt a volné lůžko (+)${hasSharedRoom() ? ' nebo místo' : ''}, nebo zvolte vlastní ubytování.`;
  const selectionBannerHtml = selectedBed
    ? `
      <div class="acc-selection-banner">
        <div class="acc-selection-info">
          <span class="acc-selection-icon">🛏️</span>
          <div>
            <strong>Vybráno:</strong> ${escapeHtml(selectedBed.houseName)}${selectedBed.bedLabel ? ` &bull; ${escapeHtml(selectedBed.bedLabel)}` : ''}
            <span class="acc-selection-price">(${selectedPrice.czk} Kč / ${selectedPrice.eur} €)</span>
          </div>
        </div>
        <button type="button" class="btn btn-secondary acc-selection-clear-btn" data-acc="clear">Změnit</button>
      </div>
    `
    : `
      <div class="acc-selection-banner is-empty">
        <div class="acc-selection-info">
          <span class="acc-selection-icon">ℹ️</span>
          <span>${bedOffered ? bedPrompt : 'Vyberte ubytovací objekt.'}</span>
        </div>
      </div>
    `;

  const houseTilesHtml = houses.map((h, houseIdx) => {
    const isActive = h.id === curHouse.id;
    const isSelectedInThisHouse = selectedBed && selectedBed.houseName === h.name;
    const price = h.unlimited || !bedOffered ? choicePrice(h.name, unlimitedBedLabel(h)) : { czk: h.priceCzk, eur: h.priceEur };
    const priceText = price.czk ? `${price.czk} Kč / ${price.eur} €` : 'Zdarma';
    let capText = h.unlimited ? 'Neomezeno' : '';
    if (!h.unlimited && bedOffered) capText = h.freeBeds > 0 ? `${h.freeBeds} volných` : 'Vyprodáno'; // without beds nothing counts occupancy

    return `
      <button type="button" class="acc-house-tile ${isActive ? 'active' : ''}" data-acc="house:${houseIdx}" aria-pressed="${isActive}"${isHouseAllowed(h) ? '' : ' disabled'}>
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
      </button>
    `;
  }).join('');

  let canvasHtml = '';
  if (curHouse.unlimited || !bedOffered) {
    const isChosen = selectedBed && selectedBed.houseName === curHouse.name;
    canvasHtml = `
      <div class="acc-rooms-canvas">
        <div class="acc-room-card card-unlimited">
          <h3 class="acc-unlimited-title">${escapeHtml(curHouse.name)}</h3>
          <p class="acc-unlimited-desc">
            ${escapeHtml(curHouse.subtitle || (bedOffered ? 'Pokud si zajišťujete nocleh sami nebo na akci dojíždíte, zvolte tuto možnost.' : ''))}
          </p>
          <button type="button" class="btn ${isChosen ? 'btn-secondary' : 'btn-primary'}" data-acc="own:${curHouseIdx}"${isPlaceAllowed(curHouse, unlimitedBedLabel(curHouse)) ? '' : ' disabled'}>
            ${isChosen ? '✓ Vybráno (kliknutím zrušit)' : `Zvolit ${escapeHtml(curHouse.shortName || curHouse.name)}`}
          </button>
        </div>
      </div>
    `;
  } else {
    const roomCardsHtml = (curHouse.rooms || []).map((r, roomIdx) => renderRoomCard(r, roomIdx, curHouseIdx, curHouse, selectedBed)).join('');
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
 * @param {{ discounts?: Array<object> }} [options]
 */
export function updateLivePriceTally({ discounts } = {}) {
  const root = document.getElementById('livePriceBreakdownRoot');
  const form = document.getElementById('participantForm');
  if (!form) return;
  const lock = JSON.stringify(lockedPlace());
  if (lock !== renderedLock) renderAccommodationPicker();
  const isLockChanged = lock !== writtenLock;
  writtenLock = lock;
  if (isLockChanged) clearSingleFieldError(accChoiceKey());
  if ((lock !== '{}' || isLockChanged) && writeChoice()) announceChoice(); // the rules and the price follow the new inputs

  const accHidden = !!document.getElementById('accommodationPickerRoot')?.closest?.('.field-item')?.classList?.contains?.('lg-rule-hidden');
  const readBedField = (key) => getLockedRuleValue(form, key)
    ?? (accHidden ? '' : form.elements?.[key]?.value ?? document.getElementById(`f_${key}`)?.value ?? '');
  const activeDiscounts = Array.isArray(discounts) ? discounts : getActiveRuleDiscounts(form);

  const pricing = participantAccState.pricing || {};
  const { total, items } = computePrice({
    ticket_type: readVisibleControlValue(form, 'ticket_type') || 'Standard',
    tshirt_wanted: readVisibleControlValue(form, 'tshirt_wanted'),
    team_role: readVisibleControlValue(form, 'team_role'),
    hall_donation: readVisibleControlValue(form, 'hall_donation'),
    accommodation_house: readBedField('accommodation_house'),
    accommodation_bed: readBedField('accommodation_bed'),
    meals: readVisibleControlValue(form, 'meals'),
    sobotar_meals: readVisibleControlValue(form, 'sobotar_meals'),
    diet: readVisibleControlValue(form, 'diet'),
    is_student: readVisibleCheckbox(form, 'is_student'),
    sibling_discount: readVisibleCheckbox(form, 'sibling_discount'),
    first_time: readVisibleCheckbox(form, 'first_time'),
  }, {
    accommodationHouses: participantAccState.houses,
    discounts: activeDiscounts,
    priceList: pricing.priceList || null,
    today: priceDay(),
    specialDiets: pricing.specialDiets || [],
    bedOffered: participantAccState.bedOffered,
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
