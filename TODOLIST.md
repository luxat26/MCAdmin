# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #165](https://github.com/luxat26/MCAdmin/pull/165) (Issue [#164](https://github.com/luxat26/MCAdmin/issues/164) – Fáze 4d: okno registrace `#recordEditForm` se skládá ze SSOT polí čistým modulem `public/js/admin/windows/record-form-builder.js`; záložky 1–6 podle `group` (neznámé → Ostatní), záložka 7 statická; selecty s „(Nevybráno)“ a zachováním hodnoty mimo seznam; PATCH posílá jen změněná pole; bez HTML `required`, povinnost hlídá server). Fáze 4 (monolity) kompletní. Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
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
   * ✅ **4b `public/js/admin.js`** (v [PR #159](https://github.com/luxat26/MCAdmin/pull/159)) → kořen 397 ř. + 7 modulů oken (viz Hot State).
   * ✅ **4c `public/js/form.js`** (v [PR #162](https://github.com/luxat26/MCAdmin/pull/162)) → kořen 340 ř. + 7 modulů studia (viz Hot State).
   * ✅ **4d `#recordEditForm` ze SSOT `FIELDS`** (v [PR #165](https://github.com/luxat26/MCAdmin/pull/165)) → doplněno 7 chybějících + vlastní pole, opraveno tiché mazání hodnot a falešné předvyplnění nové registrace. Známé drobnosti: selecty berou globální (ne per-form) možnosti; nová vlastní pole se v okně objeví až po obnovení stránky.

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
| [#164](https://github.com/luxat26/MCAdmin/issues/164) / [PR #165](https://github.com/luxat26/MCAdmin/pull/165) | **Fáze 4d – okno registrace `#recordEditForm` generované ze SSOT `FIELDS` (+ oprava mazání hodnot)** | ✅ Merged |
| [#161](https://github.com/luxat26/MCAdmin/issues/161) / [PR #162](https://github.com/luxat26/MCAdmin/pull/162) | **Fáze 4c – rozbití `form.js` na 7 modulů studia (čistý refaktor, bridge beze změny)** | ✅ Merged |
| [#158](https://github.com/luxat26/MCAdmin/issues/158) / [PR #159](https://github.com/luxat26/MCAdmin/pull/159) | **Fáze 4b – rozbití `admin.js` na 7 modulů oken (čistý refaktor, bridge beze změny)** | ✅ Merged |
| [#146](https://github.com/luxat26/MCAdmin/issues/146) / [PR #156](https://github.com/luxat26/MCAdmin/pull/156) | **Epic #140 PR3 – rozpis místností & techniky `/program-schedule`, tisk rozpisu a karet na dveře** | ✅ Merged |
| [#145](https://github.com/luxat26/MCAdmin/issues/145) / [PR #154](https://github.com/luxat26/MCAdmin/pull/154) | **Epic #140 PR2 – hlídač dopadu zrušení workshopu `/impact` & 1-klik filtr do Pošty** | ✅ Merged |
