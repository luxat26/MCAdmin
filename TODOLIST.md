# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #91](https://github.com/luxat26/MCAdmin/pull/91) (modularizace 1. kolo: `src/routes/admin.js` 1321→782 ř., `public/js/admin.js` 4633→3724 ř.).
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).
* **📱 Mobilní CSS konvence:** nová responzivní pravidla patří do `@media` bloků na konci `win98.css` (`<= 900px` layout/scroll, `<= 768px` modaly a skrývání prvků). `test/mobile-ui.test.js` hlídá, že nic neunikne mimo `@media` — desktop musí zůstat 1:1.

---

## ⏳ Aktivní fronta & Backlog
1. `#83` (`P2`, Ticket #3) — Mobilní navigace Zpět & gesta (History API)
2. `#84` (`P2`, Ticket #6) — Kiosek: odstranit sekci Režimy z karty a otevírat je po dvojkliku
3. `#85` (`P2`, Ticket #8) — Jednotné řazení tabulek kliknutím na hlavičku sloupce ve všech modulech
4. **Modularizace 2. kolo** — `src/routes/admin.js` (782 ř.): sekce `SERVIS: USERS` + `MODULÁRNÍ OPRÁVNĚNÍ` a `/sync/*` → nové `users.repo.js` a `sync-issues.repo.js` (Auth/RBAC, Tier 2) · `public/js/admin.js` (3724 ř.): sekce `POŠTA A E-MAILY` → `windows/email.js`.
5. **`ADR-001` oprava** — zápisy nad `saved_views` v `src/db/repos/views.repo.js` běží mimo `tx()` (pre-existující stav, odhalen při modularizaci).
* **Backlog modularizace:** Dále `src/sheets.js` (900 ř.) a `public/js/form.js` (1914 ř.) (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#90](https://github.com/luxat26/MCAdmin/issues/90) / [PR #91](https://github.com/luxat26/MCAdmin/pull/91) | **Modularizace 1. kolo: extrakce routerů z `src/routes/admin.js` a oken z `public/js/admin.js`** | ✅ Merged (`362/362` OK) |
| [#82](https://github.com/luxat26/MCAdmin/issues/82) / [PR #89](https://github.com/luxat26/MCAdmin/pull/89) | **Mobilní UI: scrollování všech modulů, dostupná spodní tlačítka a skrytí bulk výběru** | ✅ Merged (`362/362` OK) |
| [#86](https://github.com/luxat26/MCAdmin/issues/86) / [PR #88](https://github.com/luxat26/MCAdmin/pull/88) | **Pošta Live „Vyfiltrovaní“ bere zobrazené řádky jako Pošta** | ✅ Merged |
| [#81](https://github.com/luxat26/MCAdmin/issues/81) / [PR #87](https://github.com/luxat26/MCAdmin/pull/87) | **Jednosměrná Google Sheets synchronizace (MCAdmin → Sheets)** | ✅ Merged |
| [#79](https://github.com/luxat26/MCAdmin/issues/79) / [PR #80](https://github.com/luxat26/MCAdmin/pull/80) | **Scoped Bearer API token pro feedback tickety a CLI `npm run tickets`** | ✅ Merged |
