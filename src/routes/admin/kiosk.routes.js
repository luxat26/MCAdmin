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

const requireKioskAccess = requirePermission('accessKiosk', 'Nemáte oprávnění k modulu NFC Kiosek & Prezence.');
const requireKioskEdit = requirePermission('canEditKiosk', 'Nemáte oprávnění upravovat NFC kiosek a prezenci.');

// =================================================== NFC KIOSEK & PREZENCE ====
kioskRouter.get('/kiosk/participants', requireKioskAccess, (req, res) => {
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
  requireKioskAccess,
  requireKioskEdit,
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
  requireKioskAccess,
  requireKioskEdit,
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
  requireKioskAccess,
  requireKioskEdit,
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
