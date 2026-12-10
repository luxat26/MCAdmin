# 📜 MCAdmin – Historická kronika vývoje a architektury (`CHANGELOG.md`)

Tento soubor zaznamenává chronologickou historii všech verzí, architektonických milníků a uzavřených GitHub Issues v projektu **MCAdmin (`luxat26/MCAdmin`)**. Slouží lidem i AI agentům k okamžitému pochopení, **kdy, jak a proč** byly jednotlivé části systému postaveny.

---

## [v2.8.0] – 2026-12-10: Číselníky, ročníky (MC2027), lektorský portál, Platby, rozšířený kiosek & e-mail relay (PR #66–#237)
* **Cíl milníku**: Připravit systém na více ročníků (MC2026 → MC2027 proběhne 25.–29. 3. 2027), nahradit pevné hodnoty číselníky, otevřít lektorský portál, zpracovat platby z výpisu a dotáhnout kiosek pro provoz na akci. Detaily jsou v jednotlivých PR.
* **Workflow & architektura**:
  * Lean Autopilot v3 s jedním `verify-agent`, automatická `CONTEXT_MAP.md` a Hot Handover ([PR #67](https://github.com/luxat26/MCAdmin/pull/67)), skill `karpathy-guidelines` ([PR #71](https://github.com/luxat26/MCAdmin/pull/71)), `CLAUDE.md` = `GEMINI.md` ([PR #218](https://github.com/luxat26/MCAdmin/pull/218)).
  * Modularizace pod strop 600 ř./modul ([PR #91](https://github.com/luxat26/MCAdmin/pull/91), [#96](https://github.com/luxat26/MCAdmin/pull/96), [#98](https://github.com/luxat26/MCAdmin/pull/98), [#100](https://github.com/luxat26/MCAdmin/pull/100), [#134](https://github.com/luxat26/MCAdmin/pull/134)) a Fáze 4a–4d: `src/sheets.js`, `admin.js`, `form.js`, `#recordEditForm` ze SSOT `FIELDS` ([PR #136](https://github.com/luxat26/MCAdmin/pull/136), [#159](https://github.com/luxat26/MCAdmin/pull/159), [#162](https://github.com/luxat26/MCAdmin/pull/162), [#165](https://github.com/luxat26/MCAdmin/pull/165)); izolované paralelní testy na dynamickém portu ([PR #130](https://github.com/luxat26/MCAdmin/pull/130)).
* **📚 Číselníky** (epic #102, [PR #104](https://github.com/luxat26/MCAdmin/pull/104)–[#118](https://github.com/luxat26/MCAdmin/pull/118), [#148](https://github.com/luxat26/MCAdmin/pull/149)): workshopy, lektoři, místnosti, časové bloky, strava, trička, ubytování; kaskáda přejmenování, Time-Travel, aliasy, vlastní `select` pole. Natrvalo (`catalogs_live = true`, průvodce migrace odebrán v [PR #177](https://github.com/luxat26/MCAdmin/pull/177); návrat jen tag `pre-catalogs-2026-11-24` + záloha DB). Virtuální tabulka Workshopy po termínech s detailem vizitky ([PR #206](https://github.com/luxat26/MCAdmin/pull/206)), rozpis místností a techniky ([PR #156](https://github.com/luxat26/MCAdmin/pull/156)), hlídač dopadu zrušení workshopu ([PR #154](https://github.com/luxat26/MCAdmin/pull/154)).
* **🗂️ Ročníky**: číselníky, lektorské účty a schéma portálu po ročnících (migrace `019_catalogs_per_form`, `ADR-010`, [PR #195](https://github.com/luxat26/MCAdmin/pull/195)), vlastní otázky po ročnících ([PR #197](https://github.com/luxat26/MCAdmin/pull/197)), data akce `event_start`/`event_end` (migrace `020`, [PR #199](https://github.com/luxat26/MCAdmin/pull/199)), ⭐ aktuální ročník všude ([PR #202](https://github.com/luxat26/MCAdmin/pull/202)), převzetí ubytování/strav/triček/polí z jiného ročníku ([PR #221](https://github.com/luxat26/MCAdmin/pull/221)), Google Sheets tabulka pro každý ročník (migrace `022`, [PR #231](https://github.com/luxat26/MCAdmin/pull/231)).
* **📝 Registrační formulář**: podmínky formuláře `hide`/`hide_section`/`set`/`discount` + `all`/`any` (#121, migrace `013`, [PR #125](https://github.com/luxat26/MCAdmin/pull/125)–[#138](https://github.com/luxat26/MCAdmin/pull/138)), výpočet ceny na serveru ([PR #137](https://github.com/luxat26/MCAdmin/pull/137)), vizitky workshopů ([PR #153](https://github.com/luxat26/MCAdmin/pull/153)), sourozenecká sleva ([PR #201](https://github.com/luxat26/MCAdmin/pull/201)), barvy MC `#FFD501`/`#364348`/`#191816` ve veřejném UI ([PR #210](https://github.com/luxat26/MCAdmin/pull/210), [#212](https://github.com/luxat26/MCAdmin/pull/212)), Form Studio jen editor ([PR #178](https://github.com/luxat26/MCAdmin/pull/178)), čistá plocha `/` s podadresami modulů ([PR #168](https://github.com/luxat26/MCAdmin/pull/168)).
* **🎤 Lektorský portál `/lektori`**: schéma, přílohy, účty, CZ/EN Magic-Link e-maily, UI ze schématu upravitelného ve Studiu (migrace `015`, `016`, `023`; [PR #150](https://github.com/luxat26/MCAdmin/pull/150)–[#152](https://github.com/luxat26/MCAdmin/pull/152), [#180](https://github.com/luxat26/MCAdmin/pull/180)–[#184](https://github.com/luxat26/MCAdmin/pull/184), [#234](https://github.com/luxat26/MCAdmin/pull/234)); `GET /api/program` pro web akce s Bearer `PROGRAM_API_TOKEN` ([PR #188](https://github.com/luxat26/MCAdmin/pull/188)).
* **💰 Platby** (epic #192, migrace `017`, `018`, [PR #193](https://github.com/luxat26/MCAdmin/pull/193)): import xlsx výpisu od účetní, párování podle jména a částky, stavy `Nedoplatek`/`Přeplatek`, splatnost a upomínky, právo `canPayments`. Odloženo: EUR.
* **🪪 NFC kiosek `/kiosk`**: režimy účastníka po dvojkliku ([PR #94](https://github.com/luxat26/MCAdmin/pull/94)), zjednodušený režim „jen dnešní den“ ([PR #208](https://github.com/luxat26/MCAdmin/pull/208)), rychlé odkazy ([PR #222](https://github.com/luxat26/MCAdmin/pull/222)), 🔐 Admin a 🪪 Karta ve skeneru ([PR #223](https://github.com/luxat26/MCAdmin/pull/223)), 🍽️ výdej jídla S/O/V se zvukem skeneru (migrace `021`, [PR #225](https://github.com/luxat26/MCAdmin/pull/225)), 👤 Guest mód ([PR #227](https://github.com/luxat26/MCAdmin/pull/227)), 📶 offline karta s Service Workerem `/kiosk-sw.js` ([PR #228](https://github.com/luxat26/MCAdmin/pull/228)).
* **✉️ Pošta & provoz**: Pošta Live na kartě účastníka s potvrzením přečtení ([PR #70](https://github.com/luxat26/MCAdmin/pull/70), [#76](https://github.com/luxat26/MCAdmin/pull/76)), tickety zpětné vazby + CLI `npm.cmd run tickets` ([PR #73](https://github.com/luxat26/MCAdmin/pull/73), [#80](https://github.com/luxat26/MCAdmin/pull/80)), jednosměrná synchronizace do Google Sheets ([PR #87](https://github.com/luxat26/MCAdmin/pull/87)), Google Apps Script relay při blokovaném SMTP ([PR #213](https://github.com/luxat26/MCAdmin/pull/213)), skutečný e-mail jen na Railway a se souhlasem uživatele ([PR #215](https://github.com/luxat26/MCAdmin/pull/215), [#216](https://github.com/luxat26/MCAdmin/pull/216), [#226](https://github.com/luxat26/MCAdmin/pull/226)).
* **🖥️ Win98 admin**: tlačítko Zpět a gesta na mobilu přes History API ([PR #92](https://github.com/luxat26/MCAdmin/pull/92)), řazení kliknutím na hlavičku ([PR #95](https://github.com/luxat26/MCAdmin/pull/95)), klávesová navigace a editace dvojklikem ([PR #126](https://github.com/luxat26/MCAdmin/pull/126)), produkční tickety #9–#28.
* **Ověření**: `npm.cmd run check` = 0 chyb, `npm.cmd test` = `875/875` testů v 97 sadách.

---

## [v2.7.x (PR #45–#66)] – 2026-11-20 až 2026-11-22: Fullscreen Win98, NFC stanoviště, poznámky, historie e-mailů, Root Owner & chytré filtry
*Zhuštěno 2026-12-10 kvůli limitu 24 KB; plné znění v Git historii tohoto souboru.*
* **Fullscreen Win98 & NFC kiosek (PR #45–#51)**: okna bez spodní lišty, Liquid Glass ovládací prvky veřejného UI, režimy stanoviště Dorazil / Trička / vlastní (migrace `005_kiosk_modes`), 1-tap Web NFC párování na Androidu, SSE živá synchronizace (`kiosk-events.service.js`), iPhone režim obsluhy (`kiosk-staff.js`), sjednocení textů.
* **Interní poznámky & barvy plateb (#53)**: `registrations.internal_note` (migrace `006`, mimo Sheets i exporty, editace jen `canEdit`), přepínače `💬 Poznámky` / `🎨 Platby`, L0 `computePaymentColor()` s filtrem `_payment_color`.
* **Root Owner (#55)**: neměnný a nesmazatelný účet `ROOT_OWNER_EMAIL` (`isRootOwner()`), superadmini si navzájem nemění role, zlatý rámeček `.root-owner-frame`.
* **Historie e-mailů (#57)**: tabulky `email_campaigns` / `email_logs` (migrace `007`), podzáložka `📜 Historie`, přepínač `✉️ Pošta`, 7. záložka karty účastníka a filtr „Ještě nedostali“.
* **Čistší UI (#59, #61, #63)**: odhlášení a info o uživateli jen na ploše, Win98 hover náhledy `#winHoverTooltip`, proklik bubliny poznámky do 7. karty, stránkování `Vše`, odstranění návodných textů.
* **Chytré filtry (#65)**: L0 `src/domain/column-filters.js` (víceúsekové OR filtry dat a čísel, textové režimy, čipy), jednoosý Win98 slider, dropdown `📤 Export ▾`.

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
