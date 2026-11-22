# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #87](https://github.com/luxat26/MCAdmin/pull/87) (jednosměrná Google Sheets sync MCAdmin → Sheets).
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).

---

## ⏳ Aktivní fronta & Backlog
1. `#86` (`P1`, Ticket #7) — Pošta Live „Vyfiltrovaní“ bere bez filtru zobrazené řádky jako Pošta
2. `#82` (`P1`, Tickety #4 + #2) — Mobilní UI scrollování, spodní tlačítka & skrytí bulk výběru v Registracích
3. `#83` (`P2`, Ticket #3) — Mobilní navigace Zpět & gesta (History API)
4. `#84` (`P2`, Ticket #6) — Kiosek: odstranit sekci Režimy z karty a otevírat je po dvojkliku
5. `#85` (`P2`, Ticket #8) — Jednotné řazení tabulek kliknutím na hlavičku sloupce ve všech modulech
* **Backlog modularizace:** Postupná extrakce repozitářů/routerů/oken z monolitů `src/db.js`, `src/routes/admin.js` a `public/js/admin.js` (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#81](https://github.com/luxat26/MCAdmin/issues/81) / [PR #87](https://github.com/luxat26/MCAdmin/pull/87) | **Jednosměrná Google Sheets synchronizace (MCAdmin → Sheets)** | ✅ Merged |
| [#79](https://github.com/luxat26/MCAdmin/issues/79) / [PR #80](https://github.com/luxat26/MCAdmin/pull/80) | **Scoped Bearer API token pro feedback tickety a CLI `npm run tickets`** | ✅ Merged |
| [#77](https://github.com/luxat26/MCAdmin/issues/77) / [PR #78](https://github.com/luxat26/MCAdmin/pull/78) | **Oprava checkboxů ve filtru Pošta, OAuth callback WARN, 502 retry/shutdown a Sheets 503 retry** | ✅ Merged |
| [#75](https://github.com/luxat26/MCAdmin/issues/75) / [PR #76](https://github.com/luxat26/MCAdmin/pull/76) | **Live pošta pod hlavičkou karty v Kiosku a zpětná vazba o přečtení** | ✅ Merged (`327/327` OK) |
| [PR #74](https://github.com/luxat26/MCAdmin/pull/74) | **Vyčištění čekací plochy veřejného NFC kiosku (`/kiosk`)** | ✅ Merged (`323/323` OK) |
