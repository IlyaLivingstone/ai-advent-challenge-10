import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SESSION_RUN_KEY,
  clearSessionRunId,
  readSessionRunId,
  resolveVisibleRun,
  sessionRunStorageKey,
  writeSessionRunId,
} from '../src/session.js';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

test('session-run storage is keyed per session by the contract key', () => {
  assert.equal(SESSION_RUN_KEY, 'rerank-lab:session-run:v1');
  assert.equal(
    sessionRunStorageKey('session-a'),
    'rerank-lab:session-run:v1:session-a',
  );
  assert.throws(() => sessionRunStorageKey(''), TypeError);
});

test('a new session never sees another session run', () => {
  const storage = memoryStorage();
  const run = { runId: 'run-a', status: 'completed' };
  writeSessionRunId(storage, 'session-a', 'run-a');

  assert.equal(readSessionRunId(storage, 'session-a'), 'run-a');
  assert.equal(readSessionRunId(storage, 'session-b'), null);
  assert.equal(
    resolveVisibleRun(storage, 'session-a', () => run)?.runId,
    'run-a',
  );
  assert.equal(resolveVisibleRun(storage, 'session-b', () => run), null);
});

test('resolveVisibleRun rejects a mismatched or missing summary', () => {
  const storage = memoryStorage();
  writeSessionRunId(storage, 'session-a', 'run-a');
  assert.equal(
    resolveVisibleRun(storage, 'session-a', () => ({ runId: 'run-b' })),
    null,
  );
  assert.equal(resolveVisibleRun(storage, 'session-a', () => null), null);
  assert.equal(
    resolveVisibleRun(storage, 'session-a', () => { throw new Error('404'); }),
    null,
  );
});

test('clearSessionRunId removes only the matching run', () => {
  const storage = memoryStorage();
  writeSessionRunId(storage, 'session-a', 'run-a');
  clearSessionRunId(storage, 'session-a', 'run-b');
  assert.equal(readSessionRunId(storage, 'session-a'), 'run-a');
  clearSessionRunId(storage, 'session-a', 'run-a');
  assert.equal(readSessionRunId(storage, 'session-a'), null);
});

test('storage failures degrade to no run instead of throwing', () => {
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  assert.equal(readSessionRunId(broken, 's'), null);
  assert.doesNotThrow(() => writeSessionRunId(broken, 's', 'run'));
  assert.doesNotThrow(() => clearSessionRunId(broken, 's', 'run'));
  assert.equal(resolveVisibleRun(broken, 's', () => null), null);
});
