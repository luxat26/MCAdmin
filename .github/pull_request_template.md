## 🔗 Propojené Issue
Closes #<!-- číslo issue -->

## 📝 Shrnutí změn (Dev Agent Summary)
<!-- Stručný popis implementace a architektonických rozhodnutí -->

## 🧪 QA Verification Report
- [ ] `npm.cmd run check` (Syntaxe, verze, Win98 & bezpečnostní guardrails) prošel bez chyb
- [ ] `npm.cmd test` (Unit & integrační testy) prošel na 100 %
- [ ] Pokryta všechna Acceptance Criteria ze zadání Issue

## 🧐 Code Review Checklist (`GEMINI.md`)
- [ ] Všechny DB zápisy používají `tx()` (`BEGIN IMMEDIATE`)
- [ ] Striktní sloupcová oprávnění (`filterAllowedColumns`) a modulární práva jsou dodržena
- [ ] Žádné blokující `confirm()` dialogy na frontendu, použity `.win-*` třídy a `escapeHtml()`
- [ ] Soubory zůstávají modulární a čitelné
