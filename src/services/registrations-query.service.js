// =============================================================================
//  Layer 2 Service: Registration grid query (filters, search, sort, projection)
// =============================================================================

import { allRegistrations, getForm } from '../db.js';
import { COLUMN_BY_KEY, isCustomFieldHiddenInForm } from '../fields.js';
import { visiblePaymentColor, withShownPaymentStatus } from '../domain/payment-status.js';
import { getPaymentSettings } from '../db/repos/payments.repo.js';
import { matchesColumnFilter } from '../domain/column-filters.js';
import { hasForbiddenFilter } from '../domain/view-permissions.js';
import { fold } from '../validate.js';
import { getRegistrationEmailSummaries, filterRowsByEmailHistory } from '../db/repos/email-history.repo.js';
import { canSeeAllRegistrationColumns, sanitizeEmailPreviewList } from '../domain/email-history-visibility.js';
import { getRegistrationLiveMailSummaries, filterRowsByLiveMailHistory } from '../db/repos/live-mail.repo.js';
import { siblingWarning } from '../domain/sibling-discount.js';

/**
 * Vrátí registrace omezené na sloupce, které uživatel smí vidět.
 * Hledání čte jen povolené sloupce a řazení podle nepovoleného se ignoruje. Aktivní filtr, který uživatel
 * nesmí vyhodnotit, nevrátí nic: zahozený filtr by rozšířil seznam i poštu, export a tisk z něj (#344).
 * Vyhledávání je inteligentně váhováno, aby shody ve jméně a e-mailu měly přednost.
 */
