# 🎫 Zadání z produkčních ticketů – prosinec 2026

> Zpracováno 2026-12-17 z otevřených ticketů `#33`–`#40` (`npm.cmd run tickets -- dump`). Každý úkol je připravený k rovnou implementaci: produktová rozhodnutí jsou udělaná a místa v kódu dohledaná (`file:line` platí pro `main` @ `bf821ce`). Když kód neodpovídá popisu, nehádej: komentář vlastníkovi v PR.
> **Postup:** `CONTRIBUTING.md` + `CLAUDE.md` §1–§2. Jeden úkol = jedna větev = jeden PR (`fix/ticket-39-…`, `feat/ticket-40-…`), u bugfixu nejdřív padající test. Ticket si při začátku přepni: `npm.cmd run tickets -- update <id> --status in_progress --note "Řeší PR …"`; po merge ho přepni na `resolved`.

## Přehled a pořadí

| # | Ticket | Úkol | Tier | Priorita | Závisí na |
| :-: | :--- | :--- | :-: | :-: | :--- |
| 1 | #39 | Moduly adminu se načítají 2× → v historii Pošty mizí seznam | 1 | P1 | – |
| 2 | #40 | Historie Pošty: zrušit horní lištu, hromadné mazání zaškrtnutím | 1 | P2 | #39 (stejný soubor) |
| 3 | #33 | Audit: stránkování, filtr, české názvy akcí, chybějící zápisy | 2 | P2 | – |
| 4 | #36 | Přihláška: cena vidět průběžně ve všech krocích | 1 | P2 | – |
| 5 | #37 | Lišta úloh: minimalizace oken a přepínání mezi nimi | 2 | P2 | – |
| 6 | #38 | Admin instalovatelný jako aplikace (PWA) | 1 | P3 | vlastní doména |
| 7 | #34 | Upozornění na „lektora“, který není v číselníku Lektoři | 2 | P3 | – |

---

## 1. Ticket #39 – moduly adminu se načítají dvakrát (P1, Tier 1)

**Projev (reprodukováno lokálně):** Administrativa → ✉️ Pošta → Historie → klik na kampaň v levém seznamu → seznam se vyprázdní na „Zatím nebyly odeslány…“ a počet spadne na (0). Detail vpravo se zobrazí správně.

**Příčina:** `public/admin.html:2465–2480` načítá moduly tagem `<script type="module" src="…?v=N">`, ale tytéž soubory importuje `public/js/admin.js` (a další moduly) **bez** `?v=N`. Jiná URL = jiný modul → vzniknou **dvě instance** s vlastním stavem. Seznam naplní instance importovaná z `windows/email.js`, ale `onclick="selectEmailHistoryCampaign(…)"` volá `window.selectEmailHistoryCampaign` z druhé instance s prázdným `emailHistoryState.campaigns` a ta seznam překreslí (`public/js/admin/windows/email-history.js:96–98`). Dvakrát se načítá 11 modulů: `core/index.js`, `nfc-kiosk.js`, `nfc-scanner.js`, `service-logs.js`, `feedback-tickets.js`, `service-window.js`, `email-history.js`, `live-mail-history.js` (navíc až 2 SSE spojení), `live-mail.js`, `users.js`, `stats.js`. Stejně je na tom veřejný kiosek: `public/kiosk.html:123` načítá `kiosk.js?v=12` a `public/js/kiosk-staff.js:5` importuje `./kiosk.js` bez query. Kontrola v konzoli prohlížeče:
```js
performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('email-history'))
// teď: [".../email-history.js?v=31", ".../email-history.js"]   po opravě: jen jedna URL
```

**Implementace:**
1. **Padající test** `test/module-single-instance.test.js` (statický, bez serveru): pro každou stránku `public/{admin,index,kiosk,lecturer,participant}.html` vezmi `src` z `<script type="module">`, od těchto vstupů projdi importy (`import … from './x.js'`, `import './x.js'`, `export … from './x.js'`, relativní cesty rozřešit vůči souboru). Cesty `/js/shared/*` přeskoč: server je posílá ze `src/domain/` (`src/server.js:157–167`), `public/js/shared/*.js` jsou jen re-exporty pro Node. Test selže, když je stejný soubor načten pod dvěma URL (stejná cesta, jiný query string); v hlášce vypiš soubor a obě URL.
2. **Smaž `<script>` tagy modulů, které už importuje jiný modul:**
   * `public/admin.html`: těch 11 výše. Zůstanou jen vstupy, které nikdo neimportuje (`kiosk-live.js`, `sync.js`, `backups.js`, `audit.js`, `admin.js`);
   * `public/kiosk.html:123`: tag `kiosk.js?v=12` (načte ho `kiosk-staff.js`). `CACHE_NAME` v `public/kiosk-sw.js:8` **neměnit**: SW je network-first a novou URL si uloží sám. Zvýšení by při aktivaci smazalo cache a do dalšího načtení online by offline karta nefungovala.

   Test z bodu 1 to potvrdí. Pořadí zbylých tagů neměň.
