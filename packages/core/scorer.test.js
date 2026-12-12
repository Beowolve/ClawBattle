import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { computeMatch, computeScore } from './scorer.js';

const W = 400;
const H = 300;

function png(fill) {
  const img = new PNG({ width: W, height: H });
  for (let i = 0; i < W * H; i++) fill(img.data, i * 4, i % W, Math.floor(i / W));
  return PNG.sync.write(img);
}

const solid = ([r, g, b]) => png((d, o) => { d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255; });

function withDots(base, dots) {
  return png((d, o, x, y) => {
    const [r, g, b] = x < dots && y === 150 && x % 2 === 0 ? [0, 0, 0] : base;
    d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
  });
}

// Reference values from cssbattle.dev /api/getScore (target 269, Chrome 157, 2026-12-12).
const BG = [0x66, 0x88, 0x84];

test('computeScore matches official scores for perfect solutions', () => {
  assert.equal(computeScore(165, 1), 683);
  assert.equal(computeScore(160, 1), 687.05);
  assert.equal(computeScore(153, 1), 693.06);
});

test('computeMatch tolerates the colour drift cssbattle.dev accepts', () => {
  const target = solid(BG);
  assert.equal(computeMatch(solid([0x67, 0x88, 0x84]), target).diffPixels, 0);
  assert.equal(computeMatch(solid([0x66, 0x89, 0x84]), target).diffPixels, 0);
});

test('computeMatch rejects colours cssbattle.dev scores below 100 %', () => {
  const target = solid(BG);
  // #688 instead of #668884 scored 29.4 % officially: every background pixel counts.
  assert.equal(computeMatch(solid([0x66, 0x88, 0x88]), target).diffPixels, W * H);
  assert.equal(computeMatch(solid([0x66, 0x8a, 0x84]), target).diffPixels, W * H);
});

test('isProxyPerfect allows a few stray pixels but not 16', () => {
  const target = solid(BG);
  const five = computeMatch(withDots(BG, 10), target);
  assert.equal(five.diffPixels, 5);
  assert.equal(five.isProxyPerfect, true);
  const sixteen = computeMatch(withDots(BG, 32), target);
  assert.equal(sixteen.diffPixels, 16);
  assert.equal(sixteen.isProxyPerfect, false);
});
