# Jak přispívat do MCAdmin

Vítej v projektu. Práci si vybíráš sám ze zdrojů níže a rozhoduješ, jak ji udělat. **Do `main` jde všechno přes Pull Request. Tvůj PR schválí a mergne nezávislý `verify-agent`, jakmile projde CI (§3), takže na vlastníka projektu (`@luxat26`) nečekáš.** Vlastník schvaluje jen změny pravidel, procesu a CI a nové npm balíčky; větší nové funkce s ním nejdřív proberte.

## 1. Rozjetí projektu (macOS / Linux / Windows, Node.js 22+)

```sh
git clone https://github.com/luxat26/MCAdmin.git
cd MCAdmin
npm install
cp .env.example .env   # Windows PowerShell: copy .env.example .env
npm test
npm start
```

> **Windows PowerShell:** pokud `npm` blokuje ExecutionPolicy (`npm.ps1`), používej všude `npm.cmd` místo `npm` (a v PowerShellu 5.1 řetěz příkazy přes `;` místo `&&`).

- Lokálně aplikace běží na <http://localhost:3000/>. Na `localhost` nabízí přihlašovací obrazovka rychlé přihlášení testovacími účty (`ALLOW_DEV_LOGIN=1`). Lokálně se e-maily vždy jen simulují.
- **Produkce:** na web se přihlásíš svým Google účtem jako superadmin (přístup ti nastaví vlastník).
- **Tickety:** `TICKETS_API_URL` a `TICKETS_API_TOKEN` ti vlastník pošle soukromě; vlož je do svého `.env` (nikdy do repa).
- Na GitHub CLI se přihlas svým účtem: `gh auth login`.

## 2. Odkud brát práci

1. **Issue** se štítkem `status:ready`: `gh issue list --label status:ready`. Nepřiřazené si přiřaď (`gh issue edit <ID> --add-assignee @me`).
2. **Aktivní fronta v [`TODOLIST.md`](TODOLIST.md).**
3. **Produkční tickety:** `npm run tickets -- dump` stáhne tickety do `scratch/tickets/`. Zpracuj je do `TODOLIST.md` a ticketu nastav stav s poznámkou (`npm run tickets -- update <id> --status in_progress --note "..."`).

Nápad na novou funkci mimo tyto zdroje: založ Issue šablonou *Návrh* (štítek `proposal`), nebo to proberte spolu.

## 3. Postup

1. **Větev** z aktuálního `main`: `feat|fix|refactor/<slug>` (u Issue `feat|fix/issue-<ID>-<slug>`). Na Issue přepni štítek na `status:in-progress`.
2. **Implementace.** U bugfixu nejdřív padající test, pak oprava.
3. **Ověření:** `npm run map`, `npm run check` a `npm test` musí projít na 100 %.
4. **Pull Request** do `main` se šablonou (u Issue `Closes #<ID>`), včetně aktualizace `TODOLIST.md`. Na Issue přepni štítek na `status:in-review`.
5. **Nezávislé schválení a merge:** spusť **čerstvého** `verify-agent` (Claude Code: subagent přes `Agent`, nikdy `fork`; Gemini: nový `define_subagent`). Dostane jen číslo PR, cíl a akceptační kritéria, ne kontext vývoje, a nesmí měnit `src/` ani `public/` ([`.agents/charters/verify-agent.md`](.agents/charters/verify-agent.md)).
   - `verify-reject` (nález `blocker`/`major` nebo pád `check`/`test`): oprav na stejné větvi a spusť nového čerstvého `verify-agent`. Platí limit 3 opravných kol (`ADR-008`): při 4. zamítnutí přidej štítek `status:blocked` (na Issue, u Tier 1 na PR) a předej to vlastníkovi.
   - `verify-approve`: `verify-agent` počká na zelenou CI (`gh pr checks <PR> --watch --required`) a PR sám mergne: `gh pr merge <PR> --merge --delete-branch --match-head-commit <SHA>`, bez `--admin`. SHA je poslední commit PR včetně vlastních úprav `verify-agent` (`TODOLIST.md`, mapa, testy) a uvede ho i v komentáři `verify-approve`. Push po schválení merge zablokuje, proto pak proběhne nové kolo.
   - Vývojový agent ani ty PR ručně nemergujete (jedinou výjimkou je revert v kroku 6) a verdikt nepřepisujete. Do `main` nikdy nepushuješ přímo.
