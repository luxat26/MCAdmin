import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, googleLoginConfigured, isProductionEnvironment, resolveTrustProxy, ROOT } from './config.js';
import { DB_FILE, db, getCurrentEditionFormId } from './db.js';
import { authRouter, loadUser, permissions } from './auth.js';
import { publicRouter } from './routes/public.js';
import { lecturerRouter } from './routes/lecturer.js';
import { programRouter } from './routes/program.js';
import { adminRouter } from './routes/admin.js';
import { seedDemoParticipantsIfEmpty } from './db/repos/kiosk.repo.js';
import { pruneStagedCatalogAttachments } from './db/repos/lecturer-portal.repo.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { pruneExpiredSessions } from './db/repos/users.repo.js';
import { seedParticipants } from './services/seed.service.js';
import { closeAllSseClients } from './services/kiosk-events.service.js';
import { startSyncScheduler, stopSyncScheduler, sheetsStatus, requestSync } from './sheets.js';
import { scheduleDailyBackup } from './backup.js';
import { getCatalogState } from './services/catalog-options.service.js';

getCatalogState(getCurrentEditionFormId());

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', resolveTrustProxy());

// Interní zachycení neočekávaných chyb procesu do servisního logu
process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error('[process] unhandledRejection:', err);
  insertServiceLog({
    level: 'error',
    source: 'system',
    message: `UnhandledRejection: ${err.message}`,
    details: err.stack || String(reason)
  });
});

process.on('uncaughtExceptionMonitor', (err) => {
  console.error('[process] uncaughtException:', err);
  insertServiceLog({
    level: 'error',
    source: 'system',
    message: `UncaughtException: ${err?.message || String(err)}`,
    details: err?.stack || String(err)
  });
});

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.googleusercontent.com; connect-src 'self'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com; base-uri 'self'; object-src 'none'"
  );
  if (_req.path.startsWith('/api') || _req.path.startsWith('/auth')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

app.use(loadUser);

// Automatický zachytávač HTTP chyb a selhání do interního servisního logu
app.use((req, res, next) => {
  let capturedErrorBody = null;
  const origJson = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && body.error) {
      capturedErrorBody = body;
    }
    return origJson(body);
  };

  res.on('finish', () => {
    const status = res.statusCode;
    const reqPath = req.originalUrl || req.url || '';
    if (status < 400) return;
    if (res.locals?.serviceLogged) return;
    if (capturedErrorBody?.code === 'RECIPIENT_COUNT_CHANGED') return; // běžný dotaz na počet před potvrzením rozesílky
    if (reqPath.startsWith('/api/client-error')) return;
    if (reqPath.startsWith('/auth/google')) return; // auth.js loguje detailně samo

    const isServerErr = status >= 500;
    const isAuthTrouble = reqPath.startsWith('/auth/') && status >= 400 && status !== 403;
    const isApiTrouble = reqPath.startsWith('/api/') && status >= 400 && status !== 401 && status !== 404;

    if (!isServerErr && !isAuthTrouble && !isApiTrouble) return;

    const actor = req.user ? `${req.user.name || req.user.email} <${req.user.email}>` : '';
    const source = reqPath.startsWith('/auth/') ? 'auth' : 'server';
    const message = capturedErrorBody?.error
      ? `HTTP ${status}: ${capturedErrorBody.error}`
      : `HTTP ${status} na ${req.method} ${reqPath}`;

    insertServiceLog({
      level: isServerErr ? 'error' : 'warn',
      source,
      method: req.method,
      path: reqPath,
      statusCode: status,
      actor,
      message,
      details: capturedErrorBody || ''
    });
  });

  next();
});

app.use(authRouter);
app.use(publicRouter);
app.use(lecturerRouter);
app.use(programRouter);
app.use('/api/admin', adminRouter);

