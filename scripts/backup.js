// Ruční záloha z příkazové řádky:  npm run backup
import { createBackup } from '../src/backup.js';
import { config } from '../src/config.js';

const name = createBackup('manual');
console.log(`✔ Záloha vytvořena: ${config.backupDir}\\${name}`);
