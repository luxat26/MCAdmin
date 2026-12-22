// =============================================================================
//  Layer 0 Domain: popisky pokojů a lůžek a jejich výklad (issue #352)
// =============================================================================

/** Sestaví normalizovaný název pokoje pro popisek lůžka („Pokoj - 01“ → „Pokoj 01“). */
export function cleanRoomName(name) {
  return String(name ?? '').trim().replace(/^Pokoj\s*-\s*/i, 'Pokoj ');
}

/** Popisek lůžka pro zobrazení i uložení do `accommodation_bed`. */
export function formatRoomBedLabel(roomName, bedIndex, unlimited = false) {
  return unlimited ? String(roomName ?? '').trim() : `${cleanRoomName(roomName)} / Lůžko ${bedIndex}`;
}

/** Text lůžka pro porovnání: bez ohledu na velikost písmen a počet mezer. */
export const bedKey = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Počet lůžek pokoje (nejméně 1). */
export const bedsCountOf = (room) => Math.max(1, Math.floor(Number(room?.bedsCount) || 1));

/**
 * Najde pokoj a lůžko podle libovolného zápisu („Pokoj 01 / Lůžko 1“, „Pokoj - 01 / Lůžko 1“, jen „Pokoj 01“).
 * Přesný název pokoje má přednost před zkráceným, aby se dva různé pokoje nespletly.
 * Jediné místo, kde se text lůžka vykládá: obsazenost, kolize i určení pokoje tak vidí totéž.
 * @param {{ rooms?: Array<object> }} house
 * @param {unknown} bedLabel
 * @returns {{ room: object, bedIndex: number|null } | null} `bedIndex: null` = celý pokoj (zápis bez lůžka)
 */
export function findRoomBed(house, bedLabel) {
  const full = bedKey(bedLabel);
  if (!full) return null;
  const rooms = house?.rooms || [];
  const findRoom = (name) => rooms.find((r) => bedKey(r.name) === name)
    || rooms.find((r) => bedKey(cleanRoomName(r.name)) === bedKey(cleanRoomName(name)));

  const [, name, index] = /^(.+) \/ lůžko ([1-9]\d*)$/.exec(full) || [];
  const room = name ? findRoom(name) : null;
  if (room && Number(index) <= bedsCountOf(room)) return { room, bedIndex: Number(index) };
  const wholeRoom = findRoom(full);
  return wholeRoom ? { room: wholeRoom, bedIndex: null } : null;
}

/** Popisek lůžka v rámci objektu; shodují-li se zkrácené názvy dvou pokojů, zůstane celý název. */
export function houseBedLabel(house, room, bedIndex) {
  const clean = bedKey(cleanRoomName(room.name));
  const clash = (house.rooms || []).some((r) => r !== room && bedKey(cleanRoomName(r.name)) === clean);
  return clash ? `${String(room.name).trim()} / Lůžko ${bedIndex}` : formatRoomBedLabel(room.name, bedIndex);
}
