// =============================================================================
//  Layer 1 Data Repository: NFC Kiosk, Participant Card & Check-in (ADR-001..004)
// =============================================================================

import crypto from 'node:crypto';
import { fold, nowLocal } from '../../validate.js';
import { db, tx, audit, insertRegistration, kvGet } from '../../db.js';
import { FIELDS } from '../../fields.js';
import { buildFieldOptionSets, findWorkshopItem, resolveWorkshopBlockDetails } from '../../domain/catalog-options.js';
import { findCatalogAttachmentById, listSharedWorkshopMaterials } from './lecturer-portal.repo.js';
import { loadProgramCatalogs, withPublicBedLabels } from './catalog-usage.repo.js';
import { eventDays } from '../../domain/edition-days.js';
import { isNothingToPay, withShownPaymentStatus } from '../../domain/payment-status.js';
import { getKioskLinks } from './kiosk-links.repo.js';
import { canSeeKioskMessage } from './kiosk-message.repo.js';
import { findFormById, getCurrentEditionFormId } from './forms.repo.js';
import { buildKioskGuestProgram } from '../../domain/kiosk-guest-program.js';
import {
  getPublicLiveMessagesForRegistration,
  getRegistrationLiveMailSummaries,
  upsertKioskSingleMessage
} from './live-mail.repo.js';

/**
 * Strict whitelist of fields exposed on the public /kiosk terminal and participant card (GDPR safe).
 */
export const KIOSK_PUBLIC_FIELDS = [
  'id',
  'seq_id',
  'form_id',
  'first_name',
  'last_name',
  'participant_group',
  'ticket_type',
  'payment_status',
  'checked_in_at',
  'kiosk_message',
  'workshop_group',
  'ws_block1',
  'ws_block2',
  'ws_block3',
  'ws_block4',
  'ws_block5',
  'ws_block6',
  'ws_block7',
  'ws_block8',
  'ws_block9',
  'diet',
  'lunch_friday',
  'lunch_sunday',
  'meals',
  'sobotar_meals',
  'accommodation_house',
  'accommodation_bed',
  'stay_dates',
  'tshirt_wanted',
  'tshirt_size',
  'tshirt_color',
  'small_group_pref',
  'team_role',
  'preferred_lang'
];

/**
 * Non-technical registration columns used in the Admin NFC Kiosk window, filtered by req.perms.columns (ADR-003).
 */
const KIOSK_ADMIN_OPTIONAL_FIELDS = [
  'first_name',
  'last_name',
  'participant_group',
  'ticket_type',
  'payment_status',
  'diet',
  'accommodation_house',
  'accommodation_bed',
  'tshirt_wanted',
  'tshirt_size',
  'tshirt_color'
];

/**
 * Filters a registration row so it contains technical/kiosk keys and only allowed columns from KIOSK_ADMIN_OPTIONAL_FIELDS (ADR-003).
 * @param {object|null} row
 * @param {string[]|null} [allowedColumns=null]
 * @returns {object|null}
 */
export function filterKioskParticipantRow(row, allowedColumns = null) {
  if (!row) return null;
  const allowedSet = new Set(Array.isArray(allowedColumns) ? allowedColumns : KIOSK_ADMIN_OPTIONAL_FIELDS);
  row = withShownPaymentStatus(row);
  const filtered = {
    id: row.id,
    seq_id: row.seq_id,
    form_id: row.form_id,
    nfc_uid: row.nfc_uid ?? '',
    checked_in_at: row.checked_in_at ?? '',
    tshirt_picked_up_at: row.tshirt_picked_up_at ?? '',
    kiosk_message: canSeeKioskMessage(row, allowedColumns) ? row.kiosk_message ?? '' : '',
    live_message_count: Number(row.live_message_count || (String(row.kiosk_message || '').trim() ? 1 : 0))
  };

  for (const key of KIOSK_ADMIN_OPTIONAL_FIELDS) {
    if (allowedSet.has(key)) {
      filtered[key] = row[key] ?? '';
    }
  }
  return filtered;
}

