import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/adapters/sqlite/connection.js';
import { enqueueRun, claimNextPending } from '../db/adapters/sqlite/queue.js';
import { processClaim } from './process-claim.js';

const baseOpts = {
  runId: 'run-1',
  benchmarkVersion: '1.0',
  model: 'gpt-4o',
  provider: 'openrouter',
  promptVersion: 'v1',
  attemptsPerTarget: 3,
  startedAt: '2026-04-20T10:00:00Z',
  targets: [{ id: '1', type: 'battle' }],
};

const targetDef = { id: '1', name: 'Target #1', colors: ['#fff', '#000'] };
const targetBuffer = Buffer.from('fake-target-png');
const promptTemplate = 'W={{WIDTH}} H={{HEIGHT}} C={{COLORS}} CV={{CHROME_VERSION}}';
const followupAppendix = 'FOLLOWUP PREV={{PREVIOUS_CODE}} MATCH={{PREVIOUS_MATCH}} SCORE={{PREVIOUS_SCORE}}';

function makeDeps(overrides = {}) {
  return {
    adapter: {
      generate: async () => ({ code: '<div>hi</div>', tokensUsed: 42, cost: 0.001 }),
    },
    render: async () => Buffer.from('rendered-png'),
    scoreAttempt: () => ({ matchPercent: 87.5, score: 500, perfect: false }),
    sanitizeCode: (x) => x,
    ...overrides,
  };
}

function baseArgs(db, claim, overrides = {}) {
  return {
    db, claim,
    model: 'gpt-4o', reasoningEffort: null,
    promptTemplate, followupAppendix,
    targetDef, targetBuffer,
    width: 400, height: 300, chromeVersion: '140',
    ...makeDeps(overrides.deps),
    ...overrides,
  };
}

test('processClaim: attempt 1 — adapter prompt uses base template, result is stored', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);

  let capturedPrompt, capturedImages;
  const adapter = {
    generate: async ({ prompt, images }) => {
      capturedPrompt = prompt;
      capturedImages = images;
      return { code: '<div>hi</div>', tokensUsed: 42, cost: 0.001 };
    },
  };
  const result = await processClaim(baseArgs(db, claim, { deps: { adapter } }));

  assert.equal(result.status, 'done');
  assert.ok(capturedPrompt.includes('W=400'));
  assert.ok(capturedPrompt.includes('H=300'));
  assert.ok(capturedPrompt.includes('CV=140'));
  assert.ok(!capturedPrompt.includes('FOLLOWUP'));
  assert.equal(capturedImages.length, 1);

  const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(claim.id);
  assert.equal(row.status, 'done');
  assert.equal(row.match, 87.5);
  assert.equal(row.score, 500);
  assert.equal(row.code, '<div>hi</div>');
  assert.equal(row.code_length, '<div>hi</div>'.length);
  assert.equal(row.tokens_used, 42);
  assert.equal(row.cost, 0.001);
  assert.equal(row.prompt_text, null);
  assert.ok(row.duration_ms >= 0);
  assert.ok(row.finished_at);
});

test('processClaim: attempt 1 — successor promoted from waiting to pending', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  await processClaim(baseArgs(db, claim));
  const next = db.prepare(`
    SELECT status FROM runs WHERE run_id='run-1' AND target_id='1' AND attempt=2
  `).get();
  assert.equal(next.status, 'pending');
});

test('processClaim: attempt 2 — previous code is re-rendered and injected into follow-up prompt', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);

  // Complete attempt 1 with specific code
  const c1 = claimNextPending(db);
  const adapter1 = {
    generate: async () => ({ code: '<p>first</p>', tokensUsed: 10, cost: 0.0001 }),
  };
  await processClaim(baseArgs(db, c1, {
    deps: { adapter: adapter1, scoreAttempt: () => ({ matchPercent: 99.9992, score: 599.99, perfect: false }) },
  }));

  // Claim attempt 2
  const c2 = claimNextPending(db);
  assert.equal(c2.attempt, 2);

  let capturedPrompt, capturedImages;
  let renderCalls = 0;
  const adapter2 = {
    generate: async ({ prompt, images }) => {
      capturedPrompt = prompt;
      capturedImages = images;
      return { code: '<p>second</p>', tokensUsed: 20, cost: 0.0002 };
    },
  };
  const render = async (code) => {
    renderCalls++;
    return Buffer.from(`rendered:${code}`);
  };
  await processClaim(baseArgs(db, c2, { deps: { adapter: adapter2, render } }));

  assert.ok(capturedPrompt.includes('FOLLOWUP PREV=<p>first</p>'));
  // Score and match from attempt 1.
  assert.ok(capturedPrompt.includes('MATCH=99.99%'), `expected MATCH=99.99% in prompt, got: ${capturedPrompt}`);
  assert.ok(capturedPrompt.includes('SCORE=599.99'), `expected SCORE=599.99 in prompt, got: ${capturedPrompt}`);
  assert.equal(capturedImages.length, 2);
  // render called once for previous code + once for current result
  assert.equal(renderCalls, 2);
  const row = db.prepare('SELECT prompt_text FROM runs WHERE id = ?').get(c2.id);
  assert.equal(row.prompt_text, null);
});

