// ==========================================================================
//  Lecturer Portal – view rendering (form blocks, workshop cards, summary)
// ==========================================================================

import { t } from './i18n.js';
import { escapeHtml, loc, formatFieldForSummary, renderPortalField, FILE_TYPES, groupPortalBlocks } from './schema-fields.js';
import { stayAllowedSlots, stayFieldCtx } from './stay-plan.js';
import { portalState, fieldsOf, shownLecturerFields, fieldDomId, fieldErrKey, byId, setElText, persistDraft, isUploadingFile, PHOTO_KEY, ATT_KEY } from './state.js';

// The server only serves saved photos, so a staged one restored from a draft has no preview.
const attPreviewSrc = (att) => att?.previewDataUrl || (att?.id && att.ownerRowId !== null ? `/api/public/catalog-attachments/${att.id}` : '');
const attView = (id) => { const a = portalState.attachmentsById.get(id); return a ? { ...a, src: attPreviewSrc(a) } : null; };

function renderEntityFields(fields, values, wsIndex) {
  return fields.map((f) => {
    const errKey = fieldErrKey(wsIndex, f.key);
    const ids = f.type === 'photo' ? [values[f.key]] : f.type === 'attachments' ? values[f.key] || [] : [];
    const isUploading = f.type === 'photo' ? portalState.isUploadingPhoto : f.type === 'attachments' && Boolean(portalState.workshops[wsIndex]?.isUploading);
    return renderPortalField(f, values[f.key], {
      id: fieldDomId(wsIndex, f.key), errKey, lang: portalState.lang, error: portalState.fieldErrors[errKey],
      wsIndex, attachments: ids.map(attView).filter(Boolean), isUploading, uploadLocked: isUploading || portalState.isSubmitting, ...stayFieldCtx(f, values, portalState.stayOffer, portalState.lang), allowedSlots: stayAllowedSlots(f, shownLecturerFields(), portalState.lecturer, portalState.stayOffer),
    });
  }).join('');
}

const lecturerBlocks = () => groupPortalBlocks(fieldsOf('lecturer'), shownLecturerFields(), { lang: portalState.lang });
export function renderProfileSection() {
  const container = byId('lecProfileContainer');
  if (!container) return;
  container.innerHTML = lecturerBlocks().map((b) => `<section class="form-section"><h2 class="section-title">${escapeHtml(b.heading || t(portalState.lang, 'profileTitle'))}</h2><div class="fields-grid">${renderEntityFields(b.fields, portalState.lecturer, null)}</div></section>`).join('');
  persistDraft(); // every form redraw follows a state change already synced from the DOM
}

function renderSingleWorkshopHtml(ws, i) {
  const lang = portalState.lang, name = ws.values.name;
  const actions = `${portalState.isEditMode && ws.id ? `<button type="button" class="lec-btn-warn-ghost" data-action="toggle-archive" data-ws="${i}">${escapeHtml(t(lang, ws.archived ? 'wsRestoreBtn' : 'wsCancelBtn'))}</button>` : ''}${!ws.id && portalState.workshops.length > 1 ? `<button type="button" class="lec-btn-danger-ghost" data-action="remove-ws" data-ws="${i}">${escapeHtml(t(lang, 'wsRemoveBtn'))}</button>` : ''}`;
  return `<section class="form-section lec-ws-card${ws.archived ? ' is-archived' : ''}" data-ws-index="${i}"><div class="lec-ws-header"><div class="lec-ws-title-wrap"><h2 class="lec-ws-title">${escapeHtml(t(lang, 'wsTitlePrefix'))} #${i + 1}${name ? `: ${escapeHtml(name)}` : ''}</h2>${ws.archived ? `<span class="lec-badge-archived">${escapeHtml(t(lang, 'wsBadgeArchived'))}</span>` : ''}</div><div class="lec-ws-actions">${actions}</div></div>${ws.archived ? `<div class="lec-archived-notice">${escapeHtml(t(lang, 'wsArchivedNotice'))}</div>` : ''}${renderWorkshopBlocks(ws, i)}</section>`;
}

const renderWorkshopBlocks = (ws, i) => groupPortalBlocks(fieldsOf('workshop'), undefined, { lang: portalState.lang, firstNumber: 1 + lecturerBlocks().filter((b) => b.heading).length }).map((b) => `${b.heading ? `<h3 class="lec-block-title">${escapeHtml(b.heading)}</h3>` : ''}<div class="fields-grid">${renderEntityFields(b.fields, ws.values, i)}</div>`).join(''); // numbering continues after the lecturer blocks

