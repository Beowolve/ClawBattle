import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG } from 'pngjs';
import { scoreAttempt } from './scorer.js';
import { formatMatchPercent } from './match-format.js';

const width = 400;
const height = 300;
const codeLength = 100;

function renderWithDifferences(diffPixels) {
  const image = new PNG({ width, height });
  image.data.fill(255);
  for (let pixel = 0; pixel < diffPixels; pixel++) {
    image.data.fill(0, pixel * 4, pixel * 4 + 3);
  }
  return PNG.sync.write(image);
}

const target = renderWithDifferences(0);

test('perfect scores match the cssbattle.dev reference values for target 269', () => {
  for (const [length, expected] of [[165, 683], [160, 687.05], [153, 693.06]]) {
    assert.equal(scoreAttempt(target, target, length).score, expected);
  }
});

test('colour tolerance matches the cssbattle.dev reference cases for target 269', () => {
  function solid(rgb) {
    const image = new PNG({ width, height });
    image.data.fill(Buffer.from([...rgb, 255]));
    return PNG.sync.write(image);
  }
  const background = solid([102, 136, 132]);
  for (const rgb of [[103, 136, 132], [102, 137, 132]]) {
    assert.equal(scoreAttempt(solid(rgb), background, codeLength).matchPercent, 100);
  }
  for (const rgb of [[102, 138, 132], [102, 136, 136]]) {
    assert.equal(scoreAttempt(solid(rgb), background, codeLength).matchPercent, 0);
  }
});

test('matches at or above 99.995% receive 100% and the full score', () => {
  for (const count of [0, 1, 5, 6]) {
    assert.deepEqual(scoreAttempt(renderWithDifferences(count), target, codeLength),
      { matchPercent: 100, score: 754.22, perfect: true });
  }
  const outside = scoreAttempt(renderWithDifferences(7), target, codeLength);
  assert.equal(outside.matchPercent, (1 - 7 / (width * height)) * 100);
  assert.equal(formatMatchPercent(outside.matchPercent, 2), '99.99%');
  assert.equal(outside.perfect, false);
  assert.equal(outside.score, 599.99);

  const nearPerfect = scoreAttempt(renderWithDifferences(12), target, codeLength);
  assert.equal(nearPerfect.matchPercent, 99.99);
  assert.equal(nearPerfect.score, 599.99);
});

test('the score uses the unrounded match cubed, rounded to cents at the end', () => {
  const result = scoreAttempt(renderWithDifferences(12_000), target, codeLength);
  assert.deepEqual(result, { matchPercent: 90, score: 549.82, perfect: false });
});
