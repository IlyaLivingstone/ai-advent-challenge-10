import { promises as fs } from 'node:fs';

import { ScenarioError } from './errors.js';

export const SCENARIO_IDS = Object.freeze(['a', 'b']);
export const MESSAGE_COUNT = 15;
export const FOLLOWUP_COUNT = 5;
export const GOLD_INDEXES = Object.freeze(['s1', 's2']);
const CHUNK_ID = /^[0-9a-f]{16}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message) {
  return new ScenarioError('scenarios_unavailable', message, 503);
}

function validateGold(raw, messageId) {
  if (!isPlainObject(raw)) {
    throw invalid(`gold у ${messageId} должен быть объектом`);
  }
  const result = {};
  for (const index of GOLD_INDEXES) {
    const entry = raw[index];
    if (!isPlainObject(entry)) {
      throw invalid(`gold.${index} у ${messageId} должен быть объектом`);
    }
    if (!Array.isArray(entry.required_chunk_ids) || entry.required_chunk_ids.length === 0) {
      throw invalid(`gold.${index}.required_chunk_ids у ${messageId} пуст`);
    }
    if (!Array.isArray(entry.chunk_ids) || entry.chunk_ids.length === 0) {
      throw invalid(`gold.${index}.chunk_ids у ${messageId} пуст`);
    }
    const chunkIds = entry.chunk_ids.map((id) => {
      if (typeof id !== 'string' || !CHUNK_ID.test(id)) {
        throw invalid(`gold.${index}.chunk_ids у ${messageId}: неверный chunk id`);
      }
      return id;
    });
    const chunkSet = new Set(chunkIds);
    const required = entry.required_chunk_ids.map((id) => {
      if (typeof id !== 'string' || !CHUNK_ID.test(id)) {
        throw invalid(`gold.${index}.required_chunk_ids у ${messageId}: неверный chunk id`);
      }
      if (!chunkSet.has(id)) {
        throw invalid(`gold.${index}.required у ${messageId} не подмножество chunk_ids`);
      }
      return id;
    });
    result[index] = { required, chunkIds };
  }
  return result;
}

function validateRestore(raw, message, followup) {
  if (!isPlainObject(raw)) {
    throw invalid(`restore у ${message.id} должен быть объектом`);
  }
  if (raw.required !== followup) {
    throw invalid(`restore.required у ${message.id} должен быть ${followup}`);
  }
  if (followup) {
    if (typeof raw.reference_standalone !== 'string' || raw.reference_standalone.trim().length === 0) {
      throw invalid(`restore.reference_standalone у ${message.id} обязателен`);
    }
  } else if (raw.reference_standalone !== null && raw.reference_standalone !== undefined) {
    throw invalid(`restore.reference_standalone у ${message.id} должен быть null`);
  }
  return {
    required: followup,
    dependsOn: Array.isArray(raw.depends_on) ? [...raw.depends_on] : [],
    missing: Array.isArray(raw.missing) ? [...raw.missing] : [],
    referenceStandalone: followup ? raw.reference_standalone : null,
  };
}

function validateMessage(raw, position) {
  if (!isPlainObject(raw)) {
    throw invalid(`сообщение #${position + 1} должно быть объектом`);
  }
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
    throw invalid(`сообщение #${position + 1}: пустой id`);
  }
  if (raw.turn !== position + 1) {
    throw invalid(`сообщение ${raw.id}: turn должен быть ${position + 1}`);
  }
  if (typeof raw.text !== 'string' || raw.text.trim().length === 0) {
    throw invalid(`сообщение ${raw.id}: пустой текст`);
  }
  if (typeof raw.kind !== 'string' || raw.kind.length === 0) {
    throw invalid(`сообщение ${raw.id}: пустой kind`);
  }
  const followup = raw.followup === true;
  if (raw.followup !== undefined && raw.followup !== false && raw.followup !== true) {
    throw invalid(`сообщение ${raw.id}: followup должен быть boolean`);
  }
  if (!followup && raw.followup_index !== null && raw.followup_index !== undefined) {
    throw invalid(`сообщение ${raw.id}: followup_index только у follow-up`);
  }
  const restore = validateRestore(raw.restore ?? {}, raw, followup);
  const gold = validateGold(raw.gold, raw.id);
  let comparison = null;
  if (followup) {
    if (Number.isInteger(raw.followup_index) === false
        || raw.followup_index < 1
        || raw.followup_index > FOLLOWUP_COUNT) {
      throw invalid(`сообщение ${raw.id}: followup_index должен быть 1..${FOLLOWUP_COUNT}`);
    }
    if (!isPlainObject(raw.comparison)) {
      throw invalid(`сообщение ${raw.id}: comparison обязателен у follow-up`);
    }
    comparison = {
      rawExpectation: typeof raw.comparison.raw_expectation === 'string'
        ? raw.comparison.raw_expectation
        : null,
      restoredExpectation: typeof raw.comparison.restored_expectation === 'string'
        ? raw.comparison.restored_expectation
        : null,
    };
  }
  return {
    id: raw.id,
    turn: raw.turn,
    kind: raw.kind,
    followup,
    followupIndex: followup ? raw.followup_index : null,
    text: raw.text,
    restore,
    comparison,
    gold,
    memoryUpdate: isPlainObject(raw.memory_update) ? raw.memory_update : null,
  };
}