const pub = path.join(ROOT, 'public');
// HTML stránky přes `root`: dotfile kontrola knihovny `send` se týká jen názvu souboru, ne cesty checkoutu (např. `.claude/worktrees/`).
const sendPage = (res, file) => res.sendFile(file, { root: pub });

// Nezávislý veřejný formulář pro účastníky (bez přístupu k internímu rozhraní)
// Bez parametru, aby stránku dostal i odkaz s poškozeným kódováním (/f/%ZZ) a sama řekla, že formulář nezná (#387).
app.get(/^\/f\/[^/]+\/?$/, (_req, res) => sendPage(res, 'participant.html'));
app.get('/r/:slug', (req, res) => res.redirect(`/f/${encodeURIComponent(req.params.slug)}`));
app.get('/lektori', (_req, res) => {
  const lecturerPage = path.join(pub, 'lecturer.html');
  if (fs.existsSync(lecturerPage)) return sendPage(res, 'lecturer.html');
  return res.status(404).type('text/plain; charset=utf-8').send('Lektorský portál se připravuje.');
});

// Interní Win98 prostředí: plocha na /, moduly na vlastních URL a editor formuláře na /studio
app.get('/studio', (req, res) => {
  if (!req.user || req.user.status !== 'active' || !permissions(req.user).accessStudio) {
    return res.redirect('/');
  }
  sendPage(res, 'index.html');
});

app.get(['/index', '/index.html'], (req, res) => {
  const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect('/studio' + qs);
});

app.get('/admin.html', (_req, res) => res.redirect('/'));

app.get(['/', '/admin', '/databases', '/catalogs', '/nfc-kiosk', '/service'], (req, res) => {
  if (req.path === '/' && req.query.form) {
    const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    return res.redirect('/studio' + qs);
  }
  sendPage(res, 'admin.html');
});

app.get('/kiosk', (_req, res) => sendPage(res, 'kiosk.html'));
// Pevné cesty (ne vstup uživatele): `dotfiles: 'allow'`, aby šly poslat i z checkoutu pod `.claude/worktrees/`.
const SHARED_MODULE_SEND = { dotfiles: 'allow' };
// Jádro podmíněné logiky (L0, bez závislostí) sdílené s prohlížečem – jeden zdroj pravdy (issue #121).
app.get('/js/shared/form-rules.js', (_req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'src', 'domain', 'form-rules.js'), SHARED_MODULE_SEND));
// Jádro ceníku (L0, bez závislostí) sdílené s prohlížečem – jeden zdroj pravdy (issue #122).
app.get('/js/shared/pricing.js', (_req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'src', 'domain', 'pricing.js'), SHARED_MODULE_SEND));
// Délka pobytu a jídla lektora (L0, bez závislostí) sdílené s lektorským portálem (issue #277).
app.get('/js/shared/lecturer-stay.js', (_req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'src', 'domain', 'lecturer-stay.js'), SHARED_MODULE_SEND));
// Rozvrh workshopů (L0, importuje jen lecturer-stay.js) – mapa dostupnosti a automatické rozvržení (issue #317).
app.get('/js/shared/workshop-planner.js', (_req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'src', 'domain', 'workshop-planner.js'), SHARED_MODULE_SEND));
// Párování plateb (L0, bez závislostí) sdílené s prohlížečem – formátování a rozdělení částek (issue #190).
app.get('/js/shared/payment-matching.js', (_req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'src', 'domain', 'payment-matching.js'), SHARED_MODULE_SEND));
// Výdej jídla (L0, importuje jen pricing.js) – výchozí den a jídlo podle času zařízení (issue #224).
app.get('/js/shared/kiosk-meals.js', (_req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'src', 'domain', 'kiosk-meals.js'), SHARED_MODULE_SEND));
app.use(express.static(pub, { index: false, extensions: ['html'] }));

