import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMatchPercent, isPerfectMatch } from './match-format.js';

test('only a perfect match is displayed as 100%', () => {
  assert.equal(formatMatchPercent(100, 1), '100.0%');
  assert.equal(formatMatchPercent(99.99, 1), '99.99%');
  assert.equal(formatMatchPercent(99.96, 1), '99.96%');
  assert.equal(formatMatchPercent(99.9996, 2), '99.99%');
  assert.equal(formatMatchPercent(99.999999, 2), '99.99%');
  assert.equal(formatMatchPercent(87.543, 1), '87.5%');
  assert.equal(isPerfectMatch(100), true);
  assert.equal(isPerfectMatch(99.99), false);
  assert.equal(isPerfectMatch(null), false);
});