function validateGoalRetention(raw) {
  if (!isPlainObject(raw)) {
    throw invalid('memory.goal_retention должен быть объектом');
  }
  if (typeof raw.message_id !== 'string' || raw.message_id.length === 0) {
    throw invalid('memory.goal_retention.message_id обязателен');
  }
  if (typeof raw.must_cite_source !== 'boolean') {
    throw invalid('memory.goal_retention.must_cite_source должен быть boolean');
  }
  if (!Array.isArray(raw.required_anchor_groups) || raw.required_anchor_groups.length === 0) {
    throw invalid('memory.goal_retention.required_anchor_groups пуст');
  }
  const groups = raw.required_anchor_groups.map((group) => {
    if (!isPlainObject(group) || typeof group.id !== 'string' || group.id.length === 0) {
      throw invalid('anchor group без id');
    }
    if (!Array.isArray(group.any_of) || group.any_of.length === 0
        || group.any_of.some((anchor) => typeof anchor !== 'string' || anchor.length === 0)) {
      throw invalid(`anchor group ${group.id}: any_of пуст`);
    }
    return { id: group.id, anyOf: [...group.any_of] };
  });
  return {
    messageId: raw.message_id,
    mustCiteSource: raw.must_cite_source,
    requiredAnchorGroups: groups,
  };
}

function validateMemory(raw) {
  if (!isPlainObject(raw)) throw invalid('memory должен быть объектом');
  if (typeof raw.goal !== 'string' || raw.goal.trim().length === 0) {
    throw invalid('memory.goal обязателен');
  }
  const list = (value, label) => {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
      throw invalid(`memory.${label} должен быть массивом непустых строк`);
    }
    return [...value];
  };
  return {
    goal: raw.goal,
    constraintsExpected: list(raw.constraints_expected ?? [], 'constraints_expected'),
    clarifiedExpected: list(raw.clarified_expected ?? [], 'clarified_expected'),
    goalRetention: validateGoalRetention(raw.goal_retention),
  };
}

