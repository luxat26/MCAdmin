# 📜 MCAdmin – Historická kronika vývoje a architektury (`CHANGELOG.md`)

Tento soubor zaznamenává chronologickou historii všech verzí, architektonických milníků a uzavřených GitHub Issues v projektu **MCAdmin (`luxat26/MCAdmin`)**. Slouží lidem i AI agentům k okamžitému pochopení, **kdy, jak a proč** byly jednotlivé části systému postaveny.

---

## [Issue #65] – 2026-11-22: Víceúsekové a chytré filtry sloupců + úklid lišty Registrací
* **Doména & API (`src/domain/column-filters.js`, `src/routes/admin.js`, `src/sheets.js`)**: Čistý modul Vrstvy 0 pro víceúsekové OR filtry (`created_at` po dnech, `birth_date` datum/věk, `total_price`, vlastní `date`/`number`), `includeEmpty`, textové režimy (`contains`, `not_contains`, `starts_with`, `empty`, `not_empty`) a čipy (`count >= 2`, `ADR-003` `_meta`).
* **UI (`multi-range-slider.js`, `filter-controls.js`, `admin.html`, `win98.css`, `admin.js`)**: Jednoosý Win98 slider s inline úpravou, dropdown `📤 Export ▾`, odebrán `#refreshBtn` i popisky pohledů, přepínače přesunuty do `.preset-views-bar`.

---

## [Issue #63] – 2026-11-22: Odstranění návodných popisků a zdlouhavých vysvětlivek z UI
* **Čisté rozhraní (`public/js/admin/core/toast.js`, `public/css/win98.css`, `public/admin.html`, `public/js/admin.js`, `public/index.html`)**: Z Win98 hover náhledů (`#winHoverTooltip`) odstraněna patička `Kliknutím…` (jen `💬 Poznámka` a `✉️ Pošta (<n>)`), zkrácen popisek duplicit (`🛡️ Vynechat duplicity`), z modálu `👁️ Sloupce a filtry` odstraněn modrý návodný banner a výkladové věty a zjednoteny popisky v Poště, Statistice, Servisu, Exportu Sheets a Studiu formulářů.

---

## [Issue #61] – 2026-11-22: Win98 hover náhledy, proklik bubliny do 7. karty a stránkování Vše
* **Win98 hover popovery (`public/js/admin/core/toast.js`, `public/css/win98.css`, `public/js/admin.js`)**: Nativní `title` tooltipy na ikonách pošty (`✉️`) a poznámkové bubliny (`💬`/`+💬`/`.note-col-cell`) nahrazeny za autentické plovoucí Win98 okénko `#winHoverTooltip` (`buildNoteHoverTooltipHtml`, `buildEmailHoverTooltipHtml` s `escapeHtml`).
* **Proklik do 7. karty & stránkování `Vše` (`public/admin.html`, `public/js/admin.js`, `src/routes/admin.js`)**: Kliknutí na bublinu poznámky otevře rovnou 7. záložku karty účastníka (`modal-sec-notes-mail`) se zaměřením `#m_internal_note`; zastaralý `#internalNoteModalBackdrop` odstraněn. Do `#pageSizeSelect` pod `250` přidáno `Vše` (`pageSize=all`).

---

## [Issue #59] – 2026-11-22: Odhlášení a info o uživateli pouze na hlavní ploše, čisté názvy oken modulů
* **Hlavní plocha & odlehčení UI (`public/admin.html`, `public/index.html`, `public/css/win98.css`, `public/js/admin/core/api.js`, `public/js/admin.js`, `public/js/form.js`, `public/js/admin/windows/service-window.js`)**:
  - Přidáno kompaktní Win98 okno **`👤 Přihlášený uživatel`** přímo na hlavní plochu (`#desktopUserWindow`, `#studioDesktopUserWindow`) přes sdílený helper `applyDesktopUserWindow()` + `formatDesktopUserRoleLabel()` včetně zlatého rámečku `.root-owner-frame`.
  - Odstraněna duplicitní tlačítka **Odhlásit** i odznaky účtu z hlaviček oken modulů (`#logoutBtn`, `#serviceLogoutBtn`, `#userBadgeEmail`, `#serviceUserBadge`, `#formsManagerUserBadge`) — odhlášení zůstává na ploše přes dvířka (`#desktopIconLogout` / `#studioDesktopIconLogout`) a na `#pendingAlert`.
  - Titlebary oken zobrazují pouze čistý název modulu bez `- <uživatel>` (`Administrativa`, `Servis`, `Databáze`, `Formulář a studio`). Ověřeno v `test/root-owner-superadmin.test.js` a `test/form_studio.test.js`.

