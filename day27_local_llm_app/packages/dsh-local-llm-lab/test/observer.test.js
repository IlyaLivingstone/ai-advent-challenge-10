import test from 'node:test';
import assert from 'node:assert/strict';

import { startFakeOllama } from '../../../fixtures/fake-ollama.mjs';
import { DshObserver } from '../src/observe.js';
import { OllamaClient } from '../src/ollama.js';
import { LifecycleService } from '../src/service.js';

const QUIET = { info() {}, warn() {}, error() {} };

function makeAgent(sessionId = 's1', model = 'qwen2.5-coder:3b') {
  return { session: { id: sessionId }, options: { model } };
}

function start(observer, agent, turn = 1, attemptId = 'attempt-1') {
  observer.onAssistantStream(agent, { type: 'start', attemptId, revision: 1, turn, step: 0 });
}

function chunk(observer, agent, text, { turn = 1, index = 0, time = Date.now(), type = 'text-delta' } = {}) {
  observer.onAssistantStream(agent, {
    type: 'chunk',
    attemptId: 'attempt-1',
    revision: 2 + index,
    index,
    time,
    chunk: type === 'text-delta' ? { type, index: 0, text } : { type, index: 0, text, argumentsDelta: text },
  });
}

function end(observer, agent, turn = 1, outcome = { kind: 'committed', eventType: 'assistant/message', seq: 5 }) {
  observer.onAssistantStream(agent, {
    type: 'end',
    attemptId: 'attempt-1',
    revision: 99,
    index: 1,
    outcome,
    turn,
  });
}

function sessionEvent(observer, sessionId, type, data, time = Date.now()) {
  observer.onSessionEvent({ id: sessionId }, { type, seq: 1, time, data });
}

async function setup(t, { config = {} } = {}) {
  const fake = await startFakeOllama({ mode: 'ok' });
  t.after(() => fake.close());
  const client = new OllamaClient({ baseURL: fake.url });
  const service = new LifecycleService({
    ollama: client,
    model: 'qwen2.5-coder:3b',
    config: { statusRequestTimeoutMs: 200, chatTotalTimeoutMs: 5_000, ...config },
    logger: QUIET,
  });
  const agents = {
    cancelled: [],
    get(id) {
      return id === 's1' ? agentRef.current : undefined;
    },
    list() {
      return agentRef.current ? [agentRef.current] : [];
    },
  };
  const agentRef = { current: makeAgent() };
  const observer = new DshObserver({ service, ollama: client, agents, logger: QUIET });
  t.after(() => {
    observer.dispose();
    service.dispose();
  });
  return { fake, service, observer, agents, agentRef };
}

test('observer: DSH main chat loading -> streaming -> done with prompt preview', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  sessionEvent(observer, 's1', 'user/message', {
    content: [{ type: 'text', text: 'Скажи привет' }],
    source: { kind: 'user' },
  });
  start(observer, agent);
  const loading = service.getRecord('chat:s1:1');
  assert.equal(loading.state, 'loading');
  assert.equal(loading.source, 'dsh-chat');
  assert.equal(loading.model, 'qwen2.5-coder:3b');
  assert.equal(loading.promptPreview, 'Скажи привет');

  chunk(observer, agent, 'При', { index: 0 });
  const streaming = service.getRecord('chat:s1:1');
  assert.equal(streaming.state, 'streaming');
  assert.equal(streaming.chunks, 1);
  chunk(observer, agent, 'вет', { index: 1 });
  assert.equal(service.getRecord('chat:s1:1').text, 'Привет');

  sessionEvent(observer, 's1', 'assistant/message', { turn: 1, interrupted: false, message: {}, stream: [] });
  end(observer, agent);
  sessionEvent(observer, 's1', 'turn/end', { turn: 1, reason: { kind: 'completed' } }, Date.now() + 5);
  const done = service.getRecord('chat:s1:1');
  assert.equal(done.state, 'done');
  assert.equal(done.finishReason, 'stop');
  assert.equal(done.chunks, 2);
  assert.equal(done.text, 'Привет');
  assert.equal(service.store.active('dsh-chat').length, 0);
});

