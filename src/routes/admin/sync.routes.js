import express from 'express';
import { actorOf } from '../../auth.js';
import { runSync, forcePush, sheetsStatus } from '../../sheets.js';
import { listSyncIssues, resolveSyncIssue, resolveAllSyncIssues } from '../../db/repos/sync-issues.repo.js';
import { requirePermission } from './middleware.js';

// ======================================================= GOOGLE SHEETS SYNC ====
// Přístup mají uživatelé s `canSync` nebo superadmin.
export const syncRouter = express.Router();

syncRouter.get('/sync/status', requirePermission('canSync', 'Nemáte oprávnění k zobrazení synchronizace.'), (_req, res) => {
  res.json(sheetsStatus());
});

syncRouter.post('/sync/run', requirePermission('canSync', 'Nemáte oprávnění spustit synchronizaci.'), async (_req, res) => {
  try {
    const r = await runSync();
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

syncRouter.get('/sync/issues', requirePermission('canSync', 'Nemáte oprávnění k chybám synchronizace.'), (req, res) => {
  res.json(listSyncIssues(req.query.resolved === '1'));
});

syncRouter.post('/sync/issues/:id/resolve', requirePermission('canSync', 'Nemáte oprávnění.'), (req, res) => {
  resolveSyncIssue(Number(req.params.id));
  res.json({ ok: true });
});

syncRouter.post('/sync/issues/resolve-all', requirePermission('canSync', 'Nemáte oprávnění.'), (_req, res) => {
  resolveAllSyncIssues();
  res.json({ ok: true });
});
