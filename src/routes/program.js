// =============================================================================
//  Layer 3 Router: přehled workshopů pro externí web akce (GET /api/program, issue #187).
//  Jen čtení, chráněno Bearer tokenem PROGRAM_API_TOKEN (fail-closed). Bez CORS:
//  data se stahují ze serveru webu nebo při jeho buildu, token nepatří do prohlížeče.
// =============================================================================

import express from 'express';
import { config } from '../config.js';
import { loadProgramCatalogs } from '../db/repos/catalog-usage.repo.js';
import { findFormById as getForm, findFormBySlug as getFormBySlug, getCurrentEditionFormId } from '../db/repos/forms.repo.js';
import { buildPublicProgram } from '../domain/public-program.js';
import { verifyTicketsBearerToken } from './admin/middleware.js';

export const programRouter = express.Router();

programRouter.get('/api/program', (req, res) => {
  if (!verifyTicketsBearerToken(req.get('authorization'), process.env.PROGRAM_API_TOKEN)) {
    return res.status(401).json({ error: 'Neplatný API token.' });
  }
  const slug = typeof req.query.form === 'string' ? req.query.form.trim() : '';
  const form = slug ? getFormBySlug(slug) : getForm(getCurrentEditionFormId());
  if (!form) return res.status(404).json({ error: 'Formulář nenalezen.' });
  res.json({
    ok: true,
    edition: { slug: form.slug, title: form.title },
    ...buildPublicProgram(loadProgramCatalogs(form.id), { baseUrl: config.baseUrl, eventStart: form.event_start }),
  });
});
