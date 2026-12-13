# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Hotové funkce a historie jsou v `CHANGELOG.md` (studený archiv, poslední release `v2.8.0`), přehled nasazení v `docs/STATE_OF_ART.md`.

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.8.0` (2026-12-10, PR #66–#237 shrnuty v `CHANGELOG.md`) + PR #239–#241, #244, #247, #250, #253, #256, #259, #261, #263, #265, #267, #269, #273, #274, #278, #282, #284–#286, #288, #290, #292 (zatím bez záznamu v CHANGELOGu). `main` čistý. Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **MC2027 (25.–29. 3. 2027) – co zbývá nastavit v UI:**
  * **Ceník (PR #244):** Číselníky → Ceník vyplnit (EB 700 do data, Standard 900 do data, Late 1 100, slevy student/sourozenec 200, nováček 100, snídaně 80, oběd/večeře 150, spec. strava 300, tričko 150; sobotář dodá uživatel); vyplněním Standard se ceník zapne. Ve Stravě zaškrtnout „Příplatek“ u diet. Ve Studiu zapnout `is_student`, `first_time`, `sibling_*`, `meals` + práva sloupců. Sourozeneckou slevu **ne** pravidlem (odečetla by se 2×). Výhody týmů upřesní uživatel → značka v textu volby `team_role` (`tričko zdarma` / `-N Kč` / `-50%`);
  * Ubytování (objekty, pokoje, ceny 1 160 / 880) v Číselníkách MC2027 zatím 0 řádků;
  * **Lektoři na otočku (PR #278):** v Ceníku MC2027 vyplnit ceny jídel a `meal_plan` (např. „Čtvrtek (V), Pátek (S, O, V), …“) – bez něj lektor vidí „Nabídka jídel zatím není k dispozici“; cena noci = řádek `lecturer_night` (300 Kč). Ověřit data akce u ročníku (bez nich se jídla nefiltrují podle termínu). Volba „Jak dlouho budete na MC?“ je nepovinná – případně zapnout povinnost ve Studiu;
  * BLOK5 přepnout na **Sobota dopoledne** v Číselníkách + popisek pole ve Studiu (✅ 2026-12-10 hotové: data akce 25.–29. 3. 2027 u ročníku, „Sobota dopoledne“ v preferovaných časech lektorů);
  * kuchyni pro 🍽️ Jídlo dát právo na sloupce `diet`, `allergies`, `lunch_friday`, `lunch_sunday`;
  * jazyk účastníka (PR #241): ve Studiu zapnout pole `preferred_lang` a dát sloupec do práv rolí; v 🔗 odkazech kiosku zaškrtnout **EN** u Linkstreamu;
  * jmenný rozpis (PR #240): Kača potřebuje modul Administrativa a sloupce `first_name`, `last_name` a `ws_block*`.
* **⚠️ Ověřit na produkci po deployi:**
  * Rate-limity (PR #269, `trust proxy` 1 hop na Railway): v servisním logu (actor „Klient (IP)“ u client-error) se IP liší mezi návštěvníky a není interní IP Railway – jinak na Railway nastavit `TRUST_PROXY=2`.
  * Log Railway po startu (PR #267): nesmí obsahovat „Duplicitní čísla přihlášek“ – jinak UNIQUE index nevznikl a duplicity řešit ručně (číslo je ve VS).
  * Sheets: zmizení chyby `Range (Registrace!BS1) exceeds grid limits` a list `Workshopy` v tabulce MC2026; staré testovací listy smazat ručně. Přejmenovaný sloupec číselníku nechá v Sheets starý sloupec (smazat ručně).
  * Formát pole `meals` („Pátek (S, O, V)…“) pro nárok na jídlo v kiosku.
  * Lektorský portál (PR #288): vyplnit formulář → obnovit stránku → e-mail předvyplněný a po „Pokračovat“ se vrátí odpovědi. Potvrzovací e-mail jde na pozadí – hláška „odeslali jsme“ je optimistická, selhání jen v servisním logu.
  * Lektorský portál (PR #290): „Na otočku“ s příjezdem v pátek odpoledne → u workshopu chybí „Pátek dopoledne“; funguje jen s daty akce u ročníku.
  * Lektorský portál (PR #292): bloky „1. Osobní informace · 2. Popis workshopu · 3. Technické zajištění“ (blok 3 od Preferovaných časů – případně posunout nadpis ve Studiu v úpravě pole). `public/js/lecturer.js` má 548 ř. (test hlídá < 550) – při další úpravě nejdřív rozdělit.
  * Service Worker kiosku na mobilu: otevřít svůj odkaz → režim letadlo → obnovit (vestavěný prohlížeč SW nepovolí). Při změně cachovaných souborů zvážit zvýšení `CACHE_NAME` v `/kiosk-sw.js`.
* **📚 Číselníky natrvalo:** `catalogs_live = true`, návrat jen přes tag `pre-catalogs-2026-11-24` + zálohu DB; `catalogs_live` nepřepínat ručně.
* **📧 E-maily (kanály [#246](https://github.com/luxat26/MCAdmin/issues/246), nasazeno 2026-12-10):** produkce posílá přes 2 Google Apps Script relaye (`tools/email-relay.gs`, každý ~100 příjemců/den): **formuláře** (potvrzení registrace, e-maily lektorům) pod `forms.missioncamp@gmail.com` přes `EMAIL_RELAY_FORMS_*` s Reply-To na info; **týmová schránka** (hromadné rozesílky, test) pod `info.missioncamp@gmail.com` přes `EMAIL_RELAY_*`. Odesílatel v nastavení `info.missioncamp@gmail.com`. Starý relay pod `missioncamp7@gmail.com` po pár dnech smazat. Od února Railway Pro → SMTP: kanál `forms` pak potřebuje vlastní `SMTP_FORMS_*` (jinak jde přes info); SMTP od PR #273 ověřuje TLS certifikát → po přechodu zkusit „Ověřit spojení“.
* 🔴 **Každé skutečné odeslání e-mailu jen se souhlasem uživatele** (CLAUDE.md §1); mimo Railway kód vždy vynutí simulaci (`isRealEmailAllowed()`).
* **Moduly u limitu 600 ř.:** `feedback-tickets.js` 595, `src/auth.js` 598, `live-mail.repo.js` 584 – při další úpravě nejdřív rozdělit.
* **Známé drobnosti (neškodné):** serverové fallbacky `|| 1` na ročník (`admin.js`, `public.js`, `sheets-views.js`) a kiosk sken bez kontroly ročníku (UI posílá `formId`); `column-values` a Sheets pohledy bez sloupců mohou vrátit klíče vlastních otázek jiného ročníku; `/api/program` nevrací data akce.
* **Prostředí:** ⚠️ `npm.cmd test` spouštěj přes **PowerShell** – v Bash sandboxu testovací server nenaběhne do 10 s. Testy běží izolovaně na dynamickém portu s DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). `CLAUDE.md` a `GEMINI.md` musí být vždy totožné (kontroluje `npm.cmd run check`). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

> **Produkční tickety (2026-12-11):** uzavřené `#9–#28`. Přepisy porad: `porady/` (mimo Git).

