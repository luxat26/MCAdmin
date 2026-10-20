// ==========================================================================
//  Participant Registration Form Client Logic (/f/:slug)
//  Independent, clean, modern UI with Win98 soul – zero admin dependencies
// ==========================================================================

let formMeta = null;
let wizardSteps = [];
let currentStepIndex = 0;

// Accommodation state
let accommodationHouses = [];
let selectedHouseId = null;
let selectedBed = null; // { houseName, bedLabel, roomName, priceCzk, priceEur }

const SECTION_DEFS = [
  { id: 'sec-personal', title: '1. Osobní údaje & CASD', groups: ['personal', 'address', 'casd', 'event'] },
  { id: 'sec-accommodation', title: '2. Ubytování & Pokoje', groups: ['accommodation'], isAccommodation: true },
  { id: 'sec-catering', title: '3. Kuchyně & Strava', groups: ['catering'] },
  { id: 'sec-workshops', title: '4. Workshopy & Skupinky', groups: ['workshops', 'groups'] },
  { id: 'sec-finance', title: '5. Finance, Slevy & Tričko', groups: ['merch', 'discounts', 'volunteer', 'finance', 'emergency', 'other'], isFinance: true },
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getSlugFromLocation() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if ((parts[0] === 'f' || parts[0] === 'r') && parts[1]) {
    return decodeURIComponent(parts[1]);
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('form') || 'hlavni-2026';
}

async function initParticipantForm() {
  const slug = getSlugFromLocation();
  const loadingCard = document.getElementById('loadingCard');
  const closedCard = document.getElementById('closedCard');
  const activeView = document.getElementById('activeFormView');

  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}?_t=${Date.now()}`);
    if (!res.ok) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = 'Formulář nebyl nalezen';
      document.getElementById('closedText').textContent = 'Zkontrolujte prosím odkaz, který jste obdrželi od organizátorů akce.';
      return;
    }

    formMeta = await res.json();
    document.title = `${formMeta.title} – Přihláška`;

    if (!formMeta.is_active) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = `${formMeta.title} – Přihlašování uzavřeno`;
      document.getElementById('closedText').textContent =
        formMeta.description || 'Registrace na tuto akci již byly uzavřeny. V případě dotazů kontaktujte organizátory.';
      return;
    }

    document.getElementById('eventTitle').textContent = formMeta.title;
    const descEl = document.getElementById('eventDesc');
    if (formMeta.description) {
      descEl.textContent = formMeta.description;
      descEl.style.display = 'block';
    } else {
      descEl.style.display = 'none';
    }

    renderFormFields(formMeta.fields || []);
    setupLayoutMode(formMeta.layout_mode || 'steps');

    loadingCard.style.display = 'none';
    activeView.style.display = 'block';

    // Načteme živá data pokojů a lůžek na pozadí
    await loadAccommodationData(slug);
    updateLivePriceTally();
  } catch (err) {
    loadingCard.style.display = 'none';
    closedCard.style.display = 'block';
    document.getElementById('closedTitle').textContent = 'Chyba načítání formuláře';
    document.getElementById('closedText').textContent = 'Nepodařilo se spojit se serverem. Zkuste prosím obnovit stránku.';
  }
}

// ------------------------------------------------ Accommodation Data & Picker ----
async function loadAccommodationData(slug) {
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}/rooms?_t=${Date.now()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.houses && Array.isArray(data.houses)) {
      accommodationHouses = data.houses;
      if (!selectedHouseId && accommodationHouses.length > 0) {
        selectedHouseId = accommodationHouses[0].id;
      }
      renderAccommodationPicker();
    }
  } catch (err) {
    console.warn('Chyba při stahování obsazenosti pokojů:', err);
  }
}

function selectHouse(houseId) {
  selectedHouseId = houseId;
  renderAccommodationPicker();
}

function selectBed(houseName, bedLabel, priceCzk, priceEur, roomName) {
  selectedBed = { houseName, bedLabel, roomName, priceCzk: Number(priceCzk || 0), priceEur: Number(priceEur || 0) };

  const houseInput = document.getElementById('f_accommodation_house');
  const bedInput = document.getElementById('f_accommodation_bed');
  const accCb = document.getElementById('f_accommodation');

  if (houseInput) houseInput.value = houseName;
  if (bedInput) bedInput.value = bedLabel;
  if (accCb) accCb.checked = (houseName !== 'Nepotřebuji ubytování' && bedLabel !== 'Bez ubytování');

  clearSingleFieldError('accommodation_bed');
  renderAccommodationPicker();
  updateLivePriceTally();
}

function clearSelectedBed() {
  selectedBed = null;
  const houseInput = document.getElementById('f_accommodation_house');
  const bedInput = document.getElementById('f_accommodation_bed');
  const accCb = document.getElementById('f_accommodation');

  if (houseInput) houseInput.value = '';
  if (bedInput) bedInput.value = '';
  if (accCb) accCb.checked = false;

  renderAccommodationPicker();
  updateLivePriceTally();
}

function renderAccommodationPicker() {
  const root = document.getElementById('accommodationPickerRoot');
  if (!root) return;

  if (!accommodationHouses.length) {
    root.innerHTML = `
      <div style="padding: 16px; text-align: center; color: var(--text-secondary); font-size: 13.5px;">
        Načítám přehled ubytovacích kapacit a volných lůžek…
      </div>
    `;
    return;
  }

  const curHouse = accommodationHouses.find((h) => h.id === selectedHouseId) || accommodationHouses[0];

  // 1. Horní informační panel vybraného lůžka
  let selectionBannerHtml = '';
  if (selectedBed) {
    selectionBannerHtml = `
      <div class="acc-selection-banner">
        <div class="acc-selection-info">
          <span style="font-size: 18px;">🛏️</span>
          <div>
            <strong>Vybráno:</strong> ${escapeHtml(selectedBed.houseName)} &bull; ${escapeHtml(selectedBed.bedLabel)}
            <span style="margin-left: 8px; font-weight: 700; color: #1e3a5f;">(${selectedBed.priceCzk} Kč / ${selectedBed.priceEur} €)</span>
          </div>
        </div>
        <button type="button" class="btn btn-secondary" style="padding: 4px 12px; font-size: 12px;" onclick="clearSelectedBed()">Zrušit / Změnit výběr</button>
      </div>
    `;
  } else {
    selectionBannerHtml = `
      <div class="acc-selection-banner" style="background: #fffbeb; border-color: #fde68a;">
        <div class="acc-selection-info" style="color: #92400e;">
          <span style="font-size: 18px;">ℹ️</span>
          <span>Zatím nemáte vybráno žádné lůžko. Klikněte níže na volné lůžko (+) nebo zvolte vlastní ubytování.</span>
        </div>
      </div>
    `;
  }

  // 2. Záložky / dlaždice objektů
  const houseTilesHtml = accommodationHouses.map((h) => {
    const isActive = h.id === curHouse.id;
    const isSelectedInThisHouse = selectedBed && selectedBed.houseName === h.name;
    const priceText = h.priceCzk ? `${h.priceCzk} Kč / ${h.priceEur} €` : 'Zdarma';
    const capText = h.unlimited ? 'Neomezeno' : (h.freeBeds > 0 ? `${h.freeBeds} volných` : 'Vyprodáno');

    return `
      <div class="acc-house-tile ${isActive ? 'active' : ''}" onclick="selectHouse('${escapeHtml(h.id)}')">
        <div>
          <div class="acc-house-tile-title">
            ${escapeHtml(h.shortName || h.name)}
            ${isSelectedInThisHouse ? ' <span style="color:#059669; font-size:12px;">✓</span>' : ''}
          </div>
          <div class="acc-house-tile-sub">${escapeHtml(h.subtitle || '')}</div>
        </div>
        <div class="acc-house-tile-meta">
          <span class="acc-house-price">${priceText}</span>
          <span class="acc-house-cap">${capText}</span>
        </div>
      </div>
    `;
  }).join('');

  // 3. Canvas pokojů pro aktivní objekt
  let canvasHtml = '';
  if (curHouse.unlimited) {
    const isChosen = selectedBed && selectedBed.houseName === curHouse.name;
    canvasHtml = `
      <div class="acc-rooms-canvas">
        <div class="acc-room-card card-unlimited" style="text-align: center; padding: 24px 16px;">
          <h3 style="margin: 0 0 8px 0; font-size: 16px; font-weight: 700; color: #1e293b;">${escapeHtml(curHouse.name)}</h3>
          <p style="margin: 0 0 16px 0; font-size: 13.5px; color: #475569; max-width: 480px; margin-inline: auto;">
            ${escapeHtml(curHouse.subtitle || 'Pokud si zajišťujete nocleh sami nebo na akci dojíždíte, zvolte tuto možnost.')}
          </p>
          <button type="button" class="btn ${isChosen ? 'btn-secondary' : 'btn-primary'}" onclick="selectBed('${escapeHtml(curHouse.name)}', '${curHouse.id === 'nepotrebuji' ? 'Bez ubytování' : 'Vlastní ubytování'}', 0, 0, '${escapeHtml(curHouse.name)}')">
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

      const bedsHtml = (r.beds || []).map((b) => {
        if (b.isOccupied) {
          const genderIcon = b.gender === 'Žena' ? ' ♀' : (b.gender === 'Muž' ? ' ♂' : '');
          const tooltipText = `${b.occupant}${genderIcon}`;
          return `
            <div class="acc-bed-item is-occupied" data-tooltip="${escapeHtml(tooltipText)}">
              <div class="acc-bed-arch occupied" title="${escapeHtml(tooltipText)}"></div>
              <span class="acc-bed-label">${escapeHtml(b.occupant)}</span>
            </div>
          `;
        }

        const isThisSelected = selectedBed && selectedBed.houseName === curHouse.name && selectedBed.bedLabel === b.bedLabel;
        if (isThisSelected) {
          return `
            <div class="acc-bed-item">
              <div class="acc-bed-arch selected" title="Vámi vybrané lůžko">
                <span class="acc-bed-check">✓</span>
              </div>
              <span class="acc-bed-label" style="font-weight: 700; color: #047857;">Lůžko ${b.bedIndex}</span>
            </div>
          `;
        }

        return `
          <div class="acc-bed-item" onclick="selectBed('${escapeHtml(curHouse.name)}', '${escapeHtml(b.bedLabel)}', ${r.priceCzk}, ${r.priceEur}, '${escapeHtml(r.name)}')">
            <div class="acc-bed-arch available" title="Kliknutím zarezervovat lůžko">
              <span class="acc-bed-plus">+</span>
            </div>
            <span class="acc-bed-label">Lůžko ${b.bedIndex}</span>
          </div>
        `;
      }).join('');

      return `
        <div class="${cardClass}">
          <div class="acc-room-header">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="acc-room-name">${escapeHtml(r.name)}</span>
              ${r.badge ? `<span class="acc-room-badge">${escapeHtml(r.badge)}</span>` : ''}
            </div>
            <span class="acc-room-price">${r.priceCzk} Kč &bull; ${r.freeCount} / ${r.bedsCount} volno</span>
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
    <div style="font-size: 13px; color: var(--text-secondary); margin-bottom: 2px;">
      Vyberte si ubytovací objekt a konkrétní volné lůžko (<b>+</b>). Obsazená lůžka zobrazují křestní jméno a iniciálu účastníka pro snadnější domluvu s přáteli.
    </div>
    ${selectionBannerHtml}
    <div class="acc-house-selector">
      ${houseTilesHtml}
    </div>
    ${canvasHtml}
  `;
}

