# 🧭 MCAdmin – Strojová mapa kontextu a architektury (`.agents/CONTEXT_MAP.md`)

> **Účel (Context Breadcrumbs):** Tento soubor (spolu s `.agents/DECISIONS.md` a `.agents/charters/`) čte každý nově spuštěný subagent i Orchestrátor před prací. Obsahuje přesnou mapu modulů, jejich exportů a architektonického stavu, takže agent nemusí skenovat celý repozitář.
> **Pravidlo aktualizace:** `qa-agent` při každém PR aktualizuje tuto mapu o nově přidané/rozdělené moduly.

---

## 1. Mapa Backendu (`src/` – 4-vrstvá architektura dle ADR-004)

| Vrstva | Soubor / Modul | Stav | Hlavní exporty a zodpovědnost |
| :--- | :--- | :--- | :--- |
| **L0 (Domain)** | `src/config.js` | ✅ Modulární (94 ř.) | Načítání `.env` (`config`, `updateEnvFile`), podpora `DB_PATH`, `DISABLE_SHEETS_SYNC`, `SEED_DEMO_IF_EMPTY` a `AUTO_SEED_MIN_COUNT`. |
| **L0 (Domain)** | `src/fields.js` | ✅ Modulární (374 ř.) | Single Source of Truth pro 61 polí MC 2026 (`FIELDS`, `GROUPS`, `COLUMNS`, `ACCOMMODATION_CONFIG`). |
| **L0 (Domain)** | `src/validate.js` | ✅ Modulární (199 ř.) | Normalizace a validace: `normalizePhone`, `capitalizeTitle`, `normalizeValue`, `validateRegistration`, `fold`. |
| **L0 (Domain)** | `src/stats.js` | ✅ Modulární (422 ř.) | Výpočet statistik `computeStats({ records, allowedColumns, ... })` a věku `calculateAge(birthDate)`. |
| **L0 (Domain)** | `src/domain/payment-status.js` | ✅ Modulární (67 ř.) | Výpočet barevného stavu platby (`computePaymentColor`, `parsePriceNumber`, `PAYMENT_COLOR_VALUES`, `PAYMENT_COLOR_LABELS`). |
| **L1 (Data)** | `src/db/migrations.js` | ✅ Modulární (410 ř.) | Verzovaný systém SQLite migrací (`schema_migrations`, `001_initial_schema`–`007_email_history`). Exportuje `MIGRATIONS`, `runMigrations(db, tx)`, `getAppliedMigrations(db)`, `syncRegistrationColumns(db)`. |
| **L1 (Data)** | `src/db/repos/audit.repo.js` | ✅ Modulární (56 ř.) | Doménový repozitář pro `audit_log` (`queryAuditLogs`, `deleteAuditEntry`, `clearAllAuditLogs`). |
| **L1 (Data)** | `src/db/repos/email-history.repo.js` | ✅ Modulární (386 ř.) | Doménový repozitář historie a kampaní e-mailů (`recordEmailCampaign`, `getRegistrationEmailSummaries`, `getRegistrationEmailHistory`, `listEmailCampaigns`, `getEmailCampaignDetail`, `deleteEmailCampaign`, `clearSimulatedEmailCampaigns`, `getAlreadySentRegistrationIds`, `getSentRegistrationMap`, `getEmailHistoryFilterOptions`, `filterRowsByEmailHistory`). |
| **L1 (Data)** | `src/db/repos/kiosk.repo.js` | ✅ Modulární (459 ř.) | Doménový repozitář pro NFC kiosek a prezenci (`KIOSK_PUBLIC_FIELDS`, `KIOSK_ADMIN_OPTIONAL_FIELDS`, `filterKioskParticipantRow`, `findParticipantCardByUid`, `listKioskParticipants`, `generateUniqueNfcUid`, `updateKioskData`, `scanAndCheckInByUid`). |
| **L1 (Data)** | `src/db/repos/service-log.repo.js` | ✅ Modulární (265 ř.) | Doménový repozitář pro interní servisní chybové logy (`insertServiceLog`, `queryServiceLogs`, `formatServiceLogsForCopy`, `clearServiceLogs`, `redactSensitiveText`). |
| **L1 (Data)** | `src/db.js` | ✅ Modulární (594 ř.) | SQLite `DatabaseSync` (`db`), re-entrantní `tx(fn)` (`BEGIN IMMEDIATE`), CRUD funkce a Time-Travel audit log (`revertAuditAction`, `rollbackAuditTo`). |
| **L2 (Service)** | `src/auth.js` | ✅ Modulární (570 ř.) | Google OAuth2 verifikace + Drive OAuth flow (`/auth/google/drive-connect`), Root Owner (`ROOT_OWNER_EMAIL`, `isRootOwner`), session cookies (`parseCookies`), 2-úrovňová práva `permissions(user)`, `publicUser(user)`, tunnel & proxy guard (`isLocalRequest`, `devLoginEnabled`, `PROXY_OR_TUNNEL_HEADERS`). |
| **L2 (Service)** | `src/email.js` | ✅ Modulární (543 ř.) | Nodemailer SMTP / simulace, trackování kampaní a auto-potvrzení (`recordEmailCampaign`), `skipAlreadySent`, SPAYD (`generateSpaydString`), IBAN (`accountToIban`), QR (`generateQrCodeDataUrl`). |
| **L2 (Service)** | `src/backup.js` & `src/exporters.js` | ✅ Modulární (121 / 52 ř.) | Zálohování SQLite/CSV/JSON do `backups/` (`createBackup`, `createBackupWithDriveSync`, `scheduleDailyBackup`), sanitizace CSV (`sanitizeCsvCell`, `toCSV`) a export do Excelu (`ExcelJS`). |
| **L2 (Service)** | `src/services/drive-backup.service.js` | ✅ Modulární (345 ř.) | Integrace záloh na Google Disk (`parseDriveFolderId`, `getDriveBackupPublicStatus`, `saveDriveBackupTokens`, `updateDriveBackupSettings`, `disconnectDriveBackup`, `uploadBackupToDrive`). |
| **L2 (Service)** | `src/services/seed.service.js` | ✅ Modulární (386 ř.) | Deterministický generátor testovacích registrací MC 2026 uvnitř `tx()` (`seedParticipants`, zachovává demo UIDs `MC-A1B2C3D4` a `MC-DEMO2026`). |
| **L2 (Service)** | `src/sheets.js` | ⚠️ Monolit (1071 ř.) | Obousměrná synchronizace s Google Sheets (respektuje `config.disableSheetsSync`, zápis `RAW`). |
| **L3 (Routes)** | `src/routes/public.js` | ✅ Modulární (293 ř.) | Veřejné API (`/api/config`, `/api/kiosk/lookup`, `/api/forms/:slug`, `/api/forms/:slug/rooms`, `POST /api/register`, `POST /api/client-error`). |
| **L3 (Routes)** | `src/routes/admin/middleware.js` | ✅ Modulární (44 ř.) | Autorizační middleware: `requireAuth`, `requirePermission(permKey, msg)`, `requireSuperadmin`. |
| **L3 (Routes)** | `src/routes/admin/system.routes.js` | ✅ Modulární (241 ř.) | Sub-router pro `/api/admin/backups*` (vč. Google Disk endpointů), `/api/admin/audit*`, `/api/admin/service-logs*` a `POST /api/admin/service/seed`. |
| **L3 (Routes)** | `src/routes/admin/kiosk.routes.js` | ✅ Modulární (79 ř.) | Sub-router pro `/api/admin/kiosk/*` (chráněno `accessKiosk` + `canEditKiosk`). |
| **L3 (Routes)** | `src/routes/admin.js` | ⚠️ Monolit (1297 ř.) | Hlavní admin router s modulárními guardy (`accessAdmin`, `canService`, `canEmail` na `/email/history*` + `_email_history` filtr, `canManageDatabases` na `/forms`, `canManageStudio` na `/custom-fields`). |
| **L3 (Server)** | `src/server.js` | ✅ Modulární (172 ř.) | Vstupní bod Express 5 serveru (port 3000, guard `accessStudio` na `/`, cloud `autoSeedMinCount`, veřejné routy `/f/:slug`, `/kiosk`, `/admin`). |

