# Jak přispívat do MCAdmin

Vítej v projektu. **Co se bude dělat, rozhoduje vlastník projektu (`@luxat26`); jak se to udělá technicky, je na tobě.** Zadání dostáváš jako GitHub Issue, výsledek vracíš jako Pull Request.

## 1. Rozjetí projektu (Windows PowerShell, Node.js 22+)

```powershell
git clone https://github.com/luxat26/MCAdmin.git
cd MCAdmin
npm.cmd install
copy .env.example .env
npm.cmd test
npm.cmd start
```

- Aplikace běží na <http://localhost:3000/>. Na `localhost` nabízí přihlašovací obrazovka rychlé přihlášení testovacími účty (`ALLOW_DEV_LOGIN=1`), Google přihlášení nepotřebuješ.
- `.env` nech s ukázkovými hodnotami. **Produkční klíče (Railway, Google, SMTP, tokeny) nedostáváš a nepotřebuješ.** Mimo Railway se e-maily vždy jen simulují a synchronizace do Google Sheets je vypnutá.
- Na GitHub CLI se přihlas svým účtem: `gh auth login`.

## 2. Kudy jde práce

1. **Zadání:** Issue se štítkem `status:ready`, které ti vlastník přiřadil:
   `gh issue list --assignee @me --label status:ready`
2. **Větev** z aktuálního `main`: `feat|fix|refactor/issue-<ID>-<slug>`. Na Issue přepni štítek na `status:in-progress`.
3. **Implementace** podle Issue (File Scope, Acceptance Criteria). U bugfixu nejdřív padající test, pak oprava.
4. **Ověření:** `npm.cmd run map`, `npm.cmd run check` a `npm.cmd test` musí projít na 100 %. Pak nezávislá kontrola `verify-agent` (subagent bez úprav `src/` a `public/`).
5. **Pull Request** do `main` se šablonou a `Closes #<ID>`. Na Issue přepni štítek na `status:in-review`.
6. **Review a merge dělá vlastník.** Připomínky opravuješ na stejné větvi. Do `main` nikdy nepushuješ přímo.

## 3. Nápady a otázky

- **Nový nápad:** založ Issue šablonou *Návrh* (štítek `proposal`), nebo to proberte spolu. Vlastník rozhodne, jestli se z něj stane úkol.
- **Nejasné nebo sporné zadání, produktová otázka:** komentář na Issue a štítek `status:blocked`. Nehádej.
- Sám **nenastavuj** `status:ready`, `priority:*` ani přiřazení a Issue **nezavírej**.

## 4. Pravidla, která hlídá review

- Architektura a invarianty: [`CLAUDE.md`](CLAUDE.md) §1–§2, rozhodnutí [`.agents/DECISIONS.md`](.agents/DECISIONS.md) (`ADR-001`–`ADR-010`), [`.agents/CODING_STANDARDS.md`](.agents/CODING_STANDARDS.md), [`src/AGENTS.md`](src/AGENTS.md) a [`public/AGENTS.md`](public/AGENTS.md).
- Žádné nové npm balíčky bez souhlasu vlastníka.
- Kód anglicky, UI texty česky. Žádné vysvětlující poznámky v UI.
- `TODOLIST.md` a `CHANGELOG.md` neupravuj, aktualizuje je vlastník po mergi.
- Nesahej na produkci: `npm.cmd run tickets`, Railway ani skutečné odesílání e-mailů.

## 5. Práce s AI agentem

Agent (Claude Code, Gemini) si na začátku přečte [`CLAUDE.md`](CLAUDE.md) / `GEMINI.md`, pak `TODOLIST.md` a `.agents/CONTEXT_MAP.md`. Podle přihlášeného GitHub účtu pozná, že pracuje v **režimu přispěvatele** (`CLAUDE.md` §6): bere jen přiřazená Issue, končí otevřeným PR a nic nemerguje. Doporučený první prompt:

> Přečti CLAUDE.md a CONTRIBUTING.md. Vezmi Issue #<ID> a dotáhni ho do otevřeného PR.
