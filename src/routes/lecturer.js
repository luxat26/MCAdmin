// =============================================================================
//  Layer 3 Router: veřejné API lektorského portálu (/api/lecturer-portal/*)
//  a výdej příloh (/api/public/catalog-attachments/:id) (issue #142, ADR-003, ADR-004).
// =============================================================================

import { Buffer } from 'node:buffer';
import express from 'express';
import { tx } from '../db.js';
import { requireAjax } from '../auth.js';
import { jsonObject } from './json-body.js';
import { CatalogError } from '../domain/catalog-values.js';
import { listVisibleLecturerPortalFields, validateLecturerPortalAnswer } from '../domain/lecturer-portal-schema.js';
import { findLecturerPortalSchema } from '../db/repos/lecturer-portal-schema.repo.js';
import { findFormById, getCurrentEditionFormId } from '../db/repos/forms.repo.js';
import {
  findLecturerAccountByEmail, findLecturerSessionByToken, issueLecturerLookupToken, deleteLecturerLookupToken,
  promoteLecturerLookupToken, createLecturerSubmission, updateLecturerSubmission, createCatalogAttachment,
  findCatalogAttachmentById, listCatalogAttachmentsByOwner, setWorkshopAttachmentsShared,
  signAttachmentClaim, verifyAttachmentClaim,
} from '../db/repos/lecturer-portal.repo.js';
import { releaseCatalogAttachments } from '../db/repos/catalog-attachments.repo.js';
import {
  buildLecturerEditUrl, sendLecturerConfirmationEmail, sendLecturerMagicLinkEmail,
} from '../services/lecturer-email.service.js';
import { updateRowWithCascade } from '../services/catalog-migration.service.js';
import { getLecturerStayOffer, invalidateCatalogState } from '../services/catalog-options.service.js';
import { eventDays } from '../domain/edition-days.js';
import { normalizeMealsForPlan } from '../domain/pricing.js';
import { STAY_TYPE_FULL, availableLecturerMeals, dropSlotsOutsideStay, parseStayText, slotsWithinStay } from '../domain/lecturer-stay.js';
import { broadcastAllPublicCardsUpdate } from '../services/kiosk-events.service.js';
import { attachmentContentDisposition, isPublicAttachmentMime, matchesAttachmentMime } from '../domain/attachment-files.js';
import { requestSync } from '../sheets.js';

export const lecturerRouter = express.Router();

const WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MSG = 'Příliš mnoho požadavků z této adresy. Zkuste to prosím později.';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const ALLOWED_ATTACHMENT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png', 'application/pdf']); // claim on save: keeps older image attachments
export const WORKSHOP_UPLOAD_MIMES = new Set(['application/pdf']);
export const LECTURER_PHOTO_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function createRateLimiter(maxPerWindow) {
  const hits = new Map();
  return (ip) => {
    const key = String(ip || '');
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    list.push(now);
    hits.set(key, list);
    return list.length > maxPerWindow;
  };
}

// Confirmation e-mails go out after the response: a slow relay must not stretch the save request (weak mobile signal).
// Transport failures are also written to the service log by lecturer-email.service.js.
const sendInBackground = (send) => {
  Promise.resolve().then(send).catch((err) => console.error('[lecturer-portal] Potvrzovací e-mail lektora nebyl odeslán:', err?.message || err));
};

const isLookupLimited = createRateLimiter(20);
const isSubmitLimited = createRateLimiter(15);
const isUpdateEmailLimited = createRateLimiter(20);
const isAttachmentLimited = createRateLimiter(40);

/** Chyba validace podle schématu portálu; `errors` mapuje `lecturer.<key>` / `workshops.<i>.<key>` na zprávu. */
class PortalValidationError extends CatalogError {
  constructor(message, errors, status = 400) {
    super(message, status);
    this.errors = errors;
  }
}

