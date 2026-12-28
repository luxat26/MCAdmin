// =============================================================================
//  Win98 Admin Module: sestavy Workshopy a místnosti pro Tiskárnu (#335, dříve okno #146)
//  Čisté renderery nad GET /api/admin/catalogs/program-schedule: rozpis podle místností
//  nebo bloků, karty na dveře a jmenný rozpis (GET /program-roster, jen s právem vidět
//  jméno a příjmení). Okno, filtry a tisk řeší print-center.js.
// =============================================================================

import { escapeHtml } from '../core/index.js';
import { renderPeopleTable } from './print-people.js';

export const NO_ROOM = 'Bez místnosti';

/** Jmenný rozpis smí jen uživatel s modulem Administrativa a právem Tisk, který v registracích vidí jméno i příjmení. */
export const canSeeRoster = (columns, permissions) => Boolean(permissions?.superadmin || (permissions?.accessAdmin && permissions?.canPrint))
  && ['first_name', 'last_name'].every((c) => (columns || []).includes(c));

// ------------------------------------------------ Pure helpers (testované) ----

/**
 * Položky rozpisu podle filtru dne a místnosti (prázdný filtr = vše).
 * @param {Array<{ day: string, roomName: string }>} entries
 * @param {{ day?: string, room?: string }} [filter]
 */
export function filterSchedule(entries, { day = '', room = '' } = {}) {
  return (entries || []).filter((e) => (!day || e.day === day) && (!room || (e.roomName || NO_ROOM) === room));
}

/**
 * Seskupí položky podle místnosti (`rooms`) nebo časového bloku (`blocks`), v pořadí ze serveru.
 * @param {Array<object>} entries
 * @param {'rooms'|'blocks'} mode
 * @returns {Array<{ key: string, title: string, subtitle: string, entries: object[] }>}
 */
export function groupSchedule(entries, mode = 'rooms') {
  const groups = new Map();
  for (const e of entries || []) {
    const byRoom = mode !== 'blocks';
    const key = byRoom ? (e.roomName || NO_ROOM) : (e.blockCode || '?');
    if (!groups.has(key)) {
      groups.set(key, byRoom
        ? { key, title: e.roomName ? [e.roomCode, e.roomName].filter(Boolean).join(' – ') : NO_ROOM, subtitle: e.roomLocation || '', entries: [] }
        : { key, title: [e.blockCode, [e.day, e.part].filter(Boolean).join(' ')].filter(Boolean).join(' – '), subtitle: e.time || '', entries: [] });
    }
    groups.get(key).entries.push(e);
  }
  const list = [...groups.values()];
  if (mode !== 'blocks') list.sort((a, b) => (a.key === NO_ROOM) - (b.key === NO_ROOM));
  return list;
}

/** Text obsazenosti „12 / 30“ (bez kapacity jen počet) a příznak PLNO. */
export function formatScheduleOccupancy(entry) {
  const taken = Number(entry?.taken) || 0;
  if (entry?.capacity === null || entry?.capacity === undefined) return { text: String(taken), full: false };
  return { text: `${taken} / ${entry.capacity}`, full: !!entry.full };
}

function recordingLabel(value) {
  if (value === 'Ano') return '🎥 Nahrávat';
  if (value === 'Ne') return '🚫 Nenahrávat';
  return '—';
}

function blockCell(e) {
  return `<b>${escapeHtml(e.blockCode)}</b> ${escapeHtml([e.day, e.part].filter(Boolean).join(' '))}`
    + (e.time ? `<br><span class="ws-log-time">${escapeHtml(e.time)}</span>` : '');
}

function roomCell(e) {
  if (!e.roomName) return `<span class="catalog-muted">${NO_ROOM}</span>`;
  return `<b>${escapeHtml([e.roomCode, e.roomName].filter(Boolean).join(' – '))}</b>`
    + (e.roomLocation ? `<br><span class="ws-log-where">📍 ${escapeHtml(e.roomLocation)}</span>` : '');
}

/**
 * HTML rozpisu: sekce po skupinách, tabulka s popisky buněk (`data-label`) pro mobilní karty.
 * @param {ReturnType<typeof groupSchedule>} groups
 * @param {'rooms'|'blocks'} mode
 */
