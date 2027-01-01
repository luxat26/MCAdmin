# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Hotové funkce a historie jsou v `CHANGELOG.md` (studený archiv, poslední release `v2.8.0`), přehled nasazení v `docs/STATE_OF_ART.md`.

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.8.0` (2026-12-10, PR #66–#237 shrnuty v `CHANGELOG.md`) + PR #239–#241, #244, #247, #250, #253, #256, #259, #261, #263, #265, #267, #269, #273, #274, #278, #282, #284–#286, #288, #290, #292, #294, #295, #298, #300, #302, #304, #310, #312, #314, #318–#320, #323, #324, #326, #329–#334, #336–#338, #340, #341, #445, #448, #449, #450, #451, #452, #453, #454, #455, #456, #461, #462, #463, #464, #465, #466, #467, #468, #469, #470, #471, #472, #473, #474, #476, #489, #490, #491, #492, #493, #494, #495, #496, #498, #499, #500, #501, #503, #502, #504, #508, #507, #506, #497, #509, #512, #513, #514, #505, #516, #510, #511, #519, #517, #521, #523, #518, #524, #528, #522, #520, #529, #530, #533, #535, #538, #539, #540, #541, #542, #544, #545, #543, #546, #536, #534, #537, #531, #532, #558, #559, #562 (zatím bez záznamu v CHANGELOGu). `main` čistý. Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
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
  * Materiály v Kiosku (PR #323, migrace `030`): u jednoho PDF zapnout „Sdílet s účastníky“ a ověřit 📖 na kartě zapsaného účastníka (soubor se otevře, cizí visačka 404).
  * 🖨️ Tiskárna (#335, migrace `032`): okno 🗓️ Rozpis místností zrušeno → komu ho používal (Kača: jmenný rozpis) i kuchyni zapnout v Uživatelé & práva **🖨️ Tisk** (výchozí nikdo kromě superadmina). Zkusit tisk na papír / PDF (stránka na workshop/objekt/dietu, na šířku).
* **📚 Číselníky natrvalo:** `catalogs_live = true`, návrat jen přes tag `pre-catalogs-2026-11-24` + zálohu DB; `catalogs_live` nepřepínat ručně.
* **📧 E-maily (kanály [#246](https://github.com/luxat26/MCAdmin/issues/246), nasazeno 2026-12-10):** produkce posílá přes 2 Google Apps Script relaye (`tools/email-relay.gs`, každý ~100 příjemců/den): **formuláře** (potvrzení registrace, e-maily lektorům) pod `forms.missioncamp@gmail.com` přes `EMAIL_RELAY_FORMS_*` s Reply-To na info; **týmová schránka** (hromadné rozesílky, test) pod `info.missioncamp@gmail.com` přes `EMAIL_RELAY_*`. Odesílatel v nastavení `info.missioncamp@gmail.com`. Starý relay pod `missioncamp7@gmail.com` po pár dnech smazat. Od února Railway Pro → SMTP: kanál `forms` pak potřebuje vlastní `SMTP_FORMS_*` (jinak jde přes info); SMTP od PR #273 ověřuje TLS certifikát → po přechodu zkusit „Ověřit spojení“.
* 🔴 **Každé skutečné odeslání e-mailu jen se souhlasem uživatele** (CLAUDE.md §1); mimo Railway kód vždy vynutí simulaci (`isRealEmailAllowed()`).
* **Moduly u limitu 600 ř.:** `feedback-tickets.js` 595, `live-mail.repo.js` 590 – při další úpravě nejdřív rozdělit.
* **Známé drobnosti (neškodné):** serverové fallbacky `|| 1` na ročník (`admin.js`, `public.js`, `sheets-views.js`) a kiosk sken bez kontroly ročníku (UI posílá `formId`); `column-values` a Sheets pohledy bez sloupců mohou vrátit klíče vlastních otázek jiného ročníku; `/api/program` nevrací data akce.
* **Prostředí:** ⚠️ Na Windows spouštěj `npm.cmd test` přes **PowerShell** (v Git Bash sandboxu server nenaběhne do 10 s); na macOS/Linuxu běžně `npm test`. Testy běží izolovaně na dynamickém portu s DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Plná sada prochází i z worktree pod `.claude/worktrees/` (PR #331). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). `CLAUDE.md` a `GEMINI.md` musí být vždy totožné (kontroluje `npm.cmd run check`). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

> **Produkční tickety (2026-12-17):** uzavřené `#9–#32`, `#35`; otevřené `#33`, `#34`, `#36`–`#40` → **hotové zadání (rozhodnutí, `file:line`, testy, AC) v [`docs/TICKETS-2026-12.md`](docs/TICKETS-2026-12.md)**, řádky 🎫 níže. Přepisy porad: `porady/` (mimo Git).

