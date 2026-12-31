import express from 'express';
import { db, tx, audit, insertRegistration, getRegistration, allForms, getForm, getFormBySlug } from '../db.js';
import { findParticipantCardByUid, findKioskGuestCard, findKioskMaterialByUid } from '../db/repos/kiosk.repo.js';
import { attachmentContentDisposition } from '../domain/attachment-files.js';
import { markLiveMessagesReadByUid } from '../db/repos/live-mail.repo.js';
import { registerPublicCardSseClient, broadcastLiveMailChange } from '../services/kiosk-events.service.js';
import { insertServiceLog } from '../db/repos/service-log.repo.js';
import { FIELDS, GROUPS, COLUMNS, STATIC_OPTIONS, buildEffectiveField } from '../fields.js';
import { validateRegistration, normalizeFormInput } from '../validate.js';
import { resolveRules, buildFieldGroups, withBuiltInRules, INTERNAL_FIELD_KEYS } from '../domain/form-rules.js';
import { computePrice, isNoLodgingHouse, normalizeMealsForPlan, pragueToday } from '../domain/pricing.js';
import { checkSiblingReference, SIBLING_NAME_FIELDS } from '../domain/sibling-discount.js';
import { getFormRules } from '../db/repos/form-rules.repo.js';
import {
  getCatalogState, getFieldOptionsMeta, checkRegistrationLimits, checkAccommodationChoice, getAccommodationHouses, getAccommodationPricingHouses,
  getFormPricing,
} from '../services/catalog-options.service.js';
import { requestSync } from '../sheets.js';
import { sendAutoConfirmEmail } from '../email.js';
import { config } from '../config.js';
import { jsonObject } from './json-body.js';
import { createRateLimiter } from './rate-limit.js';

export const publicRouter = express.Router();

// Jednoduchý rate-limit registrací podle IP (ochrana proti spamu).
const registerLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 100 }); // celá skupina se může hlásit ze společné wifi (jedna IP)

// Karty celé akce mohou jít ze společné wifi (jedna IP), proto vysoký strop; neúspěšné pokusy (hádání kódu) mají nízký.
const cardLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 3000 });
const cardMissLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });
function limitCardRequests(req, res, next) {
  if (cardLimiter.hit(req.ip) || cardMissLimiter.isLimited(req.ip)) {
    return res.status(429).json({ error: 'Příliš mnoho požadavků. Zkuste to prosím za minutu.' });
  }
  return next();
}

publicRouter.get('/api/config', (_req, res) => {
  res.json({ eventName: config.eventName, groups: GROUPS, fields: FIELDS, columns: COLUMNS, staticOptions: STATIC_OPTIONS });
});

publicRouter.get('/api/kiosk/lookup', limitCardRequests, (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  if (!uid) {
    return res.status(400).json({ error: 'Zadejte nebo načtěte kód NFC visačky (uid).' });
  }
  const card = findParticipantCardByUid(uid);
  if (!card) {
    cardMissLimiter.hit(req.ip);
    return res.status(404).json({ error: 'Visačka s tímto kódem nebyla nalezena nebo ještě není spárovaná s účastníkem.' });
  }
  res.json({ ok: true, card });
});

publicRouter.get('/api/kiosk/guest', (_req, res) => {
  const card = findKioskGuestCard();
  if (!card) return res.status(404).json({ error: 'Aktuální ročník nebyl nalezen.' });
  res.json({ ok: true, card });
});

// Materiál lektora (#322): jen soubor sdílený s účastníky u workshopu, na který je visačka zapsaná; jinak 404.
publicRouter.get('/api/kiosk/materials/:id', limitCardRequests, (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  const att = uid ? findKioskMaterialByUid(uid, req.params.id) : null;
  if (!att) {
    cardMissLimiter.hit(req.ip);
    return res.status(404).json({ error: 'Materiál nebyl nalezen.' });
  }
  const buf = Buffer.from(att.dataBase64, 'base64');
  res.setHeader('Content-Type', att.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(buf.byteLength));
  res.setHeader('Content-Disposition', attachmentContentDisposition(att.filename, 'inline'));
  // PDF viewers built into browsers may need <embed> and inline styles; `sandbox` is known to stop them in Chrome.
  res.setHeader('Content-Security-Policy', "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return res.send(buf);
});

publicRouter.get('/api/kiosk/card-events', limitCardRequests, (req, res) => {
  const uid = String(req.query.uid ?? '').trim();
  if (!uid) {
    return res.status(400).json({ error: 'Zadejte kód NFC visačky (uid).' });
  }
  const card = findParticipantCardByUid(uid);
  if (!card) {
    cardMissLimiter.hit(req.ip);
    return res.status(404).json({ error: 'Visačka s tímto kódem nebyla nalezena.' });
  }
  if (!registerPublicCardSseClient(uid, req, res)) {
    return res.status(429).json({ error: 'Karta je otevřená na příliš mnoha zařízeních.' });
  }
});

const liveMailReadLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60 });