const handleError = (res, err) => {
  if (err instanceof CatalogError) {
    return res.status(err.status).json({ error: err.message, ...(err.errors ? { errors: err.errors } : {}) });
  }
  throw err;
};

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Propustí jen viditelná pole schématu portálu a zkontroluje povinnost, délky a možnosti (issue #171).
 * Při úpravě (`isUpdate`) se povinnost u lektora a existujících workshopů hlídá jen u poslaných klíčů.
 * Neobjektové vstupy nechá beze změny – jejich tvar odmítne následná validace.
 */
function applyPortalSchema({ lecturer, workshops = [], isUpdate = false, formId = getCurrentEditionFormId(), lang = 'cs', existingLecturer = null }) {
  const schema = findLecturerPortalSchema(formId);
  const errors = {};
  const pick = (entity, input, { path, prefix = '', isPartial }) => {
    const result = validateLecturerPortalAnswer({ schema, entity, input, isPartial, lang });
    for (const [key, message] of Object.entries(result.errors)) errors[`${path}.${key}`] = `${prefix}${message}`;
    return result.data;
  };

  const cleanLecturer = isPlainObject(lecturer) ? pick('lecturer', lecturer, { path: 'lecturer', isPartial: isUpdate }) : lecturer;
  const cleanWorkshops = workshops.map((item, i) => {
    if (!isPlainObject(item)) return item;
    const data = pick('workshop', item, { path: `workshops.${i}`, prefix: `Workshop ${i + 1}: `, isPartial: isUpdate && Boolean(item.id) });
    if (item.id !== undefined) data.id = item.id;
    if (item.archived !== undefined) data.archived = item.archived;
    return data;
  });

  const messages = Object.values(errors);
  if (messages.length) throw new PortalValidationError(messages[0], errors);
  const rawStay = typeof cleanLecturer?.stay_duration === 'string'
    ? cleanLecturer.stay_duration
    : (isUpdate && cleanLecturer?.stay_type !== STAY_TYPE_FULL ? existingLecturer?.stay_duration : '');
  const stay = parseStayText(rawStay);
  const edition = stay?.from ? findFormById(formId) : null;
  const days = stay?.from ? eventDays(edition?.event_start, edition?.event_end) : [];

  // Vybraná jídla jen z nabídky ceníku ročníku a termínu pobytu, ve formátu pole `meals` (#277, #316).
  // Bez nabídky jídel (vymazaný řádek ceníku) se uložená jídla nemažou.
  const mealPlan = isPlainObject(cleanLecturer) ? getLecturerStayOffer(formId).mealPlan : null;
  if (isPlainObject(cleanLecturer) && mealPlan && Object.keys(mealPlan).length > 0) {
    const rawMeals = typeof cleanLecturer.meals === 'string'
      ? cleanLecturer.meals
      : (isUpdate && typeof cleanLecturer.stay_duration === 'string' && stay?.from && typeof existingLecturer?.meals === 'string' && existingLecturer.meals
        ? existingLecturer.meals
        : '');
    if (rawMeals) {
      const effectivePlan = stay?.from && days.length > 0
        ? Object.fromEntries(availableLecturerMeals({ days, mealPlan, stay }).map((d) => [d.day, d.types]))
        : mealPlan;
      cleanLecturer.meals = normalizeMealsForPlan(rawMeals, effectivePlan);
    }
  }

  // Preferované časy jen ve dnech pobytu lektora na otočku (termín je v odpovědi jen u pobytu na otočku).
  if (stay?.from) {
    for (const field of listVisibleLecturerPortalFields(schema, 'workshop').filter((f) => f.type === 'slots')) {
      const allowed = slotsWithinStay({ options: field.options, days, stay });
      for (const ws of cleanWorkshops) if (isPlainObject(ws) && typeof ws[field.key] === 'string') ws[field.key] = dropSlotsOutsideStay(ws[field.key], field.options, allowed);
    }
  }
  return { lecturer: cleanLecturer, workshops: cleanWorkshops };
}

const readToken = (req, { fromBody = false } = {}) => {
  const raw = (fromBody ? req.body?.token : null) || req.query?.token || req.get('x-lecturer-token');
  return typeof raw === 'string' ? raw.trim() : '';
};

const parseIdSet = (raw) => new Set(
  (typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0),
);

// Sdílení příloh s účastníky v Kiosku (#322): ID sdílených příloh; bez pole (např. archivace) se sdílení nemění.
const readSharedAttachmentIds = (body) => (Array.isArray(body?.sharedAttachmentIds) ? body.sharedAttachmentIds : null);

// Staged uploads carry a claim token from their upload response (#353). The server picks the language: pages opened before a deploy send no token.
const CLAIM_ERROR = {
  cs: 'Nahraný soubor se nepodařilo ověřit. Obnovte prosím stránku, soubor odeberte a nahrajte ho znovu.',
  en: 'We could not verify the uploaded file. Please reload the page, remove the file and upload it again.',
};
const readClaimContext = (body) => ({
  claimedStagedIds: new Set(), claimTokens: isPlainObject(body.claimTokens) ? body.claimTokens : {}, lang: body.lang === 'en' ? 'en' : 'cs',
});

const sessionPayload = (session) => ({
  email: session.account.email,
  lecturer: session.lecturer,
  workshops: session.workshops,
  attachments: session.attachments,
});

function syncCatalogState(formId = null) {
  invalidateCatalogState(formId);
  broadcastAllPublicCardsUpdate();
  requestSync();
}

function claimAttachment(id, { allowedMimes, ownerSlug, ownRowId, claims, mimeError, errorKey, errorPrefix = '' }) {
  const att = findCatalogAttachmentById(id);
  if (!att) throw new CatalogError(`Příloha #${id} nebyla nalezena.`, 400);
  if (!allowedMimes.has(att.mimeType)) throw new CatalogError(mimeError, 400);
  const owned = att.ownerSlug === ownerSlug && (att.ownerRowId === null || (ownRowId != null && att.ownerRowId === ownRowId));
  if (!owned) throw new CatalogError('Nemáte oprávnění použít tuto přílohu.', 403);
  if (att.ownerRowId === null) {
    if (!verifyAttachmentClaim(att, claims.claimTokens[id])) {
      const message = `${errorPrefix}${CLAIM_ERROR[claims.lang]}`;
      throw new PortalValidationError(message, { [errorKey]: message }, 403);
    }
    if (claims.claimedStagedIds.has(id)) throw new CatalogError('Stejnou přílohu nelze přiřadit více záznamům najednou.', 400);
    claims.claimedStagedIds.add(id);
  }
}

function validateLecturerPayload(lecturer, ownLecturerRowId, claims) {
  if (!lecturer || typeof lecturer !== 'object' || Array.isArray(lecturer)) {
    throw new CatalogError('Chybí údaje lektora.', 400);
  }
  const copy = { ...lecturer };
  if (!Object.prototype.hasOwnProperty.call(copy, 'photo_attachment_id')) return copy;

  let raw = copy.photo_attachment_id;
  if (Array.isArray(raw)) {
    if (raw.length > 1) throw new CatalogError('Lektor může mít nejvýš 1 fotku.', 400);
    raw = raw[0] ?? null;
  }
  if (raw === null || raw === undefined || raw === '') {
    copy.photo_attachment_id = null;
    return copy;
  }
  if (typeof raw === 'string' && raw.includes(',')) throw new CatalogError('Lektor může mít nejvýš 1 fotku.', 400);

  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new CatalogError('Neplatné ID fotky lektora.', 400);
  claimAttachment(id, {
    allowedMimes: LECTURER_PHOTO_MIMES, ownerSlug: 'lecturers', ownRowId: ownLecturerRowId,
    claims, mimeError: 'Fotka lektora musí být obrázek (WEBP, JPEG nebo PNG).', errorKey: 'lecturer.photo_attachment_id',
  });
  copy.photo_attachment_id = id;
  return copy;
}

function validateWorkshopItem(item, ownWorkshopRowId, claims, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new CatalogError('Neplatný formát workshopu.', 400);
  }
  const copy = { ...item };
  if (!Object.prototype.hasOwnProperty.call(copy, 'attachment_ids')) return copy;

  const raw = copy.attachment_ids;
  if (raw !== null && raw !== undefined && !Array.isArray(raw) && typeof raw !== 'string' && typeof raw !== 'number') {
    throw new CatalogError('Neplatné ID přílohy workshopu.', 400);
  }
  const parts = Array.isArray(raw) ? raw : (raw === null || raw === undefined ? [] : String(raw).split(','));
  const parsed = parts.map((p) => {
    if (p !== null && p !== undefined && typeof p !== 'string' && typeof p !== 'number') {
      throw new CatalogError('Neplatné ID přílohy workshopu.', 400);
    }
    return String(p ?? '').trim();
  }).filter(Boolean).map((clean) => {
    const id = Number(clean);
    if (!Number.isInteger(id) || id <= 0) throw new CatalogError('Neplatné ID přílohy workshopu.', 400);
    return id;
  });
  const ids = [...new Set(parsed)];
  if (ids.length > 5) throw new CatalogError('Workshop může mít nejvýš 5 příloh.', 400);

  for (const id of ids) {
    claimAttachment(id, {
      allowedMimes: ALLOWED_ATTACHMENT_MIMES, ownerSlug: 'workshops', ownRowId: ownWorkshopRowId,
      claims, mimeError: 'Nepovolený typ přílohy workshopu.', errorKey: `workshops.${index}.attachment_ids`, errorPrefix: `Workshop ${index + 1}: `,
    });
  }
  copy.attachment_ids = ids.join(',');
  return copy;
}

