// Ověří, že Google klíče v .env fungují:  npm run check:google
import fs from 'node:fs';
import { config, googleLoginConfigured } from '../src/config.js';
import { sheetsStatus, runSync } from '../src/sheets.js';

let ok = true;
console.log('\n== Google přihlášení (OAuth) ==');
if (googleLoginConfigured()) {
  console.log('✔ GOOGLE_CLIENT_ID a GOOGLE_CLIENT_SECRET jsou vyplněné.');
  console.log(`  Redirect URI, které musí být v Google Cloud: ${config.baseUrl}/auth/google/callback`);
  if (!config.superadminEmails.length) {
    ok = false;
    console.log('✘ SUPERADMIN_EMAILS je prázdné – nikdo se nestane superadminem.');
  } else console.log(`✔ Superadmin(i): ${config.superadminEmails.join(', ')}`);
} else {
  ok = false;
  console.log('✘ Chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.');
}

console.log('\n== Google Sheets (service account) ==');
const s = sheetsStatus();
if (!s.configured) {
  ok = false;
  console.log('✘ ' + s.reason);
} else {
  const key = JSON.parse(fs.readFileSync(config.serviceAccountFile, 'utf8'));
  console.log(`✔ Klíč nalezen, service account: ${key.client_email}`);
  try {
    const r = await runSync();
    console.log('✔ Synchronizace proběhla:', JSON.stringify(r.lastStats));
    console.log(`  Tabulka: ${s.sheetUrl}`);
  } catch (e) {
    ok = false;
    console.log('✘ ' + e.message);
    if (/permission|403/i.test(e.message)) console.log(`  → Nasdílej tabulku jako „Editor“ na: ${key.client_email}`);
    if (/not found|404/i.test(e.message)) console.log('  → Zkontroluj GOOGLE_SHEET_ID (část URL mezi /d/ a /edit).');
    if (/has not been used|disabled/i.test(e.message)) console.log('  → V Google Cloud zapni „Google Sheets API“.');
  }
}
console.log(ok ? '\nVšechno v pořádku 🎉\n' : '\nNěco chybí – viz výše a docs/NAVOD-GOOGLE.md\n');
process.exit(ok ? 0 : 1);
