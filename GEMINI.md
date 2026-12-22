# CLAUDE.md / GEMINI.md – MCAdmin Bootloader (Lean Autopilot v3)

> **`CLAUDE.md` a `GEMINI.md` musí být vždy totožné** (konce řádků CRLF/LF se neřeší) (kontroluje `npm run check`). Měníš-li jeden, zkopíruj ho do druhého.

> **Krok 0 (2-souborový start nového chatu):**
> 1. Přečti **`TODOLIST.md`** (`<= 80` ř. – Hot State, aktivní fronta, posledních 5 PR).
> 2. Přečti **`.agents/CONTEXT_MAP.md`** (strojová GPS mapa s `file:line` kotvami).
> * **Just-in-Time čtení:** `.agents/DECISIONS.md` (`ADR-001`–`ADR-010`), `.agents/CODING_STANDARDS.md`, `src/AGENTS.md` a `public/AGENTS.md` čti až když danou oblast upravuješ.
> * **`CHANGELOG.md` je studený archiv** — při běžném startu se nečte (aktualizuje se jen při releasu verze).
> * **Kdo pracuje?** Zjisti `gh api user --jq .login`. Není-li to `luxat26` (vlastník), platí **režim přispěvatele (§6)** a má přednost před §3–§5.

---

## 1. Tvrdé invarianty projektu (Tahák)
* **Stack (Zero-Bloat):** Node.js 22+ ESM, Express 5, `node:sqlite` (`WAL`), čisté Vanilla JS ES6+ bez bundleru, Win98 `.win-*` styly (žádné nové npm balíčky bez souhlasu uživatele).
* **Architektura (`ADR-004`, `ADR-006`):** 4 vrstvy v `src/` (`L0 domain -> L1 db -> L2 services -> L3 routes`), max **600 řádků** na modul, bez `db.prepare()` v `src/routes/admin/*.routes.js`. `src/fields.js` je SSOT pro schéma polí.
* **Datová integrita (`ADR-001`, `ADR-002`):** Každý DB zápis běží v `tx()` (`BEGIN IMMEDIATE`). Mazání registrací zapisuje JSON snapshot do `audit_log` a ID do `deleted_registrations`; Time-Travel obnova je maže.
* **Bezpečnost & UI (`ADR-003`, `ADR-005`):** Nepovolený sloupec (`req.perms.columns`) nesmí opustit server. Mutace vyžadují `X-Requested-With: fetch` (`apiFetch()`). HTML šablony používají `escapeHtml()`, sdílený stav `adminState`, žádné blokující `confirm()` při běžné práci v tabulce.
* **🔴 Odesílání e-mailů jen se schválením uživatele:** Bez výslovného souhlasu uživatele v chatu pro konkrétní akci (kdo, kolik příjemců, jaká šablona) agent **nikdy** neodešle ani nespustí odeslání skutečného e-mailu – produkce, lokální server, relay (`action: send`), skripty i API (`/email/send*`, Pošta Live, upomínky, potvrzení). Schválení je potřeba i pro vypnutí `simulationMode`, zapnutí `autoConfirmEnabled`, vytváření registrací/lektorů se skutečnými adresami na serveru, který neběží v simulaci, a pro změny spouštějící e-maily hromadně. Testy posílají jen přes simulaci nebo falešný transport. Pojistka v kódu: mimo Railway (`isRealEmailAllowed()` v `src/config.js`) se vždy vynutí simulace – neobcházet ji (nenastavovat lokálně `RAILWAY_*`). Bez schválení nejdřív zeptat; při pochybnosti neodesílat.
* **Žádné vysvětlující balastové hlášky v UI:** Do formulářů a dialogů nepřidávat žluté poznámky / alerty, které jen vysvětlují chování systému (např. „Původní text … systém neumí přečíst …“, „Záznam se používá: …“). Okrajové stavy řešit potichu v kódu; počty a stavy zobrazovat jako stručný stylový ukazatel (popisek + `badge-tag`, např. „Počet workshopů: 2“).
* **Veřejné repo:** Do Issue, PR, commitů, `TODOLIST.md` ani kódu nepatří osobní údaje z produkce a ticketů (jména, e-maily, telefony, screenshoty, platby) – jen anonymizovaný popis.
* **Jazyk:** Kód 100 % anglicky (`camelCase` / `kebab-case` / `snake_case`), UI texty a chyby česky v UTF-8 (zákaz `\uFFFD`).