export function queryRegistrations(perms, params) {
  const allowed = new Set(perms.columns);
  let cols = String(params.columns ?? '')
    .split(',')
    .filter((k) => allowed.has(k));
  if (!cols.length) cols = [...perms.columns];

  let filters = {};
  try {
    filters = typeof params.filters === 'string' ? JSON.parse(params.filters || '{}') : params.filters ?? {};
  } catch {}

  const formId = params.formId || params.form_id;
  // Ročník neukazuje vlastní otázky jiných ročníků (#196); „všechny databáze“ ukazují vše.
  const formCfg = formId && formId !== 'all' ? getForm(Number(formId))?.fieldsConfig : null;
  if (formCfg) cols = cols.filter((k) => !isCustomFieldHiddenInForm(COLUMN_BY_KEY[k], formCfg[k]));
  let rows = allRegistrations(formId).map(withShownPaymentStatus);

  if (params.ids) {
    const idList = String(params.ids).split(',').map((id) => Number(id.trim())).filter((n) => Number.isFinite(n) && n > 0);
    if (idList.length > 0) {
      const idSet = new Set(idList);
      rows = rows.filter((r) => idSet.has(Number(r.id)));
    }
  }

  if (hasForbiddenFilter(filters, perms)) rows = [];

  for (const [key, f] of Object.entries(filters)) {
    if (!f) continue;
    if (key === '_payment_color') {
      if (!allowed.has('payment_status')) continue;
      const vals = Array.isArray(f) ? f : (Array.isArray(f.values) ? f.values : []);
      if (vals.length) {
        const colorSet = new Set(vals.map((v) => String(v ?? '').trim().toLowerCase()));
        const { dueDays } = getPaymentSettings();
        const nowMs = Date.now();
        rows = rows.filter((r) => colorSet.has(visiblePaymentColor(r, perms.columns, nowMs, dueDays)));
      }
      continue;
    }
    if (key === '_email_history') {
      if (!perms?.canEmail && !perms?.superadmin) continue;
      const mode = f.mode === 'sent' ? 'sent' : 'not_sent';
      const vals = Array.isArray(f) ? f : (Array.isArray(f.values) ? f.values : []);
      if (vals.length) {
        rows = filterRowsByEmailHistory(rows, { mode, values: vals }, {
          allowSubjectFilter: canSeeAllRegistrationColumns(perms),
        });
      }
      continue;
    }
    if (key === '_live_mail_history') {
      if (!perms?.canLiveMail && !perms?.superadmin) continue;
      const mode = f.mode === 'sent' ? 'sent' : 'not_sent';
      const vals = Array.isArray(f) ? f : (Array.isArray(f.values) ? f.values : []);
      if (vals.length) {
        rows = filterRowsByLiveMailHistory(rows, { mode, values: vals }, {
          allowSubjectFilter: canSeeAllRegistrationColumns(perms),
        });
      }
      continue;
    }
    if (!allowed.has(key)) continue;
    rows = rows.filter((r) => matchesColumnFilter(r, key, f));
  }

  const qtext = String(params.q ?? '').trim();
  if (qtext) {
    const needle = fold(qtext);
    const searchable = (r, key) => (allowed.has(key) ? fold(r[key] || '') : '');
    const scored = [];

    for (const r of rows) {
      let score = 0;
      if (String(r.seq_id || r.id) === qtext || String(r.id) === qtext) {
        score = 1000;
      } else {
        const fn = searchable(r, 'first_name');
        const ln = searchable(r, 'last_name');
        const em = searchable(r, 'email');
        const ph = searchable(r, 'phone');
        const ci = searchable(r, 'city');

        // Priorita 1: Jméno a příjmení
        if (fn === needle || ln === needle) score = Math.max(score, 600);
        else if (fn.startsWith(needle) || ln.startsWith(needle)) score = Math.max(score, 450);
        else if (`${fn} ${ln}`.includes(needle)) score = Math.max(score, 300);
        // Priorita 2: E-mail
        else if (em.startsWith(needle)) score = Math.max(score, 250);
        else if (em.includes(needle)) score = Math.max(score, 180);
        // Priorita 3: Město a telefon
        else if (ci.startsWith(needle)) score = Math.max(score, 120);
        else if (ci.includes(needle) || ph.includes(needle)) score = Math.max(score, 70);
        else {
          // Ostatní povolené sloupce (pouze nižší skóre)
          for (const k of perms.columns) {
            if (['first_name', 'last_name', 'email', 'phone', 'city'].includes(k)) continue;
            if (fold(r[k] || '').includes(needle)) {
              score = Math.max(score, 15);
              break;
            }
          }
          if (score === 0 && fold(r.internal_note || '').includes(needle)) {
            score = 15;
          }
        }
      }
      if (score > 0) scored.push({ r, score });
    }

    if (!params.sort || params.sort === 'id') {
      // Při vyhledávání bez explicitního řazení řadíme podle relevance (skóre sestupně)
      scored.sort((a, b) => b.score - a.score || (a.r.seq_id || a.r.id) - (b.r.seq_id || b.r.id));
      rows = scored.map((s) => s.r);
    } else {
      rows = scored.map((s) => s.r);
    }
  }

  const canSortEmail = Boolean(perms?.canEmail || perms?.superadmin);
  const canSortLiveMail = Boolean(perms?.canLiveMail || perms?.superadmin);
  const isAllowedSort =
    params.sort === 'id' ||
    params.sort === 'internal_note' ||
    (params.sort === '_email_history' && canSortEmail) ||
    (params.sort === '_live_mail_history' && canSortLiveMail) ||
    allowed.has(params.sort);
  const sort = isAllowedSort ? params.sort : (qtext ? '' : 'id');
  if (sort) {
    const dir = params.dir === 'desc' ? -1 : 1;
    const colMeta = COLUMN_BY_KEY[sort];
    const coll = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
    const historySummaries = sort === '_email_history'
      ? getRegistrationEmailSummaries()
      : sort === '_live_mail_history'
        ? getRegistrationLiveMailSummaries()
        : null;
    const getLatestSentAt = (info) => {
      if (!info?.preview?.length) return '';
      let max = '';
      for (const p of info.preview) {
        if (p.sent_at && p.sent_at > max) max = p.sent_at;
      }
      return max;
    };

    rows.sort((a, b) => {
      const aSeq = a.seq_id || a.id;
      const bSeq = b.seq_id || b.id;
      if (sort === 'id') return (aSeq - bSeq) * dir;
      if (sort === 'internal_note') {
        const na = String(a.internal_note ?? '').trim();
        const nb = String(b.internal_note ?? '').trim();
        if (!na && !nb) return aSeq - bSeq;
        if (!na) return 1;
        if (!nb) return -1;
        const c = coll.compare(na, nb);
        return (c || aSeq - bSeq) * dir;
      }
      if (historySummaries) {
        const ia = historySummaries.get(Number(a.id));
        const ib = historySummaries.get(Number(b.id));
        const ca = ia?.count || 0;
        const cb = ib?.count || 0;
        if (ca !== cb) return (ca - cb) * dir;
        if (ca > 0) {
          const ta = getLatestSentAt(ia);
          const tb = getLatestSentAt(ib);
          const tc = ta.localeCompare(tb);
          if (tc !== 0) return tc * dir;
        }
        return (aSeq - bSeq) * dir;
      }
      const va = a[sort] ?? '';
      const vb = b[sort] ?? '';

      // Datum chronologicky
      if (colMeta?.type === 'date' || colMeta?.type === 'datetime') {
        if (!va && !vb) return 0;
        if (!va) return 1;
        if (!vb) return -1;
        return va.localeCompare(vb) * dir;
      }

      // PSČ číselně
      if (colMeta?.type === 'zip') {
        const na = parseInt(String(va).replace(/\s/g, ''), 10) || 0;
        const nb = parseInt(String(vb).replace(/\s/g, ''), 10) || 0;
        return (na - nb || aSeq - bSeq) * dir;
      }

      // Standardní textové info abecedně dle české lokalizace
      const c = coll.compare(String(va), String(vb));
      return (c || aSeq - bSeq) * dir;
    });
  }

  return { cols, rows };
}

