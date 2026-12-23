import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { getRequestBaseUrl } from '../src/auth.js';

test('OAuth v produkci ignoruje podvržené proxy hlavičky', () => {
  const previous = process.env.RAILWAY_ENVIRONMENT_NAME;
  process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  try {
    assert.equal(getRequestBaseUrl({
      protocol: 'https',
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    }), config.baseUrl);
  } finally {
    if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previous;
  }
});
