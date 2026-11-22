// =============================================================================
//  Layer 0 Pure Domain: Shared Template Variable Interpolation (ADR-003, ADR-004)
// =============================================================================

const SAFE_TECH_KEYS = ['id', 'seq_id', 'form_id'];

function normalizeVarValue(val) {
  if (val === null || val === undefined) return '';
  return String(val);
}

/**
 * Builds a sanitized dictionary of template variables for a registration row.
 * When `allowedColumns` is an array, only permitted columns (plus safe IDs and `extraVars`)
 * are included so unauthorized columns never leak (ADR-003).
 *
 * @param {Record<string, unknown>|null|undefined} registration
 * @param {{ allowedColumns?: string[]|null, extraVars?: Record<string, unknown> }} [options={}]
 * @returns {Record<string, string>}
 */
export function buildTemplateVars(registration, { allowedColumns = null, extraVars = {} } = {}) {
  const reg = registration && typeof registration === 'object' ? registration : {};
  const vars = {};

  if (Array.isArray(allowedColumns)) {
    const allowedSet = new Set(allowedColumns.map((k) => String(k || '').trim()).filter(Boolean));
    for (const key of SAFE_TECH_KEYS) {
      vars[key] = normalizeVarValue(reg[key]);
    }
    for (const key of allowedSet) {
      vars[key] = normalizeVarValue(reg[key]);
    }
  } else {
    for (const [key, val] of Object.entries(reg)) {
      vars[key] = normalizeVarValue(val);
    }
    for (const key of SAFE_TECH_KEYS) {
      vars[key] = normalizeVarValue(reg[key]);
    }
  }

  if (extraVars && typeof extraVars === 'object') {
    for (const [key, val] of Object.entries(extraVars)) {
      if (val === undefined) continue;
      vars[key] = normalizeVarValue(val);
    }
  }

  return vars;
}

/**
 * Replaces `{{variable}}` placeholders (case-insensitive) in a template text using
 * permitted registration fields and extra computed variables.
 *
 * @param {unknown} text
 * @param {Record<string, unknown>|null|undefined} registration
 * @param {{ allowedColumns?: string[]|null, extraVars?: Record<string, unknown> }} [options={}]
 * @returns {string}
 */
export function interpolateTemplate(text, registration, options = {}) {
  let out = text === null || text === undefined ? '' : String(text);
  if (!out || !out.includes('{{')) return out;

  const vars = buildTemplateVars(registration, options);
  for (const [key, val] of Object.entries(vars)) {
    if (!key) continue;
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regExp = new RegExp(`\\{\\{\\s*${escapedKey}\\s*\\}\\}`, 'gi');
    out = out.replace(regExp, () => val);
  }
  return out;
}
