// Re-renders completed results and evaluates them with the current scorer.
//
// Run with: node --env-file=.env scripts/recalculate-scores.js

import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { render, closeBrowser } from '../packages/core/renderer.js';
import { scoreAttempt } from '../packages/core/scorer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS_DIR = path.join(ROOT, 'targets', 'images');
const db = new DatabaseSync(process.env.SQLITE_PATH ?? './results/clawbattle.db');

const runs = db.prepare(`
  SELECT id, target_id, target_type, code, code_length, finished_at
  FROM runs WHERE status = 'done' AND code IS NOT NULL AND match IS NOT NULL
  ORDER BY id
`).all();

console.log(`Recalculating ${runs.length} runs...\n`);

const updateRun = db.prepare(`
  UPDATE runs SET match = ?, score = ?
  WHERE id = ? AND status = 'done' AND code = ? AND code_length IS ? AND finished_at IS ?
`);

let updated = 0;
let skipped = 0;
let errors = 0;

for (const run of runs) {
  const targetId = run.target_type === 'battle' ? parseInt(run.target_id) : run.target_id;
  const imagePath = path.join(TARGETS_DIR, run.target_type, `${targetId}.png`);

  if (!fs.existsSync(imagePath)) {
    console.warn(`[skip] Run ${run.id}: target image not found (${imagePath})`);
    skipped++;
    continue;
  }

  try {
    const targetBuffer = fs.readFileSync(imagePath);
    const rendered = await render(run.code);
    const { matchPercent, score } = scoreAttempt(rendered, targetBuffer, run.code_length ?? run.code.length);

    const { changes } = updateRun.run(matchPercent, score, run.id, run.code, run.code_length, run.finished_at);
    if (!changes) {
      console.warn(`[skip] Run ${run.id}: result changed during recalculation`);
      skipped++;
      continue;
    }
    updated++;

    if (updated % 25 === 0) {
      console.log(`  ${updated}/${runs.length} updated...`);
    }
  } catch (err) {
    console.error(`[error] Run ${run.id}: ${err.message}`);
    errors++;
  }
}

await closeBrowser();
console.log(`\nRuns done. Updated: ${updated}, Skipped: ${skipped}, Errors: ${errors}`);

db.close();
console.log('\nDone.');
