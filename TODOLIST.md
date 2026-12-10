# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Hotové funkce a historie jsou v `CHANGELOG.md` (studený archiv, poslední release `v2.8.0`), přehled nasazení v `docs/STATE_OF_ART.md`.

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.8.0` (2026-12-10, PR #66–#237 shrnuty v `CHANGELOG.md`). `main` čistý. Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **MC2027 (25.–29. 3. 2027) – co zbývá nastavit v UI:**
  * ceny po převzetí z MC2026 (Strava/Trička/Ubytování v Číselníkách ukazovaly 0 řádků);
  * data akce u ročníku (✏️ Upravit ve Správě databází) a bloky Čt/Po v Číselníkách – bez nich kiosk ukazuje celou akci;
  * sourozenecká sleva: zapnout ve Studiu pole `sibling_discount`/`sibling_first_name`/`sibling_last_name` + pravidlo slevy, ověřit na formuláři (stávající uživatelé nové sloupce v právech nemají);
  * kuchyni pro 🍽️ Jídlo dát právo na sloupce `diet`, `allergies`, `lunch_friday`, `lunch_sunday`.
* **⚠️ Ověřit na produkci po deployi:**
  * Sheets: zmizení chyby `Range (Registrace!BS1) exceeds grid limits` a list `Workshopy` v tabulce MC2026; staré testovací listy smazat ručně. Přejmenovaný sloupec číselníku nechá v Sheets starý sloupec (smazat ručně).
  * Formát pole `meals` („Pátek (S, O, V)…“) pro nárok na jídlo v kiosku.
  * Service Worker kiosku na mobilu: otevřít svůj odkaz → režim letadlo → obnovit (vestavěný prohlížeč SW nepovolí). Při změně cachovaných souborů zvážit zvýšení `CACHE_NAME` v `/kiosk-sw.js`.
* **📚 Číselníky natrvalo:** `catalogs_live = true`, návrat jen přes tag `pre-catalogs-2026-11-24` + zálohu DB; `catalogs_live` nepřepínat ručně.
* **📧 E-maily:** produkce posílá přes Google Apps Script relay (`tools/email-relay.gs`, `missioncamp7@gmail.com`, ~100 příjemců/den, `EMAIL_RELAY_URL`/`EMAIL_RELAY_SECRET` na Railway). Od února Railway Pro → smazat `EMAIL_RELAY_*` a vrátit SMTP. 🔴 **Každé skutečné odeslání jen se souhlasem uživatele** (CLAUDE.md §1); mimo Railway kód vždy vynutí simulaci (`isRealEmailAllowed()`).
* **Moduly u limitu 600 ř.:** `feedback-tickets.js` 595, `kiosk.js` 589, `src/auth.js` 587, `live-mail.repo.js` 584 – při další úpravě nejdřív rozdělit.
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

### P2 – Střední priorita
* Žádná otevřená položka (backlog z `porada0812` hotový v `v2.8.0`).

### P3 – Poznámky na později
* **🌐 Jazyk účastníka (CS/EN)** na přihlášce a kartě `/kiosk` (vč. zvýraznění odkazu na překlady / Linkstream).
* **📋 Jmenný rozpis účastníků na workshop** (náhled/tisk v `🗓️ Rozpis místností` pro Kaču).
* **📊 Statistiky, tickety a externí integrace (čeká na podklady):** úpravy statistik a formuláře podle ticketů; případná integrace s Registrovnou (Honza Smutný) a webem přes `GET /api/program` (Oliver).
* **API programu pro web ([#187](https://github.com/luxat26/MCAdmin/issues/187), odloženo):** na Railway nastavit `PROGRAM_API_TOKEN` (min. 16 znaků), předat správci webu bezpečně, zjistit další pole. Běží nad ⭐ aktuálním ročníkem.
* **💶 Platby v EUR** (odloženo z epicu #192).
* **Nity lektorského portálu (#174):** `|` v textu možnosti rozdělí text; 403 „portál je uzavřený“ a chyby polí ze serveru jen česky; `FILE_TYPES` duplicitní v `lecturer.js` a `schema-fields.js`.
* *(Volitelné)* Read-only přístup tokenu `TICKETS_API_TOKEN` k `GET /api/admin/service-logs/export` (`npm.cmd run tickets -- logs`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [PR #238](https://github.com/luxat26/MCAdmin/pull/238) | **Úklid projektu: release v2.8.0, dokumentace, agentní instrukce, mrtvé exporty** | ✅ Merged |
| [PR #236](https://github.com/luxat26/MCAdmin/pull/236) | **Tickety #27 & #28: počet Workshopů v Číselníkách, bez tlačítka Kopírovat ve Studiu** | ✅ Merged |
| [PR #234](https://github.com/luxat26/MCAdmin/pull/234) | **Tickety #25 & #26: koncept ticketu, lektorský formulář CZ/ENG bez nápověd (#233)** | ✅ Merged |
| [PR #231](https://github.com/luxat26/MCAdmin/pull/231) | **Sheets: tabulka pro každý ročník (Účastníci + Workshopy) a oprava grid limits (#230)** | ✅ Merged |
| [PR #228](https://github.com/luxat26/MCAdmin/pull/228) | **Kiosk: 📶 offline cache karty na osobním mobilu (localStorage + Service Worker)** | ✅ Merged |
