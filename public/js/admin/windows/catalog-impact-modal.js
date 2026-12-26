// =============================================================================
//  Win98 Admin Module: Hlídač dopadu zrušení workshopu (issue #145, epic #140)
//  Před archivací workshopu / termínu s přihlášenými ukáže počty po blocích
//  (jen čísla, ADR-003) a nabídne 1-klik filtr dotčeného bloku do Pošty.
// =============================================================================

import { adminState, escapeHtml, showActionToast, whenNavSettled } from '../core/index.js';
import { getUserPermissionsFlags } from './auth-session.js';
import { switchActiveForm, resetRegistrationsView, syncFormSelectors } from './forms-manager.js';

const IMPACT_SLUGS = new Set(['workshops', 'workshop_terms']);

/** Hlídá se dopad archivace řádku této tabulky? */
export function isImpactCatalog(detail) {
  return IMPACT_SLUGS.has(detail?.slug);
}

/**
 * Filtr sloupců registrací, který vybere přesně dotčené přihlášky jednoho bloku.
 * @param {{ fieldKey: string, values: string[] }} block
 */
export function buildImpactMailFilters(block) {
  return { [block.fieldKey]: { values: [...block.values] } };
}

/**
 * Bloky, které smí uživatel oslovit v Poště: potřebuje Administrativu, Poštu, sloupec e-mailu
 * a sloupec bloku. Bez sloupce bloku by se filtr zahodil a Pošta by cílila na všechny.
 * @param {{ blocks: Array<{ fieldKey: string }> }} impact
 * @param {{ permissions?: object }|null} user
 * @param {string[]} availableColumns
 */
export function mailableImpactBlocks(impact, user, availableColumns = []) {
  const flags = getUserPermissionsFlags(user);
  if (!flags.accessAdmin || !flags.canEmail || !availableColumns.includes('email')) return [];
  return (impact?.blocks || []).filter((b) => availableColumns.includes(b.fieldKey));
}

/**
 * Tělo varovného dialogu: rozpad počtů po blocích s výběrem bloku pro Poštu.
 * @param {string} name popisek archivovaného řádku
 * @param {{ totalAffected: number, blocks: Array<{ fieldKey: string, blockCode: string, label: string, count: number }> }} impact
 * @param {string[]} mailableKeys bloky, které lze oslovit v Poště
 */
export function renderImpactBodyHtml(name, impact, mailableKeys = []) {
  const firstMailable = impact.blocks.find((b) => mailableKeys.includes(b.fieldKey))?.fieldKey;
  const rows = impact.blocks.map((b) => {
    const allowed = mailableKeys.includes(b.fieldKey);
    return `
      <label class="catalog-impact-row" style="display:flex;gap:6px;align-items:center;padding:2px 0;">
        <input type="radio" name="catalogImpactBlock" value="${escapeHtml(b.fieldKey)}"${b.fieldKey === firstMailable ? ' checked' : ''}${allowed ? '' : ' disabled'}>
        <span><b>${escapeHtml(b.blockCode || b.fieldKey)}</b> – ${escapeHtml(b.label)}: <b>${Number(b.count)}</b> přihlášek</span>
      </label>`;
  }).join('');
  const hint = mailableKeys.length
    ? '<p class="catalog-dialog-text">Vyberte blok, jehož účastníky chcete oslovit v Poště (filtr se nastaví na jeden blok).</p>'
    : '<p class="catalog-dialog-text">Oslovení v Poště vyžaduje oprávnění k Administrativě, Poště, e-mailům a ke sloupci bloku.</p>';
  return `
    <div class="catalog-warn">⚠️ Na <b>„${escapeHtml(name)}“</b> je přihlášeno celkem <b>${Number(impact.totalAffected)}</b> přihlášek.
      Po archivaci zmizí z nabídky, ale účastníkům zůstane vybraný a měli by si zvolit náhradu.</div>
    <div style="margin:6px 0;">${rows}</div>
    ${hint}`;
}

/**
 * Otevře Poštu s cílením přesně na přihlášené v jednom bloku. Hledání, ostatní filtry, uložený pohled,
 * ruční výběr i stránkování by příjemce tiše zúžily, proto se zahodí.
 * @param {{ fieldKey: string, blockCode: string, count: number, values: string[] }} block
 * @param {number} formId ročník, za který se dopad počítal
 */
export async function openMailForImpactBlock(block, formId) {
  window.closeCatalogsWindow?.();
  await whenNavSettled(); // na mobilu by doběhnutí kroku zpět vrátilo záložku z Pošty na Registrace
  if (!(await window.switchToTab?.('email'))) return;
  switchActiveForm(formId);
  syncFormSelectors();
  resetRegistrationsView();
  const search = document.getElementById('searchInput');
  if (search) search.value = '';
  // Pošta bere adresy z načtených řádků, bez sloupce e-mailu by neměla koho oslovit.
  if (adminState.selectedColumns.length && !adminState.selectedColumns.includes('email')) {
    adminState.selectedColumns = [...adminState.selectedColumns, 'email'];
  }
  adminState.columnFilters = buildImpactMailFilters(block);
  adminState.currentPageSize = 'all';
  const pageSize = document.getElementById('pageSizeSelect');
  if (pageSize) pageSize.value = 'all';
  const radio = document.querySelector('input[name="emailTargetMode"][value="filtered"]');
  if (radio) radio.checked = true;
  window.updateEmailRecipientTargets?.();
  await window.loadRegistrations?.();
  window.renderEmailPreview?.();
  // Neúspěšné načtení ohlásí jen stavový řádek tabulky; `block.count` příjemců by pak nebyla pravda.
  const rows = adminState.currentRegistrations;
  if (!rows.length) throw new Error('účastníky se nepodařilo načíst');
  const targeted = rows.filter((r) => r.email?.trim()).length;
  const missing = rows.length - targeted;
  showActionToast(`Pošta: vyfiltrováni účastníci workshopu v ${block.blockCode || block.fieldKey} (${targeted}${missing ? `, bez e-mailu ${missing}` : ''})`);
}

/**
 * Tlačítka varovného dialogu pro sdílený dialog Číselníků.
 * @param {(archived: boolean) => Promise<void>} archive
 * @param {Array<{ fieldKey: string }>} mailable
 * @param {number} formId ročník, za který se dopad počítal
 */
export function impactDialogButtons(archive, mailable, formId) {
  const buttons = [{ label: 'Jen archivovat', primary: !mailable.length, onClick: () => archive(true) }];
  if (mailable.length) {
    buttons.push({
      label: '✉️ Archivovat a oslovit v Poště',
      primary: true,
      onClick: async () => {
        const key = document.querySelector('input[name="catalogImpactBlock"]:checked')?.value;
        const block = mailable.find((b) => b.fieldKey === key) || mailable[0];
        await archive(true);
        // Dialog se při přechodu zavře, chybu proto hlásí toast (archivace už proběhla).
        await openMailForImpactBlock(block, formId).catch((err) => showActionToast(`Archivováno, ale příjemci v Poště nejsou připraveni: ${err.message}`, 'error'));
      },
    });
  }
  buttons.push({ label: 'Storno' });
  return buttons;
}
