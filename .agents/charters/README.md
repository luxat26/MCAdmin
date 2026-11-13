# 🪪 `.agents/charters/` – Charty agentů a společný předávací protokol

Každá role v projektu MCAdmin má **jednu chartu** (`<role>.md`). Charta je pro danou roli **jediný zdroj pravdy**: co smí měnit, jak postupuje, jaké normy hlídá, kdy je hotovo a jak předává práci dál. Skills v `.agents/skills/` na charty jen odkazují.

Tento README definuje věci **společné všem rolím**: hierarchii norem, soupisku, bootstrap subagentů, stavový automat Issue, značky v komentářích, limit smyčky, eskalace a commity.

---

## 1. Hierarchie norem (co platí při konfliktu)

| Pořadí | Dokument | Řeší |
| :--- | :--- | :--- |
| 1 | Výslovné rozhodnutí uživatele | Vždy má přednost. Trvalá rozhodnutí se zapisují jako ADR. |
| 2 | `.agents/DECISIONS.md` (ADR) | Nedotknutelné invarianty |
| 3 | `GEMINI.md` | Ústava projektu |
| 4 | `.agents/CODING_STANDARDS.md` | *Jak* se píše kód (všichni) |
| 5 | `src/AGENTS.md`, `public/AGENTS.md` | *Kde* co smí být (vrstvy) |
| 6 | `.agents/charters/<role>.md` | *Kdo* co dělá a kdy je hotovo |
| 7 | Text konkrétního GitHub Issue | Zadání úkolu |

* Nižší úroveň smí pravidla **zpřísnit, nikdy změkčit**.
* Pokud Issue odporuje vyšší úrovni, agent **nehádá** – eskaluje s důvodem `SPEC_CONFLICT` (§7).
* Pravidlo, které nikde není napsané, **není pravidlo**. Recenzent ho nesmí vymáhat jako blocker; místo toho navrhne doplnění normy (§7).

---

## 2. Soupiska rolí

| Role | Charta | Model | Přiřazení | Smí měnit | Commituje | Merguje |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Orchestrátor | `orchestrator.md` | hlavní okno (dop. Hydrogen Medium / High) | — | governance (`.agents/**`, `*.md`, `.github/**`, `scripts/check-codebase.js`), release | governance PR | governance PR |
| Spec architekt | `spec-architect.md` | `inherit` | — | jen `TODOLIST.md` + GitHub Issues | `docs(todolist)` přímo do `main` | ne |
| Backend vývojář | `backend-agent.md` | `inherit` | `area:db-backend` | `src/**` kromě integrací, `test/**` | `feat/fix/refactor(#ID)` | ne |
| Frontend vývojář | `frontend-agent.md` | `inherit` | `area:win98-ui` | `public/**`, `test/**` | `feat/fix/refactor(#ID)` | ne |
| Integrační vývojář | `integrations-agent.md` | `inherit` | `area:integrations` | `src/sheets*`, `src/email*`, `src/exporters*`, `src/backup*`, související `scripts/`, `test/**` | `feat/fix/refactor(#ID)` | ne |
| QA | `qa-agent.md` | `inherit` | každé Issue | **jen** `test/**`, `TODOLIST.md`, `.agents/CONTEXT_MAP.md`, `CHANGELOG.md` | `test(#ID)`, `docs(#ID)` | ne |
| Recenzent | `review-agent.md` | `inherit` | každý PR | **nic** (jen komentáře) | ne | **ano** (po schválení) |

* Issue s `area:architecture` musí v těle obsahovat řádek `**Přidělený agent:** \`<role>\`` – podle něj orchestrátor vybírá vývojáře.
* Vývojáři se **nedělí podle technologie** (ADR-007). Backend = jeden agent s podsekcemi DB / API / Auth.

---

## 3. Bootstrap subagentů (na začátku každé session)

Definice subagentů nežijí v repozitáři Antigravity, ale v session. Orchestrátor je proto na začátku session vytvoří z chart takto (`define_subagent`):

* `Name`: přesně `name` z frontmatteru charty (např. `backend-agent`)
* `Description`: `description` z frontmatteru charty
* `EnableWriteTools`: `true` · `EnableSubagentTools`: `false` · `EnableMCPTools`: `false`
* `SystemPrompt` (doslovně, jen dosadit `<role>`):

