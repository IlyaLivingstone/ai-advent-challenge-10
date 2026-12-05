import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { RetrievalError } from '../src/errors.js';
import {
  API,
  GOLD_CHUNK,
  RAW_CHUNK,
  createTestHost,
  createFakeRetrieval,
  invokeApi,
  tempHome,
} from './helpers.js';

const FINAL_ANSWER = 'Задача fixture corpus: SftpFileDRInbound. '
  + 'Ответ по источнику chunk_id=0000000000000001.';

async function setup(overrides = {}) {
  return createTestHost(overrides);
}

async function startRun(ctx, scenario = 'a') {
  return invokeApi(ctx.handler, {
    method: 'POST',
    url: `${API}/run`,
    body: { scenario },
  });
}

async function bind(ctx, runId, scenario, sessionId) {
  return invokeApi(ctx.handler, {
    method: 'POST',
    url: `${API}/run/${runId}/bind`,
    body: { scenario, sessionId },
  });
}

async function search(ctx, body) {
  return invokeApi(ctx.handler, {
    method: 'POST',
    url: `${API}/memory-search`,
    body,
  });
}

async function turn(ctx, runId, body) {
  return invokeApi(ctx.handler, {
    method: 'POST',
    url: `${API}/run/${runId}/turn`,
    body,
  });
}

async function goalCheck(ctx, runId, body) {
  return invokeApi(ctx.handler, {
    method: 'POST',
    url: `${API}/run/${runId}/goal-check`,
    body,
  });
}

/**
 * Drive one scenario through the Host exactly as the panel does: memory-search
 * before every message, text-free turn flags, goal-check before the final turn.
 */
async function runScenarioHappy(ctx, runId, scenarioId) {
  const definition = ctx.dataset.byId[scenarioId];
  const sessionId = `visible-session-${scenarioId}`;
  const bound = await bind(ctx, runId, scenarioId, sessionId);
  assert.equal(bound.status, 200, bound.text);
  const history = [];
  for (const [index, message] of definition.messages.entries()) {
    const searched = await search(ctx, {
      sessionId,
      originalQuestion: message.text,
      history,
    });
    assert.equal(searched.status, 200, searched.text);
    const isLast = index === definition.messages.length - 1;
    if (isLast) {
      const checked = await goalCheck(ctx, runId, {
        scenario: scenarioId,
        messageId: message.id,
        assistantText: FINAL_ANSWER,
      });
      assert.equal(checked.status, 200, checked.text);
      assert.equal(checked.json.goalRetained, true, checked.text);
    }
    const turned = await turn(ctx, runId, {
      scenario: scenarioId,
      messageId: message.id,
      ragCalls: 1,
      sources: searched.json.sources,
      assistantCitedSource: true,
      weakContext: searched.json.weakContext,
      emptyContext: searched.json.emptyContext,
      durationMs: 12,
      errorCode: null,
      assistantText: FINAL_ANSWER,
      userSourceKindOk: true,
      assistantEventsOk: true,
    });
    assert.equal(turned.status, 200, turned.text);
    history.push({ role: 'user', text: message.text });
    history.push({ role: 'assistant', text: FINAL_ANSWER });
    if (history.length > 12) history.splice(0, history.length - 12);
  }
  return sessionId;
}

test('API rejects non-loopback clients before routing', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, {
      remoteAddress: '10.10.10.10',
      url: `${API}/status`,
    });
    assert.equal(response.status, 403);
    assert.equal(response.json.error, 'loopback_only');
  } finally {
    await ctx.cleanup();
  }
});

test('warmup opens both available indexes and reports ready', async () => {
  const ctx = await setup();
  try {
    const warm = await ctx.service.warmupNow();
    assert.equal(warm.state, 'ready');
    assert.deepEqual(warm.indexes, ['s1', 's2']);
    assert.deepEqual(ctx.retrieval.state.ensured.at(-1), ['s1', 's2']);
    const status = await invokeApi(ctx.handler, { url: `${API}/status` });
    assert.equal(status.json.service.state, 'ready');
    assert.deepEqual(status.json.service.indexes, ['s1', 's2']);
  } finally {
    await ctx.cleanup();
  }
});

