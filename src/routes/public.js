import express from 'express';
import { db, tx, audit, insertRegistration, getRegistration, allForms, getForm, getFormBySlug } from '../db.js';
import { findParticipantCardByUid } from '../db/repos/kiosk.repo.js';
import { markLiveMessagesReadByUid } from '../db/repos/live-mail.repo.js';
import { registerPublicCardSseClient, broadcastLiveMailChange } from '../services/kiosk-events.service.js';
import { insertServiceLog } from '../db/repos/service-log.repo.js';
import { FIELDS, GROUPS, COLUMNS, ACCOMMODATION_CONFIG, STATIC_OPTIONS, resolveFieldOptions } from '../fields.js';
import { validateRegistration } from '../validate.js';
import { getFieldOptionsMeta, checkRegistrationLimits } from '../services/catalog-options.service.js';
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
  res.json({ eventName: config.eventName, groups: GROUPS, fields: FIELDS, columns: COLUMNS, staticOptions: STATIC_OPTIONS });
});

publicRouter.get('/api/kiosk/lookup', (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  if (!uid) {
    return res.status(400).json({ error: 'Zadejte nebo načtěte kód NFC visačky (uid).' });
  }
  const card = findParticipantCardByUid(uid);
  if (!card) {
    return res.status(404).json({ error: 'Visačka s tímto kódem nebyla nalezena nebo ještě není spárovaná s účastníkem.' });
  }
  res.json({ ok: true, card });
});

publicRouter.get('/api/kiosk/card-events', (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  if (!uid) {
    return res.status(400).json({ error: 'Zadejte kód NFC visačky (uid).' });
  }
  const card = findParticipantCardByUid(uid);
  if (!card) {
    return res.status(404).json({ error: 'Visačka s tímto kódem nebyla nalezena.' });
  }
  registerPublicCardSseClient(uid, req, res);
});

const liveMailReadHits = new Map();
const LIVE_MAIL_READ_WINDOW_MS = 60 * 1000;
const LIVE_MAIL_READ_MAX = 60;
function liveMailReadRateLimited(ip) {
  const now = Date.now();
  const list = (liveMailReadHits.get(ip) ?? []).filter((t) => now - t < LIVE_MAIL_READ_WINDOW_MS);
  list.push(now);
  liveMailReadHits.set(ip, list);
  return list.length > LIVE_MAIL_READ_MAX;
}

publicRouter.post('/api/kiosk/live-mail/read', express.json({ limit: '8kb' }), (req, res) => {
  if (liveMailReadRateLimited(req.ip)) {
    return res.status(429).json({ error: 'Příliš mnoho požadavků.' });
  }
  const uid = String(req.body?.uid ?? '').trim();
  if (!uid) {
    return res.status(400).json({ error: 'Zadejte kód NFC visačky (uid).' });
  }
  const result = markLiveMessagesReadByUid(uid);
  if (!result.found) {
    return res.status(404).json({ error: 'Visačka s tímto kódem nebyla nalezena.' });
  }
  if (result.updatedCount > 0) {
    broadcastLiveMailChange({
      type: 'read',
      registrationId: result.registrationId,
      campaignIds: result.campaignIds,
      updatedCount: result.updatedCount
    });
  }
  res.json({ ok: true, updatedCount: result.updatedCount, readAt: result.readAt });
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
    const deleted = !!ov.deleted;
    const enabled = deleted ? false : (ov.enabled !== undefined ? !!ov.enabled : true);
    const required = ov.required !== undefined ? !!ov.required : !!field.required;
    const label = ov.label && String(ov.label).trim() ? String(ov.label).trim() : field.label;
    const formLabel = ov.formLabel && String(ov.formLabel).trim()
      ? String(ov.formLabel).trim()
      : (ov.label && String(ov.label).trim() ? String(ov.label).trim() : (field.formLabel || field.label));
    const placeholder = ov.placeholder !== undefined ? String(ov.placeholder) : (field.placeholder || '');
    const group = ov.group && String(ov.group).trim() ? String(ov.group).trim() : field.group;
    const type = ov.type && String(ov.type).trim() ? String(ov.type).trim() : field.type;
    const options = resolveFieldOptions(field, ov);
    const optionsMeta = type === 'select' ? getFieldOptionsMeta(f.id, field, ov) : null;
    return {
      key: field.key,
      label,
      formLabel,
      type,
      group,
      options,
      ...(optionsMeta ? { optionsMeta, fullMode: ov.fullMode === 'hide' ? 'hide' : 'disable' } : {}),
      max: field.max,
      placeholder,
      required,
      enabled,
      deleted,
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
    layout_mode: f.layout_mode || 'steps',
    reg_count: f.reg_count,
    registration_count: f.registration_count,
    groups: GROUPS,
    fields: resolvedFields.filter((x) => x.enabled),
    allFields: req.user?.status === 'active' ? resolvedFields : undefined,
    fieldsConfig: req.user?.status === 'active' ? cfg : undefined,
  });
});

