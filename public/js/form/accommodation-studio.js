// ==========================================================================
//  Form Studio: Interní mapa pokojů a lůžek (testovací vyplnění, editace i náhled v editoru)
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { studio } from './studio-state.js';

// ------------------------------------------------ Internal Accommodation Logic ----
let internalAccommodationHouses = [];
let selectedInternalHouseId = null;
let selectedInternalBed = null; // { houseName, bedLabel, roomName, priceCzk, priceEur }
let editOriginalBed = null; // { houseName, bedLabel, roomName } for edit mode

export async function loadInternalAccommodation(slug) {
  const formSlug = slug || studio.currentForm?.slug || 'hlavni-2026';
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(formSlug)}/rooms?_t=${Date.now()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.houses && Array.isArray(data.houses)) {
      internalAccommodationHouses = data.houses;
      if (!selectedInternalHouseId && internalAccommodationHouses.length > 0) {
        selectedInternalHouseId = internalAccommodationHouses[0].id;
      }
      renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
      renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
      updateBuilderAccBadge();
    }
  } catch (err) {
    console.warn('Chyba při stahování pokojů pro interní studio:', err);
  }
}

export function updateBuilderAccBadge() {
  const badge = document.getElementById('builderAccStatsBadge');
  if (!badge || !internalAccommodationHouses.length) return;
  let totalBeds = 0;
  let freeBeds = 0;
  for (const h of internalAccommodationHouses) {
    if (!h.unlimited) {
      totalBeds += (h.totalBeds || 0);
      freeBeds += (h.freeBeds || 0);
    }
  }
  badge.textContent = `(${freeBeds} z ${totalBeds} lůžek volných)`;
}

export function selectInternalHouse(houseId, targetRootId, isBuilderMode) {
  selectedInternalHouseId = houseId;
  renderInternalAccommodationPicker(targetRootId || (isBuilderMode ? 'builderAccommodationPickerRoot' : 'internalAccommodationPickerRoot'), isBuilderMode);
}

export function selectInternalBed(houseName, bedLabel, priceCzk, priceEur, roomName, targetRootId, isBuilderMode) {
  selectedInternalBed = { houseName, bedLabel, roomName, priceCzk: Number(priceCzk || 0), priceEur: Number(priceEur || 0) };

  // If in internal fill/edit mode, synchronize form inputs
  const houseInput = document.getElementById('accommodation_house');
  const bedInput = document.getElementById('accommodation_bed');
  const accCb = document.getElementById('accommodation');

  if (houseInput) houseInput.value = houseName;
  if (bedInput) bedInput.value = bedLabel;
  if (accCb) accCb.checked = (houseName !== 'Nepotřebuji ubytování' && bedLabel !== 'Bez ubytování');

  // Render both views if present
  renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);

  if (isBuilderMode) {
    showActionToast(`Lůžko ${bedLabel} vybráno (${houseName})`);
  }
}

export function clearInternalSelectedBed(targetRootId, isBuilderMode) {
  selectedInternalBed = null;

  const houseInput = document.getElementById('accommodation_house');
  const bedInput = document.getElementById('accommodation_bed');
  const accCb = document.getElementById('accommodation');

  if (houseInput) houseInput.value = '';
  if (bedInput) bedInput.value = '';
  if (accCb) accCb.checked = false;

  renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
}

export function toggleBuilderAccommodationMap(forceState) {
  const box = document.getElementById('builderAccommodationBox');
  if (!box) return;
  const isHidden = box.style.display === 'none';
  const shouldShow = forceState !== undefined ? !!forceState : isHidden;
  box.style.display = shouldShow ? 'block' : 'none';
  const btn = document.getElementById('toggleBuilderMapBtn');
  if (btn) {
    btn.style.background = shouldShow ? '#ffffaa' : '#e8f0fe';
  }
  if (shouldShow) {
    renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
  }
}

