// Migrace 034 (#368): schránka s adresou v nastavení a heslem jen v Railway musí po nasazení dál posílat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, runMigrations } from '../src/db/migrations.js';
import { ownRelay } from '../src/domain/mail-channels.js';

const ENV = { EMAIL_RELAY_SECRET: 'team-env', EMAIL_RELAY_FORMS_SECRET: 'forms-env', EMAIL_RELAY_LECTURERS_SECRET: '' };
const only034 = MIGRATIONS.filter((m) => m.name === '034_relay_secrets_to_settings');

function setup(t, value) {
  const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV);
  const mem = new DatabaseSync(':memory:');
  mem.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  if (value !== undefined) mem.prepare("INSERT INTO kv VALUES ('email_config', ?)").run(value);
  t.after(() => {
    mem.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  const raw = () => mem.prepare("SELECT value FROM kv WHERE key = 'email_config'").get()?.value;
  return { run: () => runMigrations(mem, (fn) => fn(), only034), raw, write: (v) => mem.prepare("UPDATE kv SET value = ?").run(v) };
}

test('034: heslo z Railway se uloží k adrese v nastavení a schránka posílá i bez proměnných Railway', (t) => {
  const cfg = { senderName: 'Tým', simulationMode: false, relays: { team: { url: 'https://team.test/exec', replyTo: 'x@test.local' }, forms: { url: 'https://forms.test/exec', secret: 'own' }, lecturers: { url: 'https://lec.test/exec' } } };
  const { run, raw } = setup(t, JSON.stringify(cfg));
  assert.equal(ownRelay(cfg, 'team', ENV), null, 'bez migrace by schránka přestala posílat');
  run();
  const next = JSON.parse(raw());
  assert.deepEqual(next, { ...cfg, relays: { ...cfg.relays, team: { ...cfg.relays.team, secret: 'team-env' } } }, 'ostatní nastavení beze změny');
  assert.equal(ownRelay(next, 'team', {}).secret, 'team-env');
});

test('034: proběhne jen jednou, nová adresa bez hesla už heslo z Railway nedostane', (t) => {
  const { run, raw, write } = setup(t, JSON.stringify({ relays: { team: { url: 'https://team.test/exec' } } }));
  assert.equal(run().length, 1);
  const changed = JSON.stringify({ relays: { team: { url: 'https://jina.test/exec' } } });
  write(changed);
  assert.equal(run().length, 0);
  assert.equal(raw(), changed);
});

test('034: bez nastavení, s poškozenou hodnotou nebo bez adresy nic nezmění', (t) => {
  for (const value of [undefined, '{broken', 'null', '{}', JSON.stringify({ relays: { team: { replyTo: '' } } })]) {
    const { run, raw } = setup(t, value);
    run();
    assert.equal(raw(), value);
  }
});
