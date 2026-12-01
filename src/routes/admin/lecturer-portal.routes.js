// =============================================================================
//  Layer 3 Router: /api/admin/lecturer-portal – správa schématu lektorského
//  portálu (issue #171). Jen s právem spravovat formuláře (canManageStudio).
// =============================================================================

import express from 'express';
import { actorOf } from '../../auth.js';
import { requirePermission } from './middleware.js';
import { CatalogError } from '../../domain/catalog-values.js';
import { findLecturerPortalSchema, setLecturerPortalOpen, updateLecturerPortalSchema } from '../../db/repos/lecturer-portal-schema.repo.js';
import { getCurrentEditionFormId } from '../../db/repos/forms.repo.js';
import { refreshCatalogOptions } from '../../services/catalog-options.service.js';
import { broadcastAllPublicCardsUpdate } from '../../services/kiosk-events.service.js';

export const lecturerPortalAdminRouter = express.Router();

lecturerPortalAdminRouter.use(requirePermission('canManageStudio', 'Nemáte oprávnění spravovat formuláře.'));

lecturerPortalAdminRouter.get('/schema', (req, res) => res.json(findLecturerPortalSchema(getCurrentEditionFormId())));

lecturerPortalAdminRouter.put('/schema', (req, res) => {
  try {
    const { schema, columnChanges } = updateLecturerPortalSchema(req.body, {
      actor: actorOf(req.user),
      formId: getCurrentEditionFormId(),
    });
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

// Otevřít / uzavřít portál pro lektory (issue #173)
lecturerPortalAdminRouter.patch('/status', (req, res) => {
  const isOpen = req.body?.isOpen;
  if (typeof isOpen !== 'boolean') return res.status(400).json({ error: 'Stav portálu musí být ano / ne (isOpen).' });
  const schema = setLecturerPortalOpen(isOpen, { actor: actorOf(req.user), formId: getCurrentEditionFormId() });
  return res.json({ ok: true, isOpen: schema.isOpen });
});
