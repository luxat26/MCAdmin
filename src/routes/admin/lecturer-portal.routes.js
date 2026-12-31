// =============================================================================
//  Layer 3 Router: /api/admin/lecturer-portal – správa schématu lektorského
//  portálu (issue #171). Jen s právem spravovat formuláře (canManageStudio).
// =============================================================================

import express from 'express';
import { actorOf } from '../../auth.js';
import { requirePermission } from './middleware.js';
import { CatalogError } from '../../domain/catalog-values.js';
import { findLecturerPortalSchema, setLecturerPortalOpen, updateLecturerPortalSchema } from '../../db/repos/lecturer-portal-schema.repo.js';
import { findFormById as getForm, getCurrentEditionFormId } from '../../db/repos/forms.repo.js';
import { invalidateCatalogState } from '../../services/catalog-options.service.js';
import { broadcastAllPublicCardsUpdate } from '../../services/kiosk-events.service.js';
import { requestSync } from '../../sheets.js';

export const lecturerPortalAdminRouter = express.Router();

lecturerPortalAdminRouter.use(requirePermission('canManageStudio', 'Nemáte oprávnění spravovat formuláře.'));

function resolveFormId(req, res) {
  const raw = req.query.formId ?? req.body?.formId;
  if (raw === undefined || raw === null || raw === '') {
    const formId = getCurrentEditionFormId();
    if (!Number.isInteger(formId) || formId <= 0 || !getForm(formId)) {
      res.status(404).json({ error: 'Formulář nenalezen.' });
      return null;
    }
    return formId;
  }
  const formId = typeof raw === 'boolean' || (typeof raw === 'string' && !raw.trim()) ? NaN : Number(raw);
  if (!Number.isInteger(formId) || formId <= 0) {
    res.status(400).json({ error: 'Neplatné ID formuláře.' });
    return null;
  }
  if (!getForm(formId)) {
    res.status(404).json({ error: 'Formulář nenalezen.' });
    return null;
  }
  return formId;
}

lecturerPortalAdminRouter.get('/schema', (req, res) => {
  const formId = resolveFormId(req, res);
  if (!formId) return;
  return res.json(findLecturerPortalSchema(formId));
});

lecturerPortalAdminRouter.put('/schema', (req, res) => {
  const formId = resolveFormId(req, res);
  if (!formId) return;
  try {
    const { schema, columnChanges } = updateLecturerPortalSchema(req.body, {
      actor: actorOf(req.user),
      formId,
    });
    if (columnChanges.length) {
      // Nový sloupec / změněné možnosti číselníku → přepočet možností formulářů jako u okna Číselníky
      invalidateCatalogState(formId);
      broadcastAllPublicCardsUpdate();
      requestSync(); // přejmenovaná možnost se propíše i do řádků a registrací (#356)
    }
    return res.json({ ok: true, ...schema });
  } catch (err) {
    if (err instanceof CatalogError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

// Otevřít / uzavřít portál pro lektory (issue #173)
lecturerPortalAdminRouter.patch('/status', (req, res) => {
  const formId = resolveFormId(req, res);
  if (!formId) return;
  const isOpen = req.body?.isOpen;
  if (typeof isOpen !== 'boolean') return res.status(400).json({ error: 'Stav portálu musí být ano / ne (isOpen).' });
  const schema = setLecturerPortalOpen(isOpen, { actor: actorOf(req.user), formId });
  return res.json({ ok: true, isOpen: schema.isOpen });
});
