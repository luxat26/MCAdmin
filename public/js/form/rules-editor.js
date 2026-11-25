// ==========================================================================
//  Form Studio – editor podmínek formuláře (issue #121, PR3)
//  Pravidlo = Když [otázka] [porovnání] [hodnota] → akce (skrýt / skrýt sekci / vyplnit).
//  Ukládá se samostatně přes PUT /api/admin/forms/:id/rules (validuje server).
// ==========================================================================

import { FORM_SECTIONS } from '../shared/form-rules.js';

const OP_LABELS = { eq: 'je', neq: 'není', in: 'je jedna z', contains: 'obsahuje', empty: 'je prázdné', not_empty: 'je vyplněné' };
const ACTION_LABELS = { hide: 'Skrýt otázky', hide_section: 'Skrýt celou sekci', set: 'Vyplnit otázku' };
const VALUELESS = new Set(['empty', 'not_empty']);

const state = { formId: null, slug: '', loadedFor: null, rules: [], fields: [], canEdit: false, dirty: false, error: '' };

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function optionsOf(key) {
  const f = state.fields.find((x) => x.key === key);
  if (!f) return [];
  if (f.type === 'bool') return ['Ano', 'Ne'];
  return Array.isArray(f.options) ? f.options : [];
}

function fieldOptionsHtml(selected) {
  return state.fields.map((f) => `<option value="${esc(f.key)}" ${f.key === selected ? 'selected' : ''}>${esc(f.label || f.key)}${f.enabled ? '' : ' (vypnuto)'}</option>`).join('');
}