// ------------------------------------------------ Live Dynamic Price Tally ----
function updateLivePriceTally() {
  const root = document.getElementById('livePriceBreakdownRoot');
  const form = document.getElementById('participantForm');
  if (!form) return;

  const ticketType = form.elements.ticket_type?.value || 'Standard';
  const tshirtWanted = form.elements.tshirt_wanted?.value === 'Ano';
  const teamRole = form.elements.team_role?.value || '';
  const hallDonationRaw = form.elements.hall_donation?.value || '0 Kč';

  // 1. Konferenční poplatek
  let baseFee = 1100;
  if (ticketType.toLowerCase().includes('sobot') || ticketType === 'Sobotár') {
    baseFee = 350;
  }

  // 2. Sleva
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

  // 3. Ubytování
  const accFee = selectedBed ? Number(selectedBed.priceCzk || 0) : 0;

  // 4. Tričko
  const tshirtFee = tshirtWanted ? 350 : 0;

  // 5. Příspěvek na provoz haly
  const hallMatch = hallDonationRaw.match(/(\d+)/);
  const hallDonationFee = hallMatch ? Number(hallMatch[1]) : 0;

  const totalSum = effectiveConferenceFee + accFee + tshirtFee + hallDonationFee;

  // Zapíšeme do skrytého pole total_price
  const priceInput = form.elements.total_price;
  if (priceInput) priceInput.value = `${totalSum} Kč`;

  if (!root) return;

  root.innerHTML = `
    <div style="font-weight: 700; font-size: 14.5px; color: var(--text-main); margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between;">
      <span>💰 Předběžná kalkulace přihlášky</span>
      <span style="font-size: 18px; color: #1e3a5f;">Celkem: ${totalSum} Kč</span>
    </div>
    <div style="display: flex; flex-direction: column; gap: 6px; font-size: 13px;">
      <div style="display: flex; justify-content: space-between; border-bottom: 1px dashed #e2e8f0; padding-bottom: 4px;">
        <span style="color: var(--text-secondary);">Základní konferenční poplatek (${escapeHtml(ticketType)}):</span>
        <span style="font-weight: 600;">${baseFee} Kč</span>
      </div>
      ${discountAmount > 0 ? `
        <div style="display: flex; justify-content: space-between; border-bottom: 1px dashed #e2e8f0; padding-bottom: 4px; color: #047857;">
          <span>Sleva (${escapeHtml(discountLabel)}):</span>
          <span style="font-weight: 700;">-${discountAmount} Kč</span>
        </div>
      ` : ''}
      <div style="display: flex; justify-content: space-between; border-bottom: 1px dashed #e2e8f0; padding-bottom: 4px;">
        <span style="color: var(--text-secondary);">Ubytování (${escapeHtml(selectedBed?.houseName || 'Zatím nevybráno')}):</span>
        <span style="font-weight: 600;">${accFee} Kč</span>
      </div>
      ${tshirtWanted ? `
        <div style="display: flex; justify-content: space-between; border-bottom: 1px dashed #e2e8f0; padding-bottom: 4px;">
          <span style="color: var(--text-secondary);">Oficiální tričko MC2026:</span>
          <span style="font-weight: 600;">350 Kč</span>
        </div>
      ` : ''}
      ${hallDonationFee > 0 ? `
        <div style="display: flex; justify-content: space-between; border-bottom: 1px dashed #e2e8f0; padding-bottom: 4px;">
          <span style="color: var(--text-secondary);">Dobrovolný dar na provoz haly:</span>
          <span style="font-weight: 600;">+${hallDonationFee} Kč</span>
        </div>
      ` : ''}
      <div style="display: flex; justify-content: space-between; padding-top: 6px; font-size: 14px; font-weight: 800; color: #0f172a;">
        <span>Celková částka k úhradě:</span>
        <span style="color: #1e3a5f; font-size: 16px;">${totalSum} Kč</span>
      </div>
    </div>
  `;
}