test('observer: interrupted turn becomes aborted, partial text retained', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  start(observer, agent);
  chunk(observer, agent, 'part', { index: 0 });
  sessionEvent(observer, 's1', 'assistant/message', { turn: 1, interrupted: true, message: {}, stream: [] });
  end(observer, agent);
  sessionEvent(observer, 's1', 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'aborted');
  assert.equal(record.cancelReason, 'user');
  assert.equal(record.partialText, 'part');
});

test('observer: turn/end error maps to the lifecycle error matrix', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  start(observer, agent);
  chunk(observer, agent, 'partial', { index: 0 });
  sessionEvent(observer, 's1', 'turn/end', {
    turn: 1,
    reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'terminated' } },
  });
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'error');
  assert.equal(record.errorCode, 'generation_failed_midstream');
  assert.match(record.errorMessage, /Ответ неполный/);
  assert.equal(record.partialText, 'partial');
});

test('observer: a turn that completes without content is an explicit error, not a silent done', async t => {
  const { service, observer } = await setup(t);
  start(observer, makeAgent());
  sessionEvent(observer, 's1', 'turn/end', { turn: 1, reason: { kind: 'completed' } });
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'error');
  assert.equal(record.errorCode, 'error_unknown');
  assert.match(record.errorMessage, /пустой ответ/);
});

test('observer: abandoned attempt with visible chunks becomes midstream error', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  start(observer, agent);
  chunk(observer, agent, 'abc', { index: 0 });
  end(observer, agent, 1, { kind: 'abandoned' });
  observer.onAgentStatus({ agent, status: 'idle' });
  await new Promise(resolve => setTimeout(resolve, 350));
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'error');
  assert.equal(record.errorCode, 'generation_failed_midstream');
  assert.equal(record.partialText, 'abc');
});

test('observer: multiple model attempts of one turn stay in one lifecycle record', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  start(observer, agent, 1, 'attempt-1');
  chunk(observer, agent, 'first', { index: 0 });
  end(observer, agent, 1, { kind: 'committed', eventType: 'assistant/message', seq: 5 });
  start(observer, agent, 1, 'attempt-2');
  chunk(observer, agent, ' second', { index: 1 });
  end(observer, agent, 1, { kind: 'committed', eventType: 'assistant/message', seq: 9 });
  sessionEvent(observer, 's1', 'turn/end', { turn: 1, reason: { kind: 'completed' } });
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'done');
  assert.equal(record.chunks, 2);
  assert.equal(record.text, 'first second');
});

test('observer: cancelSession calls agent.cancel and marks the record aborted', async t => {
  const { service, observer, agents } = await setup(t);
  const agent = makeAgent();
  agent.cancel = cause => {
    agents.cancelled.push(cause);
  };
  agents.get = id => (id === 's1' ? agent : undefined);
  start(observer, agent);
  chunk(observer, agent, 'x', { index: 0 });
  const result = await observer.cancelSession('s1', 'navigated-away');
  assert.equal(result.ok, true);
  assert.equal(result.found, true);
  assert.equal(result.cancelled, 1);
  assert.deepEqual(agents.cancelled, [{ kind: 'user' }]);
  assert.equal(service.getRecord('chat:s1:1').cancelRequested, true);

  sessionEvent(observer, 's1', 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'aborted');
  assert.match(record.cancelReason, /navigated-away/);
});

test('observer: cancelSession for an unknown session reports found=false', async t => {
  const { observer } = await setup(t);
  const result = await observer.cancelSession('missing', 'beacon');
  assert.equal(result.ok, true);
  assert.equal(result.found, false);
  assert.equal(result.cancelled, 0);
});

test('observer: agent/error is surfaced even when the settlement has no message', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  start(observer, agent);
  chunk(observer, agent, 'x', { index: 0 });
  observer.onAgentError({ agent, turn: 1, error: { code: 'TRANSPORT', message: 'terminated' } });
  end(observer, agent, 1, { kind: 'abandoned' });
  observer.onAgentStatus({ agent, status: 'idle' });
  await new Promise(resolve => setTimeout(resolve, 350));
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'error');
  assert.equal(record.errorCode, 'generation_failed_midstream');
});

