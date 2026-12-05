/**
 * Pure control-session → run binding helpers.
 *
 * The panel stores one run id per *control* DSH session in localStorage under
 * `memory-lab:session-run:v1:<sessionId>`. Scenario chat sessions never own the
 * binding; a new session therefore never inherits another session's run even
 * when the Host still has the privacy-safe summary on disk. Storage is
 * injected so these helpers stay testable offline.
 *
 * Only the run id is stored — never a question, answer, restored question,
 * memory text or chunk text (contract §12.3/§13).
 */
export const SESSION_RUN_KEY = 'memory-lab:session-run:v1';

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
 * Resolve the run a control session is allowed to see. Returns null unless the
 * stored id resolves to a run owned by its own id. `loadRunById` returns the
 * run or null/throws when it does not exist.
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
