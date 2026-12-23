import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { getRequestBaseUrl } from '../src/auth.js';

test('OAuth v produkci ignoruje podvržené proxy hlavičky', () => {
  const previous = process.env.RAILWAY_ENVIRONMENT_NAME;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  delete process.env.NODE_ENV;
  try {
    assert.equal(getRequestBaseUrl({
      protocol: 'https',
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    }), config.baseUrl);
  } finally {
    if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previous;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test('OAuth v NODE_ENV production ignoruje podvržené proxy hlavičky', () => {
  const previousRailway = process.env.RAILWAY_ENVIRONMENT_NAME;
  const previousNodeEnv = process.env.NODE_ENV;
  delete process.env.RAILWAY_ENVIRONMENT_NAME;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(getRequestBaseUrl({
      protocol: 'https',
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    }), config.baseUrl);
  } finally {
    if (previousRailway === undefined) delete process.env.RAILWAY_ENVIRONMENT_NAME;
    else process.env.RAILWAY_ENVIRONMENT_NAME = previousRailway;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