test('observer: total watchdog bounds an abandoned DSH turn', async t => {
  const { service, observer } = await setup(t, { config: { chatTotalTimeoutMs: 150 } });
  start(observer, makeAgent());
  chunk(observer, makeAgent(), 'x', { index: 0 });
  await new Promise(resolve => setTimeout(resolve, 350));
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'error');
  assert.equal(record.errorCode, 'timeout');
});

test('observer: reasoning and tool-call chunks are counted but not mixed into text', async t => {
  const { service, observer } = await setup(t);
  const agent = makeAgent();
  start(observer, agent);
  chunk(observer, agent, 'думаю', { index: 0, type: 'reasoning-delta' });
  chunk(observer, agent, '{"a":1}', { index: 1, type: 'tool-call-delta' });
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.state, 'streaming');
  assert.equal(record.reasoningChunks, 1);
  assert.equal(record.toolCallChunks, 1);
  assert.equal(record.reasoning, 'думаю');
  assert.equal(record.text, '');
});

test('observer: client-gone fallback cancels main chat after a lost heartbeat', async t => {
  const { service, observer, agents, agentRef } = await setup(t, {
    config: { clientGoneMs: 80, heartbeatCheckMs: 20 },
  });
  const agent = makeAgent();
  agent.cancel = cause => agents.cancelled.push(cause);
  agentRef.current = agent;
  observer.start();
  start(observer, agent);
  chunk(observer, agent, 'x', { index: 0 });
  observer.noteClientHeartbeat('s1');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(agents.cancelled, [{ kind: 'user' }]);
  const record = service.getRecord('chat:s1:1');
  assert.equal(record.cancelRequested, true);
  assert.equal(record.cancelReason, 'client-gone');
});

test('observer: turn/end without start takes the session model, never the profile default', async t => {
  const { service, observer } = await setup(t);
  const session = {
    id: 'sess-custom',
    requestHeader: () => ({ config: { provider: 'ollama', model: 'deepseek-r1:8b' } }),
  };
  observer.onSessionEvent(session, {
    type: 'turn/end',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'terminated before first attempt' } } },
  });
  const record = service.getRecord('chat:sess-custom:1');
  assert.equal(record.model, 'deepseek-r1:8b');
  assert.notEqual(record.model, service.model);
  assert.equal(record.state, 'error');
});

test('observer: turn/end without start and without route metadata keeps model unknown', async t => {
  const { service, observer } = await setup(t);
  observer.onSessionEvent({ id: 'sess-unknown' }, {
    type: 'turn/end',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN_MODEL', message: 'no configured model' } } },
  });
  const record = service.getRecord('chat:sess-unknown:1');
  assert.equal(record.model, null);
  assert.equal(record.state, 'error');
});

test('observer: turn/end without start falls back to session requestContext model', async t => {
  const { service, observer } = await setup(t);
  const session = {
    id: 'sess-context',
    requestContext: () => ({ provider: 'ollama', model: 'qwen:1.8b' }),
  };
  observer.onSessionEvent(session, {
    type: 'turn/end',
    seq: 1,
    time: Date.now(),
    data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } },
  });
  const record = service.getRecord('chat:sess-context:2');
  assert.equal(record.model, 'qwen:1.8b');
  assert.equal(record.state, 'aborted');
});

test('observer: turn/end without start uses the live agent selected model when headers are absent', async t => {
  const { service, observer, agentRef } = await setup(t);
  agentRef.current = makeAgent('s1', 'custom-live:7b');
  observer.onSessionEvent({ id: 's1' }, {
    type: 'turn/end',
    seq: 1,
    time: Date.now(),
    data: { turn: 3, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'failed before attempt' } } },
  });
  const record = service.getRecord('chat:s1:3');
  assert.equal(record.model, 'custom-live:7b');
  assert.notEqual(record.model, service.model);
});