publicRouter.post('/api/kiosk/live-mail/read', ...jsonObject({ limit: '8kb' }), (req, res) => {
  if (liveMailReadLimiter.hit(req.ip)) {
    return res.status(429).json({ error: 'Příliš mnoho požadavků.' });
  }
  const uid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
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
  const isOrganizer = req.user?.status === 'active';
  const catalogState = getCatalogState(f.id, cfg);
  const rules = getFormRules(f.id);
  const setValues = new Set(rules.filter((r) => r.enabled !== false).flatMap((r) => r.then).filter((a) => a.action === 'set').map((a) => a.value.toLowerCase()));
  const resolvedFields = FIELDS.map((field) => {
    const ov = cfg[field.key] || {};
    const deleted = !!ov.deleted;
    const enabled = deleted ? false : (ov.enabled !== undefined ? !!ov.enabled : field.defaultEnabled !== false);
    const eff = buildEffectiveField(field, ov, catalogState);
    const required = eff.required;
    const label = ov.label && String(ov.label).trim() ? String(ov.label).trim() : field.label;
    const formLabel = ov.formLabel && String(ov.formLabel).trim()
      ? String(ov.formLabel).trim()
      : (ov.label && String(ov.label).trim() ? String(ov.label).trim() : (field.formLabel || field.label));
    const placeholder = ov.placeholder !== undefined ? String(ov.placeholder) : (field.placeholder || '');
    const group = ov.group && String(ov.group).trim() ? String(ov.group).trim() : field.group;
    const type = eff.type;
    const options = eff.options;
    // Staré názvy položek číselníku, na které odkazují pravidla: stránka je vyplní stejně jako server (#375).
    const optionAliases = Object.entries(eff.optionAliases || {}).filter(([alias]) => setValues.has(alias));
    const optionsMeta = type === 'select' ? getFieldOptionsMeta(f.id, eff, ov, catalogState) : null;
    return {
      key: field.key,
      label,
      formLabel,
      type,
      group,
      options,
      ...(isOrganizer ? { optionsFromCatalog: eff.optionsFromCatalog } : {}),
      ...(optionAliases.length ? { optionAliases: Object.fromEntries(optionAliases) } : {}),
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
    allFields: isOrganizer ? resolvedFields : undefined,
    fieldsConfig: isOrganizer ? cfg : undefined,
    // Podmíněná logika (issue #121): účastník dostane jen zapnutá pravidla, Form Studio všechna.
    rules: isOrganizer ? rules : rules.filter((r) => r.enabled !== false),
    // Ceník ročníku (#243) pro živý rozpis ceny a výběr jídel; null = výpočet jako dřív.
    pricing: getFormPricing(f.id),
    // Datum serveru pro cenovou vlnu v živém rozpisu ceny (#376).
    today: pragueToday(),
  });
});

/**
 * Živá obsazenost pokojů a lůžek pro grafický výběr ubytování.
 * Respektuje soukromí: vrací pouze "Jan N." a pohlaví pro vyhledání přátel.
 */
publicRouter.get('/api/forms/:slug/rooms', (req, res) => {
  const f = getFormBySlug(req.params.slug);
  if (!f) return res.status(404).json({ error: 'Formulář nenalezen.' });

  const liveHouses = getAccommodationHouses(f.id, f.fieldsConfig);
  res.json({ ok: true, formId: f.id, houses: liveHouses });
});

/**
 * Cílový ročník veřejné registrace: podle slugu, jinak podle ID (otevřená stránka tak přežije změnu slugu).
 * Výchozí formulář #1 jen když požadavek ročník vůbec neurčuje; neznámý ročník = null.
 */
function resolveTargetForm({ slug, form_id: formIdSnake, formId }) {
  const id = formIdSnake || formId;
  if (!slug && !id) return getForm(1);
  return (typeof slug === 'string' && getFormBySlug(slug))
    || ((typeof id === 'string' || typeof id === 'number') && getForm(Number(id)))
    || null;
}

/** Zvolil účastník „Nepotřebuji ubytování“? I to je odpověď na povinný zájem o ubytování (#387). */
function isWithoutLodging(form, { accommodation_house: houseName, accommodation_bed: bed }) {
  const name = String(houseName || '').toLowerCase();
  const house = getAccommodationPricingHouses(form.id, form.fieldsConfig).find((h) => h.name.toLowerCase() === name);
  return isNoLodgingHouse(house || { name }) || (!name && String(bed || '').toLowerCase() === 'bez ubytování');
}

publicRouter.post('/api/register', ...jsonObject({ limit: '50kb' }), (req, res) => {
  const body = req.body ?? {};
  // Honeypot: skryté pole, které člověk nevyplní.
  if (body.website) return res.json({ ok: true, id: 0 });
  if (body.slug !== undefined && body.slug !== null && typeof body.slug !== 'string') {
    return res.status(400).json({ error: 'Neplatný identifikátor formuláře.' });
  }
  const rawFormId = body.form_id ?? body.formId;
  if (rawFormId !== undefined && rawFormId !== null && typeof rawFormId !== 'string' && typeof rawFormId !== 'number') {
    return res.status(400).json({ error: 'Neplatný identifikátor formuláře.' });
  }
  if (registerLimiter.hit(req.ip)) return res.status(429).json({ error: 'Příliš mnoho registrací z této adresy. Zkuste to později.' });

  const form = resolveTargetForm(body);
  if (!form) return res.status(404).json({ error: 'Cílový formulář neexistuje.' });

  const isOrganizer = req.user && req.user.status === 'active';
  if (!form.is_active && !isOrganizer) {
    return res.status(403).json({ error: 'Registrace na tuto akci jsou v tuto chvíli uzavřeny.' });
  }

  // Podmíněná logika (issue #121): skrytá pole se vyprázdní a nejsou povinná, zamčené „vyplň“ vynutí server.
  const catalogState = getCatalogState(form.id, form.fieldsConfig);
  // Skrytí, vyplnění i slevy vycházejí z jednoho vyhodnocení nad stejnými odpověďmi, jaké vyhodnotila stránka (#351, #375).
  const input = normalizeFormInput(body, form.fieldsConfig, { catalogState, excludeKeys: INTERNAL_FIELD_KEYS });
  const fieldGroups = buildFieldGroups(FIELDS.filter((f) => f.key in input), form.fieldsConfig);
  const ruled = resolveRules(withBuiltInRules(getFormRules(form.id), input), input, fieldGroups);
  const hiddenKeys = new Set([...ruled.hiddenFields, ...INTERNAL_FIELD_KEYS]);
  // Ročník bez ubytovacích objektů (#457): není z čeho vybrat, prázdná pole ubytování proto nejsou povinná.
  // Vyplněný objekt (stránka otevřená před archivací) dál odmítne checkAccommodationChoice().
  if (!ruled.values.accommodation_house && !ruled.values.accommodation_bed && !getAccommodationPricingHouses(form.id, form.fieldsConfig).length) {
    for (const key of ['accommodation', 'accommodation_house', 'accommodation_bed']) hiddenKeys.add(key);
  }
  const v = validateRegistration(ruled.values, form.fieldsConfig, { hiddenKeys, catalogState, enforceRequiredBools: true });
  const errors = { ...v.errors };
  // „Mám zájem o ubytování“ se zaškrtává výběrem lůžka; skryje-li ho pravidlo nebo určí-li objekt, nejde ho splnit.
  const bedHidden = ruled.houseLockedAlone || hiddenKeys.has('accommodation_house') || hiddenKeys.has('accommodation_bed');
  if ((bedHidden || isWithoutLodging(form, v.data)) && v.data.accommodation === 'Ne') delete errors.accommodation;
  if (body.gdpr_consent !== true && body.gdpr_consent !== 'Ano') {
    errors.gdpr_consent = 'Bez souhlasu se zpracováním osobních údajů se nelze registrovat.';
  }

  if (Object.keys(errors).length) return res.status(400).json({ error: 'Formulář obsahuje chyby.', errors });

  // Kontrola e-mailu, obsazenosti (lůžko, kapacita termínu, sklad triček) a zápis v jedné tx(),
  // aby dvě souběžné registrace nezabraly poslední místo obě ani neprošly se stejným e-mailem.
  const outcome = tx(() => {
    if (v.data.email && db.prepare('SELECT 1 FROM registrations WHERE LOWER(TRIM(email)) = LOWER(?) AND form_id = ?').get(v.data.email, form.id)) {
      return { errors: { email: 'Tento e-mail už je zaregistrovaný v tomto formuláři.' } };
    }
    const bed = checkAccommodationChoice(form.id, v.data, form.fieldsConfig, { hiddenKeys });
    if (bed.reason === 'missing' || bed.reason === 'audience') return { errors: { accommodation_bed: bed.error } };
    if (bed.reason === 'taken') return { conflict: { error: bed.error } };
    if (bed.ok) v.data.accommodation_bed = bed.bedLabel;
    const limitErrors = checkRegistrationLimits(form.id, v.data, form.fieldsConfig);
    if (!bed.ok && !limitErrors.accommodation_house) limitErrors.accommodation_bed = bed.error;
    if (Object.keys(limitErrors).length) {
      return { conflict: { error: Object.values(limitErrors)[0], errors: limitErrors } };
    }

    // Sourozenecká sleva (#200): sourozenec musí být už přihlášený ve stejném ročníku.
    const namesEnabled = SIBLING_NAME_FIELDS.every((k) => k in input && !hiddenKeys.has(k));
    const siblingErrors = checkSiblingReference(v.data, db.prepare('SELECT first_name, last_name, birth_date FROM registrations WHERE form_id = ?').all(form.id), { namesEnabled });
    if (Object.keys(siblingErrors).length) {
      return { conflict: { error: Object.values(siblingErrors)[0], errors: siblingErrors } };
    }

    // Ceník ročníku (#243): jídla mimo nabídku se neuloží, cenovou vlnu určuje datum serveru.
    const { priceList, specialDiets } = getFormPricing(form.id);
    if (priceList && Object.keys(priceList.mealPlan).length && v.data.meals !== undefined) v.data.meals = normalizeMealsForPlan(v.data.meals, priceList.mealPlan);
    const priceResult = computePrice(v.data, {
      accommodationHouses: getAccommodationPricingHouses(form.id, form.fieldsConfig),
      discounts: ruled.discounts,
      priceList,
      today: pragueToday(),
      specialDiets,
      bedOffered: 'accommodation_bed' in input,
    });
    v.data.total_price = String(priceResult.total);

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
    return { internalId: newId, rec: created, seqId: newSeqId, priceTotal: priceResult.total };
  });
  if (outcome.errors) return res.status(400).json({ error: 'Formulář obsahuje chyby.', errors: outcome.errors });
  if (outcome.conflict) return res.status(409).json(outcome.conflict);

  const { internalId, rec, seqId } = outcome;
  requestSync();
  sendAutoConfirmEmail(rec).catch((err) => console.warn('[email] Chyba automatického potvrzení:', err));
  res.json({ ok: true, id: seqId, seqId, internalId, formId: form.id, formTitle: form.title, totalPrice: outcome.priceTotal });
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
publicRouter.post('/api/client-error', ...jsonObject({ limit: '16kb' }), (req, res) => {
  if (clientErrorRateLimited(req.ip)) {
    return res.status(429).json({ ok: false, error: 'Příliš mnoho hlášení chyb.' });
  }
  const b = req.body ?? {};
  const msg = typeof b.message === 'string' ? b.message.trim() : '';
  if (!msg) return res.status(400).json({ ok: false, error: 'Chybí text chyby.' });

  const level = b.level === 'warn' ? 'warn' : 'error';
  const actor = req.user ? `${req.user.name || req.user.email} <${req.user.email}>` : `Klient (${req.ip || 'neznámá IP'})`;
  const id = insertServiceLog({
    level,
    source: 'client',
    method: 'CLIENT',
    path: (typeof b.path === 'string' ? b.path : String(req.get('referer') || '')).slice(0, 300),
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


