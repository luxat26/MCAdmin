// ==========================================================================
//  Form Studio: Interní mapa pokojů a lůžek (náhled v editoru)
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { studio } from './studio-state.js';

// ------------------------------------------------ Internal Accommodation Logic ----
let internalAccommodationHouses = [];
let selectedInternalHouseId = null;
let selectedInternalBed = null; // { houseName, bedLabel, roomName, priceCzk, priceEur }
let internalAccommodationStatus = 'loading'; // 'loading' | 'error' | 'ready' (#23)
let internalAccommodationSlug = null;
let internalAccommodationRequest = 0;

export async function loadInternalAccommodation(slug) {
  const formSlug = slug || studio.currentForm?.slug || 'hlavni-2026';
  if (formSlug !== internalAccommodationSlug) {
    // Přepnutý ročník: nezobrazovat objekty ani výběr předchozího ročníku (#23).
    internalAccommodationSlug = formSlug;
    internalAccommodationHouses = [];
    selectedInternalHouseId = null;
    selectedInternalBed = null;
    internalAccommodationStatus = 'loading';
    renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
  }
  const requestId = ++internalAccommodationRequest;
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(formSlug)}/rooms?_t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (requestId !== internalAccommodationRequest) return;
    internalAccommodationHouses = Array.isArray(data.houses) ? data.houses : [];
    internalAccommodationStatus = 'ready';
    if (!internalAccommodationHouses.some((h) => h.id === selectedInternalHouseId)) {
      selectedInternalHouseId = internalAccommodationHouses[0]?.id ?? null;
    }
  } catch (err) {
    console.warn('Chyba při stahování pokojů pro interní studio:', err);
    if (requestId !== internalAccommodationRequest) return;
    internalAccommodationStatus = 'error';
  }
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
  updateBuilderAccBadge();
}

export function updateBuilderAccBadge() {
  const badge = document.getElementById('builderAccStatsBadge');
  if (!badge) return;
  if (!internalAccommodationHouses.length) {
    badge.textContent = internalAccommodationStatus === 'ready' ? '(žádné ubytovací objekty)' : '';
    return;
  }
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
  renderInternalAccommodationPicker(targetRootId || 'builderAccommodationPickerRoot', isBuilderMode);
}

export function selectInternalBed(houseName, bedLabel, priceCzk, priceEur, roomName, targetRootId, isBuilderMode) {
  selectedInternalBed = { houseName, bedLabel, roomName, priceCzk: Number(priceCzk || 0), priceEur: Number(priceEur || 0) };
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);

  if (isBuilderMode) {
    showActionToast(`Lůžko ${bedLabel} vybráno (${houseName})`);
  }
}

export function clearInternalSelectedBed(targetRootId, isBuilderMode) {
  selectedInternalBed = null;
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
}

export function toggleBuilderAccommodationMap(forceState) {
  const box = document.getElementById('builderAccommodationBox');
  if (!box) return;
  const shouldShow = forceState !== undefined ? !!forceState : box.hidden;
  box.hidden = !shouldShow;
  const btn = document.getElementById('toggleBuilderMapBtn');
  if (btn) btn.classList.toggle('active', shouldShow);
  if (shouldShow) {
    renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
  }
}

export function renderInternalAccommodationPicker(targetRootId = 'builderAccommodationPickerRoot', isBuilderMode = true) {
  const root = document.getElementById(targetRootId);
  if (!root) return;

  if (!internalAccommodationHouses.length) {
    const message = {
      loading: 'Načítám přehled pokojů a lůžek...',
      error: '⚠️ Přehled pokojů se nepodařilo načíst. Zkuste obnovit stránku.',
      ready: 'Tento ročník zatím nemá žádné ubytovací objekty. Přidejte je v Číselníkách (Ubytovací objekty a Pokoje), nebo je převezměte z minulého ročníku v okně Databáze (📥 Převzít z ročníku).',
    }[internalAccommodationStatus] || '';
    root.innerHTML = `
      <div style="padding: 10px; text-align: center; color: ${internalAccommodationStatus === 'error' ? '#a00' : '#666'}; font-size: 11px;">
        ${escapeHtml(message)}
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
          <button type="button" class="win-btn ${isChosen ? 'btn-default' : ''}" onclick="${isChosen
            ? `clearInternalSelectedBed('${targetRootId}', ${isBuilderMode})`
            : `selectInternalBed('${escapeHtml(curHouse.name)}', '${curHouse.id === 'nepotrebuji' ? 'Bez ubytování' : 'Vlastní ubytování'}', 0, 0, '${escapeHtml(curHouse.name)}', '${targetRootId}', ${isBuilderMode})`}"${isChosen ? ' title="Kliknutím výběr zrušíte"' : ''}>
            ${isChosen ? '✓ Vybráno (kliknutím zrušit)' : `Zvolit ${escapeHtml(curHouse.shortName || curHouse.name)}`}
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
            <div class="acc-bed-item" onclick="clearInternalSelectedBed('${targetRootId}', ${isBuilderMode})" title="Aktuálně vybrané lůžko ${escapeHtml(b.bedLabel)} – kliknutím výběr zrušíte">
              <div class="acc-bed-arch selected selected-red" title="Kliknutím výběr zrušíte">
                <span class="acc-bed-check">✓</span>
              </div>
              <span class="acc-bed-label" style="font-weight: bold; color: #b30000;">Lůžko ${b.bedIndex}</span>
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
