# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #128](https://github.com/luxat26/MCAdmin/pull/128) (podmínky formuláře PR3). Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **🔀 Podmínky formuláře (#121):** jádro `src/domain/form-rules.js` sdílí server i prohlížeč (`/js/shared/form-rules.js`, routa před `express.static`; `public/js/shared/` je jen přeexport pro Node testy). Pravidla v `forms.rules` (migrace `013`), platí jen pro veřejný formulář.
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).
* **📱 Mobilní navigace Zpět:** zavíratelné vrstvy (modaly, okna, detail kiosku) se registrují přes `pushNavStep()`/`dropNavStep()` z `public/js/admin/core/mobile-history.js`. Nový modal MUSÍ jít přes `openModal()`/`closeModal()` z `window-manager.js`, jinak ho Zpět neobslouží. Nad 900 px je to no-op — desktop 1:1.
* **📱 Mobilní CSS konvence:** nová responzivní pravidla patří do `@media` bloků na konci `win98.css` (`<= 900px` layout/scroll, `<= 768px` modaly a skrývání prvků). `test/mobile-ui.test.js` hlídá, že nic neunikne mimo `@media` — desktop musí zůstat 1:1.

---

## ⏳ Aktivní fronta & Backlog
1. **Ticket #9 → epic [#121](https://github.com/luxat26/MCAdmin/issues/121)** (`P2`, Tier 2) — podmíněná logika formuláře. **✅ PR1–PR3 hotové** ([#125](https://github.com/luxat26/MCAdmin/pull/125) jádro + server + pokoje dle pohlaví, [#127](https://github.com/luxat26/MCAdmin/pull/127) veřejný formulář, [#128](https://github.com/luxat26/MCAdmin/pull/128) editor ve Form Studiu).
   * Rozhodnutí: „vyplň“ = jednoznačná hodnota se zamkne (🔒, vynutí server), jinak jen předvyplní; jedna podmínka na pravidlo, formát už umí `all`/`any` (A+B jen doplnit v `rules-editor.js`); admin úpravy pravidla obchází; pokoj „Jen ženy/muži“ (sloupec `audience`) — bez vyplněného pohlaví nevybere.
   * ⏳ **PR4 – akce „sleva“** čeká na #122.
2. **Výpočet ceny na serveru → [#122](https://github.com/luxat26/MCAdmin/issues/122)** (`P2`, Tier 2, velké) — `total_price` dnes počítá jen prohlížeč (`accommodation-picker.js` `updateLivePriceTally`), server ho bez kontroly uloží. Cíl: L0 `src/domain/pricing.js`, přepočet v `POST /api/register` uvnitř `tx()`, náhled stejným modulem.
3. **Ticket #10 → epic [#102](https://github.com/luxat26/MCAdmin/issues/102)** (✅ uzavřen 2026-11-24, `catalogs_live = true` na produkci). ⚠️ Vrácení jen přes **Číselníky → Migrace hodnot → Vrátit**; `catalogs_live` nepřepínat ručně. 327 lůžek `Sál A/B/C` / Matějčka 27/28/34 = demo data ze seedu, ponechána jako historie.
   * Limity: `CONTEXT_MAP.md` ~19,8 KB (strop 24 KB, generátor max 6 exportů); `public/js/participant.js` 591 ř. (další změna = nejdřív vyjmout), `src/db.js` 595 ř. (nové dotazy do `src/db/repos/`).
4. **Modularizace 4. kolo (část 2)** — `public/js/admin.js` (2667 ř.): stav tabulky už je v `adminState` (část 1, viz poznámka), takže lze vyjmout sekce `Saved Views`, `Column Presets`, `Column Selector`, `Registrations Grid` → `windows/*.js`. Čtou/zapisují `adminState.*`; pomocné funkce zůstávají v `admin.js`, dokud se nepřesunou (`setExportContext` ukazuje vzor).
* **Poznámka:** Kola 2 a 3 jsou hotová (`src/routes/admin.js` 398 ř. po vyjmutí `registrations-query.service.js`). **Stav tabulky** (`selectedColumns`, `currentViewId`, `currentPage`, `columnFilters`… 25 proměnných) žije v `adminState` — nová kód MUSÍ psát `adminState.<name>`, ne lokální `let`; hlídá to `test/admin-state-migration.test.js` (zakazuje i holý spread `...x`).
* **Backlog modularizace:** Dále `src/sheets.js` (900 ř.) a `public/js/form.js` (1914 ř.) (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #128](https://github.com/luxat26/MCAdmin/pull/128) | **Podmínky PR3: editor podmínek ve Form Studiu (`form/rules-editor.js`)** | ✅ Merged (`548/548` OK) |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #127](https://github.com/luxat26/MCAdmin/pull/127) | **Podmínky PR2: veřejný formulář (`participant/form-rules-ui.js`), lůžka dle pohlaví** | ✅ Merged (`545/545` OK) |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #125](https://github.com/luxat26/MCAdmin/pull/125) | **Podmínky PR1: jádro `form-rules.js`, migrace `013`, vynucení v `POST /api/register`, `PUT …/rules`** | ✅ Merged (`536/536` OK) |
| [#124](https://github.com/luxat26/MCAdmin/issues/124) / [PR #126](https://github.com/luxat26/MCAdmin/pull/126) | **Univerzální klávesnicové ovládání a dvojklik s přímou editací v tabulkách** | ✅ Merged |
| — / [PR #123](https://github.com/luxat26/MCAdmin/pull/123) | **Zeštíhlení `CONTEXT_MAP` (23,8 → 19 KB) a vyjmutí dotazu registrací z `admin.js` (591 → 398 ř.)** | ✅ Merged (`512/512` OK) |