test('GET status exposes config, scenarios, indexes and the live gate without private text', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, { url: `${API}/status` });
    assert.equal(response.status, 200);
    const payload = response.json;
    assert.equal(payload.ok, true);
    assert.equal(payload.app, 'dsh-memory-lab');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.dshHome, ctx.home);
    assert.deepEqual(payload.config, {
      schemaVersion: 1,
      index: 's1',
      topK: 5,
      abstainThreshold: 0.4,
      chatQueryMode: 'agent',
      restoreMode: 'deterministic',
      generator: 'extractive',
    });
    assert.equal(payload.scenarios.a.messageCount, 15);
    assert.equal(payload.scenarios.a.followupCount, 5);
    assert.equal(payload.scenarios.b.goalCheckMessageId, 'b15');
    assert.equal(payload.scenarios.total, 2);
    assert.equal(payload.indexes.s1.available, true);
    assert.equal(payload.indexes.s2.strategy, 'fixed');
    assert.deepEqual(payload.capabilities, {
      retrieval: true,
      visibleChatSessions: true,
      restoreModes: ['deterministic', 'llm'],
      chatQueryModes: ['original', 'agent'],
      generatorModes: ['extractive', 'llm'],
      liveLlmPermitted: false,
    });
    for (const forbidden of ['required_chunk_ids', 'reference_standalone', 'SftpFileDRInbound вопрос']) {
      assert.equal(response.text.includes(forbidden), false, forbidden);
    }
  } finally {
    await ctx.cleanup();
  }
});

test('GET scenarios returns only message ids/turns/kind/text and counters', async () => {
  const ctx = await setup();
  try {
    const response = await invokeApi(ctx.handler, { url: `${API}/scenarios` });
    assert.equal(response.status, 200);
    assert.equal(response.json.count, 2);
    const scenario = response.json.scenarios[0];
    assert.equal(scenario.messages.length, 15);
    assert.deepEqual(Object.keys(scenario.messages[2]).sort(), [
      'followup', 'followup_index', 'id', 'kind', 'text', 'turn',
    ]);
    for (const forbidden of ['gold', 'required_chunk_ids', 'reference_standalone', 'constraints_expected']) {
      assert.equal(response.text.includes(forbidden), false, forbidden);
    }
  } finally {
    await ctx.cleanup();
  }
});

test('config is validated, gated and persisted; generator mode is supported', async () => {
  const ctx = await setup();
  try {
    const updated = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { index: 's2', topK: 8, abstainThreshold: 0.6, chatQueryMode: 'original' },
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.json.config.index, 's2');
    assert.equal(updated.json.config.topK, 8);
    assert.equal(updated.json.config.chatQueryMode, 'original');

    const persisted = await invokeApi(ctx.handler, { url: `${API}/config` });
    assert.deepEqual(persisted.json.config, updated.json.config);

    const unknown = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { judgeMode: 'llm' },
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, 'config_invalid');

    const generatorGate = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { generator: 'llm' },
    });
    assert.equal(generatorGate.status, 403);
    assert.equal(generatorGate.json.error, 'llm_not_permitted');

    const nullThreshold = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { abstainThreshold: null },
    });
    assert.equal(nullThreshold.status, 400);

    const gate = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { restoreMode: 'llm' },
    });
    assert.equal(gate.status, 403);
    assert.equal(gate.json.error, 'llm_not_permitted');
  } finally {
    await ctx.cleanup();
  }
});

test('config rejects an unavailable index without writing it', async () => {
  const ctx = await setup({
    indexes: {
      s1: { available: true, chunks: 2, strategy: 'structured', embedder: 'hash-256', dim: 8, normalize: 'l2' },
      s2: { available: false, chunks: 0, strategy: null, embedder: null, dim: null, normalize: null, reason: 'нет модели' },
    },
  });
  try {
    const response = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      body: { index: 's2' },
    });
    assert.equal(response.status, 400);
    assert.equal(response.json.error, 'index_unavailable');
    const current = await invokeApi(ctx.handler, { url: `${API}/config` });
    assert.equal(current.json.config.index, 's1');
  } finally {
    await ctx.cleanup();
  }
});

