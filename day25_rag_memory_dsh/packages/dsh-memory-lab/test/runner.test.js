import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFakeSessions,
  fixtureDataset,
  loadClientInternals,
  toolResultText,
  turnEntries,
} from './helpers.js';

const dataset = fixtureDataset();

function scenarioFor(id) {
  const scenario = dataset.byId[id];
  return {
    id: scenario.id,
    messages: scenario.messages.map((message) => ({
      id: message.id,
      turn: message.turn,
      text: message.text,
      followup: message.followup,
      followup_index: message.followupIndex,
    })),
  };
}

function runnerFor(test, options = {}) {
  return test.createScenarioRunner({
    ctx: options.ctx,
    api: options.api,
    runId: '11111111-1111-4111-8111-111111111111',
    scenario: scenarioFor(options.scenarioId ?? 'a'),
    status: { workspace: '/tmp/day25' },
    onProgress: options.onProgress ?? (() => {}),
    onDetail: options.onDetail ?? (() => {}),
    runnerOptions: {
      pollMs: 1,
      stableTicks: 1,
      now: options.now ?? (() => 0),
      sleep: options.sleep ?? (async () => {}),
    },
  });
}

/** Build one visible turn: user → memory_search call/result → assistant. */
function turnEventBatch(baseSeq, text) {
  return [
    {
      type: 'event',
      event: {
        type: 'user/message',
        seq: baseSeq + 1,
        data: {
          message: {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text }],
          },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/call',
        seq: baseSeq + 2,
        data: { callId: `c${baseSeq}`, name: 'memory_search', arguments: '{}' },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/result',
        seq: baseSeq + 3,
        data: {
          message: {
            role: 'tool',
            toolCallId: `c${baseSeq}`,
            content: [{ type: 'text', text: toolResultText() }],
          },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'assistant/message',
        seq: baseSeq + 4,
        data: {
          message: {
            role: 'assistant',
            source: { kind: 'agent' },
            content: [{
              type: 'text',
              text: 'Ответ по источнику docs/fixture.md, chunk_id=0000000000000001.',
            }],
          },
        },
      },
    },
  ];
}

test('summarizeTurnEvents reads only visible user/assistant turns and the scoped tool result', async () => {
  const { summarizeTurnEvents } = await loadClientInternals();
  const entries = turnEntries();
  const events = (await loadClientInternals()).durableEvents({ getSnapshot: () => ({ entries }) });
  const summary = summarizeTurnEvents(events, { afterSeq: 0 });
  assert.equal(summary.user.text, 'А как его включить?');
  assert.equal(summary.user.sourceKind, 'user');
  assert.equal(summary.assistant.text.includes('chunk_id=0000000000000001'), true);
  assert.equal(summary.ragCalls, 1);
  assert.equal(summary.sources.length, 1);
  assert.deepEqual(summary.sources[0], {
    file: 'docs/fixture.md',
    section: 'Fixture',
    chunk_id: '0000000000000001',
  });
  assert.equal(summary.restoredQuestion, 'Как включить правило SftpFileDRInbound?');
  assert.deepEqual(summary.memory, {
    goal: 'Разобраться с fixture corpus',
    constraints: ['только по корпусу', 'со ссылками на источники'],
    clarified: ['интересует fixture corpus'],
  });
  assert.equal(summary.weakContext, false);
  assert.equal(summary.emptyContext, false);
  assert.equal(summary.contextSimilarity, 0.61);
  assert.equal(summary.citedSource, true);
});

test('summarizeTurnEvents supports Session v4 direct data.message payloads', async () => {
  const { durableEvents, summarizeTurnEvents } = await loadClientInternals();
  const raw = turnEventBatch(0, 'Прямой вопрос');
  raw[0].event.data = raw[0].event.data.message;
  raw[2].event.data = raw[2].event.data.message;
  raw[3].event.data = raw[3].event.data.message;
  const events = durableEvents({ getSnapshot: () => ({ entries: raw }) });
  const summary = summarizeTurnEvents(events, { afterSeq: 0 });
  assert.equal(summary.user.text, 'Прямой вопрос');
  assert.equal(summary.user.sourceKind, 'user');
  assert.equal(summary.ragCalls, 1);
  assert.ok(summary.assistant.text.length > 0);
});

