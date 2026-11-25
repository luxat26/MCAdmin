// =============================================================================
//  Layer 0 Domain: omezení pokoje podle pohlaví (issue #121 / ticket #9)
//  Zdroj: sloupec „Pro koho“ (audience) číselníku pokojů; u statické konfigurace odznak.
// =============================================================================

import { BADGE_AUDIENCE } from './catalog-seed.js';
import { formatRoomBedLabel } from './catalog-options.js';

const AUDIENCE_GENDER = { 'Jen ženy': 'Žena', 'Jen muži': 'Muž' };
const lower = (v) => String(v ?? '').trim().toLowerCase();

/** „Pro koho“ je pokoj: z číselníku, jinak odvozené z odznaku statické konfigurace. */
export function roomAudience(room) {
  return room?.audience || BADGE_AUDIENCE[room?.badge] || 'Kdokoli';
}

/** Zda smí účastník daného pohlaví do pokoje s daným určením (Rodiny/Kdokoli = bez omezení). */
export function audienceAllowsGender(audience, gender) {
  const required = AUDIENCE_GENDER[audience];
  return !required || lower(gender) === lower(required);
}

/**
 * Ověří, že pokoj s vybraným lůžkem odpovídá pohlaví účastníka.
 * Neznámý objekt/lůžko neřeší (to hlídá checkAccommodationBedChoice).
 * @returns {{ ok: boolean, error?: string }}
 */
export function checkRoomAudience(houseConfigs, houseName, bedLabel, gender) {
  const house = (houseConfigs || []).find((h) => lower(h.name) === lower(houseName));
  if (!house || house.unlimited) return { ok: true };
  const target = lower(bedLabel);
  const room = (house.rooms || []).find((r) => {
    const count = Math.max(1, Math.floor(Number(r.bedsCount) || 1));
    for (let i = 1; i <= count; i++) if (lower(formatRoomBedLabel(r.name, i)) === target) return true;
    return false;
  });
  if (!room) return { ok: true };
  const audience = roomAudience(room);
  if (audienceAllowsGender(audience, gender)) return { ok: true };
  const who = audience === 'Jen ženy' ? 'jen pro ženy' : 'jen pro muže';
  return {
    ok: false,
    error: `Pokoj „${room.name}“ je určen ${who}. Zkontrolujte prosím pohlaví, nebo vyberte jiné lůžko.`,
  };
}
