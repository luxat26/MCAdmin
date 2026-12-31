import express from 'express';
import {
  listKioskParticipants,
  generateUniqueNfcUid,
  updateKioskData,
  scanAndCheckInByUid,
  filterKioskParticipantRow
} from '../../db/repos/kiosk.repo.js';
import {
  listKioskModes,
  createKioskMode,
  deleteKioskMode,
  scanKioskMode,
  toggleParticipantMode,
  getParticipantModeLogs
} from '../../db/repos/kiosk-modes.repo.js';
import {
  registerKioskSseClient,
  broadcastKioskChange,
  broadcastPublicCardUpdate,
  broadcastAllPublicCardsUpdate,
  broadcastLiveMailChange
} from '../../services/kiosk-events.service.js';
import { actorOf } from '../../auth.js';
import { getCurrentEditionFormId, findFormById } from '../../db/repos/forms.repo.js';
import { getKioskLinks, saveKioskLinks } from '../../db/repos/kiosk-links.repo.js';
import { scanMeal, countIssuedMeals } from '../../db/repos/kiosk-meals.repo.js';
import { eventDays } from '../../domain/edition-days.js';
import { normalizeScannedUid } from '../../domain/nfc-uid.js';
import { requirePermission } from './middleware.js';

export const kioskRouter = express.Router();

const requireKioskAccess = requirePermission('accessKiosk', 'Nemáte oprávnění k modulu NFC Kiosek & Prezence.');
const requireKioskEdit = requirePermission('canEditKiosk', 'Nemáte oprávnění upravovat NFC kiosek a prezenci.');
const requireServiceModeManage = requirePermission('canService', 'Vytvářet a mazat vlastní režimy může pouze superadmin nebo uživatel se servisním oprávněním.');

// =========================================== LIVE SSE STREAM (REAL-TIME) ======
kioskRouter.get('/kiosk/events', requireKioskAccess, (req, res) => {
  registerKioskSseClient(req, res);
});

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
      broadcastKioskChange({ type: 'participant_updated', participantId: Number(req.params.id) });
      if (req.body?.kioskMessage !== undefined || req.body?.kiosk_message !== undefined) {
        broadcastLiveMailChange({ type: 'kiosk_message_updated', registrationId: Number(req.params.id) });
      }
      if (participant?.nfc_uid) broadcastPublicCardUpdate([participant.nfc_uid]);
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
      broadcastKioskChange({ type: 'scan', participantId: result?.participant?.id ?? null, modeSlug: 'checkin' });
      if (!result?.alreadyCheckedIn && uid) {
        broadcastPublicCardUpdate([normalizeScannedUid(uid)]);
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      const status = err.status || 400;
      res.status(status).json({ error: err.message });
    }
  }
);

// ============================================ RYCHLÉ ODKAZY NA KARTĚ /kiosk ===
const resolveLinksFormId = (raw) => {
  if (raw === undefined || raw === null || raw === '') return getCurrentEditionFormId();
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) throw Object.assign(new Error('Neplatný ročník (formId).'), { status: 400 });
  if (!findFormById(num)) throw Object.assign(new Error('Ročník nebyl nalezen.'), { status: 404 });
  return num;
};

