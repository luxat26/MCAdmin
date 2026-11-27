// =============================================================================
//  Layer 0 Domain: výpočet ceny registrace (issue #122)
//  Čistý modul bez závislostí (ZERO imports) – stejný soubor běží na serveru
//  i v prohlížeči (/js/shared/pricing.js), aby byl výpočet ceny SSOT.
// =============================================================================

/**
 * Výchozí ceníkové položky Mission Campu (Kč).
 */
export const PRICING_DEFAULTS = Object.freeze({
  standardFee: 1100,
  saturdayFee: 350,
  tshirtFee: 350,
});

function cleanRoomName(name) {
  return String(name ?? '').trim().replace(/^Pokoj\s*-\s*/i, 'Pokoj ');
}

function toFinitePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Určí cenu ubytování podle vybraného objektu a pokoje/lůžka.
 * @param {Record<string, unknown>} values
 * @param {Array<{ name?: string, priceCzk?: number, unlimited?: boolean, rooms?: Array<{ name?: string, priceCzk?: number, beds?: Array<{ bedLabel?: string }> }> }>} [accommodationHouses=[]]
 * @returns {{ amount: number, houseName: string, bedLabel: string }}
 */
export function resolveAccommodationPrice(values, accommodationHouses = []) {
  const houseName = String(values?.accommodation_house ?? '').trim();
  const bedLabel = String(values?.accommodation_bed ?? '').trim();
  if (!houseName) return { amount: 0, houseName: '', bedLabel: '' };

  const houseLower = houseName.toLowerCase();
  const house = (accommodationHouses || []).find(
    (h) => String(h?.name ?? '').trim().toLowerCase() === houseLower,
  );
  if (!house) return { amount: 0, houseName, bedLabel };

  if (bedLabel === 'Bez ubytování' || String(house.name ?? '').trim().toLowerCase() === 'nepotřebuji ubytování') {
    return { amount: 0, houseName: house.name, bedLabel };
  }

  let matchedRoom = null;
  if (bedLabel) {
    const bedLower = bedLabel.toLowerCase();
    const bedRoomPart = bedLabel.split('/')[0].trim();
    const bedRoomPartLower = bedRoomPart.toLowerCase();
    const cleanBedRoomLower = cleanRoomName(bedRoomPart).toLowerCase();
    matchedRoom = (house.rooms || []).find((room) => {
      if ((room.beds || []).some((b) => String(b?.bedLabel ?? '').trim().toLowerCase() === bedLower)) {
        return true;
      }
      const roomNameTrimLower = String(room.name ?? '').trim().toLowerCase();
      return cleanRoomName(room.name).toLowerCase() === cleanBedRoomLower || roomNameTrimLower === bedRoomPartLower;
    }) || null;
  }

  const housePrice = toFinitePrice(house.priceCzk) ?? 0;
  if (house.unlimited) {
    const roomPrice = matchedRoom ? toFinitePrice(matchedRoom.priceCzk) : null;
    return { amount: Math.max(0, roomPrice ?? housePrice), houseName: house.name, bedLabel };
  }

  if (!bedLabel) return { amount: 0, houseName: house.name, bedLabel: '' };
  const roomPrice = matchedRoom ? toFinitePrice(matchedRoom.priceCzk) : null;
  return { amount: Math.max(0, roomPrice ?? housePrice), houseName: house.name, bedLabel };
}

/**
 * Spočítá celkovou cenu registrace a rozpis položek (v Kč, nikdy záporná).
 * @param {Record<string, unknown>} [values={}]
 * @param {{ accommodationHouses?: Array<object>, discounts?: Array<{ label?: string, amount?: number, percent?: number }> }} [options={}]
 * @returns {{ total: number, items: Array<{ kind: string, label: string, amount: number, ticketType?: string, discountLabel?: string, houseName?: string }> }}
 */
export function computePrice(values = {}, { accommodationHouses = [], discounts = [] } = {}) {
  const ticketType = String(values?.ticket_type ?? '').trim() || 'Standard';
  const baseFee = ticketType.toLowerCase().includes('sobot')
    ? PRICING_DEFAULTS.saturdayFee
    : PRICING_DEFAULTS.standardFee;

  const teamRole = String(values?.team_role ?? '').trim();
  let teamDiscount = 0;
  if (teamRole.includes('-100%')) teamDiscount = baseFee;
  else if (teamRole.includes('-50%')) teamDiscount = Math.round(baseFee * 0.5);
  else if (teamRole.includes('-200 Kč')) teamDiscount = Math.min(baseFee, 200);
  const teamDiscountLabel = teamDiscount > 0 ? teamRole : '';
  const effectiveConferenceFee = Math.max(0, baseFee - teamDiscount);

  const acc = resolveAccommodationPrice(values, accommodationHouses);
  const tshirtWanted = String(values?.tshirt_wanted ?? '').trim() === 'Ano';
  const tshirtFee = tshirtWanted ? PRICING_DEFAULTS.tshirtFee : 0;

  const hallMatch = String(values?.hall_donation ?? '').match(/(\d+)/);
  const hallDonationFee = hallMatch ? Math.max(0, Number(hallMatch[1])) : 0;

  const items = [
    {
      kind: 'base',
      label: `Základní konferenční poplatek (${ticketType})`,
      ticketType,
      amount: baseFee,
    },
  ];
  if (teamDiscount > 0) {
    items.push({
      kind: 'team_discount',
      label: `Sleva (${teamDiscountLabel})`,
      discountLabel: teamDiscountLabel,
      amount: -teamDiscount,
    });
  }
  items.push({
    kind: 'accommodation',
    label: `Ubytování (${acc.houseName || 'Zatím nevybráno'})`,
    houseName: acc.houseName,
    amount: acc.amount,
  });
  if (tshirtFee > 0) {
    items.push({ kind: 'tshirt', label: 'Oficiální tričko MC2026', amount: tshirtFee });
  }
  if (hallDonationFee > 0) {
    items.push({ kind: 'donation', label: 'Dobrovolný dar na provoz haly', amount: hallDonationFee });
  }

  let runningTotal = effectiveConferenceFee + acc.amount + tshirtFee + hallDonationFee;
  for (const d of discounts || []) {
    if (!d) continue;
    const { label, amount, percent } = d;
    const raw = percent !== undefined
      ? Math.round(runningTotal * (Number(percent) || 0) / 100)
      : Math.round(Number(amount) || 0);
    const applied = Math.max(0, Math.min(runningTotal, raw));
    if (applied > 0) {
      runningTotal -= applied;
      const dLabel = String(label || '').trim();
      const displayLabel = dLabel && dLabel.toLowerCase() !== 'sleva' ? `Sleva (${dLabel})` : 'Sleva';
      items.push({
        kind: 'rule_discount',
        label: displayLabel,
        discountLabel: dLabel || 'Sleva',
        amount: -applied,
      });
    }
  }

  return { total: Math.max(0, Math.round(runningTotal)), items };
}
