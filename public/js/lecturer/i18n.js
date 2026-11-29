// ==========================================================================
//  Lecturer Portal (/lektori) – Bilingual Dictionary (CZ / EN) & Pure Helpers
// ==========================================================================

export const MAX_BRIEF_WORDS = 250;
export const MAX_IMAGE_SIDE = 1200;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_WORKSHOP_ATTACHMENTS = 5;

export const CATEGORIES = [
  { value: 'Lifestyle', cs: 'Lifestyle', en: 'Lifestyle', descCs: 'Praktický křesťanský život, vztahy, návyky, psychická odolnost a každodenní výzvy.', descEn: 'Practical Christian living, relationships, habits, mental wellbeing, and everyday challenges.' },
  { value: 'Testimonies', cs: 'Testimonies (Svědectví)', en: 'Testimonies', descCs: 'Osobní příběhy víry, Božího jednání v životě, služby nebo misie.', descEn: 'Personal stories of faith, how God works in life, ministry, or mission.' },
  { value: 'Bible gems', cs: 'Bible gems (Biblické poklady)', en: 'Bible gems', descCs: 'Hlubší pohled do Písma, výklad konkrétních pasáží, souvislosti a teologické vhledy.', descEn: 'Deeper dive into Scripture, exploring passages, historical context, and biblical insights.' },
  { value: 'Hands on', cs: 'Hands on (Praktická dílna)', en: 'Hands on', descCs: 'Akční dílna zaměřená na konkrétní dovednost, tvorbu nebo praktický nácvik.', descEn: 'Action-oriented workshop focused on a concrete skill, craft, or hands-on practice.' },
];

export const INTERACTION_RATES = [
  { value: 'Low', cs: 'Nízká (Low)', en: 'Low', descCs: 'Přednáška s prostorem pro dotazy v závěru.', descEn: 'Mostly lecture/talk with optional Q&A at the end.' },
  { value: 'Moderate', cs: 'Střední (Moderate)', en: 'Moderate', descCs: 'Výklad kombinovaný s diskuzí či krátkými otázkami.', descEn: 'Talk combined with discussion or short interactive moments.' },
  { value: 'High', cs: 'Vysoká (High)', en: 'High', descCs: 'Výrazně interaktivní práce ve skupinách a cvičení.', descEn: 'Highly interactive group work, dialogue, and exercises.' },
];

export const TIME_SLOTS = [
  { value: 'Pátek dopoledne', cs: 'Pátek dopoledne', en: 'Friday morning' }, { value: 'Pátek odpoledne', cs: 'Pátek odpoledne', en: 'Friday afternoon' },
  { value: 'Sobota odpoledne', cs: 'Sobota odpoledne', en: 'Saturday afternoon' }, { value: 'Neděle dopoledne', cs: 'Neděle dopoledne', en: 'Sunday morning' },
  { value: 'Neděle odpoledne', cs: 'Neděle odpoledne', en: 'Sunday afternoon' },
];

export const YES_NO_OPTIONS = [{ value: 'Ano', cs: 'Ano', en: 'Yes' }, { value: 'Ne', cs: 'Ne', en: 'No' }];