3. **Upravit testy, které tagy s `?v=` vyžadují** (jinak `npm.cmd test` spadne):
   * `test/admin-notes-payment-colors.test.js:512–513` a `test/smart-filters-toolbar.test.js:402–403` (`core/index.js?v=`): aserce smaž;
   * `test/kiosk_ui.test.js:597–598` (`nfc-kiosk.js?v=32`, `nfc-scanner.js?v=30`) a `test/kiosk.test.js:579` (`nfc-kiosk.js` v `admin.html`): aserce smaž, nebo je změň na kontrolu, že modul importuje `admin.js` / `core/index.js`;
   * `test/participant-lang.test.js:131` (`kiosk.js?v=12` v `kiosk.html`): změň na kontrolu `kiosk-staff.js` importuje `./kiosk.js`.

   Cache-buster `admin.js?v=` a `kiosk-staff.js?v=` zvyš o 1. Jinak `?v=` u modulů není potřeba (`express.static` posílá `Cache-Control: max-age=0` + ETag).
4. Ručně: Historie Pošty i Pošty Live → klik na kampaň, seznam zůstane; skript výše vrátí 1 URL; Kiosek (admin i `/kiosk` s kartou), Servis, Uživatelé a Statistika fungují; konzole bez chyb.

**Hotovo když:** nový test na `main` padá a po opravě prochází, klik v historii nemaže seznam, `npm.cmd run check` + `npm.cmd test` zelené.

---

## 2. Ticket #40 – Historie Pošty: pryč horní lišta, hromadné mazání (P2, Tier 1)

**Zadání:** V Pošta → Historie odstranit celý horní řádek („📜 Historie odeslaných kampaní (N)“, 🔄 Obnovit, 🧹 Smazat simulované). Do levého seznamu přidat zaškrtávátka, aby šlo smazat víc kampaní naráz. Dělat **až po mergi #39** (stejný soubor, jinak by zaškrtnutí žilo ve dvou instancích).

**Rozhodnutí:**
* Obnovit není potřeba: historie se načte při přepnutí na záložku (`public/js/admin/windows/email.js:34`) i po každém smazání.
* Smazat simulované zmizí úplně. Simulované kampaně jdou smazat zaškrtnutím (Vybrat vše). Osiřelý kód smazat.
* Lišta s výběrem je **uvnitř levého sloupce** a ukáže se jen tehdy, když je něco zaškrtnuté. Mazání bez `confirm()` (jako dnešní 🗑️ Smazat u jedné kampaně), výsledek přes toast.
* Pošta Live se neupravuje.

**Implementace:**
1. `public/admin.html:932–940`: smaž blok s nadpisem, `#emailHistoryTotalCount`, `#emailHistoryRefreshBtn` a `#emailHistoryClearSimBtn`. Kontejner `#email-subtab-history` (`:931`) nech.
2. `public/js/admin/windows/email-history.js`:
   * do `emailHistoryState` přidej `checkedIds: new Set()`;
   * `renderEmailHistoryCampaignsList()` (`:54`): odeber práci s `emailHistoryTotalCount`. Každá karta dostane vlevo `<input type="checkbox" class="email-history-check" data-campaign-id="…">` (zaškrtnutí podle `checkedIds`, `onclick="event.stopPropagation(); toggleEmailHistoryCheck(id, this.checked)"`, aby se kampaň neotevřela). Když je `checkedIds.size > 0`, vykresli nad kartami lištu `.email-history-bulkbar` (`position: sticky; top: 0`): zaškrtávátko **Vybrat vše**, popisek „Vybráno:“ + `<span class="badge-tag">N</span>`, tlačítko `🗑️ Smazat vybrané`;
   * nové funkce `toggleEmailHistoryCheck(id, checked)`, `toggleAllEmailHistoryChecks(checked)` a `deleteCheckedEmailHistoryCampaigns()` (POST na novou routu, toast „Smazáno N kampaní“, pak `checkedIds.clear()`, `loadEmailHistoryCampaigns()` a `window.loadRegistrations(false)` jako v `deleteEmailHistoryCampaign`, `:239`); zaregistrovat na `window`;
   * smaž `clearSimulatedEmailHistory` (`:257–271`) i jeho `window` export (`:375`);
   * po `loadEmailHistoryCampaigns()` vyhoď z `checkedIds` ID, která už v seznamu nejsou.