app.use((err, req, res, _next) => {
  if (res.headersSent) return _next(err);
  if (err?.status === 413 || err?.statusCode === 413 || err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Požadavek je příliš velký.' });
  }
  if (err instanceof URIError || err?.type === 'entity.parse.failed' || err?.status === 400 || err?.statusCode === 400) {
    return res.status(400).json({ error: err instanceof URIError ? 'Neplatná URL adresa.' : 'Neplatný JSON v těle požadavku.' });
  }
  console.error(err);
  res.locals.serviceLogged = true;
  const actor = req.user ? `${req.user.name || req.user.email} <${req.user.email}>` : '';
  insertServiceLog({
    level: 'error',
    source: 'server',
    method: req.method,
    path: req.originalUrl || req.url || '',
    statusCode: 500,
    actor,
    message: err?.message || 'Interní chyba serveru.',
    details: err?.stack || String(err)
  });
  res.status(500).json({ error: 'Interní chyba serveru.' });
});

const server = app.listen(config.port, '0.0.0.0', () => {
  const prodEnv = isProductionEnvironment();
  const rawSeedRequested = Number(String(process.env.AUTO_SEED_MIN_COUNT || '').trim()) > 0
    || String(process.env.SEED_DEMO_IF_EMPTY || '').trim() === '1';
  if (prodEnv && rawSeedRequested) {
    console.warn('[server] AUTO_SEED_MIN_COUNT / SEED_DEMO_IF_EMPTY je v produkčním prostředí zablokován – data zůstávají beze změny.');
  }
  if (!prodEnv && process.env.NODE_ENV !== 'test') {
    if (config.autoSeedMinCount > 0) {
      const row = db.prepare('SELECT COUNT(*) AS n FROM registrations').get();
      const existingCount = Number(row?.n || 0);
      if (existingCount < 50) {
        const seedRes = seedParticipants({ count: config.autoSeedMinCount, mode: 'replace', actor: 'Cloud Seed' });
        requestSync(2000);
        console.log(`  Cloud Auto-Seed: vloženo ${seedRes.count} účastníků (původně ${existingCount})`);
      }
    } else if (config.seedDemoIfEmpty) {
      const seedRes = seedDemoParticipantsIfEmpty();
      if (seedRes.seeded) {
        console.log(`  Cloud Demo Seed: vloženi ${seedRes.count} demo účastníci (NFC: MC-A1B2C3D4, MC-DEMO2026)`);
      }
    }
  }
  const s = sheetsStatus();
  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║          MC Registrace – server běží          ║');
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log(`  Plocha:          ${config.baseUrl}/`);
  console.log(`  Studio:          ${config.baseUrl}/studio`);
  console.log(`  Administrativa:  ${config.baseUrl}/admin`);
  console.log(`  Databáze:        ${DB_FILE}`);
  console.log(`  Google login:    ${googleLoginConfigured() ? 'zapnuto' : 'NENASTAVENO – funguje testovací přihlášení (jen localhost)'}`);
  console.log(`  Google Sheets:   ${s.configured ? `zapnuto (každých ${s.intervalSeconds} s)` : 'NENASTAVENO – ' + s.reason}`);
  const next = scheduleDailyBackup();
  console.log(`  Další záloha:    ${next.toLocaleString('cs-CZ')}`);
  console.log('');
  startSyncScheduler();
  if (process.env.NODE_ENV !== 'test') {
    pruneStagedCatalogAttachments();
    pruneExpiredSessions();
    setInterval(() => {
      try { pruneStagedCatalogAttachments(); } catch {}
      try { pruneExpiredSessions(); } catch {}
    }, 6 * 3600_000).unref?.();
  }
});

let isShuttingDown = false;

function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[server] Graceful shutdown (${signal})...`);
  stopSyncScheduler();
  closeAllSseClients();

  const failsafe = setTimeout(() => {
    try { db.close(); } catch {}
    process.exit(0);
  }, 4000);
  if (typeof failsafe.unref === 'function') failsafe.unref();

  server.close(() => {
    clearTimeout(failsafe);
    try { db.close(); } catch {}
    process.exit(0);
  });
  server.closeIdleConnections?.();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
