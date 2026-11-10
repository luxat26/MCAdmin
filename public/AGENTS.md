# public/AGENTS.md – Pravidla pro Win98 Frontend & Veřejný formulář

Tento soubor definuje závazná pravidla pro agenty pracující v adresáři `public/` (`frontend-agent`, `qa-agent`).

## 1. Windows 98 Retro Design System
1. **Výhradní použití Win98 tříd**:
   * Používej `.win-window`, `.win-titlebar`, `.win-btn`, `.win-input`, `.win-select`, `.win-fieldset`, `.win-legend`, `.win-tabs`, `.win-table`, `.border-sunken`.
   * Barvy: Teal `#008080`, Navy `#000080`, Classic Gray `#c0c0c0` / `#dfdfdf`.
2. **Jedno okno = jedna doménová funkce**:
   * Nemíchej nesouvisející ovládací prvky do cizích oken. Každé okno má standardní ovládací prvky v `.win-titlebar-controls` (minimalizovat, maximalizovat, zavřít `×`).
3. **Okamžitá akce bez zdržujících dialogů**:
   * Při běžném mazání řádku v tabulce **nikdy nepoužívej `confirm()`**. Akce proběhne ihned na 1 kliknutí s neblokující toast notifikací (`showToast()`).

## 2. Bezpečnost a komunikace s API
1. **Ochrana proti XSS**:
   * Všechna uživatelská data vkládaná do `innerHTML` musí být povinně ošetřena funkcí `escapeHtml()`.
2. **CSRF hlavička**:
   * Každý mutující `fetch()` (`POST`, `PUT`, `PATCH`, `DELETE`) musí obsahovat hlavičku `'X-Requested-With': 'fetch'`.
3. **Sloupcová oprávnění v UI**:
   * UI dynamicky vykresluje pouze sloupce a moduly vrácené backendem pro daného administrátora. Nikdy nepředpokládej, že každý admin vidí všechny sloupce.

## 3. Modularita v `public/js/`
* Čisté Vanilla ES6+ bez externích frameworků a bez bundlovacího bloatwaru.
* Žádný nově vytvořený JS modul v `public/js/` nesmí překročit **600 řádků** (kontrolováno přes `npm.cmd run check`).
* Rozděluj logiku jednotlivých Win98 oken do samostatných ES modulů v `public/js/admin/windows/*.js` a sdílených helperů v `public/js/admin/core/*.js`.