3. Backend:
   * `src/db/repos/email-history.repo.js`: nová `deleteEmailCampaigns(ids, actor)`: jedna `tx()`, `DELETE FROM email_campaigns WHERE id IN (…)` (logy smaže `ON DELETE CASCADE`), **jeden** záznam auditu `action: 'email_history_delete'`, note `Smazáno N e-mailových kampaní z historie (#1, #2, …)`. Vrací počet smazaných. Smaž `clearSimulatedEmailCampaigns` (`:224–240`) i jeho importy v `src/routes/admin/email.routes.js:20` a `test/email-history.test.js:15` (jinak test spadne už při importu);
   * `src/routes/admin/email.routes.js`: nová `POST /email/history/batch-delete` s `requireEmailPerm`, tělo `{ ids: number[] }`. Validace: pole kladných celých čísel, 1–500 položek, jinak 400 „Vyberte kampaně ke smazání.“. Odpověď `{ ok: true, deletedCount }`. Smaž routu `POST /email/history/clear-simulated` (`:378–381`).
4. CSS do `public/css/win98.css` k `.email-history-card` (`:1826`): `.email-history-card` jako flex s checkboxem vlevo a `.email-history-bulkbar` (šedé pozadí `--w98-gray`, spodní okraj, `z-index: 1`). Mobilní úpravy jen do `@media` na konci souboru (stačí-li, nepřidávat nic).
5. Testy `test/email-history.test.js`: testy `clear-simulated` (`:208`, `:356–410`) přepiš na `batch-delete`: smaže jen vybrané (ostatní zůstanou), 1 záznam v `audit_log`, 400 pro prázdné nebo nečíselné `ids`, 403 bez `canEmail`. Statická kontrola, že `admin.html` už neobsahuje `emailHistoryClearSimBtn` a `emailHistoryRefreshBtn`.

**Hotovo když:** horní řádek je pryč, zaškrtnutím 10 kampaní a jedním klikem se smažou všechny, klik na kartu dál otevírá detail, testy zelené.

---

## 3. Ticket #33 – audit nepokrývá všechny akce (P2, Tier 2)

**Zjištění:**
* `GET /api/admin/audit` vrací jen **1. stránku po 100** (`src/routes/admin/system.routes.js:124–128`) a okno nemá stránkování (`public/js/admin/windows/audit.js:13`). Skeny v kiosku a změny číselníků tak starší akce rychle vytlačí z dohledu. Hlavní důvod pocitu „audit není aktuální“.
* Sloupec Akce ukazuje surový kód (`payments_assign`, `catalog_change`…, `audit.js:49`); filtr ani hledání nejsou. Sloupec „ID registrace“ ukazuje interní `id`, ne číslo přihlášky.
* Do auditu se **nezapisuje**: přihlášení, nastavení splatnosti plateb, nastavení / odpojení / ruční nahrání zálohy na Google Disk, smazání záznamu auditu a promazání celého auditu, promazání servisního logu, změna stavu a smazání ticketu. Ruční záloha se zapisuje jako „Systém“ místo uživatele.

**A) Číselník akcí (L0, sdílený s prohlížečem)**
* Nový `src/domain/audit-actions.js` bez závislostí: `AUDIT_GROUPS` (pořadí pro select) a `AUDIT_ACTIONS = { code: { label, group } }`, funkce `auditActionLabel(code)` (neznámý kód vrátí sám sebe) a `auditActionsInGroup(group)`.
* V `src/server.js` vedle ostatních sdílených modulů (`:157–167`) přidat `app.get('/js/shared/audit-actions.js', …)` stejným vzorem.
* Skupiny a názvy:

