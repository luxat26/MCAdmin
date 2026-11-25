# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #130](https://github.com/luxat26/MCAdmin/pull/130) (Fáze 1 – Agent DX). Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **📚 Číselníky (produkce live):** `catalogs_live = true` (epic [#102](https://github.com/luxat26/MCAdmin/issues/102) uzavřen). ⚠️ Vrácení jen přes **Číselníky → Migrace hodnot → Vrátit**; `catalogs_live` nepřepínat ručně.
* **🔀 Podmínky formuláře (#121):** L0 jádro `src/domain/form-rules.js` (`/js/shared/form-rules.js`, `public/js/shared/` pro testy), pravidla v `forms.rules` (migrace `013`), platí jen pro veřejný formulář (admin obchází).
* **Prostředí:** `npm.cmd test` běží izolovaně na dynamickém volném OS portu (`listen(0)`, `TEST_PORT` přepisuje) s PID-izolovanou DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

### A. Optimalizace pro agenty, úklid kódu & modularizace (1 fáze = 1 chat / PR)
1. **Fáze 2 – Oprava Google Sheets kvóty & úklid mrtvého kódu** (`P1`, Tier 2):
   * `src/sheets.js` & `src/db.js`: přidat `dirty` revizi pro 15s scheduler (konec zbytečného vybíjení Google Sheets Write Quota naprázdno) + bezpečný lokální default; odstranit mrtvé zápisy do nikdy nečtené tabulky `sync_snapshot`.
   * Odstranit mrtvý Win98 Taskbar/StartMenu a 1s `setInterval(updateTrayClock)` (`window-manager.js`, `admin.js`, `keyboard-nav.js`, `win98.css` ~90 ř.) + ~325 ř. mrtvého `/kiosk` CSS z `win98.css` (`L986–1329` mimo `L1305–1313`) + přesun inline `<style>` z `admin.html` (`L8–134`) do `win98.css`.
   * Vyčistit nepoužité interní `export` (~55 symbolů) a duplicitní `showActionToast`/`escapeHtml` v `public/js/form.js` (`L23–59`). *(Před případným odstraněním mrtvého `sync_issues` UI/API se doptat uživatele.)*
2. **Fáze 3 – Uvolnění souborů na stropu 576–600 ř. (odblokuje #122 a další migrace)** (`P1`, Tier 2):
   * `src/db/migrations.js` (~576 ř.): vyjmout neměnné historické migrace `001`–`010` do `src/db/migrations-v1.js`.
   * `src/db.js` (595 ř.): vyjmout `forms`, `registrations`, `custom_fields`, `email_templates` do `src/db/repos/*.repo.js` + `audit/revert/rollback` do `audit.repo.js` (ponechat zpětně kompatibilní re-exporty v `src/db.js`).
   * `public/js/participant.js` (592 ř.): vyjmout potvrzovací obrazovku & wizard helpery do `public/js/participant/wizard-ui.js`.
   * `public/js/admin/windows/nfc-scanner.js` (600 ř.) & `nfc-kiosk.js` (599 ř.): vyjmout modal režimů (`nfc-modes-modal.js`) a WebNFC párování (`nfc-pairing.js`).
3. **Fáze 4 – Rozbití velkých JS monolitů (1 monolit = 1 samostatný PR)** (`P2`, Tier 2):
   * **4a `src/sheets.js` (900 ř.)** → `src/services/sheets-client.js`, `src/services/sheets-views.js`, jádro `src/sheets.js`.
   * **4b `public/js/admin.js` (2 690 ř.)** → `windows/auth-session.js`, `windows/forms-manager.js`, `windows/registrations-grid.js`, `windows/column-filters-modal.js`, `windows/saved-views.js` (stav už je v `adminState`).
   * **4c `public/js/form.js` (1 928 ř.)** → `form/builder-fields.js`, `form/accommodation-studio.js`, `form/forms-history-modal.js`, `form/test-fill-mode.js`.
   * **4d (volitelné) `public/admin.html` (`L1627–2028`, 402 ř.):** generovat `#recordEditForm` dynamicky ze SSOT `FIELDS` v `windows/form-modal.js`.

### B. Produktový backlog
4. **Výpočet ceny na serveru → [#122](https://github.com/luxat26/MCAdmin/issues/122)** (`P2`, Tier 2, velké) — L0 `src/domain/pricing.js` sdílené s prohlížečem, přepočet `total_price` v `POST /api/register` uvnitř `tx()` (dnes počítá jen klient v `accommodation-picker.js`). *Doporučeno po Fázi 3 (`participant.js` 592 ř.).*
5. **Podmíněná logika formuláře – PR4 „sleva“ → [#121](https://github.com/luxat26/MCAdmin/issues/121)** (`P2`, Tier 2) — PR1–PR3 hotové ([#125](https://github.com/luxat26/MCAdmin/pull/125), [#127](https://github.com/luxat26/MCAdmin/pull/127), [#128](https://github.com/luxat26/MCAdmin/pull/128)); akce „sleva“ čeká na #122 (`all`/`any` A+B stačí doplnit v `rules-editor.js`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#129](https://github.com/luxat26/MCAdmin/issues/129) / [PR #130](https://github.com/luxat26/MCAdmin/pull/130) | **Fáze 1 – Agent DX, rychlost testů & paralelní izolace** | ✅ Merged (`553/553` OK) |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #128](https://github.com/luxat26/MCAdmin/pull/128) | **Podmínky PR3: editor podmínek ve Form Studiu (`form/rules-editor.js`)** | ✅ Merged (`548/548` OK) |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #127](https://github.com/luxat26/MCAdmin/pull/127) | **Podmínky PR2: veřejný formulář (`participant/form-rules-ui.js`), lůžka dle pohlaví** | ✅ Merged (`545/545` OK) |
| [#121](https://github.com/luxat26/MCAdmin/issues/121) / [PR #125](https://github.com/luxat26/MCAdmin/pull/125) | **Podmínky PR1: jádro `form-rules.js`, migrace `013`, vynucení v `POST /api/register`, `PUT …/rules`** | ✅ Merged (`536/536` OK) |
| [#124](https://github.com/luxat26/MCAdmin/issues/124) / [PR #126](https://github.com/luxat26/MCAdmin/pull/126) | **Univerzální klávesnicové ovládání a dvojklik s přímou editací v tabulkách** | ✅ Merged (`518/518` OK) |