/** Joins only the name parts permitted by req.perms.columns (ADR-003); empty string when none is. */
const permittedName = (row, allowedSet) =>
  ['first_name', 'last_name'].filter((key) => allowedSet.has(key)).map((key) => row[key] || '').join(' ').trim();

/**
 * Participant name for kiosk staff built only from permitted columns, otherwise an anonymous number (ADR-003).
 * @param {object} row
 * @param {string[]} allowedColumns
 * @returns {string}
 */
export function kioskDisplayName(row, allowedColumns) {
  return permittedName(row, new Set(allowedColumns)) || `Účastník #${row.seq_id || row.id}`;
}

/**
 * Finds a participant's public kiosk card by NFC UID (case-insensitive).
 * Never exposes sensitive personal data (email, phone, birth_date, allergies, address, finance symbols).
 * @param {string} uid
 * @returns {object|null}
 */
export function findParticipantCardByUid(uid) {
  const cleanUid = String(uid ?? '').trim();
  if (!cleanUid) return null;

  const row = db
    .prepare(`
      SELECT r.*, f.title AS form_title, f.event_start AS form_event_start, f.event_end AS form_event_end
      FROM registrations r
      LEFT JOIN forms f ON f.id = r.form_id
      WHERE LOWER(r.nfc_uid) = LOWER(?) AND r.nfc_uid != ''
      LIMIT 1
    `)
    .get(cleanUid);

  if (!row) return null;

  const card = {};
  const [{ accommodation_bed: publicBed }] = withPublicBedLabels([row]);
  for (const key of KIOSK_PUBLIC_FIELDS) {
    card[key] = row[key] ?? '';
  }
  // null = nothing to pay, '' = the state is unknown.
  if (isNothingToPay(row)) card.payment_status = null;
  card.accommodation_bed = publicBed ?? '';
  card.form_title = row.form_title || '';
  card.is_checked_in = Boolean(row.checked_in_at);
  card.tshirt_picked_up = Boolean(String(row.tshirt_picked_up_at ?? '').trim());
  card.event_days = eventDays(row.form_event_start, row.form_event_end);
  card.quick_links = getKioskLinks(row.form_id);

  let liveMessages = getPublicLiveMessagesForRegistration(row.id);
  const legacyMsg = String(row.kiosk_message ?? '').trim();
  if (liveMessages.length === 0 && legacyMsg) {
    liveMessages = [
      {
        id: 0,
        subject: 'Osobní vzkaz od organizátorů',
        body: legacyMsg,
        sent_at: row.updated_at || ''
      }
    ];
  }
  card.live_messages = liveMessages;
  if (!String(card.kiosk_message || '').trim() && liveMessages.length > 0) {
    card.kiosk_message = liveMessages[0].body || liveMessages[0].subject || '';
  }
  if (kvGet('catalogs_live', false) === true) {
    const optionSets = buildFieldOptionSets(FIELDS, loadProgramCatalogs(card.form_id || 1));
    card.workshop_details = resolveWorkshopBlockDetails(card, optionSets, { live: true }).kioskBlocks;
    attachWorkshopMaterials(card, optionSets);
  }
  return card;
}

/** Doplní k blokům workshopů na kartě sdílené materiály lektorů (`materials`, jen metadata; #322). */
function attachWorkshopMaterials(card, optionSets) {
  const rowIds = Object.fromEntries(Object.keys(card.workshop_details || {})
    .map((key) => [key, findWorkshopItem(optionSets?.[key], card[key])?.workshopRowId]));
  const materials = listSharedWorkshopMaterials(Object.values(rowIds));
  for (const [key, rowId] of Object.entries(rowIds)) {
    if (materials.has(rowId)) card.workshop_details[key].materials = materials.get(rowId);
  }
}

/**
 * Sdílený materiál ke stažení v Kiosku: jen když je na kartě visačky `uid` u workshopu, na který je účastník zapsán.
 * @param {string} uid
 * @param {number|string} attachmentId
 * @returns {ReturnType<typeof findCatalogAttachmentById>}
 */