function renderSubmitButton() {
  const submitBtn = byId('lecSubmitBtn');
  if (!submitBtn) return;
  const uploading = isUploadingFile();
  submitBtn.disabled = portalState.isSubmitting || uploading;
  submitBtn.textContent = t(portalState.lang, portalState.isSubmitting ? 'submittingBtn' : uploading ? 'submitUploadingBtn' : portalState.isEditMode ? 'submitEditBtn' : 'submitNewBtn');
}

/** Redraws only the photo (`ws` = null) or the attachments of one card, so an upload does not disturb typing or a file picker open elsewhere. */
export function renderUploadField(ws = null) {
  renderSubmitButton();
  const wsIndex = ws ? portalState.workshops.indexOf(ws) : null, key = ws ? ATT_KEY : PHOTO_KEY;
  const field = fieldsOf(ws ? 'workshop' : 'lecturer').find((f) => f.key === key);
  const el = field && wsIndex !== -1 && document.querySelector(`[data-err-key="${fieldErrKey(wsIndex, key)}"]`);
  if (el) el.outerHTML = renderEntityFields([field], ws ? ws.values : portalState.lecturer, wsIndex);
  persistDraft();
}

export function renderFormSections() {
  const lang = portalState.lang;
  setElText('lecFormEyebrow', t(lang, 'formEyebrow'));
  setElText('lecFormTitle', t(lang, portalState.isEditMode ? 'formTitleEdit' : 'formTitleNew'));
  setElText('lecFormSubtitle', t(lang, portalState.isEditMode ? 'formSubtitleEdit' : 'formSubtitleNew'));
  setElText('lecModeBadge', t(lang, portalState.isEditMode ? 'modeBadgeEdit' : 'modeBadgeNew', { email: portalState.email }));
  setElText('lecRequiredLegend', t(lang, 'requiredLegend'));
  setElText('lecAddWorkshopBtn', t(lang, 'wsAddBtn'));
  renderSubmitButton();
  const banner = byId('lecErrorBanner');
  if (banner) { banner.textContent = portalState.formError || ''; banner.className = portalState.formError ? 'alert-banner error' : 'alert-banner'; }
  renderProfileSection();
  renderWorkshopsSection();
}

export function renderWorkshopsSection() {
  const wsBox = byId('lecWorkshopsContainer');
  if (wsBox) wsBox.innerHTML = portalState.workshops.map((ws, i) => renderSingleWorkshopHtml(ws, i)).join('');
}

