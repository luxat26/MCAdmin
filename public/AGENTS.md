# public/AGENTS.md – Vývojové normy pro Win98 Frontend & Veřejný formulář

Tento soubor definuje závazné inženýrské normy pro všechny agenty pracující v `public/` (Orchestrátor, `spec-architect`, `frontend-agent`, `qa-agent`, `review-agent`). Před prací si vždy přečti `.agents/charters/README.md`, chartu své role (`.agents/charters/<role>.md`), `.agents/CONTEXT_MAP.md`, `.agents/DECISIONS.md` a `.agents/CODING_STANDARDS.md`.

---

## 1. Modulární ES6 Architektura & Sdílený Stav (ADR-005)
1. **Čisté ES6 moduly bez bundleru**:
   * Žádné externí frontend frameworky ani npm bloatware. Každý modul v `public/js/` musí mít **méně než 600 řádků** (kontrolováno `npm.cmd run check`).
2. **Centrální stavový objekt `adminState` (`public/js/admin/core/state.js`)**:
   * Protože ES6 `import` bindingy jsou read-only, veškerý sdílený stav mezi okny (`currentUser`, `currentFormId`, `selectedColumns`, `currentRegistrations`, `selectedRegistrationIds` atd.) se čte a zapisuje přes `adminState` importovaný z `public/js/admin/core/index.js`.
3. **Hybridní `window.*` bridge pro Win98 HTML**:
   * Každá funkce volaná z inline HTML atributů (`onclick="..."`, `onchange="..."` v `public/admin.html`) musí být zaregistrována na `window.*` (buď v `core/index.js` nebo na konci příslušného okenního modulu).

---

## 2. Bezpečnost, API komunikace, DOM ID a Kódování (`.agents/CODING_STANDARDS.md`)
1. **Povinný `apiFetch()` (`public/js/admin/core/api.js`)**:
   * V okenních modulech (`public/js/admin/windows/*.js`) je **zakázáno volat surový `fetch('/api/admin/...')`** (kontrolováno `npm.cmd run check`). Vždy používej `apiFetch(url, options)`, který automaticky přidává `X-Requested-With: fetch`, cache-buster `_t` a řeší `401` přesměrování.
2. **Povinný `escapeHtml()` proti XSS**:
   * Všechna uživatelská data vkládaná do `innerHTML` musí být obalena v `${escapeHtml(val)}`.
3. **Unikátnost a doménové prefixy HTML `id="..."`**:
   * Každé `id="..."` v HTML souborech musí být 100% unikátní (kontrolováno `npm.cmd run check`) a používat doménový prefix (`reg*`, `acc*`, `mail*`, `stat*`, `usr*`, `aud*`, `sync*`, `mgr*`).
4. **UTF-8 integrita**:
   * Všechny soubory ukládej výhradně v UTF-8 (používej `write_file` / `edit_file`). Přítomnost poškozeného znaku `\uFFFD` okamžitě shodí `npm.cmd run check`.

---

## 3. Windows 98 Retro UX Design System
1. **Výhradní použití `.win-*` tříd**:
   * `.win-window`, `.win-titlebar`, `.win-btn`, `.win-input`, `.win-select`, `.win-fieldset`, `.win-legend`, `.win-tabs`, `.win-table`, `.border-sunken`.
2. **Jedno okno = jedna funkce**:
   * Každé okno v administraci má svůj vyhrazený modul v `public/js/admin/windows/<okno>.js` a standardní ovládací prvky v `.win-titlebar-controls`.
3. **Žádné blokující `confirm()` při běžné práci s tabulkou**:
   * Běžné smazání řádku nebo úprava buňky proběhne ihned na 1 kliknutí s neblokující notifikací `showActionToast(text, type)`.

---

## 4. Golden Path: Jak vytvořit nebo vyčlenit modul Win98 okna
1. Vytvoř soubor `public/js/admin/windows/<nazev-okna>.js` (< 600 řádků).
2. Na začátku naimportuj core utility:
   ```js
   import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
   ```
3. Každou exportovanou funkci opatři krátkým JSDoc komentářem (`@param`, `@returns`) a na konci souboru vystav potřebné UI handlery na `window.*`.
4. Naimportuj modul v hlavním vstupním souboru a dopiš test do `test/*.test.js`.