lecturerRouter.use('/api/lecturer-portal', requireAjax);

// Uzavřený portál (issue #173) nepřijímá zápisy ani žádosti o odkaz; čtení schématu a session zůstává.
const PORTAL_CLOSED_MSG = 'Lektorský portál je uzavřený.';
const PAST_EDITION_BODY = { error: 'Tento odkaz patří k minulému ročníku.', code: 'PAST_EDITION' };
// Název ročníku do e-mailů lektorům (předmět, záhlaví); bez názvu použije služba výchozí text.
const editionEventName = (formId) => findFormById(formId)?.title || undefined;

const isPortalClosed = () => findLecturerPortalSchema(getCurrentEditionFormId()).isOpen === false;
lecturerRouter.use('/api/lecturer-portal', (req, res, next) => (
  req.method !== 'GET' && isPortalClosed() ? res.status(403).json({ error: PORTAL_CLOSED_MSG, code: 'PORTAL_CLOSED' }) : next()
));

lecturerRouter.get('/api/lecturer-portal/schema', (req, res) => {
  const editionFormId = getCurrentEditionFormId();
  const schema = findLecturerPortalSchema(editionFormId);
  // Kalendář pobytu (#252) omezí výběr na dny akce ročníku; bez dat akce je bez omezení.
  const edition = findFormById(editionFormId);
  const fields = listVisibleLecturerPortalFields(schema).map((f) => (f.type === 'stay'
    ? { ...f, minDate: edition?.event_start || '', maxDate: edition?.event_end || edition?.event_start || '' }
    : f));
  // Lektor na otočku (#277): dny akce, nabídka jídel s cenami a orientační cena noci z Ceníku.
  const stayOffer = { ...getLecturerStayOffer(editionFormId), days: eventDays(edition?.event_start, edition?.event_end) };
  res.json({ ok: true, isOpen: schema.isOpen !== false, fields, stayOffer });
});

