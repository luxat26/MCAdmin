# GEMINI.md – MCAdmin Project Guidelines & Workflow

Tento dokument slouží jako závazná příručka architektury, vývojových konvencí, bezpečnostních pravidel a pracovního postupu (workflow) pro vývoj projektu **MCAdmin** (`mc-registrace`).

---

## 1. Přehled projektu a architektura

* **Účel**: Systém pro evidenci a správu registrací účastníků s granulárními právy administrátorů, obousměrnou synchronizací s Google Sheets a retro Windows 98 uživatelským rozhraním.
* **Dual-Interface**:
  1. **Veřejný formulář účastníků** (`/f/:slug` $\rightarrow$ `public/participant.html`): Samostatné moderní rozhraní s retro Win98 estetikou, plně responzivní pro mobily i desktopy.
  2. **Interní prostředí pro vedoucí** (`/` a `/admin` $\rightarrow$ `public/index.html`, `public/admin.html`): Víceokenní desktopové rozhraní Windows 98 přístupné pouze přihlášeným správcům.
* **Technologický stack**:
  * **Backend**: Node.js 22+ (ES moduly), Express 5, `node:sqlite` (`DatabaseSync`), Google Auth Library, ExcelJS.
  * **Frontend**: Čisté Vanilla JS (ES6+), sémantické HTML5, autentické Windows 98 CSS (`public/css/win98.css`). **Žádné těžké frontendové frameworky ani externí bloatware.**
  * **Databáze**: SQLite v `data/app.db` (WAL režim, `PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`).
  * **Transakce**: Všechny zápisy provádět výhradně přes re-entrantní helper `tx()` v `src/db.js`, který povinně používá `BEGIN IMMEDIATE` pro zamezení SQLite lock deadlockům.

---

## 2. Filozofie UI a UX (Windows 98 Retro)

1. **Autentický retro vizuál**:
   * Používat výhradně třídy `.win-window`, `.win-titlebar`, `.win-btn`, `.win-input`, `.win-select`, `.win-fieldset`, `.win-legend`, `.win-tabs`, `.win-table`.
   * Klasické 3D stínování: vystouplé rámečky (tlačítka) vs. zapuštěné rámečky (vstupy, progress bary, tabulky).
   * Barvy: Windows 98 Teal `#008080`, Navy `#000080`, Classic Gray `#c0c0c0` / `#dfdfdf`.
2. **Jedno okno = jedna funkce**:
   * Nemíchat nesouvisející tlačítka a akce do jiných oken. Správa registrací slouží k datům, Databáze ke správě formulářů, Studio k editaci polí.
   * Všechna okna mají standardní ovládací prvky (minimalizovat, maximalizovat, zavřít křížkem).
3. **Okamžitá akce bez zdržujících dialogů**:
   * **Žádná blokující vyskakovací okna typu `confirm()`** při běžném mazání řádku v tabulce.
   * Smazání je okamžité (1 kliknutím), doprovázené decentní toast notifikací v pravém dolním rohu.
   * Bezpečnost je zajištěna možností kdykoliv vrátit akci v čase přes Audit log.

---

## 3. Bezpečnost a granulární oprávnění

* **Role uživatelů**:
  * `superadmin`: Má neomezený přístup ke všem sloupcům, akcím i modulům.
  * `admin`: Má přístup pouze k modulům a sloupcům, které mu superadmin explicitně přiřadí.
* **Modulární práva**:
  * `can_create`: Může vytvářet nové účastníky a formuláře.
  * `can_edit`: Může upravovat buňky a záznamy.
  * `can_delete`: Může mazat řádky.
  * `can_export`: Může stahovat CSV / Excel a exportovat pohledy do Sheets.
  * `can_sync`: Přístup k modulu Google Sheets synchronizace.
  * `can_backups`: Přístup ke správě a stahování SQLite záloh.
  * `can_audit`: Přístup k Audit logu a možnosti vracet změny v čase.
  * `can_stats`: Přístup k modulu Statistika a analýza dat.
* **Striktní sloupcová bezpečnost**:
  * Pokud administrátor nemá přidělen konkrétní sloupec (např. rodné číslo, datum narození, strava), tento údaj se mu **nikdy neposílá z backendu**, nezobrazuje se v tabulce, neexportuje se a nezahrnuje se do jeho statistických přehledů.
