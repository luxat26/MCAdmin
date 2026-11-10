import express from 'express';
import { db, tx, revertAuditAction, rollbackAuditTo } from '../../db.js';
import { actorOf } from '../../auth.js';
import { requestSync } from '../../sheets.js';
import { createBackup, listBackups, backupFilePath } from '../../backup.js';
import { requirePermission, requireSuperadmin } from './middleware.js';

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
    const pageSize = 100;
    const page = Math.max(1, Number(req.query.page) || 1);
    const where = [];
    const args = [];
    if (req.query.registrationId) {
      where.push('registration_id = ?');
      args.push(Number(req.query.registrationId));
    }
    if (req.query.actor) {
      where.push('actor LIKE ?');
      args.push(`%${req.query.actor}%`);
    }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_log ${w}`).get(...args).n;
    const rows = db
      .prepare(`SELECT * FROM audit_log ${w} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, pageSize, (page - 1) * pageSize);
    res.json({ total, page, pages: Math.max(1, Math.ceil(total / pageSize)), rows });
  }
);

// Smazání jedné položky audit logu (pouze superadmin)
systemRouter.delete(
  '/audit/:id',
  requireSuperadmin('Pouze superadmin smí mazat záznamy z audit logu.'),
  (req, res) => {
    const id = Number(req.params.id);
    const info = tx(() => db.prepare('DELETE FROM audit_log WHERE id = ?').run(id));
    if (info.changes === 0) {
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
    tx(() => db.prepare('DELETE FROM audit_log').run());
    res.json({ ok: true, cleared: true });
  }
);