| Skupina (`group`, label) | Kódy → český název |
| :--- | :--- |
| `registrations` Přihlášky | `create` Nová přihláška · `update` Úprava údaje · `delete` Smazání přihlášky · `conflict` Konflikt synchronizace · `revert` Vrácení akce · `rollback_point` Návrat v čase · `seed` Testovací data · `export` Export CSV/XLSX · `export_sheets` Export do Sheets · `view_sync_stopped` Ukončená synchronizace pohledu |
| `catalogs` Číselníky | `catalog_change` Změna číselníku · `catalog_cascade` Přepis hodnot v přihláškách · `catalog_attachment_share` Sdílení přílohy · `catalog_attachment_delete` Smazání příloh · `current_edition_change` Změna aktuálního ročníku |
| `forms` Formuláře | `form_create` Nový formulář · `form_update` Úprava formuláře · `form_delete` Smazání formuláře · `form_rules_update` Podmíněná logika · `custom_field_create` / `_update` / `_delete` Vlastní otázka: přidání / úprava / smazání |
| `lecturers` Lektoři | `lecturer_portal_schema` Úprava lektorského formuláře · `lecturer_portal_submit` Odeslání lektorem · `lecturer_portal_update` Úprava údajů lektorem · `lecturer_lookup_link_issued` Vydán odkaz lektorovi · `lecturer_lookup_token_promoted` Aktivován nový odkaz · `lecturer_token_rotated` Nový přístupový odkaz · `lecturer_account_deleted` Smazání lektora |
| `mail` Pošta | `email_bulk` Hromadná pošta · `email_autoconfirm` Automatické potvrzení · `email_test` Testovací e-mail · `email_lecturer_reminder` Upomínka lektorům · `email_template_save` / `_delete` Šablona: uložení / smazání · `email_config_update` Nastavení pošty · `email_history_delete` Smazání z historie · `email_history_clear_sim` Smazání simulovaných · `live_mail_bulk` Pošta Live · `live_mail_template_save` / `_delete` Šablona Live: uložení / smazání · `live_mail_message_delete` Smazání zprávy Live · `live_mail_history_delete` Smazání z historie Live |
| `kiosk` Kiosek | `kiosk_mode_scan` Sken v kiosku · `kiosk_mode_toggle` Ruční označení v kiosku · `kiosk_mode_create` / `_delete` Režim kiosku: vytvoření / smazání · `kiosk_meal` Výdej jídla · `kiosk_links_update` Odkazy kiosku |
| `payments` Platby | `payments_import` Import výpisu · `payments_assign` Přiřazení platby · `payments_ignore` Ignorování platby · `payments_revert` Vrácení importu · `payments_settings` Nastavení splatnosti *(nové)* |
| `users` Uživatelé | `login` Přihlášení *(nové)* · `user_signup` Nový účet · `user_approved` Schválení účtu · `user_permissions` Změna práv · `user_deleted` Smazání účtu |
| `system` Systém | `backup` Záloha · `drive_connect` Připojení Disku · `drive_settings` Nastavení Disku *(nové)* · `drive_disconnect` Odpojení Disku *(nové)* · `drive_upload` Nahrání zálohy na Disk *(nové)* · `force_push` Přepsání Sheets · `audit_delete` Smazání záznamu auditu *(nové)* · `audit_clear` Promazání auditu *(nové)* · `service_log_clear` Promazání servisního logu *(nové)* · `ticket_update` Změna ticketu *(nové)* · `ticket_delete` Smazání ticketu *(nové)* |

**B) Chybějící zápisy** (každý uvnitř `tx()` se zápisem, ADR-001; `actor` z routy přes `actorOf(req.user)`)
| Akce | Kde |
| :--- | :--- |
| `login` | `src/auth.js:234–237` v existující `tx()` po `upsertOAuthUser`: note `Přihlášení přes Google` (+ ` – čeká na schválení`, když `user.status === 'pending'`). Dev přihlášení (`handleDevLogin`) ne. |
| `payments_settings` | `savePaymentSettings` v `src/db/repos/payments.repo.js:23` dostane `actor` z routy `src/routes/admin/payments.routes.js:68`; note `Splatnost: X → Y dní`. |
| `drive_settings`, `drive_disconnect` | `updateDriveBackupSettings` / `disconnectDriveBackup` (`src/services/drive-backup.service.js:93`, `:128`) dostanou `actor`; audit ve stávající `tx()`. Volá je `src/routes/admin/system.routes.js:70` a `:85`. |
| `drive_upload` | jen ruční `POST /backups/:name/upload-drive` (`system.routes.js:94`): po úspěchu `tx(() => audit(…))` s názvem zálohy. Automatické nahrávání po noční záloze ne. |
| `backup` (actor) | `createBackupWithDriveSync(reason, actor = 'Systém')` (`src/backup.js:87`) → `createBackup` → audit na `:44` použije `actor`; ruční `POST /backups` předá uživatele. |
| `audit_delete`, `audit_clear` | `src/db/repos/audit.repo.js` (`deleteAuditEntry` `:101`, `clearAllAuditLogs` `:111`), ve **stejné** `tx()`. `audit_delete`: nejdřív načíst `action` a `ts` mazaného řádku, smazat, pak zapsat `Smazán záznam auditu #ID (akce, čas)`. `audit_clear`: N = `.run().changes` z `DELETE`, K = `COUNT(*)` **před** vložením nového záznamu; zapsat `Promazán audit log (smazáno N, ponecháno K záloh smazaných účastníků)` a vracet dál K (jinak by `kept` v odpovědi narostl o 1). Routy `system.routes.js` (`DELETE /audit/:id`, `DELETE /audit`) předají `actor`. |
| `service_log_clear` | `clearServiceLogs(actor)` (`src/db/repos/service-log.repo.js:259`): audit ve stejné `tx()` s počtem. |
| `ticket_update`, `ticket_delete` | V repu, ve stávající `tx()`: `updateFeedbackTicket` (`src/db/repos/feedback.repo.js:270`) použije jako actor už předávané `resolvedBy` (`feedback.routes.js:93–96`); `deleteFeedbackTicket` (`:311`) dostane `actor` z routy `feedback.routes.js:111`. `ticket_update` zapsat **jen při změně stavu** (změna samotné poznámky ne): note `Ticket #ID: stav new → resolved`. `ticket_delete`: `Smazán ticket #ID „předmět“`. Bez osobních údajů autora. |

