import express from 'express';
import { actorOf } from '../../auth.js';
import { runSync, forcePush, sheetsStatus } from '../../sheets.js';
import { requirePermission } from './middleware.js';

// ======================================================= GOOGLE SHEETS SYNC ====
// Přístup mají uživatelé s `canSync` nebo superadmin.
export const syncRouter = express.Router();

syncRouter.get('/sync/status', requirePermission('canSync', 'Nemáte oprávnění k zobrazení synchronizace.'), (_req, res) => {
  res.json(sheetsStatus());
});

syncRouter.post('/sync/run', requirePermission('canSync', 'Nemáte oprávnění spustit synchronizaci.'), async (_req, res) => {
  try {
    const r = await runSync({ force: true });
    res.json({ ok: true, result: r, status: sheetsStatus() });
  } catch (e) {
    res.status(500).json({ error: e.message, status: sheetsStatus() });
  }
});

syncRouter.post('/sync/force-push', requirePermission('canSync', 'Nemáte oprávnění k přepsání Sheets.'), async (req, res) => {
  try {
    await forcePush(actorOf(req.user));
    res.json({ ok: true, status: sheetsStatus() });
  } catch (e) {
    res.status(500).json({ error: e.message, status: sheetsStatus() });
  }
});
