import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit } from '../src/fit.js';

const wide = { width: 600, height: 300 };
const square = { width: 200, height: 200 };

test('cover crops what sticks out', () => {
  assert.deepEqual(fit(wide, square, 'cover', '50% 50%'), {
    whole: { x: -100, y: 0, width: 400, height: 200 },
    seen: { x: 0, y: 0, width: 200, height: 200 },
  });
});

test('contain leaves bars, and only the picture counts as seen', () => {
  assert.deepEqual(fit(wide, square, 'contain', '50% 50%')?.seen, { x: 0, y: 50, width: 200, height: 100 });
});

test('fill stretches', () => {
  assert.deepEqual(fit(wide, square, 'fill', '50% 50%')?.whole, { x: 0, y: 0, width: 200, height: 200 });
});

test('none and scale-down never enlarge', () => {
  const small = { width: 50, height: 20 };
  for (const how of ['none', 'scale-down']) {
    assert.deepEqual(fit(small, square, how, '0% 0%')?.whole, { x: 0, y: 0, width: 50, height: 20 });
  }
  assert.deepEqual(fit(wide, square, 'scale-down', '50% 0%')?.whole, { x: 0, y: 0, width: 200, height: 100 });
});

test('object-position in every form getComputedStyle writes it', () => {
  const x = (/** @type {string} */ where) => fit(wide, square, 'cover', where)?.whole.x;
  assert.equal(x('0% 50%'), 0);
  assert.equal(x('100% 50%'), -200);
  assert.equal(x('-20px 50%'), -20);
  assert.equal(x('calc(100% - 20px) 50%'), -220);
  assert.equal(x('calc(50% + 20px) 0px'), -80);
});

test('nothing to show is null, not a rectangle of zero or NaN', () => {
  assert.equal(fit({ width: 0, height: 0 }, square, 'cover', '50% 50%'), null);
  assert.equal(fit(wide, { width: 0, height: 200 }, 'cover', '50% 50%'), null);
  assert.equal(fit(wide, square, 'none', '300px 0px'), null);
});