---

## 2. Mapa Frontendu (`public/` – ES6 moduly + `adminState` dle ADR-005)

| Soubor / Modul | Stav | Hlavní exporty a zodpovědnost |
| :--- | :--- | :--- |
| `public/js/admin/core/state.js` | ✅ Modulární (66 ř.) | Centrální reaktivní stav `adminState` (vč. `driveBackup`, `kioskParticipants`, `kioskSummary`, `kioskSelectedId`), `updateAdminState(patch)`, `resetViewSelectionState()`. |
| `public/js/admin/core/api.js` | ✅ Modulární (205 ř.) | `escapeHtml(str)`, `apiFetch(url, options)` (`X-Requested-With: fetch`, `_t` cache-buster, `401` redirect), `fmtDate`, `ROOT_OWNER_EMAIL`, `isRootOwnerUser`, `applyRootOwnerBadge`, `formatDesktopUserRoleLabel`, `applyDesktopUserWindow`. |
| `public/js/admin/core/toast.js` | ✅ Modulární (74 ř.) | Neblokující Win98 akční notifikace `showActionToast(text, type)` / `showToast`, `clearActionToast`. |
| `public/js/admin/core/window-manager.js` | ✅ Modulární (328 ř.) | Ovládání Win98 oken (`#adminWindow`, `#serviceWindow`), plochy (`showDesktop`), taskbaru, modálů, Start menu a hodin (`minimizeAdminWindow`, `restoreAdminWindow`, `openServiceWindowDom`, `minimizeServiceWindowDom`, `closeServiceWindowDom`, `openModal`, `closeModal`, `bringToFront`). |
| `public/js/admin/core/index.js` | ✅ Modulární (128 ř.) | Barrel modul exportující `MCAdminCore` a registrující core funkce i `adminState` na `window.*`. |
| `public/js/admin/windows/nfc-kiosk.js` | ✅ Modulární (594 ř.) | Samostatné Win98 okno „NFC Kiosek & Prezence“ v administraci (`openNfcKioskWindow`, `loadKioskParticipants`, `generateKioskUidForSelected`, `saveSelectedKioskUid`, `copySelectedKioskCardUrl`, `toggleSelectedKioskCheckIn`, `saveSelectedKioskMessage`, `submitKioskQuickScan`). |
| `public/js/admin/windows/service-window.js` | ✅ Modulární (339 ř.) | Samostatné Win98 okno „Servis“ (`openServiceWindow`, `closeServiceWindow`, `minimizeServiceWindow`, `toggleServiceMinimize`, `switchServiceTab`, `renderDriveBackupPanel`, `loadDriveBackupStatus`, `saveDriveBackupConfig`, `disconnectDriveBackup`, `uploadBackupToDriveNow`, `triggerServiceSeed500`). |
| `public/js/admin/windows/service-logs.js` | ✅ Modulární (352 ř.) | Win98 záložka „Servisní log“ uvnitř okna Servis (přístup jen s `canService` / `superadmin`): filtrování chyb, detail stack trace, kopírování error logu na 1 kliknutí (`copyServiceErrorLog`, `loadServiceLogs`, `clearAllServiceLogs`). |
| `public/js/admin/windows/email-history.js` | ✅ Modulární (376 ř.) | Win98 záložka `Pošta → 📜 Historie` (Master–Detail kampaně, vyhledávání příjemců, mazání simulací/kampaní), 7. záložka karty účastníka a živý počtář `skipAlreadySent` (`loadEmailHistoryCampaigns`, `selectEmailCampaignDetail`, `deleteEmailHistoryCampaign`, `clearSimulatedEmailHistory`, `renderParticipantEmailHistory`, `openParticipantMailHistoryTab`, `countAlreadySentForCompose`). |
| `public/js/client-error-reporter.js` | ✅ Modulární (54 ř.) | Lehký sběrač neošetřených JS chyb prohlížeče pro veřejný formulář, kiosek a studio (`POST /api/client-error`). |
| `public/kiosk.html`, `public/css/kiosk.css` & `public/js/kiosk.js` | ✅ Modulární (179 / 528 / 574 ř.) | Veřejný Liquid Glass NFC kiosek a osobní karta účastníka (`/kiosk` a `/kiosk?uid=<kod>`): Light/Dark Glass (`applyKioskTheme`, `toggleKioskTheme`), USB HID čtečka (`handleKioskGlobalKeydown`), Web NFC (`startWebNfcScan`), Apple Wallet / Bento karta (`renderParticipantCardHtml`) a 25s auto-reset (`startKioskCountdown`). |
| `public/js/participant/accommodation-picker.js` | ✅ Modulární (339 ř.) | Interaktivní Liquid Glass mapa ubytování a živá kalkulačka ceny (`participantAccState`, `loadAccommodationData`, `selectHouse`, `selectBed`, `clearSelectedBed`, `renderAccommodationPicker`, `updateLivePriceTally`). |
| `public/js/participant/liquid-controls.js` | ✅ Modulární (566 ř.) | Vlastní Liquid Glass ovládací prvky pro veřejný formulář (plovoucí glass select dropdowny, český glass kalendář s výběrem roku, sync chyb a resetu: `enhanceLiquidControls`, `syncLiquidControls`, `closeAllLiquidPopovers`, `formatIsoToCzechDate`, `parseFlexibleDateToIso`). |
| `public/js/participant.js` | ✅ Modulární (596 ř.) | Veřejný Liquid Glass krokový formulář účastníků v `public/participant.html` & `public/css/participant.css` (Light/Dark Glass `mc_public_theme`, směrové animace kroků). |
| `public/js/admin.js` | ⚠️ Monolit (4493 ř.) | Hlavní klientská logika Win98 plochy (`syncDesktopUserWindow`, čisté titulky oken), 3 přepínačů lišty (`showNotes`, `paymentColors`, `showEmails`), 7. záložky karty, Root Owner zlatého rámečku a správy 2-úrovňových oprávnění (postupně extrahujeme okna do `public/js/admin/windows/*.js`). |
| `public/js/form.js` | ⚠️ Monolit (1913 ř.) | Form Studio builder a interní správa formulářů v `public/index.html` (ES modul) s oknem `#studioDesktopUserWindow` (`applyDesktopUserWindow`), čistými titulky oken a podporou modulových oprávnění (`accessStudio`, `canManageStudio`, `canManageDatabases`). |