---

## [Issue #57] – 2026-11-22: Historie e-mailů s trackováním, 3. switch Pošta, 7. záložka účastníka a filtr Ještě nedostali
* **DB & Repozitář (`007_email_history`, `src/db/repos/email-history.repo.js`, `src/email.js`)**: Nové tabulky `email_campaigns` a `email_logs` ukládají hromadné kampaně i auto-potvrzení (vč. `simulated` a `template_key`). `sendBulkEmails` podporuje `skipAlreadySent` (`customSubject`/`customBody`), testovací e-maily se nelogují.
* **UI Administrativy (`public/js/admin/windows/email-history.js`, `public/admin.html`, `public/js/admin.js`)**: Podzáložka `Pošta → 📜 Historie` (Master–Detail, hledání příjemců, mazání simulací/kampaní), 3. přepínač `✉️ Pošta` s odznakem počtu a tooltipem předmětů, 7. záložka karty účastníka `💬 7. Poznámka & Pošta`, filtr `_email_history` (`🚫 Ještě nedostali` / `✅ Už dostali`) a checkbox `#emailSkipAlreadySent`. Striktně skryto bez práva `canEmail` (`ADR-003`); ověřeno `test/email-history.test.js` (`288/288` OK).

---

## [Issue #55] – 2026-11-22: Root Owner (`superadmin^2`), izolace superadminů & zpřísnění `qa-agent` charty
* **Bezpečnostní hierarchie (`src/auth.js`, `src/routes/admin.js`)**: Exportován `ROOT_OWNER_EMAIL` (`tomasekluksik@gmail.com`) a `isRootOwner(user)`. Účet Root Ownera je neměnný a nesmazatelný pro kohokoliv (`403` na `PATCH`/`approve`/`DELETE`); běžní `superadmin` účty si navzájem nemohou měnit role ani povyšovat na `superadmin` (výhradní právo Root Ownera).
* **Zlatý rámeček UI (`public/css/win98.css`, `public/js/admin.js`)**: Třída `.root-owner-frame` s `👑` kolem jména v tabulce `Servis → Uživatelé` i hlavičkách oken; zamčené akce `🔒` u chráněných účtů.
* **Governance & QA (`.agents/charters/qa-agent.md`, `orchestrator.md`, `GEMINI.md`)**: Povinná kontrola integrity s normami (`ADR-001`–`004`, `CODING_STANDARDS.md`) před otevřením PR; ověřeno `test/root-owner-superadmin.test.js` (`278/278` testů OK).

---