lecturerRouter.post('/api/lecturer-portal/lookup', ...jsonObject({ limit: '16kb' }), async (req, res) => {
  const body = req.body ?? {};
  if (body.website) return res.json({ ok: true, exists: false });
  if (isLookupLimited(req.ip)) return res.status(429).json({ error: RATE_LIMIT_MSG });

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Zadejte platný e-mail.' });
  const editionFormId = getCurrentEditionFormId();
  const account = findLecturerAccountByEmail(email, { formId: editionFormId });
  if (!account) return res.json({ ok: true, exists: false });

  try {
    const issued = issueLecturerLookupToken(account.id, { actor: `Lektor (${account.email})` });
    const session = findLecturerSessionByToken(issued.token);
    const lang = body.lang === 'en' || body.lang === 'cs' ? body.lang : (session?.lecturer?.data?.lang === 'en' ? 'en' : 'cs');
    const editUrl = buildLecturerEditUrl({ token: issued.token, lang });
    try {
      await sendLecturerMagicLinkEmail({ email: account.email, lang, lecturerName: session?.lecturer?.data?.name || '', editUrl, eventName: editionEventName(editionFormId) });
    } catch {
      deleteLecturerLookupToken(issued.id);
      res.locals.serviceLogged = true;
      return res.status(500).json({ error: 'Nepodařilo se odeslat e-mail s odkazem pro úpravu.' });
    }
    return res.json({ ok: true, exists: true, sent: true });
  } catch (err) {
    return handleError(res, err);
  }
});

lecturerRouter.get('/api/lecturer-portal/session', (req, res) => {
  const session = findLecturerSessionByToken(readToken(req));
  if (!session) return res.status(401).json({ error: 'Neplatný nebo chybějící přístupový odkaz.' });
  if (session.account.formId !== getCurrentEditionFormId()) return res.status(410).json(PAST_EDITION_BODY);
  return res.json({ ok: true, ...sessionPayload(session) });
});