// ------------------------------------------------ Form Field Rendering ----
function renderFieldControl(f) {
  const reqStar = f.required ? '<span class="required-star">*</span>' : '';
  const isFullWidth = f.type === 'textarea' || f.type === 'bool' || f.key === 'street';

  if (f.type === 'bool') {
    const text = escapeHtml(f.formLabel || f.label);
    return `
      <div class="field-item full-width" data-field-key="${escapeHtml(f.key)}">
        <label class="checkbox-card" for="f_${escapeHtml(f.key)}">
          <input type="checkbox" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" ${f.required ? 'required' : ''}>
          <span class="checkbox-card-text">${text}${reqStar}</span>
        </label>
        <div class="field-error-msg" id="err-${escapeHtml(f.key)}"></div>
      </div>
    `;
  }

  let controlHtml = '';
  if (f.type === 'select') {
    const opts = (f.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
    controlHtml = `
      <select class="field-select" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" ${f.required ? 'required' : ''}>
        <option value="" disabled selected>Vyberte možnost…</option>
        ${opts}
      </select>
    `;
  } else if (f.type === 'textarea') {
    controlHtml = `
      <textarea class="field-textarea" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}"
        ${f.max ? `maxlength="${f.max}"` : ''}
        ${f.required ? 'required' : ''}
        placeholder="${escapeHtml(f.placeholder || '')}"></textarea>
    `;
  } else {
    const inputType =
      f.type === 'email' ? 'email' :
      f.type === 'tel' ? 'tel' :
      f.type === 'date' ? 'date' :
      f.type === 'number' ? 'number' : 'text';
    controlHtml = `
      <input class="field-input" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}"
        type="${inputType}"
        ${f.max ? `maxlength="${f.max}"` : ''}
        ${f.required ? 'required' : ''}
        placeholder="${escapeHtml(f.placeholder || '')}">
    `;
  }

  return `
    <div class="field-item ${isFullWidth ? 'full-width' : ''}" data-field-key="${escapeHtml(f.key)}">
      <label class="field-label" for="f_${escapeHtml(f.key)}">${escapeHtml(f.label)}${reqStar}</label>
      ${controlHtml}
      <div class="field-error-msg" id="err-${escapeHtml(f.key)}"></div>
    </div>
  `;
}

function renderFormFields(fields) {
  const container = document.getElementById('sectionsContainer');
  const extraConsents = document.getElementById('extraConsentsContainer');
  container.innerHTML = '';
  extraConsents.innerHTML = '';
  extraConsents.style.display = 'none';

  // Odfiltrovat consent fields (např. photo_consent) pro umístění k GDPR souhlasu
  const mainFields = [];
  const consentFields = [];
  for (const f of fields) {
    if (f.key === 'photo_consent') consentFields.push(f);
    else mainFields.push(f);
  }

  if (consentFields.length) {
    extraConsents.style.display = 'flex';
    extraConsents.style.flexDirection = 'column';
    extraConsents.innerHTML = consentFields.map(renderFieldControl).join('');
  }

  wizardSteps = [];

  for (const sec of SECTION_DEFS) {
    const secFields = mainFields.filter((f) => sec.groups.includes(f.group || 'other'));

    if (sec.isAccommodation) {
      const sectionEl = document.createElement('section');
      sectionEl.className = 'form-section';
      sectionEl.dataset.stepSection = sec.id;

      // Další volitelná pole pro ubytování (např. stay_dates)
      const nonBedFields = secFields.filter((f) => f.key !== 'accommodation' && f.key !== 'accommodation_house' && f.key !== 'accommodation_bed');

      sectionEl.innerHTML = `
        <h2 class="section-title">${escapeHtml(sec.title)}</h2>
        <div class="field-item full-width" style="margin-bottom: 10px;">
          <input type="hidden" id="f_accommodation_house" name="accommodation_house" value="">
          <input type="hidden" id="f_accommodation_bed" name="accommodation_bed" value="">
          <input type="checkbox" id="f_accommodation" name="accommodation" value="Ano" style="display: none;">
          <div id="accommodationPickerRoot" class="acc-container"></div>
          <div class="field-error-msg" id="err-accommodation_bed"></div>
        </div>
        ${nonBedFields.length ? `
          <div class="fields-grid" style="margin-top: 14px;">
            ${nonBedFields.map(renderFieldControl).join('')}
          </div>
        ` : ''}
      `;
      container.appendChild(sectionEl);
      wizardSteps.push({ id: sec.id, title: sec.title, element: sectionEl, fields: secFields, isAccommodation: true });
      continue;
    }

    if (!secFields.length) continue;

    const sectionEl = document.createElement('section');
    sectionEl.className = 'form-section';
    sectionEl.dataset.stepSection = sec.id;
    sectionEl.innerHTML = `
      <h2 class="section-title">${escapeHtml(sec.title)}</h2>
      <div class="fields-grid">
        ${secFields.map(renderFieldControl).join('')}
      </div>
      ${sec.isFinance ? '<div id="livePriceBreakdownRoot" style="margin-top: 18px;"></div>' : ''}
    `;
    container.appendChild(sectionEl);
    wizardSteps.push({ id: sec.id, title: sec.title, element: sectionEl, fields: secFields, isFinance: sec.isFinance });
  }

  // Závěrečný krok potvrzení a GDPR
  const consentSec = document.getElementById('consentSection');
  wizardSteps.push({
    id: 'consent',
    title: 'Dokončení',
    element: consentSec,
    fields: [...consentFields, { key: 'gdpr_consent', label: 'Souhlas GDPR', type: 'bool', required: true }]
  });

  // Reaktivní přepočet ceny a promazání chyb při psaní
  document.getElementById('participantForm').addEventListener('input', (e) => {
    const name = e.target?.name;
    if (!name) return;
    clearSingleFieldError(name);
    if (['tshirt_wanted', 'team_role', 'hall_donation', 'ticket_type'].includes(name)) {
      updateLivePriceTally();
    }
  });

  document.getElementById('participantForm').addEventListener('change', (e) => {
    const name = e.target?.name;
    if (!name) return;
    if (['tshirt_wanted', 'team_role', 'hall_donation', 'ticket_type'].includes(name)) {
      updateLivePriceTally();
    }
  });
}

function setupLayoutMode(mode) {
  const progressBar = document.getElementById('stepsProgressBar');
  const singleFooter = document.getElementById('singlePageFooter');
  const stepsFooter = document.getElementById('stepsFooter');

  if (mode === 'steps' && wizardSteps.length > 1) {
    progressBar.style.display = 'flex';
    singleFooter.style.display = 'none';
    stepsFooter.style.display = 'flex';
    currentStepIndex = 0;
    updateWizardUI();
  } else {
    progressBar.style.display = 'none';
    singleFooter.style.display = 'flex';
    stepsFooter.style.display = 'none';
    wizardSteps.forEach((s) => {
      s.element.style.display = 'block';
    });
  }
}

function updateWizardUI() {
  const progressBar = document.getElementById('stepsProgressBar');
  progressBar.innerHTML = wizardSteps.map((s, idx) => {
    const stateClass = idx === currentStepIndex ? 'active' : idx < currentStepIndex ? 'completed' : '';
    const numContent = idx < currentStepIndex ? '✓' : idx + 1;
    return `
      <div class="step-indicator ${stateClass}" onclick="jumpToWizardStep(${idx})">
        <span class="step-num">${numContent}</span>
        <span>${escapeHtml(s.title)}</span>
      </div>
    `;
  }).join('');

  wizardSteps.forEach((s, idx) => {
    s.element.style.display = idx === currentStepIndex ? 'block' : 'none';
  });

  const prevBtn = document.getElementById('prevStepBtn');
  const nextBtn = document.getElementById('nextStepBtn');
  const submitStepsBtn = document.getElementById('submitBtnSteps');
  const counterLabel = document.getElementById('stepCounterLabel');

  prevBtn.style.visibility = currentStepIndex === 0 ? 'hidden' : 'visible';
  counterLabel.textContent = `Krok ${currentStepIndex + 1} z ${wizardSteps.length}`;

  const isLast = currentStepIndex === wizardSteps.length - 1;
  nextBtn.style.display = isLast ? 'none' : 'inline-flex';
  submitStepsBtn.style.display = isLast ? 'inline-flex' : 'none';

  // Při příchodu na finance aktualizovat přehled
  if (wizardSteps[currentStepIndex]?.isFinance) {
    updateLivePriceTally();
  }
}

function validateStepFields(stepIndex) {
  const step = wizardSteps[stepIndex];
  if (!step) return true;
  let valid = true;
  const form = document.getElementById('participantForm');

  // Ubytovací krok vyžaduje vybrané lůžko nebo variantu ubytování
  if (step.isAccommodation) {
    const bedVal = document.getElementById('f_accommodation_bed')?.value;
    if (!bedVal) {
      setFieldError('accommodation_bed', 'Vyberte si prosím konkrétní lůžko nebo zvolte možnost Vlastní / Bez ubytování.');
      valid = false;
    }
  }

  for (const f of step.fields) {
    if (!f.required) continue;
    const el = form.elements[f.key];
    if (!el) continue;
    if (f.type === 'bool') {
      if (!el.checked) {
        setFieldError(f.key, 'Toto potvrzení je povinné.');
        valid = false;
      }
    } else if (!String(el.value || '').trim()) {
      setFieldError(f.key, 'Toto pole je povinné.');
      valid = false;
    }
  }
  return valid;
}

function changeWizardStep(delta) {
  hideErrorBanner();
  if (delta > 0 && !validateStepFields(currentStepIndex)) {
    return;
  }
  const next = currentStepIndex + delta;
  if (next < 0 || next >= wizardSteps.length) return;
  currentStepIndex = next;
  updateWizardUI();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function jumpToWizardStep(targetIdx) {
  if (targetIdx === currentStepIndex) return;
  if (targetIdx > currentStepIndex) {
    for (let i = currentStepIndex; i < targetIdx; i++) {
      if (!validateStepFields(i)) {
        currentStepIndex = i;
        updateWizardUI();
        return;
      }
    }
  }
  currentStepIndex = targetIdx;
  updateWizardUI();
}

function clearAllErrors() {
  hideErrorBanner();
  document.querySelectorAll('.field-error-msg').forEach((el) => {
    el.textContent = '';
    el.classList.remove('visible');
  });
  document.querySelectorAll('.has-error').forEach((el) => {
    el.classList.remove('has-error');
  });
}

function clearSingleFieldError(key) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.remove('visible');
  }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) inputEl.classList.remove('has-error');
}

