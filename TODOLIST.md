# 📋 MCAdmin – Přehled vývoje a GitHub Issues (`TODOLIST.md`)

Tento soubor slouží jako lidsky čitelné zrcadlo stavu projektu, otevřených i dokončených **GitHub Issues** a **Pull Requestů** v repozitáři [`luxat26/MCAdmin`](https://github.com/luxat26/MCAdmin).
> **Pravidlo pro agenty:** `spec-architect` sem zapisuje nově vytvořená Issues do sekce *Backlog / Rozpracováno* a `qa-agent` při každém PR přesouvá vyřešené Issue do sekce *Dokončeno* včetně odkazu na PR.

---

## ⏳ Aktuálně rozpracováno / Připraveno ve frontě (Active Sprint Backlog)

| Issue | Oblast / Agent | Název úkolu | Stav & Závislosti |
| :--- | :--- | :--- | :--- |
| *Později* | `backlog` | **[BACKLOG – POZDĚJI (k detailnímu vysvětlení od uživatele)]** 1) Intuitivnější filtrování a práce s daty · 2) Filtrování u vzkazů v modulu NFC Kiosek · 3) Zpětná vazba od uživatelů. | 🕒 Čeká na upřesnění zadání |

---

## 📋 Připraveno ve frontě (Backlog – Infrastruktura, bezpečnost a modularizace)

1. **Další fáze dekompozice `src/db.js` a `src/routes/admin.js`**:
   * Extrakce doménových repozitářů (`registrations.repo.js`, `forms.repo.js`, `users.repo.js`, `accommodation.repo.js`).
   * Extrakce zbývajících admin sub-routerů (`registrations.routes.js`, `forms.routes.js`, `users.routes.js`, `email.routes.js`).
2. **Další fáze dekompozice `public/js/admin.js`**:
   * Rozdělení na okenní ES6 moduly v `public/js/admin/windows/` (`registrations.js`, `stats.js`, `users.js`, `audit.js`, `sync.js`, `email.js`, `accommodation.js`) s využitím centrálního `adminState` (`public/js/admin/core/state.js`).

---

## 🏁 Dokončeno & Zamergováno (Completed)

