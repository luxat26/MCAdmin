# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #89](https://github.com/luxat26/MCAdmin/pull/89) (mobilní UI: scrollování modulů, spodní tlačítka, skrytý bulk výběr).
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).
* **📱 Mobilní CSS konvence:** nová responzivní pravidla patří do `@media` bloků na konci `win98.css` (`<= 900px` layout/scroll, `<= 768px` modaly a skrývání prvků). `test/mobile-ui.test.js` hlídá, že nic neunikne mimo `@media` — desktop musí zůstat 1:1.

---

## ⏳ Aktivní fronta & Backlog
1. `#83` (`P2`, Ticket #3) — Mobilní navigace Zpět & gesta (History API)
2. `#84` (`P2`, Ticket #6) — Kiosek: odstranit sekci Režimy z karty a otevírat je po dvojkliku
3. `#85` (`P2`, Ticket #8) — Jednotné řazení tabulek kliknutím na hlavičku sloupce ve všech modulech
* **Backlog modularizace:** Postupná extrakce repozitářů/routerů/oken z monolitů `src/db.js`, `src/routes/admin.js` a `public/js/admin.js` (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#82](https://github.com/luxat26/MCAdmin/issues/82) / [PR #89](https://github.com/luxat26/MCAdmin/pull/89) | **Mobilní UI: scrollování všech modulů, dostupná spodní tlačítka a skrytí bulk výběru** | ✅ Merged (`362/362` OK) |
| [#86](https://github.com/luxat26/MCAdmin/issues/86) / [PR #88](https://github.com/luxat26/MCAdmin/pull/88) | **Pošta Live „Vyfiltrovaní“ bere zobrazené řádky jako Pošta** | ✅ Merged |
| [#81](https://github.com/luxat26/MCAdmin/issues/81) / [PR #87](https://github.com/luxat26/MCAdmin/pull/87) | **Jednosměrná Google Sheets synchronizace (MCAdmin → Sheets)** | ✅ Merged |
| [#79](https://github.com/luxat26/MCAdmin/issues/79) / [PR #80](https://github.com/luxat26/MCAdmin/pull/80) | **Scoped Bearer API token pro feedback tickety a CLI `npm run tickets`** | ✅ Merged |
| [#77](https://github.com/luxat26/MCAdmin/issues/77) / [PR #78](https://github.com/luxat26/MCAdmin/pull/78) | **Oprava checkboxů ve filtru Pošta, OAuth callback WARN, 502 retry/shutdown a Sheets 503 retry** | ✅ Merged |