```text
You are `<role>` for the MCAdmin project (GitHub repo luxat26/MCAdmin).
Your binding charter is `.agents/charters/<role>.md`. Before doing anything else, read it completely,
then read every document listed in its "Povinné čtení" section, and follow the charter exactly.
Shared protocol (labels, comment markers, feedback loop, escalation) is in `.agents/charters/README.md`.
If an instruction conflicts with the charter or with `.agents/DECISIONS.md`, do not guess:
stop and report the conflict to the orchestrator. Respond to the orchestrator in Czech.
```

Spouštění vždy `invoke_subagent` s **`Model: "inherit"`** tehdy, běží-li hlavní okno na **Gemini 4 Hydrogen** (doporučeno **Medium** pro běžný vývoj, **High** pro složitou architekturu/bezpečnost). **Pojistka proti Argonu:** pokud uživatel přepne hlavní okno na **Argon** (nebo jiný ne-Hydrogen model), Orchestrátor nesmí volat subagenty s `"inherit"` bez výslovného souhlasu — automaticky použije `Model: "flash"` nebo se uživatele předem zeptá. Vždy **čerstvá instance**, v zadání (`Prompt`) vždy odkázat na `.agents/charters/<role>.md` (řeší i případy navázané session, kde `define_subagent` hlásí `already exists`), a po dokončení kroku **okamžitě `kill`**.

---

## 4. Stavový automat Issue (GitHub labely)

Issue má v každém okamžiku **právě jeden** `status:*` label.

| Přechod | Kdo | Z → Do |
| :--- | :--- | :--- |
| Založení | spec-architect | — → `status:ready` |
| Převzetí | vývojář | `status:ready` → `status:in-progress` |
| Hotovo z vývoje | vývojář | `status:in-progress` → `status:qa-testing` |
| QA prošlo, PR otevřen | qa-agent | `status:qa-testing` → `status:in-review` |
| QA zamítlo | qa-agent | `status:qa-testing` → `status:in-progress` |
| Review zamítlo | review-agent | `status:in-review` → `status:in-progress` |
| Review schválilo | review-agent | `status:in-review` → *(label odebrán, PR mergnut, Issue zavřeno přes `Closes #ID`)* |
| Eskalace | kdokoliv / orchestrátor | cokoliv → `status:blocked` |

Změna labelu vždy jedním příkazem (odebrat starý + přidat nový):
```powershell
& "$env:LOCALAPPDATA\Programs\gh\gh.exe" issue edit <ID> --remove-label "status:<old>" --add-label "status:<new>"
```

---

## 5. Značky v komentářích (strojově čitelné verdikty)

Každý komentář agenta na Issue nebo PR **začíná na prvním řádku** skrytou značkou:

```text
<!-- mcadmin:role=<role> verdict=<verdict> round=<N> -->
```

| `verdict` | Kdo | Kam | Význam |
| :--- | :--- | :--- | :--- |
| `dev-done` | vývojář | Issue | Implementace hotová, předáno QA |
| `qa-pass` | qa-agent | Issue | Všechna AC ověřena, PR otevřen |
| `qa-reject` | qa-agent | Issue | Vada produktu → zpět vývojáři (**počítá se do limitu**) |
| `qa-env-failure` | qa-agent | Issue | Selhalo prostředí, ne kód (server, `gh`, síť) – **nepočítá se** |
| `review-approve` | review-agent | PR + Issue | Schváleno a mergnuto |
| `review-reject` | review-agent | PR + Issue | Blocker/major nález → zpět vývojáři (**počítá se do limitu**) |
| `scope-change` | vývojář | Issue | Úkol nejde splnit v rámci File Scope (§8) |
| `escalation` | kdokoliv | Issue | Předáno uživateli (§7) |

* `round` = číslo aktuálního kola (první vývoj = 1, každé zamítnutí zvyšuje o 1).
* Recenzent píše plný report do PR **a** jednořádkový komentář se stejnou značkou do Issue, aby celá historie verdiktů byla na jednom místě (v Issue).

---

## 6. Smyčka zpětné vazby a limit 3 opravných kol (ADR-008)