**C) API a okno auditu**
* `queryAuditLogs` (`src/db/repos/audit.repo.js:19`) rozšířit o `actions: string[]` (`action IN (…)`) a `q` (`LIKE`). Číslo přihlášky přidat **poddotazem, ne JOINem**: `SELECT audit_log.*, (SELECT seq_id FROM registrations WHERE id = audit_log.registration_id) AS reg_seq_id FROM audit_log … ORDER BY audit_log.id DESC`. ⚠️ `JOIN registrations` se současným `SELECT *` by poslal klientovi všechny sloupce registrace (`maskAuditRows` řádek jen kopíruje, `src/domain/audit-visibility.js:73–93`) a `registrations.id` by přepsalo `id` auditu (ADR-003). `COUNT(*)` nechat bez poddotazu.
* `GET /audit` (`system.routes.js:122`) přijme `page`, `group` (→ `auditActionsInGroup`) a `q`; vrací dál `{ total, page, pages, rows }`. Hledání `q`: superadmin v `note`, `field` a `actor`; **ostatní jen v `actor` a `action`**. Poznámky obsahují jména a hodnoty skrytých sloupců, takže shoda v `note` by prozradila hodnotu, kterou `maskAuditRows` v zobrazení skryje (ADR-003).
* `public/admin.html:1455–1462` (hlavička okna auditu): `<select id="auditGroupFilter">` („Vše“ + skupiny), `<input id="auditSearch" class="win-input" placeholder="Hledat…">` (debounce 300 ms). Pod tabulku stránkování `◀ Předchozí` · `Strana X / Y` · `Další ▶` a „Záznamů:“ + `badge-tag`. Sloupec `ID registrace` přejmenovat na `Přihláška`.
* `public/js/admin/windows/audit.js`: stav `{ page, group, q }` v modulu, `loadAuditLog` skládá query, změna filtru vrací na stranu 1. V buňce akce `auditActionLabel(code)` s kódem v `title`. Barvy badge zůstávají. V buňce přihlášky `#${reg_seq_id}` (fallback interní `id`).

**Testy:** `test/audit-actions.test.js`: (1) **statická kontrola**, že každý kód `action: '…'` předaný do `audit(` / `insertAuditEntry(` v `src/**/*.js` má záznam v `AUDIT_ACTIONS` (hlídá, aby audit zůstal aktuální); (2) `GET /audit?group=payments` vrací jen platební akce a `?page=2` další stránku; (3) promazání auditu nechá záznam `audit_clear` a `kept` v odpovědi nezahrnuje nový záznam `audit_clear`; (4) `PUT /payments/settings`, `DELETE /service-logs` a `DELETE /feedback/:id` zapíší audit s uživatelem jako actor; (5) řádek z `GET /audit` nemá klíč `email` (ani jiný sloupec registrace) a omezený admin s `q` = hodnota skrytého sloupce nedostane shodu přes `note`.

**Mimo rozsah:** Time-Travel nálezy z `docs/AUDIT-2026-12.md` (P2 v `TODOLIST.md`), audit čtení dat (zobrazení, tisk).

---

## 4. Ticket #36 – přihláška: cena vidět průběžně (P2, Tier 1)

**Zjištění:** Živý výpočet ceny už existuje (`updateLivePriceTally`, `public/js/participant/accommodation-picker.js:327`, karta „💰 Předběžná cena“), jenže se vykresluje jen do `#livePriceBreakdownRoot` v posledním kroku „Platba & tričko“ (`public/js/participant.js:154`). V ostatních krocích účastník cenu nevidí. Výpočet i server zůstávají beze změny.

**Rozhodnutí:** plovoucí lišta ceny **dole na obrazovce ve všech krocích** (i v režimu jedné stránky): „💰 Předběžná cena **1 340 Kč**“ + tlačítko „Rozpis“, které rozbalí řádky položek nad lištou. Karta v posledním kroku zůstává. Lišta se skryje, když je celková cena 0 Kč, a zmizí s formulářem po odeslání.

