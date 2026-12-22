# 🪪 `.agents/charters/` – Charty agentů a předávací protokol (Lean Autopilot v3)

Tento dokument definuje pravidla společná pro všechny role: hierarchii norem, soupisku 6 rolí, Lazy Bootstrap, adaptivní Tier 1 / Tier 2 flow, značky verdiktů a Handover Gate.

---

## 1. Hierarchie norem (co platí při konfliktu)
1. Výslovné rozhodnutí uživatele → 2. `.agents/DECISIONS.md` (`ADR-001`–`010`) → 3. `CLAUDE.md` / `GEMINI.md` (totožné) → 4. `.agents/CODING_STANDARDS.md` → 5. `src/AGENTS.md` / `public/AGENTS.md` → 6. `.agents/charters/<role>.md` → 7. Text Issue / PR.
* Nižší úroveň smí pravidla **zpřísnit, nikdy změkčit**. Pravidlo nikde nezapsané **není pravidlo** (navrhni `NORM_GAP`).
* Behaviorální zásady v `.agents/skills/karpathy-guidelines/SKILL.md` doplňují `CLAUDE.md` / `GEMINI.md`, ale nesmí nikdy oslabit invarianty `ADR-001`–`010`.

---

## 2. Soupiska rolí (6 specializovaných rolí)

| Role | Charta | Model | Smí měnit | Merguje |
| :--- | :--- | :--- | :--- | :--- |
| Orchestrátor | `orchestrator.md` | hlavní okno | Tier 1 kód, governance (`.agents/**`, `*.md`, `scripts/`), release | jen governance |
| Spec architekt | `spec-architect.md` | `flash` / `inherit` | jen `TODOLIST.md` + GitHub Issues (více-issue epiky) | ne |
| Backend vývojář | `backend-agent.md` | `flash` / `inherit` | `src/**` (mimo integrace), `test/**` | ne |
| Frontend vývojář | `frontend-agent.md` | `flash` / `inherit` | `public/**`, `test/**` | ne |
| Integrační vývojář | `integrations-agent.md` | `flash` / `inherit` | `src/sheets*`, `src/email*`, `src/exporters*`, `src/backup*`, `test/**` | ne |
| Verifikátor (QA + Review) | `verify-agent.md` | Tier 1: `flash` · DB/Auth: `inherit`/`pro` | **jen** `test/**`, `TODOLIST.md`, `.agents/CONTEXT_MAP.md`, `CHANGELOG.md` | **ano** |

---

## 3. Lazy Bootstrap, Modely & Surgical Task Packet

* **Lazy Bootstrap:** V novém chatu definuj přes `define_subagent` (`EnableWriteTools: true`, `EnableSubagentTools: false`, `EnableMCPTools: false`) **jen role potřebné pro aktuální úkol** (ne všech 6 naslepo):
```text
You are `<role>` for MCAdmin (luxat26/MCAdmin).
Read `.agents/charters/<role>.md` and follow the Surgical Task Packet in the prompt.
Only read additional docs (`.agents/DECISIONS.md`, `.agents/CODING_STANDARDS.md`, `src/AGENTS.md`, `public/AGENTS.md`) Just-in-Time for the areas you touch. Respond in Czech.
Follow Karpathy coding discipline (surface assumptions, minimum code, surgical diffs, verify-first).
```
* **Tier-based modely:** Tier 1 `verify-agent` a rutinní Dev na `flash`; DB/Auth/bezpečnostní `verify-agent` a složitý Dev na `inherit`/`pro`. **Pojistka proti Argonu:** při aktivním Argonu v hlavním okně nikdy nevolat `"inherit"` bez výslovného souhlasu (použít `flash`).
* **Surgical Task Packet (povinný obsah `Prompt`):**
  1. Režim (`Tier 1 Fast Track` nebo `Tier 2 Issue #<ID>`) + větev + `round`.
  2. Přesný cíl a `file:line` kotvy z `.agents/CONTEXT_MAP.md`.
  3. Stručný checklist Acceptance Criteria a pouze **2–3 relevantní ADR** (např. `ADR-001`, `ADR-003`).
* Po dokončení kroku subagenta ihned ukonči (`manage_subagents` → `kill`).

---