export function findKioskMaterialByUid(uid, attachmentId) {
  const id = Number(attachmentId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const card = findParticipantCardByUid(uid);
  const isOnCard = Object.values(card?.workshop_details || {}).some((b) => (b.materials || []).some((m) => m.id === id));
  return isOnCard ? findCatalogAttachmentById(id) : null;
}

/**
 * Guest card for /kiosk (`?guest=1`, UID `GUEST`): current edition's quick links and program, no personal data.
 * @returns {object|null}
 */
export function findKioskGuestCard() {
  const form = findFormById(getCurrentEditionFormId());
  if (!form) return null;
  return {
    is_guest: true,
    form_id: form.id,
    form_title: form.title || '',
    event_days: eventDays(form.event_start, form.event_end),
    quick_links: getKioskLinks(form.id),
    program: buildKioskGuestProgram(loadProgramCatalogs(form.id), { eventStart: form.event_start })
  };
}

/**
 * Lists participants for the Admin NFC Kiosk & Attendance window with summary KPI counts, status filter, search, and column blindness (ADR-003).
 * @param {{ formId?: number|string|null, filter?: string, search?: string, allowedColumns?: string[] }} [options={}]
 * @returns {{ summary: { total: number, paired: number, unpaired: number, checkedIn: number, withMessage: number }, participants: object[], rows: object[], total: number }}
 */
export function listKioskParticipants({
  formId = null,
  filter = 'all',
  search = '',
  allowedColumns = KIOSK_ADMIN_OPTIONAL_FIELDS
} = {}) {
  const hasFormFilter = formId && formId !== 'all';
  const allRows = hasFormFilter
    ? db.prepare('SELECT * FROM registrations WHERE form_id = ? ORDER BY seq_id ASC, id ASC').all(Number(formId))
    : db.prepare('SELECT * FROM registrations ORDER BY id ASC').all();

  const liveSummaries = getRegistrationLiveMailSummaries();
  const hasAnyMessage = (r) =>
    Boolean(String(r.kiosk_message || '').trim()) || (liveSummaries.get(Number(r.id))?.count || 0) > 0;

  const summary = {
    total: allRows.length,
    paired: allRows.filter((r) => Boolean(String(r.nfc_uid || '').trim())).length,
    unpaired: allRows.filter((r) => !String(r.nfc_uid || '').trim()).length,
    checkedIn: allRows.filter((r) => Boolean(String(r.checked_in_at || '').trim())).length,
    tshirtPickedUp: allRows.filter((r) => Boolean(String(r.tshirt_picked_up_at || '').trim())).length,
    withMessage: allRows.filter(hasAnyMessage).length
  };

  let filtered = allRows;
  const normFilter = String(filter || 'all').trim();
  if (normFilter === 'paired') {
    filtered = filtered.filter((r) => Boolean(String(r.nfc_uid || '').trim()));
  } else if (normFilter === 'unpaired') {
    filtered = filtered.filter((r) => !String(r.nfc_uid || '').trim());
  } else if (normFilter === 'checked_in' || normFilter === 'checkedIn') {
    filtered = filtered.filter((r) => Boolean(String(r.checked_in_at || '').trim()));
  } else if (normFilter === 'tshirt_picked_up' || normFilter === 'tshirtPickedUp') {
    filtered = filtered.filter((r) => Boolean(String(r.tshirt_picked_up_at || '').trim()));
  } else if (normFilter === 'with_message' || normFilter === 'withMessage') {
    filtered = filtered.filter(hasAnyMessage);
  }

  const needle = fold(String(search || '').trim());
  if (needle) {
    const allowedSet = new Set(allowedColumns);
    filtered = filtered.filter((r) => {
      const seqStr = `#${r.seq_id || r.id} ${r.seq_id || ''}`;
      const uidStr = String(r.nfc_uid || '');
      return (
        fold(permittedName(r, allowedSet)).includes(needle) ||
        fold(seqStr).includes(needle) ||
        fold(uidStr).includes(needle)
      );
    });
  }

  const participants = filtered.map((r) => {
    const liveCount = liveSummaries.get(Number(r.id))?.count || 0;
    const rowWithCount = {
      ...r,
      live_message_count: liveCount || (String(r.kiosk_message || '').trim() ? 1 : 0)
    };
    return filterKioskParticipantRow(rowWithCount, allowedColumns);
  });
  return {
    summary,
    participants,
    rows: participants,
    total: participants.length
  };
}

/**
 * Generates a unique readable NFC UID (e.g. MC-A1B2C3D4) verified not to exist in registrations.
 * @returns {string}
 */
export function generateUniqueNfcUid() {
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = `MC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const taken = db.prepare('SELECT 1 FROM registrations WHERE LOWER(nfc_uid) = LOWER(?)').get(candidate);
    if (!taken) {
      return candidate;
    }
  }
  throw new Error('Nepodařilo se vygenerovat unikátní NFC UID.');
}

/**
 * Updates NFC UID, kiosk personal message, and/or check-in attendance for a participant inside tx() with audit logging.
 * @param {number} registrationId
 * @param {object} [options={}]
 * @returns {object}
 */
export function updateKioskData(registrationId, options = {}) {
  const {
    nfcUid,
    nfc_uid: nfcUidSnake,
    generateUid = false,
    generate_uid: generateUidSnake = false,
    kioskMessage,
    kiosk_message: kioskMessageSnake,
    checkedIn,
    checked_in: checkedInSnake,
    actor = 'Admin',
    allowedColumns = null
  } = options;

  const resolvedNfcUid = nfcUid !== undefined ? nfcUid : nfcUidSnake;
  const resolvedGenerateUid = Boolean(generateUid || generateUidSnake);
  const resolvedKioskMessage = kioskMessage !== undefined ? kioskMessage : kioskMessageSnake;
  const resolvedCheckedIn = checkedIn !== undefined ? checkedIn : checkedInSnake;

  const numId = Number(registrationId);
  return tx(() => {
    const existing = db.prepare('SELECT * FROM registrations WHERE id = ?').get(numId);
    if (!existing) {
      const err = new Error('Účastník nebyl nalezen.');
      err.status = 404;
      throw err;
    }

    const now = nowLocal();
    const label = `${existing.first_name || ''} ${existing.last_name || ''}`.trim() || `#${existing.seq_id || numId}`;

    let targetUid = resolvedNfcUid;
    if (resolvedGenerateUid === true) {
      targetUid = generateUniqueNfcUid();
    }

    if (targetUid !== undefined) {
      const cleanUid = String(targetUid ?? '').trim().slice(0, 120);
      if (cleanUid.toUpperCase() === 'GUEST') {
        const err = new Error('UID GUEST je vyhrazené pro kartu hosta na /kiosk.');
        err.status = 400;
        throw err;
      }
      if (cleanUid) {
        const collision = db
          .prepare('SELECT id FROM registrations WHERE LOWER(nfc_uid) = LOWER(?) AND id != ?')
          .get(cleanUid, numId);
        if (collision) {
          const err = new Error('Toto NFC UID je již přiřazeno jinému účastníkovi.');
          err.status = 409;
          throw err;
        }
      }

      const oldUid = String(existing.nfc_uid ?? '');
      if (oldUid !== cleanUid) {
        db.prepare('UPDATE registrations SET nfc_uid = ?, updated_at = ? WHERE id = ?').run(cleanUid, now, numId);
        audit({
          actor,
          action: 'update',
          registrationId: numId,
          field: 'nfc_uid',
          oldValue: oldUid,
          newValue: cleanUid,
          note: `${label}: NFC UID (${oldUid || 'prázdné'} → ${cleanUid || 'prázdné'})`
        });
      }
    }

    if (resolvedKioskMessage !== undefined) {
      const cleanMsg = String(resolvedKioskMessage ?? '').trim().slice(0, 500);
      const oldMsg = String(existing.kiosk_message ?? '');
      // Kdo současný text nevidí, nesmí z chybějícího zápisu poznat, že ho uhodl (ADR-003).
      const isHidden = !canSeeKioskMessage(existing, allowedColumns);
      if (oldMsg !== cleanMsg || isHidden) {
        db.prepare('UPDATE registrations SET kiosk_message = ?, updated_at = ? WHERE id = ?').run(cleanMsg, now, numId);
        audit({
          actor,
          action: 'update',
          registrationId: numId,
          field: 'kiosk_message',
          oldValue: oldMsg,
          newValue: cleanMsg,
          note: `${label}: Osobní vzkaz na kiosek`
        });
      }
      upsertKioskSingleMessage({ registrationId: numId, message: cleanMsg, actor, allowRepeat: isHidden });
    }

    if (resolvedCheckedIn !== undefined) {
      const oldCheckIn = String(existing.checked_in_at ?? '');
      const nextCheckIn = resolvedCheckedIn ? (oldCheckIn || now) : '';
      if (oldCheckIn !== nextCheckIn) {
        db.prepare('UPDATE registrations SET checked_in_at = ?, updated_at = ? WHERE id = ?').run(nextCheckIn, now, numId);
        audit({
          actor,
          action: 'update',
          registrationId: numId,
          field: 'checked_in_at',
          oldValue: oldCheckIn,
          newValue: nextCheckIn,
          note: `${label}: Prezence Check-in (${nextCheckIn ? 'Dorazil' : 'Zrušeno'})`
        });
      }
    }

    const updated = db.prepare('SELECT * FROM registrations WHERE id = ?').get(numId);
    return filterKioskParticipantRow(updated, allowedColumns);
  });
}

