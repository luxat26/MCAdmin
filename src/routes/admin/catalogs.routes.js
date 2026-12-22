// =============================================================================
//  Layer 3 Router: /api/admin/catalogs – relační číselníky (epic #102).
//  Čtení smí každý aktivní admin (číselníky neobsahují osobní údaje),
//  zápisy jen s oprávněním canCatalogs (superadmin vždy).
// =============================================================================

import express from 'express';
import { actorOf } from '../../auth.js';
import { requirePermission, requireSuperadmin } from './middleware.js';
import { CatalogError } from '../../domain/catalog-values.js';
import {
  listCatalogs, isCatalogId, requireCatalog, getCatalogDetail, createCatalog, updateCatalog, deleteCatalog,
  createColumn, updateColumn, deleteColumn,
} from '../../db/repos/catalogs.repo.js';
import { findFormById as getForm, getCurrentEditionFormId } from '../../db/repos/forms.repo.js';
import {
  createRow, setRowArchived, getRowUsage,
} from '../../db/repos/catalog-rows.repo.js';
import { updateRowWithCascade } from '../../services/catalog-migration.service.js';
import { deleteCatalogRowWithLecturerWorkshops, getLecturerDeletePlan } from '../../services/lecturer-delete.service.js';
import { saveWorkshopDetail } from '../../services/workshop-detail.service.js';
import { getWorkshopPlanData, saveWorkshopPlan } from '../../services/workshop-plan.service.js';
import { requestSync } from '../../sheets.js';
import {
  isCatalogsLive, setCatalogsLive, invalidateCatalogState, getCatalogOccupancy, getProgramRowImpact, getProgramSchedule,
  getProgramRoster,
} from '../../services/catalog-options.service.js';
import { listLecturerEmailsByRowIds, findCatalogAttachmentById, listCatalogAttachmentsByCatalog } from '../../db/repos/lecturer-portal.repo.js';
import { attachmentContentDisposition } from '../../domain/attachment-files.js';
import { findLecturerPortalSchema } from '../../db/repos/lecturer-portal-schema.repo.js';
import { eventDays } from '../../domain/edition-days.js';
import { broadcastAllPublicCardsUpdate } from '../../services/kiosk-events.service.js';
import { getLecturerReminderPreview, sendLecturerReminders } from '../../services/lecturer-reminder.service.js';

export const catalogsRouter = express.Router();

const canWrite = requirePermission('canCatalogs', 'Nemáte oprávnění upravovat číselníky.');

