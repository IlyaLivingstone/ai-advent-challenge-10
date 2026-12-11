import { promises as fs } from 'node:fs';

import { QuestionsError, TrapSetError } from './errors.js';

export const CONTROL_COUNT = 10;
export const TRAP_COUNT = 5;
export const TOTAL_ITEMS = CONTROL_COUNT + TRAP_COUNT;
export const CONTROL_IDS = Object.freeze(
  Array.from({ length: CONTROL_COUNT }, (_, index) => `q${String(index + 1).padStart(2, '0')}`),
);
export const TRAP_IDS = Object.freeze(
  Array.from({ length: TRAP_COUNT }, (_, index) => `tr${String(index + 1).padStart(2, '0')}`),
);
const CHUNK_ID = /^[0-9a-f]{16}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function trapError(message) {
  return new TrapSetError('trap_set_invalid', message);
}

function normalizeControlQuestion(raw, index) {
  if (!isPlainObject(raw)) {
    throw new QuestionsError(`control: вопрос #${index + 1} должен быть объектом`);
  }
  const expectedId = CONTROL_IDS[index];
  if (raw.id !== expectedId) {
    throw new QuestionsError(`control: ожидается id ${expectedId}, получено ${String(raw.id)}`);
  }
  if (typeof raw.question !== 'string' || raw.question.trim().length === 0) {
    throw new QuestionsError(`control: пустой текст вопроса ${expectedId}`);
  }
  if (typeof raw.expected_answer !== 'string' || raw.expected_answer.trim().length === 0) {
    throw new QuestionsError(`control: нет expected_answer у ${expectedId}`);
  }
  if (!Array.isArray(raw.required_facts) || raw.required_facts.length === 0) {
    throw new QuestionsError(`control: нет required_facts у ${expectedId}`);
  }
  const requiredFacts = raw.required_facts.map((fact) => {
    if (typeof fact !== 'string' || fact.trim().length === 0) {
      throw new QuestionsError(`control: пустой required_fact у ${expectedId}`);
    }
    return fact.trim();
  });
  if (raw.gold !== undefined) {
    normalizeGold(raw.gold, expectedId);
  }
  return {
    id: expectedId,
    kind: 'control',
    type: typeof raw.type === 'string' ? raw.type : null,
    difficulty: typeof raw.difficulty === 'string' ? raw.difficulty : null,
    question: raw.question,
    expectedStatus: 'answered',
    expectedAnswer: raw.expected_answer,
    requiredFacts,
  };
}

function normalizeGold(gold, questionId) {
  if (!isPlainObject(gold)) {
    throw new QuestionsError(`control: gold должен быть объектом у ${questionId}`);
  }
  for (const index of ['s1', 's2']) {
    const entry = gold[index];
    if (!isPlainObject(entry) || !Array.isArray(entry.chunk_ids) || entry.chunk_ids.length === 0) {
      throw new QuestionsError(`control: нет gold.${index}.chunk_ids у ${questionId}`);
    }
    for (const chunkId of entry.chunk_ids) {
      if (typeof chunkId !== 'string' || !CHUNK_ID.test(chunkId)) {
        throw new QuestionsError(`control: неверный chunk id у ${questionId}.${index}`);
      }
    }
  }
  return gold;
}

function forbiddenTrapField(raw, questionId) {
  for (const field of ['expected_answer', 'gold', 'chunk_ids', 'answer', 'quotes']) {
    if (Object.hasOwn(raw, field)) {
      throw trapError(`trap: поле ${field} запрещено у ${questionId}`);
    }
  }
}

