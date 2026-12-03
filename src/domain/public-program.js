// =============================================================================
//  Layer 0 Domain: veřejný přehled workshopů pro externí web (issue #187).
//  Výstup obsahuje jen povolená pole (žádné kontakty, poznámky, interní program,
//  kapacity ani údaje účastníků – ADR-003). Další pole přidávat výslovně sem.
// =============================================================================

import { dayRank } from './edition-days.js';

const text = (v) => String(v ?? '').trim();

function activeRowsById(catalog) {
  return new Map((catalog?.rows || []).filter((r) => !r.archived).map((r) => [r.id, r]));
}

function photoUrl(baseUrl, attachmentId) {
  const id = Number(attachmentId);
  return Number.isInteger(id) && id > 0 ? `${baseUrl}/api/public/catalog-attachments/${id}` : null;
}

/**
 * Přehled nearchivovaných workshopů s lektory a termíny pro web akce.
 * @param {Record<string, { rows: Array<{ id: number, data: object, archived?: boolean }> }>} catalogs
 *   `blocks`, `rooms`, `workshops`, `lecturers`, `workshop_terms`
 * @param {{ baseUrl?: string, eventStart?: string }} [options] `eventStart` = začátek akce ročníku (řazení dnů, #198)
 * @returns {{ workshops: Array<object> }}
 */
export function buildPublicProgram(catalogs, { baseUrl = '', eventStart = '' } = {}) {
  const blocks = activeRowsById(catalogs?.blocks);
  const blockOrder = new Map((catalogs?.blocks?.rows || []).map((r, i) => [r.id, i]));
  const rooms = activeRowsById(catalogs?.rooms);
  const lecturers = activeRowsById(catalogs?.lecturers);

  const termsByWorkshop = new Map();
  for (const term of catalogs?.workshop_terms?.rows || []) {
    const block = !term.archived && blocks.get(term.data?.block);
    if (!block) continue;
    const room = rooms.get(term.data?.room);
    const list = termsByWorkshop.get(term.data?.workshop) || [];
    list.push({
      day: text(block.data?.day),
      part: text(block.data?.part),
      time: text(block.data?.time),
      room: text(room?.data?.name) || text(room?.data?.code),
      roomLocation: text(room?.data?.location),
      _rank: [dayRank(block.data?.day, eventStart), blockOrder.get(block.id) ?? 0],
    });
    termsByWorkshop.set(term.data?.workshop, list);
  }

  const workshops = [];
  for (const ws of catalogs?.workshops?.rows || []) {
    if (ws.archived || !text(ws.data?.name)) continue;
    const terms = (termsByWorkshop.get(ws.id) || [])
      .sort((a, b) => a._rank[0] - b._rank[0] || a._rank[1] - b._rank[1])
      .map(({ _rank, ...term }) => term);
    workshops.push({
      id: ws.id,
      name: text(ws.data.name),
      category: text(ws.data.category),
      description: text(ws.data.brief_description),
      interactionRate: text(ws.data.interaction_rate),
      targetAudience: text(ws.data.target_audience),
      whatToBring: text(ws.data.what_to_bring),
      lecturers: (Array.isArray(ws.data.lecturers) ? ws.data.lecturers : [])
        .map((id) => lecturers.get(id))
        .filter(Boolean)
        .map((l) => ({ id: l.id, name: text(l.data?.name), photoUrl: photoUrl(baseUrl, l.data?.photo_attachment_id) })),
      terms,
    });
  }
  return { workshops };
}
