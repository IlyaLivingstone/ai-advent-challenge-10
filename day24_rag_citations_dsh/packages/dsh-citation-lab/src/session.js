/**
 * Pure session → run binding helpers.
 *
 * The panel stores one run id per DSH session in localStorage under
 * `citation-lab:session-run:v1:<sessionId>`. A new session therefore never
 * inherits another session's run, even when the Host still has the summary on
 * disk. These functions are storage-injected so they stay testable offline.
 */
export const SESSION_RUN_KEY = 'citation-lab:session-run:v1';

export function sessionRunStorageKey(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new TypeError('sessionId обязателен');
  }
  return `${SESSION_RUN_KEY}:${sessionId}`;
}

export function readSessionRunId(storage, sessionId) {
  try {
    const value = storage.getItem(sessionRunStorageKey(sessionId));
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch (_) {
    return null;
  }
}

export function writeSessionRunId(storage, sessionId, runId) {
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new TypeError('runId обязателен');
  }
  try {
    storage.setItem(sessionRunStorageKey(sessionId), runId);
  } catch (_) {
    // Private-mode storage can be unavailable; the page keeps its in-memory run.
  }
}

export function clearSessionRunId(storage, sessionId, runId) {
  try {
    const key = sessionRunStorageKey(sessionId);
    if (runId === undefined || storage.getItem(key) === runId) {
      storage.removeItem(key);
    }
  } catch (_) {
    // Private-mode storage can be unavailable.
  }
}

/**
 * Resolve the run a session is allowed to see. Returns null unless the stored
 * id resolves to a run owned by its own file. `loadRunById` returns the run or
 * null/throws when it does not exist.
 */
export function resolveVisibleRun(storage, sessionId, loadRunById) {
  const runId = readSessionRunId(storage, sessionId);
  if (!runId) return null;
  let run;
  try {
    run = loadRunById(runId);
  } catch (_) {
    return null;
  }
  if (!run || run.runId !== runId) return null;
  return run;
}
