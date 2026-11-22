## 🔗 Propojené Issue
<!-- Pro Tier 2 vyplň číslo Issue; u Tier 1 Fast Track řádek ponech prázdný nebo smaž -->
Closes #<!-- číslo issue -->

## 📝 Shrnutí změn
<!-- Stručný popis implementace a dotčených vrstev -->

## 🧪🧐 Verification Checklist (`.agents/charters/verify-agent.md`)
- [ ] `npm.cmd run map` & `npm.cmd run check` (Syntaxe, charty, vrstvy, UTF-8, unikátní DOM ID, verze, `TODOLIST <= 80` ř.) prošly bez chyb
- [ ] `npm.cmd test` (Unit & integrační testy s `try ... finally` úklidem) prošel na 100 %
- [ ] Všechny DB zápisy používají `tx()` (`BEGIN IMMEDIATE` – ADR-001) a dodržují `deleted_registrations` (ADR-002)
- [ ] Striktní sloupcová oprávnění (`req.perms.columns` – ADR-003) a `requirePermission` jsou dodržena
- [ ] Žádné blokující `confirm()` při běžné práci s tabulkou, použity `.win-*` třídy, `apiFetch()` a `escapeHtml()` (ADR-005)
- [ ] Změny jsou v rozsahu scope, nové moduly mají `< 600` řádků a `TODOLIST.md` je aktuální
- [ ] **Karpathy discipline:** diff je chirurgický (žádný drive-by refaktor mimo zadání), bez spekulativních abstrakcí, vlastní osiřelé importy uklizeny (a u bugfixů existuje reprodukční test)