function setFieldError(key, msg) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) {
    errEl.textContent = msg;
    errEl.classList.add('visible');
  }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) inputEl.classList.add('has-error');
}

function showErrorBanner(msg) {
  const banner = document.getElementById('errorBanner');
  banner.textContent = msg;
  banner.className = 'alert-banner error';
}

function hideErrorBanner() {
  const banner = document.getElementById('errorBanner');
  banner.textContent = '';
  banner.className = 'alert-banner';
}

async function onSubmitParticipantForm(e) {
  e.preventDefault();
  clearAllErrors();

  const form = document.getElementById('participantForm');
  const payload = {
    form_id: formMeta.id,
    slug: formMeta.slug,
    website: form.elements.website?.value || '',
    gdpr_consent: !!document.getElementById('gdpr_consent')?.checked,
    accommodation_house: form.elements.accommodation_house?.value || '',
    accommodation_bed: form.elements.accommodation_bed?.value || '',
    accommodation: form.elements.accommodation?.checked ? 'Ano' : 'Ne',
  };

  for (const f of formMeta.fields || []) {
    const el = form.elements[f.key];
    if (!el) continue;
    if (f.type === 'bool') {
      payload[f.key] = el.checked ? 'Ano' : 'Ne';
    } else {
      payload[f.key] = String(el.value ?? '').trim();
    }
  }

  const btnSingle = document.getElementById('submitBtnSingle');
  const btnSteps = document.getElementById('submitBtnSteps');
  if (btnSingle) { btnSingle.disabled = true; btnSingle.textContent = 'Odesílám přihlášku…'; }
  if (btnSteps) { btnSteps.disabled = true; btnSteps.textContent = 'Odesílám přihlášku…'; }

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await res.json();

    if (res.status === 409) {
      // Konflikt dvojí rezervace lůžka
      showErrorBanner(result.error || 'Vybrané lůžko bylo právě obsazeno. Vyberte si prosím jiné volné lůžko.');
      await loadAccommodationData(formMeta.slug);
      const accStepIdx = wizardSteps.findIndex((s) => s.isAccommodation);
      if (accStepIdx >= 0) {
        currentStepIndex = accStepIdx;
        updateWizardUI();
      }
      return;
    }

    if (!res.ok) {
      if (result.errors) {
        let firstErrorStep = null;
        for (const [k, msg] of Object.entries(result.errors)) {
          setFieldError(k, msg);
          if (firstErrorStep === null && formMeta.layout_mode === 'steps') {
            const idx = wizardSteps.findIndex((s) => s.fields.some((f) => f.key === k) || (k.startsWith('accommodation') && s.isAccommodation));
            if (idx >= 0) firstErrorStep = idx;
          }
        }
        if (firstErrorStep !== null && firstErrorStep !== currentStepIndex) {
          currentStepIndex = firstErrorStep;
          updateWizardUI();
        }
        showErrorBanner('Zkontrolujte prosím zvýrazněná pole ve formuláři.');
      } else {
        showErrorBanner(result.error || 'Odeslání přihlášky se nezdařilo.');
      }
      return;
    }

    // Úspěch
    renderSuccessConfirmation(result.id, payload);
  } catch (err) {
    showErrorBanner('Nepodařilo se odeslat přihlášku. Zkontrolujte prosím připojení k internetu.');
  } finally {
    if (btnSingle) { btnSingle.disabled = false; btnSingle.textContent = 'Odeslat přihlášku'; }
    if (btnSteps) { btnSteps.disabled = false; btnSteps.textContent = 'Odeslat přihlášku'; }
  }
}