function renderSuccessSummary() {
  const lang = portalState.lang, box = byId('lecSummaryBox');
  if (!box) return;
  const rows = [[t(lang, 'summaryEmail'), portalState.email]];
  for (const f of shownLecturerFields()) {
    if (!FILE_TYPES.has(f.type)) rows.push([loc(f.label, lang), formatFieldForSummary(f, portalState.lecturer[f.key], lang, portalState.stayOffer) || t(lang, 'summaryNone')]);
  }
  const rowsHtml = rows.map(([k, v]) => `<div class="reg-summary-row"><span class="reg-summary-label">${escapeHtml(k)}</span><span class="reg-summary-val">${escapeHtml(v)}</span></div>`).join('');
  const metaFields = fieldsOf('workshop').filter((f) => f.key !== 'name' && f.type !== 'textarea' && !FILE_TYPES.has(f.type));
  const wsHtml = portalState.workshops.map((ws) => {
    const meta = metaFields.map((f) => [loc(f.label, lang), formatFieldForSummary(f, ws.values[f.key], lang)]).filter(([, v]) => v)
      .map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(v)}`).join('<br>');
    return `<div class="lec-ws-summary-card${ws.archived ? ' is-archived' : ''}"><div class="lec-ws-summary-title"><span>${escapeHtml(ws.values.name)}</span>${ws.archived ? `<span class="lec-badge-archived">${escapeHtml(t(lang, 'summaryArchivedTag'))}</span>` : ''}</div>${meta ? `<div class="lec-ws-summary-meta">${meta}</div>` : ''}</div>`;
  }).join('');
  box.innerHTML = `${rowsHtml}<div class="lec-summary-heading">${escapeHtml(t(lang, 'summaryWorkshopsTitle', { count: portalState.workshops.length }))}</div>${wsHtml}`;
}

/** Icon, state and localized labels of the theme switch. */
export function syncThemeButton() {
  const btn = byId('lecThemeToggleBtn');
  if (!btn) return;
  const isDark = document.documentElement?.getAttribute?.('data-theme') === 'dark';
  btn.textContent = isDark ? '☀️' : '🌙';
  btn.setAttribute?.('aria-pressed', String(isDark));
  btn.setAttribute?.('aria-label', t(portalState.lang, 'themeToggleAria'));
  btn.setAttribute?.('title', t(portalState.lang, isDark ? 'themeLightTitle' : 'themeDarkTitle'));
}

/** Renders active view and localized copy into the DOM. */
export function renderCurrentView() {
  if (typeof document === 'undefined') return;
  const lang = portalState.lang;
  if (typeof document.title === 'string') document.title = t(lang, 'docTitle');
  for (const [id, code] of [['lecLangCsBtn', 'cs'], ['lecLangEnBtn', 'en']]) {
    byId(id)?.classList?.toggle('is-active', lang === code);
    byId(id)?.setAttribute?.('aria-pressed', String(lang === code));
  }
  syncThemeButton();

  const views = { loading: 'lecLoadingCard', tokenError: 'lecTokenErrorCard', lookup: 'lecLookupView', magicSent: 'lecMagicSentCard', form: 'lecFormView', success: 'lecSuccessCard' };
  for (const [m, id] of Object.entries(views)) { const el = byId(id); if (el) el.style.display = portalState.mode === m ? 'block' : 'none'; }
  const isPast = Boolean(portalState.tokenErrorIsPastEdition);
  for (const [id, key] of [
    ['lecLoadingText', portalState.schemaError ? 'schemaLoadError' : (portalState.isClosed ? 'portalClosed' : 'loadingText')], ['lecIntroEyebrow', 'introEyebrow'], ['lecIntroTitle', 'introTitle'], ['lecIntroBody', 'introBody'],
    ['lecLookupEmailLabel', 'lookupEmailLabel'],
    ['lecMagicSentTitle', 'magicSentTitle'], ['lecTryAnotherEmailBtn', 'tryAnotherEmailBtn'],
    ['lecTokenErrorTitle', isPast ? 'tokenPastEditionTitle' : 'tokenErrorTitle'],
    ['lecTokenErrorText', isPast ? 'tokenPastEditionText' : 'tokenErrorText'],
    ['lecRecoveryEmailLabel', 'recoveryEmailLabel'], ['lecRecoverySubmitBtn', 'recoverySubmitBtn'],
    ['lecRecoveryBackBtn', isPast ? 'goToCurrentEditionBtn' : 'recoveryBackBtn'],
  ]) setElText(id, t(lang, key));
  for (const id of ['lecRecoveryEmailLabel', 'lecRecoveryEmailInput', 'lecRecoveryError', 'lecRecoverySubmitBtn']) {
    const el = byId(id); if (el) el.style.display = isPast ? 'none' : '';
  }

  setElText('lecLookupSubmitBtn', t(lang, portalState.isLookingUp ? 'lookupLoadingBtn' : 'lookupSubmitBtn'));
  setElText('lecLookupError', portalState.lookupError || '');
  byId('lecLookupError')?.classList?.toggle('visible', Boolean(portalState.lookupError));
  const lookupInput = byId('lecLookupEmailInput');
  if (lookupInput) { lookupInput.placeholder = t(lang, 'lookupEmailPlaceholder'); if (portalState.email && !lookupInput.value) lookupInput.value = portalState.email; }
  setElText('lecMagicSentText', t(lang, 'magicSentText', { email: portalState.email }));
  const recoveryInput = byId('lecRecoveryEmailInput'), recoveryBtn = byId('lecRecoverySubmitBtn');
  if (recoveryInput) recoveryInput.placeholder = t(lang, 'lookupEmailPlaceholder');
  if (recoveryBtn) recoveryBtn.disabled = portalState.isRecovering;
  setElText('lecRecoveryError', portalState.recoveryError || '');
  byId('lecRecoveryError')?.classList?.toggle('visible', Boolean(portalState.recoveryError));

  if (portalState.mode === 'form') renderFormSections();
  if (portalState.mode === 'success') {
    const isEditUpdate = portalState.isEditMode && !portalState.editUrl;
    setElText('lecSuccessTitle', t(lang, isEditUpdate ? 'successTitleEdit' : 'successTitleNew'));
    setElText('lecSuccessSubtitle', t(lang, isEditUpdate ? 'successSubtitleEdit' : 'successSubtitleNew'));
    const mailBox = byId('lecSuccessMailStatus');
    if (mailBox) { mailBox.textContent = t(lang, portalState.emailSent ? 'successMailSent' : 'successMailFallback'); mailBox.className = portalState.emailSent ? 'lec-mail-status' : 'lec-mail-status is-warn'; }
    setElText('lecContinueEditBtn', t(lang, 'continueEditBtn'));
    renderSuccessSummary();
  }
}