**Implementace:**
1. `public/participant.html`: za `</form>` (`:85`), uvnitř `#activeFormView`, přidat `<div class="lg-price-dock" id="livePriceDock" hidden></div>` (v CSS i `.lg-price-dock[hidden] { display: none; }`, jinak `display` lišty atribut `hidden` přebije).
2. Nový modul `public/js/participant/price-dock.js`: `renderLivePriceDock({ total, items })` vykreslí lištu do `#livePriceDock` (formát částky stejný jako karta), stav rozbalení v proměnné modulu, tlačítko „Rozpis“ s `aria-expanded`. Texty přes `escapeHtml`.
3. `updateLivePriceTally` (`accommodation-picker.js:327`) po výpočtu vždy zavolá `renderLivePriceDock({ total, items })`, a to před `if (!root) return;` (`:365`).
4. Přepočet: posluchač `change` (`participant.js:173–179`) už přepočítává při každé změně pole a `input` (`:163–172`) průběžně u `priceFields`. Tady nic měnit netřeba. `renderWizardStepView` (`wizard-ui.js:151–153`) ať volá `updateLivePriceTally()` v každém kroku, ne jen ve finančním.
5. CSS v `public/css/participant.css` u `.lg-price-card` (`:881`): `.lg-price-dock { position: sticky; bottom: 12px; z-index: 5; }` ve stylu skleněných karet (`--glass-bg`, `--radius-pill`). Rozpis jako panel nad lištou. Na mobilu (`@media (max-width: 600px)`, `:1055`) celá šířka. Lišta nesmí zakrýt tlačítka Zpět / Další (ověřit na 375 px).

**Testy:** `test/participant-price-dock.test.js` (statický + falešný DOM jako `test/mobile-nav.test.js`): dock existuje v HTML, `renderLivePriceDock` vykreslí součet a skryje se při 0 Kč, `updateLivePriceTally` ho volá. Ručně: změna ubytování, jídel, trička a slev v kroku 1–4 hned mění částku v liště.

---

## 5. Ticket #37 – lišta úloh: minimalizace oken a přepínání (P2, Tier 2)

**Zadání:** Na mobilu (i na PC) nemuset okno zavírat křížkem, když chci přepnout např. z Číselníků do Administrativy. Okna jde minimalizovat a dole je lišta s otevřenými okny, mezi kterými se přepíná jedním klepnutím (jako hlavní panel ve Windows).

**Rozhodnutí:**
* Okna v liště: 📊 Administrativa (`#adminWindow`), 🛠️ Servis (`#serviceWindow`), 📁 Databáze (`#formsManagerModalBackdrop`), 📚 Číselníky (`#catalogsModalBackdrop`), 🖨️ Tiskárna (`#printCenterBackdrop`), 🗓️ Rozvrh workshopů (`#workshopPlannerBackdrop`), 📡 NFC Kiosek (`#kioskAdminModalBackdrop`). Studio (`/studio`) je samostatná stránka, do lišty nepatří.
* Každé z těch oken dostane v titulku tlačítko `_` (Minimalizovat) před `×`. **Minimalizace** okno skryje a nechá ho v liště se zachovaným stavem (žádné nové načtení dat). **×** okno zavře jako dnes a z lišty ho odebere.
* Klepnutí na tlačítko v liště: minimalizované okno obnoví a ostatní okna z lišty minimalizuje (vždy je vidět jedno okno, všechna jsou na celou obrazovku). Klepnutí na právě aktivní okno ho minimalizuje.
* Lišta je vidět jen po přihlášení a jen když je otevřené aspoň jedno okno. Výška 30 px na PC, 44 px na mobilu (`<= 900px`); okna se o ni zkrátí, nic nepřekrývá.
* Mobilní Zpět (`mobile-history.js`) funguje dál: minimalizace odebere krok historie (`dropNavStep`), obnovení ho přidá (`pushNavStep`). Zpět = zavřít jako dnes.

**Implementace:**
1. Nový `public/js/admin/core/taskbar.js` (import v `public/js/admin/core/index.js`):
   * `TASKBAR_WINDOWS = [{ key, elementId, icon, title }]` (7 oken výše);
   * `minimizeTaskWindow(key)`: nastaví `el.dataset.minimized = '1'` a skryje okno existující funkcí: admin `minimizeAdminWindow()`, servis `minimizeServiceWindowDom()`, ostatní `closeModal(elementId)` (`window-manager.js:283`, jen skryje a odebere krok historie, data nemaže);
   * `restoreTaskWindow(key)`: smaže `data-minimized`, minimalizuje ostatní viditelná okna z lišty a ukáže okno: admin `restoreAdminWindow()`, servis `openServiceWindowDom()`, ostatní `openModal(elementId)` (`:255`). **Nevolat** `openCatalogsWindow()` apod., ty znovu načítají data;
   * `syncTaskbarFromDom()`: projde 7 oken. Viditelné okno (`style.display` není `none`) je otevřené. Skryté s `data-minimized="1"` je minimalizované. Skryté bez příznaku je zavřené (odebrat z lišty). Pořadí tlačítek = pořadí otevření. Aktivní = viditelné okno s nejvyšším `style.zIndex`, jinak poslední otevřené. Pak vykreslí `#desktopTaskbar` a přepne na `body` třídu `has-taskbar`;
   * `MutationObserver` (`attributeFilter: ['style']`) na 7 oknech volá `syncTaskbarFromDom()` (s guardem `typeof MutationObserver`). Otevírací funkce modulů se tak upravovat nemusí;
   * `showDesktop()` (`window-manager.js:237`) má okna minimalizovat (nastavit `data-minimized`), ne zavřít;
   * export na `window`: `minimizeTaskWindow`, `restoreTaskWindow`.
