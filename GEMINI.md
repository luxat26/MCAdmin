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
* **Modulární architektura**:
  * Každý nově vytvořený modul v `src/` nebo `public/js/` musí být jednoúčelový a nesmí překročit **600 řádků** (vynucováno skriptem `npm.cmd run check`).
  * Specifická pravidla pro backend jsou v `src/AGENTS.md`, pravidla pro frontend v `public/AGENTS.md`.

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

## 6. Autonomní Multi-Agentní GitHub Workflow (Plný Autopilot)

Vývoj nových funkcí i architektonických změn probíhá plně autonomní agentní linkou napojenou na GitHub Issues a Pull Requesty (podrobné postupy jsou v `.agents/skills/`):

1. **Spec & Triage Agent (`gh-spec-breakdown`)**:
   * Převezme zadání (Spec) od uživatele a rozbije jej na atomická **GitHub Issues** (`gh issue create`) se štítky `area:db-backend`, `area:win98-ui`, `area:integrations`, `area:architecture` a `status:ready`.
   * Každé Issue obsahuje jasný File Scope, Technickou specifikaci a Acceptance Criteria.
2. **Specializovaní Dev Agenti (`gh-issue-worker`)**:
   * Podle štítku `area:*` si Issue převezme specializovaný subagent (`backend-agent`, `frontend-agent` nebo `integrations-agent`), přepne štítek na `status:in-progress`, vytvoří větev `feat/issue-<id>-<slug>`, zapíše plán do komentáře Issue a naimplementuje změnu.
3. **QA & Test Agent (`gh-qa-review`)**:
   * Ověří implementaci vůči Acceptance Criteria z Issue, dopíše automatizované testy do `test/*.test.js`, spustí `npm.cmd run check` a `npm.cmd test`, zapíše **QA Verification Report** přímo do komentáře GitHub Issue a otevře Pull Request (`Closes #<id>`).
4. **Code Review & Release Agent (`gh-qa-review`)**:
   * V čistém kontextu zkontroluje `gh pr diff` vůči pravidlům v `GEMINI.md`, zapíše **Code Review komentář** do PR, a pokud vše splňuje standardy, provede merge PR (`gh pr merge --merge --delete-branch`), čímž se Issue automaticky uzavře s kompletní auditní stopou pro člověka.

---

## 7. GitHub & Release Workflow (VŽDY DODRŽOVAT)

1. **Nová větev (Branch)**:
   ```powershell
   git checkout -b feat/<nazev-funkce>-vX.Y
   ```
2. **Povýšení verze v `package.json` (při releasu milníku)**:
   * Zvýšit `version` v `package.json` (např. `2.2.0` $\rightarrow$ `2.3.0`).
   * Aktualizovat číslo verze v dialogu „O programu“ v `public/admin.html`.
   * Aktualizovat cache-buster na script tagu (`<script src="/js/admin.js?v=X"></script>`).
3. **Automatizované testy a Guardrails**:
   * Před každým commitem a PR povinně spustit:
     ```powershell
     npm.cmd run check
     npm.cmd test
     ```
   * Všechny testy i statická kontrola musí projít na 100 %.
4. **Commit, Push, PR a Merge přes `gh`**:
   ```powershell
   git add .
   git commit -m "feat(#<issue>): stručný popis změn"
   git push -u origin feat/<vetev>
   & "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr create --title "..." --body "Closes #<issue> ..."
   & "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr merge <pr_number> --merge --delete-branch
   ```
5. **Git Release Tag (po dokončení milníku/verze)**:
   ```powershell
   git checkout main
   git pull origin main
   git tag -a vX.Y.Z -m "Release vX.Y.Z - Popis releasu"
   git push origin vX.Y.Z
   ```

---

## 8. Provozní pravidla pro agenta na tomto prostředí

* **Operační systém**: Windows (PowerShell shell).
* **Nástroje a příkazy**:
  * Vždy používat `npm.cmd` místo `npm` (zabrání chybám `File ... npm.ps1 cannot be loaded because running scripts is disabled`).
  * GitHub CLI je nainstalováno v `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"` a přihlášeno k účtu `luxat26` na repozitáři `luxat26/MCAdmin`.
* **Běžící daemony**:
  * **Cloudflare Tunnel (`task-1463`)**: `npx.cmd --yes cloudflared tunnel --url http://localhost:3000` $\rightarrow$ **NIKDY NEZABÍJET**. Zajišťuje stálou veřejnou URL pro testování na dálku.
  * **Node server**: Běží na portu 3000 (`node src/server.js`). Po úpravách backendu nebo DB schématu restartovat šetrně zabitím staré serverové úlohy a spuštěním nové s `IsDaemon: true`.