export function renderScheduleHtml(groups, mode = 'rooms') {
  if (!groups.length) return '<p class="ws-log-empty">Žádné termíny workshopů pro zvolený filtr.</p>';
  const firstHead = mode === 'blocks' ? 'Místnost' : 'Blok & čas';
  return groups.map((g) => `
    <section class="ws-log-group">
      <h3 class="ws-log-group-title">${escapeHtml(g.title)}${g.subtitle ? ` <span class="ws-log-group-sub">${mode === 'blocks' ? '🕒' : '📍'} ${escapeHtml(g.subtitle)}</span>` : ''}</h3>
      <table class="win-table ws-log-table" data-no-sort>
        <thead><tr><th>${firstHead}</th><th>Workshop & lektor</th><th>Přihlášeno</th><th>Technika</th><th>Nahrávání</th></tr></thead>
        <tbody>${g.entries.map((e) => {
          const occ = formatScheduleOccupancy(e);
          return `<tr${occ.full ? ' class="ws-log-full"' : ''}>
            <td data-label="${firstHead}">${mode === 'blocks' ? roomCell(e) : blockCell(e)}</td>
            <td data-label="Workshop"><b>${escapeHtml(e.workshopName)}</b>${e.lecturers?.length ? `<br>${escapeHtml(e.lecturers.join(', '))}` : ''}</td>
            <td data-label="Přihlášeno">${escapeHtml(occ.text)}${occ.full ? ' <span class="catalog-full">PLNO</span>' : ''}</td>
            <td data-label="Technika">${e.techNote ? escapeHtml(e.techNote) : '<span class="catalog-muted">—</span>'}</td>
            <td data-label="Nahrávání">${recordingLabel(e.recordingConsent)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </section>`).join('');
}

/**
 * Karty na dveře: jedna stránka na místnost s programem po dnech (bez počtů a techniky).
 * @param {Array<object>} entries už vyfiltrované položky
 * @param {{ edition?: string }} [options]
 */
export function renderDoorCardsHtml(entries, { edition = '' } = {}) {
  const rooms = groupSchedule((entries || []).filter((e) => e.roomName), 'rooms');
  if (!rooms.length) return '<p>Žádné místnosti s přiřazeným workshopem.</p>';
  const editionHtml = edition ? `<p class="ws-door-edition">${escapeHtml(edition)}</p>` : '';
  return rooms.map((g) => {
    const days = new Map();
    for (const e of g.entries) {
      if (!days.has(e.day)) days.set(e.day, []);
      days.get(e.day).push(e);
    }
    const program = [...days].map(([day, list]) => `
      <h2>${escapeHtml(day || 'Program')}</h2>
      <table><tbody>${list.map((e) => `<tr><td class="ws-door-time">${escapeHtml(e.time || e.blockCode)}</td>`
        + `<td><b>${escapeHtml(e.workshopName)}</b>${e.lecturers?.length ? `<br>${escapeHtml(e.lecturers.join(', '))}` : ''}</td></tr>`).join('')}</tbody></table>`).join('');
    return `<article class="ws-door-card">${editionHtml}<h1>${escapeHtml(g.title)}</h1>`
      + `${g.subtitle ? `<p class="ws-door-where">📍 ${escapeHtml(g.subtitle)}</p>` : ''}${program}</article>`;
  }).join('');
}

const ROSTER_COLUMNS = [{ key: 'lastName', label: 'Příjmení' }, { key: 'firstName', label: 'Jméno' }];

/**
 * Jmenný rozpis: jedna sekce na termín workshopu se seznamem přihlášených (při tisku stránka na workshop).
 * @param {Array<object>} entries už vyfiltrované položky rozpisu
 * @param {Record<number, Array<{ firstName: string, lastName: string }>>} byTermId
 * @param {{ signature?: boolean, orientation?: 'portrait'|'landscape' }} [options] signature = prázdný sloupec pro podpis
 */
export function renderRosterHtml(entries, byTermId = {}, options = {}) {
  if (!entries?.length) return '<p class="ws-log-empty">Žádné termíny workshopů pro zvolený filtr.</p>';
  return entries.map((e) => {
    const people = byTermId?.[e.termId] || [];
    const meta = [[e.blockCode, e.day, e.part].filter(Boolean).join(' '), e.time,
      e.roomName ? [e.roomCode, e.roomName].filter(Boolean).join(' – ') : NO_ROOM, (e.lecturers || []).join(', ')].filter(Boolean).join(' · ');
    const taken = Number(e.taken) || 0;
    // Prázdný seznam při nenulové obsazenosti = blok, jehož sloupec uživatel v registracích nevidí.
    const empty = taken > 0 ? `Přihlášeno ${taken}, ale tento blok v registracích nevidíte.` : 'Zatím nikdo přihlášený.';
    const list = people.length
      ? renderPeopleTable(people, ROSTER_COLUMNS, options)
      : `<p class="ws-log-empty">${empty}</p>`;
    return `
    <section class="ws-log-group ws-roster-card">
      <h3 class="ws-log-group-title">${escapeHtml(e.workshopName)} <span class="ws-log-group-sub">(${people.length || taken}${e.capacity === null || e.capacity === undefined ? '' : ` / ${escapeHtml(e.capacity)}`})</span></h3>
      <p class="ws-roster-meta">${escapeHtml(meta)}</p>
      ${list}
    </section>`;
  }).join('');
}