### P1 – Nejvyšší priorita (produkční opravy)
* **Dávka `status:ready` Issue ve větvi `claude/friendly-meitner-r3xdgs` ([PR #561](https://github.com/luxat26/MCAdmin/pull/561), čeká na merge):** #359, #360, #362, #364 (bez bodu 2 – spor s #377), #368, #372, #373, #382, #387, #388, #392, #393, #396, #397, #402–#404, #407, #410, #412–#415, #417, #421 + zbytky #361, #363 a #374. Hesla relayů z Railway migrace `034` jednou uloží k adresám v nastavení Pošty (#368), nic se nedoplňuje ručně.
* **Issue #428 – Historie Pošty & Live:** opravené závody při načítání detailu, zámky mutací šablon/kampaní, aktivní šablona a čištění progressu; připraveno v PR.
* **Issue #435 – Form Studio:** opravená výchozí sekce vlastní otázky, odstraněné mrtvé reference a přesné zvýraznění vybraného pokoje; implementováno ve větvi `fix/issue-435-form-studio`, čeká na review.
* **Issue #440 – Form Studio & Servis / Mobil:** opravená třída ubytování, `100dvh`, přetékání pravidel/modálů a dlouhé hodnoty v servisním okně; připraveno k review.
* **Issue #427 – Platby (doplňující oprava):** PR #494 už skryl „Do Pošty“ bez `canEmail`; tato větev zachovává ruční částky při přiřazení, vynechá `formId=all` a zamyká import/splatnost/kontrolu/ignorování proti dvojkliku. **#422 – Statistiky:** doplněn test částky `—` a opraveno zpracování lůžek bez práva na objekt; čeká na PR/verifikaci.
* **🎫 Ticket #39 – moduly adminu se načítají 2× (Tier 1):** 11 modulů v `admin.html` má `<script …?v=N>` a zároveň import bez `?v` → dvě instance se stavem; v historii Pošty klik na kampaň vymaže seznam. (`kiosk.js` v `kiosk.html` už hotové v #394.) Smazat zdvojené tagy + test na jedinou URL modulu (a upravit 5 testů, které `?v=` vyžadují). [Zadání §1](docs/TICKETS-2026-12.md)
* Ticket #24 vyřešen 2026-12-11: MC2027 synchronizuje do tabulky na Disku `missioncamp7@gmail.com` (nasdílená `sheets-sync@mctest-511717.iam.gserviceaccount.com`). Zálohy na Google Disk vědomě vynechány (consent screen nejde publikovat bez Brandingu s home page / privacy policy) – zálohy jen na volume Railway `/app/data/backups`, tj. stejný disk jako DB.

> **🔍 Noční audit 2026-12-11** – detaily, `file:line` a návrhy oprav v [`docs/AUDIT-2026-12.md`](docs/AUDIT-2026-12.md).

### P2 – Střední priorita
* **🎫 Tickety – připravené zadání v [`docs/TICKETS-2026-12.md`](docs/TICKETS-2026-12.md)** (vezmi si jeden, ticket přepni na `in_progress`):
  * **#40 Historie Pošty (Tier 1, až po #39):** pryč horní lišta (Obnovit, Smazat simulované), zaškrtávátka + „Smazat vybrané“ přes nové `POST /email/history/batch-delete` (1 `tx()`, 1 audit). §2
  * **#33 Audit (Tier 2):** dnes jen posledních 100 záznamů bez stránkování → stránkování, filtr skupin, hledání, české názvy akcí (`src/domain/audit-actions.js`), číslo přihlášky; doplnit chybějící zápisy (přihlášení, splatnost, Disk, mazání auditu / servisního logu / ticketů) + test, že každý kód akce má název. §3
  * **#36 Cena v přihlášce (Tier 1):** živý výpočet už existuje, ale jen v posledním kroku → plovoucí lišta „💰 Předběžná cena“ s rozpisem ve všech krocích. §4
  * **#37 Lišta úloh (Tier 2):** tlačítko `_` u 7 oken, minimalizace se zachovaným stavem, dole lišta otevřených oken (`core/taskbar.js`, `MutationObserver`), mobilní Zpět beze změny. §5
* **🛡️ Dependabot (2026-12-22):** `body-parser` opraven (PR #341); zbývají `unzipper` (high) a `uuid` (medium), obojí přes `exceljs` – `npm audit fix --force` by ho snížil na 1.7.0, nepoužívat. Vhodné jako první úkol přispěvatele.
* **🌐 Vlastní domény:** **rozhodnuto:** `mcadmin.missioncamp.cz` (admin, Studio) + `prihlaska.missioncamp.cz` (veřejné: `/mc2027` krátká cesta, `/lektori`, `/kiosk`), Railway Hobby (2 domény/služba). `mcadmin` přidána v Railway, **čeká na správce DNS**. ⚠️ Přidání vlastní domény v Railway změní `RAILWAY_PUBLIC_DOMAIN` (fallback `config.baseUrl`) → e-maily dostaly nefunkční odkaz; proto je na Railway explicitně `BASE_URL=https://mcadmin-web-production.up.railway.app` (2026-12-13) – přepnout až s DNS. Test. lektor z 2026-12-13 dostal odkaz na `mcadmin…` (po DNS začne fungovat) (CNAME + TXT `_railway-verify.*` pro obě); do té doby vše na staré adrese, nic nepřepínat. Pak PR: `BASE_URL` = veřejná doména + `ADMIN_URL`, krátká cesta `/<slug>`, přesměrování podle hostu (stará `*.up.railway.app` → nové, rovnou 301, jen GET stránek, API beze změny), kopírované odkazy / NFC na veřejnou doménu, Google OAuth redirect URI pro `mcadmin`, `scripts/tickets.js` + docs.
* **🧩 Výběry místo volného textu – 2. kolo (navazuje na PR #282):** karta účastníka v adminu (Objednaná jídla, Strava – sobotár → mřížka jídel; Termín rezervace → kalendář; Oblast pomoci, Kombinovatelné slevy → zaškrtávání z možností formuláře; Vybraný pokoj / postel → výběr z Pokojů) a katalogy (Ceník „Platí do“ → datum, Pokoje „Barva štítku“ → paleta, Časové bloky „Část dne“ → výběr).
* **👥 Správa uživatelů po PR #273 (UX):** modal schválení předvyplní výchozí práva a necitlivé sloupce (od #500) → servisák (ne superadmin) dostane 403 a musí odškrtat; předvyplnit / povolit jen to, co sám má, a v 403 hlášce místo klíčů (`canPayments`, `birth_date`) české názvy. Znovu aktivovat vypnutý účet s vyššími právy servisák od #347 nemůže.

### P3 – Poznámky na později
* **🎫 Ticket #38 – admin jako aplikace (PWA, Tier 1):** manifest + ikony + meta v `admin.html` / `index.html`, bez offline cache; ohlásit uživatelům až po přepnutí na `mcadmin.missioncamp.cz` (instalace je vázaná na doménu). [Zadání §6](docs/TICKETS-2026-12.md)
* **🎫 Ticket #34 – „lektor“ mimo číselník (Tier 2):** přihláška beze změny; v Registracích ⚠️ u přihlášky, která tvrdí lektora / „Mám workshop“, ale e-mail ani jméno nesedí na číselník Lektoři ročníku (ven jen boolean, ADR-003). [Zadání §7](docs/TICKETS-2026-12.md)
* **🧹 Audit P3 – úklid (detail v `docs/AUDIT-2026-12.md`):** duplicity Pošta × Pošta Live (~5 200 ř.), 6× `escapeHtml`, dvojí mapování oprávnění; 697 inline stylů v `admin.html`; ~70 zbytečných `export`, 13 mrtvých CSS tříd, mrtvá větev migrací, `scripts/migrate-normalize.js`; zastaralá čísla v dokumentaci; chybějící testy (OAuth callback, `GET /audit`, zálohy, Sheets).
* **📧 Okrajové případy kanálů e-mailů ([#246](https://github.com/luxat26/MCAdmin/issues/246)):** `verifySmtp()` při nastaveném jen `EMAIL_RELAY_FORMS_*` (bez `EMAIL_RELAY_*`) ověří SMTP místo forms relay; selhání pingu forms relay shodí celé „Ověřit spojení“ i při funkčním týmovém relay (vracet stav každého relay zvlášť).
* **📊 Statistiky, tickety a externí integrace (čeká na podklady):** úpravy statistik a formuláře podle ticketů; případná integrace s Registrovnou (Honza Smutný) a webem přes `GET /api/program` (Oliver).
* **API programu pro web ([#187](https://github.com/luxat26/MCAdmin/issues/187), odloženo):** na Railway nastavit `PROGRAM_API_TOKEN` (min. 16 znaků), předat správci webu bezpečně, zjistit další pole. Běží nad ⭐ aktuálním ročníkem.
* **💶 Platby v EUR** (odloženo z epicu #192).
* **Lektorský portál EN:** zbylé serverové hlášky jen česky (429 rate limit, 409 „registrace pro e-mail už existuje“, chyby příloh) – případně přes `code` mapovaný na klientu jako `PORTAL_CLOSED`.
* **Zálohy z worktree:** `res.download` záloh (`system.routes.js:116`) s absolutní cestou pod `.claude/` vrátí 500 (jako stránky před PR #331); produkce nedotčena – opravit přes `root`, až bude potřeba.
* *(Volitelné)* Read-only přístup tokenu `TICKETS_API_TOKEN` k `GET /api/admin/service-logs/export` (`npm.cmd run tickets -- logs`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#374](https://github.com/luxat26/MCAdmin/issues/374) / [PR #562](https://github.com/luxat26/MCAdmin/pull/562) | **Vynuceno `txForeignKeysOff` v migracích (`ADR-010`), startovní DDL v `tx()` (`ADR-001`), ošetřen `sheets_sync_rev` JSON v `017_payments`, `400`/`413` guardy v `server.js` a zpřísněné CSP (`base-uri`, `object-src`)** | ✅ Merged |
| [#363](https://github.com/luxat26/MCAdmin/issues/363) / [PR #559](https://github.com/luxat26/MCAdmin/pull/559) | **Opraveno částečné přepnutí lektora na „Celý MC“, validace obráceného termínu pobytu, jednořádková normalizace jména (i v upomínkách) a `400` pro neplatné `formId` v admin portálu** | ✅ Merged |
| [#361](https://github.com/luxat26/MCAdmin/issues/361) / [PR #558](https://github.com/luxat26/MCAdmin/pull/558) | **Opraveno `parseCookies` (HTTP 500 na neplatnou cookie), ne-polové `user.columns`, `dotfiles: 'allow'` u záloh, kontrola `author_email` a whitelist/limit `context` v ticketech** | ✅ Merged |
| [#424](https://github.com/luxat26/MCAdmin/issues/424) / [PR #532](https://github.com/luxat26/MCAdmin/pull/532) | **NFC kiosek zvládne pomalé, přeházené a chybné odpovědi, párování hlásí skutečnou příčinu a Jídlo se po přepnutí ročníku resetuje** | ✅ Merged |
| [#525](https://github.com/luxat26/MCAdmin/issues/525) / [PR #531](https://github.com/luxat26/MCAdmin/pull/531) | **Hromadné odeslání v Poště a Poště Live se vždy potvrzuje jedním dialogem se skutečným počtem příjemců ze serveru, šablonou a předmětem** | ✅ Merged |