/**
 * Živá obsazenost pokojů a lůžek pro grafický výběr ubytování.
 * Respektuje soukromí: vrací pouze "Jan N." a pohlaví pro vyhledání přátel.
 */
publicRouter.get('/api/forms/:slug/rooms', (req, res) => {
  const f = getFormBySlug(req.params.slug);
  if (!f) return res.status(404).json({ error: 'Formulář nenalezen.' });

  // Načteme obsazená lůžka pro daný formulář
  const occupiedRows = db.prepare(`
    SELECT id, first_name, last_name, gender, accommodation_house, accommodation_bed
    FROM registrations
    WHERE form_id = ? AND accommodation_house IS NOT NULL AND accommodation_bed IS NOT NULL
  `).all(f.id);

  const bedLookup = new Map();
  for (const r of occupiedRows) {
    const h = String(r.accommodation_house || '').trim().toLowerCase();
    const b = String(r.accommodation_bed || '').trim().toLowerCase();
    if (h && b) {
      const lastInitial = r.last_name ? ` ${r.last_name.trim().charAt(0)}.` : '';
      const occupant = `${r.first_name || ''}${lastInitial}`.trim() || 'Účastník';
      bedLookup.set(`${h}:::${b}`, {
        occupant,
        gender: r.gender || null,
        registrationId: r.id,
      });
    }
  }

  const liveHouses = ACCOMMODATION_CONFIG.map((houseCfg) => {
    const houseNameLower = houseCfg.name.toLowerCase();
    const rooms = (houseCfg.rooms || []).map((room) => {
      const beds = [];
      const bedsCount = room.bedsCount || 1;

      for (let i = 1; i <= bedsCount; i++) {
        const cleanRoomName = room.name.replace(/^Pokoj\s*-\s*/i, 'Pokoj ');
        const bedLabel = houseCfg.unlimited ? room.name : `${cleanRoomName} / Lůžko ${i}`;
        const bedKey1 = `${houseNameLower}:::${bedLabel.toLowerCase()}`;
        const bedKey2 = `${houseNameLower}:::${room.name.toLowerCase()} / lůžko ${i}`;
        const bedKey3 = `${houseNameLower}:::${room.name.toLowerCase()}`;

        const occ = bedLookup.get(bedKey1) || bedLookup.get(bedKey2) || (!houseCfg.unlimited && bedLookup.get(bedKey3));
        beds.push({
          bedIndex: i,
          bedLabel,
          isOccupied: !houseCfg.unlimited && !!occ,
          occupant: occ?.occupant || null,
          gender: occ?.gender || null,
        });
      }

      const occupiedCount = beds.filter((b) => b.isOccupied).length;
      return {
        name: room.name,
        badge: room.badge || null,
        badgeColor: room.badgeColor || null,
        bedsCount,
        occupiedCount,
        freeCount: Math.max(0, bedsCount - occupiedCount),
        priceCzk: room.priceCzk !== undefined ? room.priceCzk : houseCfg.priceCzk,
        priceEur: room.priceEur !== undefined ? room.priceEur : houseCfg.priceEur,
        beds,
      };
    });

    const totalBeds = rooms.reduce((sum, r) => sum + r.bedsCount, 0);
    const totalOccupied = rooms.reduce((sum, r) => sum + r.occupiedCount, 0);

    return {
      id: houseCfg.id,
      name: houseCfg.name,
      shortName: houseCfg.shortName || houseCfg.name,
      subtitle: houseCfg.subtitle || '',
      priceCzk: houseCfg.priceCzk,
      priceEur: houseCfg.priceEur,
      unlimited: !!houseCfg.unlimited,
      totalBeds: houseCfg.unlimited ? 999 : totalBeds,
      occupiedBeds: totalOccupied,
      freeBeds: houseCfg.unlimited ? 999 : Math.max(0, totalBeds - totalOccupied),
      rooms,
    };
  });

  res.json({ ok: true, formId: f.id, houses: liveHouses });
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

  // Kontrola obsazenosti (lůžko, kapacita termínu, sklad triček) a zápis v jedné tx(),
  // aby dvě souběžné registrace nezabraly poslední místo obě.
  const outcome = tx(() => {
    if (v.data.accommodation_house && v.data.accommodation_bed) {
      const h = String(v.data.accommodation_house).trim();
      const b = String(v.data.accommodation_bed).trim();
      if (h !== 'Vlastní ubytování' && h !== 'Nepotřebuji ubytování' && b !== 'Bez ubytování' && b !== 'Vlastní ubytování') {
        const conflict = db.prepare(`
          SELECT id, first_name, last_name FROM registrations
          WHERE form_id = ? AND LOWER(accommodation_house) = LOWER(?) AND LOWER(accommodation_bed) = LOWER(?)
        `).get(form.id, h, b);
        if (conflict) {
          return { conflict: { error: `Lůžko „${b}“ v objektu „${h}“ již bylo obsazeno jiným účastníkem. Vyberte si prosím jiné volné lůžko.` } };
        }
      }
    }
    const limitErrors = checkRegistrationLimits(form.id, v.data, form.fieldsConfig);
    if (Object.keys(limitErrors).length) {
      return { conflict: { error: Object.values(limitErrors)[0], errors: limitErrors } };
    }

    const newId = insertRegistration(v.data, { gdpr: 'Ano', formId: form.id });
    const created = getRegistration(newId);
    const newSeqId = created?.seq_id || newId;
    const nameNote = [v.data.first_name, v.data.last_name].filter(Boolean).join(' ') || v.data.email || `Záznam #${newSeqId}`;
    audit({
      actor: isOrganizer && body._internalTest ? `Interní formulář (${req.user.email})` : 'Veřejný formulář',
      action: 'create',
      registrationId: newId,
      note: `${nameNote} (${form.title} #${newSeqId})`
    });
    return { internalId: newId, rec: created, seqId: newSeqId };
  });
  if (outcome.conflict) return res.status(409).json(outcome.conflict);

  const { internalId, rec, seqId } = outcome;
  requestSync();
  sendAutoConfirmEmail(rec).catch((err) => console.warn('[email] Chyba automatického potvrzení:', err));
  res.json({ ok: true, id: seqId, seqId, internalId, formId: form.id, formTitle: form.title });
});

