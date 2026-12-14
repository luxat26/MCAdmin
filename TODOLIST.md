# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Hotové funkce a historie jsou v `CHANGELOG.md` (studený archiv, poslední release `v2.8.0`), přehled nasazení v `docs/STATE_OF_ART.md`.

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.8.0` (2026-12-10, PR #66–#237 shrnuty v `CHANGELOG.md`) + PR #239–#241, #244, #247, #250, #253, #256, #259, #261, #263, #265, #267, #269, #273, #274, #278, #282, #284–#286, #288, #290, #292, #294, #295, #298, #300, #302, #304, #310, #312, #314, #318, #319 (zatím bez záznamu v CHANGELOGu). `main` čistý. Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **MC2027 (25.–29. 3. 2027) – co zbývá nastavit v UI:**
  * **Ceník (PR #244):** Číselníky → Ceník vyplnit (EB 700 do data, Standard 900 do data, Late 1 100, slevy student/sourozenec 200, nováček 100, snídaně 80, oběd/večeře 150, spec. strava 300, tričko 150; sobotář dodá uživatel); vyplněním Standard se ceník zapne. Ve Stravě zaškrtnout „Příplatek“ u diet. Ve Studiu zapnout `is_student`, `first_time`, `sibling_*`, `meals` + práva sloupců. Sourozeneckou slevu **ne** pravidlem (odečetla by se 2×). Výhody týmů upřesní uživatel → značka v textu volby `team_role` (`tričko zdarma` / `-N Kč` / `-50%`);
  * Ubytování (objekty, pokoje, ceny 1 160 / 880) v Číselníkách MC2027 zatím 0 řádků;
  * BLOK5 přepnout na **Sobota dopoledne** v Číselníkách + popisek pole ve Studiu (✅ 2026-12-10 hotové: data akce 25.–29. 3. 2027 u ročníku, „Sobota dopoledne“ v preferovaných časech lektorů);
  * kuchyni pro 🍽️ Jídlo dát právo na sloupce `diet`, `allergies`, `lunch_friday`, `lunch_sunday`;
  * jazyk účastníka (PR #241): ve Studiu zapnout pole `preferred_lang` a dát sloupec do práv rolí; v 🔗 odkazech kiosku zaškrtnout **EN** u Linkstreamu;
  * jmenný rozpis (PR #240): Kača potřebuje modul Administrativa a sloupce `first_name`, `last_name` a `ws_block*`.
* **⚠️ Ověřit na produkci po deployi:**
  * Rate-limity (PR #269, `trust proxy` 1 hop na Railway): v servisním logu (actor „Klient (IP)“ u client-error) se IP liší mezi návštěvníky a není interní IP Railway – jinak na Railway nastavit `TRUST_PROXY=2`.
  * Log Railway po startu (PR #267): nesmí obsahovat „Duplicitní čísla přihlášek“ – jinak UNIQUE index nevznikl a duplicity řešit ručně (číslo je ve VS).
  * Sheets: zmizení chyby `Range (Registrace!BS1) exceeds grid limits` a list `Workshopy` v tabulce MC2026; staré testovací listy smazat ručně. Přejmenovaný sloupec číselníku nechá v Sheets starý sloupec (smazat ručně).
  * Formát pole `meals` („Pátek (S, O, V)…“) pro nárok na jídlo v kiosku.
  * Service Worker kiosku na mobilu: otevřít svůj odkaz → režim letadlo → obnovit (vestavěný prohlížeč SW nepovolí). Při změně cachovaných souborů zvážit zvýšení `CACHE_NAME` v `/kiosk-sw.js`.
* **📚 Číselníky natrvalo:** `catalogs_live = true`, návrat jen přes tag `pre-catalogs-2026-11-24` + zálohu DB; `catalogs_live` nepřepínat ručně.
* **📧 E-maily (kanály [#246](https://github.com/luxat26/MCAdmin/issues/246), nasazeno 2026-12-10):** produkce posílá přes 2 Google Apps Script relaye (`tools/email-relay.gs`, každý ~100 příjemců/den): **formuláře** (potvrzení registrace, e-maily lektorům) pod `forms.missioncamp@gmail.com` přes `EMAIL_RELAY_FORMS_*` s Reply-To na info; **týmová schránka** (hromadné rozesílky, test) pod `info.missioncamp@gmail.com` přes `EMAIL_RELAY_*`. Odesílatel v nastavení `info.missioncamp@gmail.com`. Starý relay pod `missioncamp7@gmail.com` po pár dnech smazat. Od února Railway Pro → SMTP: kanál `forms` pak potřebuje vlastní `SMTP_FORMS_*` (jinak jde přes info); SMTP od PR #273 ověřuje TLS certifikát → po přechodu zkusit „Ověřit spojení“.
* 🔴 **Každé skutečné odeslání e-mailu jen se souhlasem uživatele** (CLAUDE.md §1); mimo Railway kód vždy vynutí simulaci (`isRealEmailAllowed()`).
* **Moduly u limitu 600 ř.:** `feedback-tickets.js` 595, `live-mail.repo.js` 584 – při další úpravě nejdřív rozdělit.
* **Známé drobnosti (neškodné):** serverové fallbacky `|| 1` na ročník (`admin.js`, `public.js`, `sheets-views.js`) a kiosk sken bez kontroly ročníku (UI posílá `formId`); `column-values` a Sheets pohledy bez sloupců mohou vrátit klíče vlastních otázek jiného ročníku; `/api/program` nevrací data akce.
* **Prostředí:** ⚠️ `npm.cmd test` spouštěj přes **PowerShell** – v Bash sandboxu testovací server nenaběhne do 10 s. Testy běží izolovaně na dynamickém portu s DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). `CLAUDE.md` a `GEMINI.md` musí být vždy totožné (kontroluje `npm.cmd run check`). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

> **Produkční tickety (2026-12-14):** uzavřené `#9–#29`, `#31` (PR #302), `#32` (PR #300); otevřené `#30` (ikona Tiskárna), `#33`. Přepisy porad: `porady/` (mimo Git).

