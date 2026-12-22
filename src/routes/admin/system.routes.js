import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, ROOT } from '../../config.js';
import { revertAuditWithCatalogs, rollbackAuditWithCatalogs } from '../../services/catalog-migration.service.js';
import {
  queryAuditLogs,
  deleteAuditEntry,
  clearAllAuditLogs,
  findAuditEntry,
  listRollbackEntries,
  getAuditRegistrationRecords,
} from '../../db/repos/audit.repo.js';
import { maskAuditRows, canSeeAuditField, redactRevertResult } from '../../domain/audit-visibility.js';
import {
  queryServiceLogs,
  formatServiceLogsForCopy,
  clearServiceLogs
} from '../../db/repos/service-log.repo.js';
import { actorOf } from '../../auth.js';
import { requestSync } from '../../sheets.js';
import { createBackupWithDriveSync, listBackups, backupFilePath } from '../../backup.js';
import {
  getDriveBackupPublicStatus,
  updateDriveBackupSettings,
  disconnectDriveBackup,
  uploadBackupToDrive
} from '../../services/drive-backup.service.js';
import { seedParticipants } from '../../services/seed.service.js';
import { requirePermission, requireSuperadmin } from './middleware.js';

let appVersion = '';
try {
  appVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '';
} catch {}

export const systemRouter = express.Router();

/** Kam se kopie databáze nahrává, rozhoduje jen servis (stejně jako /auth/google/drive-connect). */
const requireDriveManager = requirePermission('canService', 'Google Disk smí spravovat jen uživatel se servisním oprávněním.');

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
  async (_req, res) => {
    try {
      const { name, drive } = await createBackupWithDriveSync('manual');
      res.json({ ok: true, name, drive });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }
);

systemRouter.get(
  '/backups/drive-status',
  requirePermission('canBackups', 'Nemáte oprávnění ke správě záloh.'),
  (_req, res) => {
    res.json({ ok: true, drive: getDriveBackupPublicStatus() });
  }
);

systemRouter.post(
  '/backups/drive-config',
  requireDriveManager,
  (req, res) => {
    try {
      const b = req.body || {};
      const folderInput = b.folderInput !== undefined ? b.folderInput : (b.folderUrl !== undefined ? b.folderUrl : b.folderId);
      const drive = updateDriveBackupSettings({ folderInput, autoUpload: b.autoUpload });
      res.json({ ok: true, drive });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  }
);

systemRouter.post(
  '/backups/drive-disconnect',
  requireDriveManager,
  (_req, res) => {
    const drive = disconnectDriveBackup();
    res.json({ ok: true, drive });
  }
);

systemRouter.post(
  '/backups/:name/upload-drive',
  requireDriveManager,
  async (req, res) => {
    try {
      const result = await uploadBackupToDrive(req.params.name);
      const drive = getDriveBackupPublicStatus();
      if (!result.ok) {
        return res.status(400).json({ error: result.reason || 'Google Disk není připojen.', result, drive });
      }
      res.json({ ok: true, result, drive });
    } catch (e) {
      res.status(500).json({ error: e.message, drive: getDriveBackupPublicStatus() });
    }
  }
);

systemRouter.get(
  '/backups/:name/:file',
  requirePermission('canBackups', 'Nemáte oprávnění ke stažení záloh.'),
  (req, res) => {
    const p = backupFilePath(req.params.name, req.params.file);
    if (!p) return res.status(404).json({ error: 'Soubor nenalezen.' });
    res.download(path.relative(config.backupDir, p), `${req.params.name}_${req.params.file}`, { root: config.backupDir });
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
    const records = req.perms.superadmin
      ? new Map()
      : getAuditRegistrationRecords(result.rows.map((r) => r.registration_id).filter((id) => id != null));
    res.json({ ...result, rows: maskAuditRows(result.rows, req.perms, records) });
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

const HIDDEN_FIELD_REVERT_ERROR = 'Akce mění sloupec, ke kterému nemáte přístup – vrátit ji může jen superadmin.';

/** Důvod, proč uživatel nesmí dané akce vrátit (sloupcová práva, canDelete, canCreate), jinak null. */
function revertDenialReason(entries, perms) {
  if (perms.superadmin) return null;
  if (entries.some((e) => e.field && e.registration_id != null && !canSeeAuditField(e.field, perms))) return HIDDEN_FIELD_REVERT_ERROR;
  if (!perms.canDelete && entries.some((e) => e.action === 'create')) {
    return 'Vrácení vytvoření smaže registraci – nemáte právo mazat registrace.';
  }
  if (!perms.canCreate && entries.some((e) => e.action === 'delete')) {
    return 'Vrácení smazání znovu vytvoří registraci – nemáte oprávnění vytvářet registrace.';
  }
  return null;
}

// Vrácení jedné akce v audit logu (canAudit || superadmin)
systemRouter.post(
  '/audit/:id/revert',
  requirePermission('canAudit', 'Nemáte oprávnění k vracení změn v audit logu.'),
  (req, res) => {
    const id = Number(req.params.id);
    const entry = findAuditEntry(id);
    const denied = revertDenialReason(entry ? [entry] : [], req.perms);
    if (denied) return res.status(403).json({ error: denied });
    try {
      const result = revertAuditWithCatalogs(id, actorOf(req.user));
      requestSync();
      res.json({ ok: true, result: redactRevertResult(result, req.perms) });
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
    const denied = revertDenialReason(listRollbackEntries(id), req.perms);
    if (denied) return res.status(403).json({ error: denied });
    try {
      const result = rollbackAuditWithCatalogs(id, actorOf(req.user));
      requestSync();
      res.json({ ok: true, result: redactRevertResult(result, req.perms) });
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
    const kept = clearAllAuditLogs();
    res.json({ ok: true, cleared: true, kept });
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

systemRouter.post(
  '/service/seed',
  requirePermission('canService', 'Nemáte servisní oprávnění ke generování testovacích dat.'),
  (req, res) => {
    try {
      const count = Math.min(2000, Math.max(1, Number(req.body?.count) || 500));
      const result = seedParticipants({
        count,
        mode: 'replace',
        actor: actorOf(req.user)
      });
      requestSync(500);
      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message });
    }
  }
);
