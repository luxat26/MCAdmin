// =============================================================================
//  Win98 Admin Module: Hlídač dopadu zrušení workshopu (issue #145, epic #140)
//  Před archivací workshopu / termínu s přihlášenými ukáže počty po blocích
//  (jen čísla, ADR-003) a nabídne 1-klik filtr dotčeného bloku do Pošty.
// =============================================================================

import { adminState, escapeHtml, showActionToast } from '../core/index.js';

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
 * Bloky, které smí uživatel oslovit v Poště: potřebuje canEmail a právo na sloupec bloku,
 * jinak by server filtr zahodil a Pošta by cílila na všechny.
 * @param {{ blocks: Array<{ fieldKey: string }> }} impact
 * @param {{ permissions?: object }|null} user
 * @param {string[]} availableColumns
 */
export function mailableImpactBlocks(impact, user, availableColumns = []) {
  const p = user?.permissions || {};
  if (!p.superadmin && !p.canEmail) return [];
  return (impact?.blocks || []).filter((b) => p.superadmin || availableColumns.includes(b.fieldKey));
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
    : '<p class="catalog-dialog-text">Oslovení v Poště vyžaduje oprávnění k Poště a ke sloupci bloku.</p>';
  return `
    <div class="catalog-warn">⚠️ Na <b>„${escapeHtml(name)}“</b> je přihlášeno celkem <b>${Number(impact.totalAffected)}</b> přihlášek.
      Po archivaci zmizí z nabídky, ale účastníkům zůstane vybraný a měli by si zvolit náhradu.</div>
    <div style="margin:6px 0;">${rows}</div>
    ${hint}`;
}

/**
 * Nastaví v adminState filtr dotčeného bloku, načte všechny odpovídající registrace
 * a přepne do Pošty s cílením na vyfiltrované účastníky.
 * @param {{ fieldKey: string, blockCode: string, count: number, values: string[] }} block
 */
export async function openMailForImpactBlock(block) {
  adminState.columnFilters = buildImpactMailFilters(block);
  adminState.currentPage = 1;
  adminState.currentPageSize = 'all';
  adminState.selectedRegistrationIds.clear();
  adminState.onlySelectedFilterActive = false;
  const pageSize = document.getElementById('pageSizeSelect');
  if (pageSize) pageSize.value = 'all';
  window.closeCatalogsWindow?.();
  await window.switchToTab?.('email');
  await window.loadRegistrations?.();
  const radio = document.querySelector('input[name="emailTargetMode"][value="filtered"]');
  if (radio) radio.checked = true;
  window.updateEmailRecipientTargets?.();
  showActionToast(`Pošta: vyfiltrováni účastníci workshopu v ${block.blockCode || block.fieldKey} (${block.count})`);
}

/**
 * Tlačítka varovného dialogu pro sdílený dialog Číselníků.
 * @param {(archived: boolean) => Promise<void>} archive
 * @param {Array<{ fieldKey: string }>} mailable
 */
export function impactDialogButtons(archive, mailable) {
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
        await openMailForImpactBlock(block).catch((err) => showActionToast(`Archivováno, ale Poštu se nepodařilo otevřít: ${err.message}`, 'error'));
      },
    });
  }
  buttons.push({ label: 'Storno' });
  return buttons;
}