export const I18N = {
  cs: {
    docTitle: 'Lektorský portál – MC',
    themeToggleAria: 'Přepnout motiv',
    themeLightTitle: 'Světlý režim',
    themeDarkTitle: 'Tmavý režim',
    loadingText: 'Načítám…',
    introEyebrow: 'MC Workshop Portál',
    introTitle: 'Vítejte v portálu pro lektory',
    introBody: 'Milý lektore, milá lektorko,\n\njsme moc vděční, že s námi sdílíte své zkušenosti a chcete obohatit účastníky konference. Naším cílem je, aby si každý návštěvník z workshopu odnesl nejen inspiraci, ale především konkrétní praktický výstup nebo krok, který může ihned uplatnit v běžném životě.\n\nNíže zadejte svůj e-mail. Pokud u nás ještě podklady nemáte, otevře se vám formulář pro vaše údaje a 1 či více workshopů. Pokud jste již formulář odeslali dříve, pošleme vám na e-mail bezpečný odkaz pro úpravy.',
    lookupTitle: 'Začít nebo upravit podklady',
    lookupSubtitle: 'Zadejte svůj kontaktní e-mail. Nikdo jiný bez tajného odkazu vaše údaje neuvidí.',
    lookupEmailLabel: 'Kontaktní e-mail',
    lookupEmailPlaceholder: 'lektor@example.cz',
    lookupSubmitBtn: 'Pokračovat →',
    lookupLoadingBtn: 'Ověřuji…',
    lookupInvalidEmail: 'Zadejte prosím platnou e-mailovou adresu.',
    magicSentTitle: 'Odkaz pro úpravu byl odeslán',
    magicSentText: 'Na adresu {email} jsme odeslali váš osobní přístupový odkaz. Zkontrolujte prosím schránku (případně složku Hromadné / Spam).',
    tryAnotherEmailBtn: 'Zadat jiný e-mail',
    tokenErrorTitle: 'Odkaz není platný nebo vypršel',
    tokenErrorText: 'Tento přístupový odkaz se nepodařilo ověřit. Zadejte svůj e-mail a pošleme vám nový platný odkaz.',
    recoveryEmailLabel: 'E-mail použitý při registraci',
    recoverySubmitBtn: 'Poslat nový odkaz',
    recoveryBackBtn: 'Založit novou registraci',
    recoveryNotFound: 'Pro tento e-mail zatím neexistuje uložená registrace. Můžete založit novou.',
    formEyebrow: 'Lektorský portál',
    formTitleNew: 'Nové podklady lektora',
    formTitleEdit: 'Úprava podkladů lektora',
    formSubtitleNew: 'Vyplňte profil lektora a přidejte jeden nebo více workshopů.',
    formSubtitleEdit: 'Můžete upravovat údaje, přidat další workshop nebo stávající workshop zrušit či obnovit.',
    modeBadgeNew: 'Nová registrace · {email}',
    modeBadgeEdit: 'Režim úprav · {email}',
    requiredLegend: '* Povinné údaje',
    profileTitle: 'Profil lektora',
    profNameLabel: 'Jméno a příjmení',
    profNamePlaceholder: 'např. Jan Novák',
    profStayLabel: 'Doba pobytu na MC',
    profStayPlaceholder: 'např. Pátek večer – Neděle odpoledne',
    profMealsLabel: 'Zájem o stravu na místě',
    profLangLabel: 'Preferovaný jazyk komunikace',
    profLangCs: 'Čeština (cs)',
    profLangEn: 'Angličtina (en)',
    profNoteLabel: 'Poznámka pro tým (ubytování, doprava…)',
    profNotePlaceholder: 'Volitelná poznámka pro organizátory',
    profPhotoLabel: 'Fotka lektora (max. 1 obrázek)',
    profPhotoHint: 'Fotku před nahráním automaticky zmenšíme (max. 1200 px, do 2 MB).',
    profPhotoUploadBtn: 'Vybrat a nahrát fotku',
    profPhotoUploading: 'Zmenšuji a nahrávám fotku…',
    profPhotoRemoveBtn: 'Odebrat fotku',
    profPhotoTypeError: 'Fotka lektora musí být obrázek (WEBP, JPEG nebo PNG).',
    wsTitlePrefix: 'Workshop',
    wsBadgeArchived: 'ZRUŠENO',
    wsArchivedNotice: 'Tento workshop je označen jako zrušený a účastníkům se nezobrazuje.',
    wsCancelBtn: 'Zrušit workshop',
    wsRestoreBtn: 'Obnovit workshop',
    wsRemoveBtn: 'Odstranit kartu',
    wsAddBtn: '+ Přidat další workshop',
    wsNameLabel: 'Název workshopu',
    wsNamePlaceholder: 'Stručný a výstižný název',
    wsCategoryLabel: 'Kategorie workshopu',
    wsBriefLabel: 'Krátká anotace pro účastníky',
    wsBriefPlaceholder: 'Co se účastníci dozví a jaký praktický výstup si odnesou (max. 250 slov)',
    wsWordCounter: '{count} / {max} slov',
    wsCapacityLabel: 'Požadovaná kapacita',
    wsCapacityPlaceholder: 'např. 25–30 osob nebo neomezeně',
    wsProgrammeLabel: 'Podrobný program pro organizační tým',
    wsProgrammePlaceholder: 'Osnova, časové rozvržení a organizační požadavky',
    wsInteractionLabel: 'Míra interakce s účastníky',
    wsAudienceLabel: 'Pro koho je workshop vhodný',
    wsAudiencePlaceholder: 'např. pro vedoucí mládeže, studenty, manželské páry…',
    wsBringLabel: 'Co si mají účastníci vzít s sebou',
    wsBringPlaceholder: 'např. Bibli, poznámkový blok, mobil…',
    wsSlotsLabel: 'Preferované časy',
    wsSlotsHint: 'Vyberte všechny vyhovující bloky, případně dopište poznámku.',
    wsSlotsNotePlaceholder: 'Další časová poznámka (volitelné)',
    wsEquipLabel: 'Technika & vybavení',
    wsEquipProjector: 'Projektor',
    wsEquipOtherLabel: 'Jiné vybavení / poznámka pro techniku',
    wsEquipOtherPlaceholder: 'např. HDMI kabel, 2 mikrofony, flipchart…',
    wsRecordingLabel: 'Souhlas s nahráváním',
    wsRecordingHint: 'Souhlasíte s pořízením audio/video záznamu vašeho workshopu?',
    wsLinksLabel: 'Odkazy / videa / materiály online',
    wsLinksPlaceholder: 'https://… (každý odkaz na nový řádek)',
    wsAttLabel: 'Přílohy k workshopu (max. 5 souborů)',
    wsAttHint: 'Obrázky (WEBP, JPEG, PNG – automaticky zmenšíme) nebo PDF, max. 2 MB/soubor.',
    wsAttUploadBtn: 'Přidat přílohu',
    wsAttUploading: 'Nahrávám přílohu…',
    wsAttRemoveBtn: 'Odebrat',
    wsAttLimitError: 'Workshop může mít nejvýš 5 příloh.',
    wsAttTypeError: 'Povolené formáty příloh jsou WEBP, JPEG, PNG nebo PDF.',
    attSizeError: 'Soubor je i po kompresi větší než 2 MB.',
    submitNewBtn: 'Odeslat podklady',
    submitEditBtn: 'Uložit změny',
    submittingBtn: 'Ukládám…',
    errFixFields: 'Zkontrolujte prosím zvýrazněná pole níže.',
    errLecturerNameRequired: 'Vyplňte prosím jméno lektora.',
    errWorkshopNameRequired: 'Vyplňte prosím název workshopu.',
    errWorkshopNameDuplicate: 'Názvy workshopů musí být jedinečné.',
    errRecordingConsentRequired: 'Zvolte prosím souhlas s nahráváním.',
    errBriefWordsExceeded: 'Krátká anotace může mít nejvýš 250 slov.',
    errMaxLengthExceeded: 'Text přesahuje povolenou délku ({max} znaků).',
    errGenericNetwork: 'Nepodařilo se spojit se serverem. Zkuste to prosím znovu.',
    successTitleNew: 'Podklady byly odeslány',
    successTitleEdit: 'Změny byly uloženy',
    successSubtitleNew: 'Děkujeme! Vaše údaje i workshopy jsou uloženy v programu.',
    successSubtitleEdit: 'Aktuální podoba vašich workshopů byla úspěšně aktualizována.',
    successMailSent: 'Na váš e-mail jsme odeslali potvrzení a odkaz pro pozdější úpravy.',
    successMailFallback: 'Záznam byl uložen, ale odeslání potvrzovacího e-mailu se nezdařilo. Uschovejte si prosím tuto stránku.',
    continueEditBtn: 'Pokračovat v úpravách',
    summaryEmail: 'E-mail',
    summaryName: 'Lektor',
    summaryStay: 'Doba pobytu',
    summaryMeals: 'Strava',
    summaryLang: 'Jazyk komunikace',
    summaryWorkshopsTitle: 'Workshopy ({count})',
    summaryCategory: 'Kategorie',
    summarySlots: 'Preferované časy',
    summaryEquipment: 'Technika',
    summaryRecording: 'Nahrávání',
    summaryArchivedTag: 'ZRUŠENO',
    summaryYes: 'Ano',
    summaryNo: 'Ne',
    summaryNone: '—',
  },
  en: {
    docTitle: 'Lecturer Portal – MC',
    themeToggleAria: 'Toggle theme',
    themeLightTitle: 'Light mode',
    themeDarkTitle: 'Dark mode',
    loadingText: 'Loading…',
    introEyebrow: 'MC Workshop Portal',
    introTitle: 'Welcome to the Lecturer Portal',
    introBody: 'Dear lecturer,\n\nThank you for sharing your experience and helping shape our conference workshops. Our goal is that every participant leaves each workshop not only inspired, but with a clear, practical takeaway they can immediately apply in daily life.\n\nEnter your email below. If this is your first submission, the form for your profile and 1 or more workshops will open right away. If you have submitted before, we will send a secure edit link to your inbox.',
    lookupTitle: 'Start or edit your submission',
    lookupSubtitle: 'Enter your contact email. Nobody else can view your details without your secret edit link.',
    lookupEmailLabel: 'Contact email',
    lookupEmailPlaceholder: 'lecturer@example.com',
    lookupSubmitBtn: 'Continue →',
    lookupLoadingBtn: 'Checking…',
    lookupInvalidEmail: 'Please enter a valid email address.',
    magicSentTitle: 'Your edit link has been sent',
    magicSentText: 'We have sent your personal access link to {email}. Please check your inbox (and spam folder).',
    tryAnotherEmailBtn: 'Use another email',
    tokenErrorTitle: 'This link is invalid or expired',
    tokenErrorText: 'We could not verify this access link. Enter your email below and we will send you a fresh link.',
    recoveryEmailLabel: 'Email used for registration',
    recoverySubmitBtn: 'Send new link',
    recoveryBackBtn: 'Start a new registration',
    recoveryNotFound: 'No saved lecturer registration was found for this email. You can start a new one.',
    formEyebrow: 'Lecturer Portal',
    formTitleNew: 'New lecturer submission',
    formTitleEdit: 'Edit lecturer submission',
    formSubtitleNew: 'Fill in your lecturer profile and add one or more workshops.',
    formSubtitleEdit: 'You can update details, add another workshop, or cancel/restore existing workshops.',
    modeBadgeNew: 'New submission · {email}',
    modeBadgeEdit: 'Edit mode · {email}',
    requiredLegend: '* Required fields',
    profileTitle: 'Lecturer profile',
    profNameLabel: 'Full name',
    profNamePlaceholder: 'e.g. John Doe',
    profStayLabel: 'Stay duration at MC',
    profStayPlaceholder: 'e.g. Friday evening – Sunday afternoon',
    profMealsLabel: 'Meals on site',
    profLangLabel: 'Preferred communication language',
    profLangCs: 'Czech (cs)',
    profLangEn: 'English (en)',
    profNoteLabel: 'Note for the organizing team',
    profNotePlaceholder: 'Optional note (accommodation, travel…)',
    profPhotoLabel: 'Lecturer photo (max 1 image)',
    profPhotoHint: 'Your photo is automatically resized before upload (max 1200 px, up to 2 MB).',
    profPhotoUploadBtn: 'Choose & upload photo',
    profPhotoUploading: 'Resizing and uploading photo…',
    profPhotoRemoveBtn: 'Remove photo',
    profPhotoTypeError: 'Lecturer photo must be an image (WEBP, JPEG, or PNG).',
    wsTitlePrefix: 'Workshop',
    wsBadgeArchived: 'CANCELLED',
    wsArchivedNotice: 'This workshop is marked as cancelled and is hidden from participants.',
    wsCancelBtn: 'Cancel workshop',
    wsRestoreBtn: 'Restore workshop',
    wsRemoveBtn: 'Remove card',
    wsAddBtn: '+ Add another workshop',
    wsNameLabel: 'Workshop title',
    wsNamePlaceholder: 'Clear and concise title',
    wsCategoryLabel: 'Workshop category',
    wsBriefLabel: 'Short description for participants',
    wsBriefPlaceholder: 'What participants will learn and the practical takeaway (max 250 words)',
    wsWordCounter: '{count} / {max} words',
    wsCapacityLabel: 'Desired capacity',
    wsCapacityPlaceholder: 'e.g. 25–30 people or unlimited',
    wsProgrammeLabel: 'Detailed programme for the team',
    wsProgrammePlaceholder: 'Outline, timing, and organizational notes',
    wsInteractionLabel: 'Interaction rate',
    wsAudienceLabel: 'Who is this workshop suitable for?',
    wsAudiencePlaceholder: 'e.g. youth leaders, students, married couples…',
    wsBringLabel: 'What participants should bring',
    wsBringPlaceholder: 'e.g. Bible, notebook, smartphone…',
    wsSlotsLabel: 'Preferred time slots',
    wsSlotsHint: 'Select all suitable slots and optionally add a note.',
    wsSlotsNotePlaceholder: 'Additional timing note (optional)',
    wsEquipLabel: 'Equipment & technical needs',
    wsEquipProjector: 'Projector',
    wsEquipOtherLabel: 'Other equipment / technical note',
    wsEquipOtherPlaceholder: 'e.g. HDMI cable, 2 microphones, flipchart…',
    wsRecordingLabel: 'Recording consent',
    wsRecordingHint: 'Do you agree to audio/video recording of your workshop?',
    wsLinksLabel: 'External links / videos',
    wsLinksPlaceholder: 'https://… (one link per line)',
    wsAttLabel: 'Workshop attachments (max 5 files)',
    wsAttHint: 'Images (WEBP, JPEG, PNG – automatically resized) or PDF, max 2 MB per file.',
    wsAttUploadBtn: 'Add attachment',
    wsAttUploading: 'Uploading attachment…',
    wsAttRemoveBtn: 'Remove',
    wsAttLimitError: 'A workshop can have at most 5 attachments.',
    wsAttTypeError: 'Allowed attachment formats are WEBP, JPEG, PNG, or PDF.',
    attSizeError: 'File exceeds the 2 MB limit even after compression.',
    submitNewBtn: 'Submit details',
    submitEditBtn: 'Save changes',
    submittingBtn: 'Saving…',
    errFixFields: 'Please review and fix the highlighted fields below.',
    errLecturerNameRequired: 'Please enter your name.',
    errWorkshopNameRequired: 'Please enter a workshop title.',
    errWorkshopNameDuplicate: 'Workshop titles must be unique.',
    errRecordingConsentRequired: 'Please select a recording consent option.',
    errBriefWordsExceeded: 'Short description can be at most 250 words.',
    errMaxLengthExceeded: 'Text exceeds maximum allowed length ({max} characters).',
    errGenericNetwork: 'Could not reach the server. Please try again.',
    successTitleNew: 'Submission received',
    successTitleEdit: 'Changes saved',
    successSubtitleNew: 'Thank you! Your profile and workshops have been saved.',
    successSubtitleEdit: 'Your workshop details have been updated.',
    successMailSent: 'We sent a confirmation email with your edit link to your inbox.',
    successMailFallback: 'Your submission was saved, but sending the confirmation email failed. Please keep this page open.',
    continueEditBtn: 'Continue editing',
    summaryEmail: 'Email',
    summaryName: 'Lecturer',
    summaryStay: 'Stay duration',
    summaryMeals: 'Meals',
    summaryLang: 'Communication language',
    summaryWorkshopsTitle: 'Workshops ({count})',
    summaryCategory: 'Category',
    summarySlots: 'Preferred slots',
    summaryEquipment: 'Equipment',
    summaryRecording: 'Recording consent',
    summaryArchivedTag: 'CANCELLED',
    summaryYes: 'Yes',
    summaryNo: 'No',
    summaryNone: '—',
  },
};

