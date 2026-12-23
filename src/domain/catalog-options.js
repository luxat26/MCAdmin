// =============================================================================
//  Layer 0 Domain: možnosti polí formuláře z číselníků (epic #102, PR3).
//  Čistá logika bez DB: z detailů číselníků sestaví položky výběru,
//  popisky „Název – Lektor“, kapacity a obsazenost.
// =============================================================================

import { splitWorkshopLabel, SHARED_ROOM_COLUMN } from './catalog-seed.js';
import { roomAudience } from './room-audience.js';
import { isNoLodgingHouse } from './pricing.js';
import { formatRoomBedLabel, bedKey, bedsCountOf, findRoomBed, houseBedLabel, houseRoomLabel } from './room-beds.js';

export { cleanRoomName, formatRoomBedLabel } from './room-beds.js';

/** Termíny workshopů potřebují k popisku i bloky, workshopy, lektory a místnosti. */
const TERM_CATALOGS = ['workshop_terms', 'blocks', 'workshops', 'lecturers', 'rooms'];
/** Ubytovací objekty potřebují k živé nabídce pokojů i číselník Pokoje. */
const HOUSE_CATALOGS = ['houses', 'rooms_accommodation'];

const lower = (v) => String(v ?? '').trim().toLowerCase();
const rowsById = (detail) => new Map((detail?.rows || []).map((r) => [r.id, r]));

/**
 * Prázdná kapacita znamená „bez omezení“ (null), jinak celé nezáporné číslo.
 * @param {unknown} raw
 * @returns {number|null}
 */
function toCapacity(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
}

/**
 * Popisek termínu ve formuláři: „Název – Lektor, Lektor“.
 * @param {string} name
 * @param {string[]} lecturers
 */
function formatTermLabel(name, lecturers = []) {
  return lecturers.length ? `${name} – ${lecturers.join(', ')}` : name;
}

/**
 * Catalog slugy, které resolver potřebuje načíst pro daná pole.
 * @param {Array<{ catalogSource?: { catalog: string } }>} fields
 */
export function requiredCatalogSlugs(fields) {
  const slugs = new Set();
  for (const f of fields) {
    const slug = f.catalogSource?.catalog;
    if (!slug) continue;
    if (slug === 'workshop_terms') TERM_CATALOGS.forEach((s) => slugs.add(s));
    else if (slug === 'houses') HOUSE_CATALOGS.forEach((s) => slugs.add(s));
    else slugs.add(slug);
  }
  return [...slugs];
}

/** Staré názvy řádku pro daný sloupec (přejmenování, migrace hodnot). */
function aliasesOf(row, key) {
  const list = row?.aliases?.[key];
  return Array.isArray(list) ? list.map((a) => String(a)) : [];
}

function termItems(source, catalogs) {
  const blocks = rowsById(catalogs.blocks);
  const workshops = rowsById(catalogs.workshops);
  const lecturers = rowsById(catalogs.lecturers);
  const rooms = rowsById(catalogs.rooms);
  const wantedBlock = lower(source.filter?.block);
  const items = [];
  for (const term of catalogs.workshop_terms?.rows || []) {
    const block = blocks.get(term.data?.block);
    if (!block || (wantedBlock && lower(block.data?.code) !== wantedBlock)) continue;
    const workshop = workshops.get(term.data?.workshop);
    const name = String(workshop?.data?.name ?? '').trim();
    if (!name) continue;
    const lecturerRows = (workshop.data.lecturers || []).map((id) => lecturers.get(id)).filter(Boolean);
    const names = lecturerRows.map((r) => r.data?.name).filter(Boolean);
    const primaryPhotoId = Number(lecturerRows[0]?.data?.photo_attachment_id);
    const lecturerPhotoUrl = Number.isInteger(primaryPhotoId) && primaryPhotoId > 0
      ? `/api/public/catalog-attachments/${primaryPhotoId}`
      : '';
    const roomRow = rooms.get(term.data?.room);
    items.push({
      value: name,
      label: formatTermLabel(name, names),
      archived: term.archived || workshop.archived || block.archived,
      capacity: toCapacity(term.data?.capacity),
      rowId: term.id,
      workshopRowId: workshop.id,
      aliases: aliasesOf(workshop, 'name'),
      aliasTargets: [{ rowId: workshop.id, column: 'name' }],
      lecturers: names,
      lecturersLabel: names.join(', '),
      room: String(roomRow?.data?.name || roomRow?.data?.code || '').trim(),
      roomCode: String(roomRow?.data?.code || '').trim(),
      roomLocation: String(roomRow?.data?.location || '').trim(),
      time: String(block?.data?.time || '').trim(),
      blockCode: String(block?.data?.code || '').trim(),
      blockDay: String(block?.data?.day || '').trim(),
      blockPart: String(block?.data?.part || '').trim(),
      category: String(workshop.data?.category ?? '').trim(),
      briefDescription: String(workshop.data?.brief_description ?? '').trim(),
      interactionRate: String(workshop.data?.interaction_rate ?? '').trim(),
      targetAudience: String(workshop.data?.target_audience ?? '').trim(),
      whatToBring: String(workshop.data?.what_to_bring ?? '').trim(),
      lecturerPhotoUrl,
    });
  }
  return items;
}

