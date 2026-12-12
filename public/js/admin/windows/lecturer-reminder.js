// =============================================================================
//  Win98 Admin Module: ✉️ Upomínka k registraci pro lektory „Celý MC“ (issue #280).
//  Náhled příjemců a odeslání ve sdíleném dialogu Číselníků.
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
import { openCatalogDialog } from './catalog-dialogs.js';

const API = '/api/admin/catalogs/lecturer-reminder';

/** Tlačítko vidí jen kdo smí upravovat číselníky i posílat e-maily. */
export function canSendLecturerReminder(detail) {
  const p = adminState.currentUser?.permissions || {};
  return detail?.slug === 'lecturers' && !!(p.superadmin || (p.canCatalogs && p.canEmail));
}

async function requestJson(url, options = {}) {
  const res = await apiFetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Chyba serveru (${res.status}).`);
  return data;
}

const personLabel = (p) => `${escapeHtml(p.name || 'Bez jména')}${p.email ? ` &lt;${escapeHtml(p.email)}&gt;` : ''}`;

function groupHtml(title, people) {
  if (!people.length) return '';
  return `<p class="catalog-dialog-text"><b>${escapeHtml(title)} (${people.length}):</b> ${people.map(personLabel).join(', ')}</p>`;
}

/**
 * Sestaví tělo dialogu z náhledu serveru.
 * @param {{ fullStayCount: number, simulation: boolean, recipients: object[], noEmail: object[], registered: object[], reminded: object[] }} preview
 * @returns {string}
 */
export function renderLecturerReminderPreview(preview) {
  const { recipients, noEmail, registered, reminded } = preview;
  const lead = recipients.length
    ? `Upomínku, ať se zaregistrují i běžnou přihláškou, dostane <b>${recipients.length}</b> z ${preview.fullStayCount} lektorů s volbou „Celý MC“.`
    : `Upomínku teď není komu poslat (lektorů s volbou „Celý MC“: ${preview.fullStayCount}).`;
  const list = recipients.length
    ? `<ul class="catalog-dialog-text">${recipients.map((p) => `<li>${personLabel(p)}${p.lang === 'en' ? ' – anglicky' : ''}</li>`).join('')}</ul>`
    : '';
  const sim = preview.simulation
    ? '<div class="catalog-warn">Pošta je v režimu simulace: e-maily se jen zaznamenají do historie, nic neodejde.</div>'
    : '';
  return `<p class="catalog-dialog-text">${lead}</p>${list}`
    + groupHtml('Už mají přihlášku', registered)
    + groupHtml('Upomínku už dostali', reminded)
    + groupHtml('Bez e-mailu (nevyplnili portál)', noEmail)
    + '<p class="catalog-dialog-text"><small>Text upravíte v E-mail → Šablony („Lektoři: upomínka k registraci“). Přihláška se páruje podle e-mailu.</small></p>'
    + sim;
}

/** Otevře náhled a po potvrzení upomínku odešle. @param {number} formId */
export async function openLecturerReminderDialog(formId) {
  let preview;
  try {
    preview = await requestJson(`${API}?formId=${Number(formId)}`);
  } catch (err) {
    showActionToast(err.message, 'error');
    return;
  }
  const count = preview.recipients.length;
  const buttons = count
    ? [{
      label: `✉️ Odeslat upomínku (${count})`,
      primary: true,
      onClick: async () => {
        const r = await requestJson(API, { method: 'POST', body: JSON.stringify({ formId: Number(formId) }) });
        const what = r.simulated ? `Simulace: zaznamenáno ${r.sent}` : `Odesláno ${r.sent}`;
        showActionToast(`${what} z ${r.total} upomínek${r.failed ? `, selhalo ${r.failed}` : ''}.`, r.failed ? 'error' : 'success');
      },
    }, { label: 'Storno' }]
    : [{ label: 'Zavřít', primary: true }];
  openCatalogDialog('Upomínka k registraci – lektoři', renderLecturerReminderPreview(preview), buttons);
}
