// =============================================================================
//  Layer 3 HTTP Routes: Feedback Tickets (/api/admin/feedback/*)
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ROOT } from '../../config.js';
import { actorOf } from '../../auth.js';
import {
  createFeedbackTicket,
  findFeedbackTicketById,
  listMyFeedbackTickets,
  queryFeedbackTickets,
  updateFeedbackTicket,
  deleteFeedbackTicket,
  formatFeedbackTicketForAi
} from '../../db/repos/feedback.repo.js';
import { requirePermission } from './middleware.js';

let appVersion = '';
try {
  appVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '';
} catch {}

export const feedbackRouter = express.Router();

const requireServiceList = requirePermission('canService', 'Nemáte servisní oprávnění ke správě ticketů.');
const requireServiceEdit = requirePermission('canService', 'Nemáte servisní oprávnění k úpravě ticketů.');
const requireServiceDelete = requirePermission('canService', 'Nemáte servisní oprávnění k mazání ticketů.');

feedbackRouter.get('/feedback/mine', (req, res) => {
  const rows = listMyFeedbackTickets(req.user?.email || '');
  res.json({ ok: true, rows });
});

feedbackRouter.post('/feedback', (req, res) => {
  const { category, subject, description, attachments, context } = req.body || {};
  try {
    const ticket = createFeedbackTicket({
      userId: req.user?.id ?? null,
      authorEmail: req.user?.email || '',
      authorName: req.user?.name || req.user?.email || '',
      category,
      subject,
      description,
      attachments,
      context
    });
    res.json({ ok: true, ticket });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

feedbackRouter.get('/feedback', requireServiceList, (req, res) => {
  const includeAttachments = !['0', 'false'].includes(String(req.query.includeAttachments ?? '').toLowerCase());
  const result = queryFeedbackTickets({
    status: req.query.status,
    category: req.query.category,
    search: req.query.q || req.query.search,
    includeAttachments
  });
  res.json({ ok: true, ...result });
});

feedbackRouter.get('/feedback/:id', (req, res) => {
  const id = Number(req.params.id);
  const ticket = findFeedbackTicketById(id);
  if (!ticket) {
    return res.status(404).json({ error: 'Ticket nebyl nalezen.' });
  }
  const hasService = Boolean(req.perms?.canService || req.perms?.superadmin);
  const ticketEmail = String(ticket.author_email || '').trim().toLowerCase();
  const userEmail = String(req.user?.email || '').trim().toLowerCase();
  const isOwner = Boolean(ticketEmail) && ticketEmail === userEmail;
  if (!hasService && !isOwner) {
    return res.status(403).json({ error: 'Nemáte oprávnění k zobrazení tohoto ticketu.' });
  }
  res.json({
    ok: true,
    ticket,
    aiPrompt: formatFeedbackTicketForAi(ticket, { appVersion })
  });
});

feedbackRouter.patch('/feedback/:id', requireServiceEdit, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(404).json({ error: 'Ticket nebyl nalezen.' });
  }
  const body = req.body || {};
  const adminNote = body.adminNote !== undefined ? body.adminNote : body.admin_note;
  try {
    const ticket = updateFeedbackTicket(id, {
      status: body.status,
      adminNote,
      resolvedBy: actorOf(req.user)
    });
    if (!ticket) {
      return res.status(404).json({ error: 'Ticket nebyl nalezen.' });
    }
    res.json({
      ok: true,
      ticket,
      aiPrompt: formatFeedbackTicketForAi(ticket, { appVersion })
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

feedbackRouter.delete('/feedback/:id', requireServiceDelete, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || !deleteFeedbackTicket(id)) {
    return res.status(404).json({ error: 'Ticket nebyl nalezen.' });
  }
  res.json({ ok: true, deletedId: id });
});
