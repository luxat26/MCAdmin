// =============================================================================
//  Layer 2 Service: Payments overview – sekce záložky Platby a hledání registrací (ADR-003)
// =============================================================================

import { foldText, matchStatementRow, computePaymentState, isOverdue, PAYMENT_STATUSES } from '../domain/payment-matching.js';
import { getForm } from '../db.js';
import { parsePriceNumber, withShownPaymentStatus } from '../domain/payment-status.js';
import * as repo from '../db/repos/payments.repo.js';
import { getLastSentAtByTemplate } from '../db/repos/email-history.repo.js';

export const fullName = (r) => `${r.first_name || ''} ${r.last_name || ''}`.trim();

/** Smí správce vidět sloupec? `perms` null = interní volání bez omezení (ADR-003). */
export const canSeeColumn = (perms, column) => !perms || Boolean(perms.superadmin || perms.columns.includes(column));

/** Podpora ostatních jen pro toho, kdo ji smí vidět; ostatním se přeplatek počítá, jako by nebyla. */
export const visibleSupport = (reg, perms) => (canSeeColumn(perms, 'sponsor_support') ? reg.sponsor_support : '');

export function normFormId(formId) {
  const n = Number(formId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function isStatusAutoWritable(reg) {
  const st = String(reg.payment_status ?? '').trim();
  return Number(reg.payment_status_auto) === 1 || st === '' || st === PAYMENT_STATUSES.PENDING;
}

export function buildRegistrationIndex(formId) {
  const paid = repo.getPaidTotalsByRegistration();
  const list = repo.listRegistrationsForPayments(formId).map((r) => ({
    raw: r,
    id: r.id,
    firstName: r.first_name || '',
    lastName: r.last_name || '',
    price: parsePriceNumber(r.total_price),
    paid: paid.get(r.id) || 0,
  }));
  return { list, byId: new Map(list.map((r) => [r.id, r])), initialPaid: new Map(list.map((r) => [r.id, r.paid])) };
}

export function describeCandidates(candidates, byId) {
  return candidates.map((c) => {
    const reg = byId.get(c.id);
    return { id: c.id, name: reg ? fullName(reg.raw) : '', price: reg?.price ?? null, paid: reg?.paid ?? 0, score: c.score, reason: c.reason };
  });
}

function personItem(reg, perms) {
  return {
    id: reg.id, seqId: reg.raw.seq_id, name: fullName(reg.raw), price: reg.price ?? 0, paid: reg.paid,
    diff: (reg.price ?? 0) ? reg.paid - reg.price : reg.paid, status: withShownPaymentStatus(reg.raw).payment_status || '',
    ...(canSeeColumn(perms, 'created_at') ? { createdAt: reg.raw.created_at || '' } : {}),
  };
}

const TEMPLATE_KEYS = { underpaid: 'payment_underpaid', overpaid: 'payment_overpaid', overdue: 'payment_overdue' };
const DAY_MS = 24 * 60 * 60 * 1000;

/** Doplní do položek poslední odeslaný e-mail sekce a příznak, zda už lze upomínku poslat znovu. */
function withMailInfo(items, templateKey, dueDays) {
  const lastSent = getLastSentAtByTemplate(templateKey);
  const threshold = Date.now() - dueDays * DAY_MS;
  return items.map((item) => {
    const lastMailAt = lastSent.get(Number(item.id)) || '';
    const ts = lastMailAt ? new Date(lastMailAt.replace(' ', 'T')).getTime() : NaN;
    return { ...item, lastMailAt, mailEligible: !lastMailAt || Number.isNaN(ts) || ts < threshold };
  });
}

/** Zbylé registrace platby, z níž někdo byl smazán, jako návrhy: zaplaceno je bez této platby. */
function describeRemaining(paymentId, byId) {
  return repo.listAllocationsByPayment(paymentId).filter((a) => byId.has(a.registration_id)).map((a) => {
    const [item] = describeCandidates([{ id: a.registration_id, score: 3, reason: 'dřívější přiřazení' }], byId);
    return { ...item, paid: item.paid - a.amount };
  });
}

/** Řádky přeskočené kvůli jinému ročníku, které už nikde započtené nejsou (např. se tam import vrátil). */
function listMissingRows(imp, skipped) {
  if (imp.reverted_at || !skipped[imp.id] || !getForm(imp.form_id)) return [];
  return skipped[imp.id].filter((prints) => !prints.some((f) => repo.listRowRecords(f, imp.form_id).some((r) => r.own || r.counted)));
}

/**
 * Přehled plateb pro záložku Platby, jen s údaji, které správce smí vidět (ADR-003).
 * Bez práva na datum registrace chybí sekce po splatnosti (měněním splatnosti by z ní šlo datum zjistit),
 * bez práva na e-maily údaje o odeslaných zprávách.
 * @param {{ formId?: number|string|null, perms?: object|null }} [options] perms null = bez omezení
 */
export function getPaymentsOverview({ formId = null, perms = null } = {}) {
  const canSeeCreated = canSeeColumn(perms, 'created_at');
  const canSeeMail = !perms || Boolean(perms.superadmin || perms.canEmail);
  const { dueDays } = repo.getPaymentSettings();
  const fid = normFormId(formId);
  const index = buildRegistrationIndex(fid);
  const underpaid = [];
  const overpaid = [];
  const overdue = [];
  const manualWarnings = [];
  for (const reg of index.list) {
    const item = personItem(reg, perms);
    const status = item.status;
    if (status === PAYMENT_STATUSES.UNDERPAID) underpaid.push(item);
    if (status === PAYMENT_STATUSES.OVERPAID) overpaid.push(item);
    if (canSeeCreated && isOverdue({ createdAt: item.createdAt, status, price: item.price, paid: item.paid }, dueDays)) overdue.push(item);
    if (reg.paid > 0 && !isStatusAutoWritable(reg.raw)) {
      const st = computePaymentState({ price: reg.price, paid: reg.paid, sponsorSupport: visibleSupport(reg.raw, perms) });
      if (st.status && st.status !== status) manualWarnings.push({ ...item, computedStatus: st.status });
    }
  }
  // Platba ročníku se nabízí jen jeho lidem, i když je přehled za všechny ročníky.
  const regsByEdition = new Map();
  const regsFor = (editionId) => {
    if (!editionId) return index.list;
    if (!regsByEdition.has(editionId)) regsByEdition.set(editionId, index.list.filter((r) => r.raw.form_id === editionId));
    return regsByEdition.get(editionId);
  };
  const unmatched = repo.listUnresolvedPayments(fid).map((p) => {
    const remaining = p.has_deleted ? describeRemaining(p.id, index.byId) : [];
    const counted = repo.findCountedRecord(p);
    const match = matchStatementRow({ text: p.text, payerKey: p.payer_key, amount: p.amount }, counted ? [] : regsFor(p.edition_id));
    return {
      id: p.id, importId: p.import_id, bookingDate: p.booking_date, text: p.text, amount: p.amount, currency: p.currency,
      state: p.has_deleted ? 'deleted' : p.state,
      candidates: [...remaining, ...describeCandidates(match.candidates.filter((c) => !remaining.some((r) => r.id === c.id)), index.byId)],
      ...(remaining.length ? { isPartlyAssigned: true } : {}),
      formId: p.edition_id, ...(counted ? { countedIn: counted.edition_title || 'smazaný ročník' } : {}),
    };
  });
  const skipped = repo.getSkippedRows();
  const missing = new Set();
  const countMissing = (i) => {
    const rows = listMissingRows(i, skipped);
    for (const [print] of rows) missing.add(`${i.form_id}|${print}`);
    return rows.length;
  };
  const imports = repo.listImports(fid).map((i) => ({
    id: i.id, fileName: i.file_name, docNumber: i.doc_number, statementDate: i.statement_date, rowCount: i.row_count,
    formId: i.form_id, createdAt: i.created_at, actor: i.actor, revertedAt: i.reverted_at, missingRows: countMissing(i),
  }));
  const section = (items, templateKey) => (canSeeMail ? withMailInfo(items, templateKey, dueDays) : items);
  return {
    asOf: repo.getLastStatementDate(fid), lastImportAt: repo.getLastImportAt(fid), dueDays,
    underpaid: section(underpaid, TEMPLATE_KEYS.underpaid),
    overpaid: section(overpaid, TEMPLATE_KEYS.overpaid),
    ...(canSeeCreated ? { overdue: section(overdue, TEMPLATE_KEYS.overdue) } : {}),
    ...(canSeeMail ? { templateKeys: { ...TEMPLATE_KEYS } } : {}),
    unmatched, manualWarnings, imports, missingRows: missing.size,
  };
}

/** Hledání registrace pro ruční přiřazení platby (bez diakritiky, max 50). */
export function searchRegistrationsForPayment({ q = '', formId = null } = {}) {
  const tokens = foldText(q).split(/\s+/).filter(Boolean);
  const index = buildRegistrationIndex(normFormId(formId));
  const out = [];
  for (const reg of index.list) {
    const hay = foldText(`${fullName(reg.raw)} ${reg.raw.seq_id ?? ''}`);
    if (!tokens.every((t) => hay.includes(t))) continue;
    out.push({ id: reg.id, seqId: reg.raw.seq_id, name: fullName(reg.raw), price: reg.price ?? 0, paid: reg.paid, status: withShownPaymentStatus(reg.raw).payment_status || '' });
    if (out.length >= 50) break;
  }
  return out;
}