function normalizeScannedUid(rawUid) {
  const str = String(rawUid ?? '').trim();
  const match = str.match(/[?&]uid=([^&#\s]+)/i);
  if (!match?.[1]) return str;
  try { return decodeURIComponent(match[1]).trim(); } catch { return match[1].trim(); }
}

/**
 * Reception desk quick scanner: finds a participant by NFC UID and marks them as checked-in inside tx().
 * @param {string} uid
 * @param {{ actor?: string, allowedColumns?: string[]|null }} [options={}]
 * @returns {{ participant: object, alreadyCheckedIn: boolean }}
 */
export function scanAndCheckInByUid(uid, { actor = 'Recepce', allowedColumns = null } = {}) {
  const cleanUid = normalizeScannedUid(uid);
  if (!cleanUid) {
    const err = new Error('Zadejte nebo načtěte kód NFC visačky (uid).');
    err.status = 400;
    throw err;
  }

  return tx(() => {
    const existing = db
      .prepare("SELECT * FROM registrations WHERE LOWER(nfc_uid) = LOWER(?) AND nfc_uid != '' LIMIT 1")
      .get(cleanUid);

    if (!existing) {
      const err = new Error('Visačka s tímto NFC UID není spárovaná s žádným účastníkem.');
      err.status = 404;
      throw err;
    }

    const alreadyCheckedIn = Boolean(String(existing.checked_in_at || '').trim());
    if (!alreadyCheckedIn) {
      const now = nowLocal();
      const label = `${existing.first_name || ''} ${existing.last_name || ''}`.trim() || `#${existing.seq_id || existing.id}`;
      db.prepare('UPDATE registrations SET checked_in_at = ?, updated_at = ? WHERE id = ?').run(now, now, existing.id);
      audit({
        actor,
        action: 'update',
        registrationId: existing.id,
        field: 'checked_in_at',
        oldValue: '',
        newValue: now,
        note: `${label}: Recepční NFC Check-in (${cleanUid})`
      });
    }

    const updated = db.prepare('SELECT * FROM registrations WHERE id = ?').get(existing.id);
    return {
      participant: filterKioskParticipantRow(updated, allowedColumns),
      alreadyCheckedIn
    };
  });
}

/**
 * Seeds two realistic demo participants with paired NFC UIDs (`MC-A1B2C3D4`, `MC-DEMO2026`)
 * inside tx() if and only if the registrations table is completely empty (for fresh cloud previews).
 * @returns {{ seeded: boolean, count: number, ids: number[] }}
 */
export function seedDemoParticipantsIfEmpty() {
  return tx(() => {
    const existingCount = db.prepare('SELECT COUNT(*) AS cnt FROM registrations').get()?.cnt || 0;
    if (existingCount > 0) {
      return { seeded: false, count: 0, ids: [] };
    }

    const now = nowLocal();
    const demoRecords = [
      {
        uid: 'MC-A1B2C3D4',
        checkedInAt: now,
        message: 'Vítej na Mission Campu 2026! Zastav se na recepci pro stravenky a klíče od pokoje.',
        data: {
          first_name: 'Eliška',
          last_name: 'Novotná',
          email: 'eliska.demo@mc2026.local',
          phone: '+420 777 100 201',
          birth_date: '2002-04-15',
          gender: 'Žena',
          city: 'Ostrava',
          zip: '702 00',
          participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
          ticket_type: 'Standard',
          payment_status: 'Zaplaceno',
          workshop_group: 'Skupina 1',
          ws_block1: 'Síla biblického příběhu - Jana Polehna',
          ws_block2: 'Jak svědčit v práci a ve škole - Petr Horák',
          ws_block3: 'Chvály a modlitební život - MC Worship',
          diet: 'Vegetariánská/Veganská',
          lunch_friday: 'Mac and cheese',
          lunch_sunday: 'Lasagne s boloňskou omáčkou, salát',
          meals: 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S)',
          accommodation: 'Ano',
          accommodation_house: 'Hotel Rada',
          accommodation_bed: 'Pokoj 01 / Lůžko 1',
          stay_dates: '3. 6. 2026 – 6. 6. 2026',
          tshirt_wanted: 'Ano',
          tshirt_size: 'M',
          tshirt_color: 'Zelené',
          small_group_pref: 'Ano - skupinku si vyberu sám',
          team_role: 'Žádný'
        }
      },
      {
        uid: 'MC-DEMO2026',
        checkedInAt: '',
        message: 'Tvůj pokoj je připravený v Domově mládeže. Přejeme požehnaný čas na campu!',
        data: {
          first_name: 'Jakub',
          last_name: 'Dvořák',
          email: 'jakub.demo@mc2026.local',
          phone: '+420 777 200 302',
          birth_date: '2000-09-21',
          gender: 'Muž',
          city: 'Brno',
          zip: '602 00',
          participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
          ticket_type: 'Student',
          payment_status: 'Zaplaceno',
          workshop_group: 'Skupina 2',
          ws_block1: 'Proč (ne)dat život Bohu do rukou - Pavel Novotný',
          ws_block5: 'Misie v digitálním věku - Lukáš Marek',
          diet: 'Bez omezení',
          lunch_friday: 'Švédské kuličky, bramborová kaše, hrášek',
          lunch_sunday: 'Irský stew (bramborový guláš)',
          meals: 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S)',
          accommodation: 'Ano',
          accommodation_house: 'Domov mládeže – SŠ prof. Zdeňka Matějčka',
          accommodation_bed: 'Pokoj 01 / Lůžko 1',
          stay_dates: '3. 6. 2026 – 6. 6. 2026',
          tshirt_wanted: 'Ano',
          tshirt_size: 'L',
          tshirt_color: 'Bílé',
          small_group_pref: 'Ano - chci být náhodně přiřazen',
          team_role: 'Žádný'
        }
      }
    ];

    const ids = [];
    for (const demo of demoRecords) {
      const id = insertRegistration(demo.data, { gdpr: 'Ano', formId: 1, createdAt: now });
      db.prepare('UPDATE registrations SET nfc_uid = ?, checked_in_at = ?, kiosk_message = ? WHERE id = ?').run(
        demo.uid,
        demo.checkedInAt,
        demo.message,
        id
      );
      ids.push(id);
    }

    audit({
      actor: 'Systém (Cloud Demo)',
      action: 'seed',
      note: 'Vloženi 2 demo účastníci s NFC visačkami (MC-A1B2C3D4, MC-DEMO2026)'
    });

    return { seeded: true, count: ids.length, ids };
  });
}