### P1 – Nejvyšší priorita (produkční opravy)
* *(nic)* – Ticket #24 vyřešen 2026-12-11: MC2027 synchronizuje do tabulky na Disku `missioncamp7@gmail.com` (nasdílená `sheets-sync@mctest-511717.iam.gserviceaccount.com`). Zálohy na Google Disk vědomě vynechány (consent screen nejde publikovat bez Brandingu s home page / privacy policy) – zálohy jen na volume Railway `/app/data/backups`, tj. stejný disk jako DB.

> **🔍 Noční audit 2026-12-11** – detaily, `file:line` a návrhy oprav v [`docs/AUDIT-2026-12.md`](docs/AUDIT-2026-12.md).

### P2 – Střední priorita
* **📖 Materiály lektorů pro účastníky v Kiosku (Tier 2, další krok po PR #319):** rozhodnuto 2026-12-14 – sdílí se **po souborech**; přepínač „Sdílet s účastníky“ u každého PDF v lektorském portálu i v detailu workshopu v adminu (admin může přepsat lektora), výchozí = nesdílet; nový sloupec `catalog_attachments.shared_with_participants` (migrace); na kartě účastníka v Kiosku u workshopu tlačítko 📖 (CS/EN) hned po přihlášení na workshop (že během akce jsou vidět jen dnešní workshopy, nevadí); výdej jen přihlášenému účastníkovi přes adresu Kiosku s kontrolou, že je na workshop zapsán (ne veřejně, ne karta hosta). Veřejná `/api/public/catalog-attachments/:id` od PR #319 vydá jen obrázky.
* **🎤 Zpětná vazba Kačky k lektorskému portálu (zbývá po PR #298):** (c) uživatel vloží ve Studiu na produkci nápovědy u „Přílohy k workshopu“ (PDF, max. 5 souborů do 2 MB) a „Podrobný program pro organizační tým“ (odrážky na nových řádcích); (d) vlastní domény – **rozhodnuto:** `mcadmin.missioncamp.cz` (admin, Studio) + `prihlaska.missioncamp.cz` (veřejné: `/mc2027` krátká cesta, `/lektori`, `/kiosk`), Railway Hobby (2 domény/služba). `mcadmin` přidána v Railway, **čeká na správce DNS**. ⚠️ Přidání vlastní domény v Railway změní `RAILWAY_PUBLIC_DOMAIN` (fallback `config.baseUrl`) → e-maily dostaly nefunkční odkaz; proto je na Railway explicitně `BASE_URL=https://mcadmin-web-production.up.railway.app` (2026-12-13) – přepnout až s DNS. Test. lektor z 2026-12-13 dostal odkaz na `mcadmin…` (po DNS začne fungovat) (CNAME + TXT `_railway-verify.*` pro obě); do té doby vše na staré adrese, nic nepřepínat. Pak PR: `BASE_URL` = veřejná doména + `ADMIN_URL`, krátká cesta `/<slug>`, přesměrování podle hostu (stará `*.up.railway.app` → nové, rovnou 301, jen GET stránek, API beze změny), kopírované odkazy / NFC na veřejnou doménu, Google OAuth redirect URI pro `mcadmin`, `scripts/tickets.js` + docs.
* **📧 Upomínka lektorům (PR #284):** před prvním ostrým odesláním zkontrolovat text šablon v E-mail → Šablony. Rozesílka se do historie zapisuje až po celém běhu (jako hromadná Pošta) – při pádu uprostřed by opakování mohlo poslat duplicitu.
* **🧩 Výběry místo volného textu – 2. kolo (navazuje na PR #282):** karta účastníka v adminu (Objednaná jídla, Strava – sobotár → mřížka jídel; Termín rezervace → kalendář; Oblast pomoci, Kombinovatelné slevy → zaškrtávání z možností formuláře; Vybraný pokoj / postel → výběr z Pokojů) a katalogy (Ceník „Platí do“ → datum, Pokoje „Barva štítku“ → paleta, Časové bloky „Část dne“ → výběr).
* **🔒 Zamknout výchozí sloupce číselníků (Tier 2, DB migrace):** seed zakládá některé výchozí sloupce jako vlastní (`locked: false` v `src/domain/catalog-seed.js`), takže v dialogu Sloupce jdou přejmenovat a nabízí se Odebrat. Cíl: všechny výchozí sloupce systémové (🔒), měnit / mazat jdou jen sloupce přidané uživatelem; migrace `is_locked = 1` pro existující ročníky. Předtím prověřit každý sloupec: Workshopy → Poznámka pro techniku (portál „Technika & vybavení“, Rozpis místností, e-mail lektorovi), Lektoři → Poznámka (portál, e-mail), Ubytovací objekty → Zkratka, Popis a Pokoje → Štítek, Barva štítku (výběr ubytování), Strava → Pro kuchyň (kód nečte), Ceník → Položka.

* **🔍 Audit P2 (detail v `docs/AUDIT-2026-12.md`):** Time-Travel (vrácení „create“ bez snapshotu, dvojí vrácení, rollback bez SAVEPOINT); ADR-003 zbytky po PR #261: starší poznámky auditu s *dřívější* hodnotou skrytého sloupce (přejmenované příjmení/e-mail) se nemaskují, revert akce `create` maže bez kontroly `canDelete`; po PR #267: `restoreRegistration` (`INSERT OR REPLACE`) může smazat jiný záznam se stejným `nfc_uid`.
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
| [#317](https://github.com/luxat26/MCAdmin/issues/317) / [PR #320](https://github.com/luxat26/MCAdmin/pull/320) | **Číselníky ▸ 🗓️ Rozvrh workshopů: mapa workshop × časový blok (preferuje / může / nemůže podle `preferred_slots`, pobytu na otočku a kolize lektora), koncept ● ◆ ○ 🔒, ⚡ automatické rozvržení (L0 `src/domain/workshop-planner.js` sdílený s prohlížečem) + `POST /api/admin/catalogs/workshop-plan` v 1 `tx()` (přesun zachová ID / kapacitu, termín s přihláškami 409)** | ✅ Merged |
| [PR #319](https://github.com/luxat26/MCAdmin/pull/319) | **Admin: stažení PDF lektorů z detailu workshopu (📎 název + velikost místo „ID příloh“) ▸ `GET /api/admin/catalogs/attachments/:id` jen `canCatalogs`, UTF-8 název (RFC 5987); bezpečnost: veřejná adresa příloh vydá jen obrázky, interní PDF lektorů → 404** | ✅ Merged |
| [#316](https://github.com/luxat26/MCAdmin/issues/316) / [PR #318](https://github.com/luxat26/MCAdmin/pull/318) | **Audit P2 backend ▸ `Dockerfile` `TZ=Europe/Prague`, split `src/auth.js` (`auth-policy.js` + `users.repo.js` v `tx()`), lookup tokeny lektorů bez rotace + `pruneStagedCatalogAttachments()`, ořez `meals` podle `stay_duration` + migrace `028`, `recheckAll` `formId` + platby v 1 `tx()`** | ✅ Merged |
| [PR #312](https://github.com/luxat26/MCAdmin/pull/312), [#314](https://github.com/luxat26/MCAdmin/pull/314) | **Lektorský portál: požadovaná kapacita jako posuvník od–do (log. zastávky 5, 10, 15, 20, 30, 50, 100, 200, 500) ▸ typ `capacity`, server přijme jen zastávky; starý volný text zůstane, dokud lektor jezdcem nepohne; PR #314 vybarví vybraný úsek mezi jezdci, okraje šedé** | ✅ Merged |
| [PR #310](https://github.com/luxat26/MCAdmin/pull/310) | **E-mail: osobní vzhled e-mailů lektorům (bez systémové hlavičky / patičky / barevných boxů – Microsoft 365 je dával do spamu, SPF/DKIM/DMARC pass, SCL 5) + jméno odesílatele zvlášť pro každou Apps Script schránku** | ✅ Merged |