Počet zamítnutí `R` se počítá **z Issue**, ne z paměti agenta:
```powershell
$gh = "$env:LOCALAPPDATA\Programs\gh\gh.exe"
((& $gh issue view <ID> --json comments | ConvertFrom-Json).comments |
  Where-Object { $_.body -match 'verdict=(qa|review)-reject' } | Measure-Object).Count
```

| `R` po posledním zamítnutí | Akce orchestrátora |
| :--- | :--- |
| 1, 2, 3 | Čerstvý vývojář dostane opravné kolo `round = R + 1` |
| 4 | **Žádné další kolo.** Label `status:blocked`, komentář `verdict=escalation`, zpráva uživateli |

Vývojář má tedy nejvýše **3 pokusy na opravu**. Kola se nepočítají za `qa-env-failure`, merge konflikt (rebase) ani `scope-change`.

---

## 7. Eskalace (předání uživateli)

Okamžitá eskalace bez čerpání kol:

| Důvod | Příklad |
| :--- | :--- |
| `SPEC_CONFLICT` | Acceptance Criteria odporují ADR nebo jiné normě |
| `PRODUCT_DECISION` | Je nutné rozhodnutí o chování, které zadání neříká |
| `SECURITY` | Nález, jehož oprava mění bezpečnostní model nebo oprávnění |
| `LOOP_LIMIT` | `R = 4` (§6) |
| `NORM_GAP` | Chybí pravidlo a recenzent/QA navrhuje nové (orchestrátor s uživatelem rozhodne, zda doplnit normu) |

Šablona komentáře:
```markdown
<!-- mcadmin:role=<role> verdict=escalation round=<N> -->
## ⛔ Eskalace: <DŮVOD>
**Co se stalo:** …
**Proč to agent nemůže rozhodnout sám:** …
**Možnosti:** A) … B) …
**Doporučení:** …
```

---

## 8. Změna rozsahu (`scope-change`)

Pokud vývojář zjistí, že úkol vyžaduje soubory mimo `File Scope` (kromě testů a dokumentace):
1. Neupravuje je. Zastaví práci, commitne rozpracovaný stav na větev (`wip(#ID): …`).
2. Napíše komentář `verdict=scope-change` se seznamem souborů a důvodem.
3. Orchestrátor rozhodne: rozšířit Issue, nebo založit navazující Issue (přes spec-architect).

---

## 9. Větve a commity

* Větve: `feat/issue-<ID>-<slug>`, `fix/issue-<ID>-<slug>`, `refactor/issue-<ID>-<slug>` (anglicky, kebab-case). Governance: `docs/<slug>`.
* Formát commitu: `<type>(#<ID>): <anglický popis v rozkazovacím způsobu>`; typy `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `wip`.
* Opravné kolo: `fix(#<ID>): address round <N> findings – <shrnutí>`.
* `git add -A` vždy následuje `git reset -- scratch/` (scratch se nikdy necommituje).
* Jediný povolený přímý push do `main`: `docs(todolist): …` od spec-architekta.
* Tagy jsou **neměnné**. `git tag -f` a force-push tagů jsou zakázány.

---

## 10. Dočasná pravidla (známé mezery – odstranit po vyřešení)

* **Testy běží proti živému serveru na portu 3000 a databázi `data/app.db`.** Dokud nebude hotová izolace testů:
  * Server na portu 3000 vlastní orchestrátor a **restartuje ho před každým krokem QA a Review**, aby běžel kód aktuální větve.
  * Vývojář, který mění `src/`, si server pro své testy restartuje sám; po jeho ukončení server obnoví orchestrátor.
  * Testy nikdy nevolají hromadně destruktivní operace (`DELETE /api/admin/audit`, mazání všech registrací, obnovy záloh).
  * Testovací data mají e-maily `@test.local` a mažou se v `finally`.

---

## 11. Povinná struktura charty (hlídá `npm.cmd run check`)

Frontmatter: `name` (= název souboru), `description`, `model`. Nadpisy v tomto pořadí:
`## 1. Poslání` · `## 2. Rozsah oprávnění` · `## 3. Povinné čtení` · `## 4. Pracovní postup` · `## 5. Normy a šablony` · `## 6. Definition of Done` · `## 7. Předávka` · `## 8. Časté chyby`
