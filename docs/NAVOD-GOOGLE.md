# 📖 Podrobný návod: Napojení na Google Sheets a Google přihlášení (OAuth)

Tento návod vás provede krok za krokem získáním všech potřebných klíčů v **Google Cloud Console**, abyste mohli systém propojit s vaší Google tabulkou a umožnit týmu přihlašování přes Google účet.

---

## ČÁST 1: Napojení Google Sheets (Service Account)

Service Account (servisní účet) je virtuální robotický účet, který má vlastní e-mailovou adresu (např. `muj-robot@projekt-123.iam.gserviceaccount.com`). Webový server se pomocí jeho klíče prokazuje Googlu a zapisuje/čte řádky ve vaší tabulce.

### Krok 1.1: Otevřete Google Cloud Console
1. Jděte na [console.cloud.google.com](https://console.cloud.google.com/) a přihlaste se svým Google účtem.
2. V horní liště klikněte na výběr projektů a zvolte **Nový projekt** (New Project).
3. Zadejte název (např. `MC Registrace`) a klikněte na **Vytvořit** (Create).
4. Po vytvoření se ujistěte, že je tento projekt v horní liště vybraný.

### Krok 1.2: Povolte Google Sheets API
1. Do horního vyhledávacího pole zadejte **Google Sheets API**.
2. Klikněte na výsledek **Google Sheets API**.
3. Klikněte na modré tlačítko **Povolit** (Enable).

### Krok 1.3: Vytvořte Service Account
1. V levém menu (ikona ☰) otevřete **IAM a administrace** (IAM & Admin) → **Účty služeb** (Service Accounts).
2. Nahoře klikněte na **+ Vytvořit účet služby** (+ Create Service Account).
3. Vyplňte:
   - **Název účtu služby:** např. `sheets-sync`
   - **ID účtu služby:** vyplní se samo
4. Klikněte na **Vytvořit a pokračovat** (Create and continue).
5. Krok „Udělit přístup k projektu“ můžete přeskočit (není potřeba žádná role v projektu, protože přístup k tabulce mu udělíte přímo nasdílením v Google Sheets).
6. Klikněte na **Hotovo** (Done).

### Krok 1.4: Vygenerujte JSON klíč
1. V seznamu účtů služeb klikněte na nově vytvořený účet (nebo na 3 tečky na konci řádku).
2. Přejděte na záložku **Klíče** (Keys).
3. Klikněte na **Přidat klíč** (Add key) → **Vytvořit nový klíč** (Create new key).
4. Zvolte formát **JSON** a klikněte na **Vytvořit** (Create).
5. Do počítače se vám stáhne soubor (např. `mc-registrace-12345-abcdef.json`).
6. Tento soubor přejmenujte na `service-account.json` a uložte jej do složky projektu:
   `c:\Users\Tomáš\Desktop\Projekty\MC\credentials\service-account.json`
   *(pokud složka `credentials` neexistuje, vytvořte ji).*

### Krok 1.5: Vytvořte a nasdílejte Google Tabulku
1. Jděte na [sheets.google.com](https://sheets.google.com/) a vytvořte novou prázdnou tabulku (nebo použijte existující).
2. Pojmenujte ji např. `MC Registrace 2026`.
3. V pravém horním rohu klikněte na **Sdílet** (Share).
4. Do pole pro e-mail vložte e-mail vašeho service accountu (najdete ho uvnitř staženého JSON souboru u položky `"client_email"`, vypadá např. jako `sheets-sync@mc-registrace.iam.gserviceaccount.com`).
5. Nastavte roli na **Editor** a odškrtněte „Upozornit uživatele“ (je to robot, e-maily nečte).
6. Klikněte na **Sdílet**.

### Krok 1.6: Zkopírujte ID tabulky do `.env`
1. Podívejte se do adresního řádku prohlížeče, kde máte otevřenou tabulku:
   `https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0`
2. Část mezi `/d/` a `/edit` je **ID tabulky** (v příkladu výše `1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms`).
3. Otevřete soubor `.env` v kořenu projektu a vložte ID:
   ```env
   GOOGLE_SHEET_ID=1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms
   GOOGLE_SHEET_TAB=Registrace
   ```

---

## ČÁST 2: Google Přihlášení administrátorů (OAuth 2.0)

Umožňuje adminům kliknout na „Přihlásit se přes Google“. Kdokoliv se přihlásí, dostane se do stavu *Čeká na schválení* bez přístupu k datům, dokud mu superadmin nepřiřadí konkrétní sloupce.

### Krok 2.1: Nastavte obrazovku souhlasu (OAuth Consent Screen)
1. V Google Cloud Console otevřete levé menu ☰ → **Rozhraní API a služby** (APIs & Services) → **Obrazovka souhlasu OAuth** (OAuth consent screen).
2. Typ uživatele (User Type):
   - Máte-li firemní Google Workspace: zvolte **Interní** (Internal).
   - Jinak zvolte **Externí** (External).
3. Klikněte na **Vytvořit** (Create).
4. Vyplňte:
   - **Název aplikace:** `MC Registrace`
   - **E-mail podpory uživatelů:** váš e-mail
   - **Kontaktní informace vývojáře:** váš e-mail
5. Klikněte na **Uložit a pokračovat** přes všechny další kroky (Rozsahy i Testovací uživatelé) až na konec.

### Krok 2.2: Vytvořte OAuth klientské ID
1. V levém menu klikněte na **Přihlašovací údaje** (Credentials).
2. Nahoře klikněte na **+ Vytvořit přihlašovací údaje** (+ Create Credentials) → **ID klienta OAuth** (OAuth client ID).
3. **Typ aplikace:** zvolte **Webová aplikace** (Web application).
4. **Název:** `MC Web Client`.
5. V sekci **Autorizované identifikátory URI pro přesměrování** (Authorized redirect URIs) klikněte na **+ Přidat identifikátor URI**:
   - Vložte: `http://localhost:3000/auth/google/callback`
   *(Pokud později nasadíte web na veřejnou doménu, přidáte sem např. `https://registrace.mojedomena.cz/auth/google/callback`).*
6. Klikněte na **Vytvořit** (Create).

### Krok 2.3: Zkopírujte klíče do `.env`
Vyskočí okno s vašimi klíči. Zkopírujte je do souboru `.env`:
```env
GOOGLE_CLIENT_ID=1234567890-abcdefghijklmnopqrstuvwxyz.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-v1234567890abcdefghijklm
SUPERADMIN_EMAILS=vas.osobni.email@gmail.com
```
> [!IMPORTANT]
> Do proměnné `SUPERADMIN_EMAILS` zadejte svůj Google e-mail. Až se přes Google přihlásíte, systém vám automaticky přidělí roli **superadmin** se všemi právy.

---

## ČÁST 3: Ověření nastavení

Až budete mít klíče vyplněné, spusťte v terminálu jednoduchý diagnostický skript:

```powershell
npm run check:google
```

Tento skript:
1. Ověří platnost Google OAuth konfigurace.
2. Otestuje spojení s Google Sheets tabulkou přes service account.
3. Pokud najde problém (např. chybějící oprávnění, nenalezená tabulka, vypnuté API), vypíše přesnou radu, jak chybu opravit.

---

## ČÁST 4: Synchronizace databáze a Google Sheets

Jakmile skript hlásí `Všechno v pořádku 🎉`:
1. Spusťte server:
   ```powershell
   npm start
   ```
2. Otevřete v prohlížeči administraci: [http://localhost:3000/admin](http://localhost:3000/admin).
3. Otevřete **🛠️ Servis → Google Sheets Sync**.
4. Klikněte na **⚠️ Přepsat Sheets** (Force Push) – server založí chybějící listy, zapíše hlavičky a všechny registrace s jejich ID.
5. Od té chvíle běží jednosměrný sync **DB → Sheets** (od PR #87):
   - Každá změna v administraci (nová registrace, úprava, smazání) se do Sheets propíše při další synchronizaci (`SYNC_INTERVAL_SECONDS`).
   - Úpravy přímo v Sheets se do databáze **nestahují** a další sync je přepíše – data upravujte jen v administraci.
   - Řádky smazaných registrací sync z tabulky odstraní (`deleted_registrations`, `ADR-002`).
6. **Více ročníků:** ročník #1 bez vlastní tabulky používá `GOOGLE_SHEET_ID` (listy `Registrace` + `Workshopy`). Další ročník dostane vlastní tabulku: založte ji, nasdílejte e-mailu service accountu jako Editor a vložte odkaz ve **📁 Správě databází → ✏️ Upravit** (listy `Účastníci` + `Workshopy`). Ročník bez tabulky se nesynchronizuje.
