import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { formatMatchPercent, isPerfectMatch } from '../../../core/match-format.js';
import { useQueryClient } from '@tanstack/react-query';
import { useConfig, useRunHistory, useRunQueue } from '../hooks/useData.js';
import RunQueue from './RunQueue.jsx';
import RunHistory from './RunHistory.jsx';

const DEFAULT_PROVIDER = 'openrouter';
const PROVIDER_RUN_DEFAULTS = {
  openrouter: { concurrency: 5, retries: 1 },
  openai: { concurrency: 5, retries: 1 },
  anthropic: { concurrency: 5, retries: 1 },
  ollama: { concurrency: 1, retries: 3 },
  lmstudio: { concurrency: 1, retries: 3 },
};
const PROVIDERS = Object.keys(PROVIDER_RUN_DEFAULTS);
const DEFAULT_REASONING_OPTION = 'default';
const FALLBACK_REASONING_CONFIG = {
  defaultOption: DEFAULT_REASONING_OPTION,
  providerDefaults: {
    openrouter: ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    openai: ['default', 'low', 'medium', 'high', 'xhigh'],
    anthropic: ['default'],
    ollama: ['default'],
    lmstudio: ['default'],
  },
  modelOverrides: {},
};
const ATTEMPT_OPTIONS = [1, 2, 3, 5];
const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 8, 10];
const RETRY_OPTIONS = [0, 1, 2, 3];
const ACTIVE_RUN_IDS_KEY = 'clawbattle.activeRunIds';
const LEGACY_ACTIVE_RUN_ID_KEY = 'clawbattle.activeRunId';

function parseStoredRunIds(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
  } catch {
    return [];
  }
}

function readStoredActiveRunIds() {
  const ids = parseStoredRunIds(localStorage.getItem(ACTIVE_RUN_IDS_KEY));
  const legacy = localStorage.getItem(LEGACY_ACTIVE_RUN_ID_KEY);
  if (legacy) ids.push(String(legacy));
  return [...new Set(ids)];
}

function writeStoredActiveRunIds(runIds) {
  const unique = [...new Set((runIds ?? []).filter(Boolean).map(String))];
  if (unique.length === 0) {
    localStorage.removeItem(ACTIVE_RUN_IDS_KEY);
    localStorage.removeItem(LEGACY_ACTIVE_RUN_ID_KEY);
    return [];
  }
  localStorage.setItem(ACTIVE_RUN_IDS_KEY, JSON.stringify(unique));
  localStorage.setItem(LEGACY_ACTIVE_RUN_ID_KEY, unique[unique.length - 1]);
  return unique;
}

function addStoredActiveRunId(runId) {
  return writeStoredActiveRunIds([...readStoredActiveRunIds(), runId]);
}

function removeStoredActiveRunId(runId) {
  const remaining = readStoredActiveRunIds().filter(id => id !== runId);
  return writeStoredActiveRunIds(remaining);
}

function normalizeProvider(value) {
  return String(value ?? '').trim().toLowerCase();
}

function getReasoningOptions(config, provider, model) {
  const reasoningConfig = config?.modelReasoning ?? FALLBACK_REASONING_CONFIG;
  const providerName = normalizeProvider(provider);
  const modelName = String(model ?? '').trim();
  const defaultOption = reasoningConfig.defaultOption ?? DEFAULT_REASONING_OPTION;
  const override = reasoningConfig.modelOverrides?.[providerName]?.[modelName];
  const options = override?.length
    ? override
    : reasoningConfig.providerDefaults?.[providerName];
  return options?.length ? options : [defaultOption];
}