kioskRouter.get('/kiosk/links', requireKioskAccess, (req, res) => {
  try {
    const formId = resolveLinksFormId(req.query.formId ?? req.query.form_id);
    res.json({ ok: true, formId, links: getKioskLinks(formId) });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

kioskRouter.put('/kiosk/links', requireKioskAccess, requireKioskEdit, (req, res) => {
  try {
    const formId = resolveLinksFormId(req.body?.formId);
    const links = saveKioskLinks(formId, req.body?.links, actorOf(req.user));
    broadcastAllPublicCardsUpdate();
    res.json({ ok: true, formId, links });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// ================================================ 🍽️ VÝDEJ JÍDLA (issue #224) ===
kioskRouter.get('/kiosk/meals/summary', requireKioskAccess, (req, res) => {
  try {
    const formId = resolveLinksFormId(req.query.formId ?? req.query.form_id);
    const form = findFormById(formId);
    const days = eventDays(form?.event_start, form?.event_end);
    const result = req.query.day && req.query.type
      ? countIssuedMeals({ formId, day: req.query.day, type: req.query.type })
      : { issued: null };
    res.json({ ok: true, formId, eventDays: days, ...result });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

kioskRouter.post('/kiosk/meals/scan', requireKioskAccess, requireKioskEdit, (req, res) => {
  try {
    const result = scanMeal({
      nfcUid: req.body?.uid ?? req.body?.nfcUid,
      day: req.body?.day,
      type: req.body?.type,
      force: Boolean(req.body?.force),
      actor: actorOf(req.user),
      allowedColumns: req.perms?.columns || []
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// =========================================== KIOSK MODES & CHECKPOINT SCANS ===
kioskRouter.get('/kiosk/modes', requireKioskAccess, (req, res) => {
  // Bez formId (lišta obsluhy kiosku) počítá jen aktuální ročník; 'all' je výslovná volba všech ročníků.
  const modes = listKioskModes({ formId: req.query.formId || req.query.form_id || getCurrentEditionFormId() });
  res.json({ ok: true, modes });
});

kioskRouter.post(
  '/kiosk/modes',
  requireKioskAccess,
  requireServiceModeManage,
  (req, res) => {
    try {
      const mode = createKioskMode({
        name: req.body?.name,
        icon: req.body?.icon,
        requirePaid: Boolean(req.body?.requirePaid),
        checkField: req.body?.checkField || '',
        checkExpected: req.body?.checkExpected || '',
        actor: actorOf(req.user)
      });
      broadcastKioskChange({ type: 'mode_created', modeSlug: mode.slug });
      res.json({ ok: true, mode });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  }
);

kioskRouter.delete(
  '/kiosk/modes/:id',
  requireKioskAccess,
  requireServiceModeManage,
  (req, res) => {
    try {
      const result = deleteKioskMode(Number(req.params.id), actorOf(req.user));
      broadcastKioskChange({ type: 'mode_deleted' });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  }
);

kioskRouter.post(
  '/kiosk/modes/:slug/scan',
  requireKioskAccess,
  requireKioskEdit,
  (req, res) => {
    const nfcUid = req.body?.uid ?? req.body?.nfcUid ?? req.body?.nfc_uid;
    const force = Boolean(req.body?.force);
    try {
      const result = scanKioskMode({
        modeSlug: req.params.slug,
        nfcUid,
        force,
        actor: actorOf(req.user),
        allowedColumns: req.perms?.columns || []
      });
      if (result.status === 'ok') {
        broadcastKioskChange({ type: 'mode_scan', participantId: result?.participant?.id ?? null, modeSlug: req.params.slug });
        broadcastPublicCardUpdate([result.nfcUid]);
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  }
);

kioskRouter.get('/kiosk/participants/:id/modes', requireKioskAccess, (req, res) => {
  const modeLogs = getParticipantModeLogs(Number(req.params.id), req.perms?.columns || []);
  res.json({ ok: true, modeLogs });
});

kioskRouter.post(
  '/kiosk/participants/:id/mode-toggle',
  requireKioskAccess,
  requireKioskEdit,
  (req, res) => {
    try {
      const result = toggleParticipantMode({
        participantId: Number(req.params.id),
        modeSlug: req.body?.modeSlug ?? req.body?.slug,
        completed: Boolean(req.body?.completed),
        actor: actorOf(req.user),
        allowedColumns: req.perms?.columns || []
      });
      broadcastKioskChange({ type: 'mode_toggle', participantId: Number(req.params.id), modeSlug: req.body?.modeSlug ?? req.body?.slug });
      if (result.participant?.nfc_uid) broadcastPublicCardUpdate([result.participant.nfc_uid]);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  }
);