/** Validate one authored scenario file (contract §5.1/§5.2). */
export function normalizeScenario(raw, expectedId = null) {
  if (!isPlainObject(raw)) throw invalid('сценарий должен быть объектом');
  if (raw.schema_version !== 1) throw invalid('сценарий: schema_version должен быть 1');
  const id = raw.scenario;
  if (!SCENARIO_IDS.includes(id)) {
    throw invalid(`сценарий: неизвестный scenario ${String(id)}`);
  }
  if (expectedId && id !== expectedId) {
    throw invalid(`сценарий: ожидается ${expectedId}, получено ${id}`);
  }
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
    throw invalid(`сценарий ${id}: пустой title`);
  }
  if (!Array.isArray(raw.messages) || raw.messages.length !== MESSAGE_COUNT) {
    throw invalid(`сценарий ${id}: требуется ровно ${MESSAGE_COUNT} сообщений`);
  }
  const messages = raw.messages.map(validateMessage);
  const ids = new Set();
  for (const message of messages) {
    if (ids.has(message.id)) throw invalid(`сценарий ${id}: повторяющийся id ${message.id}`);
    ids.add(message.id);
  }
  const followups = messages.filter((message) => message.followup);
  if (followups.length !== FOLLOWUP_COUNT) {
    throw invalid(`сценарий ${id}: требуется ровно ${FOLLOWUP_COUNT} follow-up`);
  }
  const indexes = new Set(followups.map((message) => message.followupIndex));
  if (indexes.size !== FOLLOWUP_COUNT) {
    throw invalid(`сценарий ${id}: followup_index должны быть уникальны 1..5`);
  }
  const last = messages.at(-1);
  if (last.kind !== 'goal_check') {
    throw invalid(`сценарий ${id}: последнее сообщение должно быть goal_check`);
  }
  if (raw.run?.message_count !== MESSAGE_COUNT) {
    throw invalid(`сценарий ${id}: run.message_count должен быть ${MESSAGE_COUNT}`);
  }
  if (raw.run?.followup_count !== FOLLOWUP_COUNT) {
    throw invalid(`сценарий ${id}: run.followup_count должен быть ${FOLLOWUP_COUNT}`);
  }
  if (raw.run?.goal_check_message_id !== last.id) {
    throw invalid(`сценарий ${id}: run.goal_check_message_id должен быть ${last.id}`);
  }
  const memory = validateMemory(raw.memory ?? {});
  if (memory.goalRetention.messageId !== last.id) {
    throw invalid(`сценарий ${id}: goal_retention.message_id должен быть ${last.id}`);
  }
  return {
    id,
    title: raw.title,
    schemaVersion: 1,
    messages,
    byId: new Map(messages.map((message) => [message.id, message])),
    followups,
    memory,
    goalCheckMessageId: last.id,
    messageCount: messages.length,
    followupCount: followups.length,
    defaultIndex: raw.run?.default_index ?? 's1',
    defaultTopK: raw.run?.default_top_k ?? 5,
  };
}

export async function loadScenarioFile(file, expectedId) {
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    throw invalid(`не удалось прочитать ${file}: ${error?.code ?? error?.name ?? 'error'}`);
  }
  return normalizeScenario(raw, expectedId);
}

/**
 * Load both authored scenario files. `runner`/`panel` receive only the public
 * half; gold, comparison, memory_update and reference_standalone stay in the
 * run/evaluator layer.
 */
export async function loadScenarios({ scenarioFiles } = {}) {
  const files = scenarioFiles ?? {};
  const a = await loadScenarioFile(files.a, 'a');
  const b = await loadScenarioFile(files.b, 'b');
  return {
    a,
    b,
    byId: { a, b },
    total: 2,
  };
}

export function publicScenario(scenario) {
  return {
    id: scenario.id,
    title: scenario.title,
    messageCount: scenario.messageCount,
    followupCount: scenario.followupCount,
    goalCheckMessageId: scenario.goalCheckMessageId,
    messages: scenario.messages.map((message) => ({
      id: message.id,
      turn: message.turn,
      kind: message.kind,
      followup: message.followup,
      followup_index: message.followupIndex,
      text: message.text,
    })),
  };
}

/** `GET /scenarios`: texts and counters only; no gold, expected or restore reference. */
export function publicScenarios(dataset) {
  return {
    ok: true,
    schemaVersion: 1,
    count: dataset.total,
    scenarios: SCENARIO_IDS.map((id) => publicScenario(dataset.byId[id])),
  };
}

export function publicScenarioSummary(dataset) {
  const result = {};
  for (const id of SCENARIO_IDS) {
    const scenario = dataset.byId[id];
    result[id] = {
      id,
      title: scenario.title,
      messageCount: scenario.messageCount,
      followupCount: scenario.followupCount,
      goalCheckMessageId: scenario.goalCheckMessageId,
    };
  }
  return { ...result, total: dataset.total };
}

/** Gold ids for one message/index. Run/evaluator only, never sent to the chat tool. */
export function goldFor(scenario, index, message) {
  const entry = message?.gold?.[index];
  if (!entry) {
    throw new ScenarioError(
      'scenarios_unavailable',
      `у ${scenario.id}/${message?.id ?? '?'} нет gold для индекса ${index}`,
      503,
    );
  }
  return { required: [...entry.required], chunkIds: [...entry.chunkIds] };
}
