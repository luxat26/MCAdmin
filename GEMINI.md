# GEMINI.md – MCAdmin Project Guidelines, Architecture & Agent Norms

Tento dokument slouží jako závazná „Ústava projektu“ pro **Hlavního Orchestrátora i všechny specializované subagenty** vyvíjející **MCAdmin** (`mc-registrace`).

> **Povinný Krok 0 pro každého agenta:** Před jakoukoliv prací si přečti:
> 1. **`.agents/charters/README.md`** + **charta tvé role** (`.agents/charters/<role>.md`)
> 2. **`.agents/CONTEXT_MAP.md`** (okamžitá GPS mapa všech modulů a exportů v projektu)
> 3. **`.agents/DECISIONS.md`** (nezvratné architektonické invarianty `ADR-001` až `ADR-008`)
> 4. **`.agents/CODING_STANDARDS.md`** (exaktní normy pro jazyk kódu, pojmenování, vstupy/výstupy, JSDoc, testy a Handover Runbook)
> 5. **`TODOLIST.md`** a **`CHANGELOG.md`** (aktuální stav rozpracovaných Issues a historická kronika milníků)
> 6. Specifická pravidla vrstvy: **`src/AGENTS.md`** (backend/DB/integrace) nebo **`public/AGENTS.md`** (Win98 frontend).

---

## 1. Přehled projektu a 4-vrstvá architektura (ADR-004)

* **Účel**: Systém pro evidenci a správu registrací účastníků s granulárními právy administrátorů, obousměrnou synchronizací s Google Sheets a retro Windows 98 uživatelským rozhraním.
* **Dual-Interface**:
  1. **Veřejný formulář účastníků** (`/f/:slug` $\rightarrow$ `public/participant.html`): Samostatné moderní rozhraní s retro Win98 estetikou, plně responzivní pro mobily i desktopy.
  2. **Interní prostředí pro vedoucí** (`/` a `/admin` $\rightarrow$ `public/index.html`, `public/admin.html`): Víceokenní desktopové rozhraní Windows 98 přístupné pouze přihlášeným správcům.
* **Technologický stack (Zero-Bloat Policy)**:
  * **Backend**: Node.js 22+ (ES moduly), Express 5, `node:sqlite` (`DatabaseSync`), Google Auth Library, ExcelJS. **Zákaz instalace nových npm balíčků bez explicitního schválení uživatelem.**
  * **Frontend**: Čisté Vanilla JS (ES6+ moduly `<script type="module">`), sémantické HTML5, autentické Windows 98 CSS (`public/css/win98.css`), centrální stavový objekt `adminState` v `public/js/admin/core/state.js`.
  * **Databáze**: SQLite v `data/app.db` (podpora `DB_PATH` pro testovací izolaci, WAL režim, `PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`).
  * **Transakce (ADR-001)**: Všechny zápisy provádět výhradně přes re-entrantní helper `tx()` v `src/db.js`, který povinně používá `BEGIN IMMEDIATE` pro zamezení SQLite lock deadlockům.
* **Striktní 4-vrstvá hierarchie v `src/` (kontrolováno `npm.cmd run check`)**:
  * **Vrstva 0 (Pure Domain)**: `src/config.js`, `src/fields.js`, `src/validate.js`, `src/stats.js` (nesmí importovat `db`, `sheets`, `auth`, `email`, `routes`).
  * **Vrstva 1 (Data & Migrations)**: `src/db.js`, `src/db/migrations.js`, `src/db/repos/*.repo.js` (smí importovat pouze Vrstvu 0).
  * **Vrstva 2 (Services & Integrations)**: `src/auth.js`, `src/sheets.js`, `src/email.js`, `src/backup.js`, `src/exporters.js` (smí importovat Vrstvu 0 a 1).
  * **Vrstva 3 (HTTP Transport)**: `src/routes/**`, `src/server.js` (v modulárních routerech `src/routes/admin/*.routes.js` je přímé `db.prepare` zakázáno).