lecturerRouter.post('/api/lecturer-portal/session/activate', ...jsonObject({ limit: '16kb' }), (req, res) => {
  const token = readToken(req, { fromBody: true });
  const session = findLecturerSessionByToken(token);
  if (!session) return res.status(401).json({ error: 'Neplatný nebo chybějící přístupový odkaz.' });
  if (session.account.formId !== getCurrentEditionFormId()) return res.status(410).json(PAST_EDITION_BODY);
  if (!promoteLecturerLookupToken(token, { actor: `Lektor (${session.account.email})`, expectedFormId: session.account.formId })) {
    return res.status(401).json({ error: 'Neplatný nebo chybějící přístupový odkaz.' });
  }
  return res.json({ ok: true, ...sessionPayload(session) });
});

lecturerRouter.post('/api/lecturer-portal/submit', ...jsonObject({ limit: '100kb' }), async (req, res) => {
  const body = req.body ?? {};
  if (body.website) return res.json({ ok: true, id: 0 });
  if (isSubmitLimited(req.ip)) return res.status(429).json({ error: RATE_LIMIT_MSG });

  try {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || !EMAIL_RE.test(email)) throw new CatalogError('Zadejte platný e-mail.', 400);
    if (!Array.isArray(body.workshops) || body.workshops.length < 1) throw new CatalogError('Přidejte alespoň jeden workshop.', 400);

    const editionFormId = getCurrentEditionFormId();
    const schemaClean = applyPortalSchema({ lecturer: body.lecturer, workshops: body.workshops, formId: editionFormId, lang: body.lang });
    const claims = readClaimContext(body);
    const validLecturer = validateLecturerPayload(schemaClean.lecturer, null, claims);
    if (!validLecturer.lang && (body.lang === 'cs' || body.lang === 'en')) validLecturer.lang = body.lang;
    const validWorkshops = schemaClean.workshops.map((ws, i) => validateWorkshopItem(ws, null, claims, i));

    const sharedIds = readSharedAttachmentIds(body);
    const created = tx(() => {
      const result = createLecturerSubmission({ email, formId: editionFormId, lecturer: validLecturer, workshops: validWorkshops, actor: `Lektor (${email})` });
      if (sharedIds) setWorkshopAttachmentsShared({ workshopRowIds: result.workshops.map((w) => w.id), sharedIds, actor: `Lektor (${email})` });
      return result;
    });
    syncCatalogState(editionFormId);

    const lang = created.lecturer?.data?.lang === 'en' ? 'en' : 'cs';
    const editUrl = buildLecturerEditUrl({ token: created.token, lang });
    const session = findLecturerSessionByToken(created.token);
    res.json({
      ok: true, token: created.token, editUrl, emailSent: true,
      ...(session ? sessionPayload(session) : { email: created.account.email, lecturer: created.lecturer, workshops: created.workshops, attachments: [] }),
    });
    sendInBackground(() => sendLecturerConfirmationEmail({ email: created.account.email, lang, lecturer: created.lecturer, workshops: created.workshops, editUrl, eventName: editionEventName(editionFormId), formId: editionFormId }));
  } catch (err) {
    return handleError(res, err);
  }
});

