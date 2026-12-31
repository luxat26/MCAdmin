// =============================================================================
//  Win98 Admin Module: dialog Sloupce okna Číselníky (epic #102)
//  Vyjmuto z windows/catalogs.js kvůli limitu 600 řádků. Závislosti okna
//  (dialog, API, refresh) dostává parametrem, aby nevznikl cyklický import.
// =============================================================================

import { escapeHtml, showActionToast } from '../core/index.js';

/**
 * @typedef {object} CatalogColumnsContext
 * @property {object} detail aktuální tabulka (columns, id, name)
 * @property {object[]} list přehled všech tabulek
 * @property {(column: object) => string} describe popis typu sloupce
 * @property {Record<string, string>} typeLabels
 * @property {string} api základ URL /api/admin/catalogs
 * @property {(title: string, body: string, buttons: object[]) => void} openDialog
 * @property {(message: string) => void} warn
 * @property {(url: string, options?: object) => Promise<any>} request
 * @property {() => Promise<void>} refresh znovu načte okno
 * @property {() => Promise<void>} reopen znovu otevře tento dialog
 */

function columnsDialogBody({ detail, list, describe, typeLabels }) {
  const rows = detail.columns.map((c) => `
    <tr>
      <td>${c.locked ? `🔒 ${escapeHtml(c.label)}` : `<input type="text" class="win-input" data-col-label="${c.id}" value="${escapeHtml(c.label)}" aria-label="Název sloupce" maxlength="80">`}</td>
      <td>${escapeHtml(describe(c))}</td>
      <td class="catalog-col-actions">${c.locked ? '<span class="catalog-muted">systémový</span>' : `
        <button type="button" class="win-btn" data-col-rename="${c.id}">Přejmenovat</button>
        <button type="button" class="win-btn" data-col-delete="${c.id}">Odebrat</button>`}</td>
    </tr>`).join('');
  const targets = list.filter((x) => x.id !== detail.id).map((x) => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join('');
  return `
    <div class="win-table-container catalog-col-table"><table class="win-table" data-no-sort><thead><tr><th>Sloupec</th><th>Typ</th><th>Akce</th></tr></thead><tbody>${rows}</tbody></table></div>
    <fieldset class="win-fieldset"><legend class="win-legend">Přidat sloupec</legend>
      <div class="catalog-col-add">
        <input type="text" class="win-input" id="catalogNewColLabel" placeholder="Např. Potřebuje plátno" aria-label="Název nového sloupce" maxlength="80">
        <select class="win-select" id="catalogNewColType" aria-label="Typ sloupce">
          ${Object.entries(typeLabels).map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join('')}
        </select>
        <input type="text" class="win-input" id="catalogNewColOptions" placeholder="Možnosti oddělené čárkou" aria-label="Možnosti výběru" style="display:none">
        <select class="win-select" id="catalogNewColTarget" aria-label="Cílová tabulka" style="display:none">${targets}</select>
        <label class="win-checkbox-label" id="catalogNewColMultiWrap" style="display:none"><input type="checkbox" class="win-checkbox" id="catalogNewColMulti"><span>více hodnot</span></label>
        <button type="button" class="win-btn" id="catalogNewColAdd">➕ Přidat</button>
      </div>
    </fieldset>`;
}

function wireColumnsDialog({ detail, api, warn, request, refresh, reopen }) {
  const body = document.getElementById('catalogDialogBody');
  const typeSel = document.getElementById('catalogNewColType');
  const syncType = () => {
    const t = typeSel.value;
    document.getElementById('catalogNewColOptions').style.display = t === 'select' ? '' : 'none';
    document.getElementById('catalogNewColTarget').style.display = t === 'link' ? '' : 'none';
    document.getElementById('catalogNewColMultiWrap').style.display = t === 'link' ? '' : 'none';
  };
  typeSel.addEventListener('change', syncType);
  syncType();

  let isRunning = false;
  const setButtonsDisabled = (disabled) => body.querySelectorAll('button').forEach((b) => { b.disabled = disabled; });
  const run = async (action, okMessage) => {
    if (isRunning) return;
    isRunning = true;
    setButtonsDisabled(true);
    warn('');
    try {
      await action();
      showActionToast(okMessage);
      await refresh();
      await reopen();
    } catch (err) {
      warn(err.message);
    } finally {
      isRunning = false;
      setButtonsDisabled(false);
    }
  };
  document.getElementById('catalogNewColAdd').addEventListener('click', () => run(() => request(`${api}/${detail.id}/columns`, {
    method: 'POST',
    body: JSON.stringify({
      label: document.getElementById('catalogNewColLabel').value,
      type: typeSel.value,
      options: document.getElementById('catalogNewColOptions').value,
      linkCatalogId: Number(document.getElementById('catalogNewColTarget').value) || null,
      multi: document.getElementById('catalogNewColMulti').checked
    })
  }), 'Sloupec přidán'));
  body.querySelectorAll('[data-col-rename]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.colRename;
    const label = body.querySelector(`[data-col-label="${id}"]`).value;
    run(() => request(`${api}/${detail.id}/columns/${id}`, { method: 'PATCH', body: JSON.stringify({ label }) }), 'Sloupec přejmenován');
  }));
  body.querySelectorAll('[data-col-delete]').forEach((b) => b.addEventListener('click', () => {
    if (!b.dataset.armed) {
      b.dataset.armed = '1';
      b.textContent = 'Opravdu odebrat?';
      warn('Odebráním sloupce zmizí jeho hodnoty ze všech záznamů (kopie zůstane v audit logu). Pro potvrzení klikněte znovu.');
      return;
    }
    run(() => request(`${api}/${detail.id}/columns/${b.dataset.colDelete}`, { method: 'DELETE' }), 'Sloupec odebrán');
  }));
}

/**
 * Otevře dialog Sloupce pro aktuální tabulku.
 * @param {CatalogColumnsContext} ctx
 */
export function showCatalogColumnsDialog(ctx) {
  ctx.openDialog(`Sloupce – ${ctx.detail.name}`, columnsDialogBody(ctx), [{ label: 'Zavřít', primary: true }]);
  wireColumnsDialog(ctx);
}
