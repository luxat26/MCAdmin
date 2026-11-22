# src/AGENTS.md – Tahák pro Backend, SQLite & Integrace

> Kód 100% anglicky (`camelCase`), 3+ parametry jako Options Object `= {}`, JSDoc u exportů, normy viz `.agents/DECISIONS.md` & `.agents/CODING_STANDARDS.md`.

## 1. 4-vrstvá architektura (`ADR-004`, kontroluje `npm.cmd run check`)
* **L0 (Pure Domain):** `src/config.js`, `src/fields.js`, `src/validate.js`, `src/stats.js`, `src/domain/**` — bez importů z `db`, `services`, `routes`.
* **L1 (Data):** `src/db.js`, `src/db/migrations.js`, `src/db/repos/*.repo.js` — importuje jen L0. Všechny zápisy v `tx(() => ...)` (`BEGIN IMMEDIATE`, `ADR-001`), parametrizované SQL, audit + `deleted_registrations` (`ADR-002`).
* **L2 (Services):** `src/auth.js`, `src/sheets.js`, `src/email.js`, `src/backup.js`, `src/exporters.js`, `src/services/**` — importuje L0–L1 (nikdy `routes`). Sheets zápisy jen `RAW`, testy respektují `disableSheetsSync` / `simulationMode`.
* **L3 (HTTP):** `src/routes/**`, `src/server.js` — v `src/routes/admin/*.routes.js` je `db.prepare()` zakázáno.

## 2. API kontrakt & Bezpečnost (`ADR-003`)
* Řetězec ochrany: `X-Requested-With: fetch` + `requireAuth` + `requirePermission('can...')` / `requireSuperadmin` + filtrace dle `req.perms.columns` (vč. exportů a statistik).
* Po mutaci registrací/formulářů volej `requestSync()` (`src/sheets.js`).
* Odpověď: úspěch `{ ok: true, ... }`, chyba příslušný status (`400`/`401`/`403`/`404`/`409`) a `{ error: 'Český text', errors?: {} }`.

## 3. Golden Paths
* **Nové pole účastníka:** přidat do `FIELDS` (`src/fields.js` SSOT) + případnou normalizaci do `src/validate.js`; migrace a sync jej převezmou automaticky.
* **DB migrace:** idempotentní položka do `MIGRATIONS` v `src/db/migrations.js` + test idempotence v `test/db.test.js`.
* **Nový admin endpoint:** repo funkce v `tx()` (L1) → handler s `requirePermission()` v `*.routes.js` (L3) → test `200`/`401`/`403` s `try...finally`.
