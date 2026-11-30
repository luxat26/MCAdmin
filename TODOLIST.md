# 📋 MCAdmin – Hot Handover & Aktivní fronta (`TODOLIST.md`)

> **Pro nový chat:** Tento soubor (`<= 80` ř.) + `.agents/CONTEXT_MAP.md` stačí k okamžité orientaci. Starší historie je v `CHANGELOG.md` (studený archiv).

## 🟢 Hot State (Stav pro předání)
* **Verze & `main`:** `v2.7.0` · `main` čistý po mergi [PR #180](https://github.com/luxat26/MCAdmin/pull/180) ([#171](https://github.com/luxat26/MCAdmin/issues/171) – schéma lektorského portálu: L0 `src/domain/lecturer-portal-schema.js`, kv klíč `lecturer_portal_schema` (migrace `016`), repo `lecturer-portal-schema.repo.js`, `GET /api/lecturer-portal/schema` + `GET/PUT /api/admin/lecturer-portal/schema` (`canManageStudio`); submit/session validují podle schématu, `recording_consent` povinný, pole s prázdným `key` založí sloupec číselníku). Předtím [PR #178](https://github.com/luxat26/MCAdmin/pull/178) (ticket #14 / [#170](https://github.com/luxat26/MCAdmin/issues/170) – Form Studio jen editor: pryč Náhled / Podle ID a `test-fill-mode.js`, okno Databáze ve studiu nahrazeno odkazem na `/databases`, jedna horní lišta, styly pod `.studio-page` ve `win98.css`; bez `canManageStudio` toast + `/admin`). Předtím [PR #177](https://github.com/luxat26/MCAdmin/pull/177) (ticket #16 – odebrán průvodce Migrace hodnot), [PR #176](https://github.com/luxat26/MCAdmin/pull/176) (ticket #13 – řazení v Číselníkách), [PR #168](https://github.com/luxat26/MCAdmin/pull/168) (Issue [#167](https://github.com/luxat26/MCAdmin/issues/167) – čistá plocha na `/`, studio na `/studio`, modulové URL `/admin`, `/databases`, `/catalogs`, `/nfc-kiosk`, `/service` synchronizované přes `replaceState` se zachováním `history.state`, OAuth/logout/401 přesměrování na `/`). Předchozí: [PR #165](https://github.com/luxat26/MCAdmin/pull/165) (Fáze 4d, monolity kompletní), [PR #166](https://github.com/luxat26/MCAdmin/pull/166) (ticket #11 `.pink-user-frame`). Bod návratu před číselníky: tag `pre-catalogs-2026-11-24`.
* **📚 Číselníky (produkce live):** `catalogs_live = true` (epic [#102](https://github.com/luxat26/MCAdmin/issues/102) uzavřen; v [#148](https://github.com/luxat26/MCAdmin/issues/148) doplněna vlastní `select` pole s libovolným číselníkem a živá SSE obnova karty účastníka). ⚠️ **Číselníky natrvalo** (průvodce migrace odebrán v [PR #177](https://github.com/luxat26/MCAdmin/pull/177)): návrat jen přes tag `pre-catalogs-2026-11-24` + zálohu DB; `catalogs_live` nepřepínat ručně.
* **🔀 Podmínky formuláře ([#121](https://github.com/luxat26/MCAdmin/issues/121) uzavřen):** L0 jádro `src/domain/form-rules.js` (`/js/shared/form-rules.js`, `public/js/shared/` pro testy), akce `hide`/`hide_section`/`set`/`discount` + složené `all`/`any` v editoru, pravidla v `forms.rules` (migrace `013`), platí jen pro veřejný formulář (admin obchází).
* **Prostředí:** ⚠️ `npm.cmd test` spouštěj přes **PowerShell** – v Bash sandboxu testovací server nenaběhne do 10 s. `npm.cmd test` běží izolovaně na dynamickém volném OS portu (`listen(0)`, `TEST_PORT` přepisuje) s PID-izolovanou DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1` a kompaktním výstupem (`--verbose` pro plný výpis). Port `3000` (živý náhled + `cloudflared` tunnel `task-1463`, nikdy nezabíjet) vlastní výhradně primární `MC` na `main`.
* **Workflow & UI invarianty:** **Lean Autopilot v3** (Tier 1 / Tier 2). Nový modal MUSÍ přes `openModal()`/`closeModal()` (mobilní Zpět); mobilní CSS jen do `@media` na konci `win98.css` (`test/mobile-ui.test.js`); stav tabulky v `adminState` (`test/admin-state-migration.test.js`).

---

## ⏳ Aktivní fronta & Backlog

> **Fronta produkčních ticketů (schváleno 2026-11-29), pořadí:** ~~#13~~ ✅ → ~~#16~~ ✅ → ~~#14~~ ✅ → #15. Ticket #15 je na Railway `in_progress` s poznámkou; #9–#14 a #16 vyřešeny. Přepis hovoru k lektorskému formuláři: `scratch/workshopcall.md` (mimo Git).

### P1 – Nejvyšší priorita (produkční opravy)
1. **Epic [#174](https://github.com/luxat26/MCAdmin/issues/174) – Lektorský portál jako upravitelný formulář (ticket #15)** (`P1`, Tier 2, ⏰ rozeslat lektorům **do ~15. 12. 2026**): varianta A = jedna DB (číselníky Lektoři + Workshopy), nově upravitelné schéma portálu ve Form Studiu; nová otázka = nový sloupec číselníku. Kroky: ~~[#171](https://github.com/luxat26/MCAdmin/issues/171) server/schéma~~ ✅ PR #180 → **[#172](https://github.com/luxat26/MCAdmin/issues/172) `/lektori` ze schématu (další)** → [#173](https://github.com/luxat26/MCAdmin/issues/173) editor ve studiu (prerekvizita #170 hotová v PR #178).
   * Nálezy verify z PR #180 (minor, řešit nejpozději v #173): rezervovat klíče `id`/`archived`/`email`/`token` pro nové otázky; `deleteColumn` a úprava možností v Číselnících nehlídají vazbu na schéma portálu; skrytý `lang` jde dál nastavit přes `body.lang` (záměrný fallback jazyka e-mailu); zakládání sloupců přes schéma stačí `canManageStudio` (ne `canCatalogs`) – potvrdit s uživatelem.

### P2 – Střední priorita (registrace workshopů, místnosti & modularizace)
1. ✅ **Ticket #13 – řazení v okně Číselníky** hotovo v [PR #176](https://github.com/luxat26/MCAdmin/pull/176). Známé nity: hlavičky nejdou řadit z klávesnice (jako ostatní tabulky).
2. ✅ **[#170](https://github.com/luxat26/MCAdmin/issues/170) – Form Studio jen editor (ticket #14)** hotovo v [PR #178](https://github.com/luxat26/MCAdmin/pull/178). Známé nity: modaly studia (`index.html`) mají dál starší inline styly; `/?form=x&edit=5` předá celý query string (neškodné).
3. ✅ **Epic [#140](https://github.com/luxat26/MCAdmin/issues/140) – vizitky workshopů, chytré rušení & rozpis místností** dokončen (#144/PR #153, #145/PR #154, #146/PR #156). Možné navazující: rozlišit obsazenost dvou termínů stejného workshopu v jednom bloku (dnes se počítá podle hodnoty).
4. **Fáze 4 – Rozbití velkých JS monolitů (1 monolit = 1 samostatný PR)** (`P2`, Tier 2):
   * ✅ **4a `src/sheets.js`** (v [PR #136](https://github.com/luxat26/MCAdmin/pull/136)) → `src/services/sheets-client.js`, `src/services/sheets-views.js`, jádro `src/sheets.js`.
   * ✅ **4b `public/js/admin.js`** (v [PR #159](https://github.com/luxat26/MCAdmin/pull/159)) → kořen 397 ř. + 7 modulů oken (viz Hot State).
   * ✅ **4c `public/js/form.js`** (v [PR #162](https://github.com/luxat26/MCAdmin/pull/162)) → kořen 340 ř. + 7 modulů studia (viz Hot State).
   * ✅ **4d `#recordEditForm` ze SSOT `FIELDS`** (v [PR #165](https://github.com/luxat26/MCAdmin/pull/165)) → doplněno 7 chybějících + vlastní pole, opraveno tiché mazání hodnot a falešné předvyplnění nové registrace. Známé drobnosti: selecty berou globální (ne per-form) možnosti; nová vlastní pole se v okně objeví až po obnovení stránky.

### P3 – Nižší priorita & volitelné doplňky
5. ✅ **[#169](https://github.com/luxat26/MCAdmin/issues/169) – odebrat průvodce Migrace hodnot (ticket #16)** hotovo v [PR #177](https://github.com/luxat26/MCAdmin/pull/177). Známá drobnost: názvy `catalog-migration.service.js`/`.repo.js` zůstaly (obsahují už jen kaskádu + Time-Travel); v produkční kv zůstává neškodný klíč `catalog_migration`.
6. **(Volitelné) Read-only přístup tokenu k produkčnímu chybovému logu** (`P3`, Tier 2, Auth): Bearer `TICKETS_API_TOKEN` pro `GET /api/admin/service-logs/export` (jen čtení) + `npm.cmd run tickets -- logs`. Dnes 401, prod log jen ručně z okna Servis.

---

## 🏁 Posledních 5 dokončených PR
| Issue / PR | Název úkolu | Výsledek |
| :--- | :--- | :--- |
| Ticket #15 / [#171](https://github.com/luxat26/MCAdmin/issues/171) / [PR #180](https://github.com/luxat26/MCAdmin/pull/180) | **Upravitelné schéma lektorského portálu: server, migrace 016, veřejné + admin API, validace submit/session** | ✅ Merged |
| Ticket #14 / [#170](https://github.com/luxat26/MCAdmin/issues/170) / [PR #178](https://github.com/luxat26/MCAdmin/pull/178) | **Form Studio jen editor: bez Náhledu / Podle ID, Databáze → `/databases`, sjednocená horní lišta a CSS pod `.studio-page`** | ✅ Merged |
| Ticket #16 / [#169](https://github.com/luxat26/MCAdmin/issues/169) / [PR #177](https://github.com/luxat26/MCAdmin/pull/177) | **Odebrán průvodce Migrace hodnot z Číselníků (UI + `/migration*`), kaskáda a Time-Travel zachovány** | ✅ Merged |
| Ticket #13 / [PR #176](https://github.com/luxat26/MCAdmin/pull/176) | **Řazení v okně Číselníky kliknutím na hlavičku (česky, čísla, ano/ne, odkazy podle jmen, per tabulka)** | ✅ Merged |
| [#167](https://github.com/luxat26/MCAdmin/issues/167) / [PR #168](https://github.com/luxat26/MCAdmin/pull/168) | **Čistá plocha `/`, `/studio` a samostatné modulové routy (`/admin`, `/databases`, `/catalogs`, `/nfc-kiosk`, `/service`)** | ✅ Merged |
