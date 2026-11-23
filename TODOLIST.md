# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #100](https://github.com/luxat26/MCAdmin/pull/100) (stav tabulky v `adminState`).
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).
* **📱 Mobilní navigace Zpět:** zavíratelné vrstvy (modaly, okna, detail kiosku) se registrují přes `pushNavStep()`/`dropNavStep()` z `public/js/admin/core/mobile-history.js`. Nový modal MUSÍ jít přes `openModal()`/`closeModal()` z `window-manager.js`, jinak ho Zpět neobslouží. Nad 900 px je to no-op — desktop 1:1.
* **📱 Mobilní CSS konvence:** nová responzivní pravidla patří do `@media` bloků na konci `win98.css` (`<= 900px` layout/scroll, `<= 768px` modaly a skrývání prvků). `test/mobile-ui.test.js` hlídá, že nic neunikne mimo `@media` — desktop musí zůstat 1:1.

---

## ⏳ Aktivní fronta & Backlog
1. **Ticket #10** (`P1`, epic, Tier 2) — Správa relačních číselníků (workshopy, místnosti, strava, trička, ubytování + kapacity, lektoři, požadavky) propsaných do formulářů a karet účastníků. *Návrh se řeší s uživatelem před implementací.*
2. **Ticket #9** (`P2`, epic, Tier 2) — Podmíněná logika formuláře (skrýt otázky/sekci, předvyplnit, sleva, omezení výběru pokoje dle pohlaví). Závisí na #10 (číselník pokojů).
3. **Modularizace 4. kolo (část 2)** — `public/js/admin.js` (2667 ř.): stav tabulky už je v `adminState` (část 1, viz poznámka), takže lze vyjmout sekce `Saved Views`, `Column Presets`, `Column Selector`, `Registrations Grid` → `windows/*.js`. Čtou/zapisují `adminState.*`; pomocné funkce zůstávají v `admin.js`, dokud se nepřesunou (`setExportContext` ukazuje vzor).
* **Poznámka:** Kola 2 a 3 jsou hotová (`src/routes/admin.js` 584 ř.). **Stav tabulky** (`selectedColumns`, `currentViewId`, `currentPage`, `columnFilters`… 25 proměnných) žije v `adminState` — nová kód MUSÍ psát `adminState.<name>`, ne lokální `let`; hlídá to `test/admin-state-migration.test.js` (zakazuje i holý spread `...x`).
* **Backlog modularizace:** Dále `src/sheets.js` (900 ř.) a `public/js/form.js` (1914 ř.) (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| — / [PR #100](https://github.com/luxat26/MCAdmin/pull/100) | **Modularizace 4. kolo (část 1): stav tabulky (25 proměnných) z `admin.js` do `adminState`; `admin.js` 2712 → 2667 ř.** | ✅ Merged (`404/404` OK) |
| — / [PR #98](https://github.com/luxat26/MCAdmin/pull/98) | **Modularizace 3. kolo (`windows/export.js`, `windows/form-modal.js`; `admin.js` 3045 → 2712 ř.)** | ✅ Merged (`400/400` OK) |
| — / [PR #96](https://github.com/luxat26/MCAdmin/pull/96) | **Modularizace 2. kolo (users/sync repa+routery, `windows/email*.js`) + oprava `ADR-001` (`saved_views` v `tx()`)** | ✅ Merged (`400/400` OK) |
| [#85](https://github.com/luxat26/MCAdmin/issues/85) / PR #95 | **Jednotné řazení tabulek kliknutím na hlavičku (`core/table-sort.js`)** | ✅ Merged (`391/391` OK) |
| [#84](https://github.com/luxat26/MCAdmin/issues/84) / [PR #94](https://github.com/luxat26/MCAdmin/pull/94) | **Kiosek: odstranit sekci Režimy z karty a otevírat je po dvojkliku v modalu** | ✅ Merged (`385/385` OK) |
