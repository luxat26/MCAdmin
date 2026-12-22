# 📐 MCAdmin – Exaktní Kódovací Normy, Konvence & Handover Guide (`.agents/CODING_STANDARDS.md`)

Tento dokument je závazným technickým standardem pro **všechny AI agenty (Orchestrátor, Spec, Dev, QA, Review) i lidské vývojáře** pracující na projektu `MCAdmin`. Jeho cílem je zajistit, aby kód psaný dnes, za měsíc i za rok (nebo po předání projektu jinému člověku) vypadal, jako by jej psal jeden jediný pečlivý autor.

---

## 1. Jazyková norma (Language Standard)

| Oblast | Povinný jazyk | Příklad (✅ Správně) | Příklad (❌ Špatně) |
| :--- | :--- | :--- | :--- |
| **Názvy proměnných, funkcí, parametrů, tříd** | **100% Angličtina** | `const selectedRoomId = ...`, `function saveTemplate()` | `const vybranyPokoj = ...`, `function ulozSablonu()` |
| **Názvy souborů a složek** | **100% Angličtina (`kebab-case`)** | `audit.repo.js`, `window-manager.js` | `ubytovani_okno.js`, `spravaUzivatelu.js` |
| **Názvy DB tabulek a sloupců (`FIELDS`)** | **100% Angličtina (`snake_case`)** | `first_name`, `stay_dates`, `payment_status` | `jmeno_ucastnika`, `stavPlatby` |
| **Klíče v JSON API požadavcích a odpovědích** | **100% Angličtina (`camelCase` / DB `snake_case`)** | `{ ok: true, deletedId: 5, totalCount: 10 }` | `{ uspech: true, smazaneId: 5 }` |
| **Git větve a commit prefixy** | **100% Angličtina** | `feat/issue-25-email-queue`, `feat(#25): add queue` | `feat/nova-fronta-emailu` |
| **UI texty, toast notifikace, chybové hlášky pro uživatele** | **Čeština (s plnou UTF-8 diakritikou)** | `{ error: 'Nemáte oprávnění k úpravě záznamu.' }` | `{ error: 'Permission denied' }` nebo bez diakritiky |
| **Popisy testů (`describe` / `it` / `t.test`)** | **Čeština nebo Angličtina (srozumitelná věta)** | `it('POST /api/admin/audit/:id/revert bez přihlášení vrátí 401')` | `it('test1')` |

---

## 2. Konvence pojmenování (Naming Conventions)

1. **Proměnné a funkce (`camelCase`)**:
   * Proměnné obsahující kolekci musí být v **množném čísle** (`users`, `allowedColumns`, `registrationRows`) nebo mít příponu `List` / `Map` / `Set` (`selectedRegistrationIds`).
   * Booleovské proměnné a sloupce oprávnění musí vždy začínat prefixem **`is*`, `has*`, `can*`, `allow*`, `should*` nebo `disable*`** (`isAdminMinimized`, `canEdit`, `canAudit`, `allowDevLogin`, `disableSheetsSync`).
2. **Konstanty (`UPPER_SNAKE_CASE`)**:
   * Statické konfigurační limity a seznamy na úrovni modulu piš velkými písmeny (`MAX_NEW_MODULE_LINES`, `COLUMN_PRESETS`, `FIELDS`, `MIGRATIONS`).
3. **Názvy souborů podle vrstvy**:
   * **Vrstva 1 (DB Repozitáře)**: `src/db/repos/<domain>.repo.js` (např. `audit.repo.js`, `registrations.repo.js`).
   * **Vrstva 3 (Admin Routery)**: `src/routes/admin/<domain>.routes.js` (např. `system.routes.js`, `users.routes.js`).
   * **Frontend Core**: `public/js/admin/core/<module>.js` (`api.js`, `toast.js`, `state.js`, `window-manager.js`).
   * **Frontend Okna**: `public/js/admin/windows/<window-name>.js` (`registrations.js`, `accommodation.js`, `stats.js`).
   * **Testy**: `test/<feature-or-module>.test.js`.

---

## 3. Slovník sloves pro funkce (Standardized Verb Vocabulary)

Aby v projektu nevznikalo 5 různých názvů pro tutéž operaci (`get*`, `fetch*`, `retrieve*`, `load*`, `read*`), platí striktní slovník podle vrstvy:

### A) Vrstva 0 – Pure Domain (`src/validate.js`, `src/stats.js`)
* `normalize*(val)` $\rightarrow$ převede vstup na kanonický tvar (`normalizePhone`, `normalizeValue`).
* `validate*(record)` $\rightarrow$ zkontroluje platnost a vrátí `{ valid, data, errors }`.
* `compute*(rows)` / `calculate*(val)` $\rightarrow$ čistý výpočet bez vedlejších efektů (`computeStats`, `calculateAge`).