## [Issue #53] – 2026-11-21: Interní poznámky vedoucích, lišta přepínačů a barevné rozlišení plateb
* **Cíl milníku**: Zpřehlednit nástrojovou lištu záložky Registrace v Administrativě, zavést globální interní poznámky k účastníkům (bez synchronizace do Google Sheets a exportů) a přidat barevné rozlišení neuhrazených registrací s filtrem v modálu Sloupce.
* **Klíčové změny**:
  * **Odstranění duplicit a rozšiřitelná lišta přepínačů (`public/admin.html`, `public/css/win98.css`, `public/js/admin.js`)**:
    - Odstraněno tlačítko `📇 Detail` (`#btnOpenCardToolbar`) – detail účastníka se otevírá dvojklikem na řádek; odstraněno tlačítko `✉️ E-mail` (`#btnMailFiltered`) v horní liště Registrací.
    - Nahrazeno lištou přepínačů `#registrationsSwitchesBar` vlevo od exportních tlačítek (stav v `localStorage`, výchozí oba VYP): `💬 Poznámky` (`#switchShowNotes`) a `🎨 Platby` (`#switchPaymentColors`).
  * **Globální interní poznámky (`006_internal_notes` v `src/db/migrations.js`, `src/db.js`, `src/routes/admin.js`)**:
    - Nový sloupec `registrations.internal_note` viditelný pro všechny vedoucí v Administrativě, editovatelný pouze s právem `canEdit` / `superadmin` (jinak `403`), auditovaný v `audit_log` (Time-Travel kompatibilní) a vyloučený ze synchronizace Google Sheets i z CSV/XLSX exportů.
    - Při vypnutém přepínači `💬 Poznámky` se u jména zobrazuje ikona `💬` s tooltipem (a `+💬` po najetí pro `canEdit`); při zapnutém samostatný sloupec `💬 Poznámka`. Kliknutím se otevírá rychlý Win98 dialog `#internalNoteModalBackdrop`, úprava je možná i v kartě účastníka (`#m_internal_note`).
  * **Barevné rozlišení plateb & filtr (`src/domain/payment-status.js`, `src/routes/admin.js`, `public/js/admin.js`)**:
    - Čistý doménový modul Vrstvy 0 `computePaymentColor(record)`: **zelená** (`Zaplaceno` nebo `0 Kč`), **oranžová** (nezaplaceno do 7 dnů od `created_at`), **červená** (nezaplaceno déle než 7 dnů od `created_at`).
    - Pastelové podbarvení řádků při zapnutém přepínači `🎨 Platby` + sekce filtru podle barev (`_payment_color`) v modálu **👁️ Sloupce** s živými počty; kompletní ochrana dle práva ke sloupci `payment_status` (`ADR-003`).
  * **Ověření**: Přidána sada testů `test/admin-notes-payment-colors.test.js` (`npm.cmd run check` = 0 chyb, `npm.cmd test` = `271/271` testů OK).

---

