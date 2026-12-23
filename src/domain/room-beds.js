// =============================================================================
//  Layer 0 Domain: popisky pokojů a lůžek a jejich výklad (issue #352)
// =============================================================================

import { bedKey, cleanRoomName } from './pricing.js';

// Výklad textu lůžka je v pricing.js, který jde do prohlížeče bez dalších importů.
export { bedKey, bedsCountOf, cleanRoomName, findRoomBed } from './pricing.js';

/** Popisek lůžka pro zobrazení i uložení do `accommodation_bed`. */
export function formatRoomBedLabel(roomName, bedIndex, unlimited = false) {
  return unlimited ? String(roomName ?? '').trim() : `${cleanRoomName(roomName)} / Lůžko ${bedIndex}`;
}

/** Popisek lůžka v rámci objektu; shodují-li se zkrácené názvy dvou pokojů, zůstane celý název. */
export function houseBedLabel(house, room, bedIndex) {
  const clean = bedKey(cleanRoomName(room.name));
  const clash = (house.rooms || []).some((r) => r !== room && bedKey(cleanRoomName(r.name)) === clean);
  return clash ? `${String(room.name).trim()} / Lůžko ${bedIndex}` : formatRoomBedLabel(room.name, bedIndex);
}