### B) Vrstva 1 – Data & SQLite Repozitáře (`src/db.js`, `src/db/repos/*.repo.js`)
* `find*ById(id)` / `find*BySlug(slug)` $\rightarrow$ vrátí **1 objekt** záznamu nebo `null` / `undefined`.
* `list*(filters)` $\rightarrow$ vrátí **pole záznamů** `[...]`.
* `query*({ page, pageSize, ... })` $\rightarrow$ vrátí **stránkovaný objekt** `{ total, page, pages, rows }`.
* `insert*(data, options)` / `create*(data)` $\rightarrow$ vloží nový záznam uvnitř `tx()` a vrátí vytvořené ID nebo záznam.
* `update*(id, patch, options)` $\rightarrow$ upraví záznam uvnitř `tx()`.
* `delete*(id, options)` / `clear*()` $\rightarrow$ smaže záznam(y) uvnitř `tx()`.
* **Přechodové pravidlo pro starší názvy v `src/db.js`:** Při vyčleňování doménového repozitáře do `src/db/repos/*.repo.js` použij v novém souboru kanonické sloveso (`findFormById`, `listForms`, `listRegistrations`), a v `src/db.js` vystav zpětně kompatibilní re-export alias pod starým názvem (`export { findFormById as getForm, listForms as allForms }`), dokud nejsou všichni volající migrováni.

### C) Frontend – Win98 Okna (`public/js/admin/windows/*.js`)
* `load*()` $\rightarrow$ asynchronně stáhne data ze serveru přes `apiFetch()`, uloží je do `adminState` a zavolá `render*()`.
* `render*()` $\rightarrow$ synchronně překreslí DOM element podle `adminState` (s povinným `escapeHtml()`).
* `open*Modal()` / `close*Modal()` $\rightarrow$ otevře nebo zavře modální dialog.
* `submit*(event)` / `save*()` $\rightarrow$ odešle změnu přes `apiFetch()`, zobrazí `showActionToast()` a obnoví data.

---

## 4. Standard pro vstupy a výstupy funkcí (Input / Output Contracts)

### 4.1 Vstupy funkcí (Pravidlo „Max 2 poziční parametry“)
* Funkce s **1 nebo 2 parametry** mohou používat poziční zápis:
  ```js
  export function deleteAuditEntry(id) { ... }
  export function showActionToast(text = 'Uloženo!', type = 'success') { ... }
  ```
* Funkce se **3 a více parametry** musí **vždy přijímat jeden pojmenovaný Options Object s výchozími hodnotami (`= {}`)**:
  ```js
  // ✅ SPRÁVNĚ: čitelné, rozšiřitelné, nezávislé na pořadí argumentů
  export function queryAuditLogs({ page = 1, pageSize = 100, registrationId = null, actor = null } = {}) { ... }

  // ❌ ZAKÁZÁNO: poziční peklo
  export function queryAuditLogs(page, pageSize, registrationId, actor) { ... }
  ```

### 4.2 Výstupy funkcí a chybové stavy
* **V JavaScriptu**: Při chybě vždy vyhazuj instanci `throw new Error('Lidsky čitelná zpráva')` (nikdy nevyhazuj holý string `throw 'chyba'`).
* **V Express HTTP API (`src/routes/`)**:
  * `GET` kolekce: `res.json(rows)` nebo `res.json({ total, page, pages, rows })`.
  * `POST / PATCH / PUT / DELETE` úspěch: **vždy obsahuje `ok: true`**, např. `res.json({ ok: true, id, record })`.
  * Chyba: **vždy příslušný HTTP status kód** (`400` Bad Request, `401` Unauthorized, `403` Forbidden, `404` Not Found, `409` Conflict, `500` Server Error) a JSON `{ error: 'Český popis chyby', errors?: { field: 'Detail' } }`.

---

## 5. Standard pro HTML DOM `id` a CSS (`public/*.html`, `public/css/*.css`)

1. **100% unikátnost `id="..."` v každém HTML souboru**:
   * Žádné dva elementy v `public/admin.html`, `public/index.html` ani `public/participant.html` nesmí mít stejné `id` (kontrolováno automaticky skriptem `npm run check`).
2. **Povinné doménové prefixy pro nová `id` v `public/admin.html`**:
   * `reg*` – Správa registrací a tabulka účastníků (`regTableBody`, `regSearchInput`)
   * `acc*` – Ubytování a pokoje (`accHouseSelect`, `accRoomsCanvas`)
   * `mail*` – E-mailový klient a šablony (`mailTemplateSelect`, `mailPreviewBox`)
   * `stat*` – Statistiky (`statTotalCount`, `statChartBox`)
   * `usr*` – Správa uživatelů a oprávnění (`usrTableBody`, `usrPermModal`)
   * `aud*` – Audit log a Time-Travel (`audTableBody`, `audFilterActor`)
   * `sync*` – Google Sheets synchronizace (`syncStatusText`, `syncIssuesTable`)
   * `mgr*` / `form*` – Správa databází a formulářů

---

## 6. Standard pro komentáře a JSDoc