test('summarizeTurnEvents surfaces a scoped tool error into the run gate', async () => {
  const { durableEvents, summarizeTurnEvents } = await loadClientInternals();
  const raw = turnEventBatch(0, 'Вопрос');
  raw[2].event.data.message.isError = true;
  raw[2].event.data.message.content = [{
    type: 'text',
    text: 'Error: memory_search: invalid_structured_answer: {"stage":"schema"}',
  }];
  const events = durableEvents({ getSnapshot: () => ({ entries: raw }) });
  const summary = summarizeTurnEvents(events, { afterSeq: 0 });
  assert.equal(summary.toolErrorCode, 'invalid_structured_answer');
});

test('a successful retry after a tool error does not fail the turn', async () => {
  const { durableEvents, summarizeTurnEvents } = await loadClientInternals();
  const raw = turnEventBatch(0, 'Вопрос');
  raw[2].event.data.message.isError = true;
  raw[2].event.data.message.content = [{
    type: 'text',
    text: 'Error: memory_search: llm_error: transient',
  }];
  raw.push(
    {
      type: 'event',
      event: {
        type: 'tool/call',
        seq: 5,
        data: { callId: 'retry', name: 'memory_search', arguments: '{}' },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/result',
        seq: 6,
        data: {
          message: {
            role: 'tool',
            toolCallId: 'retry',
            content: [{ type: 'text', text: toolResultText() }],
          },
        },
      },
    },
  );
  const events = durableEvents({ getSnapshot: () => ({ entries: raw }) });
  const summary = summarizeTurnEvents(events, { afterSeq: 0 });
  assert.equal(summary.ragCalls, 2);
  assert.equal(summary.toolErrorCode, null);
  assert.equal(summary.sources.length, 1);
});

test('summarizeTurnEvents ignores events before the marker and non-memory tools', async () => {
  const { summarizeTurnEvents } = await loadClientInternals();
  const rawEntries = [
    ...turnEntries('Старый ответ до маркера.'),
    {
      type: 'event',
      event: {
        type: 'tool/call',
        seq: 10,
        data: { callId: 'other', name: 'other_tool', arguments: '{}' },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/result',
        seq: 11,
        data: {
          message: {
            role: 'tool',
            toolCallId: 'other',
            content: [{ type: 'text', text: 'unrelated' }],
          },
        },
      },
    },
  ];
  const { durableEvents } = await loadClientInternals();
  const summary = summarizeTurnEvents(durableEvents({ getSnapshot: () => ({ entries: rawEntries }) }), { afterSeq: 4 });
  assert.equal(summary.user, null);
  assert.equal(summary.assistant, null);
  assert.equal(summary.ragCalls, 0);
});

test('parseMemorySearchResult handles weak/empty context and empty memory lists', async () => {
  const { parseMemorySearchResult } = await loadClientInternals();
  const parsed = parseMemorySearchResult([
    'restoredQuestion: standalone question',
    'weakContext: true',
    'emptyContext: true',
    'memory:',
    '  goal: (пусто)',
    '  constraints: (пусто)',
    '  clarified: (пусто)',
    'index: s1 topK: 5 contextSimilarity: 0.1',
    'sources: (пусто)',
    'hits: (пусто)',
  ].join('\n'));
  assert.equal(parsed.restoredQuestion, 'standalone question');
  assert.equal(parsed.weakContext, true);
  assert.equal(parsed.emptyContext, true);
  assert.equal(parsed.contextSimilarity, 0.1);
  assert.deepEqual(parsed.sources, []);
  assert.deepEqual(parsed.memory, { goal: null, constraints: [], clarified: [] });
});

test('waitForAssistantTurn waits for a durable assistant message and session idleness', async () => {
  const { waitForAssistantTurn } = await loadClientInternals();
  let entries = [];
  let ticks = 0;
  const eventSource = { getSnapshot: () => ({ entries, hasMore: false, revision: 0 }) };
  const session = {
    getSnapshot: () => {
      ticks += 1;
      return { running: ticks < 1, awaitingFirstTurn: false };
    },
  };
  const sleep = async () => {
    entries = turnEntries();
  };
  const result = await waitForAssistantTurn({
    eventSource,
    session,
    markerSeq: 0,
    pollMs: 1,
    stableTicks: 2,
    now: () => ticks,
    sleep,
  });
  assert.equal(result.assistant.seq, 4);
  assert.equal(result.events.length, 4);
});