---

## 2. Coding Discipline (Karpathy Guidelines)
> Plná pravidla: `.agents/skills/karpathy-guidelines/SKILL.md`. *Tradeoff:* opatrnost má přednost před rychlostí; u triviálních 1řádkových oprav použij zdravý rozum.
* **Think Before Coding:** Než začneš psát kód, explicitně uveď předpoklady, nejasnosti/tradeoffy a případné jednodušší alternativy — nikdy nehádej potichu.
* **Simplicity First:** Minimum kódu řešící zadání — žádné spekulativní abstrakce, nevyžádaná konfigurace ani ošetřování nemožných stavů *(nikdy ale nezjednodušuj pryč invarianty `ADR-001`–`010`!)*.
* **Surgical Changes:** Měň jen řádky související se zadáním (obzvlášť ve velkých souborech `public/admin.html` a `public/css/win98.css`); nereformátuj okolní kód/komentáře; maž jen osiřelý kód vzniklý TVÝMI úpravami.
* **Goal-Driven Execution:** U bugfixů nejdřív napiš reprodukující padající test (`npm test -- test/<soubor>.test.js`), pak oprav; u vícekrokové práce uveď stručný plán `krok → ověření`.

---

## 3. Lean Autopilot (2 úrovně) & Skills
Sdílené workflow a role jsou v `.agents/skills/` a `.agents/charters/`:
* **Skills:** `gh-autopilot-pipeline`, `gh-issue-worker`, `gh-qa-review`, `gh-spec-breakdown`, `karpathy-guidelines` (v `.agents/skills/<name>/SKILL.md`).
* **Tier 1 (Fast Track):** 1–3 soubory, UI/CSS tweak, texty, jasný bugfix bez DB migrací a Auth/RBAC → větev → implementace → čerstvý read-only `verify-agent` → PR s checklistem → 1 review & merge.
* **Tier 2 (Full Pipeline):** Nové funkce, DB migrace, Auth/RBAC, multi-file epiky → Issue (`Closes #ID`; jen u více-issue epiků přes `spec-architect`, 1 jasné Issue založí Orchestrátor) → Dev → čerstvý `verify-agent` → PR, značky & limit 3 kol (`ADR-008`).
* **Nezávislé ověření:** `verify-agent` (QA + Review v 1 čistém průchodu) **nikdy neupravuje `src/` ani `public/**`**; při nálezu `blocker`/`major` vrací `verdict=verify-reject`.
* **Podle nástroje:**
  * *Claude Code:* `verify-agent` = subagent přes `Agent` tool.
  * *Gemini:* Lazy Bootstrap – přes `define_subagent` definovat jen role potřebné pro úkol (`.agents/charters/README.md` §3), do `Prompt` předat cíl, `file:line` kotvy, AC a 2–3 relevantní ADR, ukončené subagenty ihned `kill`. Modely: Tier 1 a rutinní Dev `flash`; DB/Auth/Arch `verify-agent` a složitý Dev `inherit` / `pro`. Běží-li hlavní chat na **Argonu** (nebo ne-Hydrogen modelu), nespouštět subagenty s `"inherit"` bez výslovného souhlasu uživatele.

---