test('processClaim: adapter error → failAttempt sets status=error with message', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);

  const adapter = {
    generate: async () => { throw new Error('api exploded'); },
  };
  const result = await processClaim(baseArgs(db, claim, { deps: { adapter } }));
  assert.equal(result.status, 'error');

  const row = db.prepare('SELECT status, error_message, prompt_text FROM runs WHERE id = ?').get(claim.id);
  assert.equal(row.status, 'error');
  assert.equal(row.error_message, 'api exploded');
  assert.equal(row.prompt_text, null);
});

test('processClaim: AbortError is re-thrown, no completeAttempt/failAttempt write', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);

  const adapter = {
    generate: async () => { throw new DOMException('cancel', 'AbortError'); },
  };
  await assert.rejects(
    () => processClaim(baseArgs(db, claim, { deps: { adapter } })),
    (err) => err.name === 'AbortError',
  );
  const row = db.prepare('SELECT status FROM runs WHERE id = ?').get(claim.id);
  assert.equal(row.status, 'running'); // left as-is for caller to handle (pause etc.)
});

test('processClaim: progress reports a near-perfect match without a perfect flag', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  const events = [];
  await processClaim(baseArgs(db, claim, {
    deps: { scoreAttempt: () => ({ matchPercent: 99.9992, score: 599.99, perfect: false }) },
    onProgress: (e) => events.push(e),
  }));
  const attemptEvt = events.find(e => e.type === 'attempt');
  assert.ok(attemptEvt);
  assert.equal(attemptEvt.targetId, '1');
  assert.equal(attemptEvt.attempt, 1);
  assert.equal(attemptEvt.matchPercent, 99.9992);
  assert.equal(attemptEvt.score, 599.99);
  assert.equal(attemptEvt.perfect, false);
});

test('processClaim: onProgress emits llm_request with request metadata', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  const events = [];
  const adapter = {
    generate: async ({ onBeforeRequest, requestAttempt }) => {
      onBeforeRequest?.({
        provider: 'openrouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        method: 'POST',
        requestAttempt,
        body: { model: 'gpt-4o', provider: { order: ['io.net'] } },
      });
      return { code: '<div/>', tokensUsed: 1, cost: 0 };
    },
  };
  await processClaim(baseArgs(db, claim, {
    onProgress: (e) => events.push(e),
    deps: { adapter },
  }));
  const req = events.find(e => e.type === 'llm_request');
  assert.ok(req);
  assert.equal(req.attemptId, claim.id);
  assert.equal(req.targetId, '1');
  assert.equal(req.attempt, 1);
  assert.equal(req.provider, 'openrouter');
  assert.equal(req.method, 'POST');
  assert.equal(req.requestBody.model, 'gpt-4o');
  assert.deepEqual(req.requestBody.provider, { order: ['io.net'] });
});

test('processClaim: onProgress emits attempt_error on failure with error type', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  const events = [];
  const adapter = {
    generate: async () => {
      const e = new Error('policy!');
      e.name = 'PolicyViolationError';
      throw e;
    },
  };
  await processClaim(baseArgs(db, claim, {
    onProgress: (e) => events.push(e),
    deps: { adapter },
  }));
  const err = events.find(e => e.type === 'attempt_error');
  assert.ok(err);
  assert.equal(err.errorType, 'policy_violation');
  assert.equal(err.message, 'policy!');
});

test('processClaim: retries transient adapter errors and succeeds on 2nd attempt', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  let calls = 0;
  const adapter = {
    generate: async () => {
      calls++;
      if (calls === 1) throw new Error('ECONNRESET');
      return { code: '<div/>', tokensUsed: 1, cost: 0 };
    },
  };
  const result = await processClaim(baseArgs(db, claim, {
    deps: { adapter },
    internalRetries: 2,
    internalRetryDelayMs: 0,
  }));
  assert.equal(result.status, 'done');
  assert.equal(calls, 2);
  const row = db.prepare('SELECT status FROM runs WHERE id = ?').get(claim.id);
  assert.equal(row.status, 'done');
});

test('processClaim: gives up after N internal retries and marks attempt as error', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  let calls = 0;
  const message = 'HTTP 429: output tokens per minute limit exceeded';
  const adapter = {
    generate: async () => { calls++; throw new Error(message); },
  };
  const result = await processClaim(baseArgs(db, claim, {
    deps: { adapter },
    internalRetries: 2,
    internalRetryDelayMs: 0,
  }));
  assert.equal(result.status, 'error');
  assert.equal(calls, 3); // 1 initial + 2 retries
  const row = db.prepare('SELECT status, error_message, prompt_text FROM runs WHERE id = ?').get(claim.id);
  assert.equal(row.status, 'error');
  assert.equal(row.error_message, message);
  assert.equal(row.prompt_text, null);
});