6. **Po mergi:** `git checkout main && git pull origin main`, ticket přepni na `resolved` (`npm run tickets -- update <id> --status resolved --note "PR #…"`). Merge do `main` se **automaticky nasadí na produkci** (Railway), proto změnu hned zkontroluj na webu. Když něco nefunguje, PR revertni (tlačítko *Revert* na GitHubu); revert mergneš sám hned po zelené CI, bez `verify-agent`, a dáš vědět vlastníkovi. Vlastník může mergnuté PR projít i dodatečně, jeho připomínky řešíš novým PR.

**Co mergne jen vlastník:** PR, který mění soubory s vlastníkem v [`.github/CODEOWNERS`](.github/CODEOWNERS) (pravidla, proces a CI: `CLAUDE.md`, `GEMINI.md`, `CONTRIBUTING.md`, `.agents/` kromě generované mapy, `.github/`, `.claude/`, `scripts/check-codebase.js`, `scripts/run-tests.js`), nebo přidává nový npm balíček. U souborů s vlastníkem to vynucuje GitHub; `verify-agent` takový PR po `verify-approve` nemerguje a nechá ho vlastníkovi.

Nejasné nebo sporné zadání, produktová otázka: komentář na Issue a štítek `status:blocked`. Nehádej.

## 4. Pravidla

- **Repo je veřejné:** do Issue, PR, commitů, `TODOLIST.md` ani kódu nepatří osobní údaje z produkce a ticketů (jména, e-maily, telefony, screenshoty, platby), jen anonymizovaný popis.
- **E-maily:** nic neodesílej a hromadné e-mailové akce nespouštěj bez výslovného souhlasu (viz [`CLAUDE.md`](CLAUDE.md) §1). Na Railway (nasazení, proměnné) nesahej.
- Architektura a invarianty: [`CLAUDE.md`](CLAUDE.md) §1–§2, rozhodnutí [`.agents/DECISIONS.md`](.agents/DECISIONS.md) (`ADR-001`–`ADR-010`), [`.agents/CODING_STANDARDS.md`](.agents/CODING_STANDARDS.md), [`src/AGENTS.md`](src/AGENTS.md) a [`public/AGENTS.md`](public/AGENTS.md).
- Žádné nové npm balíčky bez souhlasu vlastníka. Kód anglicky, UI texty česky, žádné vysvětlující poznámky v UI.
- `CHANGELOG.md` neupravuj, ten vede vlastník při vydání verze.

## 5. Práce s AI agentem

Agent (Claude Code přes [`CLAUDE.md`](CLAUDE.md), Gemini přes [`GEMINI.md`](GEMINI.md), GitHub Copilot přes [`.github/copilot-instructions.md`](.github/copilot-instructions.md) i Codex / Cursor přes [`AGENTS.md`](AGENTS.md)) si na začátku načte pravidla, pak `TODOLIST.md` a `.agents/CONTEXT_MAP.md`. Podle přihlášeného GitHub účtu (`gh api user --jq .login` ≠ `luxat26`) pozná, že pracuje v **režimu přispěvatele** (`CLAUDE.md` §6): vybírá práci ze zdrojů výše a PR dotáhne přes nezávislého `verify-agent` až do mergnutí (kromě výjimek v §3). Vlastní instrukční soubory pro lokálního agenta necommituj do `.github/` ani do kořene repa (spadají pod `CODEOWNERS` a zablokují samoschválení; patří do `.git/info/exclude`). Doporučený první prompt:

> Přečti CLAUDE.md a CONTRIBUTING.md. Vezmi Issue #<ID> a dotáhni ho přes verify-agent až do mergnutí.
