## 🔗 Propojené Issue
Closes #<!-- číslo issue -->

## 📝 Shrnutí změn (Dev Agent Summary)
<!-- Stručný popis implementace, změněných vrstev a architektonických rozhodnutí -->

## 🧪 QA Verification Report
- [ ] `npm.cmd run check` (Syntaxe, charty, vrstvy, UTF-8, unikátní DOM ID, verze) prošel bez chyb
- [ ] `npm.cmd test` (Unit & integrační testy s `try ... finally` úklidem) prošel na 100 %
- [ ] Pokryta všechna Given/When/Then Acceptance Criteria ze zadání Issue

## 🧐 Code Review Checklist (`GEMINI.md` & `.agents/charters/review-agent.md`)
- [ ] Všechny DB zápisy používají `tx()` (`BEGIN IMMEDIATE` – ADR-001) a dodržují `deleted_registrations` (ADR-002)
- [ ] Striktní sloupcová oprávnění (`req.perms.columns` – ADR-003) a `requirePermission` jsou dodržena
- [ ] Žádné blokující `confirm()` dialogy při běžné práci s tabulkou, použity `.win-*` třídy, `apiFetch()` a `escapeHtml()`
- [ ] Všechny změny jsou v rozsahu File Scope a nové moduly mají < 600 řádků
