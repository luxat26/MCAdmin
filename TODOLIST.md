# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #138](https://github.com/luxat26/MCAdmin/pull/138) (Issue [#121](https://github.com/luxat26/MCAdmin/issues/121) uzavřen – akce `discount` a `all`/`any` editor). Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **📚 Číselníky (produkce live):** `catalogs_live = true` (epic [#102](https://github.com/luxat26/MCAdmin/issues/102) uzavřen). ⚠️ Vrácení jen přes **Číselníky → Migrace hodnot → Vrátit**; `catalogs_live` nepřepínat ručně.
* **🔀 Podmínky formuláře ([#121](https://github.com/luxat26/MCAdmin/issues/121) uzavřen):** L0 jádro `src/domain/form-rules.js` (`/js/shared/form-rules.js`, `public/js/shared/` pro testy), akce `hide`/`hide_section`/`set`/`discount` + složené `all`/`any` v editoru, pravidla v `forms.rules` (migrace `013`), platí jen pro veřejný formulář (admin obchází).
* **Prostředí:** `npm.cmd test` běží izolovaně na dynamickém volném OS portu (`listen(0)`, `TEST_PORT` přepisuje) s PID-izolovanou DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

### P1 – Nejvyšší priorita (produkční opravy & sběr workshopů od lektorů)
1. **Ticket #12 – řazení sloupců Poznámka / Pošta / Pošta live** (`P1`, Tier 1, bug):
   * Padající test: `sort=internal_note` dnes potichu spadne na `id` (whitelist = jen `perms.columns`).
   * Server `src/services/registrations-query.service.js:126`: povolit `internal_note`, `_email_history` (jen `canEmail`), `_live_mail_history` (jen `canLiveMail`); poznámka abecedně (cs collator), pošta dle počtu zpráv, při shodě dle data poslední.
   * Klient `public/js/admin.js` ~ř. 1071: hlavičky těchto 3 sloupců dostanou `onclick="changeSort(...)"` + šipku ▲▼.
   * verify-agent → PR → ticket #12 `resolved`.
2. **Tickety #9 a #10 – stav pro autora** (`P1`, bez kódu): #9 napsat co funguje (skrytí, vyplnění, sleva, omezení výběru) a uzavřít; #10 ověřit proti číselníkům, co chybí (vazba workshop → místnost, místnost na kartě účastníka) → uzavřít nebo zbytek do nového issue.
3. **Epic [#139](https://github.com/luxat26/MCAdmin/issues/139) – Lektorský portál a sběr podkladů k workshopům (`/lektori`, CZ/EN)** (`P1`, Tier 2):
   * **[#141](https://github.com/luxat26/MCAdmin/issues/141) PR1 – Schéma číselníků (`textarea`), přílohy & účty lektorů:** migrace `014_lecturer_portal` (`lecturer_accounts` mimo `catalog_rows` dle `ADR-003`, `catalog_attachments` v SQLite se zálohou na Drive), sloupce `lecturers`/`workshops`, repo.
   * **[#142](https://github.com/luxat26/MCAdmin/issues/142) PR2 – API `/api/lecturer-portal/*` & CZ/EN Magic-Link e-maily:** lookup/session/submit/update v `tx()`, komprimované přílohy, potvrzovací a editační e-maily, kaskáda přejmenování a archivace zrušeného workshopu.
   * **[#143](https://github.com/luxat26/MCAdmin/issues/143) PR3 – Veřejné dvojjazyčné UI `/lektori`:** CZ/EN přepínač, `<canvas>` komprese fotek, dynamické karty `1..N` workshopů pod jedním e-mailem, rekapitulace a zpětná editace/zrušení.

### P2 – Střední priorita (registrace workshopů, místnosti & modularizace)
4. **Epic [#140](https://github.com/luxat26/MCAdmin/issues/140) – Vizitky workshopů v registraci, chytré rušení & rozpis místností** (`P2`, Tier 2):
   * **[#144](https://github.com/luxat26/MCAdmin/issues/144) PR1 – Vizitky workshopů v `participant.html` & proměnná `{{ws_blockN_co_s_sebou}}`:** propis anotace, kategorie, míry interakce, fotky lektora a co s sebou z číselníků do registrace, e-mailů a kiosku.
   * **[#145](https://github.com/luxat26/MCAdmin/issues/145) PR2 – Hlídač dopadu zrušení workshopu & napojení na Poštu:** endpoint `/impact` (počty zasažených účastníků po blocích dle `ADR-003`) + varovný modal v Číselnících s 1-klik filtrem do Pošty.
   * **[#146](https://github.com/luxat26/MCAdmin/issues/146) PR3 – Rozpis místností a techniky pro přípravu sálů:** živý pohled v Adminu (`blocks` + `rooms` + `workshops` + `workshop_terms` + obsazenost, technika, nahrávání) + tisk karet na dveře a mobilní zobrazení.
5. **Fáze 4 – Rozbití velkých JS monolitů (1 monolit = 1 samostatný PR)** (`P2`, Tier 2):
   * ✅ **4a `src/sheets.js`** (v [PR #136](https://github.com/luxat26/MCAdmin/pull/136)) → `src/services/sheets-client.js`, `src/services/sheets-views.js`, jádro `src/sheets.js`.
   * **4b `public/js/admin.js` (~2 650 ř.)** → `windows/auth-session.js`, `windows/forms-manager.js`, `windows/registrations-grid.js`, `windows/column-filters-modal.js`, `windows/saved-views.js` (stav už je v `adminState`).
   * **4c `public/js/form.js` (~1 890 ř.)** → `form/builder-fields.js`, `form/accommodation-studio.js`, `form/forms-history-modal.js`, `form/test-fill-mode.js`.
   * **4d (volitelné) `public/admin.html` (402 ř.):** generovat `#recordEditForm` dynamicky ze SSOT `FIELDS` v `windows/form-modal.js`.

### P3 – Nižší priorita & volitelné doplňky
6. **Ticket #11 – růžová jmenovka pro `homolova.eliska3@gmail.com`** (`P3`, Tier 1, napevno):
   * `public/js/admin/core/api.js`: konstanta `PINK_USER_EMAIL`, v `applyRootOwnerBadge()` větev 🌸 místo 👑 + třída `.pink-user-frame`; obdobně `public/js/admin/windows/users.js:49`.
   * `public/css/win98.css` vedle `.root-owner-frame` (~ř. 1665): `.pink-user-frame` se stejnou strukturou, pastelový gradient `#fff0f6 → #ffd6e8`, rámeček `#f4a6c8`, text `#7a2e52`. Role beze změny, jen vzhled.
   * verify-agent → PR → ticket #11 `resolved`.
7. **(Volitelné) Read-only přístup tokenu k produkčnímu chybovému logu** (`P3`, Tier 2, Auth): Bearer `TICKETS_API_TOKEN` pro `GET /api/admin/service-logs/export` (jen čtení) + `npm.cmd run tickets -- logs`. Dnes 401, prod log jen ručně z okna Servis.

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #138](https://github.com/luxat26/MCAdmin/pull/138) | **Podmíněná logika formuláře PR4 – akce `discount` & `all`/`any` editor** | ✅ Merged |
| [#122](https://github.com/luxat26/MCAdmin/issues/122) / [PR #137](https://github.com/luxat26/MCAdmin/pull/137) | **Výpočet ceny registrace na serveru (`src/domain/pricing.js`, `tx()`, SPAYD)** | ✅ Merged |
| [#135](https://github.com/luxat26/MCAdmin/issues/135) / [PR #136](https://github.com/luxat26/MCAdmin/pull/136) | **Fáze 4a – Rozbití monolitu `src/sheets.js` do modulů** | ✅ Merged |
| [#133](https://github.com/luxat26/MCAdmin/issues/133) / [PR #134](https://github.com/luxat26/MCAdmin/pull/134) | **Fáze 3 – Uvolnění souborů pod strop 600 řádků** | ✅ Merged (`559/559` OK) |
| [#131](https://github.com/luxat26/MCAdmin/issues/131) / [PR #132](https://github.com/luxat26/MCAdmin/pull/132) | **Fáze 2 – Oprava Google Sheets kvóty a úklid mrtvého kódu** | ✅ Merged (`552/552` OK) |
