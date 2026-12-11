# 🏛️ MCAdmin – Architecture Decision Records & Invariants (`.agents/DECISIONS.md`)

> **Účel („Chestertonův plot“ proti architektonickému driftu):**
> Tento dokument obsahuje **nezvratná architektonická rozhodnutí (Invarianty)** projektu `MCAdmin`.
> Každý agent (Orchestrátor, Spec Architekt, Dev, QA i Review) si musí být těchto invariantů vědom. **Nikdy žádný z těchto mechanismů „nezjednodušuj“ ani neodstraňuj**, protože na nich stojí integrita dat, bezpečnost a synchronizace do Google Sheets.

---

## ADR-001: Re-entrantní `tx()` s `BEGIN IMMEDIATE` pro všechny SQLite zápisy
* **Rozhodnutí**: Veškeré mutace v SQLite (`INSERT`, `UPDATE`, `DELETE`, DDL migrace) musí běžet výhradně uvnitř `tx(() => { ... })` v `src/db.js`.
* **Proč**: V aplikaci běží souběžně HTTP server a 15sekundová smyčka Google Sheets synchronizace nad jednou SQLite databází (`WAL` režim). Obyčejný `BEGIN` (deferred) způsobuje při souběžném čtení a následném povýšení zámku na zápis okamžitou chybu `SQLITE_BUSY` deadlock. `BEGIN IMMEDIATE` uzamkne zápis ihned s 5000ms `busy_timeout`.
* **Co se rozbije při porušení**: Náhodné pády registrací účastníků při souběhu s Google Sheets synchronizací.

---