### P1 – Nejvyšší priorita (produkční opravy)
* *(nic)* – Ticket #24 vyřešen 2026-12-11: MC2027 synchronizuje do tabulky na Disku `missioncamp7@gmail.com` (nasdílená `sheets-sync@mctest-511717.iam.gserviceaccount.com`). Zálohy na Google Disk vědomě vynechány (consent screen nejde publikovat bez Brandingu s home page / privacy policy) – zálohy jen na volume Railway `/app/data/backups`, tj. stejný disk jako DB.

> **🔍 Noční audit 2026-12-11** – detaily, `file:line` a návrhy oprav v [`docs/AUDIT-2026-12.md`](docs/AUDIT-2026-12.md).

### P2 – Střední priorita
* **🎤 Zpětná vazba Kačky k lektorskému portálu (zbývá po PR #292):** (c) bez kódu ve Studiu: nápověda u příloh „ve formátu PDF“ a rozepsaná nápověda u „Podrobný program pro organizační tým“; (d) varování „stránka není důvěryhodná“ / spam = doména `*.up.railway.app` → vlastní doména (CNAME v DNS + `BASE_URL`).
* **📧 Upomínka lektorům (PR #284):** před prvním ostrým odesláním zkontrolovat text šablon v E-mail → Šablony. Rozesílka se do historie zapisuje až po celém běhu (jako hromadná Pošta) – při pádu uprostřed by opakování mohlo poslat duplicitu.
* **🧩 Výběry místo volného textu – 2. kolo (navazuje na PR #282):** karta účastníka v adminu (Objednaná jídla, Strava – sobotár → mřížka jídel; Termín rezervace → kalendář; Oblast pomoci, Kombinovatelné slevy → zaškrtávání z možností formuláře; Vybraný pokoj / postel → výběr z Pokojů) a katalogy (Ceník „Platí do“ → datum, Pokoje „Barva štítku“ → paleta, Časové bloky „Část dne“ → výběr).
* **🍽️ Strava lektorů – zbytky po PR #278 (minor):** server omezí jídla jen na nabídku ročníku, ne na termín pobytu (hlídá klient); jídla jsou klíčovaná dnem v týdnu (akce max. 7 dní); migrace 025 nepřepíše případný vlastní sloupec `meals` / `stay_type` / `accommodation_wanted` jiného typu.
* **🔒 Zamknout výchozí sloupce číselníků (Tier 2, DB migrace):** seed zakládá některé výchozí sloupce jako vlastní (`locked: false` v `src/domain/catalog-seed.js`), takže v dialogu Sloupce jdou přejmenovat a nabízí se Odebrat. Cíl: všechny výchozí sloupce systémové (🔒), měnit / mazat jdou jen sloupce přidané uživatelem; migrace `is_locked = 1` pro existující ročníky. Předtím prověřit každý sloupec: Workshopy → Poznámka pro techniku (portál „Technika & vybavení“, Rozpis místností, e-mail lektorovi), Lektoři → Poznámka (portál, e-mail), Ubytovací objekty → Zkratka, Popis a Pokoje → Štítek, Barva štítku (výběr ubytování), Strava → Pro kuchyň (kód nečte), Ceník → Položka.

* **🔍 Audit P2 (detail v `docs/AUDIT-2026-12.md`):** zápisy mimo `tx()` v `src/auth.js` (598 ř. – nejdřív rozdělit); Time-Travel (vrácení „create“ bez snapshotu, dvojí vrácení, rollback bez SAVEPOINT); anonymní přílohy lektorů bez úklidu + rotace tokenu cizím lookupem; časové pásmo serveru (ověřit `TZ` na Railway); `recheckAll` ignoruje `formId`; ADR-003 zbytky po PR #261: starší poznámky auditu s *dřívější* hodnotou skrytého sloupce (přejmenované příjmení/e-mail) se nemaskují, revert akce `create` maže bez kontroly `canDelete`; po PR #267: `restoreRegistration` (`INSERT OR REPLACE`) může smazat jiný záznam se stejným `nfc_uid`.
* **👥 Správa uživatelů po PR #273 (UX):** modal schválení předvyplní všechna práva a sloupce → servisák (ne superadmin) dostane 403 a musí odškrtat; předvyplnit / povolit jen to, co sám má, a v 403 hlášce místo klíčů (`canPayments`, `birth_date`) české názvy. Servisák může znovu aktivovat vypnutý účet s vyššími právy.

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
| [PR #292](https://github.com/luxat26/MCAdmin/pull/292) | **Lektorský portál: očíslované bloky formuláře (nadpis bloku u pole, nastavitelný ve Studiu; výchozí 1. Osobní informace · 2. Popis workshopu · 3. Technické zajištění)** | ✅ Merged |
| [PR #290](https://github.com/luxat26/MCAdmin/pull/290) | **Lektorský portál: preferované časy jen ve dnech pobytu lektora na otočku (den + část dne podle dnů akce; klient skryje, server potichu zahodí, poznámka zůstává)** | ✅ Merged |
| [PR #288](https://github.com/luxat26/MCAdmin/pull/288) | **Lektorský portál: rozepsaný formulář se ukládá v prohlížeči (obnova po refreshi / výpadku signálu, koncept úprav jen pro stejnou verzi dat), potvrzovací e-mail až po odpovědi; CONTEXT_MAP seskupená podle složek** | ✅ Merged |
| [PR #286](https://github.com/luxat26/MCAdmin/pull/286) | **Admin: po refreshi se registrace načtou až po ročníku (dřív se do kliknutí ukázaly registrace všech ročníků)** | ✅ Merged |
| [PR #284](https://github.com/luxat26/MCAdmin/pull/284) | **Lektoři (#280): upomínka k registraci pro „Celý MC“ v Číselníky → Lektoři (náhled příjemců, odeslání kanálem forms, historie Pošty, dedup per ročník), šablony CZ/EN (migrace 026), odkaz jako tlačítko** | ✅ Merged |