function columnItems(source, catalogs) {
  const key = source.column || 'name';
  const byValue = new Map();
  for (const row of catalogs[source.catalog]?.rows || []) {
    const value = String(row.data?.[key] ?? '').trim();
    if (!value) continue;
    const prev = byValue.get(lower(value));
    // Hodnota sdílená více řádky (velikost trička) je archivovaná, až když jsou archivované všechny.
    if (prev) {
      prev.archived = prev.archived && row.archived;
      prev.aliases = [...new Set([...prev.aliases, ...aliasesOf(row, key)])];
      prev.aliasTargets.push({ rowId: row.id, column: key });
    } else {
      byValue.set(lower(value), {
        value, label: value, archived: row.archived, capacity: null, rowId: row.id,
        aliases: aliasesOf(row, key), aliasTargets: [{ rowId: row.id, column: key }],
      });
    }
  }
  return [...byValue.values()];
}

/**
 * Položky výběru pro všechna pole s `catalogSource` (aktivní i archivované).
 * Pole, jehož číselník neexistuje, ve výsledku chybí (zůstane ruční seznam).
 * @param {Array<{ key: string, catalogSource?: { catalog: string, column?: string, filter?: { block?: string } } }>} fields
 * @param {Record<string, { rows: Array<{ id: number, data: object, archived: boolean }> }>} catalogs
 * @returns {Record<string, Array<{ value: string, label: string, archived: boolean, capacity: number|null, rowId: number, aliases: string[], aliasTargets: Array<{ rowId: number, column: string }> }>>}
 */
export function buildFieldOptionSets(fields, catalogs) {
  const sets = {};
  for (const f of fields) {
    const source = f.catalogSource;
    if (!source || !catalogs[source.catalog]) continue;
    sets[f.key] = source.catalog === 'workshop_terms' ? termItems(source, catalogs) : columnItems(source, catalogs);
  }
  return sets;
}

/**
 * Najde položku podle uložené hodnoty (bez ohledu na velikost písmen).
 * @template {{ value: string }} T
 * @param {T[]} items
 * @param {unknown} value
 * @returns {T|null}
 */
export function findOptionItem(items, value) {
  const key = lower(value);
  if (!key) return null;
  return (items || []).find((i) => lower(i.value) === key) || null;
}

/**
 * Mapa starých názvů na aktuální hodnotu (klíč malými písmeny). Alias, který je
 * zároveň aktuální hodnotou jiné položky, se ignoruje: platná hodnota má přednost.
 * @param {Array<{ value: string, aliases?: string[] }>} items
 * @returns {Record<string, string>}
 */
export function buildAliasMap(items) {
  const current = new Set((items || []).map((i) => lower(i.value)));
  const map = {};
  for (const item of items || []) {
    for (const alias of item.aliases || []) {
      const key = lower(alias);
      if (key && !current.has(key) && !(key in map)) map[key] = item.value;
    }
  }
  return map;
}

/**
 * Doplní k položkám obsazenost.
 * @param {Array<{ value: string, capacity: number|null }>} items
 * @param {Map<string, number>} counts počty registrací podle hodnoty (klíč malými písmeny)
 */
export function withOccupancy(items, counts) {
  return items.map((item) => {
    const taken = counts.get(lower(item.value)) || 0;
    const left = item.capacity === null ? null : Math.max(0, item.capacity - taken);
    return { ...item, taken, left, full: left !== null && left <= 0 };
  });
}

