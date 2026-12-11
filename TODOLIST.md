# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Hotové funkce a historie jsou v `CHANGELOG.md` (studený archiv, poslední release `v2.8.0`), přehled nasazení v `docs/STATE_OF_ART.md`.

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.8.0` (2026-12-10, PR #66–#237 shrnuty v `CHANGELOG.md`) + PR #239–#241, #244, #247, #250, #253, #256, #259 (zatím bez záznamu v CHANGELOGu). `main` čistý. Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **MC2027 (25.–29. 3. 2027) – co zbývá nastavit v UI:**
  * **Ceník (PR #244):** Číselníky → Ceník vyplnit (EB 700 do data, Standard 900 do data, Late 1 100, slevy student/sourozenec 200, nováček 100, snídaně 80, oběd/večeře 150, spec. strava 300, tričko 150; sobotář dodá uživatel); vyplněním Standard se ceník zapne. Ve Stravě zaškrtnout „Příplatek“ u diet. Ve Studiu zapnout `is_student`, `first_time`, `sibling_*`, `meals` + práva sloupců. Sourozeneckou slevu **ne** pravidlem (odečetla by se 2×). Výhody týmů upřesní uživatel → značka v textu volby `team_role` (`tričko zdarma` / `-N Kč` / `-50%`);
  * Ubytování (objekty, pokoje, ceny 1 160 / 880) v Číselníkách MC2027 zatím 0 řádků;
  * BLOK5 přepnout na **Sobota dopoledne** v Číselníkách + popisek pole ve Studiu (✅ 2026-12-10 hotové: data akce 25.–29. 3. 2027 u ročníku, „Sobota dopoledne“ v preferovaných časech lektorů);
  * kuchyni pro 🍽️ Jídlo dát právo na sloupce `diet`, `allergies`, `lunch_friday`, `lunch_sunday`;
  * jazyk účastníka (PR #241): ve Studiu zapnout pole `preferred_lang` a dát sloupec do práv rolí; v 🔗 odkazech kiosku zaškrtnout **EN** u Linkstreamu;
  * jmenný rozpis (PR #240): Kača potřebuje modul Administrativa a sloupce `first_name`, `last_name` a `ws_block*`.
* **⚠️ Ověřit na produkci po deployi:**
  * Sheets: zmizení chyby `Range (Registrace!BS1) exceeds grid limits` a list `Workshopy` v tabulce MC2026; staré testovací listy smazat ručně. Přejmenovaný sloupec číselníku nechá v Sheets starý sloupec (smazat ručně).
  * Formát pole `meals` („Pátek (S, O, V)…“) pro nárok na jídlo v kiosku.
  * Service Worker kiosku na mobilu: otevřít svůj odkaz → režim letadlo → obnovit (vestavěný prohlížeč SW nepovolí). Při změně cachovaných souborů zvážit zvýšení `CACHE_NAME` v `/kiosk-sw.js`.
* **📚 Číselníky natrvalo:** `catalogs_live = true`, návrat jen přes tag `pre-catalogs-2026-11-24` + zálohu DB; `catalogs_live` nepřepínat ručně.
* **📧 E-maily (kanály [#246](https://github.com/luxat26/MCAdmin/issues/246), nasazeno 2026-12-10):** produkce posílá přes 2 Google Apps Script relaye (`tools/email-relay.gs`, každý ~100 příjemců/den): **formuláře** (potvrzení registrace, e-maily lektorům) pod `forms.missioncamp@gmail.com` přes `EMAIL_RELAY_FORMS_*` s Reply-To na info; **týmová schránka** (hromadné rozesílky, test) pod `info.missioncamp@gmail.com` přes `EMAIL_RELAY_*`. Odesílatel v nastavení `info.missioncamp@gmail.com`. Starý relay pod `missioncamp7@gmail.com` po pár dnech smazat. Od února Railway Pro → SMTP: kanál `forms` pak potřebuje vlastní `SMTP_FORMS_*` (jinak jde přes info).
* 🔴 **Každé skutečné odeslání e-mailu jen se souhlasem uživatele** (CLAUDE.md §1); mimo Railway kód vždy vynutí simulaci (`isRealEmailAllowed()`).
* **Moduly u limitu 600 ř.:** `feedback-tickets.js` 595, `src/auth.js` 587, `live-mail.repo.js` 584 – při další úpravě nejdřív rozdělit.
* **Známé drobnosti (neškodné):** serverové fallbacky `|| 1` na ročník (`admin.js`, `public.js`, `sheets-views.js`) a kiosk sken bez kontroly ročníku (UI posílá `formId`); `column-values` a Sheets pohledy bez sloupců mohou vrátit klíče vlastních otázek jiného ročníku; `/api/program` nevrací data akce.
* **Prostředí:** ⚠️ `npm.cmd test` spouštěj přes **PowerShell** – v Bash sandboxu testovací server nenaběhne do 10 s. Testy běží izolovaně na dynamickém portu s DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). `CLAUDE.md` a `GEMINI.md` musí být vždy totožné (kontroluje `npm.cmd run check`). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

> **Produkční tickety (2026-12-10):** uzavřené `#9–#23`, `#25–#28`. Aktivní: `#24` (MC Google Disk + Sheets). Přepisy porad: `porady/` (mimo Git).

