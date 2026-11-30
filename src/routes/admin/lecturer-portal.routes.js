// =============================================================================
//  Layer 3 Router: /api/admin/lecturer-portal – správa schématu lektorského
//  portálu (issue #171). Jen s právem spravovat formuláře (canManageStudio).
// =============================================================================

import express from 'express';
import { actorOf } from '../../auth.js';
import { requirePermission } from './middleware.js';
import { CatalogError } from '../../domain/catalog-values.js';
import { findLecturerPortalSchema, updateLecturerPortalSchema } from '../../db/repos/lecturer-portal-schema.repo.js';
import { refreshCatalogOptions } from '../../services/catalog-options.service.js';
import { broadcastAllPublicCardsUpdate } from '../../services/kiosk-events.service.js';

export const lecturerPortalAdminRouter = express.Router();

lecturerPortalAdminRouter.use(requirePermission('canManageStudio', 'Nemáte oprávnění spravovat formuláře.'));

lecturerPortalAdminRouter.get('/schema', (req, res) => res.json(findLecturerPortalSchema()));

lecturerPortalAdminRouter.put('/schema', (req, res) => {
  try {
    const { schema, columnChanges } = updateLecturerPortalSchema(req.body, { actor: actorOf(req.user) });
    if (columnChanges.length) {
      // Nový sloupec / změněné možnosti číselníku → přepočet možností formulářů jako u okna Číselníky
      refreshCatalogOptions();
      broadcastAllPublicCardsUpdate();
    }
    return res.json({ ok: true, ...schema });
  } catch (err) {
    if (err instanceof CatalogError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});