test('waitForAssistantTurn throws turn_timeout and cancellation', async () => {
  const { RunnerError, waitForAssistantTurn } = await loadClientInternals();
  let time = 0;
  await assert.rejects(
    waitForAssistantTurn({
      eventSource: { getSnapshot: () => ({ entries: [] }) },
      session: { getSnapshot: () => ({ running: false, awaitingFirstTurn: false }) },
      timeoutMs: 100,
      pollMs: 1,
      now: () => { time += 60; return time; },
      sleep: async () => {},
    }),
    (error) => error instanceof RunnerError && error.code === 'turn_timeout',
  );
  await assert.rejects(
    waitForAssistantTurn({
      eventSource: { getSnapshot: () => ({ entries: [] }) },
      session: null,
      pollMs: 1,
      isCancelled: () => true,
      sleep: async () => {},
    }),
    (error) => error.code === 'cancelled',
  );
});

test('reconnect treats only stored active runs as interruptible, terminal runs stay visible', async () => {
  const { isActiveRun } = await loadClientInternals();
  for (const status of ['starting', 'awaiting_sessions', 'running']) {
    assert.equal(isActiveRun({ status }), true, status);
  }
  for (const status of ['completed', 'failed', 'cancelled', 'interrupted']) {
    assert.equal(isActiveRun({ status }), false, status);
  }
  assert.equal(isActiveRun(null), false);
});

test('a terminal api.turn stops the scenario before the next prompt', async () => {
  const internals = await loadClientInternals();
  let turnIndex = 0;
  const { ctx, state } = createFakeSessions(({ entries }) => {
    turnIndex += 1;
    return { entries: [...entries, ...turnEventBatch(turnIndex * 10, scenarioFor('a').messages[turnIndex - 1].text)] };
  });
  const turnCalls = [];
  const api = {
    async bind() { return { ok: true }; },
    async turn(runId, body) {
      turnCalls.push(body);
      return { ok: true, status: 'failed' };
    },
    async goalCheck() { return { ok: true }; },
  };
  const runner = runnerFor(internals, { ctx, api });
  await runner.attach();
  await assert.rejects(() => runner.run(), (error) => error.code === 'run_terminal');
  assert.equal(state.prompts.length, 1);
  assert.equal(turnCalls.length, 1);
});

test('one scenario runner creates one visible session and sends 15 sequential turns', async () => {
  const internals = await loadClientInternals();
  let turnIndex = 0;
  const { ctx, state } = createFakeSessions(({ entries }) => {
    turnIndex += 1;
    return { entries: [...entries, ...turnEventBatch(turnIndex * 10, scenarioFor('a').messages[turnIndex - 1].text)] };
  });
  const calls = { bind: [], turn: [], goalCheck: [] };
  const api = {
    async bind(runId, body) { calls.bind.push(body); return { ok: true }; },
    async turn(runId, body) { calls.turn.push(body); return { ok: true }; },
    async goalCheck(runId, body) { calls.goalCheck.push(body); return { ok: true }; },
  };
  const progress = [];
  const details = [];
  const runner = runnerFor(internals, {
    ctx,
    api,
    onProgress: (event) => progress.push(event),
    onDetail: (detail) => details.push(detail),
  });
  await runner.attach();
  await runner.run();

  assert.equal(state.created.length, 1);
  assert.equal(state.created[0].options.agentPreset, 'memory-chat');
  assert.equal(state.created[0].options.cwd, '/tmp/day25');
  assert.deepEqual(runner.createdSessionIds, ['session-1']);
  assert.equal(state.retained.length, 1);
  assert.equal(state.retained[0].options.source, 'gateway');
  assert.equal(state.prompts.length, 15);
  assert.deepEqual(
    state.prompts.map((prompt) => prompt.text),
    scenarioFor('a').messages.map((message) => message.text),
  );
  assert.equal(calls.bind.length, 1);
  assert.deepEqual(calls.bind[0], { scenario: 'a', sessionId: 'session-1' });
  assert.equal(calls.turn.length, 15);
  assert.deepEqual(
    calls.turn.map((body) => body.messageId),
    scenarioFor('a').messages.map((message) => message.id),
  );
  assert.equal(calls.goalCheck.length, 1);
  assert.equal(calls.goalCheck[0].messageId, 'a15');
  assert.equal(calls.turn.at(-1).messageId, 'a15');
  assert.equal(calls.turn[0].ragCalls, 1);
  assert.equal(calls.turn[0].sources.length, 1);
  assert.equal(calls.turn[0].assistantCitedSource, true);
  assert.equal(calls.turn[0].userSourceKindOk, true);
  assert.equal(details.length, 15);
  assert.equal(details[0].restoredQuestion, 'Как включить правило SftpFileDRInbound?');
  assert.equal(progress.filter((event) => event.phase === 'completed').length, 15);
  const bound = progress.find((event) => event.phase === 'bound');
  assert.equal(bound.sessionId, 'session-1');
  assert.equal(bound.runId, '11111111-1111-4111-8111-111111111111');
  assert.equal(state.released, 1);
});

