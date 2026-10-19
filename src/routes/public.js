import express from 'express';
import { db, audit, insertRegistration, getRegistration, allForms, getForm, getFormBySlug } from '../db.js';
import { FIELDS, GROUPS, COLUMNS } from '../fields.js';
import { validateRegistration } from '../validate.js';
import { requestSync } from '../sheets.js';
import { sendAutoConfirmEmail } from '../email.js';
import { config } from '../config.js';

export const publicRouter = express.Router();

// Jednoduchý rate-limit registrací podle IP (ochrana proti spamu).
const hits = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 20;
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  return list.length > MAX_PER_WINDOW;
}

publicRouter.get('/api/config', (_req, res) => {
  res.json({ eventName: config.eventName, groups: GROUPS, fields: FIELDS, columns: COLUMNS });
});

publicRouter.get('/api/forms', (req, res) => {
  // Pouze pro přihlášené organizátory vracíme plný seznam včetně interních informací
  if (!req.user || req.user.status !== 'active') {
    return res.status(403).json({ error: 'Přístup pouze pro přihlášené organizátory.' });
  }
  res.json(allForms());
});

publicRouter.get('/api/forms/:slug', (req, res) => {
  const f = getFormBySlug(req.params.slug);
  if (!f) return res.status(404).json({ error: 'Formulář nenalezen.' });

  const cfg = f.fieldsConfig || {};
  const resolvedFields = FIELDS.map((field) => {
    const ov = cfg[field.key] || {};
    const enabled = ov.enabled !== undefined ? !!ov.enabled : true;
    const required = ov.required !== undefined ? !!ov.required : !!field.required;
    const label = ov.label && String(ov.label).trim() ? String(ov.label).trim() : field.label;
    const formLabel = ov.formLabel && String(ov.formLabel).trim()
      ? String(ov.formLabel).trim()
      : (ov.label && String(ov.label).trim() ? String(ov.label).trim() : (field.formLabel || field.label));
    const placeholder = ov.placeholder !== undefined ? String(ov.placeholder) : (field.placeholder || '');
    return {
      key: field.key,
      label,
      formLabel,
      type: field.type,
      group: field.group,
      options: field.options || [],
      max: field.max,
      placeholder,
      required,
      enabled,
      isCustom: !!field.isCustom,
    };
  });

  // Veřejný endpoint pro účastníky nevrací interní detaily (jako sheet_tab nebo sensitive příznaky)
  res.json({
    id: f.id,
    slug: f.slug,
    title: f.title,
    description: f.description,
    is_active: f.is_active,
    layout_mode: f.layout_mode || 'single',
    reg_count: f.reg_count,
    registration_count: f.registration_count,
    groups: GROUPS,
    fields: resolvedFields.filter((x) => x.enabled),
    allFields: req.user?.status === 'active' ? resolvedFields : undefined,
    fieldsConfig: req.user?.status === 'active' ? cfg : undefined,
  });
});

publicRouter.post('/api/register', express.json({ limit: '50kb' }), (req, res) => {
  const body = req.body ?? {};
  // Honeypot: skryté pole, které člověk nevyplní.
  if (body.website) return res.json({ ok: true, id: 0 });
  if (rateLimited(req.ip)) return res.status(429).json({ error: 'Příliš mnoho registrací z této adresy. Zkuste to později.' });

  let form = null;
  if (body.slug) form = getFormBySlug(String(body.slug));
  if (!form) {
    const formId = Number(body.form_id || body.formId || 1);
    form = getForm(formId) || getForm(1);
  }
  if (!form) return res.status(404).json({ error: 'Cílový formulář neexistuje.' });

  const isOrganizer = req.user && req.user.status === 'active';
  if (!form.is_active && !isOrganizer) {
    return res.status(403).json({ error: 'Registrace na tuto akci jsou v tuto chvíli uzavřeny.' });
  }

  const v = validateRegistration(body, form.fieldsConfig);
  const errors = { ...v.errors };
  if (body.gdpr_consent !== true && body.gdpr_consent !== 'Ano') {
    errors.gdpr_consent = 'Bez souhlasu se zpracováním osobních údajů se nelze registrovat.';
  }
  if (!errors.email && v.data.email && db.prepare('SELECT 1 FROM registrations WHERE email = ? AND form_id = ?').get(v.data.email, form.id)) {
    errors.email = 'Tento e-mail už je zaregistrovaný v tomto formuláři.';
  }
  if (Object.keys(errors).length) return res.status(400).json({ error: 'Formulář obsahuje chyby.', errors });

  const internalId = insertRegistration(v.data, { gdpr: 'Ano', formId: form.id });
  const rec = getRegistration(internalId);
  const seqId = rec?.seq_id || internalId;
  const nameNote = [v.data.first_name, v.data.last_name].filter(Boolean).join(' ') || v.data.email || `Záznam #${seqId}`;
  audit({
    actor: isOrganizer && body._internalTest ? `Interní formulář (${req.user.email})` : 'Veřejný formulář',
    action: 'create',
    registrationId: internalId,
    note: `${nameNote} (${form.title} #${seqId})`
  });
  requestSync();
  sendAutoConfirmEmail(rec).catch((err) => console.warn('[email] Chyba automatického potvrzení:', err));
  res.json({ ok: true, id: seqId, seqId, internalId, formId: form.id, formTitle: form.title });
});


