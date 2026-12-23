// =============================================================================
//  Layer 2 Service: místa ve společných místnostech při zápisu správcem a po návratu v čase (#477)
//  Veřejná registrace: checkAccommodationChoice() v catalog-options.service.js.
// =============================================================================

import { audit, getForm, getRegistration, updateRegistrationField } from '../db.js';
import { listOccupiedBeds } from '../db/repos/catalog-usage.repo.js';
import { findSharedPlace } from '../domain/shared-room.js';
import { getAccommodationConfigs } from './catalog-options.service.js';

const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

const placeOf = (formId, rec, fieldsConfig) => findSharedPlace(
  getAccommodationConfigs(formId, fieldsConfig || {}), rec.accommodation_house, rec.accommodation_bed,
  listOccupiedBeds(formId).filter((r) => r.id !== rec.id),
);

/**
 * Doplní do změn správce volné místo ve společné místnosti; plná místnost jen varuje, správce smí přeplnit.
 * Volat uvnitř tx() před zápisem.
 * @param {number} formId
 * @param {Record<string, string>} changes nové hodnoty; `accommodation_bed` se případně přepíše
 * @param {Record<string, string>|null} previous dosavadní záznam (u nové registrace null)
 * @param {Record<string, object>} [fieldsConfig]
 * @returns {string[]} varování
 */
export function assignSharedPlace(formId, changes, previous = null, fieldsConfig = {}) {
  const next = { ...previous, ...changes };
  if (!next.accommodation_house || !next.accommodation_bed) return [];
  if (previous && ['accommodation_house', 'accommodation_bed'].every((k) => sameText(next[k], previous[k]))) return [];
  const place = placeOf(formId, next, fieldsConfig);
  if (!place) return [];
  if (!place.hasOwnPlace) changes.accommodation_bed = place.freeLabel;
  return place.isFull ? [`Místnost „${place.roomName}“ je plná (${place.count}/${place.capacity}). Účastník byl ubytován nad kapacitu.`] : [];
}

/**
 * Po návratu v čase: obnovený účastník, jehož číslo místa mezitím dostal někdo jiný, dostane jiné. Volat uvnitř tx().
 * @param {number[]} registrationIds
 * @param {string} actor
 */
export function resettleSharedPlaces(registrationIds, actor) {
  for (const id of new Set((registrationIds || []).filter(Boolean))) {
    const rec = getRegistration(id);
    if (!rec?.accommodation_house || !rec.accommodation_bed) continue;
    const place = placeOf(rec.form_id, rec, getForm(rec.form_id)?.fieldsConfig);
    if (!place || place.hasOwnPlace) continue;
    updateRegistrationField(rec.id, 'accommodation_bed', place.freeLabel);
    audit({
      actor, action: 'update', registrationId: rec.id, field: 'accommodation_bed', oldValue: rec.accommodation_bed, newValue: place.freeLabel,
      note: 'Místo ve společné místnosti mezitím dostal jiný účastník.',
    });
  }
}
