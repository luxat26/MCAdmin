# src/AGENTS.md – Vývojové normy pro Backend, SQLite a Integrace

Tento soubor definuje závazné inženýrské normy pro všechny agenty pracující v `src/` (Orchestrátor, `spec-architect`, `backend-agent`, `integrations-agent`, `qa-agent`, `review-agent`). Před prací si vždy přečti `.agents/charters/README.md`, chartu své role (`.agents/charters/<role>.md`), `.agents/CONTEXT_MAP.md`, `.agents/DECISIONS.md` a `.agents/CODING_STANDARDS.md`.

---

## 1. Striktní 4-vrstvá architektura (ADR-004 – vynucováno `npm.cmd run check`)

Nižší vrstva nesmí nikdy importovat soubor z vyšší vrstvy:
* **Vrstva 0 (Pure Domain & Config)**: `src/config.js`, `src/fields.js`, `src/validate.js`, `src/stats.js` $\rightarrow$ čisté funkce, **žádné importy** z `db`, `sheets`, `auth`, `email` ani `routes`.
* **Vrstva 1 (Data & Persistence)**: `src/db.js`, `src/db/migrations.js`, `src/db/repos/*.repo.js` $\rightarrow$ smí importovat pouze Vrstvu 0. **Zákaz importu** `sheets`, `auth`, `email`, `routes`.
* **Vrstva 2 (Services & Integrations)**: `src/auth.js`, `src/sheets.js`, `src/email.js`, `src/backup.js`, `src/exporters.js` $\rightarrow$ smí importovat Vrstvu 0 a 1. **Zákaz importu** `routes`.
* **Vrstva 3 (HTTP Transport & Server)**: `src/routes/**`, `src/server.js` $\rightarrow$ spojuje HTTP požadavky s Vrstvou 1 a 2. **V modulárních routerech (`src/routes/admin/*.routes.js`) je přímé psaní SQL (`db.prepare`) zakázáno!**

---

## 2. Databáze, Transakce a Invarianty (ADR-001, ADR-002, ADR-006)
1. **Re-entrantní `tx()` (`BEGIN IMMEDIATE`)**: Každý zápis do DB (`INSERT`, `UPDATE`, `DELETE`, migrace) musí běžet uvnitř `tx(() => { ... })`.
2. **Audit & Sync Invariant**:
   * Zápis do `audit_log` a do `deleted_registrations` probíhá vždy uvnitř doménových funkcí v datové vrstvě (Vrstva 1), nikoliv v routerech.
   * Každý router, který mění data účastníků nebo formulářů, musí po úspěšném `tx()` zavolat `requestSync()` z `src/sheets.js`.
3. **Verzované migrace (`src/db/migrations.js`)**:
   * Žádné ad-hoc `ALTER TABLE` mimo `MIGRATIONS` pole v `src/db/migrations.js`.

---

## 3. Jednotný API Kontrakt, Konvence a Bezpečnost (ADR-003, `.agents/CODING_STANDARDS.md`)
* **Jazyk a vstupy**: Kód 100% anglicky (`camelCase`), u funkcí se 3+ parametry povinně Options Object (`{ page = 1, ... } = {}`), povinný JSDoc u exportů.
* **Mutující úspěšná odpověď**: `res.json({ ok: true, ...data })`.
* **Chybová odpověď**: Odpovídající HTTP status (`400`, `401`, `403`, `404`, `409`) a JSON `{ error: "Česká zpráva pro uživatele", errors?: { pole: "detail" } }`.
* **Povinný řetězec ochrany**:
  1. CSRF hlavička `X-Requested-With: fetch` u všech `POST`, `PUT`, `PATCH`, `DELETE`.
  2. `requireAuth` a `requirePermission('can_...')` (nebo `requireSuperadmin`) z `src/routes/admin/middleware.js`.
  3. Sloupcová filtrace podle `req.perms.columns` pro každého uživatele s rolí `admin` (nepovolený sloupec nesmí opustit server v seznamu, detailu, exportu ani statistikách).

---

## 4. Golden Paths (Přesné postupy pro běžné úkoly)

### A) Jak přidat nové pole účastníka
1. Přidej definici pole do `FIELDS` v `src/fields.js` (Single Source of Truth).
2. Pokud vyžaduje speciální normalizaci/validaci, doplň pravidlo do `normalizeValue()` v `src/validate.js`.
3. `syncRegistrationColumns` v `src/db/migrations.js` automaticky vytvoří sloupec v SQLite a `src/sheets.js` jej zahrne do synchronizace.

### B) Jak přidat změnu DB schématu
1. Přidej novou položku `{ id: 2, name: '002_...', up(db) { ... } }` do `MIGRATIONS` v `src/db/migrations.js`.
2. Dopiš test idempotence migrace do `test/db.test.js`.

### C) Jak přidat nový Admin API endpoint
1. Přidej doménovou/repozitářovou funkci do Vrstvy 1 (`src/db.js` nebo `src/db/repos/*.repo.js`) obalenou v `tx()`.
2. Přidej route handler do příslušného `src/routes/admin/*.routes.js` s `requirePermission('can_...')`.
3. Dopiš test v `test/*.test.js` pokrývající `200 OK` (superadmin) i `403 Forbidden` (admin bez oprávnění) s úklidem dat v `try ... finally`.
