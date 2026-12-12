// Loads the prior done attempt for follow-up context when running attempt N (N > 1).
// Prefer the current queue over snapshots from legacy standalone repeats.

export function getPreviousAttempt(db, runId, targetId, attempt) {
  if (attempt <= 1) return null;
  const row = db.prepare(`
    SELECT attempt, code, match, score, status
    FROM runs
    WHERE run_id = ? AND target_id = ? AND attempt < ?
    ORDER BY attempt DESC
    LIMIT 1
  `).get(runId, String(targetId), attempt);
  if (row) {
    if (row.status !== 'done') return null;
    return { attempt: row.attempt, code: row.code, match: row.match, score: row.score };
  }

  const repeat = db.prepare(`
    SELECT repeat_previous FROM runs
    WHERE run_id = ? AND target_id = ? AND attempt = ?
  `).get(runId, String(targetId), attempt);
  return repeat?.repeat_previous ? JSON.parse(repeat.repeat_previous) : null;
}