test('processClaim: does NOT retry PolicyViolationError (permanent)', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  let calls = 0;
  const adapter = {
    generate: async () => {
      calls++;
      const err = new Error('blocked');
      err.name = 'PolicyViolationError';
      throw err;
    },
  };
  await processClaim(baseArgs(db, claim, {
    deps: { adapter },
    internalRetries: 2,
    internalRetryDelayMs: 0,
  }));
  assert.equal(calls, 1);
});

test('processClaim: does NOT retry errors flagged as permanent (err.permanent = true)', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  let calls = 0;
  const adapter = {
    generate: async () => {
      calls++;
      const err = new Error('OpenRouter: empty response (finish_reason=null)');
      err.permanent = true;
      throw err;
    },
  };
  const result = await processClaim(baseArgs(db, claim, {
    deps: { adapter },
    internalRetries: 2,
    internalRetryDelayMs: 0,
  }));
  assert.equal(result.status, 'error');
  assert.equal(calls, 1);
});

test('processClaim: content filters and output limits bypass automatic retries', async (t) => {
  const failures = [
    new Error('Provider: content_filter'),
    Object.assign(new Error('The request was blocked'), { code: 'content_filter' }),
    new Error('Anthropic: no text in response (stop reason: max_tokens)'),
    new Error('OpenAI: empty response (finish_reason=length)'),
    new Error('Gateway: raw={"native_finish_reason":"MAX_TOKENS"}'),
    new Error('Model stopped because the output token limit was reached'),
    new Error('Model exceeded the output token limit'),
  ];
  for (const failure of failures) {
    await t.test(failure.message, async (t) => {
      const db = openDb(':memory:');
      t.after(() => db.close());
      enqueueRun(db, baseOpts);
      const claim = claimNextPending(db);
      const generate = t.mock.fn(async () => { throw failure; });
      const result = await processClaim(baseArgs(db, claim, {
        deps: { adapter: { generate } },
        internalRetries: 3,
        internalRetryDelayMs: 0,
      }));

      assert.equal(generate.mock.callCount(), 1);
      assert.deepEqual(result, { status: 'error', message: failure.message });
      assert.equal(db.prepare('SELECT error_message FROM runs WHERE id = ?').get(claim.id).error_message, failure.message);
    });
  }
});

test('processClaim: does NOT retry AbortError (re-throws immediately)', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);
  let calls = 0;
  const adapter = {
    generate: async () => {
      calls++;
      throw new DOMException('cancel', 'AbortError');
    },
  };
  await assert.rejects(
    () => processClaim(baseArgs(db, claim, {
      deps: { adapter },
      internalRetries: 2,
      internalRetryDelayMs: 0,
    })),
    (err) => err.name === 'AbortError',
  );
  assert.equal(calls, 1);
});

test('processClaim: tokensUsed=0 → failAttempt with refusal message', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const claim = claimNextPending(db);

  const adapter = {
    generate: async () => ({ code: "I'm sorry, but I cannot assist with that request.", tokensUsed: 0, cost: 0 }),
  };
  const result = await processClaim(baseArgs(db, claim, { deps: { adapter } }));
  assert.equal(result.status, 'error');
  assert.ok(result.message.includes('0 tokens'));

  const row = db.prepare('SELECT status, error_message, prompt_text FROM runs WHERE id = ?').get(claim.id);
  assert.equal(row.status, 'error');
  assert.ok(row.error_message.includes('0 tokens'));
  assert.equal(row.prompt_text, null);
});

test('processClaim: previous render failure falls back to base prompt (no followup)', async () => {
  const db = openDb(':memory:');
  enqueueRun(db, baseOpts);
  const c1 = claimNextPending(db);
  await processClaim(baseArgs(db, c1, {
    deps: { adapter: { generate: async () => ({ code: 'BAD', tokensUsed: 1, cost: 0 }) } },
  }));

  const c2 = claimNextPending(db);
  let capturedPrompt, capturedImages;
  let firstRender = true;
  const render = async () => {
    if (firstRender) { firstRender = false; throw new Error('render blew up'); }
    return Buffer.from('ok');
  };
  const adapter = {
    generate: async ({ prompt, images }) => {
      capturedPrompt = prompt;
      capturedImages = images;
      return { code: '<div/>', tokensUsed: 1, cost: 0 };
    },
  };
  await processClaim(baseArgs(db, c2, { deps: { adapter, render } }));
  assert.ok(!capturedPrompt.includes('FOLLOWUP'));
  assert.equal(capturedImages.length, 1);
});