---

## 3. Mapa Dokumentace, Charet, Testů a Guardrails (`test/*.test.js`, `scripts/run-tests.js` & `scripts/check-codebase.js`)

* **Governance & Charty (`.agents/`)**: `DECISIONS.md` (`ADR-001`–`ADR-008`), `CODING_STANDARDS.md`, `CONTEXT_MAP.md`, `charters/README.md` + 7 chart rolí (`orchestrator`, `spec-architect`, `backend-agent`, `frontend-agent`, `integrations-agent`, `qa-agent`, `review-agent`).
* **Statické Fitness Functions (`npm.cmd run check`)**: Kontrolují JS syntaxi, UTF-8 integritu (zákaz `\uFFFD`), 4-vrstvý směr importů (ADR-004), zákaz `db.prepare` v `*.routes.js`, zákaz surového `fetch('/api/admin')` v `windows/*.js`, limit 600 řádků na modul, unikátní `id="..."` v HTML, strukturu 7 chart rolí (`<= 160` řádků) a soulad verze `package.json` $\leftrightarrow$ `public/admin.html`.
* **Izolovaný Test Runner (`npm.cmd test` $\rightarrow$ `scripts/run-tests.js`)**: Automatizovaný orchestrátor spouštění testů (191 ř.), spouští testovací Express server na portu 3456 s izolovanou SQLite DB `data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`, `ALLOW_DEV_LOGIN=1` a po skončení bezpečně ukončí procesní strom a uklidí dočasnou DB.
* **Testy (`test/*.test.js`)**: `accommodation.test.js`, `admin-notes-payment-colors.test.js` (interní poznámky, barevné rozlišení plateb a filtry), `admin_core.test.js`, `api.test.js`, `audit-rollback.test.js`, `auth.test.js` (oprávnění, middleware a ochrana dev-loginu před proxy/tunely), `db.test.js`, `email-history.test.js` (historie e-mailů, kampaně, deduplikace `skipAlreadySent`, filtr `🚫 Ještě nedostali` a RBAC `ADR-003`), `email.test.js`, `form_studio.test.js`, `kiosk.test.js` (NFC kiosek, osobní karta, prezence, GDPR whitelist a Time-Travel), `kiosk_ui.test.js`, `manual-selection.test.js`, `mc_schema.test.js`, `participant_ui.test.js` (veřejný Liquid Glass picker ubytování a kalkulace ceny), `root-owner-superadmin.test.js` (Root Owner `tomasekluksik@gmail.com` & izolace superadminů), `service-logs.test.js`, `stats.test.js`, `sync.test.js`, `v27-workspaces.test.js` (modulární Win98 plocha, 2-úrovňová práva, okno Servis, Google Drive zálohy a seed service), `validate.test.js` (validace polí, normalizace a CSV Formula Injection), `workflow-guardrails.test.js`.
