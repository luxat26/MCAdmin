// =============================================================================
//  Kiosk: zjednodušený režim karty – jen den, který účastníka čeká (ticket #20)
//  Čisté funkce bez DOM. Dny akce posílá server (`card.event_days`, z data akce
//  ročníku), den workshopu je `workshop_details[key].day` z Časových bloků.
// =============================================================================

import { kt, kDayPart } from './kiosk-i18n.js';

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Jídla vázaná na konkrétní den (ostatní stravovací údaje platí celou akci). */
export const MEAL_DAY_FIELDS = [
  { key: 'lunch_friday', day: 'Pátek' },
  { key: 'sobotar_meals', day: 'Sobota' },
  { key: 'lunch_sunday', day: 'Neděle' }
];

const norm = (v) => String(v ?? '').trim().toLowerCase();

/**
 * Dnešní datum v místním čase zařízení kiosku (ISO `YYYY-MM-DD`).
 * @param {Date} [now]
 * @returns {string}
 */
export function localIsoDate(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Dny v týdnu, kdy má účastník nějaký workshop nebo jídlo (malými písmeny).
 * @param {object} card
 * @returns {Set<string>}
 */
export function participantDays(card = {}) {
  const days = new Set();
  for (const [key, detail] of Object.entries(card.workshop_details || {})) {
    if (String(card[key] || '').trim() && norm(detail?.day)) days.add(norm(detail.day));
  }
  for (const { key, day } of MEAL_DAY_FIELDS) {
    if (String(card[key] || '').trim()) days.add(norm(day));
  }
  return days;
}

/**
 * Den, na který se karta ve výchozím stavu zaměří: během akce dnešek, před akcí
 * první den, kdy účastníka něco čeká (jinak první den akce), po akci poslední den.
 * @param {object} card
 * @param {string} today ISO datum
 * @returns {number} index v `card.event_days`, -1 když data akce chybí
 */
export function pickFocusDayIndex(card = {}, today = '') {
  const days = Array.isArray(card.event_days) ? card.event_days : [];
  if (!days.length) return -1;
  if (today > days[days.length - 1].date) return days.length - 1;
  if (today >= days[0].date) return Math.max(0, days.findIndex((d) => d.date === today));
  const busy = participantDays(card);
  return Math.max(0, days.findIndex((d) => busy.has(norm(d.day))));
}

/**
 * Filtr dnů pro kartu. Položka bez dne nebo s dnem mimo akci je vidět vždy.
 * @param {object} card
 * @param {{ today?: string, showAll?: boolean }} [options] `showAll` = zbytek akce od zvoleného dne
 * @returns {{ focusDay: { date: string, day: string }|null, isDayVisible: (day: string) => boolean }}
 */
export function buildKioskDayFilter(card = {}, { today = localIsoDate(), showAll = false } = {}) {
  const days = Array.isArray(card.event_days) ? card.event_days : [];
  const focus = pickFocusDayIndex(card, today);
  return {
    focusDay: focus === -1 ? null : days[focus],
    isDayVisible(day) {
      if (focus === -1) return true;
      const i = days.findIndex((d) => norm(d.day) === norm(day));
      if (i === -1) return true;
      return showAll ? i >= focus : i === focus;
    }
  };
}

/**
 * Text proužku nad kartou: „📅 Dnes · Pátek 26. 3.“ nebo „🗓️ Celý zbytek akce od 26. 3.“ (EN: „📅 Today · Friday 26 Mar“).
 * @param {{ date: string, day: string }|null} focusDay
 * @param {{ today?: string, showAll?: boolean, lang?: 'cs'|'en' }} [options]
 * @returns {string} prázdný řetězec bez dat akce
 */
export function kioskDayBannerText(focusDay, { today = localIsoDate(), showAll = false, lang = 'cs' } = {}) {
  if (!focusDay) return '';
  const [, month, day] = focusDay.date.split('-').map(Number);
  const dateText = lang === 'en' ? `${day} ${MONTHS_EN[month - 1] || month}` : `${day}. ${month}.`;
  if (showAll) return `🗓️ ${kt(lang, 'restFrom', { date: dateText })}`;
  return `📅 ${focusDay.date === today ? `${kt(lang, 'today')} · ` : ''}${kDayPart(lang, focusDay.day)} ${dateText}`;
}

/**
 * Platba je v pořádku (na kartě se pak nezobrazuje).
 * @param {unknown} status
 * @returns {boolean}
 */
export function isKioskPaymentOk(status) {
  return ['zaplaceno', 'přeplatek'].includes(norm(status));
}
