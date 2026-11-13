# 🏛️ MCAdmin – Architecture Decision Records & Invariants (`.agents/DECISIONS.md`)

> **Účel („Chestertonův plot“ proti architektonickému driftu):**
> Tento dokument obsahuje **nezvratná architektonická rozhodnutí (Invarianty)** projektu `MCAdmin`.
> Každý agent (Orchestrátor, Spec Architekt, Dev, QA i Review) si musí být těchto invariantů vědom. **Nikdy žádný z těchto mechanismů „nezjednodušuj“ ani neodstraňuj**, protože na nich stojí integrita dat, bezpečnost a obousměrná synchronizace.

---

## ADR-001: Re-entrantní `tx()` s `BEGIN IMMEDIATE` pro všechny SQLite zápisy
* **Rozhodnutí**: Veškeré mutace v SQLite (`INSERT`, `UPDATE`, `DELETE`, DDL migrace) musí běžet výhradně uvnitř `tx(() => { ... })` v `src/db.js`.
* **Proč**: V aplikaci běží souběžně HTTP server a 15sekundová smyčka Google Sheets synchronizace nad jednou SQLite databází (`WAL` režim). Obyčejný `BEGIN` (deferred) způsobuje při souběžném čtení a následném povýšení zámku na zápis okamžitou chybu `SQLITE_BUSY` deadlock. `BEGIN IMMEDIATE` uzamkne zápis ihned s 5000ms `busy_timeout`.
* **Co se rozbije při porušení**: Náhodné pády registrací účastníků při souběhu s Google Sheets synchronizací.

---

## ADR-002: Time-Travel Audit Log & `deleted_registrations` Tombstones
* **Rozhodnutí**:
  1. Při smazání účastníka (`deleteRegistration`) se do `audit_log.old_value` uloží kompletní JSON snapshot celého řádku a jeho `id` + `form_id` se zapíše do tabulky `deleted_registrations`.
  2. Při vrácení akce (`revertAuditAction` / `rollbackAuditTo`) se smazaný účastník obnoví se **stejným `id`, stejným `seq_id` a stejným `form_id`** a záznam se vymaže z `deleted_registrations`.
* **Proč**: Obousměrný Google Sheets sync porovnává stav DB se stavem tabulky. Pokud by smazané ID nebylo v `deleted_registrations`, sync by si myslel, že řádek v Google Sheets je „nový“ a naimportoval by smazaného člověka zpět jako zombie záznam. Naopak při Time-Travel obnově musí být z `deleted_registrations` odstraněn, jinak by ho další sync v Google Sheets znovu smazal.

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

## ADR-008: Izolovaný QA/Review cyklus a tvrdý limit 3 opravných kol
* **Rozhodnutí**: Každé vývojové, QA i Review kolo běží v čerstvé izolované instanci subagenta (`Model: "inherit"`, běží-li hlavní okno na **Gemini 4 Hydrogen** — doporučeno **Medium** pro běžný vývoj, **High** pro složitou architekturu/bezpečnost; po skončení kroku ihned `kill`). **Pojistka proti Argonu:** pokud hlavní okno běží na **Argonu** (nebo jiném ne-Hydrogen modelu), nesmí Orchestrátor spouštět subagenty s `"inherit"` bez výslovného souhlasu — použije `Model: "flash"` nebo se uživatele zeptá. Vývojář má na jedno Issue nejvýše **3 opravná kola** po zamítnutí z QA nebo Review (`verdict=qa-reject` / `verdict=review-reject` počítáno přímo z komentářů Issue). Při 4. zamítnutí (`R = 4`) se Issue označí `status:blocked` a eskaluje uživateli. Chyby prostředí (`qa-env-failure`) se do limitu nepočítají.
* **Proč**: Zamezí nekonečnému pálení tokenů při zablokované specifikaci nebo opakující se chybě agenta a včas předá strategické rozhodnutí člověku.