### P1 – Nejvyšší priorita (produkční opravy)
1. **🟠 Ticket #24 – Napojit MC Google účet (`missioncamp7@gmail.com`) naostro:**
   * **Google Disk zálohy:** *Servis → Zálohy & Google Disk* přihlásit pod `missioncamp7@gmail.com`; v Google Cloud Console ověřit u OAuth consent screenu režim *In production*, aby `refreshToken` nevypršel po 7 dnech.
   * **Google Sheets:** MC2026 zůstává v osobní tabulce přes `GOOGLE_SHEET_ID`; pro MC2027 založit prázdnou tabulku na Disku `missioncamp7@gmail.com`, nasdílet ji e-mailu service accountu jako Editor a vložit odkaz u MC2027 ve Správě databází → ✏️ Upravit.

> **🔍 Noční audit 2026-12-11** – detaily, `file:line` a návrhy oprav v [`docs/AUDIT-2026-12.md`](docs/AUDIT-2026-12.md). Bod 3 ověřen naživo na lokální instanci.
2. **🟠 Zbytek úniků přes audit (ADR-003, navazuje na PR #259):** `POST /audit/:id/revert` a `/rollback-to` vrací v `result` skutečné `from`/`to` i u nepovoleného sloupce (`src/db/repos/audit.repo.js:133`) → u ne-superadmina zúžit; jména v `note` (create/delete/kiosk) bez ohledu na práva; smazané vlastní pole se v `maskAuditRows` nemaskuje (zvážit allow-list).
3. **🟠 Opakované `seq_id` po smazání poslední registrace:** nová přihláška dostane číslo smazané; po obnově z Time-Travel jsou 2 záznamy se stejným `seq_id`, Sheets řádek „bliká“ → přidělovat nad tombstony, UNIQUE `(form_id, seq_id)`.
4. **🔴 OAuth callback Google Disku bez kontroly přihlášení/`canService`:** útočník může napojit noční zálohy celé DB na svůj Disk → v drive větvi vyžadovat oprávněnou relaci + test.
5. **🔴 Auto-seed při startu umí smazat produkci:** `AUTO_SEED_MIN_COUNT` + `<50` registrací → `DELETE` registrací i audit logu; ověřit, že na Railway není nastaveno, a v produkci seed zakázat; z `Dockerfile` odstranit `SEED_DEMO_IF_EMPTY=1`.
6. **🟠 Rate-limity za proxy Railway (ověřit):** `trust proxy = loopback` → `req.ip` je IP proxy, limit 20 registrací / 10 min by platil pro všechny dohromady (start registrací MC2027).

### P2 – Střední priorita
* **🍽️ Strava lektorů – potřeba vyřešit:** rozhodnout, jestli lektoři stravu na místě platí. Ceník (PR #244) počítá jen registrace účastníků; u lektora se ukládá jen Ano/Ne (`meals_wanted`). Pokud platí, doplnit ve Studiu k poli „Zájem o stravu na místě“ nápovědu s cenou (snídaně / oběd / večeře, kdy a jak se platí).
* **🔒 Zamknout výchozí sloupce číselníků (Tier 2, DB migrace):** seed zakládá některé výchozí sloupce jako vlastní (`locked: false` v `src/domain/catalog-seed.js`), takže v dialogu Sloupce jdou přejmenovat a nabízí se Odebrat. Cíl: všechny výchozí sloupce systémové (🔒), měnit / mazat jdou jen sloupce přidané uživatelem; migrace `is_locked = 1` pro existující ročníky. Předtím prověřit každý sloupec: Workshopy → Poznámka pro techniku (portál „Technika & vybavení“, Rozpis místností, e-mail lektorovi), Lektoři → Poznámka (portál, e-mail), Ubytovací objekty → Zkratka, Popis a Pokoje → Štítek, Barva štítku (výběr ubytování), Strava → Pro kuchyň (kód nečte), Ceník → Položka.

* **🔍 Audit P2 (detail v `docs/AUDIT-2026-12.md`):** SMTP s `rejectUnauthorized: false`; servisní uživatel si sám přidělí všechna práva; zápisy mimo `tx()` v `src/auth.js`; neatomické smazání registrace; Time-Travel (vrácení „create“ bez snapshotu, dvojí vrácení, rollback bez SAVEPOINT); anonymní přílohy lektorů bez úklidu + rotace tokenu cizím lookupem; časové pásmo serveru (ověřit `TZ` na Railway); `recheckAll` ignoruje `formId`.

### P3 – Poznámky na později
* **🧹 Audit P3 – úklid (detail v `docs/AUDIT-2026-12.md`):** duplicity Pošta × Pošta Live (~5 200 ř.), 6× `escapeHtml`, dvojí mapování oprávnění; 697 inline stylů v `admin.html`; ~70 zbytečných `export`, 13 mrtvých CSS tříd, mrtvá větev migrací, `scripts/migrate-normalize.js`; zastaralá čísla v dokumentaci; chybějící testy (OAuth callback, `GET /audit`, zálohy, Sheets).
* **📧 Okrajové případy kanálů e-mailů ([#246](https://github.com/luxat26/MCAdmin/issues/246)):** `verifySmtp()` při nastaveném jen `EMAIL_RELAY_FORMS_*` (bez `EMAIL_RELAY_*`) ověří SMTP místo forms relay; selhání pingu forms relay shodí celé „Ověřit spojení“ i při funkčním týmovém relay (vracet stav každého relay zvlášť).
* **📊 Statistiky, tickety a externí integrace (čeká na podklady):** úpravy statistik a formuláře podle ticketů; případná integrace s Registrovnou (Honza Smutný) a webem přes `GET /api/program` (Oliver).
* **API programu pro web ([#187](https://github.com/luxat26/MCAdmin/issues/187), odloženo):** na Railway nastavit `PROGRAM_API_TOKEN` (min. 16 znaků), předat správci webu bezpečně, zjistit další pole. Běží nad ⭐ aktuálním ročníkem.
* **💶 Platby v EUR** (odloženo z epicu #192).
* **Lektorský portál EN:** zbylé serverové hlášky jen česky (429 rate limit, 409 „registrace pro e-mail už existuje“, chyby příloh) – případně přes `code` mapovaný na klientu jako `PORTAL_CLOSED`.
* *(Volitelné)* Read-only přístup tokenu `TICKETS_API_TOKEN` k `GET /api/admin/service-logs/export` (`npm.cmd run tickets -- logs`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [PR #259](https://github.com/luxat26/MCAdmin/pull/259) | **Bezpečnost (#258, ADR-003): odpověď `POST`/`PATCH /registrations` jen s povolenými sloupci, `GET /audit` maskuje hodnoty a snapshoty nepovolených sloupců** | ✅ Merged |
| [PR #256](https://github.com/luxat26/MCAdmin/pull/256) | **Administrace: úklid návodů k ovládání a podnadpisů, sloupec Kapacita ve Workshopech, dialog Sloupce bez posuvníku, výchozí „Sobota dopoledne“ u lektorů** | ✅ Merged |
| [PR #253](https://github.com/luxat26/MCAdmin/pull/253) | **Lektorský portál (#252): doba pobytu výběrem v kalendáři – příjezd/odjezd + část dne, meze podle dat akce ročníku** | ✅ Merged |
| [PR #250](https://github.com/luxat26/MCAdmin/pull/250) | **Lektorský portál: potvrzovací e-mail „Úprava podkladů lektora“ po každém uložení (limit 20/10 min/IP), pravdivá hláška `emailSent`** | ✅ Merged |
| [PR #247](https://github.com/luxat26/MCAdmin/pull/247) | **E-mailové kanály (#246): formuláře přes `EMAIL_RELAY_FORMS_*` s Reply-To na info, rozesílky přes týmový relay** | ✅ Merged |