2. `public/admin.html`: před konec `#desktopArea` přidat `<div id="desktopTaskbar" class="win-taskbar" role="toolbar" aria-label="Otevřená okna"></div>`. Do `.win-titlebar-controls` 7 oken (admin `:183`, servis `:1139`, Databáze `:1877`, Číselníky `:1978`, Tiskárna `:2013`, Rozvrh a Kiosek níže) přidat `<button type="button" class="win-btn-control" onclick="minimizeTaskWindow('<key>')" title="Minimalizovat">_</button>` před `×`.
3. `public/css/win98.css`: `.win-taskbar` (fixed dole, `--w98-gray`, horní světlý okraj, `z-index: 900`, pod dialogy s `1000`, nad okny), `.win-taskbar-btn` (styl `.win-btn`, max. šířka 160 px, text s výpustkou, aktivní = zamáčknutý `border-sunken`). `body.has-taskbar .win-window.main-admin-window` a `body.has-taskbar .win-window.fullscreen-workspace-window`: výška `calc(100vh - var(--taskbar-h)) !important`. Stávající pravidla mají `height: 100vh !important` (`win98.css:500–505` a mobilní `:2757–2760`), takže bez `!important` a vyšší specificity lišta zakryje spodek okna. `body.has-taskbar .win-modal-backdrop.fullscreen-modal-backdrop`: `bottom: var(--taskbar-h)`. `--taskbar-h: 30px` na PC; mobilní `44px` a `100dvh` **jen do `@media` na konci souboru** (`test/mobile-ui.test.js`).
4. Odhlášení (login obrazovka viditelná) lištu skryje.

**Testy:** `test/taskbar.test.js` nad falešným `window`/`document` (vzor `test/mobile-nav.test.js`): otevřít → v liště; minimalizovat → skryté a v liště; obnovit → viditelné, ostatní minimalizované; `×` → pryč z lišty; na mobilní šířce minimalizace odebere a obnovení přidá krok historie. Ručně na mobilní šířce (DevTools → Device Mode, lokálně rychlé přihlášení `devSwitchTo()`): Číselníky → `_` → Administrativa → lišta → Číselníky zpět ve stejném stavu (vybraná tabulka zůstala).

---

## 6. Ticket #38 – admin instalovatelný jako aplikace (P3, Tier 1)

**Zadání:** Admin si přidat na plochu telefonu (a PC) a spouštět ho jako aplikaci bez lišty prohlížeče, bez Google Play.

**Rozhodnutí:** PWA jen pro interní prostředí (`/` = plocha adminu a `/studio`). Bez offline režimu a bez cache (admin bez sítě nedává smysl). Kiosek má vlastní Service Worker a nemění se. ⚠️ Instalace je vázaná na doménu: **uživatelům ohlásit až po přepnutí na `mcadmin.missioncamp.cz`**, jinak by aplikaci instalovali dvakrát. Merge může být dřív.

**Implementace:**
1. `public/manifest.webmanifest`: `name: "MCAdmin – Mission Camp"`, `short_name: "MCAdmin"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `background_color: "#008080"`, `theme_color: "#000080"`, `lang: "cs"`, ikony `/img/app-icon-192.png` (192×192), `/img/app-icon-512.png` (512×512) a `/img/app-icon-maskable-512.png` (`purpose: "maskable"`).
2. Ikony: tmavomodré pozadí `#000080`, bílé tučné „MC“. U maskable verze obsah ve středních 80 %. Vyrobit jednorázově v prohlížeči přes `<canvas>` → `toBlob()` → uložit PNG do `public/img/` (žádný npm balíček).
3. `public/admin.html` a `public/index.html` do `<head>`: `<link rel="manifest" href="/manifest.webmanifest">`, `<meta name="theme-color" content="#000080">`, `<link rel="apple-touch-icon" href="/img/app-icon-192.png">`, `<meta name="apple-mobile-web-app-capable" content="yes">`, `<meta name="apple-mobile-web-app-title" content="MCAdmin">`.
4. Ověřit v Chrome DevTools → Application → Manifest, že „Installability“ nehlásí chybu. Kdyby Chrome vyžadoval Service Worker: minimální `public/app-sw.js` jen s `install` / `activate` (`skipWaiting`, `clients.claim`) **bez `fetch` handleru a bez cache**, registrovaný z `public/js/admin.js` s `scope: '/'`. Kiosk SW (`scope: '/kiosk'`) má přednost díky užšímu scope.
5. `express.static` posílá `.webmanifest` jako `application/manifest+json`: ověřit `curl -I`.