* **Ochrana proti CSRF**:
  * Všechny mutující požadavky (`POST`, `PUT`, `PATCH`, `DELETE`) vyžadují hlavičku `X-Requested-With: fetch`.

---

## 4. Normalizace a validace dat

* Každý záznam musí před uložením projít validátorem `validateRegistration()` a `normalizeValue()` v `src/validate.js`:
  * **Telefonní čísla**: Vždy normalizována na mezinárodní formát `+XXX XXXXXXXXX` (pro ČR `+420 XXX XXX XXX`).
  * **Jména a příjmení**: Title Case (`capitalizeTitle`), ošetřena diakritika.
  * **E-maily**: Vždy malými písmeny, oříznuté bílé znaky.
  * **PSČ**: Normalizováno na formát `XXX XX`.
  * **Datumy**: Podpora formátů `RRRR-MM-DD` i `D.M.RRRR`, validace existence dne v měsíci.

---

## 5. Audit log, Time-Travel a Obousměrný Sync

* **Audit log (`audit_log`)**:
  * Každé vytvoření, úprava buňky i smazání se povinně audituje.
  * Při smazání účastníka se do `old_value` ukládá kompletní JSON snapshot celého záznamu.
* **Návrat v čase (Time-Travel)**:
  * `revertAuditAction(id)`: Vrátí jednu konkrétní akci. Obnoví smazaného účastníka se **stejným ID, stejným `seq_id` a stejnou vazbou na formulář**.
  * `rollbackAuditTo(targetId)`: Vrátí v opačném chronologickém pořadí všechny změny od nejnovější až po zvolený bod.
  * Obnovení záznamu automaticky vymaže ID z `deleted_registrations`, takže se účastník znovu korektně propíše i do Google Sheets.

---

## 6. GitHub & Release Workflow (VŽDY DODRŽOVAT)

Každá nová úprava nebo požadavek od zadavatele se vyvíjí profesionálním procesem:

1. **Nová větev (Branch)**:
   ```powershell
   git checkout -b feat/<nazev-funkce>-vX.Y
   ```
2. **Povýšení verze v `package.json`**:
   * Zvýšit `version` v `package.json` (např. `1.1.0` $\rightarrow$ `1.2.0`).
   * Aktualizovat číslo verze v dialogu „O programu“ v `public/admin.html`.
   * Aktualizovat cache-buster na script tagu (`<script src="/js/admin.js?v=X"></script>`).
3. **Automatizované testy**:
   * Pro každou novou funkcionalitu napsat sadu testů do `test/*.test.js` (`node:test` + `node:assert/strict`).
   * Testy spouštět přes `npm.cmd test` (nikdy prosté `npm test` kvůli PowerShell politice).
   * Všechny testy (aktuálně 83+) musí projít na 100 % před jakýmkoliv commitem.
4. **Commit a Push**:
   ```powershell
   git add .
   git commit -m "feat: vX.Y.Z - stručný a jasný popis změn"
   git push -u origin feat/<nazev-funkce>-vX.Y
   ```
5. **Pull Request a Merge přes `gh`**:
   ```powershell
   & "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr create --title "feat: vX.Y.Z - ..." --body "..."
   & "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr merge <pr_number> --merge --delete-branch
   ```
6. **Git Release Tag**:
   ```powershell
   git checkout main
   git pull origin main
   git tag -a vX.Y.Z -m "Release vX.Y.Z - Popis releasu"
   git push origin vX.Y.Z
   ```

---

## 7. Provozní pravidla pro agenta na tomto prostředí

* **Operační systém**: Windows (PowerShell shell).
* **Nástroje a příkazy**:
  * Vždy používat `npm.cmd` místo `npm` (zabrání chybám `File ... npm.ps1 cannot be loaded because running scripts is disabled`).
  * GitHub CLI je nainstalováno v `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"` a přihlášeno k účtu `luxat26` na repozitáři `luxat26/MCAdmin`.
* **Běžící daemony**:
  * **Cloudflare Tunnel (`task-1463`)**: `npx.cmd --yes cloudflared tunnel --url http://localhost:3000` $\rightarrow$ **NIKDY NEZABÍJET**. Zajišťuje stálou veřejnou URL pro testování na dálku.
  * **Node server**: Běží na portu 3000 (`node src/server.js`). Po úpravách backendu nebo DB schématu restartovat šetrně zabitím staré serverové úlohy a spuštěním nové s `IsDaemon: true`.