## 4. Povinný Handover Gate („Merge -> Nový chat“)
Po každém úspěšném mergi před rozloučením s uživatelem:
1. `git checkout main && git pull origin main` (čistý `git status` i `git worktree list`, dočasné worktrees a sloučené větve smazané, `scratch/` mimo Git).
2. `TODOLIST.md` (`<= 80` ř.) a `.agents/CONTEXT_MAP.md` (`npm run map`) jsou aktuální.
3. **Pravidlo portu `3000` & worktrees:** Port `3000` vlastní **výhradně primární workspace `MC` na `main`** (subagenti/worktrees jej nesmí spouštět ani restartovat). Změnil-li se kód v `src/` nebo `public/`, provést **1× restart portu `3000`** (`node --disable-warning=ExperimentalWarning src/server.js`). Cloudflare Tunnel (`task-1463`) **NIKDY nezabíjet**.
4. Žádní běžící subagenti (Gemini: `manage_subagents` → `list` prázdný).
5. Závěr zprávy ukončit: **`🟢 Handover hotov – můžeš bezpečně otevřít nový chat`** (+ 1řádkový prompt na další krok, pokud čeká).

---

## 5. Provozní příkazy (macOS / Linux / Windows PowerShell)
* **Shell podle OS:** V `bash`/`zsh` (macOS/Linux) volej přímo `npm` a `gh`. Ve **Windows PowerShellu 5.1** volej `npm.cmd` (kvůli `npm.ps1` ExecutionPolicy), příkazy řetěz přes `;` s kontrolou `$LASTEXITCODE` (ne `&&`) a není-li `gh` v `PATH`, použij `& "$env:LOCALAPPDATA\Programs\gh\gh.exe"`.
* **Mapa, Hledání, Check, Testy:** `npm run map` · `npm run find -- <dotaz>` · `npm run check` · `npm test` (cíleně `npm test -- test/<soubor>.test.js`, `--verbose` pro plný výpis; izolováno na dynamickém OS portu / `TEST_PORT` a `data/test-runner-<pid>.db`).
* **Produkční tickety (Railway):** `npm run tickets -- dump` (výpis + stažení screenshotů do `scratch/tickets/`) · `npm run tickets -- update <id> --status in_progress --note "..."`
* **GitHub & Git (`luxat26/MCAdmin`):** `gh` (`git reset -- scratch/` před každým commitem; `git tag -f` zakázáno).

---

## 6. Režim přispěvatele (kdokoli jiný než `luxat26`)
Přispěvatel si sám vybírá práci z níže uvedených zdrojů a rozhoduje, jak ji udělat; jeho PR schvaluje a merguje nezávislý `verify-agent`, změny pravidel a velké produktové změny zůstávají vlastníkovi. Plný postup: `CONTRIBUTING.md`.
* **Zdroje práce:** otevřená Issue se `status:ready` (nepřiřazené si přiřadí), aktivní fronta v `TODOLIST.md` a produkční tickety (`npm run tickets`) – ty zpracuje do `TODOLIST.md` a ticketu nastaví stav s poznámkou.
* **Samoschválení přes `verify-agent`:** čerstvý `verify-agent` (bez kontextu vývoje) po `verify-approve` a zelené CI mergne PR sám (`gh pr merge <PR> --merge --delete-branch --match-head-commit <ověřený SHA>`, bez `--admin`); merge = nasazení na produkci (ověřit na webu, při chybě revert). Vývojový agent nemerguje a do `main` nepushuje. PR měnící soubory s vlastníkem v `.github/CODEOWNERS` (pravidla, proces, CI) nebo přidávající npm balíček merguje jen vlastník.
* **Nová funkce mimo zdroje práce:** jen Issue přes šablonu *Návrh* (štítek `proposal`), nikdy `status:ready` ani `priority:*`; cizí Issue nezavírá. Rozpor se zadáním nebo produktová otázka → komentář na Issue + `status:blocked`.
* **Produkce:** smí do webu jako superadmin a k ticketům; pravidlo o e-mailech (§1) platí beze změny a na Railway (nasazení, proměnné) nesahá.
* **Handover (§4):** `TODOLIST.md` aktualizuje ve svém PR, po mergi `git checkout main && git pull origin main`; `CHANGELOG.md`, port `3000` a tunel jsou jen věc vlastníka.
