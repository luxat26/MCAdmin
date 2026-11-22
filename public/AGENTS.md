# public/AGENTS.md – Tahák pro Win98 Admin & Veřejné UI

> Čisté Vanilla JS ES6+ moduly bez bundleru (max **600 ř./modul**). Kód anglicky, UI a hlášky česky v UTF-8 (zákaz `\uFFFD`).

## 1. Pravidla Win98 Administrace (`public/admin.html`, `public/js/admin/**`, `public/css/win98.css`)
* **Sdílený stav (`ADR-005`):** veškerý stav mezi okny čti a měň přes `adminState` a `updateAdminState()` (`public/js/admin/core/state.js`).
* **`window.*` bridge:** každou funkci volanou z inline `onclick="..."` / `onchange="..."` vystav na `window.*` (v `core/index.js` nebo na konci modulu okna).
* **Povinný `apiFetch()`:** v `public/js/admin/windows/*.js` je surový `fetch('/api/admin...')` zakázán (`npm.cmd run check`). Vždy použij `apiFetch()` (`core/api.js`).
* **XSS & DOM ID:** každá hodnota v `innerHTML` přes `escapeHtml()`; každé `id="..."` v HTML musí být unikátní (`reg*`, `acc*`, `mail*`, `stat*`, `usr*`, `aud*`, `sync*`, `mgr*`, `kiosk*`).
* **Win98 UX:** používej `.win-*` třídy; běžné smazání řádku nebo rychlá úprava buňky probíhá ihned bez `confirm()` a s `showActionToast(text, type)`.

## 2. Veřejný formulář & Kiosek (`/f/:slug`, `/kiosk`)
* **Úplná izolace:** nikdy neimportuj nic z `public/js/admin/`. Používej veřejné endpointy (`/api/forms/:slug`, `/api/kiosk/lookup`, `POST /api/register`) s `_t=${Date.now()}` a lokálním `escapeHtml()`.
* **Chyby & responzivita:** validační chyby (vč. `409`) zobraz přímo v kartě česky bez `alert()`/`confirm()`; vždy ohlídej mobilní breakpointy i desktop.
