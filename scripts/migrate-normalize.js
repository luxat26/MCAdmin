import { db, tx, allRegistrations } from '../src/db.js';
import { normalizePhone, capitalizeTitle } from '../src/validate.js';
import { runSync } from '../src/sheets.js';

export async function migrateNormalize() {
  console.log('Spouštím normalizaci všech záznamů v databázi...');
  const rows = allRegistrations();
  let updatedCount = 0;

  tx(() => {
    const stmt = db.prepare(`
      UPDATE registrations
      SET first_name = ?, last_name = ?, email = ?, phone = ?, city = ?, zip = ?, emergency_name = ?, emergency_phone = ?
      WHERE id = ?
    `);

    for (const r of rows) {
      let changed = false;

      const fn = capitalizeTitle(r.first_name);
      if (fn !== r.first_name) changed = true;

      const ln = capitalizeTitle(r.last_name);
      if (ln !== r.last_name) changed = true;

      const em = (r.email || '').trim().toLowerCase();
      if (em !== r.email) changed = true;

      let ph = r.phone || '';
      const pNorm = normalizePhone(ph);
      if (pNorm.ok && pNorm.value !== ph) {
        ph = pNorm.value;
        changed = true;
      }

      const city = capitalizeTitle(r.city);
      if (city !== r.city) changed = true;

      let zip = r.zip || '';
      const zipDigits = zip.replace(/\s+/g, '');
      if (zipDigits.length === 5) {
        const zipFormatted = `${zipDigits.slice(0, 3)} ${zipDigits.slice(3)}`;
        if (zipFormatted !== zip) {
          zip = zipFormatted;
          changed = true;
        }
      }

      const emName = capitalizeTitle(r.emergency_name);
      if (emName !== r.emergency_name) changed = true;

      let emPhone = r.emergency_phone || '';
      const emPNorm = normalizePhone(emPhone);
      if (emPNorm.ok && emPNorm.value !== emPhone) {
        emPhone = emPNorm.value;
        changed = true;
      }

      if (changed) {
        stmt.run(fn, ln, em, ph, city, zip, emName, emPhone, r.id);
        updatedCount++;
      }
    }
  });

  console.log(`Normalizace dokončena: ${updatedCount} z celkem ${rows.length} záznamů bylo znormalizováno.`);

  if (updatedCount > 0) {
    console.log('Spouštím synchronizaci změn do Google Sheets...');
    const syncRes = await runSync();
    console.log('Synchronizace do Google Sheets dokončena:', syncRes.lastStats);
  }

  return { total: rows.length, updatedCount };
}

if (process.argv[1]?.endsWith('migrate-normalize.js')) {
  migrateNormalize()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Chyba při migraci:', err);
      process.exit(1);
    });
}
