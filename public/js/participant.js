// ==========================================================================
//  Participant Registration Form Client Logic (/f/:slug)
//  Independent, clean, timeless UI – zero internal admin dependencies
// ==========================================================================

let formMeta = null;
let wizardSteps = [];
let currentStepIndex = 0;

const SECTION_DEFS = [
  { id: 'sec-personal', title: 'Osobní údaje', groups: ['personal'] },
  { id: 'sec-address', title: 'Adresa a účast', groups: ['address', 'event'] },
  { id: 'sec-logistics', title: 'Logistika a ubytování', groups: ['logistics'] },
  { id: 'sec-other', title: 'Nouzový kontakt a doplňující údaje', groups: ['emergency', 'other'] },
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getSlugFromLocation() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  // /f/:slug or /r/:slug
  if ((parts[0] === 'f' || parts[0] === 'r') && parts[1]) {
    return decodeURIComponent(parts[1]);
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('form') || 'hlavni-2026';
}

async function initParticipantForm() {
  const slug = getSlugFromLocation();
  const loadingCard = document.getElementById('loadingCard');
  const closedCard = document.getElementById('closedCard');
  const activeView = document.getElementById('activeFormView');

  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}?_t=${Date.now()}`);
    if (!res.ok) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = 'Formulář nebyl nalezen';
      document.getElementById('closedText').textContent = 'Zkontrolujte prosím odkaz, který jste obdrželi od organizátorů akce.';
      return;
    }

    formMeta = await res.json();
    document.title = `${formMeta.title} – Přihláška`;

    if (!formMeta.is_active) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = `${formMeta.title} – Přihlašování uzavřeno`;
      document.getElementById('closedText').textContent =
        formMeta.description || 'Registrace na tuto akci již byly uzavřeny. V případě dotazů kontaktujte organizátory.';
      return;
    }

    document.getElementById('eventTitle').textContent = formMeta.title;
    const descEl = document.getElementById('eventDesc');
    if (formMeta.description) {
      descEl.textContent = formMeta.description;
      descEl.style.display = 'block';
    } else {
      descEl.style.display = 'none';
    }

    renderFormFields(formMeta.fields || []);
    setupLayoutMode(formMeta.layout_mode || 'single');

    loadingCard.style.display = 'none';
    activeView.style.display = 'block';
  } catch (err) {
    loadingCard.style.display = 'none';
    closedCard.style.display = 'block';
    document.getElementById('closedTitle').textContent = 'Chyba načítání formuláře';
    document.getElementById('closedText').textContent = 'Nepodařilo se spojit se serverem. Zkuste prosím obnovit stránku.';
  }
}

function renderFieldControl(f) {
  const reqStar = f.required ? '<span class="required-star">*</span>' : '';
  const isFullWidth = f.type === 'textarea' || f.type === 'bool' || f.key === 'street';

  if (f.type === 'bool') {
    const text = escapeHtml(f.formLabel || f.label);
    return `
      <div class="field-item full-width" data-field-key="${escapeHtml(f.key)}">
        <label class="checkbox-card" for="f_${escapeHtml(f.key)}">
          <input type="checkbox" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" ${f.required ? 'required' : ''}>
          <span class="checkbox-card-text">${text}${reqStar}</span>
        </label>
        <div class="field-error-msg" id="err-${escapeHtml(f.key)}"></div>
      </div>
    `;
  }

  let controlHtml = '';
  if (f.type === 'select') {
    const opts = (f.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
    controlHtml = `
      <select class="field-select" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" ${f.required ? 'required' : ''}>
        <option value="" disabled selected>Vyberte možnost…</option>
        ${opts}
      </select>
    `;
  } else if (f.type === 'textarea') {
    controlHtml = `
      <textarea class="field-textarea" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}"
        ${f.max ? `maxlength="${f.max}"` : ''}
        ${f.required ? 'required' : ''}
        placeholder="${escapeHtml(f.placeholder || '')}"></textarea>
    `;
  } else {
    const inputType =
      f.type === 'email' ? 'email' :
      f.type === 'tel' ? 'tel' :
      f.type === 'date' ? 'date' :
      f.type === 'number' ? 'number' : 'text';
    controlHtml = `
      <input class="field-input" id="f_${escapeHtml(f.key)}" name="${escapeHtml(f.key)}"
        type="${inputType}"
        ${f.max ? `maxlength="${f.max}"` : ''}
        ${f.required ? 'required' : ''}
        placeholder="${escapeHtml(f.placeholder || '')}">
    `;
  }

  return `
    <div class="field-item ${isFullWidth ? 'full-width' : ''}" data-field-key="${escapeHtml(f.key)}">
      <label class="field-label" for="f_${escapeHtml(f.key)}">${escapeHtml(f.label)}${reqStar}</label>
      ${controlHtml}
      <div class="field-error-msg" id="err-${escapeHtml(f.key)}"></div>
    </div>
  `;
}

function renderFormFields(fields) {
  const container = document.getElementById('sectionsContainer');
  const extraConsents = document.getElementById('extraConsentsContainer');
  container.innerHTML = '';
  extraConsents.innerHTML = '';
  extraConsents.style.display = 'none';

  // Separate photo_consent to place it cleanly right above GDPR consent if enabled
  const mainFields = [];
  const consentFields = [];
  for (const f of fields) {
    if (f.key === 'photo_consent') consentFields.push(f);
    else mainFields.push(f);
  }

  if (consentFields.length) {
    extraConsents.style.display = 'flex';
    extraConsents.style.flexDirection = 'column';
    extraConsents.innerHTML = consentFields.map(renderFieldControl).join('');
  }

  wizardSteps = [];

  for (const sec of SECTION_DEFS) {
    const secFields = mainFields.filter((f) => sec.groups.includes(f.group || 'other'));
    if (!secFields.length) continue;

    const sectionEl = document.createElement('section');
    sectionEl.className = 'form-section';
    sectionEl.dataset.stepSection = sec.id;
    sectionEl.innerHTML = `
      <h2 class="section-title">${escapeHtml(sec.title)}</h2>
      <div class="fields-grid">
        ${secFields.map(renderFieldControl).join('')}
      </div>
    `;
    container.appendChild(sectionEl);
    wizardSteps.push({ id: sec.id, title: sec.title, element: sectionEl, fields: secFields });
  }

  // Add final consent section as the last step in step mode
  const consentSec = document.getElementById('consentSection');
  wizardSteps.push({
    id: 'consent',
    title: 'Dokončení',
    element: consentSec,
    fields: [...consentFields, { key: 'gdpr_consent', label: 'Souhlas GDPR', type: 'bool', required: true }]
  });

  // Clear field error on input change
  document.getElementById('participantForm').addEventListener('input', (e) => {
    const name = e.target?.name;
    if (!name) return;
    clearSingleFieldError(name);
  });
}

function setupLayoutMode(mode) {
  const progressBar = document.getElementById('stepsProgressBar');
  const singleFooter = document.getElementById('singlePageFooter');
  const stepsFooter = document.getElementById('stepsFooter');

  if (mode === 'steps' && wizardSteps.length > 1) {
    progressBar.style.display = 'flex';
    singleFooter.style.display = 'none';
    stepsFooter.style.display = 'flex';
    currentStepIndex = 0;
    updateWizardUI();
  } else {
    progressBar.style.display = 'none';
    singleFooter.style.display = 'flex';
    stepsFooter.style.display = 'none';
    wizardSteps.forEach((s) => {
      s.element.style.display = 'block';
    });
  }
}

function updateWizardUI() {
  const progressBar = document.getElementById('stepsProgressBar');
  progressBar.innerHTML = wizardSteps.map((s, idx) => {
    const stateClass = idx === currentStepIndex ? 'active' : idx < currentStepIndex ? 'completed' : '';
    const numContent = idx < currentStepIndex ? '✓' : idx + 1;
    return `
      <div class="step-indicator ${stateClass}" onclick="jumpToWizardStep(${idx})">
        <span class="step-num">${numContent}</span>
        <span>${escapeHtml(s.title)}</span>
      </div>
    `;
  }).join('');

  wizardSteps.forEach((s, idx) => {
    s.element.style.display = idx === currentStepIndex ? 'block' : 'none';
  });

  const prevBtn = document.getElementById('prevStepBtn');
  const nextBtn = document.getElementById('nextStepBtn');
  const submitStepsBtn = document.getElementById('submitBtnSteps');
  const counterLabel = document.getElementById('stepCounterLabel');

  prevBtn.style.visibility = currentStepIndex === 0 ? 'hidden' : 'visible';
  counterLabel.textContent = `Krok ${currentStepIndex + 1} z ${wizardSteps.length}`;

  const isLast = currentStepIndex === wizardSteps.length - 1;
  nextBtn.style.display = isLast ? 'none' : 'inline-flex';
  submitStepsBtn.style.display = isLast ? 'inline-flex' : 'none';
}

function validateStepFields(stepIndex) {
  const step = wizardSteps[stepIndex];
  if (!step) return true;
  let valid = true;
  const form = document.getElementById('participantForm');

  for (const f of step.fields) {
    if (!f.required) continue;
    const el = form.elements[f.key];
    if (!el) continue;
    if (f.type === 'bool') {
      if (!el.checked) {
        setFieldError(f.key, 'Toto potvrzení je povinné.');
        valid = false;
      }
    } else if (!String(el.value || '').trim()) {
      setFieldError(f.key, 'Toto pole je povinné.');
      valid = false;
    }
  }
  return valid;
}

function changeWizardStep(delta) {
  hideErrorBanner();
  if (delta > 0 && !validateStepFields(currentStepIndex)) {
    return;
  }
  const next = currentStepIndex + delta;
  if (next < 0 || next >= wizardSteps.length) return;
  currentStepIndex = next;
  updateWizardUI();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function jumpToWizardStep(targetIdx) {
  if (targetIdx === currentStepIndex) return;
  if (targetIdx > currentStepIndex) {
    for (let i = currentStepIndex; i < targetIdx; i++) {
      if (!validateStepFields(i)) {
        currentStepIndex = i;
        updateWizardUI();
        return;
      }
    }
  }
  currentStepIndex = targetIdx;
  updateWizardUI();
}

function clearAllErrors() {
  hideErrorBanner();
  document.querySelectorAll('.field-error-msg').forEach((el) => {
    el.textContent = '';
    el.classList.remove('visible');
  });
  document.querySelectorAll('.has-error').forEach((el) => {
    el.classList.remove('has-error');
  });
}

function clearSingleFieldError(key) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.remove('visible');
  }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) inputEl.classList.remove('has-error');
}

function setFieldError(key, msg) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) {
    errEl.textContent = msg;
    errEl.classList.add('visible');
  }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) inputEl.classList.add('has-error');
}

function showErrorBanner(msg) {
  const banner = document.getElementById('errorBanner');
  banner.textContent = msg;
  banner.className = 'alert-banner error';
}

function hideErrorBanner() {
  const banner = document.getElementById('errorBanner');
  banner.textContent = '';
  banner.className = 'alert-banner';
}

async function onSubmitParticipantForm(e) {
  e.preventDefault();
  clearAllErrors();

  const form = document.getElementById('participantForm');
  const payload = {
    form_id: formMeta.id,
    slug: formMeta.slug,
    website: form.elements.website?.value || '',
    gdpr_consent: !!document.getElementById('gdpr_consent')?.checked,
  };

  for (const f of formMeta.fields || []) {
    const el = form.elements[f.key];
    if (!el) continue;
    if (f.type === 'bool') {
      payload[f.key] = el.checked ? 'Ano' : 'Ne';
    } else {
      payload[f.key] = String(el.value ?? '').trim();
    }
  }

  const btnSingle = document.getElementById('submitBtnSingle');
  const btnSteps = document.getElementById('submitBtnSteps');
  if (btnSingle) { btnSingle.disabled = true; btnSingle.textContent = 'Odesílám přihlášku…'; }
  if (btnSteps) { btnSteps.disabled = true; btnSteps.textContent = 'Odesílám přihlášku…'; }

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await res.json();

    if (!res.ok) {
      if (result.errors) {
        let firstErrorStep = null;
        for (const [k, msg] of Object.entries(result.errors)) {
          setFieldError(k, msg);
          if (firstErrorStep === null && formMeta.layout_mode === 'steps') {
            const idx = wizardSteps.findIndex((s) => s.fields.some((f) => f.key === k));
            if (idx >= 0) firstErrorStep = idx;
          }
        }
        if (firstErrorStep !== null && firstErrorStep !== currentStepIndex) {
          currentStepIndex = firstErrorStep;
          updateWizardUI();
        }
        showErrorBanner('Zkontrolujte prosím zvýrazněná pole ve formuláři.');
      } else {
        showErrorBanner(result.error || 'Odeslání přihlášky se nezdařilo.');
      }
      return;
    }

    // Show clean participant confirmation view
    renderSuccessConfirmation(result.id, payload);
  } catch (err) {
    showErrorBanner('Nepodařilo se odeslat přihlášku. Zkontrolujte prosím připojení k internetu.');
  } finally {
    if (btnSingle) { btnSingle.disabled = false; btnSingle.textContent = 'Odeslat přihlášku'; }
    if (btnSteps) { btnSteps.disabled = false; btnSteps.textContent = 'Odeslat přihlášku'; }
  }
}

function renderSuccessConfirmation(regId, payload) {
  document.getElementById('activeFormView').style.display = 'none';
  const successCard = document.getElementById('successCard');
  successCard.style.display = 'block';

  const summaryBox = document.getElementById('regSummaryBox');
  const summaryRows = [
    { label: 'Akce', val: formMeta.title },
    { label: 'Evidenční číslo přihlášky', val: `#${regId}` },
  ];

  for (const f of (formMeta.fields || []).slice(0, 6)) {
    const val = payload[f.key];
    if (val) {
      summaryRows.push({ label: f.label, val });
    }
  }

  summaryBox.innerHTML = summaryRows.map((r) => `
    <div class="reg-summary-row">
      <span class="reg-summary-label">${escapeHtml(r.label)}</span>
      <span class="reg-summary-val">${escapeHtml(r.val)}</span>
    </div>
  `).join('');

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetForAnotherRegistration() {
  const form = document.getElementById('participantForm');
  if (form) form.reset();
  clearAllErrors();
  document.getElementById('successCard').style.display = 'none';
  document.getElementById('activeFormView').style.display = 'block';
  if (formMeta?.layout_mode === 'steps') {
    currentStepIndex = 0;
    updateWizardUI();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

window.changeWizardStep = changeWizardStep;
window.jumpToWizardStep = jumpToWizardStep;
window.onSubmitParticipantForm = onSubmitParticipantForm;
window.resetForAnotherRegistration = resetForAnotherRegistration;

window.addEventListener('DOMContentLoaded', initParticipantForm);