/** Normalizes raw language string to 'cs' or 'en'. @param {unknown} raw @returns {'cs'|'en'} */
export function normalizeLang(raw) { return String(raw ?? '').trim().toLowerCase().startsWith('en') ? 'en' : 'cs'; }

/** Resolves localized string by key with optional interpolation. @param {'cs'|'en'} lang @param {string} key @param {Record<string, string|number>} [vars={}] @returns {string} */
export function t(lang, key, vars = {}) {
  const dict = I18N[normalizeLang(lang)] || I18N.cs;
  return String(dict[key] ?? I18N.cs[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : ''));
}

/** Counts whitespace-separated words consistently with backend. @param {unknown} text @returns {number} */
export function countWords(text) { return String(text ?? '').trim().split(/\s+/).filter(Boolean).length; }

/** Serializes projector flag and custom note into canonical workshop.note. @param {{ hasProjector?: boolean, otherText?: string }} [options={}] @returns {string} */
export function serializeEquipmentNote({ hasProjector = false, otherText = '' } = {}) {
  const other = String(otherText ?? '').trim();
  return hasProjector && other ? `Projektor; ${other}` : hasProjector ? 'Projektor' : other;
}

/** Parses workshop.note bidirectionally for Projektor/Projector and remaining note. @param {unknown} raw @returns {{ hasProjector: boolean, otherText: string }} */
export function parseEquipmentNote(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { hasProjector: false, otherText: '' };
  let hasProjector = false;
  const rest = [];
  for (const part of text.split(';').map((s) => s.trim()).filter(Boolean)) {
    if (/^(?:projektor|projector)$/i.test(part)) hasProjector = true;
    else rest.push(part);
  }
  if (!hasProjector && /\b(?:projektor|projector)\b/i.test(text)) {
    const cleaned = text.replace(/\b(?:projektor|projector)\b\s*[,;:\-]?\s*/gi, '').replace(/^[,;\s]+|[,;\s]+$/g, '').trim();
    return { hasProjector: true, otherText: cleaned };
  }
  return { hasProjector, otherText: rest.join('; ') };
}