/**
 * ID pro počty příjemců Pošty a Pošty Live přes všechny stránky; kdo má e-mail nebo NFC, jen dle práv (ADR-003).
 * @param {object} perms
 * @param {object[]} matchedRows Všechny řádky odpovídající filtrům a hledání
 * @param {string|number|null} [formId]
 */
export function buildMailTargets(perms, matchedRows, formId) {
  const canEmail = Boolean(perms?.canEmail || perms?.superadmin);
  const canLiveMail = Boolean(perms?.canLiveMail || perms?.superadmin);
  if (!canEmail && !canLiveMail) return undefined;
  const rows = allRegistrations(formId);
  const idsWith = (key) => rows.filter((r) => String(r[key] || '').trim()).map((r) => r.id);
  return {
    matchedIds: matchedRows.map((r) => r.id),
    allIds: rows.map((r) => r.id),
    ...(canEmail && perms.columns.includes('email') ? { emailIds: idsWith('email') } : {}),
    ...(canLiveMail ? { nfcIds: idsWith('nfc_uid') } : {}),
  };
}

/** Projekce řádků jen na povolené sloupce (ADR-003) + odvozené příznaky dle práv. */
export const projectRegistrations = (rows, cols, perms) => {
  const canSeePaymentColor = Boolean(perms?.columns?.includes('payment_status'));
  const canSeeEmailHistory = Boolean(perms?.canEmail || perms?.superadmin);
  const canSeeLiveMail = Boolean(perms?.canLiveMail || perms?.superadmin);
  const paymentDueDays = canSeePaymentColor ? getPaymentSettings().dueDays : 14;
  const emailSummaries = canSeeEmailHistory ? getRegistrationEmailSummaries() : null;
  const liveMailSummaries = canSeeLiveMail ? getRegistrationLiveMailSummaries() : null;
  // Sourozenecká sleva (#200): upozornění jen u viditelného sloupce, porovnání v rámci ročníku.
  const siblingRowsByForm = new Map();
  const showSiblingNames = ['first_name', 'last_name', 'sibling_first_name', 'sibling_last_name']
    .every((k) => perms?.columns?.includes(k));
  const siblingWarningOf = (r) => {
    if (!cols.includes('sibling_discount') || r.sibling_discount !== 'Ano') return '';
    const formId = Number(r.form_id || 1);
    if (!siblingRowsByForm.has(formId)) siblingRowsByForm.set(formId, allRegistrations(formId));
    return siblingWarning(r, siblingRowsByForm.get(formId), { showNames: showSiblingNames });
  };
  return rows.map(withShownPaymentStatus).map((r) => {
    const siblingWarn = siblingWarningOf(r);
    const emailInfo = emailSummaries ? emailSummaries.get(Number(r.id)) : null;
    const liveMailInfo = liveMailSummaries ? liveMailSummaries.get(Number(r.id)) : null;
    return Object.fromEntries([
      ['id', r.id],
      ['seq_id', r.seq_id || r.id],
      ['form_id', r.form_id || 1],
      ['internal_note', r.internal_note ?? ''],
      ...(canSeePaymentColor ? [['payment_color', visiblePaymentColor(r, perms.columns, Date.now(), paymentDueDays)]] : []),
      ...(canSeeEmailHistory ? [
        ['email_count', emailInfo?.count || 0],
        ['email_preview', sanitizeEmailPreviewList(emailInfo?.preview || [], perms)],
      ] : []),
      ...(canSeeLiveMail ? [
        ['live_mail_count', liveMailInfo?.count || 0],
        ['live_mail_preview', sanitizeEmailPreviewList(liveMailInfo?.preview || [], perms)],
        ['has_nfc', Boolean(String(r.nfc_uid || '').trim())],
      ] : []),
      ...(siblingWarn ? [['sibling_warning', siblingWarn]] : []),
      ...cols.map((k) => [k, r[k]]),
    ]);
  });
};
