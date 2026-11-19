// Vygeneruje testovací data: 500 registrací Mission Camp 2026 + testovací admin účty.
// Použití:  npm run seed            (500 registrací)
//           npm run seed -- --count=1000
import { FIELDS } from '../src/fields.js';
import { seedParticipants } from '../src/services/seed.service.js';

const count = Number(process.argv.find((a) => a.startsWith('--count='))?.split('=')[1] ?? 500);
const res = seedParticipants({ count, mode: 'replace', includeTestUsers: true });

console.log(`✔ Úspěšně vygenerováno ${res.count} reálných registrací Mission Camp 2026 (${FIELDS.length} polí).`);
console.log('✔ Testovací administrátorské účty: ' + res.testUsers.join(', '));
console.log('  Databáze byla inicializována s reálnými ubytovacími kapacitami, workshopy a stravou.');