* **Limit velikosti modulů a kódovací normy (`.agents/CODING_STANDARDS.md`)**:
  * Každý modul v `src/` nebo `public/js/` musí být jednoúčelový a nesmí překročit **600 řádků** (vynucováno skriptem `npm.cmd run check`).
  * **Jazyk kódu**: 100% angličtina (`camelCase` proměnné/funkce, `kebab-case` soubory, `snake_case` DB sloupce); **Jazyk UI a chybových hlášek pro uživatele**: čeština s plnou UTF-8 diakritikou.

---

## 2. Filozofie UI a UX (Windows 98 Retro)

1. **Autentický retro vizuál**:
   * Používat výhradně třídy `.win-window`, `.win-titlebar`, `.win-btn`, `.win-input`, `.win-select`, `.win-fieldset`, `.win-legend`, `.win-tabs`, `.win-table`.
   * Barvy: Windows 98 Teal `#008080`, Navy `#000080`, Classic Gray `#c0c0c0` / `#dfdfdf`.
2. **Jedno okno = jedna funkce**:
   * Nemíchat nesouvisející tlačítka a akce do jiných oken.
   * Všechna okna mají standardní ovládací prvky (minimalizovat, maximalizovat, zavřít křížkem).
3. **Okamžitá akce bez zdržujících dialogů**:
   * **Žádná blokující vyskakovací okna typu `confirm()`** při běžném mazání řádku nebo úpravě buňky v tabulce.
   * Smazání proběhne ihned (1 kliknutím), doprovázené neblokující notifikací `showActionToast()`.

---

## 3. Bezpečnost a granulární oprávnění (ADR-003)

* **Role uživatelů**:
  * `superadmin`: Má neomezený přístup ke všem sloupcům, akcím i modulům.
  * `admin`: Má přístup pouze k modulům a sloupcům, které mu superadmin explicitně přiřadí (`can_create`, `can_edit`, `can_delete`, `can_export`, `can_sync`, `can_backups`, `can_audit`, `can_stats`, `can_email`).
* **Striktní sloupcová bezpečnost (`req.perms.columns`)**:
  * Pokud administrátor nemá přidělen konkrétní sloupec, tento údaj se mu **nikdy neposílá z backendu**, nezobrazuje se v tabulce, neexportuje se a nezahrnuje se do jeho statistických přehledů.
* **Ochrana proti CSRF a XSS**:
  * Všechny mutující požadavky (`POST`, `PUT`, `PATCH`, `DELETE`) vyžadují hlavičku `X-Requested-With: fetch` (na frontendu vždy volat `apiFetch()` z `public/js/admin/core/api.js`).
  * Všechna data vkládaná do `innerHTML` musí být ošetřena přes `escapeHtml()`.

---

## 4. Normalizace, Validace a Single Source of Truth (`src/fields.js`)

* Jediným zdrojem pravdy pro systémová pole registrace je `FIELDS` v `src/fields.js` (ADR-006).
* Každý záznam musí před uložením projít validátorem `validateRegistration()` a `normalizeValue()` v `src/validate.js`:
  * **Telefonní čísla**: `+XXX XXXXXXXXX` (pro ČR `+420 XXX XXX XXX`).
  * **Jména a příjmení**: Title Case (`capitalizeTitle`), ošetřena diakritika.
  * **E-maily**: Malými písmeny, oříznuté bílé znaky.
  * **PSČ**: Formát `XXX XX`.
  * **Datumy**: Podpora `RRRR-MM-DD` i `D.M.RRRR`, validace existence dne v měsíci.

---

## 5. Audit log, Time-Travel a Obousměrný Sync (ADR-002)

* **Audit log (`audit_log`)**: Každé vytvoření, úprava buňky i smazání se povinně audituje přímo uvnitř datové vrstvy. Při smazání účastníka se do `old_value` ukládá kompletní JSON snapshot a ID se zapisuje do `deleted_registrations`.
* **Návrat v čase (Time-Travel)**: `revertAuditAction(id)` a `rollbackAuditTo(targetId)` obnoví smazaného účastníka se **stejným `id`, `seq_id` a `form_id`** a vymažou ID z `deleted_registrations`.

---

## 6. Autonomní Multi-Agentní GitHub Workflow (Plný Autopilot)

