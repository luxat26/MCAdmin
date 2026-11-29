# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #156](https://github.com/luxat26/MCAdmin/pull/156) (Issue [#146](https://github.com/luxat26/MCAdmin/issues/146) – Epic [#140](https://github.com/luxat26/MCAdmin/issues/140) PR3: rozpis místností & přípravy `GET /api/admin/catalogs/program-schedule` + okno `windows/workshop-logistics.js` s tiskem rozpisu a karet na dveře; epic #140 kompletní). Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **📚 Číselníky (produkce live):** `catalogs_live = true` (epic [#102](https://github.com/luxat26/MCAdmin/issues/102) uzavřen; v [#148](https://github.com/luxat26/MCAdmin/issues/148) doplněna vlastní `select` pole s libovolným číselníkem a živá SSE obnova karty účastníka). ⚠️ Vrácení jen přes **Číselníky → Migrace hodnot → Vrátit**; `catalogs_live` nepřepínat ručně.
* **🔀 Podmínky formuláře ([#121](https://github.com/luxat26/MCAdmin/issues/121) uzavřen):** L0 jádro `src/domain/form-rules.js` (`/js/shared/form-rules.js`, `public/js/shared/` pro testy), akce `hide`/`hide_section`/`set`/`discount` + složené `all`/`any` v editoru, pravidla v `forms.rules` (migrace `013`), platí jen pro veřejný formulář (admin obchází).
* **Prostředí:** `npm.cmd test` běží izolovaně na dynamickém volném OS portu (`listen(0)`, `TEST_PORT` přepisuje) s PID-izolovanou DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

### P1 – Nejvyšší priorita (produkční opravy)
* *(Prázdná – Epic [#139](https://github.com/luxat26/MCAdmin/issues/139) Lektorský portál `/lektori` dokončen v PR #150–#152.)*

### P2 – Střední priorita (registrace workshopů, místnosti & modularizace)
1. ✅ **Epic [#140](https://github.com/luxat26/MCAdmin/issues/140) – vizitky workshopů, chytré rušení & rozpis místností** dokončen (#144/PR #153, #145/PR #154, #146/PR #156). Možné navazující: rozlišit obsazenost dvou termínů stejného workshopu v jednom bloku (dnes se počítá podle hodnoty).
2. **Fáze 4 – Rozbití velkých JS monolitů (1 monolit = 1 samostatný PR)** (`P2`, Tier 2):
   * ✅ **4a `src/sheets.js`** (v [PR #136](https://github.com/luxat26/MCAdmin/pull/136)) → `src/services/sheets-client.js`, `src/services/sheets-views.js`, jádro `src/sheets.js`.
   * **4b `public/js/admin.js` (~2 650 ř.)** → `windows/auth-session.js`, `windows/forms-manager.js`, `windows/registrations-grid.js`, `windows/column-filters-modal.js`, `windows/saved-views.js` (stav už je v `adminState`).
   * **4c `public/js/form.js` (~1 890 ř.)** → `form/builder-fields.js`, `form/accommodation-studio.js`, `form/forms-history-modal.js`, `form/test-fill-mode.js`.
   * **4d (volitelné) `public/admin.html` (402 ř.):** generovat `#recordEditForm` dynamicky ze SSOT `FIELDS` v `windows/form-modal.js`.

### P3 – Nižší priorita & volitelné doplňky
3. **Ticket #11 – růžová jmenovka pro `homolova.eliska3@gmail.com`** (`P3`, Tier 1, napevno):
   * `public/js/admin/core/api.js`: konstanta `PINK_USER_EMAIL`, v `applyRootOwnerBadge()` větev 🌸 místo 👑 + třída `.pink-user-frame`; obdobně `public/js/admin/windows/users.js:49`.
   * `public/css/win98.css` vedle `.root-owner-frame` (~ř. 1665): `.pink-user-frame` se stejnou strukturou, pastelový gradient `#fff0f6 → #ffd6e8`, rámeček `#f4a6c8`, text `#7a2e52`. Role beze změny, jen vzhled.
   * verify-agent → PR → ticket #11 `resolved`.
4. **(Volitelné) Read-only přístup tokenu k produkčnímu chybovému logu** (`P3`, Tier 2, Auth): Bearer `TICKETS_API_TOKEN` pro `GET /api/admin/service-logs/export` (jen čtení) + `npm.cmd run tickets -- logs`. Dnes 401, prod log jen ručně z okna Servis.

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#146](https://github.com/luxat26/MCAdmin/issues/146) / [PR #156](https://github.com/luxat26/MCAdmin/pull/156) | **Epic #140 PR3 – rozpis místností & techniky `/program-schedule`, tisk rozpisu a karet na dveře** | ✅ Merged |
| [#145](https://github.com/luxat26/MCAdmin/issues/145) / [PR #154](https://github.com/luxat26/MCAdmin/pull/154) | **Epic #140 PR2 – hlídač dopadu zrušení workshopu `/impact` & 1-klik filtr do Pošty** | ✅ Merged |
| [#144](https://github.com/luxat26/MCAdmin/issues/144) / [PR #153](https://github.com/luxat26/MCAdmin/pull/153) | **Epic #140 PR1 – vizitky workshopů v registraci, `{{ws_blockN_co_s_sebou}}` & kiosek** | ✅ Merged |
| [#143](https://github.com/luxat26/MCAdmin/issues/143) / [PR #152](https://github.com/luxat26/MCAdmin/pull/152) | **Lektorský portál PR3 – veřejné dvojjazyčné UI `/lektori` (komprese fotek, `1..N` workshopů)** | ✅ Merged |
| [#142](https://github.com/luxat26/MCAdmin/issues/142) / [PR #151](https://github.com/luxat26/MCAdmin/pull/151) | **Lektorský portál PR2 – veřejné API `/api/lecturer-portal/*` & CZ/EN e-maily** | ✅ Merged |
