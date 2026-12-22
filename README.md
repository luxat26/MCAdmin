# 🪟 MCAdmin – registrace a provoz Mission Campu (Windows 98 Retro Edition)

Registrační systém pro **Mission Camp** (MC2026, MC2027): veřejná přihláška, lektorský portál a NFC kiosek pro účastníky, k tomu interní administrace ve stylu Windows 98 s oprávněními po sloupcích, číselníky, platbami, poštou, zálohami a synchronizací do Google Sheets.

**Stack:** Node.js 22+ (ESM), Express 5, vestavěná `node:sqlite` (WAL), Vanilla JS bez bundleru. Produkce běží na Railway (auto-deploy z `main`).

---

## 🚀 Rychlý start (Windows PowerShell)

```powershell
npm.cmd install
copy .env.example .env
npm.cmd start
```

- **Plocha administrace:** <http://localhost:3000/> (moduly `/admin`, `/studio`, `/databases`, `/catalogs`, `/nfc-kiosk`, `/service`)
- **Přihláška účastníka:** `http://localhost:3000/f/<slug>`
- **Lektorský portál:** <http://localhost:3000/lektori>
- **Karta účastníka / kiosek:** `http://localhost:3000/kiosk?uid=<kód>`

Na `localhost` nabízí přihlašovací obrazovka tlačítka pro rychlé přihlášení testovacími účty (`ALLOW_DEV_LOGIN=1`). Lokálně se e-maily vždy jen simulují.

---

## 🧪 Vývoj

| Příkaz | Co dělá |
| :--- | :--- |
| `npm.cmd test` | Všechny testy (izolovaný server na volném portu, vlastní DB). Cíleně: `npm.cmd test -- test/<soubor>.test.js` |
| `npm.cmd run check` | Architektonické kontroly (vrstvy, max 600 ř./modul, UTF-8, verze, charty) |
| `npm.cmd run map` | Přegeneruje mapu kódu `.agents/CONTEXT_MAP.md` |
| `npm.cmd run find -- <dotaz>` | Hledání definic a referencí |
| `npm.cmd run tickets -- dump` | Stažení produkčních ticketů do `scratch/tickets/` |
| `npm.cmd run backup` · `npm.cmd run seed` | Ruční záloha · demo data |
| `npm.cmd run check:google` | Ověření Google klíčů |

---

## 📚 Dokumentace

- [`CLAUDE.md`](CLAUDE.md) (= `GEMINI.md`) – pravidla projektu a workflow pro AI agenty.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) – jak se zapojit jako přispěvatel (Issue → PR, schválení a merge přes nezávislý `verify-agent`).
- [`TODOLIST.md`](TODOLIST.md) – aktuální stav a fronta úkolů.
- [`docs/STATE_OF_ART.md`](docs/STATE_OF_ART.md) – co aplikace umí a jak je nasazená.
- [`.agents/DECISIONS.md`](.agents/DECISIONS.md) – architektonická rozhodnutí (`ADR-001`–`ADR-010`), [`.agents/CODING_STANDARDS.md`](.agents/CODING_STANDARDS.md), [`src/AGENTS.md`](src/AGENTS.md), [`public/AGENTS.md`](public/AGENTS.md).
- [`docs/NAVOD-GOOGLE.md`](docs/NAVOD-GOOGLE.md) – nastavení Google OAuth, Sheets a Disku.
- [`CHANGELOG.md`](CHANGELOG.md) – historie verzí.

---

## 💾 Zálohy

Automaticky každou noc (`BACKUP_HOUR`, výchozí 3:00) a na vyžádání v *Servis → Zálohy*: snapshot SQLite + CSV + JSON v `backups/`, uchovávají se `BACKUP_RETENTION_DAYS` (výchozí 30) dní, při `0` se nemažou. Volitelně nahrání na Google Disk.
