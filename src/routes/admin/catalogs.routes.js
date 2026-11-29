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
  listCatalogs, getCatalogDetail, createCatalog, updateCatalog, deleteCatalog,
  createColumn, updateColumn, deleteColumn,
} from '../../db/repos/catalogs.repo.js';
import {
  createRow, setRowArchived, deleteRow, getRowUsage,
} from '../../db/repos/catalog-rows.repo.js';
import {
  previewMigration, applyMigration, revertMigration, updateRowWithCascade,
} from '../../services/catalog-migration.service.js';
import { requestSync } from '../../sheets.js';
import {
  isCatalogsLive, setCatalogsLive, refreshCatalogOptions, getCatalogOccupancy, getProgramRowImpact, getProgramSchedule,
} from '../../services/catalog-options.service.js';
import { listLecturerEmailsByRowIds } from '../../db/repos/lecturer-portal.repo.js';
import { broadcastAllPublicCardsUpdate } from '../../services/kiosk-events.service.js';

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

/** Zápis do číselníku: po úspěchu přepočítá možnosti formuláře (resolver). */
function respondWrite(res, action) {
  return respond(res, () => {
    const result = action();
    refreshCatalogOptions();
    broadcastAllPublicCardsUpdate();
    return result;
  });
}

catalogsRouter.get('/', (req, res) => respond(res, () => listCatalogs()));

catalogsRouter.get('/live', (req, res) => res.json({ enabled: isCatalogsLive() }));

catalogsRouter.put('/live', requireSuperadmin, (req, res) => {
  const enabled = setCatalogsLive(req.body?.enabled === true, actorOf(req.user)).live;
  broadcastAllPublicCardsUpdate();
  res.json({ enabled });
});

// Migrace hodnot (PR4): náhled smí canCatalogs, provedení a vrácení jen superadmin,
// protože zapínají / vypínají catalogs_live. Musí být před /:catalogId.
catalogsRouter.get('/migration', canWrite, (req, res) => respond(res, () => previewMigration()));

catalogsRouter.post('/migration/apply', requireSuperadmin, (req, res) => respondWrite(res, () => {
  const result = applyMigration(req.body?.choices || {}, actorOf(req.user));
  requestSync();
  return result;
}));

catalogsRouter.post('/migration/revert', requireSuperadmin, (req, res) => respondWrite(res, () => {
  const result = revertMigration(actorOf(req.user));
  requestSync();
  return result;
}));

// Rozpis místností & přípravy (issue #146): smí každý aktivní admin, jen programová data
// a počty bez kontaktů a účastníků (ADR-003). Musí být před /:catalogId.
catalogsRouter.get('/program-schedule', (req, res) => respond(res, () => getProgramSchedule(Number(req.query.formId) || 1)));

/** Obohatí detail číselníku `lecturers` o e-maily pouze pro oprávněné role (ADR-003). */
function enrichCatalogDetail(detail, perms) {
  if (!detail || detail.slug !== 'lecturers' || (!perms?.canCatalogs && !perms?.superadmin)) {
    return detail;
  }
  const emailMap = listLecturerEmailsByRowIds(detail.rows.map((r) => r.id));
  return {
    ...detail,
    rows: detail.rows.map((r) => ({ ...r, email: emailMap.get(r.id) || null })),
  };
}

catalogsRouter.get('/:catalogId', (req, res) => respond(res, () => enrichCatalogDetail(getCatalogDetail(req.params.catalogId), req.perms)));

catalogsRouter.get('/:catalogId/occupancy', (req, res) => respond(res, () => {
  const catalog = getCatalogDetail(req.params.catalogId);
  const formId = Number(req.query.formId) || 1;
  return { formId, counts: getCatalogOccupancy(catalog.slug, formId) };
}));

catalogsRouter.post('/', canWrite, (req, res) => respondWrite(res, () => createCatalog(req.body, actorOf(req.user))));

catalogsRouter.patch('/:catalogId', canWrite, (req, res) => respondWrite(res, () => updateCatalog(req.params.catalogId, req.body, actorOf(req.user))));

catalogsRouter.delete('/:catalogId', canWrite, (req, res) => respondWrite(res, () => deleteCatalog(req.params.catalogId, actorOf(req.user))));

catalogsRouter.post('/:catalogId/columns', canWrite, (req, res) => respondWrite(res, () => createColumn(req.params.catalogId, req.body, actorOf(req.user))));

catalogsRouter.patch('/:catalogId/columns/:columnId', canWrite, (req, res) => respondWrite(res, () => (
  updateColumn(req.params.catalogId, req.params.columnId, req.body, actorOf(req.user))
)));

catalogsRouter.delete('/:catalogId/columns/:columnId', canWrite, (req, res) => respondWrite(res, () => (
  deleteColumn(req.params.catalogId, req.params.columnId, actorOf(req.user))
)));

catalogsRouter.post('/:catalogId/rows', canWrite, (req, res) => respondWrite(res, () => createRow(req.params.catalogId, req.body?.data ?? req.body, actorOf(req.user))));

catalogsRouter.patch('/:catalogId/rows/:rowId', canWrite, (req, res) => respondWrite(res, () => {
  const row = updateRowWithCascade(req.params.catalogId, req.params.rowId, req.body?.data ?? req.body, actorOf(req.user));
  if (row.cascade) requestSync();
  return row;
}));

catalogsRouter.post('/:catalogId/rows/:rowId/archive', canWrite, (req, res) => respondWrite(res, () => (
  setRowArchived(req.params.catalogId, req.params.rowId, req.body?.archived !== false, actorOf(req.user))
)));

catalogsRouter.delete('/:catalogId/rows/:rowId', canWrite, (req, res) => respondWrite(res, () => (
  deleteRow(req.params.catalogId, req.params.rowId, actorOf(req.user))
)));

// Hlídač dopadu zrušení workshopu (issue #145): jen počty po blocích, bez PII (ADR-003).
catalogsRouter.get('/:catalogId/rows/:rowId/impact', canWrite, (req, res) => respond(res, () => {
  const catalog = getCatalogDetail(req.params.catalogId);
  return getProgramRowImpact(catalog.slug, req.params.rowId, Number(req.query.formId) || 1);
}));

catalogsRouter.get('/:catalogId/rows/:rowId/usage', (req, res) => respond(res, () => getRowUsage(req.params.catalogId, req.params.rowId)));
