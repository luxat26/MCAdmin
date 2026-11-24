# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #113](https://github.com/luxat26/MCAdmin/pull/113) (číselníky PR4). Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).
* **📱 Mobilní navigace Zpět:** zavíratelné vrstvy (modaly, okna, detail kiosku) se registrují přes `pushNavStep()`/`dropNavStep()` z `public/js/admin/core/mobile-history.js`. Nový modal MUSÍ jít přes `openModal()`/`closeModal()` z `window-manager.js`, jinak ho Zpět neobslouží. Nad 900 px je to no-op — desktop 1:1.
* **📱 Mobilní CSS konvence:** nová responzivní pravidla patří do `@media` bloků na konci `win98.css` (`<= 900px` layout/scroll, `<= 768px` modaly a skrývání prvků). `test/mobile-ui.test.js` hlídá, že nic neunikne mimo `@media` — desktop musí zůstat 1:1.

---

## ⏳ Aktivní fronta & Backlog
1. **Ticket #10 → epic [#102](https://github.com/luxat26/MCAdmin/issues/102)** (`P1`, Tier 2, termín leden 2027) — relační číselníky. Plán: [bojový plán](https://claude.ai/artifact/DLLjijQtSdQ2x3XQSygDjA), prototyp: [Číselníky MCAdmin](https://claude.ai/artifact/28Mxzh1bFvDxP9u6ctiNvT). **PR1–PR4 hotovo** (DB/API/okno, resolver + kapacita, PR4: `services/catalog-migration.service.js` – migrace hodnot náhled/provedení/vrácení přes `/api/admin/catalogs/migration*`, aliasy `catalog_rows.aliases` (migrace `012`), kaskáda `catalog_cascade`, Time-Travel překládá aliasy). **Další: PR5 ubytování** (`/rooms` a výběr lůžka z tabulek Objekty/Pokoje; do náhledu migrace doplnit kontrolu lůžek). Pak PR6 karta/e-maily/statistiky (`{{ws_block…_lektor}}`) → generálka na kopii produkce → zapnutí.
   * ⚠️ `catalogs_live` **nezapínat ručně** – zapíná ho jen „Migrace hodnot“ (superadmin) při ostrém spuštění po PR6; vrácení ho vypne. Migrace přepisuje i formuláře s ručním `optionsSource`.
   * Rozhodnutí: kapacita za formulář, prázdná = bez omezení, admin smí přeplnit (s varováním), plné termíny zašedlé, popisek „Název – Lektor“, místnosti/časy/kapacity zatím nevyplňovat.
   * Limity: `.agents/CONTEXT_MAP.md` 23 556 B (strop 24 KB; generátor už vypisuje jen 8 exportů); `src/routes/admin.js` 591 ř., `windows/catalogs.js` 557 ř.
2. **Ticket #9** (`P2`, epic, Tier 2) — Podmíněná logika formuláře (skrýt otázky/sekci, předvyplnit, sleva, omezení výběru pokoje dle pohlaví). Závisí na #10 (číselník pokojů).
3. **Modularizace 4. kolo (část 2)** — `public/js/admin.js` (2667 ř.): stav tabulky už je v `adminState` (část 1, viz poznámka), takže lze vyjmout sekce `Saved Views`, `Column Presets`, `Column Selector`, `Registrations Grid` → `windows/*.js`. Čtou/zapisují `adminState.*`; pomocné funkce zůstávají v `admin.js`, dokud se nepřesunou (`setExportContext` ukazuje vzor).
* **Poznámka:** Kola 2 a 3 jsou hotová (`src/routes/admin.js` 584 ř.). **Stav tabulky** (`selectedColumns`, `currentViewId`, `currentPage`, `columnFilters`… 25 proměnných) žije v `adminState` — nová kód MUSÍ psát `adminState.<name>`, ne lokální `let`; hlídá to `test/admin-state-migration.test.js` (zakazuje i holý spread `...x`).
* **Backlog modularizace:** Dále `src/sheets.js` (900 ř.) a `public/js/form.js` (1914 ř.) (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#112](https://github.com/luxat26/MCAdmin/issues/112) / [PR #113](https://github.com/luxat26/MCAdmin/pull/113) | **Číselníky PR4: migrace hodnot (náhled/provedení/vrácení), aliasy, kaskáda přejmenování, Time-Travel** | ✅ Merged (`478/478` OK) |
| [#109](https://github.com/luxat26/MCAdmin/issues/109) / [PR #110](https://github.com/luxat26/MCAdmin/pull/110) | **Číselníky PR3: napojení formuláře (resolver, kapacita/sklad 409, Form Studio zdroj možností, sloupec Obsazeno)** | ✅ Merged (`455/455` OK) |
| [#106](https://github.com/luxat26/MCAdmin/issues/106) / [PR #107](https://github.com/luxat26/MCAdmin/pull/107) | **Číselníky PR2: okno Číselníky (dialogy záznam/sloupce/tabulka), ikona dle `canCatalogs`, přepínač ve správě uživatelů** | ✅ Merged (`441/441` OK) |
| [#103](https://github.com/luxat26/MCAdmin/issues/103) / [PR #104](https://github.com/luxat26/MCAdmin/pull/104) | **Číselníky PR1: migrace `011_catalogs`, seed z `fields.js`, repa, `/api/admin/catalogs`, právo `can_catalogs`** | ✅ Merged (`433/433` OK) |
| — / [PR #100](https://github.com/luxat26/MCAdmin/pull/100) | **Modularizace 4. kolo (část 1): stav tabulky (25 proměnných) z `admin.js` do `adminState`; `admin.js` 2712 → 2667 ř.** | ✅ Merged (`404/404` OK) |