1. **Povinný JSDoc u každé exportované funkce**:
   Každá `export function` nebo `export async function` v `src/` a `public/js/admin/` musí mít nad sebou stručný JSDoc s typy parametrů a návratové hodnoty:
   ```js
   /**
    * Deletes a single entry from audit_log inside tx().
    * @param {number} id
    * @returns {boolean} true if a row was deleted
    */
   export function deleteAuditEntry(id) { ... }
   ```
2. **Zákaz zakomentovaného mrtvého kódu**:
   * Nikdy nenechávej v souborech zakomentované staré funkce (`// function oldStuff() { ... }`). Historii drží Git a `audit_log`.
3. **Komentuj *PROČ*, ne *CO***:
   * Nepiš `// Zvýší i o 1` nad `i++`. Piš komentáře tam, kde je netriviální doménové pravidlo (např. `// ADR-002: Odstraníme ID z deleted_registrations, aby jej Google Sheets sync nesmazal`).

---

## 7. Standard pro psaní automatizovaných testů (`test/*.test.js`)

1. **Používej výhradně nativní `node:test` a `node:assert/strict`**.
2. **Garantovaný úklid (`try ... finally`)**:
   * Každý test, který vytvoří dočasný formulář, účastníka nebo šablonu v DB, musí mít mazání v `finally` bloku:
     ```js
     const testFormId = createForm({ title: 'Test', slug: `test-${Date.now()}`, sheetTab: 'Test' });
     try {
       // Act & Assert
     } finally {
       try { deleteForm(testFormId); } catch {}
     }
     ```
3. **Povinné pokrytí bezpečnosti**:
   * Každý nový admin endpoint musí mít test na:
     * `401` (nepřihlášený požadavek) / `403` (chybějící `X-Requested-With: fetch` nebo chybějící oprávnění `can_*`)
     * `200` (platný požadavek s příslušným oprávněním).

---

## 8. 🤝 Handover Runbook (Předání projektu do nového chatu / dalšímu vývojáři)

Projekt používá disciplínu **„Merge → Nový chat“** (`ADR-009`), aby kontext zůstal vždy malý a přesný:

1. **Zorientování v novém chatu za 10 sekund (pouze 2 soubory):**
   * Přečti **`TODOLIST.md`** (`<= 80` ř.) $\rightarrow$ okamžitý `Hot State` (`main`, verze, aktivní fronta, posledních 5 PR).
   * Přečti **`.agents/CONTEXT_MAP.md`** $\rightarrow$ strojově generovaná mapa exportů a `L<řádek>` kotev pro přímé `read_file`.
   * *`DECISIONS.md`, `CODING_STANDARDS.md`, `src/AGENTS.md` a `public/AGENTS.md` čti Just-in-Time až u konkrétní úpravy. `CHANGELOG.md` při běžném startu nečti.*
2. **Spuštění kontrol, vyhledávání a izolovaných testů (dynamický OS port / `TEST_PORT`, `data/test-runner-<pid>.db`):**
   ```sh
   # Windows PowerShell: npm.cmd místo npm
   npm run map                                # Přegeneruje .agents/CONTEXT_MAP.md po změně modulů/řádků
   npm run find -- <dotaz>                    # Rychlé vyhledání definic [DEF] a referencí [REF] (--dir, --exports)
   npm run check                              # Paralelní syntaxe, UTF-8, vrstvy, čerstvost mapy, limity řádků
   npm test -- test/<soubor>.test.js         # Cílený rychlý běh při vývoji (--verbose pro plný výpis)
   npm test                                   # Plná sada před mergem (kompaktní výstup, PID-izolovaná DB)
   ```
   * **Worktree pravidlo:** Port `3000` vlastní výhradně primární `MC` workspace na `main` (worktrees/subagenti jej nesmí spouštět ani restartovat).
3. **Směrování úkolu (Lean Autopilot v3):**
   * **Tier 1 (Fast Track):** 1–3 soubory, UI/CSS tweak, texty nebo jasný bugfix bez DB/Auth rizika $\rightarrow$ hlavní chat na větvi (bez GitHub Issue) $\rightarrow$ PR $\rightarrow$ 1 čerstvý `verify-agent` (`Model: "flash"`).
   * **Tier 2 (Full Pipeline):** nové funkce, DB migrace, Auth/RBAC, multi-file změny $\rightarrow$ GitHub Issue (`spec-architect` jen u více-issue epiků) $\rightarrow$ Dev subagent (`flash` / `inherit`) $\rightarrow$ 1 čerstvý `verify-agent` (`inherit`/`pro` u DB/Auth, jinak `flash`).
4. **Povinný Handover Gate před zavřením chatu:**
   * PR mergnutý, `git checkout main && git pull` (`git status` čistý), `TODOLIST.md` a `.agents/CONTEXT_MAP.md` aktuální, `npm run check` čistý, při změně aplikačního kódu 1× restartován lokální server na portu `3000` (tunnel `task-1463` nedotčen) a ukončeno potvrzením pro otevření nového chatu.