lecturerRouter.put('/api/lecturer-portal/session', ...jsonObject({ limit: '100kb' }), async (req, res) => {
  const token = readToken(req, { fromBody: true });
  const session = findLecturerSessionByToken(token);
  if (!session) return res.status(401).json({ error: 'Neplatný nebo chybějící přístupový odkaz.' });
  if (session.account.formId !== getCurrentEditionFormId()) return res.status(410).json(PAST_EDITION_BODY);

  const body = req.body ?? {};
  try {
    if (body.workshops !== undefined && !Array.isArray(body.workshops)) {
      throw new CatalogError('Neplatný formát seznamu workshopů.', 400);
    }
    const sentWorkshopIds = (body.workshops || []).filter((item) => item?.id).map((item) => Number(item.id));
    if (new Set(sentWorkshopIds).size !== sentWorkshopIds.length) {
      throw new CatalogError('Stejný workshop je v požadavku víckrát.', 400);
    }
    const hasLecturer = body.lecturer !== undefined && body.lecturer !== null;
    const schemaClean = applyPortalSchema({
      lecturer: hasLecturer ? body.lecturer : null,
      workshops: body.workshops || [],
      isUpdate: true,
      formId: session.account.formId,
      lang: body.lang,
      existingLecturer: session.lecturer?.data,
    });
    const claims = readClaimContext(body);
    const validLecturer = hasLecturer
      ? validateLecturerPayload(schemaClean.lecturer, session.account.lecturerRowId, claims)
      : null;
    const ownWorkshopIds = new Set(session.workshops.map((w) => w.id));
    const validWorkshops = schemaClean.workshops.map((item, i) => {
      const wsId = item && typeof item === 'object' && item.id ? Number(item.id) : null;
      return validateWorkshopItem(item, wsId && ownWorkshopIds.has(wsId) ? wsId : null, claims, i);
    });

    tx(() => {
      const actor = `Lektor (${session.account.email})`;
      promoteLecturerLookupToken(token, { actor, expectedFormId: session.account.formId });
      const prevLecAtts = validLecturer
        ? listCatalogAttachmentsByOwner({ ownerSlug: 'lecturers', ownerRowId: session.account.lecturerRowId })
        : [];
      const prevWsAtts = new Map();
      for (const item of validWorkshops) {
        const wsId = item.id ? Number(item.id) : null;
        if (wsId && ownWorkshopIds.has(wsId)) {
          prevWsAtts.set(wsId, listCatalogAttachmentsByOwner({ ownerSlug: 'workshops', ownerRowId: wsId }));
        }
      }

      const updated = updateLecturerSubmission({
        formId: session.account.formId,
        lecturerRowId: session.account.lecturerRowId,
        lecturer: validLecturer,
        workshops: validWorkshops,
        actor,
        updateWorkshopRow: updateRowWithCascade,
      });

      if (validLecturer) {
        const keepPhotoId = Number(updated.lecturer?.data?.photo_attachment_id) || null;
        const unused = prevLecAtts.filter((att) => att.id !== keepPhotoId).map((att) => att.id);
        releaseCatalogAttachments({ ownerRowIds: [updated.lecturer.id], attachmentIds: unused, actor });
      }
      for (const ws of updated.workshops) {
        const prevList = prevWsAtts.get(ws.id);
        if (!prevList) continue;
        const keepIds = parseIdSet(ws.data?.attachment_ids);
        const unused = prevList.filter((att) => !keepIds.has(att.id)).map((att) => att.id);
        releaseCatalogAttachments({ ownerRowIds: [ws.id], attachmentIds: unused, actor });
      }
      const sharedIds = readSharedAttachmentIds(body);
      if (sharedIds) {
        setWorkshopAttachmentsShared({ workshopRowIds: updated.workshops.map((w) => w.id), sharedIds, actor });
      }
    });

    syncCatalogState(session.account.formId);
    const fresh = findLecturerSessionByToken(token);
    const lang = (fresh?.lecturer?.data?.lang || body.lang) === 'en' ? 'en' : 'cs';
    // Saving is never blocked; only the confirmation e-mail is rate-limited (protects the forms relay quota).
    const emailSent = !isUpdateEmailLimited(req.ip);
    res.json({ ok: true, emailSent, ...sessionPayload(fresh) });
    if (emailSent) {
      sendInBackground(() => sendLecturerConfirmationEmail({
        email: session.account.email, lang, lecturer: fresh?.lecturer, workshops: fresh?.workshops,
        editUrl: buildLecturerEditUrl({ token, lang }), eventName: editionEventName(session.account.formId), formId: session.account.formId, isUpdate: true,
      }));
    }
  } catch (err) {
    return handleError(res, err);
  }
});