**Testy:** `test/pwa-manifest.test.js`: manifest je platný JSON s povinnými klíči, ikony existují a mají rozměry podle názvu (šířka a výška z hlavičky PNG IHDR, bajty 16–23), obě HTML odkazují manifest. Ručně: Android Chrome → „Nainstalovat aplikaci“, spustit, přihlásit se přes Google, aplikace zůstane bez lišty prohlížeče.

---

## 7. Ticket #34 – upozornění na „lektora“, který není v číselníku (P3, Tier 2)

**Zadání (nápad, autor sám píše, že stačí řešit individuálně):** Kdo se v přihlášce označí za lektora workshopu (a dostane slevu), může lhát.

**Rozhodnutí:** Přihlášku **neměnit** (žádné ověřování ani výběr workshopů pro účastníka). Místo toho dát organizátorům v adminu značku k ruční kontrole:
* „Tvrdí, že je lektor“ = `team_role` **začíná** na `Mám workshop` **nebo** `participant_group` začíná na `Jsem lektor workshopu` (`src/fields.js:259`, `:305`). Porovnávat začátek textu přes `fold()` (`src/validate.js:193`): texty voleb jsou podle ročníku editovatelné a částka (`-200 Kč`) se může změnit.
* „Nalezen“ = e-mail přihlášky (ořezaný, malými písmeny) se shoduje s e-mailem účtu některého lektora z číselníku Lektoři **stejného ročníku**, nebo `fold(first_name + ' ' + last_name)` (ořezané, mezery sjednocené) se shoduje s `fold(name)` lektora. Pozor: číselník Lektoři **nemá sloupec e-mail** (jen `name`, `src/domain/catalog-seed.js:131–136`). E-maily jsou v tabulce `lecturer_accounts` přes `lecturer_row_id`.
* Tvrdí a není nalezen → v tabulce Registrace u čísla přihlášky ⚠️ s tooltipem „Není v číselníku Lektoři“.

**Implementace:**
1. L0 `src/domain/lecturer-claim.js`: `isLecturerClaim(reg)`, `buildLecturerIndex(lecturerRows)` (množina e-mailů a normalizovaných jmen) a `isUnverifiedLecturer(reg, index)`. Vše čisté funkce.
2. L2 `src/services/registrations-query.service.js`: index lektorů **podle `r.form_id`** a v mezipaměti `Map` na požadavek, stejně jako `siblingRowsByForm` (`:223–230`). `/registrations?formId=all` totiž vrací více ročníků. Když `findCatalog` vrátí `null` (ročník bez číselníku Lektoři), příznak nepřidávat. Index ročníku:
   * `findCatalog('lecturers', { formId })` + `listRows(catalog.id)` (`src/db/repos/catalogs.repo.js:95`, `:124`), jméno z `row.data.name`;
   * e-maily přes `listLecturerEmailsByRowIds(rowIds)` (`src/db/repos/lecturer-portal.repo.js:134`, vrací `Map<rowId, email>`; stejně ho používá `catalogs.routes.js:175`).

   V `projectRegistrations` (`:215`) přidat odvozený příznak `lecturer_unverified: true` vedle `sibling_warning` (`:251`). `isLecturerClaim` vyhodnocovat **jen ze sloupců, které jsou v `cols`**. Kdo vidí jen `participant_group`, nesmí dostat příznak kvůli skrytému `team_role`, jinak by příznak prozradil skrytou hodnotu. Ze zdrojového řádku se smí číst `email`, `first_name` a `last_name` i bez práva na ně, ven ale jde jen boolean (ADR-003).
3. `public/js/admin/windows/registrations-grid.js`: v buňce s číslem přihlášky ⚠️ (`title="Není v číselníku Lektoři"`), když `row.lecturer_unverified`. Žádná žlutá poznámka ani alert.
4. Testy `test/lecturer-claim.test.js`:
   * jednotky L0: e-mail bez ohledu na velikost písmen, jméno bez diakritiky, změněná částka v textu volby, žádný nárok → false;
   * API: omezený admin s `team_role` dostane příznak, ale ne skrytý `email`; bez `team_role` i `participant_group` příznak nedostane; kdo vidí jen `participant_group`, nedostane příznak kvůli nároku ve skrytém `team_role`;
   * lektor s e-mailem v `lecturer_accounts` → bez příznaku.

**Mimo rozsah:** změna veřejného formuláře, automatické odebrání slevy.
