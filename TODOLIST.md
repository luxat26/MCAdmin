# 📋 MCAdmin – Přehled vývoje a GitHub Issues (`TODOLIST.md`)

Tento soubor slouží jako lidsky čitelné zrcadlo stavu projektu, otevřených i dokončených **GitHub Issues** a **Pull Requestů** v repozitáři [`luxat26/MCAdmin`](https://github.com/luxat26/MCAdmin).
> **Pravidlo pro agenty:** `spec-architect` sem zapisuje nově vytvořená Issues do sekce *Backlog / Rozpracováno* a `qa-agent` při každém PR přesouvá vyřešené Issue do sekce *Dokončeno* včetně odkazu na PR.

---

## ⏳ Aktuálně rozpracováno (In Progress)

*(Žádné otevřené Issue – čeká na další zadání / specifikaci)*

---

## 📋 Připraveno ve frontě (Backlog – Infrastruktura, bezpečnost a modularizace)

1. **[#25](https://github.com/luxat26/MCAdmin/issues/25) – `[ARCH/QA] Izolace testovacího běhu od živé DB a Google Sheets syncu`** (`area:architecture`, `priority:high`, přidělený agent: `backend-agent`)
   * Samostatný testovací runner `scripts/run-tests.js` na portu 3456 s izolovanou SQLite databází `data/test-runner.db` a `DISABLE_SHEETS_SYNC=1`.
2. **[#26](https://github.com/luxat26/MCAdmin/issues/26) – `[SEC/AUTH] Zabezpečení dev-login endpointů proti přístupu přes Cloudflare Tunnel a proxy`** (`area:db-backend`, `priority:high`, přidělený agent: `backend-agent`)
   * Detekce a blokace proxy/tunnel hlaviček (`cf-*`, `x-forwarded-*`, veřejný `Host`) pro dev-login i při `ALLOW_DEV_LOGIN=1`.
3. **[#27](https://github.com/luxat26/MCAdmin/issues/27) – `[SEC/INT] Ochrana CSV exportu proti Formula Injection v src/exporters.js`** (`area:integrations`, `priority:medium`, přidělený agent: `integrations-agent`)
   * Sanitizace nebezpečných prefixů (`=`, `+`, `-`, `@`, `\t`, `\r`) apostrofem `'` s výjimkami pro validní telefonní čísla a záporná čísla.
4. **Další fáze dekompozice `src/db.js` a `src/routes/admin.js`**:
   * Extrakce doménových repozitářů (`registrations.repo.js`, `forms.repo.js`, `users.repo.js`, `accommodation.repo.js`).
   * Extrakce zbývajících admin sub-routerů (`registrations.routes.js`, `forms.routes.js`, `users.routes.js`, `email.routes.js`).
5. **Další fáze dekompozice `public/js/admin.js`**:
   * Rozdělení na okenní ES6 moduly v `public/js/admin/windows/` (`registrations.js`, `stats.js`, `users.js`, `audit.js`, `sync.js`, `email.js`, `accommodation.js`) s využitím centrálního `adminState` (`public/js/admin/core/state.js`).

---

## 🏁 Dokončeno & Zamergováno (Completed)

| Issue / Release | Název úkolu | Pull Request | Výsledek & Testy |
| :--- | :--- | :--- | :--- |
| **Release `v2.3.0`** | **Multi-Agent GitHub Workflow, `AGENTS.md` hierarchie, CI/CD & Guardrails** | [PR #15](https://github.com/luxat26/MCAdmin/pull/15) | ✅ Merged (`155/155` testů OK) |
| [#16](https://github.com/luxat26/MCAdmin/issues/16) | **[ARCH/DB] Verze schématu a systém DB migrací (`src/db/migrations.js`)** | [PR #19](https://github.com/luxat26/MCAdmin/pull/19) | ✅ Merged (`159/159` testů OK, `src/db.js` pod 600 řádky) |
| [#17](https://github.com/luxat26/MCAdmin/issues/17) | **[ARCH/BE] Extrakce middleware oprávnění a modulárních sub-routerů v `src/routes/admin/`** | [PR #20](https://github.com/luxat26/MCAdmin/pull/20) | ✅ Merged (`164/164` testů OK) |
| [#18](https://github.com/luxat26/MCAdmin/issues/18) | **[ARCH/FE] Extrakce Win98 Core API & Toast modulu z `public/js/admin.js`** | [PR #21](https://github.com/luxat26/MCAdmin/pull/21) | ✅ Merged (`178/178` testů OK) |
| **Release `v2.4.0`** | **5 Pilířů proti driftu (`DECISIONS.md`, `CODING_STANDARDS.md`, `CHANGELOG.md`, 4-Layer Guardrails)** | [PR #22](https://github.com/luxat26/MCAdmin/pull/22) | ✅ Merged (`180/180` testů OK) |
| **Release `v2.5.0`** | **Charty rolí (`.agents/charters/`), `ADR-007`/`ADR-008`, limit 3 kol & kontrola chart** | [PR #23](https://github.com/luxat26/MCAdmin/pull/23) | ✅ Merged |
| **Release `v2.5.1`** | **Governance záplata, aliasy pro legacy skills a kontrola driftu symbolů** | [PR #24](https://github.com/luxat26/MCAdmin/pull/24) | ✅ Merged |
