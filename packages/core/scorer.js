// Core scorer: pixel matching + CSS Battle score computation.

import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

// Calibrated against cssbattle.dev /api/getScore on target 269.
const THRESHOLD = 0.004;
const PERFECT_MATCH_THRESHOLD = 0.99995;
const SCORE_EXPONENT = 3;
const SCORE_FORMULA_FACTOR = 399.99725;
const SCORE_FORMULA_BASE = 0.9905144;
const SCORE_FORMULA_OFFSET = 599.9987;
const IMPERFECT_SCORE_CAP = 599.99;

export function scoreAttempt(renderedBuffer, targetBuffer, codeLength) {
  const img1 = PNG.sync.read(targetBuffer);
  const img2 = PNG.sync.read(renderedBuffer);

  const { width, height } = img1;
  const totalPixels = width * height;

  const diffPixels = pixelmatch(img1.data, img2.data, null, width, height, { threshold: THRESHOLD });
  const rawMatch = 1 - diffPixels / totalPixels;
  const perfect = rawMatch >= PERFECT_MATCH_THRESHOLD;
  const match = perfect ? 1 : rawMatch;
  const baseScore = SCORE_FORMULA_FACTOR * SCORE_FORMULA_BASE ** codeLength + SCORE_FORMULA_OFFSET;
  const roundedScore = Math.round(baseScore * match ** SCORE_EXPONENT * 100) / 100;

  return {
    matchPercent: match * 100,
    score: perfect ? roundedScore : Math.min(IMPERFECT_SCORE_CAP, roundedScore),
    perfect,
  };
}
