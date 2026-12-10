// =============================================================================
//  Layer 0 Domain: program for the guest card on /kiosk (`?guest=1`, UID `GUEST`).
//  Only public program data – workshop name, lecturer names, time, room. No
//  participant data, capacities, contacts or internal notes (ADR-003).
// =============================================================================

import { dayRank } from './edition-days.js';

const text = (v) => String(v ?? '').trim();

function activeRowsById(catalog) {
  return new Map((catalog?.rows || []).filter((r) => !r.archived).map((r) => [r.id, r]));
}

/**
 * Groups active workshop terms by time block (day + part), sorted from the first day of the event.
 * @param {Record<string, { rows: Array<{ id: number, data: object, archived?: boolean }> }>} catalogs
 *   `blocks`, `rooms`, `workshops`, `lecturers`, `workshop_terms`
 * @param {{ eventStart?: string }} [options]
 * @returns {Array<{ day: string, part: string, time: string, workshops: Array<{ name: string, lecturers: string, room: string, roomLocation: string }> }>}
 */
export function buildKioskGuestProgram(catalogs, { eventStart = '' } = {}) {
  const blocks = activeRowsById(catalogs?.blocks);
  const blockOrder = new Map((catalogs?.blocks?.rows || []).map((r, i) => [r.id, i]));
  const rooms = activeRowsById(catalogs?.rooms);
  const lecturers = activeRowsById(catalogs?.lecturers);
  const workshops = activeRowsById(catalogs?.workshops);

  const slots = new Map();
  for (const term of catalogs?.workshop_terms?.rows || []) {
    if (term.archived) continue;
    const block = blocks.get(term.data?.block);
    const ws = workshops.get(term.data?.workshop);
    if (!block || !text(ws?.data?.name)) continue;
    let slot = slots.get(block.id);
    if (!slot) {
      slot = {
        day: text(block.data?.day),
        part: text(block.data?.part),
        time: text(block.data?.time),
        workshops: [],
        _rank: [dayRank(block.data?.day, eventStart), blockOrder.get(block.id) ?? 0],
      };
      slots.set(block.id, slot);
    }
    const room = rooms.get(term.data?.room);
    slot.workshops.push({
      name: text(ws.data.name),
      lecturers: (Array.isArray(ws.data.lecturers) ? ws.data.lecturers : [])
        .map((id) => text(lecturers.get(id)?.data?.name))
        .filter(Boolean)
        .join(', '),
      room: text(room?.data?.name) || text(room?.data?.code),
      roomLocation: text(room?.data?.location),
    });
  }

  return [...slots.values()]
    .sort((a, b) => a._rank[0] - b._rank[0] || a._rank[1] - b._rank[1])
    .map(({ _rank, ...slot }) => ({
      ...slot,
      workshops: slot.workshops.sort((a, b) => a.name.localeCompare(b.name, 'cs')),
    }));
}
