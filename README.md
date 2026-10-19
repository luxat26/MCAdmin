# 🪟 MC Registrace 2026 (Windows 98 Retro Edition)

Registrační webový formulář s plnohodnotným administrativním rozhraním ve stylu Windows 95/98 (žádný liquid glass!), granulárními oprávněními po sloupcích pro jednotlivé administrátory, lokální SQLite databází, automatickými zálohami (SQLite + CSV + JSON) a obousměrnou synchronizací do Google Sheets.

---

## 🚀 Rychlý start

```powershell
# 1. Spuštění serveru
node src/server.js
```

Otevřete v prohlížeči:
- **Veřejný registrační formulář:** [http://localhost:3000/](http://localhost:3000/)
- **Administrace:** [http://localhost:3000/admin](http://localhost:3000/admin)

---

## 👥 Předpřipravené testovací účty

Na přihlašovací obrazovce v administraci (na `localhost`) se zobrazují tlačítka pro okamžité přihlášení jedním kliknutím:

| Účet | E-mail | Oprávnění a chování |
|---|---|---|
| 👑 **Superadmin** | `superadmin@test.local` | Vidí všech 22 sloupců, má přístup k záložkám **Uživatelé & Práva**, **Google Sheets Sync**, **Zálohy** a **Audit log**. Smí upravovat, exportovat i mazat. |
| 👤 **Pepík Novák** | `pepik@test.local` | Vidí **pouze 3 sloupce**: Jméno, Příjmení a E-mail. Nesmí upravovat, mazat ani exportovat data. Nevidí žádné jiné sloupce ani záložky správy. |
| 📦 **Jana Dvořáková** | `jana@test.local` | Vidí logistické sloupce (Vstupenka, Tričko, Strava, Alergie, Ubytování, Doprava). **Smí exportovat** do CSV/XLSX, ale nesmí buňky upravovat. |
| ⏳ **Nováček** | `novacek@test.local` | Stav `pending` (čeká na schválení). Po přihlášení vidí upozornění, že nemá přidělena žádná práva. |

---

## 📊 20 sbíraných polí + systémové sloupce

Všechna pole jsou definována na jediném místě v [`src/fields.js`](file:///c:/Users/Tom%C3%A1%C5%A1/Desktop/Projekty/MC/src/fields.js):

1. **Jméno** (`first_name`)
2. **Příjmení** (`last_name`)
3. **E-mail** (`email`)
4. **Telefon** (`phone`)
5. **Datum narození** (`birth_date`) – *označeno ⚠ jako citlivý údaj (GDPR)*
6. **Pohlaví** (`gender` – Muž, Žena, Jiné, Neuvádím)
7. **Ulice a č.p.** (`street`)
8. **Město** (`city`)
9. **PSČ** (`zip`)
10. **Organizace / škola** (`organization`)
11. **Typ vstupenky** (`ticket_type` – Standard, Student, VIP)
12. **Velikost trička** (`tshirt_size` – XS, S, M, L, XL, XXL)
13. **Strava** (`diet` – Bez omezení, Vegetarián, Vegan, Bezlepková)
14. **Alergie a omezení** (`allergies`) – *označeno ⚠ jako citlivý údaj (GDPR)*
15. **Ubytování** (`accommodation` – Ano / Ne)
16. **Doprava** (`transport` – Auto, Vlak, Autobus, Jiné)
17. **Nouzový kontakt – jméno** (`emergency_name`)
18. **Nouzový kontakt – telefon** (`emergency_phone`)
19. **Zdroj informace** (`referral`)
20. **Souhlas s focením** (`photo_consent` – Ano / Ne)
+ **Vytvořeno** (`created_at`) a **Souhlas GDPR** (`gdpr_consent`).

V databázi je již vygenerováno **500 realistických českých záznamů** (odpovídající věk, jména, města a reálná PSČ). Nová data lze kdykoliv přegenerovat příkazem:
```powershell
node scripts/seed.js
```

---

## 🔄 Napojení na Google Sheets a Google OAuth

Kompletní návod krok za krokem najdete v dokumentu:
👉 [`docs/NAVOD-GOOGLE.md`](file:///c:/Users/Tom%C3%A1%C5%A1/Desktop/Projekty/MC/docs/NAVOD-GOOGLE.md)

Pro otestování zadaných klíčů kdykoliv spusťte:
```powershell
node scripts/check-google.js
```

---

## 💾 Bezpečnostní zálohy

- **Automatické:** každou noc ve 3:00 ráno.
- **Na vyžádání:** tlačítkem v adminu nebo příkazem `node scripts/backup.js`.
- Každá záloha obsahuje:
  1. `database.sqlite` (konzistentní snapshot databáze)
  2. `registrace.csv` (normalizované CSV v kódování UTF-8 s BOM a oddělovačem `;` pro český Excel)
  3. `registrace.json` (strukturovaný JSON se schématem a všemi záznamy)
- Retence: 30 dní historie.

---

## 🧪 Testování

Systém obsahuje sadu automatických testů pokrývajících normalizaci, databázi, oprávnění, REST API i synchronizaci:
```powershell
npm test
```

Všechny existující záznamy v databázi lze jednorázově znormalizovat příkazem:
```powershell
npm run migrate:normalize
```

---

## 🛠️ Použité technologie
- **Backend:** Node.js (ESM), Express.js
- **Testy:** Nativní Node.js test runner (`node:test`, `node:assert`)
- **Databáze:** vestavěná `node:sqlite` (SQLite 3 v režimu WAL, žádné externí binární závislosti)
- **Knihovny:** `google-auth-library` (Google OAuth & Service Account), `exceljs` (XLSX export)
- **Frontend:** Vanilla HTML5, retro CSS Windows 95/98 theme, žádné bundlery, rychlé načítání.