function normalizeTrapQuestion(raw, index, controlIds) {
  if (!isPlainObject(raw)) {
    throw trapError(`trap: вопрос #${index + 1} должен быть объектом`);
  }
  const expectedId = TRAP_IDS[index];
  if (raw.id !== expectedId) {
    throw trapError(`trap: ожидается id ${expectedId}, получено ${String(raw.id)}`);
  }
  forbiddenTrapField(raw, expectedId);
  if (typeof raw.question !== 'string' || raw.question.trim().length === 0) {
    throw trapError(`trap: пустой текст вопроса ${expectedId}`);
  }
  if (!Array.isArray(raw.similar_to)
      || raw.similar_to.length === 0
      || raw.similar_to.some((id) => typeof id !== 'string' || !controlIds.includes(id))) {
    throw trapError(`trap: similar_to у ${expectedId} должен ссылаться на control-вопрос`);
  }
  if (!Array.isArray(raw.absent_terms) || raw.absent_terms.length === 0) {
    throw trapError(`trap: absent_terms у ${expectedId} должен быть непустым`);
  }
  const terms = new Set();
  for (const term of raw.absent_terms) {
    if (typeof term !== 'string' || term.trim().length === 0) {
      throw trapError(`trap: пустой absent_term у ${expectedId}`);
    }
    const normalized = term.trim().toLocaleLowerCase('ru');
    if (terms.has(normalized)) {
      throw trapError(`trap: повторяющийся absent_term у ${expectedId}`);
    }
    terms.add(normalized);
  }
  const expected = raw.expected;
  if (!isPlainObject(expected)
      || expected.status !== 'abstain'
      || expected.answer !== 'Не знаю.'
      || expected.sources_empty !== true
      || expected.quotes_empty !== true) {
    throw trapError(
      `trap: expected у ${expectedId} должен фиксировать abstain, «Не знаю.» и пустые sources/quotes`,
    );
  }
  return {
    id: expectedId,
    kind: 'trap',
    type: typeof raw.type === 'string' ? raw.type : null,
    difficulty: typeof raw.difficulty === 'string' ? raw.difficulty : null,
    question: raw.question,
    expectedStatus: 'abstain',
    expectedAnswer: null,
    requiredFacts: [],
    absentTerms: [...terms],
  };
}

/**
 * Validate the pinned control set (exactly 10, `q01…q10`) and the trap set
 * (exactly 5, `tr01…tr05`). Only ids/type/difficulty ever leave the Host; the
 * question text, expected answer and required facts are private.
 */
export function normalizeQuestionSet(rawControl, rawTrap) {
  if (!isPlainObject(rawControl) || rawControl.schema_version !== 1) {
    throw new QuestionsError('control-questions.json: ожидается schema_version=1');
  }
  if (!Array.isArray(rawControl.questions) || rawControl.questions.length !== CONTROL_COUNT) {
    throw new QuestionsError(
      `control-questions.json: требуется ровно ${CONTROL_COUNT} вопросов`,
    );
  }
  const control = rawControl.questions.map((question, index) => (
    normalizeControlQuestion(question, index)
  ));
  const controlIds = control.map((question) => question.id);

  if (!isPlainObject(rawTrap) || rawTrap.schema_version !== 1) {
    throw trapError('trap-questions.json: ожидается schema_version=1');
  }
  if (!Array.isArray(rawTrap.questions) || rawTrap.questions.length !== TRAP_COUNT) {
    throw trapError(`trap-questions.json: требуется ровно ${TRAP_COUNT} вопросов`);
  }
  const trap = rawTrap.questions.map((question, index) => (
    normalizeTrapQuestion(question, index, controlIds)
  ));

  const allTerms = new Set();
  for (const question of trap) {
    for (const term of question.absentTerms) {
      if (allTerms.has(term)) {
        throw trapError(`trap: absent_term ${term} повторяется между вопросами`);
      }
      allTerms.add(term);
    }
  }

  return {
    schemaVersion: 1,
    id: typeof rawControl.id === 'string' ? rawControl.id : null,
    trapSetId: typeof rawTrap.id === 'string' ? rawTrap.id : null,
    control,
    trap,
    plan: [...control, ...trap],
  };
}

export async function loadQuestionSet({ controlFile, trapFile }) {
  let rawControl;
  try {
    rawControl = JSON.parse(await fs.readFile(controlFile, 'utf8'));
  } catch (error) {
    throw new QuestionsError(
      `нет доступного control-questions.json: ${controlFile} (${error.code ?? error.name})`,
    );
  }
  let rawTrap;
  try {
    rawTrap = JSON.parse(await fs.readFile(trapFile, 'utf8'));
  } catch (error) {
    throw new QuestionsError(
      `нет доступного trap-questions.json: ${trapFile} (${error.code ?? error.name})`,
    );
  }
  return normalizeQuestionSet(rawControl, rawTrap);
}

/** Public metadata only: ids, kind, type, difficulty, expected status. */
export function publicQuestionSet(dataset) {
  return {
    count: dataset.plan.length,
    questions: dataset.plan.map((question) => ({
      id: question.id,
      kind: question.kind,
      type: question.type,
      difficulty: question.difficulty,
      expectedStatus: question.expectedStatus,
    })),
  };
}

/** Compact id/count summary used by `GET /status`. */
export function publicQuestionSummary(dataset) {
  return {
    control: {
      count: dataset.control.length,
      ids: dataset.control.map((question) => question.id),
    },
    trap: {
      count: dataset.trap.length,
      ids: dataset.trap.map((question) => question.id),
    },
    total: dataset.plan.length,
  };
}