function renderSuccessConfirmation(regId, payload) {
  document.getElementById('activeFormView').style.display = 'none';
  const successCard = document.getElementById('successCard');
  successCard.style.display = 'block';

  const summaryBox = document.getElementById('regSummaryBox');
  const summaryRows = [
    { label: 'Akce', val: formMeta.title },
    { label: 'Evidenční číslo přihlášky', val: `#${regId}` },
  ];

  if (payload.first_name || payload.last_name) {
    summaryRows.push({ label: 'Jméno a příjmení', val: `${payload.first_name || ''} ${payload.last_name || ''}`.trim() });
  }
  if (payload.email) summaryRows.push({ label: 'E-mail', val: payload.email });
  if (payload.accommodation_house) summaryRows.push({ label: 'Ubytování', val: `${payload.accommodation_house} (${payload.accommodation_bed || ''})` });
  if (payload.total_price) summaryRows.push({ label: 'Předběžná částka', val: payload.total_price });

  summaryBox.innerHTML = summaryRows.map((r) => `
    <div class="reg-summary-row">
      <span class="reg-summary-label">${escapeHtml(r.label)}</span>
      <span class="reg-summary-val">${escapeHtml(r.val)}</span>
    </div>
  `).join('');

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetForAnotherRegistration() {
  const form = document.getElementById('participantForm');
  if (form) form.reset();
  clearSelectedBed();
  clearAllErrors();
  document.getElementById('successCard').style.display = 'none';
  document.getElementById('activeFormView').style.display = 'block';
  if (formMeta?.layout_mode === 'steps') {
    currentStepIndex = 0;
    updateWizardUI();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

window.changeWizardStep = changeWizardStep;
window.jumpToWizardStep = jumpToWizardStep;
window.onSubmitParticipantForm = onSubmitParticipantForm;
window.resetForAnotherRegistration = resetForAnotherRegistration;
window.selectHouse = selectHouse;
window.selectBed = selectBed;
window.clearSelectedBed = clearSelectedBed;

window.addEventListener('DOMContentLoaded', initParticipantForm);