/** Klíč varianty trička pro počty objednávek. */
export const shirtKey = (size, color) => `${lower(size)}|${lower(color)}`;

/**
 * Najde variantu trička (velikost + barva) v číselníku Trička.
 * @param {{ rows: Array<{ id: number, data: object, archived: boolean }> } | null} detail
 * @returns {{ rowId: number, stock: number|null, archived: boolean } | null}
 */
export function findShirtVariant(detail, size, color) {
  const key = shirtKey(size, color);
  const row = (detail?.rows || []).find((r) => shirtKey(r.data?.size, r.data?.color) === key);
  return row ? { rowId: row.id, stock: toCapacity(row.data?.stock), archived: row.archived } : null;
}

function numOr(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/**
 * Sestaví konfiguraci ubytovacích objektů a pokojů z aktivních řádků číselníků
 * (`houses` + `rooms_accommodation`). `0` je platná cena; dědí se z objektu jen při prázdné hodnotě.
 * @param {{ rows?: Array<object> } | null} housesCatalog
 * @param {{ rows?: Array<object> } | null} roomsCatalog
 * @param {Array<{ id: string, name: string }>} [staticConfig]
 * @param {{ withArchived?: boolean }} [options] `withArchived` = i archivované řádky, pro výklad dříve uložených hodnot
 */
export function buildCatalogAccommodationConfig(housesCatalog, roomsCatalog, staticConfig = [], { withArchived = false } = {}) {
  const activeHouses = (housesCatalog?.rows || []).filter((r) => withArchived || !r.archived);
  const activeRooms = (roomsCatalog?.rows || []).filter((r) => withArchived || !r.archived);
  const houses = [];

  for (const houseRow of activeHouses) {
    const name = String(houseRow.data?.name ?? '').trim();
    if (!name) continue;
    const housePriceCzk = numOr(houseRow.data?.price_czk, 0);
    const housePriceEur = numOr(houseRow.data?.price_eur, 0);
    const rooms = activeRooms
      .filter((r) => Number(r.data?.house) === houseRow.id)
      .map((r) => ({
        rowId: r.id,
        name: String(r.data?.name ?? '').trim(),
        bedsCount: Math.max(1, Math.floor(Number(r.data?.beds) || 1)),
        priceCzk: numOr(r.data?.price_czk, housePriceCzk),
        priceEur: numOr(r.data?.price_eur, housePriceEur),
        badge: r.data?.badge || null,
        badgeColor: r.data?.badge_color || null,
        audience: r.data?.audience || 'Kdokoli',
        shared: r.data?.[SHARED_ROOM_COLUMN.key] === true,
      }));

    const houseAliases = new Set(aliasesOf(houseRow, 'name').map(lower));
    const matched = (staticConfig || []).find((h) => lower(h.name) === lower(name) || houseAliases.has(lower(h.name)));
    houses.push({
      id: matched?.id || `house_${houseRow.id}`,
      rowId: houseRow.id,
      name,
      shortName: String(houseRow.data?.short_name || name).trim(),
      subtitle: String(houseRow.data?.subtitle ?? ''),
      priceCzk: housePriceCzk,
      priceEur: housePriceEur,
      unlimited: !!houseRow.data?.unlimited,
      rooms,
    });
  }
  return houses;
}

/**
 * Uložené registrace podle pokojů objektu: pokoj → { count, beds: lůžko → registrace };
 * klíč null = zápis bez lůžka (u běžného pokoje zabírá celý pokoj, ve společné místnosti jedno místo).
 * @returns {Map<object, { count: number, beds: Map<number|null, object> }>}
 */
export function groupByRoom(houseCfg, occupiedRows) {
  const takenByRoom = new Map();
  for (const r of occupiedRows || []) {
    if (lower(r.accommodation_house) !== lower(houseCfg.name)) continue;
    const found = findRoomBed(houseCfg, r.accommodation_bed);
    if (!found) continue;
    const taken = takenByRoom.get(found.room) || { count: 0, beds: new Map() };
    taken.count += 1;
    taken.beds.set(found.bedIndex, r);
    takenByRoom.set(found.room, taken);
  }
  return takenByRoom;
}

function publicOccupant(r) {
  const lastInitial = r.last_name ? ` ${String(r.last_name).trim().charAt(0)}.` : '';
  return { occupant: `${r.first_name || ''}${lastInitial}`.trim() || 'Účastník', gender: r.gender || null };
}

/**
 * Sestaví živou obsazenost objektů, pokojů a lůžek pro veřejné API (`/rooms`)
 * a zároveň spočítá obsazenost řádků číselníku `rooms_accommodation` (`roomCounts`).
 * Společná místnost (`shared`, #477) má místo lůžek jedinou volbu a jen počty, nikdy jména.
 * @param {Array<object>} houseConfigs
 * @param {Array<{ id: number, first_name?: string, last_name?: string, gender?: string, accommodation_house?: string, accommodation_bed?: string }>} occupiedRows
 * @returns {{ houses: Array<object>, roomCounts: Record<number, number> }}
 */
export function buildLiveAccommodationHouses(houseConfigs, occupiedRows) {
  const roomCounts = {};
  const houses = (houseConfigs || []).map((houseCfg) => {
    const unlimited = !!houseCfg.unlimited;
    const takenByRoom = groupByRoom(houseCfg, occupiedRows);
    const rooms = (houseCfg.rooms || []).map((room) => {
      const beds = [];
      const bedsCount = bedsCountOf(room);
      const taken = takenByRoom.get(room);
      const shared = !!room.shared && !unlimited;
      const sharedCount = taken?.count || 0;

      if (shared) {
        const isFull = sharedCount >= bedsCount;
        beds.push({ bedIndex: 1, bedLabel: houseRoomLabel(houseCfg, room), isOccupied: isFull, occupant: isFull ? 'Obsazeno' : null, gender: null });
      }
      for (let i = 1; !shared && i <= bedsCount; i++) {
        const row = taken?.beds.get(i) || taken?.beds.get(null);
        const occ = row && publicOccupant(row);
        beds.push({
          bedIndex: i,
          bedLabel: unlimited ? formatRoomBedLabel(room.name, i, true) : houseBedLabel(houseCfg, room, i),
          isOccupied: !unlimited && !!occ,
          occupant: occ?.occupant || null,
          gender: occ?.gender || null,
        });
      }

      const occupiedCount = shared ? sharedCount : beds.filter((b) => b.isOccupied).length;
      if (room.rowId) {
        roomCounts[room.rowId] = unlimited ? (taken?.count || 0) : occupiedCount;
      }

      return {
        name: room.name,
        badge: room.badge || null,
        badgeColor: room.badgeColor || null,
        audience: roomAudience(room),
        shared,
        bedsCount,
        occupiedCount,
        freeCount: Math.max(0, bedsCount - occupiedCount),
        priceCzk: room.priceCzk !== undefined ? room.priceCzk : houseCfg.priceCzk,
        priceEur: room.priceEur !== undefined ? room.priceEur : houseCfg.priceEur,
        beds,
      };
    });

    const totalBeds = rooms.reduce((sum, r) => sum + r.bedsCount, 0);
    const totalOccupied = rooms.reduce((sum, r) => sum + r.occupiedCount, 0);

    return {
      id: houseCfg.id,
      name: houseCfg.name,
      shortName: houseCfg.shortName || houseCfg.name,
      subtitle: houseCfg.subtitle || '',
      priceCzk: houseCfg.priceCzk,
      priceEur: houseCfg.priceEur,
      unlimited,
      totalBeds: unlimited ? 999 : totalBeds,
      occupiedBeds: totalOccupied,
      freeBeds: unlimited ? 999 : rooms.reduce((sum, r) => sum + r.freeCount, 0), // přeplněná místnost neubírá místa ostatním
      rooms,
    };
  });

  return { houses, roomCounts };
}

/**
 * Ověří, že vybraný objekt a lůžko existují v aktivní nabídce ubytování, a vrátí jednotný popisek lůžka.
 * `reason`: `missing` = u placeného objektu chybí lůžko, `gone` = objekt nebo lůžko není v nabídce.
 * Společná místnost (#477) se vybírá celá: případné číslo místa neplatí, vrací se `sharedRoom` a místo přidělí až zápis.
 * @param {Array<object>} houseConfigs
 * @param {string} houseName
 * @param {string} bedLabel
 * @returns {{ ok: boolean, unlimited?: boolean, bedLabel?: string, sharedRoom?: object, reason?: 'missing'|'gone', error?: string }}
 */
export function checkAccommodationBedChoice(houseConfigs, houseName, bedLabel) {
  const house = (houseConfigs || []).find((h) => lower(h.name) === lower(houseName));
  if (!house) return { ok: false, reason: 'gone', error: 'Vybraný ubytovací objekt už není v nabídce.' };

  const target = bedKey(bedLabel);
  const withoutBed = target === 'bez ubytování';
  const isNoLodging = isNoLodgingHouse(house); // stránka u něj posílá „Bez ubytování“, i když je přejmenovaný
  if (withoutBed || !target ? isNoLodging || (house.unlimited && !target) : house.unlimited) {
    return { ok: true, unlimited: true, bedLabel };
  }
  if (withoutBed || !target) {
    const what = (house.rooms || []).some((r) => r.shared) ? 'lůžko nebo místo ve společné místnosti,' : 'konkrétní lůžko';
    return { ok: false, reason: 'missing', error: `Vyberte si prosím ${what} nebo zvolte možnost Vlastní / Bez ubytování.` };
  }

  const found = findRoomBed(house, bedLabel);
  if (found?.room.shared) return { ok: true, unlimited: false, bedLabel: houseRoomLabel(house, found.room), sharedRoom: found.room };
  if (found?.bedIndex) return { ok: true, unlimited: false, bedLabel: houseBedLabel(house, found.room, found.bedIndex) };
  return {
    ok: false,
    reason: 'gone',
    error: `Lůžko „${bedLabel}“ v objektu „${houseName}“ už v nabídce neexistuje. Vyberte si prosím jiné volné lůžko.`,
  };
}

/**
 * Najde termín workshopu podle uložené hodnoty (název, alias, popisek nebo „Název - Lektor“).
 * @template {{ value: string, label?: string, aliases?: string[] }} T
 * @param {T[]} items
 * @param {unknown} raw
 * @param {Set<string>|null} [workshopNames=null] názvy všech workshopů malými písmeny; „A - B“ mezi nimi není popisek workshopu „A“
 * @returns {T|null}
 */
export function findWorkshopItem(items, raw, workshopNames = null) {
  const rawKey = lower(raw);
  if (!rawKey) return null;
  const list = items || [];
  const byValue = list.find((i) => lower(i.value) === rawKey);
  if (byValue) return byValue;
  const byAlias = list.find((i) => (i.aliases || []).some((a) => lower(a) === rawKey));
  if (byAlias) return byAlias;
  const byLabel = list.find((i) => lower(i.label) === rawKey);
  if (byLabel) return byLabel;
  if (workshopNames?.has(rawKey)) return null;
  const splitTitle = lower(splitWorkshopLabel(raw).title);
  if (!splitTitle) return null;
  return list.find(
    (i) => lower(i.value) === splitTitle || (i.aliases || []).some((a) => lower(a) === splitTitle),
  ) || null;
}

/**
 * Rozbalí vybrané workshopy (ws_block1..ws_block9) na e-mailové proměnné
 * (`ws_blockN_lektor`, `_mistnost`, `_kde`, `_cas`, `_popisek` + EN aliasy)
 * a strukturovaná data pro kartu účastníka na kiosku. Respektuje ADR-003.
 * @param {Record<string, unknown>} registration
 * @param {Record<string, Array<object>>} optionSets
 * @param {{ live?: boolean, allowedColumns?: string[]|null }} [options]
 * @returns {{ templateVars: Record<string, string>, kioskBlocks: Record<string, object> }}
 */
export function resolveWorkshopBlockDetails(registration, optionSets, { live = false, allowedColumns = null } = {}) {
  const templateVars = {};
  const kioskBlocks = {};
  const hasAllowedList = Array.isArray(allowedColumns);

  for (let i = 1; i <= 9; i++) {
    const key = `ws_block${i}`;
    if (hasAllowedList && !allowedColumns.includes(key)) continue;

    const raw = String(registration?.[key] ?? '').trim();
    if (!raw) {
      templateVars[`${key}_lektor`] = '';
      templateVars[`${key}_lecturer`] = '';
      templateVars[`${key}_mistnost`] = '';
      templateVars[`${key}_room`] = '';
      templateVars[`${key}_kde`] = '';
      templateVars[`${key}_location`] = '';
      templateVars[`${key}_cas`] = '';
      templateVars[`${key}_time`] = '';
      templateVars[`${key}_popisek`] = '';
      templateVars[`${key}_label`] = '';
      templateVars[`${key}_co_s_sebou`] = '';
      templateVars[`${key}_bring`] = '';
      continue;
    }

    const item = live ? findWorkshopItem(optionSets?.[key], raw) : null;
    let title;
    let lecturer;
    let room;
    let location;
    let time;
    let label;
    const whatToBring = item ? (item.whatToBring || '') : '';
    const day = item ? (item.blockDay || '') : '';
    const part = item ? (item.blockPart || '') : '';

    if (item) {
      title = item.value || raw;
      lecturer = item.lecturersLabel || '';
      room = item.room || '';
      location = item.roomLocation || '';
      time = item.time || '';
      label = item.label || raw;
    } else {
      const split = splitWorkshopLabel(raw);
      title = split.title || raw;
      lecturer = split.lecturers.join(', ');
      room = '';
      location = '';
      time = '';
      label = lecturer ? `${title} – ${lecturer}` : raw;
    }

    templateVars[`${key}_lektor`] = lecturer;
    templateVars[`${key}_lecturer`] = lecturer;
    templateVars[`${key}_mistnost`] = room;
    templateVars[`${key}_room`] = room;
    templateVars[`${key}_kde`] = location;
    templateVars[`${key}_location`] = location;
    templateVars[`${key}_cas`] = time;
    templateVars[`${key}_time`] = time;
    templateVars[`${key}_popisek`] = label;
    templateVars[`${key}_label`] = label;
    templateVars[`${key}_co_s_sebou`] = whatToBring;
    templateVars[`${key}_bring`] = whatToBring;

    kioskBlocks[key] = { title, label, lecturer, room, location, time, whatToBring, day, part };
  }

  return { templateVars, kioskBlocks };
}

function uniqueValues(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const val = String(raw ?? '').trim();
    const key = lower(val);
    if (!val || seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

/**
 * Sestaví metadata číselníků pro výpočet statistik (pořadí, aliasy a kapacity workshopů).
 * @param {Record<string, Array<object>>} optionSets
 * @param {{ houses?: { rows?: Array<object> }|null, tshirts?: { rows?: Array<object> }|null }} [catalogs]
 */
export function buildCatalogStatsMeta(optionSets, catalogs = {}) {
  const houseRows = catalogs?.houses?.rows;
  const housesOrder = uniqueValues(
    houseRows?.length
      ? houseRows.map((r) => r.data?.name)
      : (optionSets?.accommodation_house || []).map((i) => i.value),
  );
  const dietsOrder = uniqueValues((optionSets?.diet || []).map((i) => i.value));
  const tshirtSizesOrder = uniqueValues((optionSets?.tshirt_size || []).map((i) => i.value));
  const tshirtColorsOrder = uniqueValues((optionSets?.tshirt_color || []).map((i) => i.value));

  const workshops = {};
  for (let i = 1; i <= 9; i++) {
    const key = `ws_block${i}`;
    const items = optionSets?.[key];
    if (!Array.isArray(items)) continue;
    const order = [];
    const aliasToLabel = {};
    const metaByLabel = {};

    for (const item of items) {
      const label = String(item.label || item.value || '').trim();
      if (!label) continue;
      order.push(label);
      metaByLabel[label] = {
        value: item.value,
        label,
        capacity: item.capacity ?? null,
        room: item.room || '',
        lecturers: Array.isArray(item.lecturers) ? item.lecturers : [],
        time: item.time || '',
      };
      for (const candidate of [label, item.value]) {
        const k = lower(candidate);
        if (k) aliasToLabel[k] = label;
      }
    }

    for (const item of items) {
      const label = String(item.label || item.value || '').trim();
      if (!label) continue;
      const lecturersStr = Array.isArray(item.lecturers) && item.lecturers.length ? item.lecturers.join(', ') : '';
      const legacyVariants = [];
      if (lecturersStr && item.value) legacyVariants.push(`${item.value} - ${lecturersStr}`);
      for (const alias of item.aliases || []) {
        legacyVariants.push(alias);
        if (lecturersStr) legacyVariants.push(`${alias} - ${lecturersStr}`);
      }
      for (const v of legacyVariants) {
        const k = lower(v);
        if (k && !(k in aliasToLabel)) aliasToLabel[k] = label;
      }
    }

    workshops[key] = { order, aliasToLabel, metaByLabel };
  }

  return { housesOrder, dietsOrder, tshirtSizesOrder, tshirtColorsOrder, workshops };
}
