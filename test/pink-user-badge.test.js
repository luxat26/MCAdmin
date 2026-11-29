import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PINK_USER_EMAIL, isPinkUser, applyRootOwnerBadge } from '../public/js/admin/core/api.js';

const readSource = (...parts) => fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8').replace(/\r\n/g, '\n');

function makeMockEl() {
  const classes = new Set();
  return {
    textContent: '',
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
  };
}

test('ticket #11: pastel pink name tag for one hard-coded user, appearance only', () => {
  assert.equal(PINK_USER_EMAIL, 'homolova.eliska3@gmail.com');
  assert.equal(isPinkUser({ email: ' Homolova.Eliska3@gmail.com ' }), true);
  assert.equal(isPinkUser({ email: 'pepik@test.local' }), false);
  assert.equal(isPinkUser(null), false);

  const el = makeMockEl();
  applyRootOwnerBadge(el, { name: 'Eliška', email: PINK_USER_EMAIL });
  assert.equal(el.textContent, `🌸 Eliška (${PINK_USER_EMAIL})`);
  assert.equal(el.classList.contains('pink-user-frame'), true);
  assert.equal(el.classList.contains('root-owner-frame'), false);

  // Switching to another user clears the pink frame; the root owner keeps the golden one.
  applyRootOwnerBadge(el, { name: 'Tomáš', email: 'tomasekluksik@gmail.com', isRootOwner: true });
  assert.equal(el.classList.contains('pink-user-frame'), false);
  assert.equal(el.classList.contains('root-owner-frame'), true);
  applyRootOwnerBadge(el, { name: 'Pepík', email: 'pepik@test.local' });
  assert.equal(el.textContent, 'Pepík (pepik@test.local)');
  assert.equal(el.classList.contains('pink-user-frame'), false);
});

test('ticket #11: users list and CSS use .pink-user-frame', () => {
  const users = readSource('public', 'js', 'admin', 'windows', 'users.js');
  assert.match(users, /isPinkUser\(u\)/);
  assert.match(users, /class="pink-user-frame">🌸/);

  const css = readSource('public', 'css', 'win98.css');
  const rule = css.match(/\.pink-user-frame\s*\{([^}]*)\}/);
  assert.ok(rule, '.pink-user-frame rule exists');
  assert.match(rule[1], /#fff0f6/);
  assert.match(rule[1], /#ffd6e8/);
  assert.match(rule[1], /#f4a6c8/);
  assert.match(rule[1], /#7a2e52/);
});
