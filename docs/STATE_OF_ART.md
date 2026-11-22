# 🧭 MCAdmin – State of the Art Handover Snapshot (`docs/STATE_OF_ART.md`)

> **Poslední aktualizace:** 2026-11-22 (stav větve `main` po [PR #54](https://github.com/luxat26/MCAdmin/pull/54), commit `b7e748c` + rozšiřující Issue #55).  
> **Účel:** Rychlý start pro nový chat nebo nového agenta, který chce plynule navázat na aktuální produkční stav.

---

## 1. Produkční nasazení (Railway)

- **Live URL:** `https://mcadmin-web-production.up.railway.app`
  - Veřejný formulář: `/f/hlavni-2026`
  - Veřejný NFC kiosek + iPhone režim obsluhy: `/kiosk` (a `/kiosk?uid=<kod>`)
  - Interní Win98 plocha pro vedoucí: `/admin` a `/` (Studio formulářů)
- **Railway identifikátory:**
  - Project: `mcadmin` (`513affdd-ced8-4866-9990-b5ee40347416`)
  - Environment: `production` (`faeff17b-a8c6-4a93-9e04-b3ab888e9d6b`)
  - Service: `mcadmin-web` (`3d5b536f-79e5-45e5-8d4b-6b49dbe30672`)
- **Nasazený stav:** Auto-deploy z větve `main`, persistovaná SQLite databáze s 500 demo/test účastníky (vč. demo NFC visaček `MC-A1B2C3D4` a `MC-DEMO2026`), aktivní Google OAuth přihlášení a obousměrný Google Sheets Sync (15s interval).
- **Konfigurované env proměnné na Railway (jen názvy):** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SUPERADMIN_EMAILS`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SHEET_ID`, `GOOGLE_SHEET_TAB`, `SYNC_INTERVAL_SECONDS`, `AUTO_SEED_MIN_COUNT`.
- **Lokální server:** Vypnutý (testuje se přímo proti Railway nebo izolovaným test runnerem `npm.cmd test` na portu `3456`).

---

## 2. Architektura & Dual-Interface

### A. Veřejné rozhraní (Liquid Glass – Light/Dark přepínač `🌙` / `☀️`)
1. **Registrační formulář (`/f/:slug`)**
   - `public/participant.html`, `public/css/participant.css`, `public/js/participant.js`, `public/js/participant/accommodation-picker.js`, `public/js/participant/liquid-controls.js`.
   - Krokový průvodce, 100% Liquid Glass ovládací prvky (vlastní glass selecty, český kalendář, scrollbary), živá mapa lůžek s ochranou soukromí (`Jan N.`) a živou kalkulací ceny.
2. **NFC Kiosek & Karta účastníka (`/kiosk` a `/kiosk?uid=<kod>`)**
   - `public/kiosk.html`, `public/css/kiosk.css`, `public/js/kiosk.js`, `public/js/kiosk-staff.js`.
   - Pro účastníky (iPhone i Android): přiložení NFC karty otevře osobní kartu (pokoj, strava, workshopy, vzkaz — přísný GDPR whitelist `KIOSK_PUBLIC_FIELDS`, interní stavy jako `tshirt_picked_up_at` se nikdy nevystavují).
   - **iPhone Safari režim obsluhy (`kiosk-staff.js`)**: přihlášený uživatel s `canEditKiosk` / `superadmin` vidí nenápadné tlačítko `🛠️ Obsluha` (nebo jej zapne z `/admin` tlačítkem `📱 iPhone skener`). Po přiložení karty a klepnutí na horní iOS banner se místo veřejné karty okamžitě provede odbavení v aktivním režimu (*Dorazil*, *Trička* nebo vlastní režim) s barevnou výsledkovou kartou a live SSE propisem na PC.

### B. Interní rozhraní pro vedoucí (Windows 98 Retro – Fullscreen `100vw × 100vh`)
- **Bez spodní lišty a Start menu** (každé okno má čistý název modulu bez jména uživatele a jen zavírací `×`; odhlášení přes ikonu dvířek `🚪 Odhlásit` i okno `👤 Přihlášený uživatel` se zlatým rámečkem jsou pouze na hlavní ploše).
- **5 modulových ikon na ploše s 2-úrovňovými právy (`004_modular_permissions`):**
  1. **📝 Formulář a studio (`/`)**: Editor polí/otázek, živá mapa lůžek, náhled a editace záznamu dle ID (`accessStudio`, `canManageStudio`).
  2. **📁 Databáze**: Fullscreen správa formulářů/databází a Google Sheets tabů (`accessDatabases`, `canManageDatabases`).
  3. **🔐 Administrativa**: Registrace (tabulka bez duplicitního tlačítka `Detail` a bez horního tlačítka `E-mail` – otevírání karty dvojklikem, rozšiřitelná lišta přepínačů `#registrationsSwitchesBar` s přepínači `💬 Poznámky`, `🎨 Platby` a `✉️ Pošta` ukládanými do `localStorage`, globální nesynchronizovaná interní poznámka `internal_note` v 7. záložce karty `💬 7. Poznámka & Pošta` s přímým proklikem z bubliny `💬` i odznaku pošty `✉️`, autentické plovoucí Win98 hover náhledy `#winHoverTooltip`, barevné rozlišení plateb přes `src/domain/payment-status.js` + filtr `_payment_color`, filtr `_email_history` (`🚫 Ještě nedostali` / `✅ Už dostali`) v modálu `👁️ Sloupce`, stránkování `25/50/100/250/Vše` (`pageSize=all`), rychlá úprava buněk, pohledy, hromadný výběr, export CSV/Excel/Sheets), Statistika (7 podzáložek), Pošta + QR platby + podzáložka `📜 Historie` (`email-history.js`) + deduplikace `#emailSkipAlreadySent` (`accessAdmin` + detailní práva `canEmail` a sloupcová slepota `ADR-003`).
  4. **🪪 NFC Kiosek & Prezence**:
     - Moduly: `public/js/admin/windows/nfc-kiosk.js`, `nfc-scanner.js`, `kiosk-live.js`.
     - Horní přepínač: `📋 Seznam`, `✅ Dorazil`, `👕 Trička`, libovolné **vlastní režimy organizátorů** (tvorba/mazání jen `superadmin` / `canService`, kontrola platby i volitelného sloupce registrace) + tlačítko `🖥️ Kiosek`.
     - **1-tap mobilní párování (Android Chrome Web NFC)**: tlačítko `📡 Přiřadit NFC` vygeneruje `MC-XXXXXXXX`, zapíše NDEF URL `/kiosk?uid=...` (pro iPhone i Android), zavibruje, zobrazí zelenou fajfku a 4s foreground guardem zabrání okamžitému otevření zapsaného URL.
     - **Mobilní Master–Detail UI** (`<= 900px` čistý seznam → klik na jméno → detail na celou šířku s `← Zpět`).
     - **Real-time SSE synchronizace** (`GET /api/admin/kiosk/events` přes `src/services/kiosk-events.service.js`): okamžitý přenos pípnutí i úprav mezi mobily a PC (< 150 ms) bez ztráty fokusu v rozepsaných polích.
  5. **🛠️ Servis (`canService` / `superadmin`)**:
     - Samostatné fullscreen okno `public/js/admin/windows/service-window.js` + `service-logs.js`.
     - Záložky: **Log** (interní chybový log serveru, OAuth, Sheets, e-mailů a klientského JS s 1-click kopírováním), **Uživatelé** (2-úrovňový modál oprávnění; Root Owner `tomasekluksik@gmail.com` se zlatým rámečkem `.root-owner-frame` a úplnou ochranou před změnou/smazáním; vzájemná izolace běžných superadminů), **Sync** (Google Sheets), **Zálohy** (lokální + automatický upload na Google Disk přes `src/services/drive-backup.service.js` + generátor 500 demo účastníků `src/services/seed.service.js`), **Audit** (Time-Travel návrat změn `ADR-002`).

---

## 3. Databázové migrace (`src/db/migrations.js` na `main`)

1. `001_initial_schema` — základní tabulky (`registrations`, `forms`, `users`, `audit_log`, `kv`, `saved_views`, `sync_*`, `email_*`).
2. `002_nfc_kiosk` — `registrations.nfc_uid` (parciální unique index), `checked_in_at`, `kiosk_message`.
3. `003_service_error_logs` — `users.can_service`, tabulka `service_logs` + indexy.
4. `004_modular_permissions` — 2-úrovňová oprávnění v `users` (`access_admin`, `access_databases`, `access_studio`, `access_kiosk`, `can_manage_databases`, `can_manage_studio`, `can_edit_kiosk`).
5. `005_kiosk_modes` — `registrations.tshirt_picked_up_at`, tabulky `kiosk_modes` a `kiosk_mode_logs`.
6. `006_internal_notes` — `registrations.internal_note` (globální interní poznámka vedoucích v Administrativě bez synchronizace do Google Sheets a exportů).
7. `007_email_history` — tabulky `email_campaigns` a `email_logs` + indexy pro trackování hromadných kampaní a auto-potvrzení.

---

## 4. Kvalita, testy a invarianty

- **Verze na `main`:** `2.7.0` (PR #54, PR #56, PR #58, PR #60, PR #62).
- **Fitness Functions (`npm.cmd run check`):** ✅ **0 chyb** (74 JS souborů, 7 chart rolí, 98 zdrojových/doc souborů; 4 evidované legacy monolity: `src/routes/admin.js`, `src/sheets.js`, `public/js/admin.js`, `public/js/form.js`).
- **Automatizované testy (`npm.cmd test`):** ✅ **289 / 289 testů prošlo** (11 sad, izolovaná DB `data/test-runner.db` + `DISABLE_SHEETS_SYNC=1`).
- **Závazné normy pro další chat:** před úpravami vždy dodržet `GEMINI.md`, 4-vrstvou hierarchii (`ADR-004`), limit 600 řádků na nový/modulární soubor, `tx()` (`BEGIN IMMEDIATE`), `X-Requested-With: fetch` (CSRF), `escapeHtml()` (XSS), Zero-Bloat (žádné nové npm balíčky bez schválení).

---

## 5. Doporučené další kroky (Backlog)

1. **Provozní doladění dle testování na reálných telefonech** (Android Chrome + iPhone Safari + QR/NFC workflow).
2. **Postupná dekompozice zbývajících 4 legacy monolitů** (`src/routes/admin.js`, `src/sheets.js`, `public/js/admin.js`, `public/js/form.js`) do modulů pod 600 řádků.
3. **Google Disk OAuth zálohy**: jednorázové propojení cílové složky na Google Disku v okně **Servis → Zálohy** na produkční URL (pokud ještě nebylo kliknuto).