## ADR-002: Time-Travel Audit Log & `deleted_registrations` Tombstones
* **Rozhodnutí**:
  1. Při smazání účastníka (`deleteRegistration`) se do `audit_log.old_value` uloží kompletní JSON snapshot celého řádku a jeho `id` + `form_id` se zapíše do tabulky `deleted_registrations`.
  2. Při vrácení akce (`revertAuditAction` / `rollbackAuditTo`) se smazaný účastník obnoví se **stejným `id`, stejným `seq_id` a stejným `form_id`** a záznam se vymaže z `deleted_registrations`. *Výjimka (#266):* patří-li jeho `seq_id` mezitím jinému záznamu (data z doby před opravou), obnoví se pod novým volným číslem.
  3. Smazané `seq_id` (tombstone `deleted_seq_form_<formId>` v `kv`) se **nikdy znovu nepřidělí** – nové číslo = max(živá čísla, tombstony) + 1 (#266); `seq_id` je součástí variabilního symbolu. UNIQUE index `(form_id, seq_id)` vzniká při startu, jen nad daty bez duplicit.
* **Proč**: Snapshot umožňuje Time-Travel obnovu a tombstony zabraňují opakovanému přidělení čísla. Google Sheets sync (jednosměrný DB → Sheets, `src/sheets.js`) od #266 maže řádek, ke kterému neexistuje živý záznam – zombie řádky smazaných mizí a obnovený účastník se do listu vrátí; tombstony ani interní `id` o mazání v Sheets nerozhodují.

---

## ADR-003: Striktní sloupcová slepota (`req.perms.columns`) na serveru
* **Rozhodnutí**: Omezený administrátor (`role: 'admin'`) smí ze serveru dostat pouze sloupce, které má explicitně povolené v `req.perms.columns` (z `allowed` JSON v `users.columns`, plus technické identifikátory `id`, `seq_id`, `form_id`, `created_at`, `updated_at`).
* **Proč**: Ochrana osobních údajů (GDPR, rodná čísla, zdravotní omezení, finance). Skrytí sloupce pouze v tabulce na frontendu nestačí – nepovolený sloupec **nesmí nikdy opustit backend** ani v seznamu (`/registrations`), ani v detailu (`/registrations/:id`), ani v exportu (`/export`), ani ve statistikách (`/stats`).

---

## ADR-004: Jednosměrná 4-vrstvá architektura (Zákaz kruhových závislostí)
* **Rozhodnutí**: Backend v `src/` je rozdělen do 4 striktních vrstev. Nižší vrstva nesmí nikdy importovat vyšší vrstvu (kontrolováno skriptem `npm.cmd run check`):
  * **Vrstva 0 (Pure Domain & Config)**: `src/config.js`, `src/fields.js`, `src/validate.js`, `src/stats.js` $\rightarrow$ čistá logika, nesmí importovat `db`, `sheets` ani `routes`.
  * **Vrstva 1 (Data & Persistence)**: `src/db.js`, `src/db/**` $\rightarrow$ smí importovat pouze Vrstvu 0. Nesmí importovat `sheets`, `email`, `auth` ani `routes`.
  * **Vrstva 2 (Services & Integrations)**: `src/auth.js`, `src/sheets.js`, `src/email.js`, `src/backup.js`, `src/exporters.js` $\rightarrow$ smí importovat Vrstvy 0 a 1. Nesmí importovat `routes`.
  * **Vrstva 3 (HTTP Transport & Server)**: `src/routes/**`, `src/server.js` $\rightarrow$ spojuje HTTP požadavky s Vrstvou 1 a 2. Nové routery v `src/routes/admin/*.routes.js` nesmí obsahovat přímé SQL (`db.prepare`).

---

## ADR-005: Centrální `adminState` a hybridní ES6 + `window.*` bridge na frontendu
* **Rozhodnutí**:
  1. Veškerý sdílený stav Win98 administrace žije v reaktivním objektu `adminState` v `public/js/admin/core/state.js` (nikdy ne jako rozptýlené `let` proměnné v jednotlivých modulech, protože ES6 importy jsou read-only).
  2. Všechny moduly v `public/js/admin/` jsou čisté ES6 moduly (`export function ...`), které centrální `core/index.js` zároveň vystavuje na `window.*` pro 100% kompatibilitu s inline `onclick="..."` atributy v `public/admin.html` bez nutnosti bundleru (Webpack/Vite).

---

## ADR-006: `src/fields.js` jako Single Source of Truth pro schéma polí a izolace testů
* **Rozhodnutí**:
  1. Každé systémové pole registrace musí být definováno v `src/fields.js` (`FIELDS`), odkud si jej přebírá DB migrace (`syncRegistrationColumns`), validátor (`validate.js`), oprávnění (`auth.js`) i Google Sheets (`sheets.js`).
  2. Konfigurace v `src/config.js` podporuje `DB_PATH` (pro izolovanou testovací DB) a `DISABLE_SHEETS_SYNC=true` (pro deterministické vypnutí Google Sheets API během testů).

---

## ADR-007: Specializace vývojových agentů podle role, ne podle technologie/jazyka
* **Rozhodnutí**: Backend (SQLite + Express + Auth, celkem ~5 400 řádků v jednom jazyce JS/Node.js) spravuje jediný [`backend-agent`](charters/backend-agent.md) s jasnými podsekcemi DB / API / Auth. Samostatně jsou oddělené jen integrace ([`integrations-agent`](charters/integrations-agent.md)) a frontend ([`frontend-agent`](charters/frontend-agent.md)), který má uvnitř rozdělení na Win98 Admin a Veřejný formulář.
* **Proč**: Většina backendových funkcí vyžaduje ruku v ruce repozitář + endpoint + oprávnění. Dělit je na dva samostatné agenty by zdvojnásobilo předávání přes čistý kontext (hlavní zdroj chyb na rozhraní) i spotřebu QA/Review kol. Případné další dělení se provede až podle reálných dat o chybovosti v Review.

---

## ADR-008: Adaptivní 2-úrovňový Lean Autopilot, sloučený `verify-agent` a limit 3 opravných kol
* **Rozhodnutí**:
  1. Vývoj běží ve 2 adaptivních úrovních: **Tier 1 (Fast Track)** pro malé/jasné úpravy (1–3 soubory bez DB migrací a Auth/RBAC) řeší hlavní chat na větvi + 1 čerstvý `verify-agent` (`Model: "flash"`), bez zakládání GitHub Issue. **Tier 2 (Full Pipeline)** pro nové funkce, DB, Auth/RBAC a multi-file změny používá GitHub Issue (`spec-architect` jen u více-issue epiků; 1 jasné Issue založí Orchestrátor), vývojáře a 1 čerstvého `verify-agent`.
  2. QA a Code Review jsou sloučeny do jediné izolované role [`verify-agent`](charters/verify-agent.md) (**nikdy nemění produkční kód v `src/` ani `public/**`**), která v 1 čistém průchodu ověří diff, normy i testy, aktualizuje mapu/todolist a mergne schválený PR.
  3. **Tier-based modely a Lazy Bootstrap:** v novém chatu se registrují přes `define_subagent` pouze potřebné role; rutinní Dev a Tier 1 `verify-agent` běží na `flash`, DB/Auth/Arch `verify-agent` a složitý Dev na `inherit`/`pro` (s pojistkou proti Argonu: při aktivním Argonu nikdy nepoužít `inherit` bez souhlasu uživatele). Subagenti dostávají cílený **Surgical Task Packet** (`file:line`, AC, 2–3 relevantní ADR) a po kroku se ihned ukončí (`kill`).
  4. Na jedno Issue platí tvrdý limit **3 opravných kol** (`verdict=verify-reject` v komentářích Issue). Při `R = 4` se Issue označí `status:blocked` a eskaluje uživateli (`verify-env-failure` se nepočítá).
* **Proč**: Odstraňuje duplicitní studené starty QA + Review, zamezuje pálení drahých modelů na triviálních úpravách a zastaví zablokované opravy včas.

---

## ADR-009: Hot Handover (`TODOLIST.md <= 80` ř.) & Strojová GPS mapa (`CONTEXT_MAP.md`)
* **Rozhodnutí**:
  1. Po každém úspěšném mergi přechází uživatel do nového chatu. `TODOLIST.md` funguje jako jediný kompaktní **Hot Handover** (`<= 80` ř., hlídáno `check-codebase.js`), obsahující aktuální stav (`Hot State`), otevřenou frontu a posledních 5 PR. `CHANGELOG.md` je studený archiv (nečte se při startu).
  2. `.agents/CONTEXT_MAP.md` se generuje strojově příkazem `npm.cmd run map` (`scripts/gen-context-map.js`) včetně `file:line` kotev uvnitř monolitů a jeho aktuálnost vynucuje `npm.cmd run check`.
  3. Každý úkol končí **Handover Gate**: čistý `main` po pullu, aktuální mapa i `TODOLIST.md`, jednorázový restart lokálního portu `3000` (jen při změně aplikačního kódu; nikdy nezabíjet tunnel `task-1463`) a závěrečné potvrzení připravenosti pro nový chat.
* **Proč**: Nový chat okamžitě ví, kde přesně v kódu zasáhnout a jaký je stav `main`, bez čtení desítek KB zastaralých popisů a historie.

---

## ADR-010: Přestavba tabulek s `PRAGMA foreign_keys = OFF` (`txForeignKeysOff`)
* **Rozhodnutí**:
  1. Migrace vyžadující `PRAGMA foreign_keys = OFF` používají výhradně helper `txForeignKeysOff(fn, targetDb)` přímo v `src/db.js` (nikoliv `BEGIN` mimo `src/db.js`) a v registru `MIGRATIONS` nesou příznak `foreignKeysOff: true`.
  2. `txForeignKeysOff` nesmí být volán uvnitř běžné transakce (`txDepth > 0`), před `COMMIT` povinně spouští `PRAGMA foreign_key_check` a ve `finally` vždy vrací `PRAGMA foreign_keys = ON`.
  3. Pořadí přestavby tabulky v SQLite 3.26+: vždy `CREATE TABLE <t>_new` $\rightarrow$ `INSERT` $\rightarrow$ `DROP TABLE <t>` $\rightarrow$ `ALTER TABLE <t>_new RENAME TO <t>` $\rightarrow$ obnovit indexy. Výslovně se zakazuje `ALTER TABLE <t> RENAME TO <t>_old`.
* **Proč**: SQLite 3.26+ při `ALTER TABLE <t> RENAME TO <t>_old` přepisuje cizí klíče v dětských tabulkách na `<t>_old` i při `foreign_keys = OFF`, a `DROP TABLE <t>` při `foreign_keys = ON` by přes `ON DELETE CASCADE` smazal dětská data. `txForeignKeysOff` zachovává `BEGIN IMMEDIATE`, `txDepth` (`ADR-001`) a hlídání referenční integrity.
