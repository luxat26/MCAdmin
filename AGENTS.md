# AGENTS.md – MCAdmin Bootloader (Codex / Cursor / Copilot)

Single source of truth pro pravidla a invarianty projektu je [`CLAUDE.md`](CLAUDE.md) (totožný s `GEMINI.md`).

## Krok 0 (Start každého úkolu)
1. Přečti **`CLAUDE.md`** – zejména tvrdé invarianty §1 (`tx()` s `BEGIN IMMEDIATE`, `deleted_registrations`, `req.perms.columns`, 4 vrstvy `< 600` ř., zákaz odesílání skutečných e-mailů bez výslovného souhlasu uživatele, multiplatformní `npm` vs. Windows PowerShell `npm.cmd`) a Karpathy coding discipline §2.
2. Přečti **`TODOLIST.md`** (`<= 80` ř. – Hot State a aktivní fronta) a **`.agents/CONTEXT_MAP.md`** (GPS mapa kódu s `file:line` kotvami).
3. Zjisti aktivní GitHub identitu příkazem `gh api user --jq .login`:
   - **Není-li to `luxat26` (režim přispěvatele):** přečti a dodržuj **[`CONTRIBUTING.md`](CONTRIBUTING.md)** a `CLAUDE.md` §6 (má přednost před §3–§5: větev z `main`, u bugfixů nejdřív padající test, aktualizace `TODOLIST.md`, `npm run map && npm run check && npm test`, PR do `main` a samoschválení + merge přes čerstvého nezávislého `verify-agent` dle `.agents/charters/verify-agent.md` po zelené CI; v běžných PR neměň soubory chráněné v `.github/CODEOWNERS`).
   - **Je-li to `luxat26` (vlastník):** postupuj podle `CLAUDE.md` §3–§5 (Lean Autopilot v3 & Handover Gate).
4. `.agents/DECISIONS.md`, `.agents/CODING_STANDARDS.md`, `src/AGENTS.md` a `public/AGENTS.md` čti Just-in-Time pro upravovanou oblast (`CHANGELOG.md` je studený archiv — při startu nečti).
