# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi PR #73 ([#72](https://github.com/luxat26/MCAdmin/issues/72) – Ticketovací systém zpětné vazby).
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).

---

## ⏳ Aktivní fronta & Backlog
* **Next Up (K upřesnění):**
  1. Vyčištění kiosk plochy
  2. Zpětné potvrzení přečtení kiosk
  3. Pošta Live zobrazení upravit
* **Backlog modularizace:** Postupná extrakce repozitářů/routerů/oken z monolitů `src/db.js`, `src/routes/admin.js` a `public/js/admin.js` (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [#72](https://github.com/luxat26/MCAdmin/issues/72) / [PR #73](https://github.com/luxat26/MCAdmin/pull/73) | **Ticketovací systém zpětné vazby (okno na ploše + Servis + export pro AI)** | ✅ Merged |
| [PR #71](https://github.com/luxat26/MCAdmin/pull/71) | **Integrace karpathy-guidelines skillu do Lean Autopilot v3** | ✅ Merged |
| [#69](https://github.com/luxat26/MCAdmin/issues/69) / [PR #70](https://github.com/luxat26/MCAdmin/pull/70) | **Pošta Live pro osobní karty účastníků + vlastní proměnné z tabulky** | ✅ Merged (`317/317` OK) |
| [PR #68](https://github.com/luxat26/MCAdmin/pull/68) | **Oprava PC scrollbaru v modulu NFC Kiosek (`.kiosk-mode-tabs-scroll`)** | ✅ Merged (`306/306` OK) |
| [PR #67](https://github.com/luxat26/MCAdmin/pull/67) | **Lean Autopilot v3 (`verify-agent`, auto GPS mapa, Hot Handover)** | ✅ Merged (`305/305` OK) |
