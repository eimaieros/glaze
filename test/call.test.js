import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glaze, destroyAll, EFFECTS } from '../src/index.js';

test('on a server, or in a browser with no WebGPU, it does nothing', () => {
  const g = glaze('img');
  assert.equal(g.active, false);
  assert.deepEqual(g.elements, []);
  g.destroy();
  destroyAll();
});

test('a wrong effect or option throws on every machine, not only on those with a GPU', () => {
  assert.throws(() => glaze('img', { effect: /** @type {any} */ ('displac') }), /no effect called "displac"\. There is displace, reveal, rgb, bulge/);
  assert.throws(() => glaze('img', { effect: /** @type {any} */ ('toString') }), RangeError);
  for (const strength of [-0.1, 1.1, NaN, /** @type {any} */ ('0.5')]) assert.throws(() => glaze('img', { strength }), /strength must be a number from 0 to 1/);
  assert.throws(() => glaze('img', { scale: Infinity }), /scale must be a finite number/);
});

test('every option an effect has a default for reaches its shader', () => {
  for (const [name, { defaults, wgsl, extras = [] }] of Object.entries(EFFECTS)) {
    assert.match(wgsl, /u\.strength/, name);
    assert.deepEqual(Object.keys(defaults).filter((key) => key !== 'strength'), extras, name);
    extras.forEach((extra, i) => assert.ok(wgsl.includes(`u.opts.${'xyzw'[i]}`), `${name}: ${extra}`));
  }
});
