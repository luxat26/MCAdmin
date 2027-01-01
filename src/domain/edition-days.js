// =============================================================================
//  Layer 0 Domain: data akce ročníku a dny v týdnu (issue #198).
//  Bloky programu mají jen den v týdnu („Pátek“); datum dává až začátek a konec
//  akce u ročníku (forms.event_start / event_end, ISO `YYYY-MM-DD`). Akce trvá
//  nejvýš 7 dní, takže každý den v týdnu odpovídá nejvýš jednomu datu.
// =============================================================================

/** Dny v týdnu v pořadí ISO (pondělí = 0). */
export const WEEKDAYS = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];

const MAX_EVENT_DAYS = 7;
const DAY_MS = 86400000;
const text = (v) => String(v ?? '').trim();

/** @returns {Date|null} půlnoc UTC pro platné ISO datum, jinak null */
function parseIsoDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(value));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === text(value) ? d : null;
}

const weekdayIndex = (date) => (date.getUTCDay() + 6) % 7;

/**
 * Ověří a sjednotí data akce. Obě prázdná = nevyplněno; chybějící konec = jednodenní akce.
 * @param {string} start
 * @param {string} end
 * @returns {{ eventStart: string, eventEnd: string }}
 * @throws {Error} česká chybová hláška pro uživatele
 */
export function normalizeEventDates(start, end) {
  const s = text(start);
  const e = text(end);
  if (!s && !e) return { eventStart: '', eventEnd: '' };
  if (!s) throw new Error('Vyplňte začátek akce.');
  const sd = parseIsoDate(s);
  const ed = e ? parseIsoDate(e) : sd;
  if (!sd || !ed) throw new Error('Neplatné datum akce (formát RRRR-MM-DD).');
  if (ed < sd) throw new Error('Konec akce nesmí být před začátkem.');
  if ((ed - sd) / DAY_MS >= MAX_EVENT_DAYS) throw new Error('Akce může trvat nejvýš 7 dní.');
  return { eventStart: s, eventEnd: e || s };
}

/**
 * Dny akce s datem a dnem v týdnu (prázdné pole, když data nejsou vyplněná nebo jsou neplatná).
 * @param {string} start
 * @param {string} end
 * @returns {Array<{ date: string, day: string }>}
 */
export function eventDays(start, end) {
  const sd = parseIsoDate(start);
  const ed = text(end) ? parseIsoDate(end) : sd;
  if (!sd || !ed || ed < sd) return [];
  const days = [];
  for (let t = sd.getTime(); t <= ed.getTime() && days.length < MAX_EVENT_DAYS; t += DAY_MS) {
    const d = new Date(t);
    days.push({ date: d.toISOString().slice(0, 10), day: WEEKDAYS[weekdayIndex(d)] });
  }
  return days;
}

/**
 * Pořadí dne v týdnu v programu: od dne začátku akce, bez něj od pondělí; neznámé hodnoty na konec.
 * @param {string} day např. „Pátek“
 * @param {string} [eventStart] ISO datum začátku akce
 * @returns {number}
 */
export function dayRank(day, eventStart = '') {
  const i = WEEKDAYS.findIndex((w) => w.toLowerCase() === text(day).toLowerCase());
  if (i === -1) return WEEKDAYS.length;
  const sd = parseIsoDate(eventStart);
  return sd ? (i - weekdayIndex(sd) + 7) % 7 : i;
}
