// =============================================================================
//  Layer 0 Domain: rozpis místností a techniky pro přípravu sálů (issue #146, epic #140).
//  Čistá agregace nearchivovaných Termínů workshopů s Bloky, Místnostmi, Workshopy,
//  Lektory a obsazeností. Vrací jen programová data a počty – žádné kontakty,
//  e-maily lektorů ani údaje účastníků (ADR-003).
// =============================================================================

import { dayRank } from './edition-days.js';

const text = (v) => String(v ?? '').trim();

function rowsById(catalog) {
  return new Map((catalog?.rows || []).map((r) => [r.id, r]));
}

function toCapacity(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null; // stejně jako nabídka ve formuláři
}

/**
 * Seřazený rozpis termínů workshopů pro přípravu místností.
 * @param {Record<string, { rows: Array<{ id: number, data: object, archived?: boolean }> }>} catalogs
 *   `blocks`, `rooms`, `workshops`, `lecturers`, `workshop_terms`
 * @param {Record<number, number>} [occupancyByTermId] počty přihlášených podle ID termínu
 * @param {{ eventStart?: string }} [options] začátek akce ročníku (řazení dnů, #198)
 * @returns {{ entries: Array<object>, days: string[], rooms: Array<{ code: string, name: string, location: string }> }}
 */
export function buildProgramSchedule(catalogs, occupancyByTermId = {}, { eventStart = '' } = {}) {
  const blocks = rowsById(catalogs?.blocks);
  const blockOrder = new Map((catalogs?.blocks?.rows || []).map((r, i) => [r.id, i]));
  const rooms = rowsById(catalogs?.rooms);
  const workshops = rowsById(catalogs?.workshops);
  const lecturers = rowsById(catalogs?.lecturers);

  const entries = [];
  for (const term of catalogs?.workshop_terms?.rows || []) {
    if (term.archived) continue;
    const block = blocks.get(term.data?.block);
    const workshop = workshops.get(term.data?.workshop);
    if (!block || block.archived || !workshop || workshop.archived || !text(workshop.data?.name)) continue;
    const room = rooms.get(term.data?.room);
    const usableRoom = room && !room.archived ? room : null;
    const capacity = toCapacity(term.data?.capacity);
    const taken = Number(occupancyByTermId?.[term.id]) || 0;
    entries.push({
      termId: term.id,
      blockCode: text(block.data?.code),
      day: text(block.data?.day),
      part: text(block.data?.part),
      time: text(block.data?.time),
      roomCode: text(usableRoom?.data?.code),
      roomName: text(usableRoom?.data?.name),
      roomLocation: text(usableRoom?.data?.location),
      workshopName: text(workshop.data.name),
      lecturers: (workshop.data.lecturers || []).map((id) => lecturers.get(id)).filter((r) => r && !r.archived)
        .map((r) => text(r.data?.name)).filter(Boolean),
      techNote: text(workshop.data?.note),
      recordingConsent: text(workshop.data?.recording_consent),
      desiredCapacity: text(workshop.data?.desired_capacity),
      whatToBring: text(workshop.data?.what_to_bring),
      taken,
      capacity,
      full: capacity !== null && taken >= capacity,
      _dayRank: dayRank(block.data?.day, eventStart),
      _blockRank: blockOrder.get(block.id) ?? 0,
    });
  }

  entries.sort((a, b) => a._dayRank - b._dayRank
    || a._blockRank - b._blockRank
    || (a.roomName ? 0 : 1) - (b.roomName ? 0 : 1)
    || a.roomCode.localeCompare(b.roomCode, 'cs')
    || a.roomName.localeCompare(b.roomName, 'cs')
    || a.workshopName.localeCompare(b.workshopName, 'cs'));
  for (const e of entries) {
    delete e._dayRank;
    delete e._blockRank;
  }

  const days = [...new Set(entries.map((e) => e.day).filter(Boolean))];
  const roomMap = new Map();
  for (const e of entries) {
    if (e.roomName && !roomMap.has(e.roomName)) roomMap.set(e.roomName, { code: e.roomCode, name: e.roomName, location: e.roomLocation });
  }
  const roomList = [...roomMap.values()].sort((a, b) => a.code.localeCompare(b.code, 'cs') || a.name.localeCompare(b.name, 'cs'));
  return { entries, days, rooms: roomList };
}
