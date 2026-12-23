/**
 * Pure domain helpers for bank-statement payment matching (Layer 0, zero imports).
 *
 * Statement rows (accountant xlsx export) carry no variable symbol, so payments are
 * matched to registrations by NAME + AMOUNT only. Payer text looks like
 * "Mission Camp, Novakova Jana" (surname first, no diacritics).
 *
 * Browser-safe: the module must stay import-free (it is later served as
 * `/js/shared/payment-matching.js`).
 */

export const PAYMENT_STATUSES = Object.freeze({
  PAID: 'Zaplaceno',
  PENDING: 'Čeká na platbu',
  UNDERPAID: 'Nedoplatek',
  OVERPAID: 'Přeplatek',
});

/** Allowed difference (CZK) between price and paid amount that still counts as paid. */
export const PAYMENT_TOLERANCE_CZK = 9;

/** Default number of days after registration before an unpaid one is overdue. */
export const DEFAULT_DUE_DAYS = 14;

const DAY_MS = 86400000;
const NOISE_TOKENS = new Set(['mission', 'camp', 'mc']);
const MAX_CANDIDATES = 5;

/**
 * NFD-normalizes, strips combining marks, lowercases and trims.
 * @param {unknown} value
 * @returns {string}
 */
export function foldText(value) {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/**
 * Splits text into folded name tokens (letters a-z only, noise and 1-char tokens dropped).
 * @param {unknown} text
 * @returns {string[]}
 */
export function nameTokens(text) {
  return foldText(text)
    .replace(/[^a-z]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && t.length > 1 && !NOISE_TOKENS.has(t));
}

/**
 * Order-independent payer key: sorted name tokens joined by a single space.
 * @param {unknown} text
 * @returns {string}
 */
export function normalizePayerText(text) {
  return nameTokens(text).sort().join(' ');
}

/**
 * Reduces an already folded surname token to a stem (handles Czech -ova and vowel endings).
 * @param {string} token
 * @returns {string}
 */
export function surnameStem(token) {
  let s = String(token ?? '');
  if (s.endsWith('ova') && s.length - 3 >= 3) s = s.slice(0, -3);
  if (s.length > 3 && /[aeiy]$/.test(s)) s = s.slice(0, -1);
  return s;
}

/**
 * True when the sponsor-support field is filled and not "ne".
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasSponsorSupport(value) {
  const raw = String(value ?? '').trim();
  return raw !== '' && foldText(raw) !== 'ne';
}

/**
 * Computes the payment status of one registration from price and paid amount.
 * `status` is null when no status change should be made.
 * @param {{ price: number | null, paid: number, sponsorSupport?: unknown, tolerance?: number }} input
 * @returns {{ status: string | null, diff: number | null }}
 */
export function computePaymentState({ price, paid, sponsorSupport = '', tolerance = PAYMENT_TOLERANCE_CZK }) {
  const hasPrice = price !== null && price !== undefined && Number.isFinite(Number(price));
  const priceNum = hasPrice ? Number(price) : null;
  const paidNum = Number(paid) || 0;
  const diff = priceNum === null ? null : paidNum - priceNum;

  if (paidNum <= 0) {
    if (priceNum === null || priceNum <= 0) return { status: null, diff };
    return { status: PAYMENT_STATUSES.PENDING, diff };
  }
  if (priceNum === null) return { status: null, diff };

  if (Math.abs(diff) <= tolerance) return { status: PAYMENT_STATUSES.PAID, diff };
  if (diff < -tolerance) return { status: PAYMENT_STATUSES.UNDERPAID, diff };
  if (hasSponsorSupport(sponsorSupport)) return { status: PAYMENT_STATUSES.PAID, diff };
  return { status: PAYMENT_STATUSES.OVERPAID, diff };
}

/**
 * Allocates an amount across registrations in order; leftover goes to the last one.
 * @param {number} amount
 * @param {Array<number | null>} prices
 * @returns {number[]}
 */
export function splitAmount(amount, prices) {
  if (!Array.isArray(prices) || prices.length === 0) return [];
  let remaining = Number(amount) || 0;
  const result = prices.map((price) => {
    const cap = Math.max(0, Number(price) || 0);
    const part = Math.max(0, Math.min(remaining, cap));
    remaining -= part;
    return part;
  });
  if (remaining > 0) result[result.length - 1] += remaining;
  return result;
}

function isAmountFit(reg, amount, tolerance) {
  const open = (Number(reg.price) || 0) - (Number(reg.paid) || 0);
  return Math.abs(open - amount) <= tolerance;
}

/**
 * Matches one statement row to registrations (alias -> exact name -> surname candidates).
 * @param {{ text: string, payerKey: string, amount: number }} row
 * @param {Array<{ id: number, firstName: string, lastName: string, price: number | null, paid: number }>} registrations
 * @param {Map<string, number[]>} [aliases]
 * @param {number} [tolerance]
 * @returns {{ kind: 'alias' | 'auto' | 'candidates' | 'unmatched', registrationIds: number[], candidates: Array<{ id: number, score: number, reason: string }> }}
 */
export function matchStatementRow(row, registrations, aliases = new Map(), tolerance = PAYMENT_TOLERANCE_CZK) {
  const regs = Array.isArray(registrations) ? registrations : [];
  const amount = Number(row?.amount) || 0;

  const aliasIds = aliases instanceof Map ? aliases.get(row?.payerKey) : null;
  if (Array.isArray(aliasIds) && aliasIds.length > 0 && aliasIds.every((id) => regs.some((r) => r.id === id))) {
    return { kind: 'alias', registrationIds: [...aliasIds], candidates: [] };
  }

  const rowTokens = nameTokens(row?.text);
  const rowSet = new Set(rowTokens);

  const exact = regs.filter((r) => {
    const first = nameTokens(r.firstName);
    const last = nameTokens(r.lastName);
    if (first.length === 0 || last.length === 0) return false;
    return first.every((t) => rowSet.has(t)) && last.every((t) => rowSet.has(t));
  });

  if (exact.length === 1) return { kind: 'auto', registrationIds: [exact[0].id], candidates: [] };
  if (exact.length > 1) {
    const fitting = exact.filter((r) => isAmountFit(r, amount, tolerance));
    if (fitting.length === 1) return { kind: 'auto', registrationIds: [fitting[0].id], candidates: [] };
    const candidates = exact
      .map((r) => ({ id: r.id, score: 3, reason: 'jméno' }))
      .sort((a, b) => b.score - a.score || a.id - b.id)
      .slice(0, MAX_CANDIDATES);
    return { kind: 'candidates', registrationIds: [], candidates };
  }

  const rowStems = new Set(rowTokens.map(surnameStem));
  const candidates = [];
  for (const r of regs) {
    const stems = nameTokens(r.lastName).map(surnameStem);
    if (!stems.some((s) => rowStems.has(s))) continue;
    if (isAmountFit(r, amount, tolerance)) candidates.push({ id: r.id, score: 2, reason: 'příjmení + částka' });
    else candidates.push({ id: r.id, score: 1, reason: 'příjmení' });
  }
  if (candidates.length === 0) return { kind: 'unmatched', registrationIds: [], candidates: [] };
  candidates.sort((a, b) => b.score - a.score || a.id - b.id);
  return { kind: 'candidates', registrationIds: [], candidates: candidates.slice(0, MAX_CANDIDATES) };
}

// ---------------------------------------------------------------------------
// Statement sheet parsing
// ---------------------------------------------------------------------------

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isValidYmd(y, m, d) {
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Date -> {y,m,d}. UTC midnight dates (spreadsheet libraries) use UTC parts, others local parts. */
function dateParts(date) {
  if (Number.isNaN(date.getTime())) return null;
  const utcMidnight = date.getUTCHours() === 0 && date.getUTCMinutes() === 0
    && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  return utcMidnight
    ? { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
    : { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
}

/** Any supported date value -> 'YYYY-MM-DD' or ''. */
function toIsoDate(value) {
  if (value instanceof Date) {
    const p = dateParts(value);
    return p && isValidYmd(p.y, p.m, p.d) ? `${p.y}-${pad2(p.m)}-${pad2(p.d)}` : '';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1) return '';
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * DAY_MS);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }
  const s = String(value ?? '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?![\d])/.exec(s);
  if (m && isValidYmd(+m[1], +m[2], +m[3])) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  m = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?![\d])/.exec(s);
  if (m && isValidYmd(+m[3], +m[2], +m[1])) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  return '';
}

/** Unwraps formula results / rich text objects; keeps primitives and Dates. */
function cellValue(cell) {
  if (cell === null || cell === undefined) return null;
  if (cell instanceof Date) return cell;
  if (typeof cell === 'object') {
    if ('result' in cell) return cellValue(cell.result);
    if (Array.isArray(cell.richText)) return cell.richText.map((p) => p?.text ?? '').join('');
    if (typeof cell.text === 'string') return cell.text;
    return null;
  }
  return cell;
}

function cellText(cell) {
  const v = cellValue(cell);
  if (v === null || v instanceof Date) return '';
  return String(v).trim();
}

const CURRENCY_ALIASES = { '': 'CZK', KČ: 'CZK', KC: 'CZK', '€': 'EUR', EURO: 'EUR', $: 'USD', '£': 'GBP', ZŁ: 'PLN' };
const CURRENCY_TOKEN = /(?:euro|zł|[€$£]|kč|kc(?![a-z])|[a-z]{3})\.?/gi;
const HEADER_CURRENCY = /€|£|(?<![a-z])(eur|euro|usd|gbp|pln|chf|huf)(?![a-z])/i;
const HEADER_CURRENCIES = /€|£|(?<![a-z])(?:euro?|usd|gbp|pln|chf|huf|czk|kc)(?![a-z])/gi;

/**
 * Currency as an ISO-like code; empty and "Kč" mean CZK.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeCurrency(value) {
  const code = String(value ?? '').normalize('NFC').replace(/[\s.]+/g, '').toUpperCase();
  return Object.hasOwn(CURRENCY_ALIASES, code) ? CURRENCY_ALIASES[code] : code;
}

/**
 * True for a payment that may be counted for a registration: crowns above zero.
 * @param {{ amount: number, currency: string }} payment
 * @returns {boolean}
 */
export function isCountablePayment({ amount, currency }) {
  return normalizeCurrency(currency) === 'CZK' && Number(amount) > 0;
}

/** Digits with separators ("1.700,00", "1 700,5", "1,234,567") -> number or null. */
function parseDigits(body) {
  const marks = body.replace(/[^.,]/g, '');
  const last = marks.slice(-1);
  let decimalAt = -1;
  if (last && marks.indexOf(last) === marks.length - 1) {
    const at = body.lastIndexOf(last);
    // Jediný oddělovač před trojicí číslic odděluje tisíce ("1,700"), pokud to jde ("0,500" ne).
    const isThousands = marks.length === 1 && /^[1-9]\d{0,2}[.,]\d{3}$/.test(body);
    if (!isThousands) decimalAt = at;
  }
  const whole = decimalAt < 0 ? body : body.slice(0, decimalAt);
  const decimals = decimalAt < 0 ? '' : body.slice(decimalAt + 1);
  if (!/^\d+$/.test(whole) && !/^[1-9]\d{0,2}([ '.,])\d{3}(\1\d{3})*$/.test(whole)) return null;
  if (decimalAt >= 0 && !/^\d+$/.test(decimals)) return null;
  return Number(`${whole.replace(/\D/g, '')}.${decimals || 0}`);
}

/** Text amount -> { amount, currency } (currency '' when not written), or null when unreadable. */
function parseAmountText(text) {
  const s = text.normalize('NFC').replace(/\s+/g, ' ').replace(/[\u2018\u2019\u02BC\u2032\u00B4`]/g, "'").replace(/[\u2010-\u2015\u2212]/g, '-').trim();
  const parts = /^(\D*)(\d(?:.*\d)?)(\D*)$/.exec(s);
  if (!parts) return null;
  const codes = new Set();
  const stripCurrency = (part) => part.replace(CURRENCY_TOKEN, (m) => { codes.add(normalizeCurrency(m)); return ''; }).replace(/ /g, '');
  const before = stripCurrency(parts[1]);
  const after = stripCurrency(parts[3]).replace(/^[.,]-{1,2}(?=\)?$)/, '');
  if (codes.size > 1 || !['|', '+|', '-|', '|+', '|-', '(|)'].includes(`${before}|${after}`)) return null;
  const amount = parseDigits(parts[2]);
  if (amount === null) return null;
  const isNegative = before === '-' || before === '(' || after === '-';
  return { amount: isNegative && amount ? -amount : amount, currency: [...codes][0] || '' };
}

/** Amount cell -> { amount, currency }, or null when it cannot be read. */
function parseAmountCell(cell) {
  const v = cellValue(cell);
  if (typeof v === 'string') return parseAmountText(v);
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  // Měna čísla je jen ve formátu buňky; samotné "$" je vestavěný formát podle jazyka Excelu, ne dolary.
  const format = String(cell?.numFmt ?? '');
  const sign = /\[\$([^\]-]+)(?:-[^\]]*)?\]/.exec(format)?.[1] ?? HEADER_CURRENCY.exec(format)?.[0] ?? '';
  return { amount: v, currency: sign.trim() ? normalizeCurrency(sign) : '' };
}

/** Currency from the amount header; one that also names crowns ("Částka v Kč (EUR)") decides nothing. */
function currencyOfHeader(text) {
  const codes = (text.match(HEADER_CURRENCIES) || []).map(normalizeCurrency);
  return codes.includes('CZK') ? 'CZK' : codes[0] || 'CZK';
}

/** Columns with the currency of the payment ("Změna" and "Kurz měny" are something else), the most telling first. */
function findCurrencyColumns(header) {
  const names = header.map((t) => t.replace(/[^a-z]+/g, ' ').trim());
  const find = (pattern) => names.findIndex((t) => pattern.test(t) && !/castka|protiuct|datum/.test(t));
  const foreign = find(/^cizi mena\b|^foreign currency\b/);
  const payment = find(/^(mena (platby|transakce|operace|pohybu)|payment currency|transaction currency)\b/);
  const exact = find(/^(mena|currency)$/);
  if (exact >= 0) return [...new Set([foreign, payment, exact])].filter((i) => i >= 0);
  const named = find(/^(mena|currency|ccy)\b/);
  const main = named >= 0 ? named : find(/\b(mena|currency|ccy)\b|^(kod|iso) meny\b/);
  return [...new Set([foreign, payment, main])].filter((i) => i >= 0);
}

/** Currency from the currency columns, '' when none is written; a foreign one wins ("EUR / 25,30" is EUR). */
function currencyOfColumns(texts) {
  const codes = texts.flatMap((text) => (/\d/.test(text) ? text.split(/[^\p{L}€$£]+/u) : [text])).filter(Boolean).map(normalizeCurrency);
  return codes.find((code) => code !== 'CZK') ?? codes[0] ?? '';
}

const TOTAL_WORDS = new Set(['celkem', 'suma', 'soucet', 'mezisoucet', 'total', 'sum']);
const TOTAL_FILLERS = new Set([
  'za', 'obdobi', 'mesic', 'rok', 'vypis', 'vypisu', 'doklad', 'dokladu', 'plateb', 'platby', 'polozek', 'radku', 'castka', 'castek',
  'kc', 'czk', 'eur', 'obrat', 'prijmy', 'kontrolni', 'grand',
]);

/** "Celkem", "Součet za období"… but not a person ("Mission Camp, Suma Jan"). */
function isTotalLabel(text) {
  const words = foldText(text).replace(/[^a-z]+/g, ' ').trim().split(' ');
  return words.some((w) => TOTAL_WORDS.has(w)) && words.every((w) => TOTAL_WORDS.has(w) || TOTAL_FILLERS.has(w));
}

const isBlankCell = (cell) => cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');

/** Sum row under the table: nothing (or only "Celkem") where a payment has its date, document and text. */
function isTotalRow(row, idx) {
  const cells = [row[idx.bookingDate], row[idx.docNumber], row[idx.text]].filter((c) => !isBlankCell(c));
  if (cells.every((c) => isTotalLabel(cellText(c)))) return true;
  return /^\s*(sum|subtotal)\s*\(/i.test(row[idx.amount]?.formula ?? '') && isTotalLabel(cellText(row[idx.text]));
}

/** Amount as read before #380; only to recognize rows imported back then. */
function legacyAmount(cell) {
  const v = cellValue(cell);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(/\s+/g, '').replace(/kč|czk/gi, '').replace(',', '.');
  return /^[+-]?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
}

/**
 * Builds the stable per-row fingerprint used to detect re-imported statement rows.
 * @param {{ bookingDate: string, docNumber: string, payerKey: string, amount: number, currency: string }} row
 * @param {number} [occurrence]
 * @returns {string}
 */
export function rowFingerprint({ bookingDate, docNumber, payerKey, amount, currency }, occurrence = 1) {
  return `${bookingDate}|${docNumber}|${payerKey}|${Number(amount).toFixed(2)}|${currency}|${occurrence}`;
}

/**
 * Parses a 2D spreadsheet array (accountant bank statement) into normalized rows.
 * `errors` make the file unusable, `problems` name rows left out because of an unreadable amount.
 * `legacyFingerprint` is present when the row had another fingerprint before #380.
 * @param {unknown[][]} rows
 * @returns {{ docNumber: string, statementDate: string, rows: Array<{ rowNumber: number, bookingDate: string, docNumber: string, text: string, payerKey: string, amount: number, currency: string, fingerprint: string, legacyFingerprint?: string }>, errors: string[], problems: string[] }}
 */
export function parseStatementSheet(rows) {
  const sheet = Array.isArray(rows) ? rows : [];
  const result = { docNumber: '', statementDate: '', rows: [], errors: [], problems: [] };

  let headerIdx = -1;
  for (let i = 0; i < sheet.length; i += 1) {
    const folded = Array.from(Array.isArray(sheet[i]) ? sheet[i] : [], (c) => foldText(cellText(c)));
    if (folded.some((t) => t.includes('castka')) && folded.some((t) => t.includes('text'))) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx < 0) {
    result.errors.push('Ve výpisu chybí hlavička se sloupci Text a Částka.');
    return result;
  }

  const header = Array.from(sheet[headerIdx], (c) => foldText(cellText(c)));
  const col = (needle) => header.findIndex((t) => t.includes(needle));
  const idx = {
    bookingDate: col('datum'),
    docNumber: col('doklad'),
    text: col('text'),
    amount: col('castka'),
  };
  const currencyColumns = findCurrencyColumns(header);
  const legacyCurrencyIdx = col('mena');
  const headerCurrency = currencyOfHeader(header[idx.amount]);
  const at = (row, i) => (i >= 0 ? row[i] : null);

  const seen = new Map();
  const legacySeen = new Map();
  const nextFingerprint = (counts, parts) => {
    const base = rowFingerprint(parts, 0);
    counts.set(base, (counts.get(base) || 0) + 1);
    return rowFingerprint(parts, counts.get(base));
  };
  const docCounts = new Map();
  let statementDate = '';

  for (let i = headerIdx + 1; i < sheet.length; i += 1) {
    const row = Array.isArray(sheet[i]) ? sheet[i] : [];
    const amountCell = at(row, idx.amount);
    const bookingDate = toIsoDate(cellValue(at(row, idx.bookingDate)));
    const docNumber = cellText(at(row, idx.docNumber));
    const text = cellText(at(row, idx.text));
    const payerKey = normalizePayerText(text);

    const oldAmount = legacyAmount(amountCell);
    const legacyFingerprint = oldAmount === null ? '' : nextFingerprint(legacySeen, {
      bookingDate, docNumber, payerKey, amount: oldAmount, currency: cellText(at(row, legacyCurrencyIdx)).toUpperCase() || 'CZK',
    });

    if (isTotalRow(row, idx)) continue;
    const parsed = parseAmountCell(amountCell);
    if (!parsed) {
      const isPayment = isBlankCell(amountCell) ? text && (bookingDate || docNumber) : foldText(cellText(amountCell)) !== header[idx.amount];
      const shown = cellText(amountCell);
      if (isPayment) result.problems.push(`Řádek ${i + 1}${text ? ` (${text})` : ''}: částku${shown ? ` „${shown}“` : ''} nejde přečíst, řádek se nenahraje.`);
      continue;
    }
    const { amount } = parsed;
    const columnCurrency = currencyOfColumns(currencyColumns.map((i) => cellText(row[i])));
    // Cizí měna napsaná přímo u částky platí i proti sloupci s CZK.
    const isWritten = typeof cellValue(amountCell) === 'string' && parsed.currency;
    const currency = (isWritten && (!columnCurrency || columnCurrency === 'CZK') ? parsed.currency : columnCurrency) || parsed.currency || headerCurrency;
    const fingerprint = nextFingerprint(seen, { bookingDate, docNumber, payerKey, amount, currency });

    result.rows.push({
      rowNumber: i + 1,
      bookingDate,
      docNumber,
      text,
      payerKey,
      amount,
      currency,
      fingerprint,
      ...(legacyFingerprint && legacyFingerprint !== fingerprint ? { legacyFingerprint } : {}),
    });

    if (docNumber) docCounts.set(docNumber, (docCounts.get(docNumber) || 0) + 1);
    if (bookingDate > statementDate) statementDate = bookingDate;
  }

  let best = '';
  let bestCount = 0;
  for (const [doc, count] of docCounts) {
    if (count > bestCount) {
      best = doc;
      bestCount = count;
    }
  }
  result.docNumber = best;
  result.statementDate = statementDate;
  return result;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

/**
 * Formats an amount as integer CZK with space-separated thousands.
 * @param {number} amount
 * @returns {string}
 */
export function formatCzk(amount) {
  const rounded = Math.round(Number(amount) || 0);
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${rounded < 0 ? '-' : ''}${digits} Kč`;
}

/**
 * Formats an amount in its own currency; crowns as formatCzk().
 * @param {number} amount
 * @param {string} [currency]
 * @returns {string}
 */
export function formatMoney(amount, currency = 'CZK') {
  const code = normalizeCurrency(currency);
  if (code === 'CZK') return formatCzk(amount);
  const [whole, decimals] = Math.abs(Number(amount) || 0).toFixed(2).split('.');
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${Number(amount) < 0 ? '-' : ''}${digits}${decimals === '00' ? '' : `,${decimals}`} ${code}`;
}

/**
 * Formats 'YYYY-MM-DD[ ...]' string or Date as 'D. M. YYYY'; invalid -> ''.
 * @param {string | Date} value
 * @returns {string}
 */
export function formatCzDate(value) {
  const iso = toIsoDate(value);
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d}. ${m}. ${y}`;
}

/**
 * Builds the one-line note appended to a registration after a payment import.
 * It says nothing about the support of others: everybody sees the note, not everybody that column (ADR-003).
 * @param {{ dateLabel: string, price: number, paid: number }} input
 * @returns {string}
 */
export function paymentNoteLine({ dateLabel, price, paid }) {
  const diff = (Number(paid) || 0) - (Number(price) || 0);
  let tail;
  if (Math.abs(diff) <= PAYMENT_TOLERANCE_CZK) tail = 'zaplaceno';
  else if (diff < 0) tail = `nedoplatek ${formatCzk(-diff)}`;
  else tail = `přeplatek ${formatCzk(diff)}`;
  return `[Platby ${dateLabel}] cena ${formatCzk(price)}, zaplaceno ${formatCzk(paid)} → ${tail}`;
}

/**
 * True when an unpaid registration is older than the due period.
 * @param {{ createdAt: string, status: string, price: number, paid: number }} reg
 * @param {number} [dueDays]
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isOverdue({ createdAt, status, price, paid }, dueDays = DEFAULT_DUE_DAYS, nowMs = Date.now()) {
  if (!(Number(price) > 0) || !(Number(paid) <= 0)) return false;
  const st = String(status ?? '').trim();
  if (st === PAYMENT_STATUSES.PAID || st === PAYMENT_STATUSES.OVERPAID) return false;
  const raw = String(createdAt ?? '').trim();
  if (!raw) return false;
  const ms = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T'));
  if (!Number.isFinite(ms)) return false;
  return nowMs - ms > dueDays * DAY_MS;
}

/**
 * Builds the plain-text clipboard report of registrations with payment differences.
 * @param {{ title: string, asOfLabel: string, items: Array<{ name: string, price: number, paid: number, createdAt?: string }>, includeCreated?: boolean }} input
 * @returns {string}
 */
export function formatClipboardReport({ title, asOfLabel, items, includeCreated = false }) {
  const list = Array.isArray(items) ? items : [];
  const lines = [`Platby podle výpisu k ${asOfLabel} – ${title} (${list.length})`];
  for (const item of list) {
    const diff = (Number(item.paid) || 0) - (Number(item.price) || 0);
    let tail;
    if (diff < 0) tail = `−${formatCzk(-diff)} (nedoplatek)`;
    else if (diff > 0) tail = `+${formatCzk(diff)} (přeplatek)`;
    else tail = '0 Kč (sedí)';
    let line = `${item.name} | cena ${formatCzk(item.price)} | zaplaceno ${formatCzk(item.paid)} | ${tail}`;
    if (includeCreated) line += ` | registrace ${formatCzDate(item.createdAt)}`;
    lines.push(line);
  }
  return lines.join('\n');
}
