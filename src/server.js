import path from 'node:path';
import express from 'express';
import { config, googleLoginConfigured, ROOT } from './config.js';
import { DB_FILE } from './db.js';
import { authRouter, loadUser } from './auth.js';
import { publicRouter } from './routes/public.js';
import { adminRouter } from './routes/admin.js';
import { seedDemoParticipantsIfEmpty } from './db/repos/kiosk.repo.js';
import { startSyncScheduler, sheetsStatus } from './sheets.js';
import { scheduleDailyBackup } from './backup.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.googleusercontent.com; connect-src 'self'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com"
  );
  if (_req.path.startsWith('/api') || _req.path.startsWith('/auth')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

app.use(loadUser);
app.use(authRouter);
app.use(publicRouter);
app.use('/api/admin', adminRouter);

const pub = path.join(ROOT, 'public');

// Nezávislý veřejný formulář pro účastníky (bez přístupu k internímu rozhraní)
app.get('/f/:slug', (_req, res) => res.sendFile(path.join(pub, 'participant.html')));
app.get('/r/:slug', (req, res) => res.redirect(`/f/${encodeURIComponent(req.params.slug)}`));

// Interní Win98 prostředí (plocha a editor formuláře na /) je zamčené pouze pro přihlášené vedoucí/adminy
app.get(['/', '/index', '/index.html'], (req, res) => {
  if (!req.user || req.user.status !== 'active') {
    return res.redirect('/admin');
  }
  res.sendFile(path.join(pub, 'index.html'));
});

app.get('/admin', (_req, res) => res.sendFile(path.join(pub, 'admin.html')));
app.get('/kiosk', (_req, res) => res.sendFile(path.join(pub, 'kiosk.html')));
app.use(express.static(pub, { index: false, extensions: ['html'] }));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Interní chyba serveru.' });
});

app.listen(config.port, '0.0.0.0', () => {
  if (config.seedDemoIfEmpty) {
    const seedRes = seedDemoParticipantsIfEmpty();
    if (seedRes.seeded) {
      console.log(`  Cloud Demo Seed: vloženi ${seedRes.count} demo účastníci (NFC: MC-A1B2C3D4, MC-DEMO2026)`);
    }
  }
  const s = sheetsStatus();
  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║          MC Registrace – server běží          ║');
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log(`  Formulář:        ${config.baseUrl}/`);
  console.log(`  Administrace:    ${config.baseUrl}/admin`);
  console.log(`  Databáze:        ${DB_FILE}`);
  console.log(`  Google login:    ${googleLoginConfigured() ? 'zapnuto' : 'NENASTAVENO – funguje testovací přihlášení (jen localhost)'}`);
  console.log(`  Google Sheets:   ${s.configured ? `zapnuto (každých ${s.intervalSeconds} s)` : 'NENASTAVENO – ' + s.reason}`);
  const next = scheduleDailyBackup();
  console.log(`  Další záloha:    ${next.toLocaleString('cs-CZ')}`);
  console.log('');
  startSyncScheduler();
});
