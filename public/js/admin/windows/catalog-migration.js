// =============================================================================
//  Win98 Admin Module: dialog „Migrace hodnot“ okna Číselníky (epic #102, PR4)
//  Náhled mapování dnešních hodnot registrací („Název - Lektor“) na položky
//  číselníků, provedení a vrácení migrace. Závislosti okna dostává parametrem
//  (stejně jako catalog-columns.js), aby nevznikl cyklický import.
// =============================================================================

import { escapeHtml, showActionToast } from '../core/index.js';

export const MIGRATION_STATUS_LABELS = {
  ok: 'beze změny',
  auto: 'automaticky',
  suggest: 'návrh – zkontrolujte',
  orphan: 'sirotek'
};

/**
 * @typedef {object} CatalogMigrationContext
 * @property {string} api základ URL /api/admin/catalogs
 * @property {boolean} isSuperadmin provést / vrátit smí jen superadmin
 * @property {(title: string, body: string, buttons: object[]) => void} openDialog
 * @property {(message: string) => void} warn
 * @property {(url: string, options?: object) => Promise<any>} request
 * @property {() => Promise<void>} refresh znovu načte okno Číselníky
 */

/**
 * Řádky k rozhodnutí: hodnoty, které mají registrace a nejsou beze změny.
 * @param {{ values: Array<{ value: string, count: number, status: string }> }} field
 */
export function migrationRowsToShow(field) {
  return field.values.filter((v) => v.status !== 'ok' && v.count > 0);
}

/** Popis stavu migrace pro hlavičku dialogu. */
export function describeMigrationState(state, live) {
  if (state?.status === 'applied') return `Migrace proběhla ${state.appliedAt} (${state.appliedBy}), přepsáno ${state.changed} hodnot. Formulář čte z číselníků.`;
  if (state?.status === 'reverted') return `Migrace byla vrácena ${state.revertedAt} (${state.revertedBy}). Formulář ${live ? 'čte z číselníků' : 'používá ruční seznamy'}.`;
  return `Migrace zatím neproběhla. Formulář ${live ? 'čte z číselníků' : 'používá ruční seznamy'}.`;
}

