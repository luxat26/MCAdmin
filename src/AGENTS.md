# src/AGENTS.md – Pravidla pro Backend, SQLite a Integrace

Tento soubor definuje závazná pravidla pro agenty pracující v adresáři `src/` (`backend-agent`, `integrations-agent`, `qa-agent`).

## 1. Databáze a transakce (`node:sqlite`)
1. **Re-entrantní `tx()` helper**: Všechny zápisy (`INSERT`, `UPDATE`, `DELETE`) musí probíhat výhradně uvnitř `tx(() => { ... })` z `src/db.js` (nebo `src/db/connection.js`). Nikdy nepoužívej přímé `db.exec('BEGIN')`.
2. **Auditování a Time-Travel**:
   * Každé vytvoření, úprava buňky nebo smazání účastníka musí zapsat záznam do `audit_log`.
   * Při smazání účastníka musí být do `old_value` uložen kompletní JSON snapshot řádku a ID zaznamenáno do `deleted_registrations`.
   * Při obnově (`revertAuditAction` / `rollbackAuditTo`) se musí účastník obnovit se **stejným `id`, `seq_id` a `form_id`** a odstranit z `deleted_registrations`.

## 2. Bezpečnost a granulární oprávnění
1. **Striktní sloupcová bezpečnost (`filterAllowedColumns`)**:
   * Pokud přihlášený uživatel není `superadmin`, backend **nikdy nesmí vrátit, exportovat ani zahrnout do statistik** sloupce, které uživatel nemá v `allowed_columns`.
   * Při úpravě buňky (`PATCH` / `PUT`) ověř, že admin má nejen `can_edit`, ale také oprávnění na daný sloupec.
2. **Modulární oprávnění**:
   * Každý mutující nebo citlivý endpoint musí kontrolovat příslušné právo (`can_create`, `can_edit`, `can_delete`, `can_export`, `can_sync`, `can_backups`, `can_audit`, `can_stats`, `can_accommodation`, `can_email`).
3. **CSRF ochrana**:
   * Všechny `POST`, `PUT`, `PATCH`, `DELETE` požadavky na API vyžadují hlavičku `X-Requested-With: fetch`.

## 3. Normalizace a validace
* Veškeré vstupy účastníků musí procházet přes `validateRegistration()` a `normalizeValue()` v `src/validate.js` (telefon `+420 XXX XXX XXX`, Title Case jmen, malá písmena u e-mailů, PSČ `XXX XX`).

## 4. Modularita v `src/`
* Žádný nově vytvořený modul v `src/` nesmí překročit **600 řádků** (kontrolováno automaticky přes `npm.cmd run check`).
* Rozděluj logiku na doménové repozitáře (`src/db/repos/*.repo.js`) a dílčí Express routery (`src/routes/admin/*.routes.js`).
