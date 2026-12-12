/**
 * In-memory run store. No prompt/answer/context text is ever written to disk
 * or kept in run records; a process restart loses the runs on purpose.
 */
import { EventEmitter } from 'node:events';

export class BusyError extends Error {
  constructor(message = 'another run or chat is active') {
    super(message);
    this.name = 'BusyError';
    this.code = 'busy';
    this.httpStatus = 409;
  }
}

export function createStore({ clock = () => new Date() } = {}) {
  const runs = new Map();
  let activeRunId = null;
  let activeChats = 0;
  let latestCompletedId = null;
  let sequence = 0;

  function newRunId() {
    sequence += 1;
    const stamp = clock().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14);
    return `run-${stamp}-${String(sequence).padStart(2, '0')}`;
  }

  function snapshot(run) {
    if (!run) return null;
    return {
      id: run.id,
      scenario: run.scenario,
      mode: run.mode,
      threshold: run.threshold,
      status: run.status,
      offline: run.offline,
      started_at: run.started_at,
      finished_at: run.finished_at,
      progress: { ...run.progress },
      records_count: run.records.length,
      errors_count: run.errors.length,
      cancelled: run.cancelled,
    };
  }

  function createRun({ scenario, mode, threshold, offline }) {
    const run = {
      id: newRunId(),
      scenario,
      mode,
      threshold,
      offline,
      status: 'running',
      started_at: clock().toISOString(),
      finished_at: null,
      records: [],
      errors: [],
      progress: { completed: 0, total: 20, current: null },
      cancelRequested: false,
      cancelled: false,
      abortController: new AbortController(),
      emitter: new EventEmitter(),
      internalErrors: [],
    };
    return run;
  }

  function beginRun(run) {
    if (activeRunId) throw new BusyError('another full run is already active');
    if (activeChats > 0) throw new BusyError('a chat request is active');
    activeRunId = run.id;
    runs.set(run.id, run);
    return run;
  }

  function endRun(run) {
    if (activeRunId === run.id) activeRunId = null;
    if (run.status === 'completed' || run.status === 'failed') {
      latestCompletedId = run.id;
    }
  }

  function getRun(id) {
    return runs.get(id) ?? null;
  }

  function getActiveRun() {
    return activeRunId ? runs.get(activeRunId) ?? null : null;
  }

  function getLatestCompletedRun() {
    return latestCompletedId ? runs.get(latestCompletedId) ?? null : null;
  }

  function listRuns() {
    return [...runs.values()];
  }

  function acquireChat() {
    if (activeRunId) throw new BusyError('a full run is active; wait for it or cancel it');
    if (activeChats > 0) throw new BusyError('another chat request is active');
    activeChats += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeChats = Math.max(0, activeChats - 1);
    };
  }

  function updateProgress(run, { current, completed } = {}) {
    if (current !== undefined) run.progress.current = current;
    if (completed !== undefined) run.progress.completed = completed;
    run.emitter.emit('progress', snapshot(run));
  }

  function finishRun(run, status, { cancelled = false } = {}) {
    run.status = status;
    run.finished_at = clock().toISOString();
    run.cancelled = cancelled;
    run.progress.current = null;
    endRun(run);
    run.emitter.emit('done', snapshot(run));
    return run;
  }

  return {
    createRun,
    beginRun,
    endRun,
    getRun,
    getActiveRun,
    getLatestCompletedRun,
    listRuns,
    acquireChat,
    updateProgress,
    finishRun,
    snapshot,
    get activeRunId() {
      return activeRunId;
    },
    get activeChats() {
      return activeChats;
    },
  };
}
