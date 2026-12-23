// =============================================================================
//  Layer 0 Domain: společná místnost bez výběru lůžka (#477)
//  Uložená hodnota je běžný popisek „Místnost / Lůžko N“; N je interní pořadí, které přiděluje server.
//  O obsazenosti rozhoduje počet registrací, ne čísla (správce smí přeplnit a kapacita se smí snížit).
// =============================================================================

import { groupByRoom } from './catalog-options.js';
import { bedsCountOf, findRoomBed, houseBedLabel } from './room-beds.js';

const lower = (v) => String(v ?? '').trim().toLowerCase();

/**
 * Stav společné místnosti, na kterou ukazuje výběr; null = výběr do společné místnosti nemíří.
 * @param {Array<object>} houseConfigs
 * @param {string} houseName
 * @param {string} bedLabel název místnosti, případně s číslem místa
 * @param {Array<object>} occupiedRows ostatní registrace s ubytováním
 * @returns {{ roomName: string, count: number, capacity: number, isFull: boolean, hasOwnPlace: boolean, freeLabel: string } | null}
 *   `hasOwnPlace` = výběr už obsahuje číslo, které nikdo jiný nemá; `freeLabel` = popisek s nejnižším volným číslem
 */
export function findSharedPlace(houseConfigs, houseName, bedLabel, occupiedRows) {
  const house = (houseConfigs || []).find((h) => lower(h.name) === lower(houseName));
  const found = house && !house.unlimited ? findRoomBed(house, bedLabel) : null;
  if (!found?.room.shared) return null;
  const { room, bedIndex } = found;
  const { count, beds } = groupByRoom(house, occupiedRows).get(room) || { count: 0, beds: new Map() };
  const capacity = bedsCountOf(room);
  let free = 1;
  while (beds.has(free)) free += 1;
  return {
    roomName: room.name, count, capacity, isFull: count >= capacity,
    hasOwnPlace: bedIndex !== null && !beds.has(bedIndex),
    freeLabel: houseBedLabel(house, room, free),
  };
}