/** Serializes selected canonical time slots and optional note into comma-separated string. @param {{ selectedSlots?: string[], extraNote?: string }} [options={}] @returns {string} */
export function serializePreferredSlots({ selectedSlots = [], extraNote = '' } = {}) {
  const set = new Set(Array.isArray(selectedSlots) ? selectedSlots : []);
  const canonical = TIME_SLOTS.map((s) => s.value).filter((v) => set.has(v));
  const extra = String(extraNote ?? '').trim();
  return extra ? [...canonical, extra].join(', ') : canonical.join(', ');
}

/** Parses CZ or EN preferred slots case-insensitively while preserving trailing note. @param {unknown} raw @returns {{ selectedSlots: string[], extraNote: string }} */
export function parsePreferredSlots(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { selectedSlots: [], extraNote: '' };
  const lookup = new Map(TIME_SLOTS.flatMap((s) => [[s.cs.toLowerCase(), s.value], [s.en.toLowerCase(), s.value]]));
  const matched = new Set(), extraParts = [];
  for (const token of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const canon = lookup.get(token.toLowerCase());
    if (canon) matched.add(canon);
    else extraParts.push(token);
  }
  return { selectedSlots: TIME_SLOTS.map((s) => s.value).filter((v) => matched.has(v)), extraNote: extraParts.join(', ') };
}

/** Formats byte count into B / KB / MB string. @param {number} bytes @returns {string} */
export function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
