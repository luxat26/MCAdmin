# Jak přispívat do MCAdmin

Vítej v projektu. Práci si vybíráš sám ze zdrojů níže a rozhoduješ, jak ji udělat. **Do `main` jde všechno přes Pull Request, který schvaluje a merguje vlastník projektu (`@luxat26`)**; větší nové funkce s ním nejdřív proberte.

## 1. Rozjetí projektu (Windows PowerShell, Node.js 22+)

```powershell
git clone https://github.com/luxat26/MCAdmin.git
cd MCAdmin
npm.cmd install
copy .env.example .env
npm.cmd test
npm.cmd start
```

- Lokálně aplikace běží na <http://localhost:3000/>. Na `localhost` nabízí přihlašovací obrazovka rychlé přihlášení testovacími účty (`ALLOW_DEV_LOGIN=1`). Lokálně se e-maily vždy jen simulují.
- **Produkce:** na web se přihlásíš svým Google účtem jako superadmin (přístup ti nastaví vlastník).
- **Tickety:** `TICKETS_API_URL` a `TICKETS_API_TOKEN` ti vlastník pošle soukromě; vlož je do svého `.env` (nikdy do repa).
- Na GitHub CLI se přihlas svým účtem: `gh auth login`.

## 2. Odkud brát práci

1. **Issue** se štítkem `status:ready`: `gh issue list --label status:ready`. Nepřiřazené si přiřaď (`gh issue edit <ID> --add-assignee @me`).
2. **Aktivní fronta v [`TODOLIST.md`](TODOLIST.md).**
3. **Produkční tickety:** `npm.cmd run tickets -- dump` stáhne tickety do `scratch/tickets/`. Zpracuj je do `TODOLIST.md` a ticketu nastav stav s poznámkou (`npm.cmd run tickets -- update <id> --status in_progress --note "..."`).

Nápad na novou funkci mimo tyto zdroje: založ Issue šablonou *Návrh* (štítek `proposal`), nebo to proberte spolu.

## 3. Postup

1. **Větev** z aktuálního `main`: `feat|fix|refactor/<slug>` (u Issue `feat|fix/issue-<ID>-<slug>`). Na Issue přepni štítek na `status:in-progress`.
2. **Implementace.** U bugfixu nejdřív padající test, pak oprava.
3. **Ověření:** `npm.cmd run map`, `npm.cmd run check` a `npm.cmd test` musí projít na 100 %. Pak nezávislá kontrola `verify-agent` (subagent bez úprav `src/` a `public/`).
4. **Pull Request** do `main` se šablonou (u Issue `Closes #<ID>`), včetně aktualizace `TODOLIST.md`. Na Issue přepni štítek na `status:in-review`.
5. **Review a merge dělá vlastník.** Připomínky opravuješ na stejné větvi. Do `main` nikdy nepushuješ přímo.

Nejasné nebo sporné zadání, produktová otázka: komentář na Issue a štítek `status:blocked`. Nehádej.

## 4. Pravidla

- **Repo je veřejné:** do Issue, PR, commitů, `TODOLIST.md` ani kódu nepatří osobní údaje z produkce a ticketů (jména, e-maily, telefony, screenshoty, platby), jen anonymizovaný popis.
- **E-maily:** nic neodesílej a hromadné e-mailové akce nespouštěj bez výslovného souhlasu (viz [`CLAUDE.md`](CLAUDE.md) §1). Na Railway (nasazení, proměnné) nesahej.
- Architektura a invarianty: [`CLAUDE.md`](CLAUDE.md) §1–§2, rozhodnutí [`.agents/DECISIONS.md`](.agents/DECISIONS.md) (`ADR-001`–`ADR-010`), [`.agents/CODING_STANDARDS.md`](.agents/CODING_STANDARDS.md), [`src/AGENTS.md`](src/AGENTS.md) a [`public/AGENTS.md`](public/AGENTS.md).
- Žádné nové npm balíčky bez souhlasu vlastníka. Kód anglicky, UI texty česky, žádné vysvětlující poznámky v UI.
- `CHANGELOG.md` neupravuj, ten vede vlastník při vydání verze.

## 5. Práce s AI agentem

Agent (Claude Code, Gemini) si na začátku přečte [`CLAUDE.md`](CLAUDE.md) / `GEMINI.md`, pak `TODOLIST.md` a `.agents/CONTEXT_MAP.md`. Podle přihlášeného GitHub účtu pozná, že pracuje v **režimu přispěvatele** (`CLAUDE.md` §6): vybírá práci ze zdrojů výše, končí otevřeným PR a nic nemerguje. Doporučený první prompt:

> Přečti CLAUDE.md a CONTRIBUTING.md. Vezmi Issue #<ID> a dotáhni ho do otevřeného PR.
