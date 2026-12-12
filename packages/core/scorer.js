// Core scorer: pixel matching + CSS Battle score computation.

import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

// Calibrated against cssbattle.dev /api/getScore (Chrome 157, 2026-12-12): 0.004 accepts
// about ±1 in R/G and ±3 in B; anti-aliased pixels are ignored (pixelmatch default).
const THRESHOLD = 0.004;
const SCORE_EXPONENT = 3;
const SCORE_FORMULA_FACTOR = 399.99725;
const SCORE_FORMULA_BASE = 0.9905144;
const SCORE_FORMULA_OFFSET = 599.9987;
const IMPERFECT_SCORE_CAP = 599.99;

// 5 differing pixels (400x300) still scored 100 % officially, 16 pixels scored 99.9 %.
export const PROXY_PERFECT_MATCH_THRESHOLD = 0.99995;

export function computeScore(codeLength, match) {
  const baseScore = Math.round((SCORE_FORMULA_FACTOR * Math.pow(SCORE_FORMULA_BASE, codeLength) + SCORE_FORMULA_OFFSET) * 100) / 100;
  if (match >= PROXY_PERFECT_MATCH_THRESHOLD) return baseScore;
  return Math.min(IMPERFECT_SCORE_CAP, Math.round(baseScore * Math.pow(match, SCORE_EXPONENT) * 100) / 100);
}

export function computeMatch(renderedBuffer, targetBuffer) {
  const img1 = PNG.sync.read(targetBuffer);
  const img2 = PNG.sync.read(renderedBuffer);

  const { width, height } = img1;
  const totalPixels = width * height;

  const diffPixels = pixelmatch(img1.data, img2.data, null, width, height, { threshold: THRESHOLD });

  const match = 1 - diffPixels / totalPixels;
  const matchPercent = Math.round(match * 100 * 100) / 100;
  const isProxyPerfect = match >= PROXY_PERFECT_MATCH_THRESHOLD;

  return { match, matchPercent, diffPixels, totalPixels, isProxyPerfect };
}