## 4. Adaptivní Flow & Stavový automat
* **Tier 1 (Fast Track — 1–3 soubory, UI/CSS tweak, texty, bez DB/Auth rizika):**
  Bez GitHub Issue → hlavní chat vytvoří větev + implementaci → otevře PR s checklistem → `verify-agent` (`flash`) ověří a mergne.
* **Tier 2 (Full Pipeline — nové funkce, DB, Auth/RBAC, multi-file epiky):**
  `status:ready` (vytvoření Issue) → `status:in-progress` (Dev přebírá) → `status:in-review` (Dev hotovo `dev-done` → `verify-agent`) → merge PR + odebrání labelu *(nebo `verify-reject` zpět na `status:in-progress`, při `R = 4` → `status:blocked`)*.
```sh
gh issue edit <ID> --remove-label "status:<old>" --add-label "status:<new>"
```

---

## 5. Značky verdiktů a limit 3 opravných kol (`ADR-008`)
První řádek komentáře na PR/Issue: `<!-- mcadmin:role=<role> verdict=<verdict> round=<N> -->`
* Verdikty: `dev-done`, `verify-approve`, `verify-reject` *(počítá se do `R`)*, `verify-env-failure` *(výpadek prostředí, nepočítá se)*, `scope-change`, `escalation`.
* **Výpočet `R` z Issue:**
```sh
gh issue view <ID> --json comments --jq '[.comments[].body | select(contains("verdict=verify-reject"))] | length'
```
* `R = 1, 2, 3` → čerstvý Dev dostane `round = R + 1`. `R = 4` → `status:blocked`, `verdict=escalation` (`LOOP_LIMIT`), eskalace uživateli.
* Okamžitá eskalace bez čerpání kol: `SPEC_CONFLICT`, `PRODUCT_DECISION`, `SECURITY`, `LOOP_LIMIT`, `NORM_GAP`.

---

## 6. Izolované testy, Worktrees & Handover Gate
* **Izolované testy (`scripts/run-tests.js`):** `npm test` spouští vlastní Express na dynamickém volném OS portu (`listen(0)`, přepis přes `TEST_PORT`) s PID-izolovanou DB `data/test-runner-<pid>.db` a `DISABLE_SHEETS_SYNC=1` (živou DB ani paralelní běhy neovlivňuje). Výchozí výstup je kompaktní (`--verbose` pro plný spec výpis). Při vývoji používej cílené `npm test -- test/<soubor>.test.js` a pro rychlé hledání symbolů `npm run find -- <dotaz>`. *(Shell podle OS: v `bash`/`zsh` použij `npm` a `gh`; ve Windows PowerShellu 5.1 použij `npm.cmd`, `;` místo `&&` a případně `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"`.)*
* **Worktrees & Port `3000`:** Port `3000` (živý náhled + Cloudflare Tunnel `task-1463`) vlastní **výhradně primární `MC` workspace na `main`**. Paralelní subagenti ani izolované worktrees (`branch`/`share`) nesmí port `3000` spouštět ani restartovat (ověřují jen přes `npm test`). Dočasné worktrees a sloučené lokální větve se po mergi/`kill` ihned odstraňují.
* **Větve & commity:** `feat|fix|refactor/issue-<ID>-<slug>` (Tier 1: `fix/<slug>` / `ui/<slug>` / `docs/<slug>`). `git add -A` vždy následuje `git reset -- scratch/`. Tagy jsou neměnné (`git tag -f` zakázáno).
* **Handover Gate po mergi (`ADR-009`):** `git checkout main && git pull` (čistý `git status` i `git worktree list`), `TODOLIST.md` (`<= 80` ř.) + `CONTEXT_MAP.md` aktuální, 1× restart portu `3000` jen při změně `src/`/`public/` z primárního `MC` (tunnel `task-1463` nedotýkat).

---

## 7. Povinná struktura charty (hlídá `npm run check`)
Každá charta (`<= 110` ř.): frontmatter (`name`, `description`, `model`) a nadpisy v pořadí:
`## 1. Poslání` · `## 2. Rozsah oprávnění` · `## 3. Povinné čtení` · `## 4. Pracovní postup` · `## 5. Normy a šablony` · `## 6. Definition of Done` · `## 7. Předávka` · `## 8. Časté chyby`