function targetSelectHtml(field, row) {
  const selected = row.status === 'orphan' ? '' : row.target;
  const opts = field.options.map((o) => `<option value="${escapeHtml(o)}" ${o === selected ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('');
  return `<select class="win-input" data-mig-field="${escapeHtml(field.key)}" data-mig-value="${escapeHtml(row.value)}" aria-label="Cíl pro hodnotu ${escapeHtml(row.value)}">
    <option value="" ${selected ? '' : 'selected'}>(ponechat beze změny)</option>${opts}</select>`;
}

function fieldSectionHtml(field, locked) {
  const rows = migrationRowsToShow(field);
  if (!rows.length) return '';
  return `<fieldset class="catalog-mig-field"><legend>${escapeHtml(field.label)}</legend>
    <div class="win-table-container catalog-mig-table"><table class="win-table" data-no-sort>
      <thead><tr><th>Dnešní hodnota</th><th>Registrací</th><th>Stav</th><th>Nová hodnota</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="catalog-mig-${r.status}">
        <td>${escapeHtml(r.value)}</td><td class="catalog-mig-count">${r.count}</td>
        <td>${escapeHtml(MIGRATION_STATUS_LABELS[r.status] || r.status)}</td>
        <td>${locked ? escapeHtml(r.target || '—') : targetSelectHtml(field, r)}</td></tr>`).join('')}</tbody>
    </table></div></fieldset>`;
}

/** Tělo dialogu z odpovědi GET /migration. */
export function migrationDialogBody(preview, { isSuperadmin = false } = {}) {
  const applied = preview.state?.status === 'applied';
  const s = preview.summary || {};
  const sections = preview.fields.map((f) => fieldSectionHtml(f, applied || !isSuperadmin)).join('');
  const templates = preview.templates?.length
    ? `<div class="catalog-warn">Šablony s proměnnou <code>{{ws_block…}}</code>: ${preview.templates.map((t) => `${escapeHtml(t.kind)} „${escapeHtml(t.name)}“`).join(', ')}. Po migraci v nich nebude jméno lektora – použijte <code>{{ws_block1_lektor}}</code>, <code>{{ws_block1_mistnost}}</code>, <code>{{ws_block1_cas}}</code>.</div>`
    : '';
  const bedsWarn = preview.beds?.issues?.length
    ? `<div class="catalog-warn">Ubytování – neplatná nebo obsazená lůžka (${Number(preview.beds.orphanCount) || 0}×): ${preview.beds.issues.map((b) => `${escapeHtml(b.house)} · ${escapeHtml(b.bed)} (${Number(b.count) || 0}×)`).join(', ')}.</div>`
    : '';
  return `
    <p class="catalog-dialog-text"><b>${escapeHtml(describeMigrationState(preview.state, preview.live))}</b></p>
    <p class="catalog-dialog-text">Hodnoty v registracích: ${s.ok || 0} beze změny · ${s.auto || 0} automaticky · ${s.suggest || 0} návrhů · ${s.orphan || 0} sirotků.
      Návrhy zkontrolujte, sirotkům vyberte cíl nebo je nechte beze změny. Staré názvy se uloží jako aliasy, takže je formulář dál přijme.</p>
    ${templates}
    ${bedsWarn}
    ${sections || '<p class="catalog-dialog-text">Všechny hodnoty odpovídají číselníkům.</p>'}
    ${isSuperadmin ? '' : '<div class="catalog-info">Migraci může provést nebo vrátit jen superadmin.</div>'}`;
}

/** Volby z výběrů v dialogu: { pole: { původní hodnota: cíl } }. */
export function readMigrationChoices(root) {
  const choices = {};
  root.querySelectorAll('select[data-mig-field]').forEach((sel) => {
    const key = sel.dataset.migField;
    (choices[key] ||= {})[sel.dataset.migValue] = sel.value;
  });
  return choices;
}

/** Tlačítko, které akci provede až na druhé kliknutí (bez blokujícího confirm()). */
function armedButton(label, warnText, ctx, action) {
  let armed = false;
  return {
    label,
    primary: true,
    onClick: async () => {
      if (!armed) {
        armed = true;
        ctx.warn(warnText);
        return false;
      }
      try {
        await action();
      } catch (err) {
        armed = false; // po chybě (např. 409) je potřeba znovu potvrdit
        throw err;
      }
      return undefined;
    }
  };
}

/**
 * Načte náhled a otevře dialog Migrace hodnot.
 * @param {CatalogMigrationContext} ctx
 */
export async function showCatalogMigrationDialog(ctx) {
  const preview = await ctx.request(`${ctx.api}/migration`);
  const applied = preview.state?.status === 'applied';
  const buttons = [];
  if (ctx.isSuperadmin && applied) {
    buttons.push(armedButton('↩️ Vrátit migraci',
      'Hodnoty v registracích se vrátí podle snapshotu a formulář přejde na ruční seznamy. Pro potvrzení klikněte znovu.', ctx, async () => {
        const res = await ctx.request(`${ctx.api}/migration/revert`, { method: 'POST', body: '{}' });
        showActionToast(`Migrace vrácena, obnoveno ${res.restored} hodnot`);
        await ctx.refresh();
      }));
  } else if (ctx.isSuperadmin) {
    buttons.push(armedButton('▶️ Provést migraci',
      'Nejdřív se vytvoří záloha DB, pak se v jedné transakci přepíšou hodnoty a zapne se čtení formuláře z číselníků. Pro potvrzení klikněte znovu.', ctx, async () => {
        const choices = readMigrationChoices(document.getElementById('catalogDialogBody'));
        const res = await ctx.request(`${ctx.api}/migration/apply`, { method: 'POST', body: JSON.stringify({ choices }) });
        showActionToast(`Migrace hotová: ${res.changed} hodnot u ${res.registrations} registrací`);
        await ctx.refresh();
      }));
  }
  buttons.push({ label: 'Zavřít', primary: !buttons.length });
  ctx.openDialog('Migrace hodnot na číselníky', migrationDialogBody(preview, ctx), buttons);
}
