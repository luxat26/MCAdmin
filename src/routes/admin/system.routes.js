import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, ROOT } from '../../config.js';
import { revertAuditAction, rollbackAuditTo } from '../../db.js';
import { queryAuditLogs, deleteAuditEntry, clearAllAuditLogs } from '../../db/repos/audit.repo.js';
import {
  queryServiceLogs,
  formatServiceLogsForCopy,
  clearServiceLogs
} from '../../db/repos/service-log.repo.js';
import { actorOf } from '../../auth.js';
import { requestSync } from '../../sheets.js';
import { createBackup, listBackups, backupFilePath } from '../../backup.js';
import { requirePermission, requireSuperadmin } from './middleware.js';

let appVersion = '';
try {
  appVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '';
} catch {}

export const systemRouter = express.Router();

// ========================================================= ZÁLOHY (BACKUPS) ====
systemRouter.get(
  '/backups',
  requirePermission('canBackups', 'Nemáte oprávnění k zobrazení záloh.'),
  (_req, res) => {
    res.json(listBackups());
  }
);

systemRouter.post(
  '/backups',
  requirePermission('canBackups', 'Nemáte oprávnění vytvářet zálohy.'),
  (_req, res) => {
    try {
      res.json({ ok: true, name: createBackup('manual') });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }
);

systemRouter.get(
  '/backups/:name/:file',
  requirePermission('canBackups', 'Nemáte oprávnění ke stažení záloh.'),
  (req, res) => {
    const p = backupFilePath(req.params.name, req.params.file);
    if (!p) return res.status(404).json({ error: 'Soubor nenalezen.' });
    res.download(p, `${req.params.name}_${req.params.file}`);
  }
);

// ========================================================= AUDIT LOG ====
systemRouter.get(
  '/audit',
  requirePermission('canAudit', 'Nemáte oprávnění k prohlížení audit logu.'),
  (req, res) => {
    const result = queryAuditLogs({
      page: req.query.page,
      pageSize: 100,
      registrationId: req.query.registrationId,
      actor: req.query.actor
    });
    res.json(result);
  }
);

// Smazání jedné položky audit logu (pouze superadmin)
systemRouter.delete(
  '/audit/:id',
  requireSuperadmin('Pouze superadmin smí mazat záznamy z audit logu.'),
  (req, res) => {
    const id = Number(req.params.id);
    const deleted = deleteAuditEntry(id);
    if (!deleted) {
      return res.status(404).json({ error: 'Záznam v audit logu nenalezen.' });
    }
    res.json({ ok: true, deletedId: id });
  }
);

// Vrácení jedné akce v audit logu (canAudit || superadmin)
systemRouter.post(
  '/audit/:id/revert',
  requirePermission('canAudit', 'Nemáte oprávnění k vracení změn v audit logu.'),
  (req, res) => {
    const id = Number(req.params.id);
    try {
      const result = revertAuditAction(id, actorOf(req.user));
      requestSync();
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }
);

// Hromadný návrat v čase od nejnovější akce po cílové ID (canAudit || superadmin)
systemRouter.post(
  '/audit/:id/rollback-to',
  requirePermission('canAudit', 'Nemáte oprávnění k hromadnému návratu v čase.'),
  (req, res) => {
    const id = Number(req.params.id);
    try {
      const result = rollbackAuditTo(id, actorOf(req.user));
      requestSync();
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  }
);

// Vymazání celého audit logu (pouze superadmin)
systemRouter.delete(
  '/audit',
  requireSuperadmin('Pouze superadmin smí promazat celý audit log.'),
  (_req, res) => {
    clearAllAuditLogs();
    res.json({ ok: true, cleared: true });
  }
);

// =================================================== SERVISNÍ CHYBOVÝ LOG ====
systemRouter.get(
  '/service-logs',
  requirePermission('canService', 'Nemáte servisní oprávnění k zobrazení chybových logů.'),
  (req, res) => {
    const result = queryServiceLogs({
      page: req.query.page,
      pageSize: req.query.pageSize || 100,
      level: req.query.level,
      source: req.query.source,
      search: req.query.q || req.query.search
    });
    res.json(result);
  }
);

systemRouter.get(
  '/service-logs/export',
  requirePermission('canService', 'Nemáte servisní oprávnění k exportu chybových logů.'),
  (req, res) => {
    const exported = formatServiceLogsForCopy({
      limit: req.query.limit || 50,
      level: req.query.level,
      source: req.query.source,
      search: req.query.q || req.query.search,
      appVersion,
      baseUrl: config.baseUrl
    });
    res.json({ ok: true, ...exported });
  }
);

systemRouter.delete(
  '/service-logs',
  requirePermission('canService', 'Nemáte servisní oprávnění k promazání chybových logů.'),
  (_req, res) => {
    const result = clearServiceLogs();
    res.json({ ok: true, ...result });
  }
);
