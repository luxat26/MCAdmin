// #268: Za edge proxy Railway musí req.ip nést IP klienta, jinak se IP rate-limity sčítají pro všechny návštěvníky.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ROOT, resolveTrustProxy } from '../src/config.js';

test('resolveTrustProxy(): Railway = 1 hop, lokálně loopback, TRUST_PROXY přebíjí', () => {
  assert.equal(resolveTrustProxy({}), 'loopback');
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production' }), 'loopback');
  assert.equal(resolveTrustProxy({ RAILWAY_ENVIRONMENT_NAME: 'production' }), 1);
  assert.equal(resolveTrustProxy({ RAILWAY_PUBLIC_DOMAIN: 'mc.up.railway.app' }), 1);
  assert.equal(resolveTrustProxy({ RAILWAY_PUBLIC_DOMAIN: 'mc.up.railway.app', TRUST_PROXY: '2' }), 2);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: 'true' }), true);
  assert.equal(resolveTrustProxy({ RAILWAY_ENVIRONMENT_NAME: 'production', TRUST_PROXY: 'false' }), false);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: ' loopback, 10.0.0.0/8 ' }), 'loopback, 10.0.0.0/8');
  assert.equal(resolveTrustProxy({ TRUST_PROXY: '   ' }), 'loopback');
});

test('server.js nastavuje trust proxy přes resolveTrustProxy()', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  assert.match(src, /app\.set\('trust proxy', resolveTrustProxy\(\)\)/);
  assert.doesNotMatch(src, /app\.set\('trust proxy', 'loopback'\)/);
});

async function ipsBehindProxy(trustProxy, forwardedFor) {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.get('/ip', (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const { port } = server.address();
    const ips = [];
    for (const xff of forwardedFor) {
      const r = await fetch(`http://127.0.0.1:${port}/ip`, { headers: { 'X-Forwarded-For': xff } });
      ips.push((await r.json()).ip);
    }
    return ips;
  } finally {
    server.close();
  }
}

test('Railway (1 hop): req.ip je klient, podvržený začátek X-Forwarded-For se ignoruje', async () => {
  // Edge proxy připojí skutečnou IP klienta na konec X-Forwarded-For; spojení do kontejneru jde z IP proxy.
  const trust = resolveTrustProxy({ RAILWAY_ENVIRONMENT_NAME: 'production' });
  const ips = await ipsBehindProxy(trust, ['203.0.113.7', '198.51.100.9', '1.2.3.4, 203.0.113.7']);
  assert.deepEqual(ips, ['203.0.113.7', '198.51.100.9', '203.0.113.7']);
  assert.notEqual(ips[0], ips[1], 'dva návštěvníci za proxy musí mít oddělený rate-limit');
});