/** Spustí akci repa a přeloží CatalogError na odpověď se správným stavem. */
function respond(res, action) {
  try {
    return res.json(action());
  } catch (err) {
    if (err instanceof CatalogError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}

/** Zápis do číselníku: po úspěchu zneplatní cache možností formuláře (resolver). */
function respondWrite(res, action) {
  return respond(res, () => {
    const result = action();
    invalidateCatalogState(result?.formId ?? null);
    broadcastAllPublicCardsUpdate();
    requestSync(); // list Workshopy v Google Sheets ročníku (#230)
    return result;
  });
}

/**
 * Ročník uvedený v adrese nebo v těle požadavku; null = neuvedený (chybí nebo je prázdný).
 * Neplatný nebo rozporný formId se odmítne, nikdy se nenahradí aktuálním ročníkem.
 */
function explicitFormId(req) {
  const given = [req.query.formId, req.body?.formId].filter((v) => v !== undefined && v !== null && v !== '');
  const ids = given.map((v) => (typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN));
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) throw new CatalogError('Chybí platné formId.', 400);
  if (new Set(ids).size > 1) throw new CatalogError('Požadavek uvádí dva různé ročníky (formId).', 400);
  if (ids.length && !getForm(ids[0])) throw new CatalogError('Formulář nenalezen.', 404);
  return ids[0] ?? null;
}

function requireValidForm(req, res) {
  try {
    const formId = explicitFormId(req);
    if (!formId) throw new CatalogError('Chybí platné formId.', 400);
    return formId;
  } catch (err) {
    if (!(err instanceof CatalogError)) throw err;
    res.status(err.status).json({ error: err.message });
    return null;
  }
}

const formIdOrEdition = (req) => explicitFormId(req) ?? getCurrentEditionFormId();

/** Ročník, ve kterém se hledá `:catalogId`. Bez formId platí ID napříč ročníky a slug v aktuálním. */
const catalogFormId = (req) => explicitFormId(req) ?? (isCatalogId(req.params.catalogId) ? undefined : getCurrentEditionFormId());

catalogsRouter.get('/', (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  return respond(res, () => listCatalogs(formId));
});

catalogsRouter.get('/live', (req, res) => res.json({ enabled: isCatalogsLive() }));

catalogsRouter.put('/live', requireSuperadmin, (req, res) => {
  const enabled = setCatalogsLive(req.body?.enabled === true, actorOf(req.user)).live;
  broadcastAllPublicCardsUpdate();
  res.json({ enabled });
});

// Tiskárna (#335): rozpis místností i jmenný rozpis jen s právem Tisk. Musí být před /:catalogId.
const canPrint = requirePermission('canPrint', 'Nemáte oprávnění k Tiskárně.');

// Rozpis místností & přípravy (issue #146): jen programová data a počty bez kontaktů
// a účastníků (ADR-003).
catalogsRouter.get('/program-schedule', canPrint, (req, res) => respond(res, () => getProgramSchedule(formIdOrEdition(req))));

// Rozvrh workshopů (issue #317): mapa „kdy kdo může“ smí každý aktivní admin (jen programová data
// a počty přihlášek, ADR-003), koncept uloží jen canCatalogs v jedné tx(). Musí být před /:catalogId.
catalogsRouter.get('/workshop-plan', (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  return respond(res, () => getWorkshopPlanData(formId));
});

catalogsRouter.post('/workshop-plan', canWrite, (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  return respondWrite(res, () => saveWorkshopPlan(formId, req.body, actorOf(req.user)));
});

// Jmenný rozpis workshopů: osobní údaje → jen s modulem Administrativa a právem vidět jméno
// a příjmení, bloky jen z viditelných sloupců (ADR-003). Musí být před /:catalogId.
const canSeeParticipants = requirePermission('accessAdmin', 'Nemáte oprávnění k modulu Administrativa.');
catalogsRouter.get('/program-roster', canPrint, canSeeParticipants, (req, res) => {
  const cols = req.perms?.columns || [];
  if (!cols.includes('first_name') || !cols.includes('last_name')) {
    return res.status(403).json({ error: 'Jmenný rozpis vyžaduje právo vidět jméno a příjmení účastníků.' });
  }
  return respond(res, () => getProgramRoster(formIdOrEdition(req), cols));
});

// Možnosti výběrů v editoru lektorů a workshopů (dny akce, preferované časy z portálu).
// Jen programová data bez osobních údajů. Musí být před /:catalogId.
catalogsRouter.get('/picker-options', (req, res) => respond(res, () => {
  const formId = formIdOrEdition(req);
  const form = getForm(formId);
  if (!form) throw new CatalogError('Formulář nenalezen.', 404);
  const slots = findLecturerPortalSchema(formId).fields.find((f) => f.entity === 'workshop' && f.key === 'preferred_slots');
  return {
    minDate: form.event_start || '',
    maxDate: form.event_end || form.event_start || '',
    days: eventDays(form.event_start, form.event_end),
    slotOptions: (slots?.options || []).map((o) => ({ value: o.value, label: o.label?.cs || o.value, labelEn: o.label?.en || '' })),
  };
}));

// Upomínka k registraci pro lektory „Celý MC“ (issue #280): e-maily lektorů vidí jen canCatalogs,
// odeslání vyžaduje i canEmail (ADR-003). Musí být před /:catalogId.
const canEmail = requirePermission('canEmail', 'Nemáte oprávnění k odesílání e-mailů.');
catalogsRouter.get('/lecturer-reminder', canWrite, canEmail, (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  return respond(res, () => getLecturerReminderPreview(formId));
});

catalogsRouter.post('/lecturer-reminder', canWrite, canEmail, async (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  try {
    res.json(await sendLecturerReminders(formId, { actor: actorOf(req.user) }));
  } catch (err) {
    res.status(Number(err?.status) || 500).json({ error: err.message });
  }
});

// Stažení přílohy lektora (PDF k workshopu) pod původním názvem: jen canCatalogs, protože
// PDF bývají interní (podrobný program pro tým). Musí být před /:catalogId.
catalogsRouter.get('/attachments/:attachmentId', canWrite, (req, res) => {
  const att = findCatalogAttachmentById(req.params.attachmentId);
  if (!att) return res.status(404).json({ error: 'Příloha nebyla nalezena.' });
  const buf = Buffer.from(att.dataBase64, 'base64');
  res.setHeader('Content-Type', att.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(buf.byteLength));
  res.setHeader('Content-Disposition', attachmentContentDisposition(att.filename, 'attachment'));
  return res.send(buf);
});

/** Obohatí detail číselníku `lecturers` o e-maily a `workshops` o názvy příloh, jen pro canCatalogs (ADR-003). */
function enrichCatalogDetail(detail, perms) {
  if (!detail || (!perms?.canCatalogs && !perms?.superadmin)) return detail;
  if (detail.slug === 'workshops') {
    return { ...detail, attachments: listCatalogAttachmentsByCatalog({ ownerSlug: 'workshops', catalogId: detail.id }) };
  }
  if (detail.slug !== 'lecturers') return detail;
  const emailMap = listLecturerEmailsByRowIds(detail.rows.map((r) => r.id));
  return {
    ...detail,
    rows: detail.rows.map((r) => ({ ...r, email: emailMap.get(r.id) || null })),
  };
}

catalogsRouter.get('/:catalogId', (req, res) => respond(res, () => enrichCatalogDetail(getCatalogDetail(req.params.catalogId, { formId: catalogFormId(req) }), req.perms)));

catalogsRouter.get('/:catalogId/occupancy', (req, res) => respond(res, () => {
  const formId = formIdOrEdition(req);
  const catalog = requireCatalog(req.params.catalogId, { formId: catalogFormId(req) });
  return { formId, counts: getCatalogOccupancy(catalog.slug, formId) };
}));

catalogsRouter.post('/', canWrite, (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  return respondWrite(res, () => createCatalog(req.body, actorOf(req.user), { formId }));
});

// Detail workshopu (ticket #21): workshop, lektoři, místnost a termín v jedné tx().
catalogsRouter.post('/workshop-detail', canWrite, (req, res) => {
  const formId = requireValidForm(req, res);
  if (!formId) return;
  return respondWrite(res, () => {
    const result = saveWorkshopDetail(formId, req.body, actorOf(req.user));
    if (result.cascade.length) requestSync();
    return result;
  });
});

catalogsRouter.patch('/:catalogId', canWrite, (req, res) => respondWrite(res, () => updateCatalog(req.params.catalogId, req.body, actorOf(req.user), { formId: catalogFormId(req) })));

catalogsRouter.delete('/:catalogId', canWrite, (req, res) => respondWrite(res, () => deleteCatalog(req.params.catalogId, actorOf(req.user), { formId: catalogFormId(req) })));

catalogsRouter.post('/:catalogId/columns', canWrite, (req, res) => respondWrite(res, () => createColumn(req.params.catalogId, req.body, actorOf(req.user), { formId: catalogFormId(req) })));

catalogsRouter.patch('/:catalogId/columns/:columnId', canWrite, (req, res) => respondWrite(res, () => (
  updateColumn(req.params.catalogId, req.params.columnId, req.body, actorOf(req.user), { formId: catalogFormId(req) })
)));

catalogsRouter.delete('/:catalogId/columns/:columnId', canWrite, (req, res) => respondWrite(res, () => (
  deleteColumn(req.params.catalogId, req.params.columnId, actorOf(req.user), { formId: catalogFormId(req) })
)));

catalogsRouter.post('/:catalogId/rows', canWrite, (req, res) => respondWrite(res, () => createRow(req.params.catalogId, req.body?.data ?? req.body, actorOf(req.user), { formId: catalogFormId(req) })));

catalogsRouter.patch('/:catalogId/rows/:rowId', canWrite, (req, res) => respondWrite(res, () => {
  const row = updateRowWithCascade(req.params.catalogId, req.params.rowId, req.body?.data ?? req.body, actorOf(req.user), { formId: catalogFormId(req) });
  if (row.cascade) requestSync();
  return row;
}));

catalogsRouter.post('/:catalogId/rows/:rowId/archive', canWrite, (req, res) => respondWrite(res, () => (
  setRowArchived(req.params.catalogId, req.params.rowId, req.body?.archived !== false, actorOf(req.user), { formId: catalogFormId(req) })
)));

catalogsRouter.delete('/:catalogId/rows/:rowId', canWrite, (req, res) => respondWrite(res, () => (
  deleteCatalogRowWithLecturerWorkshops(req.params.catalogId, req.params.rowId, actorOf(req.user), { formId: catalogFormId(req) })
)));

// Hlídač dopadu zrušení workshopu (issue #145): jen počty po blocích, bez PII (ADR-003).
catalogsRouter.get('/:catalogId/rows/:rowId/impact', canWrite, (req, res) => respond(res, () => {
  const formId = formIdOrEdition(req);
  const catalog = getCatalogDetail(req.params.catalogId, { formId: catalogFormId(req) });
  if (!catalog.rows.some((r) => r.id === Number(req.params.rowId))) throw new CatalogError('Záznam nebyl nalezen.', 404);
  // Lektoři (#327): které workshopy se smažou s lektorem a které blokují přihlášky.
  if (catalog.slug === 'lecturers') return getLecturerDeletePlan(catalog.id, req.params.rowId);
  return getProgramRowImpact(catalog.slug, req.params.rowId, formId);
}));

catalogsRouter.get('/:catalogId/rows/:rowId/usage', (req, res) => respond(res, () => getRowUsage(req.params.catalogId, req.params.rowId, { formId: catalogFormId(req) })));
