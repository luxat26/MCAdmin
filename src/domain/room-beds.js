// =============================================================================
//  Layer 0 Domain: popisky pokojů a lůžek a jejich výklad (issue #352)
// =============================================================================

import { bedKey, cleanRoomName, findRoomBed } from './pricing.js';

// Výklad textu lůžka je v pricing.js, který jde do prohlížeče bez dalších importů.
export { bedKey, bedsCountOf, cleanRoomName, findRoomBed } from './pricing.js';

/** Popisek lůžka pro zobrazení i uložení do `accommodation_bed`. */
export function formatRoomBedLabel(roomName, bedIndex, unlimited = false) {
  if (unlimited) return String(roomName ?? '').trim();
  const suffix = ` / Lůžko ${bedIndex}`;
  return `${cleanRoomName(roomName).slice(0, Math.max(0, 80 - suffix.length))}${suffix}`;
}

/** Popisek pokoje v rámci objektu; shodují-li se zkrácené názvy dvou pokojů, zůstane celý název. */
export function houseRoomLabel(house, room) {
  const clean = bedKey(cleanRoomName(room.name));
  const clash = (house.rooms || []).some((r) => r !== room && !r.archived && bedKey(cleanRoomName(r.name)) === clean);
  return clash ? String(room.name).trim() : cleanRoomName(room.name);
}

/** Popisek lůžka v rámci objektu. */
export const houseBedLabel = (house, room, bedIndex) => {
  const roomLabel = houseRoomLabel(house, room);
  const suffix = ` / Lůžko ${bedIndex}`;
  return `${roomLabel.slice(0, Math.max(0, 80 - suffix.length))}${suffix}`;
};

/**
 * Text pro účastníka a tisk: u společné místnosti (#477) jen její název bez interního čísla místa, jinak uložený popisek.
 * @param {object|undefined} house
 * @param {unknown} bedLabel uložená hodnota `accommodation_bed`
 */
export function publicBedLabel(house, bedLabel) {
  const room = findRoomBed(house, bedLabel)?.room;
  return room?.shared ? houseRoomLabel(house, room) : bedLabel;
}
