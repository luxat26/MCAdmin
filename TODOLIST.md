# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi PR #68 (oprava PC scrollbaru NFC Kiosek).
* **Prostředí:** `npm.cmd test` běží izolovaně na portu `3456` (`data/test-runner.db`, `DISABLE_SHEETS_SYNC=1`). Živý náhled na portu `3000` (`cloudflared` tunnel `task-1463` nikdy nezabíjet).
* **Aktivní workflow:** **Lean Autopilot v3** (Tier 1 Fast Track bez Issue + `verify-agent` na `flash`; Tier 2 Full Pipeline).

---

## ⏳ Aktivní fronta & Backlog
* **Next Up:** Volná fronta – čeká na další zadání od uživatele.
* **Odloženo (k upřesnění od uživatele):** 1) Filtrování u vzkazů v modulu NFC Kiosek · 2) Zpětná vazba od uživatelů.
* **Backlog modularizace:** Postupná extrakce repozitářů/routerů/oken z monolitů `src/db.js`, `src/routes/admin.js` a `public/js/admin.js` (kotvy viz `.agents/CONTEXT_MAP.md`).

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| [PR #68](https://github.com/luxat26/MCAdmin/pull/68) | **Oprava PC scrollbaru v modulu NFC Kiosek (`.kiosk-mode-tabs-scroll`)** | ✅ Merged (`306/306` OK) |
| [PR #67](https://github.com/luxat26/MCAdmin/pull/67) | **Lean Autopilot v3 (`verify-agent`, auto GPS mapa, Hot Handover)** | ✅ Merged (`305/305` OK) |
| [#65](https://github.com/luxat26/MCAdmin/issues/65) / [PR #66](https://github.com/luxat26/MCAdmin/pull/66) | **Intuitivní víceúsekové a chytré filtry sloupců + lišta Registrací** | ✅ Merged (`304/304` OK) |
| [#63](https://github.com/luxat26/MCAdmin/issues/63) / [PR #64](https://github.com/luxat26/MCAdmin/pull/64) | **Odstranění zbytečných návodných popisků a vysvětlivek z UI** | ✅ Merged (`289/289` OK) |
| [#61](https://github.com/luxat26/MCAdmin/issues/61) / [PR #62](https://github.com/luxat26/MCAdmin/pull/62) | **Win98 hover náhledy, proklik do 7. karty a stránkování Vše** | ✅ Merged (`289/289` OK) |
