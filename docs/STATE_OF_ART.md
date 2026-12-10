# 🧭 MCAdmin – State of the Art Handover Snapshot (`docs/STATE_OF_ART.md`)

> **Poslední aktualizace:** 2026-12-10 (release `v2.8.0`, stav po [PR #237](https://github.com/luxat26/MCAdmin/pull/237)).
> **Účel:** Rychlý přehled, co aplikace umí a jak je nasazená. Aktivní fronta a „co dál“ je v `TODOLIST.md`, mapa kódu v `.agents/CONTEXT_MAP.md`, pravidla v `CLAUDE.md`.

---

## 1. Produkční nasazení (Railway)

- **Live URL:** `https://mcadmin-web-production.up.railway.app` (auto-deploy z `main`).
- **Railway identifikátory:** Project `mcadmin` (`513affdd-ced8-4866-9990-b5ee40347416`) · Environment `production` (`faeff17b-a8c6-4a93-9e04-b3ab888e9d6b`) · Service `mcadmin-web` (`3d5b536f-79e5-45e5-8d4b-6b49dbe30672`). Tarif **Hobby** (v únoru 2027 plán přejít na **Pro**).
- **Data:** persistovaná SQLite (`node:sqlite`, WAL) se skutečnými registracemi ročníku **Mission Camp 2026** (~493 registrací) a nový ročník **MC2027** (25.–29. 3. 2027, převzatý z MC2026, lektorský portál otevřený; co zbývá nastavit je v `TODOLIST.md`).
- **Env proměnné na Railway (jen názvy):** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SUPERADMIN_EMAILS`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SHEET_ID` (tabulka ročníku #1; další ročníky mají vlastní tabulku u ročníku), `GOOGLE_SHEET_TAB`, `SYNC_INTERVAL_SECONDS`, `EMAIL_RELAY_URL`, `EMAIL_RELAY_SECRET`. Zatím **nenastaveno:** `PROGRAM_API_TOKEN` (API programu pro web, [#187](https://github.com/luxat26/MCAdmin/issues/187)). Railway sám nastavuje `RAILWAY_PUBLIC_DOMAIN` / `RAILWAY_ENVIRONMENT_NAME` (podle nich aplikace pozná produkci).
- **⚠️ Zálohy na Google Disk** zatím nejsou propojené (Servis → Zálohy).

### 📧 E-maily (stav od 2026-12-09)
- Railway Hobby **blokuje odchozí SMTP**, proto produkce posílá přes **Google Apps Script relay** ([PR #213](https://github.com/luxat26/MCAdmin/pull/213)): aplikace → HTTPS → `tools/email-relay.gs` (nasazený jako webová aplikace pod `missioncamp7@gmail.com`) → Gmail. Limit **~100 příjemců/den**; „Otestovat SMTP“ ukáže zbývající kvótu. Odesílatel „MC 2027 Tým“.
- Kód: `src/services/email-relay.js` (zapíná se `EMAIL_RELAY_URL` + `EMAIL_RELAY_SECRET`; SMTP údaje v nastavení musí zůstat vyplněné), heslo relay je ve Vlastnostech skriptu (`RELAY_SECRET`) a na Railway. Od února: Railway Pro → smazat `EMAIL_RELAY_*` → SMTP.
- **Kanály ([#246](https://github.com/luxat26/MCAdmin/issues/246)):** automatické e-maily z formulářů (potvrzení registrace, potvrzení a magic link lektora) jdou kanálem `forms` přes `EMAIL_RELAY_FORMS_*` (`forms.missioncamp@gmail.com`) s Reply-To na „E-mail odesílatele“; hromadné rozesílky a testovací e-mail kanálem `team` přes `EMAIL_RELAY_*` (`info.missioncamp@gmail.com`; nasazeno a ověřeno 2026-12-10, starý relay pod `missioncamp7@gmail.com` zatím ponechán jako záloha). Bez `EMAIL_RELAY_FORMS_*` jde vše přes jeden relay.
- **🔴 Pojistky:** mimo Railway kód vždy vynutí simulaci (`isRealEmailAllowed()` v `src/config.js`, [PR #216](https://github.com/luxat26/MCAdmin/pull/216)) – lokální server ani testy nikdy nepošlou skutečný e-mail. Každé skutečné odeslání vyžaduje výslovný souhlas uživatele (`CLAUDE.md` §1).

---

## 2. Veřejné rozhraní (barvy MC: `#FFD501` / `#364348` / `#191816`, světlý i tmavý motiv)

1. **Registrační formulář `/f/:slug`** (`participant.html`, `participant.js` + `public/js/participant/*`): krokový průvodce, mapa lůžek, živý výpočet ceny (`src/domain/pricing.js` sdílený s prohlížečem), karty workshopů z Číselníků, **podmínky formuláře** (`src/domain/form-rules.js`: skrýt pole/sekci, nastavit hodnotu, sleva; jen pro veřejný formulář), **sourozenecká sleva** (`src/domain/sibling-discount.js`, server ověřuje sourozence ve stejném ročníku).
2. **NFC kiosek `/kiosk`, `/kiosk?uid=<kod>`** (`kiosk.js`, `kiosk-day.js`, `kiosk-staff.js`, `kiosk-live-mail.js`): osobní karta účastníka s GDPR whitelistem; **zjednodušený režim** – jen dnešní den akce (před akcí první den, po akci poslední), přepínač 🗓️/📅 na zbytek akce; platba jen když není Zaplaceno/Přeplatek; iPhone režim obsluhy (`🛠️ Obsluha`), vzkazy z Pošty Live, rychlé odkazy, 🔐 Admin pro přihlášené organizátory, 👤 Guest mód (`/kiosk?guest=1`: odkazy + program dne bez osobních údajů) a 📶 offline karta na osobním mobilu (`kiosk-offline.js`, Service Worker `/kiosk-sw.js`).
3. **Lektorský portál `/lektori`** (`lecturer.js`, `public/js/lecturer/*`): formulář vykreslený ze **schématu upravitelného ve Form Studiu** (`src/domain/lecturer-portal-schema.js`), CS/EN, běží nad ⭐ aktuálním ročníkem, otevírá/zavírá se ve Studiu (uzavřený = 403). Potvrzení a odkaz na úpravu chodí e-mailem.
4. **API programu pro web `GET /api/program`** (`src/routes/program.js` + `src/domain/public-program.js`): jen povolená pole workshopů, Bearer `PROGRAM_API_TOKEN` (fail-closed), volat ze serveru webu, ne z prohlížeče.

---

## 3. Interní rozhraní (Windows 98, `admin.html` + `win98.css`)

- **Plocha `/`** s ikonami: 📝 Studio (`/studio`), 📁 Databáze (`/databases`), 📚 Číselníky (`/catalogs`), 🗓️ Rozpis místností, 🔐 Administrativa (`/admin`), 🪪 NFC Kiosek & Prezence (`/nfc-kiosk`), 🛠️ Servis (`/service`), O programu, 🚪 Odhlásit. URL modulů se synchronizují přes `replaceState`; přihlášení Google OAuth, oprávnění 2-úrovňová (`access*` / `can*`) + `canCatalogs`, `canPayments`.
- **📝 Form Studio** (`public/js/form/*`): jen editor (pole, vlastní otázky, mapa lůžek, pravidla, zdroje z Číselníků, schéma lektorského portálu). Výchozí je ⭐ aktuální ročník; lišta Ročník + Režim.
- **📁 Správa databází**: ročníky (`forms`) s daty akce (`event_start`/`event_end`) a vlastní Google Sheets tabulkou (`sheet_spreadsheet_id`), klon struktury do nového ročníku, 📥 Převzít z ročníku (ubytování, strava, trička, pole, pravidla), přepnutí ⭐ aktuálního ročníku (`superadmin`).
- **📚 Číselníky** (po ročnících, `catalogs.form_id`): virtuální tabulka **Workshopy po termínech** s detailem vizitky (termíny, místnosti, lektoři, `POST /api/admin/catalogs/workshop-detail` v jedné `tx()`), Lektoři, Místnosti, Časové bloky, strava, trička, ubytování; kaskáda přejmenování a Time-Travel. **Číselníky jsou natrvalo** (`catalogs_live = true`; návrat jen tag `pre-catalogs-2026-11-24` + záloha DB).
- **🗓️ Rozpis místností & přípravy**: obsazenost místností, lektoři, technika, nahrávání.
- **🔐 Administrativa** – záložky:
  - **Registrace**: tabulka s rychlou úpravou buněk, filtry (slider + textové čipy), pohledy, hromadný výběr, export CSV/Excel/Sheets, karta záznamu ze SSOT `src/fields.js`, interní poznámky, barvy plateb.
  - **Statistika**, **Pošta** (šablony s proměnnými, QR platby SPAYD, Historie, nastavení e-mailu), **Pošta Live** (vzkazy na kartu v kiosku s potvrzením přečtení).
  - **Platby**: import výpisu od účetní (xlsx bez VS, párování podle jména a částky – `src/domain/payment-matching.js`), náhled → zápis v jedné `tx()`, vrácení importu, ruční přiřazení, stavy `Nedoplatek`/`Přeplatek`, splatnost a upomínky. Odloženo: platby v EUR.
- **🪪 NFC Kiosek & Prezence**: seznam a párování karet (Android Web NFC), skener stanoviště, režimy Dorazil / Trička / vlastní, 🍽️ výdej jídla (den + S/O/V, `kiosk_meal_logs`), zvuk skeneru, 🔗 rychlé odkazy na kartě, živá SSE synchronizace mezi telefony a PC.
- **🛠️ Servis**: chybový log, tickety a zpětná vazba (`npm.cmd run tickets`), uživatelé a práva (Root Owner chráněný), Google Sheets sync, zálohy, Audit s Time-Travel obnovou.

---

## 4. Databázové migrace (`src/db/migrations*.js`)

`001_initial_schema` · `002_nfc_kiosk` · `003_service_error_logs` · `004_modular_permissions` · `005_kiosk_modes` · `006_internal_notes` · `007_email_history` · `008_live_mail` · `009_feedback_tickets` · `010_live_mail_read_receipts` · `011_catalogs` · `012_catalog_aliases` · `013_form_rules` · `014_custom_field_catalog_source` · `015_lecturer_portal` · `016_lecturer_portal_schema` · `017_payments` · `018_payment_templates` · `019_catalogs_per_form` (číselníky a lektorské účty po ročnících, `ADR-010`) · `020_edition_dates` · `021_kiosk_meal_logs` · `022_form_spreadsheet` · `023_lecturer_portal_no_help`.

---

## 5. Kvalita, testy a invarianty

- **Verze:** `2.8.0` (`CHANGELOG.md` se aktualizuje jen při releasu).
- **`npm.cmd run check`:** ✅ 0 chyb (283 JS souborů, 6 chart rolí, **0 legacy monolitů** – Fáze 4 dekompozice dokončena). Velké zůstávají jen `public/admin.html` a `public/css/win98.css`.
- **`npm.cmd test`:** ✅ **875 / 875** testů v 97 sadách; každý běh má dynamický port a vlastní DB `data/test-runner-<pid>.db`, `DISABLE_SHEETS_SYNC=1`, e-maily jen simulace / falešný relay. Spouštět přes PowerShell.
- **Lokální vývoj:** server na portu `3000` (`node --disable-warning=ExperimentalWarning src/server.js`) vlastní jen primární workspace `MC` na `main`; běží přes něj i Cloudflare tunel (`task-1463`, nikdy nezabíjet). Lokální `data/app.db` má simulaci e-mailů zapnutou a kód ji stejně vynucuje.
- **Závazné normy:** `CLAUDE.md` (Karpathy Guidelines, Lean Autopilot Tier 1/2 s nezávislým `verify-agent`), `ADR-001`–`ADR-010` v `.agents/DECISIONS.md`: 4 vrstvy `L0 → L1 → L2 → L3`, max 600 řádků na modul, každý zápis v `tx()`, audit + Time-Travel při mazání, nepovolené sloupce neopustí server, `X-Requested-With: fetch`, `escapeHtml()`, Zero-Bloat (bez nových npm balíčků bez souhlasu), kód anglicky / UI česky.

---

## 6. Otevřené body

Aktivní fronta, otevřená ověření na produkci a backlog jsou jen v [`TODOLIST.md`](../TODOLIST.md) (aby se nevedly na dvou místech).