## [v2.7.0+ (PR #45–#51)] – 2026-11-20: Fullscreen Win98 UI, NFC Kiosek stanoviště, Web NFC 1-tap, SSE Live Sync, iPhone skener & sjednocení textů
* **Cíl milníku**: Dotáhnout provozní ergonomii pro reálné nasazení na akci — odstranit vizuální balast, zrychlit otevírání oken, přeměnit **NFC Kiosek** na plnohodnotný mobilní i desktopový nástroj pro párování a stanoviště (Android + iPhone + USB) s real-time synchronizací a vyčistit všechny texty napříč celým webem.
* **Klíčové změny**:
  * **Liquid Glass Controls Polish ([PR #45](https://github.com/luxat26/MCAdmin/pull/45))**: 100% Liquid Glass scrollbary, vlastní výběrové roletky a kalendář v `public/js/participant/liquid-controls.js`, `public/css/participant.css` a `public/css/kiosk.css`.
  * **Fullscreen Win98 okna bez spodní lišty ([PR #47](https://github.com/luxat26/MCAdmin/pull/47))**:
    - Zrušena spodní lišta `#winTaskbar`, `#startMenu` a minimalizace; každé okno má nahoře jen křížek `×` bez spodních tlačítek „Zavřít“, přidána ikona **Odhlásit** na ploše.
    - **Databáze** a **NFC Kiosek** přepracovány do plnohodnotných fullscreen oken (`100vw × 100vh`) sladěných s Administrativou a Servisem.
    - Okamžité synchronní otevírání všech oken + paralelní prefetch (`Promise.all`) a O(1) výběr řádku v tabulce Kiosku.
  * **NFC Kiosek stanoviště, 1-tap Web NFC & vlastní režimy ([PR #48](https://github.com/luxat26/MCAdmin/pull/48))**:
    - DB migrace `005_kiosk_modes` (`registrations.tshirt_picked_up_at`, tabulky `kiosk_modes` a `kiosk_mode_logs`) + repozitář Vrstvy 1 `src/db/repos/kiosk-modes.repo.js` + endpointy v `src/routes/admin/kiosk.routes.js` + test `test/kiosk_modes.test.js`.
    - Vestavěné režimy **Dorazil** a **Trička** (velikost/barva + platba + kontrola objednávky + ruční výjimka `force: true`) a **vlastní režimy organizátorů** (tvorba/mazání jen `superadmin` / `canService`, volitelná kontrola platby a libovolného sloupce registrace).
    - **1-tap mobilní párování** v Android Chrome (`public/js/admin/windows/nfc-scanner.js`): vygeneruje `MC-XXXXXXXX`, zapíše NDEF URL `/kiosk?uid=...` (funkční i pro iPhony účastníků) a uloží do DB bez označení „Dorazil“.
  * **Mobilní NFC UX & anti-reopen guard ([PR #49](https://github.com/luxat26/MCAdmin/pull/49))**:
    - Sloučení KPI počtů přímo do filtračních tlačítek, přesun tlačítka **🖥️ Kiosek** vedle **➕ Nový režim**, zelená fajfka + vibrace + 4s Web NFC foreground guard po zápisu tagu (Android neotevře čerstvě zapsanou URL) a responzivní mobilní Master–Detail rozvržení (`← Zpět`).
  * **Real-time SSE synchronizace ([PR #50](https://github.com/luxat26/MCAdmin/pull/50))**:
    - Služba Vrstvy 2 `src/services/kiosk-events.service.js` (`GET /api/admin/kiosk/events`) a klient `public/js/admin/windows/kiosk-live.js` — okamžitá živá synchronizace pípnutí i úprav mezi mobily a PC bez ztráty fokusu v polích.
  * **iPhone Safari režim obsluhy & celowebový audit textů ([PR #51](https://github.com/luxat26/MCAdmin/pull/51))**:
    - Nový modul `public/js/kiosk-staff.js` + tlačítko **📱 iPhone skener**: přihlášená obsluha na iPhonu po klepnutí na iOS NFC banner rovnou odbaví režim *Dorazil / Trička / vlastní* s velkou barevnou kartou výsledku a okamžitým SSE propisem na PC.
    - Kompletní zjednodušení a sjednocení textů napříč celým webem (emoji přepínače motivu `🌙`/`☀️`, `🟢 Otevřeno` / `🔴 Uzavřeno`, `📡 Přiřadit NFC`, `📡 Spustit skener`, jednotné `🔄 Obnovit`, `💾 Uložit`, `💾 Vytvořit`).

---

## [v2.7.0] – 2026-11-19: Modulární Win98 plocha, 2-úrovňová oprávnění, Okno Servis, Google Drive zálohy & Seed 500
* **Cíl milníku**: Rozdělit správu systému na 5 samostatných modulových pracovišť na Win98 ploše a ve Start menu, zavést 2-úrovňová práva, soustředit servisní agendu do samostatného okna **Servis**, přidat automatické zálohy na **Google Disk** a generátor 500 demo účastníků.
* **Klíčové změny**:
  * **DB migrace `004_modular_permissions` & 2-úrovňová práva (`src/db/migrations.js`, `src/auth.js`)**:
    - Idempotentní migrace přidávající do `users` sloupce `access_admin`, `access_databases`, `access_studio`, `access_kiosk` (výchozí `1`) a `can_manage_databases`, `can_manage_studio`, `can_edit_kiosk` (výchozí `0`).
    - `permissions()` a `publicUser()` implementují 2-úrovňová oprávnění a sjednocený klíč `canService` (`canSync`, `canBackups`, `canAudit`, `canManageUsers`).
    - Striktní modulové guardy v `src/routes/admin.js`, `src/routes/admin/kiosk.routes.js` a `src/server.js` (`GET /` přesměruje na `/admin`, pokud chybí `accessStudio`); běžný admin s `canService` smí spravovat běžné adminy, ale dostane `403` při zásahu do účtu `superadmin` nebo povýšení na `superadmin`.
  * **Google Drive zálohy (`src/services/drive-backup.service.js`, `src/backup.js`, `src/auth.js`, `src/routes/admin/system.routes.js`)**:
    - Nová služba Vrstvy 2 (`parseDriveFolderId`, `getDriveBackupPublicStatus` bez úniku `refreshToken`, `saveDriveBackupTokens`, `updateDriveBackupSettings`, `disconnectDriveBackup`, `uploadBackupToDrive`) + OAuth flow `/auth/google/drive-connect` a endpointy `/api/admin/backups/drive-*`, `/api/admin/backups/:name/upload-drive`.
  * **Deterministický Seed 500 (`src/services/seed.service.js`, `scripts/seed.js`, `src/config.js`, `src/server.js`)**:
    - Extrakce `seedParticipants()` uvnitř `tx()` zachovávající demo NFC kódy `MC-A1B2C3D4` a `MC-DEMO2026` i reálné uživatele; přidán endpoint `POST /api/admin/service/seed` (`canService`) a `AUTO_SEED_MIN_COUNT`.
  * **Win98 Plocha, Taskbar, Start menu & Okno Servis (`public/admin.html`, `public/index.html`, `public/js/admin/windows/service-window.js`, `public/js/admin/core/window-manager.js`, `public/js/admin.js`, `public/js/form.js`, `public/css/win98.css`)**:
    - 5 modulových ikon na ploše i ve Start menu, spodní `#winTaskbar` s přepínáním oken a `#startMenu`, zúžení `#adminTabs` pouze na `Registrace`, `Statistika`, `Pošta`, odstranění nadbytečných Kiosk tlačítek z Administrativy a přesun servisních karet (`logs`, `users`, `sync`, `backups`, `audit`) + Drive záloh a tlačítka `#srvSeed500Btn` do samostatného `#serviceWindow`.
    - Nový 2-úrovňový modál oprávnění a kompletní pokrytí v `test/v27-workspaces.test.js`.

---

## [v2.6.2] – 2026-11-19: Oprava Google OAuth na Railway + Interní servisní chybový log (`canService`)
* **Cíl milníku**: Zprovoznit Google OAuth přihlášení na cloudovém prostředí Railway, zpřehlednit přihlašovací obrazovku mimo localhost a přidat interní sběr a export aplikačních chyb přístupný výhradně uživatelům se servisním oprávněním (`canService` / `superadmin`).
* **Klíčové změny**:
  * **Google OAuth & Login UX**:
    - Nastaveny cloudové proměnné `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` a `SUPERADMIN_EMAILS` na Railway službě `mcadmin-web`.
    - Dynamická detekce HTTPS cookies (`isSecureCookie(req)` s ohledem na `x-forwarded-proto`), detailní logování OAuth chyb a čisté přesměrování chyb callbacku na `/admin?login_error=...` se zobrazením srozumitelného banneru `#loginErrorAlert`.
    - Na produkčních / proxy doménách (`devLogin: false`) jsou vývojářské přepínače rolí a testovací tlačítka (`#devLoginBox`, `#roleSwitcherBar`, `#pendingDevSwitchBtn`) automaticky skryty.
  * **Interní servisní chybový log (`can_service` / `canService`)**:
    - Přidána idempotentní DB migrace `003_service_error_logs` (`users.can_service`, tabulka `service_logs` + indexy) a repozitář Vrstvy 1 `src/db/repos/service-log.repo.js` s redakcí citlivých klíčů/cookies/hesel, rotací na max. 2000 záznamů a formátovačem `formatServiceLogsForCopy()`.
    - Globální zachytávání chyb: HTTP 5xx & API/Auth potíže v `src/server.js`, OAuth chyby v `src/auth.js`, Sheets sync chyby v `src/sheets.js`, e-mailové chyby v `src/email.js`, neošetřené `unhandledRejection` / `uncaughtExceptionMonitor` a klientský sběr JS chyb přes `POST /api/client-error` (`public/js/client-error-reporter.js` + `apiFetch`).
    - Přidány chráněné admin endpointy `GET /api/admin/service-logs`, `GET /api/admin/service-logs/export` a `DELETE /api/admin/service-logs` (`requirePermission('canService', ...)`), správa práva `🛠️ Servisní logy` v modal okně oprávnění uživatele a Win98 modul `public/js/admin/windows/service-logs.js` s tlačítkem **„📋 Kopírovat error log“**.

---

## [v2.6.1] – 2026-11-18: Liquid Glass Public UI (`/f/:slug` & `/kiosk`) + Modularizace `participant.js`
* **Cíl milníku**: Převést veřejný registrační formulář (`/f/:slug`) a veřejný NFC kiosek (`/kiosk`) do moderního designu Airy Liquid Glass (světlý výchozí) / Deep Aurora Glass (tmavý přepínač `mc_public_theme`) při 100% zachování interní Windows 98 administrace (`/admin`, `/`) a modularizovat `public/js/participant.js` pod limit 600 řádků.
* **Klíčové změny**:
  * **[Issue #38](https://github.com/luxat26/MCAdmin/issues/38) – Veřejný formulář (`/f/:slug`) & modularizace `public/js/participant.js`**:
    - `public/participant.html` a `public/css/participant.css` přepracovány do Airy/Deep Aurora Liquid Glass (ambientní `.lg-orb-*`, `#participantThemeToggleBtn`, plovoucí glass lišta kroků `.lg-steps-footer`, skleněné karty pokojů a lůžek `.acc-*`, živá kalkulace `.lg-price-card`).
    - Vyčleněn nový ES6 modul `public/js/participant/accommodation-picker.js` (343 řádků), čímž `public/js/participant.js` klesl z 841 na 547 řádků a byl odebrán ze seznamu `LEGACY_MONOLITHS` v `scripts/check-codebase.js`.
  * **[Issue #38](https://github.com/luxat26/MCAdmin/issues/38) – Veřejný NFC Kiosek (`/kiosk`)**:
    - Vytvořen samostatný Liquid Glass stylopis `public/css/kiosk.css` (nahrazující `win98.css` na `/kiosk`), `public/kiosk.html` doplněn o radar NFC pulz, skládací nástroje (`#kioskToolsAccordion`) a přepínač tématu (`#kioskThemeToggleBtn`).
    - `public/js/kiosk.js` rozšířen o `applyKioskTheme` / `toggleKioskTheme` a Bento / Apple Wallet kartu účastníka (`renderParticipantCardHtml`).
    - Rozšířeny testy v `test/kiosk.test.js` a `test/admin_core.test.js` a kontrola duplicitních ID v `scripts/check-codebase.js` o `public/kiosk.html`.

---

## [v2.6.0] – 2026-11-17: NFC Kiosek, Osobní karta účastníka (`/kiosk`) & Prezence (Check-in)
* **[Issue #33](https://github.com/luxat26/MCAdmin/issues/33) ([PR #35](https://github.com/luxat26/MCAdmin/pull/35)) – Backend & migrace `002_nfc_kiosk`**: Nový L1 repozitář `src/db/repos/kiosk.repo.js` (GDPR whitelist `KIOSK_PUBLIC_FIELDS`, mutace v `tx()`, Time-Travel audit), veřejný `/kiosk` + `/api/kiosk/lookup` a admin router `src/routes/admin/kiosk.routes.js`.
* **[Issue #34](https://github.com/luxat26/MCAdmin/issues/34) ([PR #36](https://github.com/luxat26/MCAdmin/pull/36)) – Terminál `/kiosk` & Admin okno NFC**: `public/kiosk.html` + `public/js/kiosk.js` (USB HID čtečka, Web NFC, 25s odpočet) a Win98 modul `public/js/admin/windows/nfc-kiosk.js` (párování `nfc_uid`, Check-in a vzkazy).

---

## [v2.5.2] – 2026-11-11: Bezpečnostní uzávěra & testovací stabilizace
* **[Issue #25](https://github.com/luxat26/MCAdmin/issues/25) ([PR #28](https://github.com/luxat26/MCAdmin/pull/28)) – Izolace testovacího běhu (`scripts/run-tests.js`)**: Express na portu 3456 s izolovanou `data/test-runner.db` a `DISABLE_SHEETS_SYNC=1`.
* **[Issue #26](https://github.com/luxat26/MCAdmin/issues/26) ([PR #29](https://github.com/luxat26/MCAdmin/pull/29)) – Dev-Login Tunnel Guard (`src/auth.js`)**: `isLocalRequest(req)` a `devLoginEnabled(req)` blokují dev-login přes proxy/Cloudflare Tunnel (`cf-connecting-ip`, `x-forwarded-for`, `cf-ray` aj.).
* **[Issue #27](https://github.com/luxat26/MCAdmin/issues/27) ([PR #30](https://github.com/luxat26/MCAdmin/pull/30)) – CSV Formula Injection (`src/exporters.js`)**: `sanitizeCsvCell(val)` chrání proti `=`, `+`, `-`, `@`, `\t`, `\r` (s výjimkou pro telefony a záporná čísla).

---

## [v2.5.1] – 2026-11-11: Kontrola souladu symbolů, aliasy & klasifikace vrstev
* **Přechodové pravidlo (`src/db.js`)**: Nové repozitáře používají kanonická slovesa (`find*ById`, `list*`), `src/db.js` zachovává aliasy (`getForm`, `allForms`, `allRegistrations`).
* **Fitness Functions (`scripts/check-codebase.js`)**: Kontrola klasifikace vrstev v `src/` (`classifyBackendLayer`), `REQUIRED_EXPORTED_SYMBOLS` a `BANNED_DOC_PATTERNS`.

---

## [v2.5.0] – 2026-11-11: Charty rolí agentů, smyčka s limitem 3 kol & Bootstrap
* **Sdílený protokol (`.agents/charters/README.md`, [PR #23](https://github.com/luxat26/MCAdmin/pull/23))**: Hierarchie norem, šablona `define_subagent`, stavový automat labelů (`status:blocked`), strojové verdikty (`<!-- mcadmin:role=... -->`), `scope-change`.
* **7 chart rolí (`.agents/charters/*.md`)** + **`ADR-007` & `ADR-008` (`.agents/DECISIONS.md`)**: Jeden backend agent s podsekcemi a limit 3 opravných kol.

---

## [v2.4.0] – 2026-11-10: 5 Pilířů proti driftu, ADR Invarianty & Coding Standards
* **[Issue #18](https://github.com/luxat26/MCAdmin/issues/18) ([PR #21](https://github.com/luxat26/MCAdmin/pull/21))**: Extrakce Win98 core ES6 modulů `public/js/admin/core/` (`api.js`, `toast.js`, `window-manager.js`, `state.js` – `adminState` ADR-005, `index.js`).
* **[PR #22](https://github.com/luxat26/MCAdmin/pull/22)**: Vytvořeny `.agents/DECISIONS.md` (`ADR-001`–`ADR-006`), `CODING_STANDARDS.md`, `CONTEXT_MAP.md`, `TODOLIST.md`, `CHANGELOG.md`, `audit.repo.js`, podpora `DB_PATH`/`DISABLE_SHEETS_SYNC` (`ADR-006`) a rozšíření `scripts/check-codebase.js`.

---

## [v2.3.0] – 2026-11-10: Multi-Agentní GitHub Workflow, DB Migrace & Modulární Router
* **[PR #15](https://github.com/luxat26/MCAdmin/pull/15)**: Agentní skills (`.agents/skills/`), `src/AGENTS.md`, `public/AGENTS.md`, GitHub Actions CI a `scripts/check-codebase.js`.
* **[Issue #16](https://github.com/luxat26/MCAdmin/issues/16) ([PR #19](https://github.com/luxat26/MCAdmin/pull/19))**: Verzovaný migrační systém `src/db/migrations.js` (`schema_migrations`, `tx()`); `src/db.js` pod 600 řádky.
* **[Issue #17](https://github.com/luxat26/MCAdmin/issues/17) ([PR #20](https://github.com/luxat26/MCAdmin/pull/20))**: Extrakce `src/routes/admin/middleware.js` a `src/routes/admin/system.routes.js`.

---

## [v1.0.0 – v2.2.0] – Základní MVP & Mission Camp 2026
* Dual-Interface (`/f/:slug` + Win98 `/admin` a `/`), 61 polí MC 2026 (`src/fields.js`, `src/validate.js`), granulární RBAC (`src/auth.js`), obousměrný Google Sheets sync (`src/sheets.js`, `deleted_registrations`), Audit log s Time-Travel (`revertAuditAction`, `rollbackAuditTo`), grafická mapa ubytování (`409 Conflict`) a e-mailový klient s SPAYD QR (`src/email.js`).
