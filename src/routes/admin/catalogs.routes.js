// =============================================================================
//  Layer 3 Router: /api/admin/catalogs – relační číselníky (epic #102).
//  Čtení smí každý aktivní admin (číselníky neobsahují osobní údaje),
//  zápisy jen s oprávněním canCatalogs (superadmin vždy).
// =============================================================================

import express from 'express';
import { actorOf } from '../../auth.js';
import { requirePermission } from './middleware.js';
import { CatalogError } from '../../domain/catalog-values.js';
import {
  listCatalogs, getCatalogDetail, createCatalog, updateCatalog, deleteCatalog,
  createColumn, updateColumn, deleteColumn,
} from '../../db/repos/catalogs.repo.js';
import {
  createRow, updateRow, setRowArchived, deleteRow, getRowUsage,
} from '../../db/repos/catalog-rows.repo.js';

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

catalogsRouter.get('/', (req, res) => respond(res, () => listCatalogs()));

catalogsRouter.get('/:catalogId', (req, res) => respond(res, () => getCatalogDetail(req.params.catalogId)));

catalogsRouter.post('/', canWrite, (req, res) => respond(res, () => createCatalog(req.body, actorOf(req.user))));

catalogsRouter.patch('/:catalogId', canWrite, (req, res) => respond(res, () => updateCatalog(req.params.catalogId, req.body, actorOf(req.user))));

catalogsRouter.delete('/:catalogId', canWrite, (req, res) => respond(res, () => deleteCatalog(req.params.catalogId, actorOf(req.user))));

catalogsRouter.post('/:catalogId/columns', canWrite, (req, res) => respond(res, () => createColumn(req.params.catalogId, req.body, actorOf(req.user))));

catalogsRouter.patch('/:catalogId/columns/:columnId', canWrite, (req, res) => respond(res, () => (
  updateColumn(req.params.catalogId, req.params.columnId, req.body, actorOf(req.user))
)));

catalogsRouter.delete('/:catalogId/columns/:columnId', canWrite, (req, res) => respond(res, () => (
  deleteColumn(req.params.catalogId, req.params.columnId, actorOf(req.user))
)));

catalogsRouter.post('/:catalogId/rows', canWrite, (req, res) => respond(res, () => createRow(req.params.catalogId, req.body?.data ?? req.body, actorOf(req.user))));

catalogsRouter.patch('/:catalogId/rows/:rowId', canWrite, (req, res) => respond(res, () => (
  updateRow(req.params.catalogId, req.params.rowId, req.body?.data ?? req.body, actorOf(req.user))
)));

catalogsRouter.post('/:catalogId/rows/:rowId/archive', canWrite, (req, res) => respond(res, () => (
  setRowArchived(req.params.catalogId, req.params.rowId, req.body?.archived !== false, actorOf(req.user))
)));

catalogsRouter.delete('/:catalogId/rows/:rowId', canWrite, (req, res) => respond(res, () => (
  deleteRow(req.params.catalogId, req.params.rowId, actorOf(req.user))
)));

catalogsRouter.get('/:catalogId/rows/:rowId/usage', (req, res) => respond(res, () => getRowUsage(req.params.catalogId, req.params.rowId)));
