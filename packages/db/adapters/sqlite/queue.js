// DB-backed run queue: attempt rows are pre-inserted and transition through
// waiting → pending → running → done|error, with pause/resume handled via
// `paused_from`. This replaces the in-memory queue in packages/runner/benchmark.js.

import { randomUUID } from 'node:crypto';
import { canonicalModel } from '../../../core/model-aliases.js';

export function enqueueRun(db, opts) {
  const {
    runId,
    benchmarkVersion,
    model,
    provider,
    promptVersion = null,
    reasoningEffort = null,
    attemptsPerTarget,
    startedAt = null,
    targets,
  } = opts;

  if (!runId) throw new Error('enqueueRun: runId is required');
  if (!benchmarkVersion) throw new Error('enqueueRun: benchmarkVersion is required');
  if (!model) throw new Error('enqueueRun: model is required');
  if (!provider) throw new Error('enqueueRun: provider is required');
  if (!Number.isInteger(attemptsPerTarget) || attemptsPerTarget < 1) {
    throw new Error('enqueueRun: attemptsPerTarget must be a positive integer');
  }
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('enqueueRun: targets must be a non-empty array');
  }
  const canonical = canonicalModel(provider, model);

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO runs
      (run_id, benchmark_version, model, canonical_model, provider,
       prompt_version, reasoning_effort,
       attempts_per_target, started_at,
       target_id, target_type, attempt, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    let inserted = 0;
    for (const target of targets) {
      const targetId = String(target.id);
      const targetType = target.type;
      for (let attempt = 1; attempt <= attemptsPerTarget; attempt++) {
        const status = attempt === 1 ? 'pending' : 'waiting';
        const { changes } = stmt.run(
          runId, benchmarkVersion, model, canonical, provider,
          promptVersion, reasoningEffort,
          attemptsPerTarget, startedAt,
          targetId, targetType, attempt, status,
        );
        inserted += changes;
      }
    }
    db.exec('COMMIT');
    return inserted;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function completeAttempt(db, id, claimToken, result) {
  const {
    match = null,
    score = null,
    code = null,
    codeLength = null,
    tokensUsed = null,
    cost = null,
    durationMs = null,
    finishedAt = null,
  } = result ?? {};

  db.exec('BEGIN');
  try {
    const { changes } = db.prepare(`
      UPDATE runs
      SET status = 'done',
          match = ?, score = ?, code = ?, code_length = ?,
          tokens_used = ?, cost = ?, duration_ms = ?, finished_at = ?,
          error_message = NULL
      WHERE id = ? AND status = 'running' AND claim_token = ?
    `).run(match, score, code, codeLength, tokensUsed, cost, durationMs, finishedAt, id, claimToken);

    if (changes === 0) {
      db.exec('ROLLBACK');
      return false;
    }

    db.prepare(`
      UPDATE runs
      SET status = 'pending'
      WHERE status = 'waiting'
        AND id = (
          SELECT next.id
          FROM runs AS completed
          JOIN runs AS next
            ON next.run_id = completed.run_id AND next.target_type = completed.target_type
            AND next.target_id = completed.target_id AND next.attempt > completed.attempt
          WHERE completed.id = ?
          ORDER BY next.attempt
          LIMIT 1
        )
    `).run(id);

    db.exec('COMMIT');
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function setAttemptPrompt(db, id, claimToken, promptText) {
  const { changes } = db.prepare(`
    UPDATE runs
    SET prompt_text = ?
    WHERE id = ? AND status = 'running' AND claim_token = ?
  `).run(promptText ?? null, id, claimToken);
  return changes > 0;
}

export function failAttempt(db, id, claimToken, errorMessage) {
  const finishedAt = new Date().toISOString();
  const { changes } = db.prepare(`
    UPDATE runs
    SET status = 'error',
        error_message = ?,
        finished_at = ?
    WHERE id = ? AND status = 'running' AND claim_token = ?
  `).run(errorMessage ?? null, finishedAt, id, claimToken);
  return changes > 0;
}

function toPlain(row) {
  return row ? { ...row } : row;
}

export function getRunQueue(db, runId) {
  const filter = runId === undefined ? '' : 'AND run_id = ?';
  const params = runId === undefined ? [] : [runId];
  const summaries = db.prepare(`
    SELECT * FROM runs_summary
    WHERE status != 'done' ${filter}
    ORDER BY started_at DESC, run_id DESC
  `).all(...params).map(toPlain);
  if (summaries.length === 0) return [];
  const attemptsStmt = db.prepare(`
    SELECT * FROM runs WHERE run_id = ? ORDER BY CAST(target_id AS REAL), attempt
  `);
  return summaries.map(s => ({ ...s, attempts: attemptsStmt.all(s.run_id).map(toPlain) }));
}

export function getRunHistory(db) {
  return db.prepare(`
    SELECT * FROM runs_summary
    WHERE status = 'done'
    ORDER BY finished_at DESC, run_id DESC
  `).all().map(toPlain);
}

// Does this run still have work that a worker pool could process? Used by the
// Resume endpoint to decide whether starting workers makes sense, even when
// there are no 'paused' rows to restore (e.g. credits-out left orphaned
// 'pending'/'waiting' rows, or the server restarted mid-run).
export function hasRunPendingWork(db, runId) {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM runs
    WHERE run_id = ? AND status IN ('pending', 'waiting', 'running')
  `).get(runId);
  return row.n > 0;
}

export function requeueStaleRunningAttempts(db) {
  const { changes } = db.prepare(`
    UPDATE runs
    SET status = 'pending',
        prompt_text = NULL,
        claim_token = NULL,
        claimed_at = NULL
    WHERE status = 'running'
  `).run();
  return changes;
}

export function pauseRun(db, runId) {
  db.exec('BEGIN');
  try {
    // Running rows: discard any partial worker state first, then treat as pending on resume.
    db.prepare(`
      UPDATE runs
      SET match = NULL, score = NULL, code = NULL, code_length = NULL,
          tokens_used = NULL, cost = NULL, duration_ms = NULL, finished_at = NULL,
          prompt_text = NULL,
          claim_token = NULL, claimed_at = NULL
      WHERE run_id = ? AND status = 'running'
    `).run(runId);

    const { changes } = db.prepare(`
      UPDATE runs
      SET paused_from = CASE WHEN status = 'running' THEN 'pending' ELSE status END,
          status = 'paused'
      WHERE run_id = ? AND status IN ('pending', 'running', 'waiting', 'error')
    `).run(runId);

    db.exec('COMMIT');
    return changes;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function resumeRun(db, runId) {
  const { changes } = db.prepare(`
    UPDATE runs
    SET status = paused_from,
        paused_from = NULL,
        enqueued_at = datetime('now')
    WHERE run_id = ? AND status = 'paused'
  `).run(runId);
  return changes;
}

export function repeatCompletedAttempt(db, attempt) {
  const target = [attempt.run_id, attempt.target_type, attempt.target_id];
  db.exec('BEGIN IMMEDIATE');
  try {
    const selected = db.prepare("SELECT id FROM runs WHERE id = ? AND status = 'done'").get(attempt.id);
    const running = db.prepare(`
      SELECT id FROM runs WHERE run_id = ? AND target_type = ? AND target_id = ? AND status = 'running' LIMIT 1
    `).get(...target);
    if (!selected || running) {
      db.exec('ROLLBACK');
      return 0;
    }

    const { changes } = db.prepare(`
      UPDATE runs
      SET status = CASE WHEN id = ? THEN 'pending' ELSE 'waiting' END,
          match = NULL, score = NULL, code = NULL, code_length = NULL,
          tokens_used = NULL, cost = NULL, duration_ms = NULL, finished_at = NULL,
          prompt_text = NULL, error_message = NULL, paused_from = NULL,
          claim_token = NULL, claimed_at = NULL, enqueued_at = datetime('now')
      WHERE run_id = ? AND target_type = ? AND target_id = ? AND attempt >= ?
    `).run(attempt.id, ...target, attempt.attempt);
    db.exec('COMMIT');
    return changes;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function retryAttempt(db, id) {
  const { changes } = db.prepare(`
    UPDATE runs
    SET status = 'pending',
        error_message = NULL,
        prompt_text = NULL,
        finished_at = NULL,
        claimed_at = NULL,
        claim_token = NULL
    WHERE id = ? AND status = 'error'
  `).run(id);
  return changes > 0;
}

export function resetErrors(db, runId = null) {
  const sql = `
    UPDATE runs
    SET status = 'pending',
        error_message = NULL,
        prompt_text = NULL,
        finished_at = NULL,
        claimed_at = NULL,
        claim_token = NULL
    WHERE status = 'error'${runId ? ' AND run_id = ?' : ''}
  `;
  const { changes } = runId ? db.prepare(sql).run(runId) : db.prepare(sql).run();
  return changes;
}

// Deletes every attempt row belonging to the run. Caller is responsible for
// aborting any live worker pool first (otherwise stale workers may harmlessly
// try to write to now-deleted rows — completeAttempt/failAttempt are
// claim-token-protected and will no-op).
export function deleteRun(db, runId) {
  const { changes } = db.prepare('DELETE FROM runs WHERE run_id = ?').run(runId);
  return changes;
}

// Deletes a single attempt row by its primary key. If the row was in 'running'
// state, the worker's completeAttempt/failAttempt will no-op (claim-token-
// protected) — no crash. Returns true if a row was deleted.
export function deleteAttempt(db, id) {
  const { changes } = db.prepare('DELETE FROM runs WHERE id = ?').run(id);
  return changes > 0;
}

export function getAttemptById(db, id) {
  return db.prepare('SELECT * FROM runs WHERE id = ?').get(id) ?? null;
}

export function claimNextPending(db) {
  const token = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`
      UPDATE runs
      SET status = 'running',
          claimed_at = datetime('now'),
          claim_token = ?
      WHERE id = (
        SELECT id FROM runs
        WHERE status = 'pending'
        ORDER BY enqueued_at, id
        LIMIT 1
      )
      RETURNING *
    `).get(token);
    db.exec('COMMIT');
    return row ?? null;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Like claimNextPending, but restricted to a single run_id. Used by per-run
// worker pools (start/resume) so one run cannot steal pending rows from another.
export function claimNextPendingForRun(db, runId) {
  const token = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`
      UPDATE runs
      SET status = 'running',
          claimed_at = datetime('now'),
          claim_token = ?
      WHERE id = (
        SELECT id FROM runs
        WHERE status = 'pending' AND run_id = ?
        ORDER BY enqueued_at, id
        LIMIT 1
      )
      RETURNING *
    `).get(token, runId);
    db.exec('COMMIT');
    return row ?? null;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