Vývoj probíhá podle chart rolí v **`.agents/charters/`** (`README.md` + charta konkrétní role) a workflow skills v `.agents/skills/`:
1. **Modelová politika**: Hlavní Orchestrátor běží v hlavním okně (doporučeno **Gemini 4 Hydrogen Medium** pro běžné sprinty, **High** pro složitou architekturu/bezpečnost); všichni subagenti (`spec-architect`, `backend-agent`, `frontend-agent`, `integrations-agent`, `qa-agent`, `review-agent`) se vytváří ze šablony v `.agents/charters/README.md` §3 a spouštějí s **`Model: "inherit"`** tehdy, běží-li hlavní okno na **Hydrogenu**. **Pojistka proti Argonu:** pokud uživatel v hlavním okně přepne na **Argon** (nebo jiný ne-Hydrogen model), Orchestrátor **nesmí** subagenty volat s `"inherit"` bez výslovného souhlasu uživatele — automaticky je shodí na **`Model: "flash"`** (nebo se předem zeptá).
2. **100% izolace kontextu, striktní QA/Review & úklid**: U přehledných úkolů lze vývoj provést napřímo na feature větvi, ale **nezávislé testování (`qa-agent`, vč. kontroly integrity s normami `ADR-001`–`004` a `CODING_STANDARDS.md` před otevřením PR) a Code Review + PR (`review-agent`) jsou povinné vždy bez výjimky**. Každý krok (`Dev` $\rightarrow$ `QA` $\rightarrow$ `Review`) spouští **čerstvou instanci** subagenta (`invoke_subagent`) a po dokončení jej ihned ukončí (`manage_subagents` $\rightarrow$ `kill`).
3. **Vratná smyčka s limitem 3 opravných kol (ADR-008)**: Počet zamítnutí (`verdict=qa-reject` / `review-reject`) se čte z komentářů Issue. Po 3 opravných kolech (`R = 4`) se Issue označí `status:blocked` a eskaluje uživateli.
4. **Testovací server (§10 README)**: Před každým krokem QA a Review Orchestrátor restartuje lokální Node server na portu `3000`, aby testy ověřovaly aktuální kód větve.
5. **Živá dokumentace**: Každé nové/uzavřené Issue se propisuje do `TODOLIST.md`, `.agents/CONTEXT_MAP.md` a milníky do `CHANGELOG.md`.

---

## 7. GitHub & Release Workflow (VŽDY DODRŽOVAT)

1. **Nová větev**: `git checkout -b feat/issue-<id>-<slug>` (nebo `feat/<funkce>-vX.Y`).
2. **Povýšení verze (při releasu milníku)**: Zvýšit `version` v `package.json`, aktualizovat `Verze X.Y.Z` v dialogu „O programu“ v `public/admin.html`, při změně klientského JS zvednout cache-buster `?v=X` a zapsat milník do `CHANGELOG.md`. Tagy jsou **neměnné** (`git tag -f` zakázáno).
3. **Automatizované Fitness Functions a Testy**:
   ```powershell
   npm.cmd run check
   npm.cmd test
   ```
   Oba příkazy musí skončit s `0` chybami (100% pass rate).
4. **Commit, Push, PR a Merge přes `gh`**:
   ```powershell
   git add -A
   git reset -- scratch/
   git commit -m "feat(#<issue>): <english imperative summary>"
   git push -u origin <vetev>
   & "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr create --title "..." --body-file scratch/pr_body.md
   & "$env:LOCALAPPDATA\Programs\gh\gh.exe" pr merge <pr_number> --merge --delete-branch
   ```

---

## 8. Provozní pravidla na tomto prostředí

* **Operační systém**: Windows (PowerShell shell). Všechny soubory ukládat výhradně v **UTF-8** (přítomnost `\uFFFD` shodí `npm.cmd run check`).
* **Nástroje**: Vždy používat `npm.cmd` místo `npm` a `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"` pro GitHub CLI (`luxat26/MCAdmin`).
* **Běžící daemony**:
  * **Cloudflare Tunnel (`task-1463`)**: **NIKDY NEZABÍJET**.
  * **Node server**: Běží na portu 3000 (`node src/server.js`).