export default function StartRun({ onStatusChange }) {
  const queryClient = useQueryClient();
  const { data: config } = useConfig();
  const runHistoryQ = useRunHistory();
  const runQueueQ = useRunQueue();
  const [model, setModel] = useState('');
  const [provider, setProvider] = useState(DEFAULT_PROVIDER);
  const [promptVersion, setPromptVersion] = useState('');
  const [attempts, setAttempts] = useState(3);
  const [concurrency, setConcurrency] = useState(PROVIDER_RUN_DEFAULTS[DEFAULT_PROVIDER].concurrency);
  const [retries, setRetries] = useState(PROVIDER_RUN_DEFAULTS[DEFAULT_PROVIDER].retries);
  const [reasoningEffort, setReasoningEffort] = useState(DEFAULT_REASONING_OPTION);
  const [targetFrom, setTargetFrom] = useState('1');
  const [targetTo, setTargetTo] = useState('25');
  const [fillMode, setFillMode] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [runId, setRunId] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | running | done | cancelled | error

  const [logLines, setLogLines] = useState([]);
  const [logOpen, setLogOpen] = useState(false);
  const [showCompletedAttempts, setShowCompletedAttempts] = useState(false);
  const [progressFrom, setProgressFrom] = useState(null);

  const logRef = useRef(null);

  const updateStatus = useCallback((s) => {
    setStatus(s);
    onStatusChange?.(s);
  }, [onStatusChange]);

  const defaultPromptVersion = config?.promptVersion;
  useEffect(() => {
    if (defaultPromptVersion) setPromptVersion(current => current || defaultPromptVersion);
  }, [defaultPromptVersion]);

  const knownModelsForProvider = useMemo(() => {
    const seen = new Set();
    const suggestions = [];
    const rows = [...(runQueueQ.data ?? []), ...(runHistoryQ.data ?? [])];
    for (const row of rows) {
      if ((row.provider ?? '') !== provider) continue;
      const name = String(row.raw_model ?? row.model ?? '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      suggestions.push(name);
    }
    return suggestions;
  }, [provider, runHistoryQ.data, runQueueQ.data]);

  const modelDatalistId = `model-suggestions-${provider}`;
  const reasoningOptions = useMemo(
    () => getReasoningOptions(config, provider, model),
    [config, provider, model],
  );

  useEffect(() => {
    if (!reasoningOptions.includes(reasoningEffort)) {
      setReasoningEffort(reasoningOptions[0] ?? DEFAULT_REASONING_OPTION);
    }
  }, [reasoningEffort, reasoningOptions]);

  // On mount: reconnect to an active run if one was in progress before page refresh
  useEffect(() => {
    const savedIds = readStoredActiveRunIds();
    if (savedIds.length === 0) return;

    fetch('/api/runs/active')
      .then(r => r.json())
      .then(active => {
        const byId = new Map(active.map(job => [job.runId, job]));
        const restoredIds = savedIds.filter(id => byId.has(id));
        writeStoredActiveRunIds(restoredIds);

        if (restoredIds.length > 0) {
          const selectedId = restoredIds[restoredIds.length - 1];
          const found = byId.get(selectedId);
          setRunId(selectedId);
          setModel(found.model ?? '');
          handleProviderChange(found.provider ?? DEFAULT_PROVIDER);
          updateStatus('running');
        }
      })
      .catch(() => writeStoredActiveRunIds([]));
  }, [updateStatus]);

  function startRun() {
    return launchRun('/api/runs/start', {
      model: model.trim(), provider, attempts,
      promptVersion: promptVersion || undefined,
      concurrency, retries,
      reasoningEffort: reasoningEffort || undefined,
      targetFrom: targetFrom !== '' ? Number(targetFrom) : undefined,
      targetTo: targetTo !== '' ? Number(targetTo) : undefined,
      ...(fillMode ? { fillMode: true } : {}),
    });
  }

  function repeatAttempt(id) {
    setLogOpen(true);
    return launchRun(`/api/runs/attempts/${id}/repeat`);
  }

  async function launchRun(endpoint, payload) {
    if (isStarting) return;
    setLogLines([]);
    setProgressFrom(null);
    updateStatus('running');
    setRunId(null);
    setIsStarting(true);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({}));
        throw new Error(error ?? `HTTP ${res.status}`);
      }
      const { runId: id, repeatId, queueRun, resetAttemptIds } = await res.json();
      if (queueRun) {
        await showResetAttempts(queryClient, queueRun, resetAttemptIds);
        setProgressFrom({ runId: id, repeatId });
      }
      addStoredActiveRunId(id);
      setRunId(id);
    } catch (err) {
      setLogLines([`Error: ${err.message}`]);
      const activeIds = readStoredActiveRunIds();
      if (activeIds.length > 0) {
        setRunId(activeIds[activeIds.length - 1]);
        updateStatus('running');
      } else {
        updateStatus('error');
      }
    } finally {
      setIsStarting(false);
    }
  }

  const trackedRepeatId = progressFrom?.runId === runId ? progressFrom?.repeatId : null;
  useEffect(() => {
    if (!runId) return;
    const es = new EventSource(`/api/runs/${runId}/progress`);
    let reset = null;
    es.onmessage = (e) => {
      const event = JSON.parse(e.data);
      if (event.type === 'attempts_reset') {
        if (event.repeatId === trackedRepeatId) {
          reset = event;
          addLog(`[${event.targetId}] ${event.count} attempt(s) reset · run resumed`);
        }
        return;
      }
      // The active worker may replay attempts completed before the repeat request.
      if (trackedRepeatId && !reset) return;
      const isResetAttempt = reset && String(event.targetId) === reset.targetId && event.attempt >= reset.attempt;

      switch (event.type) {
        case 'start':
          addLog(`Run started — model: ${event.model}  targets: ${event.targetCount}`);
          break;

        case 'target_skipped':
          addLog(`[${event.targetId}] skipped (already done)`);
          break;

        case 'target_retry':
          addLog(`[${event.targetId}] retry ${event.retryNum}`);
          break;

        case 'attempt_start':
          addLog(`[${event.targetId}] attempt ${event.attempt} starting`);
          break;

        case 'attempt':
          addLog(`[${event.targetId}] attempt ${event.attempt}: ${formatMatchPercent(event.matchPercent, 1)}${isPerfectMatch(event.matchPercent) ? ' ✓' : ''}`);
          if (isResetAttempt) refreshRepeatResults(queryClient);
          break;

        case 'llm_request': {
          const retrySuffix = event.requestAttempt && event.requestAttempt > 1
            ? ` retry ${event.requestAttempt}`
            : '';
          const preview = event.requestPreview ? ` ${JSON.stringify(event.requestPreview)}` : '';
          addLog(
            `[${event.targetId}] attempt ${event.attempt} request${retrySuffix}: ${event.method ?? 'POST'} ${event.endpoint ?? ''}${preview}`,
          );
          break;
        }

        case 'attempt_error':
          addLog(
            event.errorType === 'policy_violation'
              ? `[${event.targetId}] attempt ${event.attempt} rejected by policy: ${event.message}`
              : `[${event.targetId}] attempt ${event.attempt} failed: ${event.message}`,
          );
          if (isResetAttempt) refreshRepeatResults(queryClient);
          break;

        case 'done':
          addLog(`Done — avg match: ${formatMatchPercent(event.summary.avgMatch ?? event.summary.avgScore, 1)}  perfect rate: ${formatMatchPercent(event.summary.perfectRate * 100, 1)}`);
          {
            const remaining = removeStoredActiveRunId(runId);
            if (remaining.length > 0) {
              setRunId(remaining[remaining.length - 1]);
              updateStatus('running');
            } else {
              setRunId(null);
              updateStatus('done');
            }
          }
          es.close();
          queryClient.invalidateQueries({ queryKey: ['results'] });
          queryClient.invalidateQueries({ queryKey: ['runs'] });
          break;

        case 'cancelled':
          addLog('Run cancelled.');
          {
            const remaining = removeStoredActiveRunId(runId);
            if (remaining.length > 0) {
              setRunId(remaining[remaining.length - 1]);
              updateStatus('running');
            } else {
              setRunId(null);
              updateStatus('cancelled');
            }
          }
          es.close();
          break;

        case 'fatal_error':
          addLog(`Error: ${event.message}`);
          {
            const remaining = removeStoredActiveRunId(runId);
            if (remaining.length > 0) {
              setRunId(remaining[remaining.length - 1]);
              updateStatus('running');
            } else {
              setRunId(null);
              updateStatus('error');
            }
          }
          es.close();
          break;

        default:
          break;
      }
    };
    es.onerror = () => {
      if (readStoredActiveRunIds().length === 0) updateStatus('error');
      es.close();
    };
    return () => es.close();

    function addLog(line) {
      setLogLines(prev => [...prev.slice(-200), line]);
    }

  }, [runId, queryClient, updateStatus, trackedRepeatId]);

  // Auto-scroll log to bottom
  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logLines]);

  async function cancelRun() {
    if (!runId) return;
    await fetch(`/api/runs/${runId}/cancel`, { method: 'POST' });
  }

  function handleProviderChange(nextProvider) {
    const defaults = PROVIDER_RUN_DEFAULTS[nextProvider];
    setProvider(nextProvider);
    setConcurrency(defaults?.concurrency ?? 1);
    setRetries(defaults?.retries ?? 1);
  }

  const canStart = model.trim().length > 0;
  const repeatAction = { onRepeat: repeatAttempt, disabled: isStarting };

  return (
    <div className="panel">
      <div className="panelHeader">
        <h2>Start Run</h2>
        {status !== 'idle' && (
          <span className={`runStatus runStatus--${status}`}>{status}</span>
        )}
      </div>
      <div className="startRunForm">
        <div className="startRunRow">
          <input
            className="modelInput"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && canStart && startRun()}
            placeholder={provider === 'anthropic' ? 'Model (e.g. claude-sonnet-4-6)' : 'Model (e.g. openai/gpt-4o)'}
            list={modelDatalistId}
            disabled={isStarting}
          />
          <datalist id={modelDatalistId}>
            {knownModelsForProvider.map(name => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <select
            className="filterSelect"
            value={provider}
            onChange={(e) => handleProviderChange(e.target.value)}
            disabled={isStarting}
          >
            {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select
            className="filterSelect"
            value={reasoningEffort}
            onChange={(e) => setReasoningEffort(e.target.value)}
            disabled={isStarting}
            title="Reasoning effort for the selected provider/model"
          >
            {reasoningOptions.map(v => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
          <select
            className="filterSelect"
            value={promptVersion}
            onChange={(e) => setPromptVersion(e.target.value)}
            disabled={isStarting}
            title="Prompt version"
          >
            {(config?.availablePromptVersions ?? [promptVersion]).filter(Boolean).map(v => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
          <select
            className="filterSelect"
            value={attempts}
            onChange={(e) => setAttempts(Number(e.target.value))}
            disabled={isStarting}
          >
            {ATTEMPT_OPTIONS.map((n) => (
              <option key={n} value={n}>{n} attempt{n > 1 ? 's' : ''}</option>
            ))}
          </select>
          <select
            className="filterSelect"
            value={concurrency}
            onChange={(e) => setConcurrency(Number(e.target.value))}
            disabled={isStarting}
            title="Parallel targets"
          >
            {CONCURRENCY_OPTIONS.map((n) => (
              <option key={n} value={n}>{n === 1 ? 'sequential' : `${n}× parallel`}</option>
            ))}
          </select>
          <select
            className="filterSelect"
            value={retries}
            onChange={(e) => setRetries(Number(e.target.value))}
            disabled={isStarting}
            title="Retries per target on full failure"
          >
            {RETRY_OPTIONS.map((n) => (
              <option key={n} value={n}>{n === 0 ? 'no retry' : `${n} retr${n > 1 ? 'ies' : 'y'}`}</option>
            ))}
          </select>
          <span className="targetRangeWrap">
            <input
              className="targetRangeInput"
              type="number"
              min="1"
              placeholder="from"
              value={targetFrom}
              onChange={(e) => setTargetFrom(e.target.value)}
              disabled={isStarting}
            />
            <span className="targetRangeSep">–</span>
            <input
              className="targetRangeInput"
              type="number"
              min="1"
              placeholder="to"
              value={targetTo}
              onChange={(e) => setTargetTo(e.target.value)}
              disabled={isStarting}
            />
          </span>
          <label className="filterLabel" style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }} title="Fill missing attempts for existing (model, prompt, target) up to 'attempts' total">
            <input
              type="checkbox"
              checked={fillMode}
              onChange={(e) => setFillMode(e.target.checked)}
              disabled={isStarting}
            />
            Fill
          </label>
          <button className="runButton" onClick={startRun} disabled={!canStart || isStarting}>
            {fillMode ? (isStarting ? 'Starting fill...' : 'Fill') : (isStarting ? 'Starting...' : 'Run')}
          </button>
          {status === 'running' && runId && (
            <button className="cancelButton" onClick={cancelRun}>Cancel</button>
          )}
        </div>

        {logLines.length > 0 && (
          <details className="runLogDetails" open={logOpen} onToggle={event => setLogOpen(event.currentTarget.open)}>
            <summary>Log ({logLines.length} lines)</summary>
            <div className="runLog" ref={logRef}>
              {logLines.map((line, i) => (
                <div key={i} className="logLine">{line}</div>
              ))}
            </div>
          </details>
        )}

        <RunQueue repeatAction={repeatAction} />
        <details className="runLogDetails" onToggle={event => setShowCompletedAttempts(event.currentTarget.open)}>
          <summary>Completed attempts</summary>
          {showCompletedAttempts && <RunHistory repeatAction={repeatAction} />}
        </details>
      </div>
    </div>
  );
}

async function showResetAttempts(queryClient, queueRun, resetAttemptIds) {
  const queueKey = ['runs', 'queue'];
  const resultsPages = { queryKey: ['results', 'page'] };
  await Promise.all([
    queryClient.cancelQueries({ queryKey: queueKey }),
    queryClient.cancelQueries(resultsPages),
  ]);
  queryClient.setQueryData(queueKey, (runs = []) => runs.some(run => run.run_id === queueRun.run_id)
    ? runs.map(run => run.run_id === queueRun.run_id ? queueRun : run)
    : [queueRun, ...runs]);
  const ids = new Set(resetAttemptIds);
  queryClient.setQueriesData(resultsPages, rows => rows?.filter(row => !ids.has(row.id)));
  queryClient.invalidateQueries({ queryKey: ['runs', 'history'] });
  queryClient.invalidateQueries({ queryKey: ['results'] });
}

function refreshRepeatResults(queryClient) {
  queryClient.invalidateQueries({ queryKey: ['runs', 'queue'] });
  queryClient.invalidateQueries({ queryKey: ['results'] });
}