function valueControl(key, value, act, { multiple = false } = {}) {
  const opts = optionsOf(key);
  const dis = state.canEdit ? '' : 'disabled';
  if (!opts.length) {
    const text = Array.isArray(value) ? value.join(', ') : (value ?? '');
    const hint = multiple ? 'hodnoty oddělte čárkou' : 'hodnota';
    return `<input type="text" class="win-input" data-act="${act}" value="${esc(text)}" placeholder="${hint}" style="width: 180px;" ${dis}>`;
  }
  const chosen = new Set((Array.isArray(value) ? value : [value]).map(String));
  const extra = [...chosen].filter((v) => v && !opts.includes(v));
  const all = [...opts, ...extra];
  const blank = multiple ? '' : '<option value="">– vyberte –</option>';
  return `<select class="win-select" data-act="${act}" ${multiple ? `multiple size="${Math.min(4, all.length)}"` : ''} style="max-width: 240px;" ${dis}>${blank}${all.map((o) => `<option value="${esc(o)}" ${chosen.has(String(o)) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
}

function actionHtml(a, ai) {
  const dis = state.canEdit ? '' : 'disabled';
  const typeSel = `<select class="win-select" data-act="action-type" ${dis}>${Object.entries(ACTION_LABELS).map(([k, l]) => `<option value="${k}" ${k === a.action ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  let params = '';
  if (a.action === 'hide') {
    const chosen = new Set(a.fields || []);
    params = `<select class="win-select" data-act="hide-fields" multiple size="4" style="min-width: 220px;" ${dis}>${state.fields.map((f) => `<option value="${esc(f.key)}" ${chosen.has(f.key) ? 'selected' : ''}>${esc(f.label || f.key)}</option>`).join('')}</select>
      <span style="font-size: 10px; color: #555;">Ctrl+klik = více otázek</span>`;
  } else if (a.action === 'hide_section') {
    params = `<select class="win-select" data-act="section" ${dis}>${FORM_SECTIONS.map((s) => `<option value="${esc(s.id)}" ${s.id === a.section ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select>`;
  } else if (a.action === 'set') {
    params = `<select class="win-select" data-act="set-field" ${dis}>${fieldOptionsHtml(a.field)}</select>
      <b>na</b> ${valueControl(a.field, a.value, 'set-value')}
      <label style="font-size: 11px;" title="Zamčeno: hodnota se vyplní a účastník ji nezmění. Bez zámku se jen předvyplní.">
        <input type="checkbox" class="win-checkbox" data-act="set-lock" ${a.lock ? 'checked' : ''} ${dis}> 🔒 zamknout</label>`;
  }
  return `<div class="rules-action" data-ai="${ai}" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 4px 0 0 24px;">
    <span>→</span>${typeSel}${params}
    ${state.canEdit ? `<button type="button" class="win-btn" data-act="del-action" title="Odebrat akci" style="padding: 0 6px;">✕</button>` : ''}
  </div>`;
}

function ruleHtml(rule, ri) {
  const dis = state.canEdit ? '' : 'disabled';
  const leaf = rule.when && rule.when.field !== undefined;
  const whenHtml = leaf
    ? `<select class="win-select" data-act="when-field" ${dis}>${fieldOptionsHtml(rule.when.field)}</select>
       <select class="win-select" data-act="when-op" ${dis}>${Object.entries(OP_LABELS).map(([k, l]) => `<option value="${k}" ${k === rule.when.op ? 'selected' : ''}>${l}</option>`).join('')}</select>
       ${VALUELESS.has(rule.when.op) ? '' : valueControl(rule.when.field, rule.when.value, 'when-value', { multiple: rule.when.op === 'in' })}`
    : '<i>Složená podmínka (A + B) – úprava přijde později.</i>';
  return `<div class="rules-card" data-ri="${ri}" style="border: 1px solid #7f9db9; background: ${rule.enabled === false ? '#f2f2f2' : '#fff'}; padding: 6px; margin-bottom: 6px;">
    <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
      <label style="font-size: 11px;"><input type="checkbox" class="win-checkbox" data-act="toggle" ${rule.enabled === false ? '' : 'checked'} ${dis}> Zapnuto</label>
      <b>Když</b> ${whenHtml}
      ${state.canEdit ? `<button type="button" class="win-btn" data-act="del-rule" style="margin-left: auto;" title="Smazat podmínku (do uložení lze vrátit znovunačtením)">🗑 Smazat</button>` : ''}
    </div>
    ${(rule.then || []).map(actionHtml).join('')}
    ${state.canEdit ? `<div style="margin: 4px 0 0 24px;"><button type="button" class="win-btn" data-act="add-action" style="font-size: 11px;">➕ Akce</button></div>` : ''}
  </div>`;
}

function draw() {
  const root = document.getElementById('rulesEditorRoot');
  if (!root) return;
  root.innerHTML = `
    <div style="font-size: 11px; color: #444; margin-bottom: 6px;">
      Podmínky platí jen ve veřejném formuláři (při úpravě záznamu v adminu se neuplatní). 🔒 = hodnota se vyplní a účastník ji nezmění; bez zámku se jen předvyplní.
    </div>
    ${state.rules.length ? state.rules.map(ruleHtml).join('') : '<div style="font-size: 11px; color: #777; margin-bottom: 6px;">Zatím žádné podmínky.</div>'}
    ${state.error ? `<div style="color: #b00000; font-size: 11px; margin-bottom: 6px;">❌ ${esc(state.error)}</div>` : ''}
    ${state.canEdit ? `<div style="display: flex; gap: 6px; align-items: center;">
      <button type="button" class="win-btn" data-act="add-rule">➕ Nová podmínka</button>
      <button type="button" class="win-btn btn-default" data-act="save">💾 Uložit podmínky</button>
      ${state.dirty ? '<span style="font-size: 11px; color: #a05a00;">Neuložené změny</span>' : ''}
    </div>` : (state.loadedFor === state.formId ? '<div style="font-size: 11px; color: #777;">Podmínky může upravovat jen správce formulářů.</div>' : '')}`;
}

function defaultAction(type, fieldKey) {
  if (type === 'hide_section') return { action: 'hide_section', section: FORM_SECTIONS[0].id };
  if (type === 'set') {
    const field = fieldKey || state.fields[0]?.key || '';
    // Jednoznačná hodnota (výběr / ano-ne) se zamyká, volný text se jen předvyplní.
    return { action: 'set', field, value: '', lock: optionsOf(field).length > 0 };
  }
  return { action: 'hide', fields: [] };
}

function readValue(el, op) {
  if (el.tagName === 'SELECT' && el.multiple) return [...el.selectedOptions].map((o) => o.value);
  if (op === 'in') return String(el.value).split(',').map((v) => v.trim()).filter(Boolean);
  return el.value;
}

async function save() {
  try {
    const res = await fetch(`/api/admin/forms/${state.formId}/rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ rules: state.rules }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Uložení podmínek se nezdařilo.');
    state.rules = data.rules || [];
    state.dirty = false;
    state.error = '';
    window.showActionToast?.('Podmínky uloženy');
  } catch (e) {
    state.error = e.message;
    window.showActionToast?.(e.message, 'error');
  }
  draw();
}

function onEvent(e) {
  const act = e.target?.dataset?.act;
  if (!act || !state.canEdit) return;
  if (e.type === 'click' && !['add-rule', 'save', 'del-rule', 'add-action', 'del-action'].includes(act)) return;
  if (e.type !== 'click' && ['add-rule', 'save', 'del-rule', 'add-action', 'del-action'].includes(act)) return;
  if (act === 'save') return save();
  if (act === 'add-rule') {
    const first = state.fields.find((f) => optionsOf(f.key).length) || state.fields[0];
    state.rules.push({ id: `r${Date.now().toString(36)}`, enabled: true, when: { field: first?.key || '', op: 'eq', value: '' }, then: [defaultAction('hide')] });
  } else {
    const rule = state.rules[Number(e.target.closest('[data-ri]')?.dataset.ri)];
    if (!rule) return;
    const action = rule.then?.[Number(e.target.closest('[data-ai]')?.dataset.ai)];
    let redraw = true;
    switch (act) {
      case 'del-rule': state.rules.splice(state.rules.indexOf(rule), 1); break;
      case 'toggle': rule.enabled = e.target.checked; break;
      case 'add-action': rule.then.push(defaultAction('hide')); break;
      case 'del-action': rule.then.splice(rule.then.indexOf(action), 1); break;
      case 'when-field': rule.when = { field: e.target.value, op: rule.when.op, ...(VALUELESS.has(rule.when.op) ? {} : { value: rule.when.op === 'in' ? [] : '' }) }; break;
      case 'when-op': {
        const op = e.target.value;
        rule.when = { field: rule.when.field, op, ...(VALUELESS.has(op) ? {} : { value: op === 'in' ? [] : '' }) };
        break;
      }
      case 'when-value': rule.when.value = readValue(e.target, rule.when.op); redraw = false; break;
      case 'action-type': rule.then[rule.then.indexOf(action)] = defaultAction(e.target.value); break;
      case 'hide-fields': action.fields = readValue(e.target); redraw = false; break;
      case 'section': action.section = e.target.value; redraw = false; break;
      case 'set-field': Object.assign(action, defaultAction('set', e.target.value)); break;
      case 'set-value': action.value = e.target.value; redraw = false; break;
      case 'set-lock': action.lock = e.target.checked; redraw = false; break;
      default: return;
    }
    if (!redraw) {
      if (!state.dirty) { state.dirty = true; draw(); }
      return;
    }
  }
  state.dirty = true;
  draw();
}

/**
 * Vykreslí editor podmínek pro aktuální formulář ve Form Studiu.
 * Pravidla načte z GET /api/forms/:slug (organizátor dostane i vypnutá) jen při změně formuláře.
 * @param {{ form: { id: number, slug: string }|null, fields: Array<object>, canEdit: boolean }} opts
 */
export async function renderRulesEditor({ form, fields, canEdit }) {
  const root = document.getElementById('rulesEditorRoot');
  if (!root || !form) return;
  state.fields = (fields || []).filter((f) => !f.deleted);
  state.canEdit = !!canEdit;
  if (!root.dataset.bound) {
    root.dataset.bound = '1';
    root.addEventListener('click', onEvent);
    root.addEventListener('change', onEvent);
  }
  const syncEditable = () => { state.canEdit = !!canEdit && state.loadedFor === state.formId; };
  if (state.loadedFor !== form.id) {
    // Editace je povolená až po úspěšném načtení – jinak by uložení přepsalo pravidla prázdným seznamem.
    Object.assign(state, { formId: form.id, slug: form.slug, loadedFor: null, rules: [], dirty: false, error: '' });
    syncEditable();
    draw();
    try {
      const res = await fetch(`/api/forms/${encodeURIComponent(form.slug)}?_t=${Date.now()}`);
      const data = res.ok ? await res.json() : null;
      if (!Array.isArray(data?.rules)) throw new Error('bad response');
      if (state.formId !== form.id) return; // mezitím přepnuto na jiný formulář
      state.rules = data.rules;
      state.loadedFor = form.id;
    } catch {
      if (state.formId !== form.id) return;
      state.error = 'Podmínky se nepodařilo načíst – úpravy jsou zablokované, obnovte prosím stránku.';
    }
  } else if (root.contains?.(document.activeElement)) {
    syncEditable();
    return; // nepřekreslovat pod rukama rozepsané hodnoty
  }
  syncEditable();
  draw();
}
