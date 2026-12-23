import { test } from 'node:test';
import assert from 'node:assert/strict';
import { follow } from '../src/layer.js';

/** The top speed of a movement of `px` pixels spread over `ms`, on a screen of `hz`. */
function peak(px, ms, hz) {
  const dt = 1000 / hz;
  const frames = Math.max(1, Math.round(ms / dt));
  let v = [0, 0];
  let top = 0;
  for (let i = 0; i < frames + 60; i++) {
    const moved = i < frames ? px / frames : 0;
    v = follow(v, [0, (moved / dt) * 1000 / 1800], dt);
    top = Math.max(top, Math.abs(v[1]));
  }
  return top;
}

test('one notch of a wheel without smooth scrolling is a full push', () => {
  assert.equal(peak(100, 1, 60), 1);
});

test('the same movement gives the same speed on every screen', () => {
  const at60 = peak(400, 400, 60);
  for (const hz of [75, 120, 144, 240]) assert.ok(Math.abs(peak(400, 400, hz) - at60) < 0.02, `${hz} Hz`);
});

test('it dies down in about half a second, and all the way to zero', () => {
  let v = [0, 1];
  let ms = 0;
  while (v[1] !== 0) { v = follow(v, [0, 0], 1000 / 60); ms += 1000 / 60; }
  assert.ok(ms > 300 && ms < 1100, `${Math.round(ms)} ms`);
});

test('never faster than 1, in any direction', () => {
  const v = follow([0, 0], [3, -4], 16);
  assert.ok(Math.abs(Math.hypot(v[0], v[1]) - 1) < 1e-9);
  assert.ok(v[0] > 0 && v[1] < 0);
});
