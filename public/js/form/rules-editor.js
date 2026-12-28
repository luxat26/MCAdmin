// ==========================================================================
//  Form Studio – editor podmínek formuláře (issue #121, PR3–PR4)
//  Pravidlo = Když [podmínka / A + B] → akce (skrýt / skrýt sekci / vyplnit / sleva).
//  Ukládá se samostatně přes PUT /api/admin/forms/:id/rules (validuje server).
// ==========================================================================

import { FORM_SECTIONS, INTERNAL_FIELD_KEYS, conditionFields } from '../shared/form-rules.js';

const OP_LABELS = { eq: 'je', neq: 'není', in: 'je jedna z', contains: 'obsahuje', empty: 'je prázdné', not_empty: 'je vyplněné' };
const ACTION_LABELS = { hide: 'Skrýt otázky', hide_section: 'Skrýt celou sekci', set: 'Vyplnit otázku', discount: 'Přidat slevu' };
const VALUELESS = new Set(['empty', 'not_empty']);
const CLICK_ACTS = new Set(['add-rule', 'save', 'del-rule', 'add-action', 'del-action', 'add-cond', 'del-cond']);

const state = { formId: null, slug: '', loadedFor: null, rules: [], fields: [], canEdit: false, dirty: false, saving: false, error: '' };
let saveSeq = 0;

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function isFieldUnavailable(key) {
  if (!key) return false;
  if (INTERNAL_FIELD_KEYS.has(key)) return true;
  const f = state.fields.find((x) => x.key === key);
  return !f || f.enabled === false || !!f.deleted;
}

function optionsOf(key) {
  const f = state.fields.find((x) => x.key === key);
  if (!f) return [];
  if (f.type === 'bool') return ['Ano', 'Ne'];
  return Array.isArray(f.options) ? f.options : [];
}