// Rate-limit pro klientský sběr chyb do interního servisního logu (max 25 / min na IP)
const clientErrHits = new Map();
const CLIENT_ERR_WINDOW_MS = 60 * 1000;
const CLIENT_ERR_MAX = 25;
function clientErrorRateLimited(ip) {
  const now = Date.now();
  const list = (clientErrHits.get(ip) ?? []).filter((t) => now - t < CLIENT_ERR_WINDOW_MS);
  list.push(now);
  clientErrHits.set(ip, list);
  return list.length > CLIENT_ERR_MAX;
}

/**
 * Příjem klientských JS chyb a selhání z prohlížeče (zápis do interního servisního logu).
 * Čtení logů zůstává striktně chráněno servisním oprávněním (canService / superadmin).
 */
publicRouter.post('/api/client-error', express.json({ limit: '16kb' }), (req, res) => {
  if (clientErrorRateLimited(req.ip)) {
    return res.status(429).json({ ok: false, error: 'Příliš mnoho hlášení chyb.' });
  }
  const b = req.body ?? {};
  const msg = String(b.message || '').trim();
  if (!msg) return res.status(400).json({ ok: false, error: 'Chybí text chyby.' });

  const level = b.level === 'warn' ? 'warn' : 'error';
  const actor = req.user ? `${req.user.name || req.user.email} <${req.user.email}>` : `Klient (${req.ip || 'neznámá IP'})`;
  const id = insertServiceLog({
    level,
    source: 'client',
    method: 'CLIENT',
    path: String(b.path || req.get('referer') || '').slice(0, 300),
    statusCode: Number(b.statusCode) || null,
    actor,
    message: msg,
    details: {
      stack: b.stack || '',
      context: b.context || '',
      userAgent: req.get('user-agent') || ''
    }
  });
  res.json({ ok: true, id });
});