export function renderInternalAccommodationPicker(targetRootId = 'internalAccommodationPickerRoot', isBuilderMode = false) {
  const root = document.getElementById(targetRootId);
  if (!root) return;

  if (!internalAccommodationHouses.length) {
    root.innerHTML = `
      <div style="padding: 10px; text-align: center; color: #666; font-size: 11px;">
        Načítám přehled pokojů a lůžek...
      </div>
    `;
    return;
  }

  const curHouse = internalAccommodationHouses.find((h) => h.id === selectedInternalHouseId) || internalAccommodationHouses[0];

  // 1. Banner
  let selectionBannerHtml = '';
  if (selectedInternalBed) {
    selectionBannerHtml = `
      <div class="acc-selection-banner" style="margin-bottom: 8px;">
        <div class="acc-selection-info" style="font-size: 11px;">
          <span style="font-size: 16px;">🛏️</span>
          <div>
            <strong>${isBuilderMode ? 'Vyzkoušené lůžko:' : 'Vybráno:'}</strong> ${escapeHtml(selectedInternalBed.houseName)} &bull; ${escapeHtml(selectedInternalBed.bedLabel)}
            <span style="margin-left: 6px; font-weight: bold; color: #000080;">(${selectedInternalBed.priceCzk} Kč / ${selectedInternalBed.priceEur} €)</span>
          </div>
        </div>
        <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px;" onclick="clearInternalSelectedBed('${targetRootId}', ${isBuilderMode})">Zrušit / Změnit</button>
      </div>
    `;
  } else {
    selectionBannerHtml = `
      <div class="acc-selection-banner" style="background: #fffbeb; border-color: #fde68a; margin-bottom: 8px;">
        <div class="acc-selection-info" style="color: #92400e; font-size: 11px;">
          <span style="font-size: 14px;">ℹ️</span>
          <span>${isBuilderMode ? 'Živá mapa obsazenosti pokojů. Kliknutím na volné lůžko (+) můžete vyzkoušet interakci.' : 'Zatím nemáte vybráno lůžko. Klikněte níže na volné lůžko (+) nebo zvolte vlastní ubytování.'}</span>
        </div>
      </div>
    `;
  }

  // 2. Záložky domů
  const houseTilesHtml = internalAccommodationHouses.map((h) => {
    const isActive = h.id === curHouse.id;
    const isSelectedInThisHouse = selectedInternalBed && selectedInternalBed.houseName === h.name;
    const priceText = h.priceCzk ? `${h.priceCzk} Kč / ${h.priceEur} €` : 'Zdarma';
    const capText = h.unlimited ? 'Neomezeno' : (h.freeBeds > 0 ? `${h.freeBeds} volných` : 'Vyprodáno');

    return `
      <div class="acc-house-tile ${isActive ? 'active' : ''}" onclick="selectInternalHouse('${escapeHtml(h.id)}', '${targetRootId}', ${isBuilderMode})" style="cursor: pointer;">
        <div>
          <div class="acc-house-tile-title" style="font-size: 11px;">
            ${escapeHtml(h.shortName || h.name)}
            ${isSelectedInThisHouse ? ' <span style="color:#059669; font-size:11px;">✓</span>' : ''}
          </div>
          <div class="acc-house-tile-sub" style="font-size: 10px;">${escapeHtml(h.subtitle || '')}</div>
        </div>
        <div class="acc-house-tile-meta" style="font-size: 10px;">
          <span class="acc-house-price">${priceText}</span>
          <span class="acc-house-cap">${capText}</span>
        </div>
      </div>
    `;
  }).join('');

  // 3. Canvas pokojů
  let canvasHtml = '';
  if (curHouse.unlimited) {
    const isChosen = selectedInternalBed && (selectedInternalBed.houseName === curHouse.name || selectedInternalBed.houseName === curHouse.shortName);
    canvasHtml = `
      <div class="acc-rooms-canvas">
        <div class="acc-room-card card-unlimited ${isChosen ? 'card-selected-red' : ''}" style="text-align: center; padding: 16px 12px; background: #fff;">
          <h3 style="margin: 0 0 6px 0; font-size: 13px; font-weight: bold; color: ${isChosen ? '#b30000' : '#1e293b'};">
            ${escapeHtml(curHouse.name)}
            ${isChosen ? ' <span class="acc-room-badge badge-selected-red" style="font-size:10px; vertical-align:middle;">📍 Označeno</span>' : ''}
          </h3>
          <p style="margin: 0 0 10px 0; font-size: 11px; color: #475569; max-width: 440px; margin-inline: auto;">
            ${escapeHtml(curHouse.subtitle || 'Pokud si účastník zajišťuje nocleh sám nebo na akci dojíždí, zvolí tuto možnost.')}
          </p>
          <button type="button" class="win-btn ${isChosen ? 'btn-default' : ''}" onclick="selectInternalBed('${escapeHtml(curHouse.name)}', '${curHouse.id === 'nepotrebuji' ? 'Bez ubytování' : 'Vlastní ubytování'}', 0, 0, '${escapeHtml(curHouse.name)}', '${targetRootId}', ${isBuilderMode})">
            ${isChosen ? '✓ Tato možnost je vybrána' : `Zvolit ${escapeHtml(curHouse.shortName || curHouse.name)}`}
          </button>
        </div>
      </div>
    `;
  } else {
    const roomCardsHtml = (curHouse.rooms || []).map((r) => {
      let cardClass = 'acc-room-card';
      if (r.badgeColor === '#e53935') cardClass += ' card-female';
      else if (r.badgeColor === '#039be5') cardClass += ' card-male';
      else if (r.badgeColor === '#5e35b1') cardClass += ' card-family';

      // Zjistíme, zda je v tomto pokoji vybrané lůžko účastníka
      const isRoomSelected = !!(selectedInternalBed &&
        (selectedInternalBed.houseName === curHouse.name ||
         selectedInternalBed.houseName === curHouse.shortName ||
         selectedInternalBed.houseName === curHouse.id) &&
        (
          (selectedInternalBed.roomName && (selectedInternalBed.roomName === r.name || r.name.includes(selectedInternalBed.roomName) || selectedInternalBed.roomName.includes(r.name))) ||
          (selectedInternalBed.bedLabel && (selectedInternalBed.bedLabel.startsWith(r.name) || selectedInternalBed.bedLabel.includes(r.name) || r.name.includes(selectedInternalBed.bedLabel.split('/')[0]?.trim()))) ||
          (r.beds && r.beds.some((b) => b.bedLabel === selectedInternalBed.bedLabel || (selectedInternalBed.bedLabel && b.bedLabel.toLowerCase() === selectedInternalBed.bedLabel.toLowerCase())))
        )
      );

      if (isRoomSelected) {
        cardClass += ' card-selected-red';
      }

      const bedsHtml = (r.beds || []).map((b) => {
        const isThisSelected = selectedInternalBed &&
          (selectedInternalBed.houseName === curHouse.name || selectedInternalBed.houseName === curHouse.shortName) &&
          (selectedInternalBed.bedLabel && selectedInternalBed.bedLabel.toLowerCase() === b.bedLabel.toLowerCase());

        if (isThisSelected) {
          return `
            <div class="acc-bed-item" title="Aktuálně vybrané lůžko ${b.bedLabel}">
              <div class="acc-bed-arch selected selected-red" title="Aktuálně vybrané lůžko">
                <span class="acc-bed-check">✓</span>
              </div>
              <span class="acc-bed-label" style="font-weight: bold; color: #b30000;">Lůžko ${b.bedIndex}</span>
            </div>
          `;
        }

        // Původní lůžko účastníka v edit módu (pokud bylo opuštěno kvůli vyzkoušení jiného, umožníme se na něj vrátit)
        const isOwnOriginalBed = editOriginalBed &&
          (editOriginalBed.houseName === curHouse.name || editOriginalBed.houseName === curHouse.shortName) &&
          (editOriginalBed.bedLabel && editOriginalBed.bedLabel.toLowerCase() === b.bedLabel.toLowerCase());

        if (isOwnOriginalBed && !isThisSelected) {
          return `
            <div class="acc-bed-item" onclick="selectInternalBed('${escapeHtml(curHouse.name)}', '${escapeHtml(b.bedLabel)}', ${r.priceCzk}, ${r.priceEur}, '${escapeHtml(r.name)}', '${targetRootId}', ${isBuilderMode})" title="Původní lůžko účastníka (kliknutím vrátit)">
              <div class="acc-bed-arch available" style="border-color: #cc0000; background: #ffe6e6;" title="Původní lůžko účastníka">
                <span class="acc-bed-plus" style="color: #cc0000;">↩</span>
              </div>
              <span class="acc-bed-label" style="color: #b30000; font-weight: bold;">Lůžko ${b.bedIndex}</span>
            </div>
          `;
        }

        if (b.isOccupied) {
          const genderIcon = b.gender === 'Žena' ? ' ♀' : (b.gender === 'Muž' ? ' ♂' : '');
          const tooltipText = `${b.occupant}${genderIcon}`;
          return `
            <div class="acc-bed-item is-occupied" title="${escapeHtml(tooltipText)} (${escapeHtml(b.bedLabel)})">
              <div class="acc-bed-arch occupied" title="${escapeHtml(tooltipText)}"></div>
              <span class="acc-bed-label">${escapeHtml(b.occupant)}</span>
            </div>
          `;
        }

        return `
          <div class="acc-bed-item" onclick="selectInternalBed('${escapeHtml(curHouse.name)}', '${escapeHtml(b.bedLabel)}', ${r.priceCzk}, ${r.priceEur}, '${escapeHtml(r.name)}', '${targetRootId}', ${isBuilderMode})" title="Kliknutím vybrat lůžko ${b.bedLabel}">
            <div class="acc-bed-arch available" title="Kliknutím vybrat lůžko">
              <span class="acc-bed-plus">+</span>
            </div>
            <span class="acc-bed-label">Lůžko ${b.bedIndex}</span>
          </div>
        `;
      }).join('');

      return `
        <div class="${cardClass}">
          <div class="acc-room-header">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="acc-room-title">${escapeHtml(r.name)}</span>
              ${isRoomSelected ? `<span class="acc-room-badge badge-selected-red">📍 Označený pokoj</span>` : ''}
              ${r.badge ? `<span class="acc-room-badge">${escapeHtml(r.badge)}</span>` : ''}
            </div>
            <span class="acc-room-price" style="font-size: 10px; color: ${isRoomSelected ? '#b30000' : '#555'}; font-weight: ${isRoomSelected ? 'bold' : 'normal'};">
              ${r.priceCzk} Kč &bull; ${r.freeCount} / ${r.bedsCount} volno
            </span>
          </div>
          <div class="acc-beds-row">
            ${bedsHtml}
          </div>
        </div>
      `;
    }).join('');

    canvasHtml = `
      <div class="acc-rooms-canvas">
        ${roomCardsHtml}
      </div>
    `;
  }

  root.innerHTML = `
    ${selectionBannerHtml}
    <div class="acc-house-selector" style="margin-bottom: 6px;">
      ${houseTilesHtml}
    </div>
    ${canvasHtml}
  `;

  // Auto-scroll ke zvolenému červenému pokoji, aby byl ihned v zorném poli
  const redCard = root.querySelector('.card-selected-red');
  if (redCard) {
    setTimeout(() => {
      redCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 40);
  }
}

export function applyRecordAccommodation(rec) {
  if (rec.accommodation_house || rec.accommodation_bed) {
    const hStr = String(rec.accommodation_house || '').trim().toLowerCase();
    const matchHouse = internalAccommodationHouses.find((h) =>
      h.name.toLowerCase() === hStr ||
      (h.shortName && h.shortName.toLowerCase() === hStr) ||
      h.id.toLowerCase() === hStr ||
      h.name.toLowerCase().includes(hStr) ||
      hStr.includes(h.name.toLowerCase())
    );

    let roomName = '';
    if (rec.accommodation_bed) {
      const parts = rec.accommodation_bed.split('/');
      roomName = parts[0].trim();
    }

    selectedInternalBed = {
      houseName: matchHouse ? matchHouse.name : (rec.accommodation_house || ''),
      bedLabel: rec.accommodation_bed || '',
      roomName,
      priceCzk: 0,
      priceEur: 0,
    };
    editOriginalBed = { ...selectedInternalBed };

    if (matchHouse) selectedInternalHouseId = matchHouse.id;
    renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  } else {
    selectedInternalBed = null;
    editOriginalBed = null;
    renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  }
}

export function resetInternalBedSelection({ clearOriginal = false } = {}) {
  if (clearOriginal) editOriginalBed = null;
  selectedInternalBed = null;
}