function fieldOptionsHtml(selected) {
  const missing = selected && !state.fields.some((f) => f.key === selected)
    ? `<option value="${esc(selected)}" selected>⚠️ ${esc(selected)} (smazáno)</option>`
    : '';
  return missing + state.fields.map((f) => {
    const unavailable = f.enabled === false || !!f.deleted || INTERNAL_FIELD_KEYS.has(f.key);
    const label = unavailable ? `⚠️ ${f.label || f.key} (nedostupná)` : (f.label || f.key);
    return `<option value="${esc(f.key)}" ${f.key === selected ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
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

const isLeaf = (c) => Boolean(c && c.field !== undefined);

function defaultLeaf() {
  const first = state.fields.find((f) => !isFieldUnavailable(f.key) && optionsOf(f.key).length)
    || state.fields.find((f) => !isFieldUnavailable(f.key))
    || state.fields[0];
  return { field: first?.key || '', op: 'eq', value: '' };
}

function getGroup(when) {
  if (Array.isArray(when?.all)) return { join: 'all', items: when.all };
  if (Array.isArray(when?.any)) return { join: 'any', items: when.any };
  return null;
}

function condControlsHtml(cond, dis) {
  return `<select class="win-select" data-act="when-field" ${dis}>${fieldOptionsHtml(cond.field)}</select>
    <select class="win-select" data-act="when-op" ${dis}>${Object.entries(OP_LABELS).map(([k, l]) => `<option value="${k}" ${k === cond.op ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${VALUELESS.has(cond.op) ? '' : valueControl(cond.field, cond.value, 'when-value', { multiple: cond.op === 'in' })}`;
}

function getCondTarget(rule, target) {
  if (isLeaf(rule.when)) {
    return { cond: rule.when, set: (next) => { rule.when = next; } };
  }
  const group = getGroup(rule.when);
  const ci = Number(target.closest?.('[data-ci]')?.dataset?.ci);
  if (!group || !Number.isInteger(ci) || ci < 0 || ci >= group.items.length) return null;
  const cond = group.items[ci];
  if (!isLeaf(cond)) return null;
  return { cond, set: (next) => { group.items[ci] = next; } };
}

function actionHtml(a, ai) {
  const dis = state.canEdit ? '' : 'disabled';
  const typeSel = `<select class="win-select" data-act="action-type" ${dis}>${Object.entries(ACTION_LABELS).map(([k, l]) => `<option value="${k}" ${k === a.action ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  let params = '';
  if (a.action === 'hide') {
    const chosen = new Set(a.fields || []);
    const known = new Set(state.fields.map((f) => f.key));
    const missing = [...chosen].filter((k) => k && !known.has(k))
      .map((k) => `<option value="${esc(k)}" selected>⚠️ ${esc(k)} (smazáno)</option>`).join('');
    params = `<select class="win-select" data-act="hide-fields" multiple size="4" style="min-width: 220px;" ${dis}>${missing}${state.fields.map((f) => `<option value="${esc(f.key)}" ${chosen.has(f.key) ? 'selected' : ''}>${esc(f.label || f.key)}</option>`).join('')}</select>`;
  } else if (a.action === 'hide_section') {
    params = `<select class="win-select" data-act="section" ${dis}>${FORM_SECTIONS.map((s) => `<option value="${esc(s.id)}" ${s.id === a.section ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select>`;
  } else if (a.action === 'set') {
    params = `<select class="win-select" data-act="set-field" ${dis}>${fieldOptionsHtml(a.field)}</select>
      <b>na</b> ${valueControl(a.field, a.value, 'set-value')}
      <label style="font-size: 11px;" title="Zamčeno: hodnota se vyplní a účastník ji nezmění. Bez zámku se jen předvyplní.">
        <input type="checkbox" class="win-checkbox" data-act="set-lock" ${a.lock ? 'checked' : ''} ${dis}> 🔒 zamknout</label>`;
  } else if (a.action === 'discount') {
    const isPercent = a.percent !== undefined;
    params = `<input type="number" class="win-input" data-act="discount-value" value="${esc(isPercent ? a.percent : (a.amount ?? ''))}" min="1" max="${isPercent ? 100 : 100000}" step="1" style="width: 72px;" ${dis}>
      <select class="win-select" data-act="discount-mode" ${dis}><option value="amount" ${isPercent ? '' : 'selected'}>Kč</option><option value="percent" ${isPercent ? 'selected' : ''}>%</option></select>
      <input type="text" class="win-input" data-act="discount-label" value="${esc(a.label ?? '')}" placeholder="název slevy (např. Student)" maxlength="200" style="width: 170px;" ${dis}>`;
  }
  return `<div class="rules-action" data-ai="${ai}" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 4px 0 0 24px;">
    <span>→</span>${typeSel}${params}
    ${state.canEdit ? `<button type="button" class="win-btn" data-act="del-action" title="Odebrat akci" style="padding: 0 6px;">✕</button>` : ''}
  </div>`;
}

function ruleHtml(rule, ri) {
  const dis = state.canEdit ? '' : 'disabled';
  const group = getGroup(rule.when);
  let whenHeaderHtml = '<i>Neplatná podmínka</i>';
  let whenRowsHtml = '';
  if (isLeaf(rule.when)) {
    whenHeaderHtml = `<b>Když</b> <span data-ci="0" style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">${condControlsHtml(rule.when, dis)}</span>${state.canEdit ? ' <button type="button" class="win-btn" data-act="add-cond" title="Přidat další podmínku (A / NEBO)" style="font-size: 11px;">➕ Podmínka</button>' : ''}`;
  } else if (group) {
    whenHeaderHtml = `<b>Když platí</b> <select class="win-select" data-act="when-join" ${dis}><option value="all" ${group.join === 'all' ? 'selected' : ''}>všechny podmínky (A a B)</option><option value="any" ${group.join === 'any' ? 'selected' : ''}>alespoň jedna (A nebo B)</option></select>${state.canEdit ? ' <button type="button" class="win-btn" data-act="add-cond" title="Přidat další podmínku" style="font-size: 11px;">➕ Podmínka</button>' : ''}`;
    const connector = group.join === 'all' ? 'a' : 'nebo';
    whenRowsHtml = group.items.map((c, ci) => {
      const prefix = ci === 0 ? '1.' : connector;
      const body = isLeaf(c)
        ? condControlsHtml(c, dis)
        : `<i>Vnořená skupina (${esc(c?.all ? 'všechny' : 'alespoň jedna')}) – zachována při uložení</i>`;
      const delBtn = state.canEdit && group.items.length > 1
        ? `<button type="button" class="win-btn" data-act="del-cond" title="Odebrat podmínku" style="padding: 0 6px;">✕</button>`
        : '';
      return `<div class="rules-cond" data-ci="${ci}" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 4px 0 0 24px;">
        <span style="min-width: 32px; font-weight: bold; color: #444;">${prefix}</span>${body}${delBtn}
      </div>`;
    }).join('');
  }
  const hasUnavailable = conditionFields(rule.when).some((k) => isFieldUnavailable(k));
  const unavailableBadge = hasUnavailable
    ? ' <span class="badge-tag badge-yellow" data-role="unavailable-badge" title="Pravidlo se neuplatní – odkazuje na otázku nedostupnou v tomto ročníku">⚠️ Neplatí (nedostupná otázka)</span>'
    : '';
  return `<div class="rules-card" data-ri="${ri}" style="border: 1px solid #7f9db9; background: ${rule.enabled === false ? '#f2f2f2' : '#fff'}; padding: 6px; margin-bottom: 6px;">
    <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
      <label style="font-size: 11px;"><input type="checkbox" class="win-checkbox" data-act="toggle" ${rule.enabled === false ? '' : 'checked'} ${dis}> Zapnuto</label>
      ${whenHeaderHtml}${unavailableBadge}
      ${state.canEdit ? `<button type="button" class="win-btn" data-act="del-rule" style="margin-left: auto;" title="Smazat podmínku (do uložení lze vrátit znovunačtením)">🗑 Smazat</button>` : ''}
    </div>
    ${whenRowsHtml}
    ${(rule.then || []).map(actionHtml).join('')}
    ${state.canEdit ? `<div style="margin: 4px 0 0 24px;"><button type="button" class="win-btn" data-act="add-action" style="font-size: 11px;">➕ Akce</button></div>` : ''}
  </div>`;
}

function draw() {
  const root = document.getElementById('rulesEditorRoot');
  if (!root) return;
  root.innerHTML = `
    <div style="font-size: 11px; color: #444; margin-bottom: 6px;">
      Podmínky platí jen ve veřejném formuláři (při úpravě záznamu v adminu se neuplatní). 🔒 = hodnota se vyplní a účastník ji nezmění; bez zámku se jen předvyplní. Sleva se počítá na serveru i v náhledu a výsledná cena neklesne pod 0 Kč.
    </div>
    ${state.rules.length ? state.rules.map(ruleHtml).join('') : '<div style="font-size: 11px; color: #777; margin-bottom: 6px;">Zatím žádné podmínky.</div>'}
    ${state.error ? `<div style="color: #b00000; font-size: 11px; margin-bottom: 6px;">❌ ${esc(state.error)}</div>` : ''}
    ${state.canEdit ? `<div style="display: flex; gap: 6px; align-items: center;">
      <button type="button" class="win-btn" data-act="add-rule">➕ Nová podmínka</button>
      <button type="button" class="win-btn btn-default" data-act="save"${state.saving ? ' disabled' : ''}>💾 Uložit podmínky</button>
      <span data-role="dirty-badge" style="font-size: 11px; color: #a05a00;"${state.dirty ? '' : ' hidden'}>${state.dirty ? 'Neuložené změny' : ''}</span>
    </div>` : (state.loadedFor === state.formId ? '<div style="font-size: 11px; color: #777;">Podmínky může upravovat jen správce formulářů.</div>' : '')}`;
}

function defaultAction(type, fieldKey) {
  if (type === 'hide_section') return { action: 'hide_section', section: FORM_SECTIONS[0].id };
  if (type === 'set') {
    const field = fieldKey || state.fields[0]?.key || '';
    // Jednoznačná hodnota (výběr / ano-ne) se zamyká, volný text se jen předvyplní.
    return { action: 'set', field, value: '', lock: optionsOf(field).length > 0 };
  }
  if (type === 'discount') return { action: 'discount', label: '', amount: 200 };
  return { action: 'hide', fields: [] };
}

function readValue(el, op) {
  if (el.tagName === 'SELECT' && el.multiple) return [...el.selectedOptions].map((o) => o.value);
  if (op === 'in') return String(el.value).split(',').map((v) => v.trim()).filter(Boolean);
  return el.value;
}

async function save() {
  if (!state.canEdit || state.saving || state.formId == null) return;
  const savedFormId = state.formId;
  const seq = ++saveSeq;
  state.saving = true;
  const saveBtn = document.getElementById('rulesEditorRoot')?.querySelector?.('button[data-act="save"]');
  if (saveBtn) saveBtn.disabled = true;
  try {
    const res = await fetch(`/api/admin/forms/${savedFormId}/rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ rules: state.rules }),
    });
    if (state.formId !== savedFormId) return;
    const data = await res.json().catch(() => ({}));
    if (state.formId !== savedFormId) return;
    if (!res.ok) throw new Error(data.error || 'Uložení podmínek se nezdařilo.');
    state.rules = data.rules || [];
    state.dirty = false;
    state.error = '';
    window.showActionToast?.('Podmínky uloženy');
  } catch (e) {
    if (state.formId !== savedFormId) return;
    state.error = e.message;
    window.showActionToast?.(e.message, 'error');
  } finally {
    if (seq === saveSeq) state.saving = false;
    if (state.formId === savedFormId) draw();
  }
}

function onEvent(e) {
  const act = e.target?.dataset?.act;
  if (!act || !state.canEdit) return;
  if (e.type === 'click' && !CLICK_ACTS.has(act)) return;
  if (e.type !== 'click' && CLICK_ACTS.has(act)) return;
  if (act === 'save') return save();
  if (act === 'add-rule') {
    state.rules.push({ id: `r${Date.now().toString(36)}`, enabled: true, when: defaultLeaf(), then: [defaultAction('hide')] });
  } else {
    const rule = state.rules[Number(e.target.closest?.('[data-ri]')?.dataset?.ri)];
    if (!rule) return;
    const action = rule.then?.[Number(e.target.closest?.('[data-ai]')?.dataset?.ai)];
    let redraw = true;
    switch (act) {
      case 'del-rule': state.rules.splice(state.rules.indexOf(rule), 1); break;
      case 'toggle': rule.enabled = e.target.checked; break;
      case 'add-action': rule.then.push(defaultAction('hide')); break;
      case 'del-action': rule.then.splice(rule.then.indexOf(action), 1); break;
      case 'add-cond': {
        const group = getGroup(rule.when);
        if (group) group.items.push(defaultLeaf());
        else rule.when = { all: [rule.when, defaultLeaf()] };
        break;
      }
      case 'del-cond': {
        const group = getGroup(rule.when);
        const ci = Number(e.target.closest?.('[data-ci]')?.dataset?.ci);
        if (!group || !Number.isInteger(ci) || ci < 0 || ci >= group.items.length) return;
        group.items.splice(ci, 1);
        if (group.items.length === 1) rule.when = group.items[0];
        break;
      }
      case 'when-join': {
        const group = getGroup(rule.when);
        if (!group) return;
        rule.when = { [e.target.value === 'any' ? 'any' : 'all']: group.items };
        break;
      }
      case 'when-field': {
        const ct = getCondTarget(rule, e.target);
        if (!ct) return;
        ct.set({ field: e.target.value, op: ct.cond.op, ...(VALUELESS.has(ct.cond.op) ? {} : { value: ct.cond.op === 'in' ? [] : '' }) });
        break;
      }
      case 'when-op': {
        const ct = getCondTarget(rule, e.target);
        if (!ct) return;
        const op = e.target.value;
        ct.set({ field: ct.cond.field, op, ...(VALUELESS.has(op) ? {} : { value: op === 'in' ? [] : '' }) });
        break;
      }
      case 'when-value': {
        const ct = getCondTarget(rule, e.target);
        if (!ct) return;
        ct.cond.value = readValue(e.target, ct.cond.op);
        redraw = false;
        break;
      }
      case 'action-type': rule.then[rule.then.indexOf(action)] = defaultAction(e.target.value); break;
      case 'hide-fields': action.fields = readValue(e.target); redraw = false; break;
      case 'section': action.section = e.target.value; redraw = false; break;
      case 'set-field': Object.assign(action, defaultAction('set', e.target.value)); break;
      case 'set-value': action.value = e.target.value; redraw = false; break;
      case 'set-lock': action.lock = e.target.checked; redraw = false; break;
      case 'discount-mode': {
        if (!action) return;
        if (e.target.value === 'percent') {
          const cur = Number(action.amount);
          action.percent = Number.isFinite(cur) && cur >= 1 && cur <= 100 ? Math.round(cur) : 10;
          delete action.amount;
        } else {
          const cur = Number(action.percent);
          action.amount = Number.isFinite(cur) && cur > 0 ? Math.round(cur) : 200;
          delete action.percent;
        }
        break;
      }
      case 'discount-value': {
        if (!action) return;
        const key = action.percent !== undefined ? 'percent' : 'amount';
        action[key] = e.target.value === '' ? '' : Number(e.target.value);
        redraw = false;
        break;
      }
      case 'discount-label':
        if (!action) return;
        action.label = e.target.value;
        redraw = false;
        break;
      default: return;
    }
    if (!redraw) {
      if (!state.dirty) {
        state.dirty = true;
        const badge = document.getElementById('rulesEditorRoot')?.querySelector?.('[data-role="dirty-badge"]');
        if (badge) {
          badge.textContent = 'Neuložené změny';
          badge.hidden = false;
        }
      }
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
    saveSeq += 1;
    Object.assign(state, { formId: form.id, slug: form.slug, loadedFor: null, rules: [], dirty: false, saving: false, error: '' });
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
