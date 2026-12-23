// =============================================================================
//  Layer 2 Service: Payments – import bankovních výpisů, párování, přepočet stavů (issue #189)
// =============================================================================

import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { tx, audit, allForms, getForm, updateRegistrationField } from '../db.js';
import { requestSync } from '../sheets.js';
import { broadcastPublicCardUpdate } from './kiosk-events.service.js';
import { foldText, matchStatementRow, parseStatementSheet, splitAmount, computePaymentState, paymentNoteLine, formatCzDate, formatMoney, isCountablePayment, isOverdue, normalizeCurrency, PAYMENT_STATUSES } from '../domain/payment-matching.js';
import { parsePriceNumber } from '../domain/payment-status.js';
import * as repo from '../db/repos/payments.repo.js';
import { findAuditEntry } from '../db/repos/audit.repo.js';
import { getLastSentAtByTemplate } from '../db/repos/email-history.repo.js';

/** Chyba s HTTP stavem pro routu. */
export class PaymentsError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const AUTO_STATUS_NOTE = 'Platby: automatický přepočet';
const round2 = (n) => Math.round(n * 100) / 100;
const fullName = (r) => `${r.first_name || ''} ${r.last_name || ''}`.trim();

function normFormId(formId) {
  const n = Number(formId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Ročník, do kterého se výpis importuje; bez volby jen když existuje jediný. */
function requireImportEdition(formId) {
  const id = normFormId(formId);
  if (id) {
    if (!getForm(id)) throw new PaymentsError('Ročník nenalezen.', 404);
    return id;
  }
  const forms = allForms();
  if (forms.length !== 1) throw new PaymentsError('Vyberte ročník, do kterého výpis patří.');
  return forms[0].id;
}

/** Zápis v jedné tx(); visačky nasbírané v `cards` dostanou upozornění až po jejím potvrzení. */
function txWithCardUpdates(fn) {
  const cards = new Set();
  const result = tx(() => fn(cards));
  broadcastPublicCardUpdate([...cards]);
  return result;
}

function isStatusAutoWritable(reg) {
  const st = String(reg.payment_status ?? '').trim();
  return Number(reg.payment_status_auto) === 1 || st === '' || st === PAYMENT_STATUSES.PENDING;
}

async function readFirstSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw new PaymentsError('Soubor se nepodařilo přečíst jako .xlsx.');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new PaymentsError('Soubor neobsahuje žádný list.');
  const rows = [];
  for (let i = 1; i <= ws.rowCount; i += 1) {
    const row = ws.getRow(i);
    const values = row.values.slice(1);
    // Číslo s měnou jen ve formátu buňky (40 zobrazené jako „40 €“): formát jde do parseru s ním.
    row.eachCell((cell, n) => {
      const result = cell.formula ? cell.result : cell.value;
      if (typeof result === 'number' && /[^\d\s#,.0%]/.test(cell.numFmt || '')) values[n - 1] = { formula: cell.formula, result, numFmt: cell.numFmt };
    });
    rows.push(values);
  }
  return rows;
}

function buildRegistrationIndex(formId) {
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

function describeCandidates(candidates, byId) {
  return candidates.map((c) => {
    const reg = byId.get(c.id);
    return { id: c.id, name: reg ? fullName(reg.raw) : '', price: reg?.price ?? null, paid: reg?.paid ?? 0, score: c.score, reason: c.reason };
  });
}

/** Allocates amount to registrations (by remaining price) and updates simulated paid. */
function allocateTo(ids, amount, byId) {
  const remaining = ids.map((id) => Math.max(0, (byId.get(id)?.price ?? 0) - (byId.get(id)?.paid ?? 0)));
  const parts = splitAmount(amount, remaining);
  return ids.map((id, i) => ({ registrationId: id, amount: round2(parts[i]) }));
}

function buildChanges(touched, index) {
  const changes = [];
  for (const id of touched) {
    const reg = index.byId.get(id);
    if (!reg) continue;
    const state = computePaymentState({ price: reg.price, paid: reg.paid, sponsorSupport: reg.raw.sponsor_support });
    const manualLocked = !isStatusAutoWritable(reg.raw);
    const oldStatus = reg.raw.payment_status || '';
    changes.push({
      registrationId: id,
      name: fullName(reg.raw),
      oldStatus,
      newStatus: manualLocked ? oldStatus : (state.status || oldStatus),
      price: reg.price,
      paidBefore: index.initialPaid.get(id) || 0,
      paidAfter: reg.paid,
      diff: state.diff,
      manualLocked,
    });
  }
  return changes;
}

/**
 * Uložené záznamy řádku výpisu. Řádek nahraný před #380 má otisk s tehdy přečtenou částkou a měnou.
 * @param {Set<string>} claimed otisky už použité jinými řádky téhož výpisu
 */
function findStoredRow(row, formId, claimed) {
  const free = [row.fingerprint, row.legacyFingerprint].filter((f) => f && !claimed.has(f));
  for (const fingerprint of free) {
    const records = repo.listRowRecords(fingerprint, formId);
    if (records.length) return { fingerprint, records };
  }
  return { fingerprint: free[0] ?? row.fingerprint, records: [] };
}

function buildPreview(parsed, { fileName, formId }) {
  const index = buildRegistrationIndex(formId);
  const aliases = repo.getAliasMap(formId);
  const totals = { rows: parsed.rows.length, alreadyImported: 0, otherEdition: 0, auto: 0, alias: 0, candidates: 0, unmatched: 0, duplicate: 0, currency: 0, nonpositive: 0 };
  const touched = new Set();
  const claimed = new Set();
  const problems = [...parsed.problems];
  const rows = [];

  for (const row of parsed.rows) {
    const { fingerprint, records } = findStoredRow(row, formId, claimed);
    claimed.add(fingerprint);
    const out = {
      fingerprint, rowNumber: row.rowNumber, bookingDate: row.bookingDate, docNumber: row.docNumber,
      text: row.text, payerKey: row.payerKey, amount: row.amount, currency: row.currency,
      status: 'unmatched', registrationIds: [], allocations: [], candidates: [],
    };
    rows.push(out);
    const own = records.find((r) => r.own);
    if (own && (Math.abs(own.amount - row.amount) >= 0.005 || normalizeCurrency(own.currency) !== row.currency)) {
      problems.push(`Řádek ${row.rowNumber} (${row.text}): dříve nahráno jako ${formatMoney(own.amount, own.currency)}, ve výpisu je ${formatMoney(row.amount, row.currency)}.`);
    }
    if (own) { out.status = 'already_imported'; totals.alreadyImported += 1; continue; }
    // Účet je společný: řádek už započtený jinému ročníku se nezapočte podruhé.
    const counted = records.find((r) => r.counted);
    if (counted) { out.status = 'other_edition'; out.countedIn = counted.edition_title || ''; totals.otherEdition += 1; continue; }
    if (records.length) out.storedElsewhere = true;
    if (row.currency !== 'CZK') { out.status = 'currency'; totals.currency += 1; continue; }
    if (!isCountablePayment(row)) { out.status = 'nonpositive'; totals.nonpositive += 1; continue; }
    const isSuspicious = records.some((r) => r.state === 'duplicate' || r.state === 'matched');
    if (isSuspicious || repo.findOtherImportPayment({ ...row, fingerprint }, formId)) { out.status = 'duplicate'; totals.duplicate += 1; continue; }

    const match = matchStatementRow(row, index.list, aliases);
    if (match.kind === 'alias' || match.kind === 'auto') {
      out.status = match.kind;
      out.registrationIds = match.registrationIds;
      out.allocations = allocateTo(match.registrationIds, row.amount, index.byId);
      for (const a of out.allocations) {
        index.byId.get(a.registrationId).paid += a.amount;
        touched.add(a.registrationId);
      }
      totals[match.kind] += 1;
    } else if (match.kind === 'candidates') {
      out.status = 'candidates';
      out.candidates = describeCandidates(match.candidates, index.byId);
      totals.candidates += 1;
    } else {
      totals.unmatched += 1;
    }
  }
  const changes = buildChanges(touched, index);
  return {
    fileName: fileName || '',
    docNumber: parsed.docNumber,
    statementDate: parsed.statementDate,
    errors: parsed.errors,
    problems,
    totals,
    rows,
    changes,
    stateHash: createHash('sha256').update(JSON.stringify([rows, changes])).digest('hex'),
  };
}

/**
 * Náhled importu výpisu bez zápisu do DB.
 * @param {{ fileName?: string, buffer: Buffer, formId?: number|string|null }} input
 */
export async function previewStatementImport({ fileName, buffer, formId = null }) {
  const editionId = requireImportEdition(formId);
  const parsed = parseStatementSheet(await readFirstSheet(buffer));
  return buildPreview(parsed, { fileName, formId: editionId });
}

/**
 * Přepočte stav platby jedné registrace podle alokací (uvnitř tx).
 * @returns {{ changed: boolean, warning: object|null }}
 */
function recomputeRegistrationPayment(registrationId, { actor = '', paidChanged = false } = {}) {
  return tx(() => {
    const reg = repo.getRegistrationForPayments(registrationId);
    if (!reg) return { changed: false, warning: null };
    const price = parsePriceNumber(reg.total_price);
    const paid = repo.getPaidTotal(reg.id);
    const state = computePaymentState({ price, paid, sponsorSupport: reg.sponsor_support });
    const current = String(reg.payment_status ?? '');
    let changed = false;
    let warning = null;

    if (isStatusAutoWritable(reg)) {
      // Cena 0 / neznámá a po vrácení importu nic nezaplaceno → zrušit dřívější automatický stav.
      const target = state.status ?? (paid <= 0 && Number(reg.payment_status_auto) === 1 ? '' : null);
      if (target !== null && target !== current) {
        repo.setAutoPaymentStatus(reg.id, target);
        audit({ actor, action: 'update', registrationId: reg.id, field: 'payment_status', oldValue: current, newValue: target, note: AUTO_STATUS_NOTE });
        changed = true;
      }
    } else if (paid > 0 && state.status && state.status !== current) {
      warning = { registrationId: reg.id, name: fullName(reg), status: current, computedStatus: state.status, price, paid };
    }

    // Bez jakékoli platby (např. jen změna ceny) se poznámka nepřipisuje.
    if ((changed && paid > 0) || paidChanged) {
      const line = paymentNoteLine({ dateLabel: formatCzDate(new Date()), price: price ?? 0, paid, sponsorCovered: state.sponsorCovered });
      const oldNote = reg.internal_note ?? '';
      const nextNote = oldNote ? `${oldNote}\n${line}` : line;
      updateRegistrationField(reg.id, 'internal_note', nextNote);
      audit({ actor, action: 'update', registrationId: reg.id, field: 'internal_note', oldValue: oldNote, newValue: nextNote, note: 'Interní poznámka (lokální, nesynchronizuje se do Sheets)' });
    }
    return { changed, warning };
  });
}

/**
 * Přepočet po změně ceny nebo finanční podpory (uvnitř tx). Kdo nemá platbu ani automatický stav,
 * tomu podpora nic nemění.
 */
export function recomputeAfterEdit(registrationId, changedFields, actor) {
  const reg = repo.getRegistrationForPayments(registrationId);
  if (!reg) return;
  const isTracked = Number(reg.payment_status_auto) === 1 || repo.getPaidTotal(reg.id) > 0;
  if (changedFields.includes('total_price') || (changedFields.includes('sponsor_support') && isTracked)) {
    recomputeRegistrationPayment(reg.id, { actor });
  }
}

/**
 * Platba obnovené registrace, kterou mezitím platí někdo v jiném ročníku, zůstane jemu; záznam obnovené
 * registrace se vrátí mezi platby k rozhodnutí. Jsou-li obnovené obě strany, platí pozdější přiřazení.
 * @returns {number[]} registrace, kterým platba ubyla
 */
function releasePaymentsCountedElsewhere(registrationIds, actor) {
  const touched = [];
  for (const payment of repo.listCountedPaymentsOf(registrationIds)) {
    const counted = repo.findCountedRecord(payment);
    if (!counted) continue;
    touched.push(...repo.listAllocationsByPayment(payment.id).map((a) => a.registration_id));
    repo.deleteAllocationsByPayment(payment.id);
    repo.setPaymentState(payment.id, 'duplicate');
    audit({ actor, action: 'payments_release', note: `Platba #${payment.id} se po obnově registrace nezapočetla, je započtená v jiném ročníku (platba #${counted.id})` });
  }
  return touched;
}

/**
 * Přepočet po návratu v historii (uvnitř tx): vrácená cena, podpora nebo obnovená registrace.
 * @param {object[]} results výsledky revertAuditAction / rollbackAuditTo
 * @param {{ actor?: string, isRollback?: boolean }} [options]
 * @returns {string[]} visačky, kterým se mohl změnit dluh
 */
export function recomputeAfterRestore(results, { actor = '', isRollback = false } = {}) {
  if (isRollback) {
    // Vrácený automatický stav zůstává automatický, jinak by se dál choval jako ručně zadaný.
    const lastStatus = new Map(results.filter((r) => r.field === 'payment_status').map((r) => [r.id, r]));
    for (const r of lastStatus.values()) {
      if (findAuditEntry(r.auditId)?.note === AUTO_STATUS_NOTE && repo.getRegistrationForPayments(r.id)) repo.setAutoPaymentStatus(r.id, r.to);
    }
  }
  const ids = results.filter((r) => r.type === 'restore' || ['total_price', 'sponsor_support'].includes(r.field)).map((r) => r.id);
  const cards = [];
  const released = releasePaymentsCountedElsewhere(results.filter((r) => r.type === 'restore').map((r) => r.id), actor);
  for (const id of new Set(released)) recomputeRegistrationPayment(id, { actor, paidChanged: true });
  for (const id of new Set([...ids, ...released])) {
    recomputeAfterEdit(id, ['sponsor_support'], actor);
    cards.push(repo.getRegistrationForPayments(id)?.nfc_uid);
  }
  return cards.filter(Boolean);
}

function recomputeMany(ids, actor, paidChanged, cards) {
  const warnings = [];
  let changedAny = false;
  for (const id of new Set(ids)) {
    const r = recomputeRegistrationPayment(id, { actor, paidChanged });
    if (r.changed) changedAny = true;
    if (r.changed || paidChanged) cards.add(repo.getRegistrationForPayments(id)?.nfc_uid);
    if (r.warning) warnings.push(r.warning);
  }
  if (changedAny || paidChanged) requestSync();
  return warnings;
}

function resolveAllocations(payment, allocations) {
  const list = Array.isArray(allocations) ? allocations : [];
  if (list.length === 0) throw new PaymentsError('Vyberte alespoň jednu registraci.');
  const editionId = repo.getPaymentEditionId(payment.id);
  const seen = new Set();
  const regs = list.map((a) => {
    const id = a?.registrationId;
    if (typeof id === 'object' || !/^\d+$/.test(String(id))) throw new PaymentsError('Neplatné číslo registrace.');
    const reg = repo.getRegistrationForPayments(id);
    if (!reg) throw new PaymentsError('Registrace nenalezena.', 404);
    if (seen.has(reg.id)) throw new PaymentsError('Stejná registrace je vybraná vícekrát.');
    seen.add(reg.id);
    if (editionId && reg.form_id !== editionId) throw new PaymentsError('Registrace patří do jiného ročníku než výpis.', 409);
    return reg;
  });
  const explicit = list.every((a) => a.amount !== undefined && a.amount !== null && a.amount !== '');
  let amounts;
  if (explicit) {
    amounts = list.map((a) => Number(a.amount));
    if (amounts.some((n) => !Number.isFinite(n) || n <= 0)) throw new PaymentsError('Částka alokace musí být kladné číslo.');
    if (Math.abs(amounts.reduce((s, n) => s + n, 0) - payment.amount) > 0.01) {
      throw new PaymentsError('Součet alokací musí odpovídat částce platby.');
    }
  } else {
    const paid = repo.getPaidTotalsByRegistration();
    const remaining = regs.map((r) => Math.max(0, (parsePriceNumber(r.total_price) ?? 0) - (paid.get(r.id) || 0)));
    amounts = splitAmount(payment.amount, remaining);
  }
  return regs.map((r, i) => ({ registrationId: r.id, amount: round2(amounts[i]) }));
}

/** Uvnitř tx: přiřadí platbu ručně (method manual). Vrací ID dotčených registrací. */
function assignInTx(payment, allocations) {
  if (!isCountablePayment(payment)) {
    throw new PaymentsError(normalizeCurrency(payment.currency) === 'CZK'
      ? 'Zápornou nebo nulovou částku nejde přiřadit.'
      : `Platbu v jiné měně (${formatMoney(payment.amount, payment.currency)}) nejde přiřadit.`);
  }
  const counted = repo.findCountedRecord(payment);
  if (counted) throw new PaymentsError(`Platba už je započtená v jiném ročníku${counted.edition_title ? ` („${counted.edition_title}“)` : ''}.`, 409);
  const previous = repo.listAllocationsByPayment(payment.id).map((a) => a.registration_id);
  repo.deleteAllocationsByPayment(payment.id);
  const resolved = resolveAllocations(payment, allocations);
  for (const a of resolved) repo.insertAllocation(payment.id, a.registrationId, a.amount);
  repo.setPaymentState(payment.id, 'matched', 'manual');
  return [...previous, ...resolved.map((a) => a.registrationId)];
}

function ignoreInTx(payment) {
  const previous = repo.listAllocationsByPayment(payment.id).map((a) => a.registration_id);
  repo.deleteAllocationsByPayment(payment.id);
  repo.setPaymentState(payment.id, 'ignored', '');
  return previous;
}

/** Skutečně uložené změny registrací, kterým import přiřadil platbu (uvnitř tx, po přepočtu). */
function describeStoredChanges(before) {
  return before.map(({ reg, paidBefore }) => {
    const now = repo.getRegistrationForPayments(reg.id);
    const price = parsePriceNumber(now.total_price);
    const paidAfter = repo.getPaidTotal(reg.id);
    return {
      registrationId: reg.id, name: fullName(now), oldStatus: reg.payment_status || '', newStatus: now.payment_status || '', price, paidBefore, paidAfter,
      diff: computePaymentState({ price, paid: paidAfter, sponsorSupport: now.sponsor_support }).diff, manualLocked: !isStatusAutoWritable(reg),
    };
  });
}

/**
 * Uloží import výpisu (jedna tx) a aplikuje ruční rozhodnutí.
 * `stateHash` z náhledu: změnila-li se mezitím data, nezapíše se nic (409).
 * @returns {Promise<{ importId: number, inserted: number, unreadable: number, changes: object[], warnings: object[] }>}
 */
export async function applyStatementImport({ fileName, buffer, formId = null, decisions = [], stateHash = '', actor = '' }) {
  const editionId = requireImportEdition(formId);
  const parsed = parseStatementSheet(await readFirstSheet(buffer));
  if (parsed.errors.length) throw new PaymentsError(parsed.errors[0]);
  if (!parsed.rows.length) throw new PaymentsError('Výpis neobsahuje žádnou platbu s čitelnou částkou.');

  return txWithCardUpdates((cards) => {
    // Náhled ve stejné tx jako zápis: souběžný import jiného ročníku nesmí započítat tutéž platbu.
    const preview = buildPreview(parsed, { fileName, formId: editionId });
    const fresh = preview.rows.filter((r) => r.status !== 'already_imported' && r.status !== 'other_edition');
    // Výpis bez nových řádků, protože je započetl jiný ročník, aspoň posune datum výpisu tohoto ročníku.
    const isNewerStatement = preview.totals.otherEdition > 0 && preview.statementDate > repo.getLastStatementDate(editionId);
    if (fresh.length === 0 && !isNewerStatement) throw new PaymentsError('Všechny řádky výpisu už byly dříve naimportovány.');
    if (stateHash && stateHash !== preview.stateHash) throw new PaymentsError('Data se od náhledu změnila, nic se nezapsalo. Zkontrolujte nový náhled a zapište ho znovu.', 409);

    const paidBefore = repo.getPaidTotalsByRegistration();
    const touched = [];
    const id = repo.insertImport({ fileName: preview.fileName, docNumber: preview.docNumber, statementDate: preview.statementDate, rowCount: fresh.length, formId: editionId, actor });
    const byFingerprint = new Map();
    for (const row of fresh) {
      const matched = row.status === 'alias' || row.status === 'auto';
      const state = matched ? 'matched' : row.status === 'duplicate' ? 'duplicate' : 'unmatched';
      const paymentId = repo.insertPayment({
        importId: id, rowNumber: row.rowNumber, bookingDate: row.bookingDate, docNumber: row.docNumber, text: row.text,
        payerKey: row.payerKey, amount: row.amount, currency: row.currency,
        fingerprint: row.storedElsewhere ? repo.editionFingerprint(row.fingerprint, editionId) : row.fingerprint, state,
        method: matched ? row.status : '',
      });
      byFingerprint.set(row.fingerprint, paymentId);
      for (const a of row.allocations) {
        repo.insertAllocation(paymentId, a.registrationId, a.amount);
        touched.push(a.registrationId);
      }
    }
    for (const d of Array.isArray(decisions) ? decisions : []) {
      const paymentId = byFingerprint.get(d?.fingerprint);
      if (!paymentId) throw new PaymentsError('Řádek s rozhodnutím už je nahraný nebo ve výpisu není. Nahrajte výpis znovu.', 409);
      const payment = repo.getPayment(paymentId);
      if (d.action === 'assign') touched.push(...assignInTx(payment, d.allocations));
      else if (d.action === 'ignore') touched.push(...ignoreInTx(payment));
    }
    audit({ actor, action: 'payments_import', note: `Import výpisu ${preview.fileName || preview.docNumber} (${fresh.length} řádků)` });
    // Rozhodnutí mohlo automatické přiřazení zrušit: přepočítat jen registrace, které platbu opravdu dostaly.
    const linked = new Set(repo.listRegistrationIdsByImport(id));
    const before = [...new Set(touched)].filter((regId) => linked.has(regId))
      .map((regId) => ({ reg: repo.getRegistrationForPayments(regId), paidBefore: paidBefore.get(regId) || 0 }));
    // Přepočet stavů ve stejné transakci jako zápis plateb (ADR-001).
    const warnings = recomputeMany(before.map((b) => b.reg.id), actor, true, cards);
    return { importId: id, inserted: fresh.length, unreadable: parsed.problems.length, changes: describeStoredChanges(before), warnings };
  });
}

/** Ruční přiřazení platby k registracím. */
export function assignPayment(paymentId, allocations, actor = '') {
  return txWithCardUpdates((cards) => {
    const payment = repo.getPayment(paymentId);
    if (!payment) throw new PaymentsError('Platba nenalezena.', 404);
    const touched = assignInTx(payment, allocations);
    audit({ actor, action: 'payments_assign', note: `Platba #${payment.id} (${payment.text}) přiřazena ručně` });
    return { warnings: recomputeMany(touched, actor, true, cards) };
  });
}

/** Označí platbu jako ignorovanou. */
export function ignorePayment(paymentId, actor = '') {
  return txWithCardUpdates((cards) => {
    const payment = repo.getPayment(paymentId);
    if (!payment) throw new PaymentsError('Platba nenalezena.', 404);
    const touched = ignoreInTx(payment);
    audit({ actor, action: 'payments_ignore', note: `Platba #${payment.id} (${payment.text}) ignorována` });
    return { warnings: recomputeMany(touched, actor, true, cards) };
  });
}

/** Vrátí celý import (smaže jeho platby a alokace) a přepočítá dotčené registrace. */
export function revertImport(importId, actor = '') {
  return txWithCardUpdates((cards) => {
    const imp = repo.getImport(importId);
    if (!imp) throw new PaymentsError('Import nenalezen.', 404);
    if (imp.reverted_at) throw new PaymentsError('Import už byl vrácen.');
    const touched = repo.listRegistrationIdsByImport(imp.id);
    repo.deletePaymentsByImport(imp.id);
    repo.markImportReverted(imp.id);
    audit({ actor, action: 'payments_revert', note: `Vrácen import výpisu #${imp.id} (${imp.file_name})` });
    return { warnings: recomputeMany(touched, actor, true, cards) };
  });
}

/** Přepočte registrace s alokacemi nebo automatickým stavem (volitelně jen v rámci ročníku). */
export function recheckAll({ formId = null, actor = '' } = {}) {
  const fid = normFormId(formId);
  const warnings = txWithCardUpdates((cards) => recomputeMany(repo.listRegistrationIdsForRecheck(fid), actor, false, cards));
  return { ...getPaymentsOverview({ formId: fid }), warnings };
}

function personItem(reg) {
  return {
    id: reg.id, seqId: reg.raw.seq_id, name: fullName(reg.raw), price: reg.price ?? 0, paid: reg.paid,
    diff: (reg.price ?? 0) ? reg.paid - reg.price : reg.paid, status: reg.raw.payment_status || '', createdAt: reg.raw.created_at || '',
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

/** Přehled plateb pro záložku Platby. */
export function getPaymentsOverview({ formId = null } = {}) {
  const { dueDays } = repo.getPaymentSettings();
  const fid = normFormId(formId);
  const index = buildRegistrationIndex(fid);
  const underpaid = [];
  const overpaid = [];
  const overdue = [];
  const manualWarnings = [];
  for (const reg of index.list) {
    const item = personItem(reg);
    const status = item.status;
    if (status === PAYMENT_STATUSES.UNDERPAID) underpaid.push(item);
    if (status === PAYMENT_STATUSES.OVERPAID) overpaid.push(item);
    if (isOverdue({ createdAt: item.createdAt, status, price: item.price, paid: item.paid }, dueDays)) overdue.push(item);
    if (reg.paid > 0 && !isStatusAutoWritable(reg.raw)) {
      const st = computePaymentState({ price: reg.price, paid: reg.paid, sponsorSupport: reg.raw.sponsor_support });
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
    const counted = repo.findCountedRecord(p);
    const match = matchStatementRow({ text: p.text, payerKey: p.payer_key, amount: p.amount }, counted ? [] : regsFor(p.edition_id));
    return {
      id: p.id, importId: p.import_id, bookingDate: p.booking_date, text: p.text, amount: p.amount, currency: p.currency,
      state: p.state, candidates: describeCandidates(match.candidates, index.byId),
      formId: p.edition_id, ...(counted ? { countedIn: counted.edition_title || 'smazaný ročník' } : {}),
    };
  });
  const imports = repo.listImports(fid).map((i) => ({
    id: i.id, fileName: i.file_name, docNumber: i.doc_number, statementDate: i.statement_date, rowCount: i.row_count,
    formId: i.form_id, createdAt: i.created_at, actor: i.actor, revertedAt: i.reverted_at,
  }));
  return {
    asOf: repo.getLastStatementDate(fid), lastImportAt: repo.getLastImportAt(fid), dueDays,
    underpaid: withMailInfo(underpaid, TEMPLATE_KEYS.underpaid, dueDays),
    overpaid: withMailInfo(overpaid, TEMPLATE_KEYS.overpaid, dueDays),
    overdue: withMailInfo(overdue, TEMPLATE_KEYS.overdue, dueDays),
    templateKeys: { ...TEMPLATE_KEYS },
    unmatched, manualWarnings, imports,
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
    out.push({ id: reg.id, seqId: reg.raw.seq_id, name: fullName(reg.raw), price: reg.price ?? 0, paid: reg.paid, status: reg.raw.payment_status || '' });
    if (out.length >= 50) break;
  }
  return out;
}
