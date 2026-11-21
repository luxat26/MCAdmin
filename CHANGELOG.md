# 📜 MCAdmin – Historická kronika vývoje a architektury (`CHANGELOG.md`)

Tento soubor zaznamenává chronologickou historii všech verzí, architektonických milníků a uzavřených GitHub Issues v projektu **MCAdmin (`luxat26/MCAdmin`)**. Slouží lidem i AI agentům k okamžitému pochopení, **kdy, jak a proč** byly jednotlivé části systému postaveny.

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
  * **Ověření**: Přidána sada testů `test/admin-notes-payment-colors.test.js` (`npm.cmd run check` = 0 chyb, `npm.cmd test` = `267/267` testů OK).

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
* **Cíl milníku**: Přidat do systému plnohodnotný prototyp NFC informačního kiosku a osobní karty účastníka (`/kiosk` a `/kiosk?uid=<kod>`), včetně správy párování NFC visaček, rychlé recepční prezence (Check-in) a osobních vzkazů od organizátorů ve Windows 98 administraci.
* **Klíčové změny**:
  * **[Issue #33](https://github.com/luxat26/MCAdmin/issues/33) ([PR #35](https://github.com/luxat26/MCAdmin/pull/35)) – DB migrace `002_nfc_kiosk`, doménový repozitář `src/db/repos/kiosk.repo.js` & API endpointy**:
    - V `src/db/migrations.js` přidána idempotentní migrace `002_nfc_kiosk` rozšiřující tabulku `registrations` o interní sloupce `nfc_uid`, `checked_in_at`, `kiosk_message` a parciální unikátní index `idx_registrations_nfc_uid` (mimo `FIELDS`, aby neovlivnily veřejný formulář a Google Sheets).
    - Vytvořen repozitář Vrstvy 1 `src/db/repos/kiosk.repo.js` se striktním GDPR whitelistem (`KIOSK_PUBLIC_FIELDS`), sloupcovou slepotou (`ADR-003`), mutacemi v `tx()` (`ADR-001`) a plnou podporou Time-Travel obnovy (`ADR-002`).
    - Přidány routy `GET /kiosk`, `GET /api/kiosk/lookup` a modulární admin router `src/routes/admin/kiosk.routes.js` (`GET /api/admin/kiosk/participants`, `POST /api/admin/kiosk/generate-uid`, `PATCH /api/admin/kiosk/participants/:id`, `POST /api/admin/kiosk/scan`).
  * **[Issue #34](https://github.com/luxat26/MCAdmin/issues/34) ([PR #36](https://github.com/luxat26/MCAdmin/pull/36)) – Responzivní Win98 terminál `/kiosk` & Admin okno „NFC Kiosek & Prezence"**:
    - Vytvořen samostatný terminál `public/kiosk.html` + `public/js/kiosk.js` fungující jak v režimu uvítací obrazovky (globální poslech USB HID čtečky, Web NFC pro Android, ruční/demo zadání), tak v režimu přímé URL z NFC karty (`/kiosk?uid=<kod>` pro iPhone i Android), s 25s automatickým odpočtem a možností pozastavení.
    - Vytvořeno modulární Win98 okno `public/js/admin/windows/nfc-kiosk.js` v `public/admin.html` s KPI přehledem, rychlým recepčním Check-in skenerem, generováním/párováním `nfc_uid`, kopírováním přesné NDEF URL pro zápis na NFC kartu na 1 kliknutí a správou osobních vzkazů (`kiosk_message`).

---

## [v2.5.2] – 2026-11-11: Bezpečnostní uzávěra & testovací stabilizace (Izolace testů, Dev-Login Tunnel Guard, CSV Formula Injection)
* **Cíl milníku**: Dokončit trojici klíčových bezpečnostních a infrastrukturních opatření (#25, #26, #27), eliminovat riziko zneužití dev-loginu přes externí Cloudflare tunnel / proxy, odstínit živou SQLite databázi i Google Sheets sync během testů a zabezpečit tabulkové exporty proti CSV/Formula injection útokům.
* **Klíčové změny**:
  * **[Issue #25](https://github.com/luxat26/MCAdmin/issues/25) ([PR #28](https://github.com/luxat26/MCAdmin/pull/28)) – Izolace testovacího běhu (`scripts/run-tests.js`)**:
    - Vytvořen izolovaný test runner spouštějící Express server na portu 3456 s dedikovanou dočasnou SQLite databází `data/test-runner.db` a `DISABLE_SHEETS_SYNC=1`.
    - Živá databáze `data/app.db` a reálný Google Sheets synchronizátor jsou plně odstíněny od testovacích zásahů.
  * **[Issue #26](https://github.com/luxat26/MCAdmin/issues/26) ([PR #29](https://github.com/luxat26/MCAdmin/pull/29)) – Zabezpečení dev-loginu proti proxy a tunelům**:
    - Funkce `isLocalRequest(req)` a `devLoginEnabled(req)` v `src/auth.js` striktně kontrolují hlavičky proxy/tunelů (`cf-connecting-ip`, `x-forwarded-for`, `x-real-ip`, `forwarded`, `true-client-ip`, `cf-ray`).
    - Jakýkoliv přístup zvenčí (včetně Cloudflare Tunnel) má dev-login a rychlé přihlášení na jedno kliknutí nekompromisně zakázané.
  * **[Issue #27](https://github.com/luxat26/MCAdmin/issues/27) ([PR #30](https://github.com/luxat26/MCAdmin/pull/30)) – Ochrana CSV exportu proti Formula Injection**:
    - V `src/exporters.js` zavedena funkce `sanitizeCsvCell(val)` neutralizující znaky `=`, `+`, `-`, `@`, `\t`, `\r` úvodním apostrofem `'` a bezpečným CSV escapováním v uvozovkách.
    - Zachovány exaktní výjimky pro validní mezinárodní/národní telefonní čísla (`/^\+\d[\d\s]*$/`) a záporná čísla (`/^-\d+(\.\d+)?$/`).
    - Doplněna komplexní sada testů v `test/validate.test.js` (celkem 205/205 testů se 100% úspěšností).

---

## [v2.5.1] – 2026-11-11: Kontrola souladu symbolů norem s kódem, přechodové pravidlo aliasů & 100% klasifikace vrstev
* **Cíl milníku**: Odstranit poslední drobné nesrovnalosti v chartách a zavést automatickou kontrolu, aby normy nikdy neodkazovaly na neexistující funkce a aby v `src/` nemohl vzniknout nezařazený soubor mimo 4 vrstvy.
* **Klíčové změny**:
  * **Přechodové pravidlo pro starší názvy v `src/db.js` (`.agents/CODING_STANDARDS.md`, `.agents/charters/backend-agent.md`)**: Nové doménové repozitáře v `src/db/repos/*.repo.js` používají kanonická slovesa (`find*ById`, `list*`), zatímco `src/db.js` zachovává zpětně kompatibilní re-export aliasy (`getForm`, `allForms`, `allRegistrations`).
  * **Nové architektonické kontroly v `scripts/check-codebase.js`**:
    1. Kontrola 100% zařazení každého `.js` souboru v `src/` do jedné ze 4 vrstev (`classifyBackendLayer`).
    2. Kontrola souladu dokumentovaných kanonických exportů (`REQUIRED_EXPORTED_SYMBOLS`) s reálným kódem a zákaz neexistujících symbolů (`BANNED_DOC_PATTERNS`, např. `filterAllowedColumns`, `can_accommodation`).
  * **Oprava odkazů a překlepů**: Opraveny relativní odkazy v `.agents/DECISIONS.md` (`ADR-007`), šablona v `.agents/charters/spec-architect.md` a překlep v `.agents/charters/integrations-agent.md`.

---

## [v2.5.0] – 2026-11-11: Charty rolí agentů, smyčka s limitem 3 kol & Bootstrap z repozitáře
* **Cíl milníku**: Přesunout definice, rozsah oprávnění, šablony a Definition of Done všech 7 rolí AI agentů přímo do verzovaného repozitáře (`.agents/charters/`), zavést měřitelnou smyčku zpětné vazby s limitem 3 opravných kol a automaticky hlídat strukturu chart.
* **Klíčové změny**:
  * **Sdílený protokol (`.agents/charters/README.md`, [PR #23](https://github.com/luxat26/MCAdmin/pull/23))**: Hierarchie norem (úroveň 1–7), soupiska rolí, šablona bootstrapu (`define_subagent` při startu session), stavový automat GitHub labelů včetně `status:blocked`, strojové značky verdiktů (`<!-- mcadmin:role=... verdict=... round=... -->`), pravidlo `scope-change`, dočasné řízení sdíleného serveru na portu `3000` a zákaz `git tag -f`.
  * **7 chart rolí (`.agents/charters/*.md`)**: `orchestrator.md`, `spec-architect.md` (AC ve formátu Given/When/Then, rozsah diffu ~400 ř.), `backend-agent.md` (podsekce DB / API / Auth), `frontend-agent.md` (podsekce Win98 Admin vs. mobilní Veřejný formulář), `integrations-agent.md` (idempotence, retry/backoff, `DISABLE_SHEETS_SYNC`, `valueInputOption=RAW`), `qa-agent.md` (oddělení `qa-reject` od `qa-env-failure`), `review-agent.md` (`blocker` / `major` / `minor` / `nit`, 100% read-only).
  * **Architektonická rozhodnutí `ADR-007` a `ADR-008` (`.agents/DECISIONS.md`)**: Jeden backend agent s podsekcemi (žádné dělení podle jazyka/technologie bez datové potřeby) a pevný limit 3 opravných kol s eskalací `status:blocked`.

---

## [v2.4.0] – 2026-11-10: 5 Pilířů proti architektonickému driftu, ADR Invarianty & Coding Standards
* **Cíl milníku**: Zavést nekompromisní inženýrské normy, strojovou mapu kontextu a automatické architektonické kontroly (Fitness Functions), aby multi-agentní vývoj neztratil konzistenci ani po měsících vývoje.
* **Klíčové změny**:
  * **[Issue #18](https://github.com/luxat26/MCAdmin/issues/18) ([PR #21](https://github.com/luxat26/MCAdmin/pull/21))**: Extrakce základních Win98 frontend utilit z monolitu `public/js/admin.js` do čistých ES6 modulů v `public/js/admin/core/` (`api.js`, `toast.js`, `window-manager.js`, `state.js`, `index.js`) + unit testy v `test/admin_core.test.js`.
  * **Centrální stavový store (`public/js/admin/core/state.js` – ADR-005)**: Zaveden objekt `adminState` pro bezpečné sdílení stavu mezi ES6 moduly oken.
  * **Doménový repozitář `src/db/repos/audit.repo.js` (ADR-004)**: Vyčlenění SQL dotazů nad `audit_log` ze `src/routes/admin/system.routes.js` do Vrstvy 1.
  * **Architektonické invarianty a standardy ([PR #22](https://github.com/luxat26/MCAdmin/pull/22))**: Vytvořeny soubory `.agents/DECISIONS.md` (`ADR-001` až `ADR-006`), `.agents/CODING_STANDARDS.md`, `.agents/CONTEXT_MAP.md`, `TODOLIST.md` a `CHANGELOG.md`.
  * **Testovací izolace (`ADR-006`)**: Podpora `DB_PATH` a `DISABLE_SHEETS_SYNC` v `src/config.js`, `src/db.js` a `src/sheets.js`.
  * **Rozšířené Fitness Functions (`scripts/check-codebase.js`)**: Kontrola UTF-8 integrity (zákaz `\uFFFD`), 4-vrstvého směru importů, zákazu `db.prepare` v routerech, zákazu surového `fetch('/api/admin')` v okenních modulech a unikátnosti `id="..."` v HTML souborech.

---

## [v2.3.0] – 2026-11-10: Multi-Agentní GitHub Workflow, DB Migrace & Modulární Admin Router
* **Cíl milníku**: Vybudovat autonomní tovární linku specializovaných AI agentů (`spec-architect`, `backend-agent`, `frontend-agent`, `integrations-agent`, `qa-agent`, `review-agent`) řízenou přes GitHub Issues a Pull Requesty.
* **Klíčové změny**:
  * **[PR #15](https://github.com/luxat26/MCAdmin/pull/15)**: Vytvořeny agentní skills v `.agents/skills/` (`gh-autopilot-pipeline`, `gh-spec-breakdown`, `gh-issue-worker`, `gh-qa-review`), adresářová pravidla `src/AGENTS.md` a `public/AGENTS.md`, GitHub Actions CI (`.github/workflows/ci.yml`), šablony pro Issues/PR a statický hlídač `scripts/check-codebase.js`.
  * **[Issue #16](https://github.com/luxat26/MCAdmin/issues/16) ([PR #19](https://github.com/luxat26/MCAdmin/pull/19))**: Zaveden verzovaný migrační systém v `src/db/migrations.js` s tabulkou `schema_migrations` a atomickým během uvnitř `tx()`. Soubor `src/db.js` zmenšen z 801 na 594 řádků (pod 600řádkový limit).
  * **[Issue #17](https://github.com/luxat26/MCAdmin/issues/17) ([PR #20](https://github.com/luxat26/MCAdmin/pull/20))**: Vyčleněn autorizační middleware `src/routes/admin/middleware.js` (`requireAuth`, `requirePermission`, `requireSuperadmin`) a systémový sub-router `src/routes/admin/system.routes.js` (`/backups*` a `/audit*`).

---

## [v1.0.0 – v2.2.0] – Základní MVP & Mission Camp 2026 Funkcionalita
* **Klíčové milníky**:
  * Dual-Interface architektura: Veřejný responzivní krokový formulář (`/f/:slug`) + interní víceokenní retro administrace Windows 98 (`/admin` a Form Studio `/`).
  * 61 specifických polí pro Mission Camp 2026 (`src/fields.js`) s normalizací telefonů, jmen, PSČ a e-mailů (`src/validate.js`).
  * Granulární RBAC oprávnění po modulových právech i jednotlivých sloupcích (`src/auth.js`).
  * Obousměrná synchronizace s Google Sheets (`src/sheets.js`) se 3cestným diffem (`sync_snapshot`) a ochranou smazaných záznamů (`deleted_registrations`).
  * Audit log s podporou Time-Travel návratu jednotlivé akce (`revertAuditAction`) i hromadného rollbacku (`rollbackAuditTo`).
  * Grafická mapa ubytování (budovy, pokoje, lůžka, ochrana proti dvojí rezervaci `409 Conflict`, červené zvýraznění vybraného pokoje ve Form Studiu).
  * Interní e-mailový klient s generováním SPAYD platebních QR kódů a převodem českých účtů na IBAN (`src/email.js`).
