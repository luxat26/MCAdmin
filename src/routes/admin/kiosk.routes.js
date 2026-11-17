import express from 'express';
import {
  listKioskParticipants,
  generateUniqueNfcUid,
  updateKioskData,
  scanAndCheckInByUid,
  filterKioskParticipantRow
} from '../../db/repos/kiosk.repo.js';
import { actorOf } from '../../auth.js';
import { requirePermission } from './middleware.js';

export const kioskRouter = express.Router();

// =================================================== NFC KIOSEK & PREZENCE ====
kioskRouter.get('/kiosk/participants', (req, res) => {
  const result = listKioskParticipants({
    formId: req.query.formId || req.query.form_id,
    filter: req.query.filter,
    search: req.query.q || req.query.search,
    allowedColumns: req.perms?.columns || []
  });
  res.json({ ok: true, ...result });
});

kioskRouter.post(
  '/kiosk/generate-uid',
  requirePermission('canEdit', 'Nemáte oprávnění generovat NFC UID.'),
  (_req, res) => {
    try {
      const nfcUid = generateUniqueNfcUid();
      res.json({ ok: true, nfcUid });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

kioskRouter.patch(
  '/kiosk/participants/:id',
  requirePermission('canEdit', 'Nemáte oprávnění upravovat NFC kiosek a prezenci.'),
  (req, res) => {
    try {
      const updated = updateKioskData(Number(req.params.id), {
        ...(req.body || {}),
        actor: actorOf(req.user),
        allowedColumns: req.perms?.columns || []
      });
      const participant = filterKioskParticipantRow(updated, req.perms?.columns || []);
      res.json({ ok: true, participant });
    } catch (err) {
      const status = err.status || 400;
      res.status(status).json({ error: err.message });
    }
  }
);

kioskRouter.post(
  '/kiosk/scan',
  requirePermission('canEdit', 'Nemáte oprávnění provádět prezenci (Check-in).'),
  (req, res) => {
    const uid = req.body?.uid ?? req.body?.nfcUid ?? req.body?.nfc_uid;
    try {
      const result = scanAndCheckInByUid(uid, {
        actor: actorOf(req.user),
        allowedColumns: req.perms?.columns || []
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const status = err.status || 400;
      res.status(status).json({ error: err.message });
    }
  }
);
