import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransporter, sendEmail, verifySmtp } from '../src/email.js';
import { getEmailConfig, saveEmailConfig } from '../src/db.js';

const RAILWAY_KEYS = ['RAILWAY_PUBLIC_DOMAIN', 'RAILWAY_ENVIRONMENT_NAME'];

const liveConfig = {
  simulationMode: false,
  smtpHost: 'smtp.example.invalid',
  smtpPort: 465,
  smtpUser: 'mc@example.com',
  smtpPass: 'app-pass'
};

test('Mimo Railway se skutečný e-mail nikdy neodešle', async (t) => {
  const saved = Object.fromEntries(RAILWAY_KEYS.map((k) => [k, process.env[k]]));
  const prevCfg = getEmailConfig();
  for (const k of RAILWAY_KEYS) delete process.env[k];

  t.after(() => {
    for (const k of RAILWAY_KEYS) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
    saveEmailConfig({ simulationMode: prevCfg.simulationMode, smtpUser: prevCfg.smtpUser, smtpPass: prevCfg.smtpPass });
  });

  await t.test('getEmailConfig() vynutí simulaci i při uloženém simulationMode = false', () => {
    saveEmailConfig({ smtpUser: 'mc@example.com', smtpPass: 'app-pass', simulationMode: false });
    assert.equal(getEmailConfig().simulationMode, true);
  });

  await t.test('createTransporter() s explicitní živou konfigurací vrátí simulaci', () => {
    assert.equal(createTransporter(liveConfig).isSimulation, true);
  });

  await t.test('sendEmail() s živou konfigurací jen simuluje', async () => {
    const res = await sendEmail({ to: 'nekdo@example.com', subject: 's', html: 'h', text: 't', config: liveConfig });
    assert.equal(res.simulated, true);
  });

  await t.test('verifySmtp() se lokálně nepřipojí k SMTP ani relay', async () => {
    const res = await verifySmtp(liveConfig);
    assert.equal(res.simulated, true);
  });

  await t.test('na Railway (RAILWAY_PUBLIC_DOMAIN) zůstává skutečný transport', () => {
    process.env.RAILWAY_PUBLIC_DOMAIN = 'mcadmin-test.up.railway.app';
    try {
      assert.equal(createTransporter(liveConfig).isSimulation, false);
    } finally {
      delete process.env.RAILWAY_PUBLIC_DOMAIN;
    }
  });
});