test('POST run requires the live gate and rejects unknown scenarios', async () => {
  const ctx = await setup();
  try {
    const gated = await startRun(ctx);
    assert.equal(gated.status, 403);
    assert.equal(gated.json.error, 'llm_not_permitted');
  } finally {
    await ctx.cleanup();
  }

  const allowed = await setup({ allowLiveLlm: true });
  try {
    const invalid = await invokeApi(allowed.handler, {
      method: 'POST',
      url: `${API}/run`,
      body: { scenario: 'c' },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, 'config_invalid');

    const started = await startRun(allowed, 'both');
    assert.equal(started.status, 202, started.text);
    assert.equal(started.json.status, 'awaiting_sessions');
    assert.equal(started.json.scenarios.length, 2);
    assert.equal(started.json.scenarios[0].sessionId, null);
  } finally {
    await allowed.cleanup();
  }
});

test('bind enforces one visible session per scenario and moves the run to running', async () => {
  const ctx = await setup({ allowLiveLlm: true });
  try {
    const started = await startRun(ctx, 'both');
    const runId = started.json.runId;
    const first = await bind(ctx, runId, 'a', 'session-one');
    assert.equal(first.status, 200);
    assert.equal(first.json.status, 'awaiting_sessions');
    const second = await bind(ctx, runId, 'b', 'session-two');
    assert.equal(second.status, 200);
    assert.equal(second.json.status, 'running');

    const conflict = await bind(ctx, runId, 'b', 'session-one');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error, 'session_conflict');

    const rebind = await bind(ctx, runId, 'a', 'session-one');
    assert.equal(rebind.status, 200);
    const other = await bind(ctx, runId, 'a', 'session-three');
    assert.equal(other.status, 409);
    assert.equal(other.json.error, 'session_conflict');
  } finally {
    await ctx.cleanup();
  }
});

test('turn enforces scenario binding, order and idempotence', async () => {
  const ctx = await setup({ allowLiveLlm: true });
  try {
    const started = await startRun(ctx, 'a');
    const runId = started.json.runId;
    const unbound = await turn(ctx, runId, { scenario: 'a', messageId: 'a01', ragCalls: 1 });
    assert.equal(unbound.status, 409);
    assert.equal(unbound.json.error, 'session_not_bound');

    await bind(ctx, runId, 'a', 'session-a');
    const outOfOrder = await turn(ctx, runId, { scenario: 'a', messageId: 'a02', ragCalls: 1 });
    assert.equal(outOfOrder.status, 409);
    assert.equal(outOfOrder.json.error, 'turn_out_of_order');

    const first = await turn(ctx, runId, {
      scenario: 'a',
      messageId: 'a01',
      ragCalls: 1,
      sources: [{ file: 'docs/fixture.md', section: 'Fixture', chunk_id: GOLD_CHUNK }],
      assistantCitedSource: true,
      durationMs: 5,
    });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.completedMessages, 1);

    const duplicate = await turn(ctx, runId, { scenario: 'a', messageId: 'a01', ragCalls: 1 });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.error, 'turn_already_completed');

    const invalid = await turn(ctx, runId, { scenario: 'a', messageId: 'a02', ragCalls: 'x' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, 'turn_invalid');
  } finally {
    await ctx.cleanup();
  }
});