| Issue / Release | Název úkolu | Pull Request | Výsledek & Testy |
| :--- | :--- | :--- | :--- |
| **Release `v2.3.0`** | **Multi-Agent GitHub Workflow, `AGENTS.md` hierarchie, CI/CD & Guardrails** | [PR #15](https://github.com/luxat26/MCAdmin/pull/15) | ✅ Merged (`155/155` testů OK) |
| [#16](https://github.com/luxat26/MCAdmin/issues/16) | **[ARCH/DB] Verze schématu a systém DB migrací (`src/db/migrations.js`)** | [PR #19](https://github.com/luxat26/MCAdmin/pull/19) | ✅ Merged (`159/159` testů OK, `src/db.js` pod 600 řádky) |
| [#17](https://github.com/luxat26/MCAdmin/issues/17) | **[ARCH/BE] Extrakce middleware oprávnění a modulárních sub-routerů v `src/routes/admin/`** | [PR #20](https://github.com/luxat26/MCAdmin/pull/20) | ✅ Merged (`164/164` testů OK) |
| [#18](https://github.com/luxat26/MCAdmin/issues/18) | **[ARCH/FE] Extrakce Win98 Core API & Toast modulu z `public/js/admin.js`** | [PR #21](https://github.com/luxat26/MCAdmin/pull/21) | ✅ Merged (`178/178` testů OK) |
| **Release `v2.4.0`** | **5 Pilířů proti driftu (`DECISIONS.md`, `CODING_STANDARDS.md`, `CHANGELOG.md`, 4-Layer Guardrails)** | [PR #22](https://github.com/luxat26/MCAdmin/pull/22) | ✅ Merged (`180/180` testů OK) |
| **Release `v2.5.0`** | **Charty rolí (`.agents/charters/`), `ADR-007`/`ADR-008`, limit 3 kol & kontrola chart** | [PR #23](https://github.com/luxat26/MCAdmin/pull/23) | ✅ Merged |
| **Release `v2.5.1`** | **Governance záplata, aliasy pro legacy skills a kontrola driftu symbolů** | [PR #24](https://github.com/luxat26/MCAdmin/pull/24) | ✅ Merged |
| [#25](https://github.com/luxat26/MCAdmin/issues/25) | **[ARCH/QA] Izolace testovacího běhu od živé DB a Google Sheets syncu** | [PR #28](https://github.com/luxat26/MCAdmin/pull/28) | ✅ Merged (`181/181` testů OK, živá DB netknuta) |
| [#26](https://github.com/luxat26/MCAdmin/issues/26) | **[SEC/AUTH] Zabezpečení dev-login endpointů proti přístupu přes Cloudflare Tunnel a proxy** | [PR #29](https://github.com/luxat26/MCAdmin/pull/29) | ✅ Merged (`197/197` testů OK) |
| [#27](https://github.com/luxat26/MCAdmin/issues/27) | **[SEC/INT] Ochrana CSV exportu proti Formula Injection v src/exporters.js** | [PR #30](https://github.com/luxat26/MCAdmin/pull/30) | ✅ Merged (`205/205` testů OK, sanitizace vzorců) |
| **Release `v2.5.2`** | **Bezpečnostní uzávěra & stabilizace (Izolace testů, Dev-Login Tunnel Guard, CSV Injection)** | [PR #28](https://github.com/luxat26/MCAdmin/pull/28), [PR #29](https://github.com/luxat26/MCAdmin/pull/29), [PR #30](https://github.com/luxat26/MCAdmin/pull/30) | ✅ Merged (`205/205` testů OK) |
| [#33](https://github.com/luxat26/MCAdmin/issues/33) | **[FEAT/BE] NFC Kiosek & Prezence – DB migrace, repozitář a API endpointy** | [PR #35](https://github.com/luxat26/MCAdmin/pull/35) | ✅ Merged (`222/222` testů OK, GDPR whitelist & Time-Travel) |
| [#34](https://github.com/luxat26/MCAdmin/issues/34) | **[FEAT/FE] NFC Kiosek terminál (/kiosk) a Win98 okno NFC Kiosek & Prezence** | [PR #36](https://github.com/luxat26/MCAdmin/pull/36) | ✅ Merged (`228/228` testů OK, `/kiosk` terminál & Win98 okno) |
| **Release `v2.6.0`** | **NFC Kiosek, Osobní karta účastníka (`/kiosk`) & Prezence (Check-in)** | [PR #35](https://github.com/luxat26/MCAdmin/pull/35), [PR #36](https://github.com/luxat26/MCAdmin/pull/36) | ✅ Merged (`228/228` testů OK) |
| [#38](https://github.com/luxat26/MCAdmin/issues/38) | **[FEAT/UI] Liquid Glass Public UI Redesign (`/f/:slug` & `/kiosk`) + Modularizace `participant.js`** | [PR #39](https://github.com/luxat26/MCAdmin/pull/39) | ✅ Merged (`232/232` testů OK, Light/Dark Glass, `accommodation-picker.js`) |
| **Release `v2.6.1`** | **Liquid Glass UI pro účastníky (`/f/:slug` & `/kiosk`) při zachování Win98 administrace** | [PR #39](https://github.com/luxat26/MCAdmin/pull/39) | ✅ Merged (`232/232` testů OK) |
| **Release `v2.6.2`** | **Oprava Google OAuth na Railway + Interní servisní chybový log (`canService`)** | [PR #44](https://github.com/luxat26/MCAdmin/pull/44) | ✅ Merged |
| **Liquid Glass Controls** | **100% Liquid Glass scrollbary, roletky, kalendář a ovládací prvky (`liquid-controls.js`)** | [PR #45](https://github.com/luxat26/MCAdmin/pull/45) | ✅ Merged |
| **Release `v2.7.0`** | **Modulární Win98 plocha, 2-úrovňová práva, Okno Servis (`service-window.js`), Google Drive zálohy & Seed 500** | [PR #46](https://github.com/luxat26/MCAdmin/pull/46) | ✅ Merged (`257/257` testů OK) |
| **Fullscreen Win98 UX** | **Odstranění spodní lišty/Start menu, fullscreen okna (`100vw × 100vh`) & okamžité paralelní otevírání** | [PR #47](https://github.com/luxat26/MCAdmin/pull/47) | ✅ Merged (`257/257` testů OK) |
| **NFC Kiosek stanoviště** | **Migrace `005_kiosk_modes`, 1-tap Web NFC párování, režimy Dorazil / Trička & vlastní režimy organizátorů** | [PR #48](https://github.com/luxat26/MCAdmin/pull/48) | ✅ Merged (`258/258` testů OK) |
| **Mobilní NFC UX** | **KPI v tlačítkách filtrů, Web NFC 4s anti-reopen guard + vibrace & mobilní Master–Detail UI** | [PR #49](https://github.com/luxat26/MCAdmin/pull/49) | ✅ Merged (`258/258` testů OK) |
| **NFC Live Sync (SSE)** | **Real-time synchronizace modulu NFC Kiosek přes `GET /api/admin/kiosk/events` (`kiosk-live.js`)** | [PR #50](https://github.com/luxat26/MCAdmin/pull/50) | ✅ Merged (`258/258` testů OK) |
| **iPhone skener & UI Copy** | **Režim obsluhy pro iPhone v Safari (`kiosk-staff.js`) + celowebový audit a zjednodušení textů** | [PR #51](https://github.com/luxat26/MCAdmin/pull/51) | ✅ Merged (`258/258` testů OK) |
| [#53](https://github.com/luxat26/MCAdmin/issues/53) | **[FEAT/ADMIN] Interní poznámky vedoucích, lišta přepínačů a barevné rozlišení plateb** | [PR #54](https://github.com/luxat26/MCAdmin/pull/54) | ✅ Merged (`271/271` testů OK, `006_internal_notes`, `payment-status.js`) |
| [#55](https://github.com/luxat26/MCAdmin/issues/55) | **[SEC/AUTH & QA] Root Owner (`superadmin^2`) pro `tomasekluksik@gmail.com`, ochrana superadminů, zlatý rámeček a zpřísnění `qa-agent` charty** | [PR #56](https://github.com/luxat26/MCAdmin/pull/56) | ✅ Merged (`278/278` testů OK, `isRootOwner`, `.root-owner-frame`, `qa-agent` normy) |
| [#57](https://github.com/luxat26/MCAdmin/issues/57) | **[FEAT/EMAIL & ADMIN] Historie e-mailů s trackováním, 3. switch Pošta, 7. záložka účastníka a filtr Ještě nedostali** | [PR #58](https://github.com/luxat26/MCAdmin/pull/58) | ✅ Merged (`288/288` testů OK, `007_email_history`, `email-history.js`) |
| [#59](https://github.com/luxat26/MCAdmin/issues/59) | **[UI/ADMIN] Sjednocení odhlášení a info o přihlášeném účtu pouze na hlavní plochu + čisté názvy oken modulů** | [PR #60](https://github.com/luxat26/MCAdmin/pull/60) | ✅ Merged (`288/288` testů OK, `#desktopUserWindow`, `#studioDesktopUserWindow`, čisté titulky) |
| [#61](https://github.com/luxat26/MCAdmin/issues/61) | **[UI/ADMIN] Win98 hover náhledy pro poznámku a poštu, přesměrování bubliny do 7. karty a stránkování Vše** | [PR #62](https://github.com/luxat26/MCAdmin/pull/62) | ✅ Merged (`289/289` testů OK, `#winHoverTooltip`, 7. karta, `pageSize=all`) |
| [#63](https://github.com/luxat26/MCAdmin/issues/63) | **[UI/CLEANUP] Odstranění zbytečných návodných popisků a vysvětlivek z UI** | [PR #64](https://github.com/luxat26/MCAdmin/pull/64) | ✅ Merged (`289/289` testů OK, čisté hover náhledy, zkrácené popisky UI, bez `#smtpPassHint`) |
| [#65](https://github.com/luxat26/MCAdmin/issues/65) | **[UI/UX] Intuitivní víceúsekové a chytré filtry sloupců + sjednocení lišty Registrací** | [PR #66](https://github.com/luxat26/MCAdmin/pull/66) | 🔍 `status:in-review` (`304/304` testů OK, `column-filters.js`, `multi-range-slider.js`, `filter-controls.js`, `📤 Export ▾`, přesun přepínačů) |
