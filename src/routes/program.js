// =============================================================================
//  Layer 3 Router: přehled workshopů pro externí web akce (GET /api/program, issue #187).
//  Jen čtení, chráněno Bearer tokenem PROGRAM_API_TOKEN (fail-closed). Bez CORS:
//  data se stahují ze serveru webu nebo při jeho buildu, token nepatří do prohlížeče.
// =============================================================================

import express from 'express';
import { config } from '../config.js';
import { loadProgramCatalogs } from '../db/repos/catalog-usage.repo.js';
import { getCurrentEditionFormId } from '../db/repos/forms.repo.js';
import { buildPublicProgram } from '../domain/public-program.js';
import { verifyTicketsBearerToken } from './admin/middleware.js';

export const programRouter = express.Router();

programRouter.get('/api/program', (req, res) => {
  if (!verifyTicketsBearerToken(req.get('authorization'), process.env.PROGRAM_API_TOKEN)) {
    return res.status(401).json({ error: 'Neplatný API token.' });
  }
  res.json({ ok: true, ...buildPublicProgram(loadProgramCatalogs(getCurrentEditionFormId()), { baseUrl: config.baseUrl }) });
});