lecturerRouter.post('/api/lecturer-portal/attachments', ...jsonObject({ limit: '4mb' }), (req, res) => {
  const body = req.body ?? {};
  if (body.website) return res.json({ ok: true, attachment: null });
  if (isAttachmentLimited(req.ip)) return res.status(429).json({ error: RATE_LIMIT_MSG });

  const ownerSlug = typeof body.ownerSlug === 'string' ? body.ownerSlug.trim() : '';
  if (ownerSlug !== 'lecturers' && ownerSlug !== 'workshops') return res.status(400).json({ error: 'Neplatný cíl přílohy.' });
  const filename = typeof body.filename === 'string' ? body.filename.trim() : '';
  if (!filename) return res.status(400).json({ error: 'Chybí název souboru přílohy.' });

  const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
  const allowedMimes = ownerSlug === 'lecturers' ? LECTURER_PHOTO_MIMES : WORKSHOP_UPLOAD_MIMES;
  const mimeError = ownerSlug === 'lecturers' ? 'Fotka lektora musí být obrázek (WEBP, JPEG nebo PNG).' : 'Přílohy workshopu musí být ve formátu PDF.';
  if (!allowedMimes.has(mimeType)) return res.status(400).json({ error: mimeError });

  let rawBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
  const prefixMatch = /^data:[^;,]+(?:;[^;,]+)*;base64,(.*)$/is.exec(rawBase64);
  if (prefixMatch) rawBase64 = prefixMatch[1].trim();
  const cleanBase64 = rawBase64.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64)) {
    return res.status(400).json({ error: 'Neplatný Base64 obsah přílohy.' });
  }
  const decoded = Buffer.from(cleanBase64, 'base64');
  if (decoded.byteLength <= 0 || decoded.byteLength > MAX_ATTACHMENT_BYTES) {
    return res.status(400).json({ error: 'Příloha může mít velikost nejvýš 2 MB.' });
  }

  let ownerRowId = null;
  let attachSession = null;
  let attachToken = '';
  if (body.ownerRowId !== undefined && body.ownerRowId !== null && body.ownerRowId !== '') {
    attachToken = readToken(req, { fromBody: true });
    attachSession = findLecturerSessionByToken(attachToken);
    if (!attachSession) return res.status(401).json({ error: 'Neplatný nebo chybějící přístupový odkaz.' });
    if (attachSession.account.formId !== getCurrentEditionFormId()) return res.status(410).json(PAST_EDITION_BODY);
    const numRowId = Number(body.ownerRowId);
    if (!Number.isInteger(numRowId) || numRowId <= 0) return res.status(400).json({ error: 'Neplatné ID cílového záznamu.' });
    const ownsTarget = ownerSlug === 'lecturers'
      ? numRowId === attachSession.account.lecturerRowId
      : attachSession.workshops.some((w) => w.id === numRowId);
    if (!ownsTarget) return res.status(403).json({ error: 'Nemáte oprávnění nahrát přílohu k tomuto záznamu.' });
    const maxCount = ownerSlug === 'lecturers' ? 1 : 5;
    if (listCatalogAttachmentsByOwner({ ownerSlug, ownerRowId: numRowId }).length >= maxCount) {
      return res.status(400).json({ error: ownerSlug === 'lecturers' ? 'Lektor může mít nejvýš 1 fotku.' : 'Workshop může mít nejvýš 5 příloh.' });
    }
    ownerRowId = numRowId;
  }
  if (!matchesAttachmentMime(decoded, mimeType)) return res.status(400).json({ error: mimeError });

  try {
    const attachment = tx(() => {
      const created = createCatalogAttachment({ ownerSlug, ownerRowId, filename, mimeType, dataBase64: cleanBase64 });
      if (ownerRowId !== null && attachSession) {
        promoteLecturerLookupToken(attachToken, { actor: `Lektor (${attachSession.account.email})`, expectedFormId: attachSession.account.formId });
      }
      return created;
    });
    return res.json({ ok: true, attachment, ...(ownerRowId === null ? { claimToken: signAttachmentClaim(attachment) } : {}) });
  } catch (err) {
    return handleError(res, err);
  }
});

// Veřejně jen uložené fotky (veřejný program, kiosk); PDF lektorů a nepřipojené fotky jsou interní → stejná 404 jako neexistující.
lecturerRouter.get('/api/public/catalog-attachments/:id', (req, res) => {
  const att = findCatalogAttachmentById(req.params.id);
  if (!att || att.ownerRowId === null || !isPublicAttachmentMime(att.mimeType)) return res.status(404).json({ error: 'Příloha nebyla nalezena.' });

  const buf = Buffer.from(att.dataBase64, 'base64');
  res.setHeader('Content-Type', att.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(buf.byteLength));
  res.setHeader('Content-Disposition', attachmentContentDisposition(att.filename, 'inline'));
  return res.send(buf);
});