test('memory-search restores a standalone follow-up, returns restored-only hits and shadow comparison', async () => {
  const ctx = await setup({ allowLiveLlm: true });
  try {
    const started = await startRun(ctx, 'a');
    const runId = started.json.runId;
    await bind(ctx, runId, 'a', 'session-a');
    const history = [
      { role: 'user', text: 'Разбери SftpFileDRInbound в fixture corpus.' },
      { role: 'assistant', text: 'Правило SftpFileDRInbound описано в источнике.' },
      { role: 'user', text: 'Уточняю: интересует SftpFileDRInbound, не другие правила.' },
      { role: 'assistant', text: 'Понял, отвечаю по SftpFileDRInbound.' },
    ];
    // Complete a01/a02 first so a03 is the next expected message.
    for (const messageId of ['a01', 'a02']) {
      const message = ctx.dataset.byId.a.byId.get(messageId);
      const searched = await search(ctx, {
        sessionId: 'session-a',
        originalQuestion: message.text,
        history,
      });
      assert.equal(searched.status, 200, searched.text);
      await turn(ctx, runId, {
        scenario: 'a',
        messageId,
        ragCalls: 1,
        sources: searched.json.sources,
        assistantCitedSource: true,
      });
    }
    const response = await search(ctx, {
      sessionId: 'session-a',
      originalQuestion: 'А как его включить?',
      history,
    });
    assert.equal(response.status, 200, response.text);
    const payload = response.json;
    assert.equal(payload.ok, true);
    assert.notEqual(payload.restored.question, 'А как его включить?');
    assert.equal(payload.restored.changed, true);
    assert.equal(payload.restored.reason, 'resolved_pronoun');
    assert.equal(payload.sources.length, 1);
    assert.equal(payload.sources[0].chunk_id, GOLD_CHUNK);
    assert.equal(payload.hits[0].text, 'fixture chunk text for Fixture');
    assert.equal(payload.comparison.messageId, 'a03');
    assert.equal(payload.comparison.rawHitAtTopK, false);
    assert.equal(payload.comparison.restoredHitAtTopK, true);
    assert.equal(payload.comparison.rawCoverageAtTopK, false);
    assert.equal(payload.comparison.restoredCoverageAtTopK, true);
    assert.equal(payload.comparison.restoredMrr, 1);
    assert.equal(payload.memory.goal.length > 0, true);
    assert.equal(response.text.includes(RAW_CHUNK), false, 'raw hits must not leak');
    assert.equal(response.text.includes('"raw"'), false, 'raw hit list must not leak');
    assert.equal(response.text.includes('rawHits'), false, 'raw hit list must not leak');
    assert.equal(ctx.retrieval.state.compares.length, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('memory-search smoke path works without a chat and never creates sessions', async () => {
  const ctx = await setup();
  try {
    const response = await search(ctx, {
      scenarioId: 'a',
      messageId: 'a03',
      originalQuestion: 'А как его включить?',
      history: [
        { role: 'user', text: 'Разбери SftpFileDRInbound в fixture corpus.' },
        { role: 'assistant', text: 'Правило SftpFileDRInbound в источнике.' },
      ],
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.sessionId, null);
    assert.equal(response.json.comparison.messageId, 'a03');
    assert.equal(response.json.restored.changed, true);
    assert.equal(response.json.sources.length, 1);
    assert.equal(ctx.retrieval.state.compares.length, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('memory-search validates question/history and reports retrieval mismatch', async () => {
  const ctx = await setup();
  try {
    const badQuestion = await search(ctx, { sessionId: 's', originalQuestion: '  ', history: [] });
    assert.equal(badQuestion.status, 400);
    assert.equal(badQuestion.json.error, 'question_invalid');

    const missingSession = await search(ctx, { originalQuestion: 'вопрос', history: [] });
    assert.equal(missingSession.status, 400);
    assert.equal(missingSession.json.error, 'session_id_missing');

    const badHistory = await search(ctx, {
      sessionId: 's',
      originalQuestion: 'вопрос',
      history: [{ role: 'system', text: 'x' }],
    });
    assert.equal(badHistory.status, 400);
    assert.equal(badHistory.json.error, 'history_invalid');
  } finally {
    await ctx.cleanup();
  }

  const mismatch = await setup({
    retrievalOptions: {
      restored: {
        hits: [{ rank: 1, chunk_id: '0000000000000002', file: 'docs/x.md', section: 'X', lines: '1', vector_score: 0.8, vector_similarity: 0.6 }],
        required_ranks: [1],
        first_required_rank: 1,
        hit_at_top_k: true,
        coverage_at_top_k: true,
        mrr: 1,
        noise_count: 0,
        noise_ratio: 0,
      },
    },
  });
  try {
    const response = await search(mismatch, {
      scenarioId: 'a',
      messageId: 'a03',
      originalQuestion: 'А как его включить?',
      history: [{ role: 'user', text: 'Разбери SftpFileDRInbound.' }],
    });
    assert.equal(response.status, 500);
    assert.equal(response.json.error, 'retrieval_mismatch');
  } finally {
    await mismatch.cleanup();
  }
});

test('memory-search keeps task memory isolated per session and marks weak/empty context', async () => {
  const ctx = await setup();
  try {
    await search(ctx, {
      sessionId: 'session-x',
      originalQuestion: 'Разбери fixture corpus: только по корпусу, со ссылками на источники, без выдумок.',
      history: [],
    });
    const other = await search(ctx, {
      sessionId: 'session-y',
      originalQuestion: 'Второй вопрос без ограничений.',
      history: [],
    });
    assert.equal(other.status, 200, other.text);
    assert.notEqual(other.json.memory.goal, null);
    assert.notEqual(other.json.memory.goal, 'Разбери fixture corpus: только по корпусу, со ссылками на источники, без выдумок.');
    assert.equal(ctx.service.memoryStore.get('session-x').goal.sourceTurn, 1);
  } finally {
    await ctx.cleanup();
  }

  const weak = await setup({ retrievalOptions: { similarity: 0.2 } });
  try {
    const response = await search(weak, {
      scenarioId: 'a',
      messageId: 'a01',
      originalQuestion: 'Вопрос по fixture corpus.',
      history: [],
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.weakContext, true);
    assert.equal(response.json.contextSimilarity, 0.2);
    assert.deepEqual(response.json.sources, []);
    assert.equal(response.json.structured.status, 'abstain');
    assert.equal(response.json.hits.length, 1);
  } finally {
    await weak.cleanup();
  }

  const empty = await setup({ retrievalOptions: { contextHits: () => [] } });
  try {
    const response = await search(empty, {
      scenarioId: 'a',
      messageId: 'a01',
      originalQuestion: 'Вопрос по fixture corpus.',
      history: [],
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.emptyContext, true);
    assert.equal(response.json.weakContext, true);
    assert.deepEqual(response.json.sources, []);
  } finally {
    await empty.cleanup();
  }
});

test('memory-search returns retrieval_unavailable when the index or Java service is down', async () => {
  const noIndex = await setup({
    indexes: {
      s1: { available: false, chunks: 0, reason: 'нет index-meta.json' },
      s2: { available: false, chunks: 0, reason: 'нет index-meta.json' },
    },
  });
  try {
    const response = await search(noIndex, {
      scenarioId: 'a',
      messageId: 'a01',
      originalQuestion: 'Вопрос по fixture corpus.',
      history: [],
    });
    assert.equal(response.status, 503);
    assert.equal(response.json.error, 'retrieval_unavailable');
  } finally {
    await noIndex.cleanup();
  }

  const javaDown = await setup({
    retrievalOptions: { ensureError: new RetrievalError('service_error', 'boom') },
  });
  try {
    const response = await search(javaDown, {
      scenarioId: 'a',
      messageId: 'a01',
      originalQuestion: 'Вопрос по fixture corpus.',
      history: [],
    });
    assert.equal(response.status, 503);
    assert.equal(response.json.error, 'retrieval_unavailable');
  } finally {
    await javaDown.cleanup();
  }
});

test('a complete visible-chat run reaches PASS gates and persists a privacy-safe summary', async () => {
  const ctx = await setup({ allowLiveLlm: true, persistRuns: true });
  try {
    const started = await startRun(ctx, 'both');
    assert.equal(started.status, 202);
    const runId = started.json.runId;
    await runScenarioHappy(ctx, runId, 'a');
    await runScenarioHappy(ctx, runId, 'b');

    const snapshot = await invokeApi(ctx.handler, { url: `${API}/run/${runId}` });
    assert.equal(snapshot.status, 200, snapshot.text);
    assert.equal(snapshot.json.status, 'completed');
    assert.equal(snapshot.json.gates.pass, true);
    assert.equal(snapshot.json.gates.followups, 10);
    assert.equal(snapshot.json.gates.restoredFollowupHits, 10);
    assert.equal(snapshot.json.gates.restoredFollowupCoverage, 10);
    assert.equal(snapshot.json.gates.goalRetention, true);
    assert.equal(snapshot.json.progress.completedMessages, 30);
    assert.equal(snapshot.json.scenarios[0].sessionId, 'visible-session-a');
    assert.equal(snapshot.json.scenarios[1].sessionId, 'visible-session-b');
    assert.equal(typeof snapshot.json.scenarios[0].memory.goal, 'string');
    assert.ok(snapshot.json.scenarios[0].memory.goal.length > 0);
    assert.ok(Array.isArray(snapshot.json.scenarios[0].memory.constraints));
    assert.ok(Array.isArray(snapshot.json.scenarios[0].memory.clarified));
    assert.equal(snapshot.json.items.length, 30);
    const followupItems = snapshot.json.items.filter((item) => item.followup);
    assert.equal(followupItems.length, 10);
    const detail = await invokeApi(ctx.handler, {
      url: `${API}/run/${runId}/item/a01`,
    });
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.messageId, 'a01');
    assert.equal(typeof detail.json.question, 'string');
    assert.equal(typeof detail.json.restoredQuestion, 'string');
    assert.equal(detail.json.assistantAnswer, FINAL_ANSWER);
    assert.ok(detail.json.sources.length > 0);
    assert.ok(detail.json.memory.constraints.length > 0);
    assert.ok(followupItems.every((item) => item.comparison?.restoredHitAtTopK === true));
    const plainItems = snapshot.json.items.filter((item) => !item.followup);
    assert.ok(plainItems.every((item) => item.restoredHitAtTopK === true));
    assert.ok(plainItems.every((item) => item.restoredRequiredRanks.includes(1)));
    assert.ok(followupItems.every((item) => item.restore.changed === true));

    const summaryFile = path.join(ctx.home, 'memory-lab', 'runs', `${runId}.json`);
    const summaryText = await fs.readFile(summaryFile, 'utf8');
    const summary = JSON.parse(summaryText);
    assert.equal(summary.status, 'completed');
    assert.equal(summary.gates.pass, true);
    assert.equal(Object.hasOwn(summary.scenarios[0], 'memory'), false);
    for (const forbidden of [
      'Разбери SftpFileDRInbound',
      'А как его включить?',
      'Ответ по источнику',
      'fixture chunk text',
      'reference_standalone',
      'restoredQuestion',
    ]) {
      assert.equal(summaryText.includes(forbidden), false, forbidden);
    }
    assert.equal(summaryText.includes(GOLD_CHUNK), true, 'chunk ids are safe evidence');
  } finally {
    await ctx.cleanup();
  }
});

test('a failed chat turn marks the run failed with a closed error code', async () => {
  const ctx = await setup({ allowLiveLlm: true, persistRuns: true });
  try {
    const started = await startRun(ctx, 'a');
    const runId = started.json.runId;
    await bind(ctx, runId, 'a', 'session-a');
    const failed = await turn(ctx, runId, {
      scenario: 'a',
      messageId: 'a01',
      ragCalls: 0,
      errorCode: 'turn_timeout',
      userSourceKindOk: false,
      assistantEventsOk: false,
    });
    assert.equal(failed.status, 200, failed.text);
    assert.equal(failed.json.status, 'failed');
    const snapshot = await invokeApi(ctx.handler, { url: `${API}/run/${runId}` });
    assert.equal(snapshot.json.status, 'failed');
    assert.equal(snapshot.json.gates.pass, false);
    assert.equal(snapshot.json.gates.errors >= 1, true);
    assert.equal(snapshot.json.errors[0].code, 'turn_timeout');
  } finally {
    await ctx.cleanup();
  }
});

test('cancel and interrupt are terminal and never continue prompts', async () => {
  const ctx = await setup({ allowLiveLlm: true });
  try {
    const started = await startRun(ctx, 'a');
    const runId = started.json.runId;
    await bind(ctx, runId, 'a', 'session-a');
    const cancelled = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/run/${runId}/cancel`,
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.status, 'cancelled');
    const again = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/run/${runId}/cancel`,
    });
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'run_terminal');
  } finally {
    await ctx.cleanup();
  }

  const interrupted = await setup({ allowLiveLlm: true });
  try {
    const started = await startRun(interrupted, 'a');
    const runId = started.json.runId;
    await bind(interrupted, runId, 'a', 'session-a');
    const response = await invokeApi(interrupted.handler, {
      method: 'POST',
      url: `${API}/run/${runId}/interrupt`,
    });
    assert.equal(response.status, 200);
    assert.equal(response.json.status, 'interrupted');
    const snapshot = await invokeApi(interrupted.handler, { url: `${API}/run/${runId}` });
    assert.equal(snapshot.json.status, 'interrupted');
    assert.equal(snapshot.json.progress.currentMessageId, null);
  } finally {
    await interrupted.cleanup();
  }
});

test('goal-check validates the 15th message and never persists assistant text', async () => {
  const ctx = await setup({ allowLiveLlm: true });
  try {
    const started = await startRun(ctx, 'a');
    const runId = started.json.runId;
    await bind(ctx, runId, 'a', 'session-a');
    const wrong = await goalCheck(ctx, runId, {
      scenario: 'a',
      messageId: 'a05',
      assistantText: FINAL_ANSWER,
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.json.error, 'turn_invalid');
    const noSession = await goalCheck(ctx, runId, {
      scenario: 'a',
      messageId: 'a15',
      assistantText: FINAL_ANSWER,
    });
    assert.equal(noSession.status, 400);
  } finally {
    await ctx.cleanup();
  }
});

test('HTTP framing: 404/405/415/413 and invalid run ids', async () => {
  const ctx = await setup();
  try {
    const notFound = await invokeApi(ctx.handler, { url: `${API}/nope` });
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.error, 'not_found');

    const method = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/status`,
      body: {},
    });
    assert.equal(method.status, 405);
    assert.equal(method.headers.allow, 'GET');

    const media = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/config`,
      headers: { 'content-type': 'text/plain', 'content-length': '2' },
      body: '{}',
    });
    assert.equal(media.status, 415);
    assert.equal(media.json.error, 'unsupported_media_type');

    const large = await invokeApi(ctx.handler, {
      method: 'POST',
      url: `${API}/memory-search`,
      body: JSON.stringify({ blob: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(large.status, 413);
    assert.equal(large.json.error, 'body_too_large');

    const invalidRun = await invokeApi(ctx.handler, { url: `${API}/run/not-a-uuid` });
    assert.equal(invalidRun.status, 400);
    assert.equal(invalidRun.json.error, 'run_id_invalid');

    const missingRun = await invokeApi(ctx.handler, {
      url: `${API}/run/11111111-1111-4111-8111-111111111111`,
    });
    assert.equal(missingRun.status, 404);
    assert.equal(missingRun.json.error, 'run_not_found');
  } finally {
    await ctx.cleanup();
  }
});

test('a summary restored after restart keeps gates but no panel detail text', async () => {
  const home = await tempHome();
  const first = await createTestHost({ home, allowLiveLlm: true, persistRuns: true });
  const second = await createTestHost({ home, allowLiveLlm: true, persistRuns: true });
  try {
    const started = await startRun(first, 'a');
    const runId = started.json.runId;
    await runScenarioHappy(first, runId, 'a');
    assert.equal((await invokeApi(first.handler, { url: `${API}/run/${runId}` })).json.status, 'completed');

    // A fresh Host with the same home only sees the privacy-safe summary.
    const snapshot = await invokeApi(second.handler, { url: `${API}/run/${runId}` });
    assert.equal(snapshot.status, 200, snapshot.text);
    assert.equal(snapshot.json.status, 'completed');
    assert.equal(snapshot.json.gates.pass, true);
    assert.equal(snapshot.json.items.every((item) => !Object.hasOwn(item, 'answer')), true);
  } finally {
    await second.cleanup();
    await first.cleanup();
  }
});