test('two scenarios produce two visible sessions and 30 sequential prompts, no hidden sessions', async () => {
  const internals = await loadClientInternals();
  const perSession = new Map();
  const { ctx, state } = createFakeSessions(({ sessionId, text, entries }) => {
    const index = (perSession.get(sessionId) ?? 0) + 1;
    perSession.set(sessionId, index);
    return { entries: [...entries, ...turnEventBatch(index * 10, text)] };
  });
  const calls = { bind: [], turn: [], goalCheck: [] };
  const api = {
    async bind(runId, body) { calls.bind.push(body); return { ok: true }; },
    async turn(runId, body) { calls.turn.push(body); return { ok: true }; },
    async goalCheck(runId, body) { calls.goalCheck.push(body); return { ok: true }; },
  };
  const controller = internals.createRunController({
    ctx,
    api,
    runId: '11111111-1111-4111-8111-111111111111',
    status: { workspace: '/tmp/day25' },
    scenarios: [scenarioFor('a'), scenarioFor('b')],
    runnerOptions: { pollMs: 1, stableTicks: 1, now: () => 0, sleep: async () => {} },
  });
  await controller.run([{ id: 'a' }, { id: 'b' }]);
  assert.equal(state.created.length, 2);
  assert.equal(state.prompts.length, 30);
  assert.equal(state.retained.length, 2);
  assert.equal(calls.bind.length, 2);
  assert.equal(calls.turn.length, 30);
  assert.equal(calls.goalCheck.length, 2);
  assert.deepEqual(controller.createdSessionIds, ['session-1', 'session-2']);
  assert.equal(state.released, 2);
});

test('a timeout posts a closed error turn and fails the runner instead of inventing an answer', async () => {
  const internals = await loadClientInternals();
  const { ctx, state } = createFakeSessions(() => ({ entries: [] }));
  const turns = [];
  const api = {
    async bind() { return { ok: true }; },
    async turn(runId, body) { turns.push(body); return { ok: true }; },
    async goalCheck() { return { ok: true }; },
  };
  let time = 0;
  const runner = runnerFor(internals, {
    ctx,
    api,
    now: () => { time += 60; return time; },
  });
  await runner.attach();
  await assert.rejects(runner.run(), (error) => error.code === 'turn_timeout');
  assert.equal(state.prompts.length, 1);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].messageId, 'a01');
  assert.equal(turns[0].errorCode, 'turn_timeout');
  assert.equal(turns[0].assistantCitedSource, false);
});

test('cancel stops the loop before any prompt and never posts a turn', async () => {
  const internals = await loadClientInternals();
  const { ctx, state } = createFakeSessions(() => ({ entries: [] }));
  const turns = [];
  const api = {
    async bind() { return { ok: true }; },
    async turn(runId, body) { turns.push(body); return { ok: true }; },
    async goalCheck() { return { ok: true }; },
  };
  const runner = runnerFor(internals, { ctx, api });
  await runner.attach();
  await runner.cancel();
  await assert.rejects(runner.run(), (error) => error.code === 'cancelled');
  assert.equal(state.prompts.length, 0);
  assert.equal(turns.length, 0);
});
