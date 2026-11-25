# GEMINI.md – MCAdmin Bootloader (Lean Autopilot v3)

> **Krok 0 (2-souborový start nového chatu):**
> 1. Přečti **`TODOLIST.md`** (`<= 80` ř. – Hot State, aktivní fronta, posledních 5 PR).
> 2. Přečti **`.agents/CONTEXT_MAP.md`** (strojová GPS mapa s `file:line` kotvami).
> * **Just-in-Time čtení:** `.agents/DECISIONS.md` (`ADR-001`–`ADR-009`), `.agents/CODING_STANDARDS.md`, `src/AGENTS.md` a `public/AGENTS.md` čti až když danou oblast upravuješ.
> * **`CHANGELOG.md` je studený archiv** — při běžném startu se nečte (aktualizuje se jen při releasu verze).

---

## 1. Tvrdé invarianty projektu (Tahák)
* **Stack (Zero-Bloat):** Node.js 22+ ESM, Express 5, `node:sqlite` (`WAL`), čisté Vanilla JS ES6+ bez bundleru, Win98 `.win-*` styly (žádné nové npm balíčky bez souhlasu uživatele).
* **Architektura (`ADR-004`, `ADR-006`):** 4 vrstvy v `src/` (`L0 domain -> L1 db -> L2 services -> L3 routes`), max **600 řádků** na modul, bez `db.prepare()` v `src/routes/admin/*.routes.js`. `src/fields.js` je SSOT pro schéma polí.
* **Datová integrita (`ADR-001`, `ADR-002`):** Každý DB zápis běží v `tx()` (`BEGIN IMMEDIATE`). Mazání registrací zapisuje JSON snapshot do `audit_log` a ID do `deleted_registrations`; Time-Travel obnova je maže.
* **Bezpečnost & UI (`ADR-003`, `ADR-005`):** Nepovolený sloupec (`req.perms.columns`) nesmí opustit server. Mutace vyžadují `X-Requested-With: fetch` (`apiFetch()`). HTML šablony používají `escapeHtml()`, sdílený stav `adminState`, žádné blokující `confirm()` při běžné práci v tabulce.
* **Jazyk:** Kód 100 % anglicky (`camelCase` / `kebab-case` / `snake_case`), UI texty a chyby česky v UTF-8 (zákaz `\uFFFD`).

---

## 2. Coding Discipline (Karpathy Guidelines)
> Full rules: `.agents/skills/karpathy-guidelines/SKILL.md`. *Tradeoff:* bias toward caution over speed; use judgment on trivial 1-line fixes.
* **Think Before Coding:** State assumptions, surface ambiguities/tradeoffs, and propose simpler alternatives *before* writing code — never guess silently.
* **Simplicity First:** Minimum code solving the request — no speculative abstractions, unrequested config, or impossible-state handling *(never simplify away `ADR-001`–`009` invariants!)*.
* **Surgical Changes:** Touch only lines traced to the request (especially in monoliths `admin.js`/`form.js`/`sheets.js`); do not reformat adjacent code/comments; remove only orphans YOUR edits created.
* **Goal-Driven Execution:** For bugfixes, write a reproducing failing test first (`npm.cmd test -- test/<file>.test.js`), then fix; for multi-step work, state a short `step → verify` plan.

---

## 3. Lean Autopilot (2 úrovně + Lazy Bootstrap)

| Úroveň | Kdy použít | Průběh | Model subagentů | GitHub ceremonie |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 1: Fast Track** | 1–3 soubory, UI/CSS tweak, texty, jasný bugfix bez DB migrací a Auth/RBAC | Hlavní chat na větvi → **1 čerstvý `verify-agent`** | `flash` | Bez Issue → větev → PR s checklistem → 1 review & merge |
| **Tier 2: Full Pipeline** | Nové funkce, DB migrace, Auth/RBAC, multi-file epiky | Issue *(jen u více-issue epiků přes `spec-architect`; 1 jasné Issue založí Orchestrátor)* → Dev → **1 čerstvý `verify-agent`** | Rutinní Dev: `flash`; DB/Auth/Arch `verify-agent` a složitý Dev: `inherit` / `pro` | Plné Issue (`Closes #ID`), PR, značky & limit 3 kol (`ADR-008`) |

* **Pojistka proti Argonu:** Pokud hlavní chat běží na **Argonu** (nebo ne-Hydrogen modelu), nespouštět subagenty s `"inherit"` bez výslovného souhlasu uživatele (použít `flash`).
* **Lazy Bootstrap & Surgical Task Packet:** Přes `define_subagent` definovat v novém chatu **jen** role potřebné pro daný úkol (podle `.agents/charters/README.md` §3). Do `Prompt` předat přesný cíl, `file:line` kotvy, AC a jen 2–3 relevantní ADR. Ukončené subagenty ihned `kill`.
* **Nezávislé ověření:** `verify-agent` (QA + Review v 1 čistém průchodu) **nikdy neupravuje `src/` ani `public/**`**; při nálezu `blocker`/`major` vrací `verdict=verify-reject`.

---

## 4. Povinný Handover Gate („Merge -> Nový chat“)
Po každém úspěšném mergi před rozloučením s uživatelem:
1. `git checkout main && git pull origin main` (čistý `git status` i `git worktree list`, dočasné worktrees a sloučené větve smazané, `scratch/` mimo Git).
2. `TODOLIST.md` (`<= 80` ř.) a `.agents/CONTEXT_MAP.md` (`npm.cmd run map`) jsou aktuální.
3. **Pravidlo portu `3000` & worktrees:** Port `3000` vlastní **výhradně primární workspace `MC` na `main`** (subagenti/worktrees jej nesmí spouštět ani restartovat). Změnil-li se kód v `src/` nebo `public/`, provést **1× restart portu `3000`** (`node --disable-warning=ExperimentalWarning src/server.js`). Cloudflare Tunnel (`task-1463`) **NIKDY nezabíjet**.
4. Žádní běžící subagenti (`manage_subagents` → `list` prázdný).
5. Závěr zprávy ukončit: **`🟢 Handover hotov – můžeš bezpečně otevřít nový chat`** (+ 1řádkový prompt na další krok, pokud čeká).

---

## 5. Provozní příkazy (Windows PowerShell)
* **Mapa, Hledání, Check, Testy:** `npm.cmd run map` · `npm.cmd run find -- <dotaz>` · `npm.cmd run check` · `npm.cmd test` (cíleně `npm.cmd test -- test/<soubor>.test.js`, `--verbose` pro plný výpis; izolováno na dynamickém OS portu / `TEST_PORT` a `data/test-runner-<pid>.db`).
* **Produkční tickety (Railway):** `npm.cmd run tickets -- dump` (výpis + stažení screenshotů do `scratch/tickets/`) · `npm.cmd run tickets -- update <id> --status in_progress --note "..."`
* **GitHub CLI (`luxat26/MCAdmin`):** `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"` (`git reset -- scratch/` před každým commitem; `git tag -f` zakázáno).
