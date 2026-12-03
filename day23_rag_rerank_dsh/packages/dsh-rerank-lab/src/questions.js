import { promises as fs } from 'node:fs';
import { QuestionsError } from './errors.js';

const MAX_QUESTIONS = 10;
const CHUNK_ID = /^[0-9a-f]{16}$/;
const QUESTION_ID = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Validate the pinned gold set. Only the runner's `questions.json` is a valid
 * source; this loader intentionally rejects extra shapes instead of guessing.
 */
export function normalizeQuestionSet(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new QuestionsError('questions.json должен быть JSON-объектом');
  }
  if (raw.schema_version !== 1) {
    throw new QuestionsError('questions.json: ожидается schema_version=1');
  }
  if (!Array.isArray(raw.questions) || raw.questions.length === 0) {
    throw new QuestionsError('questions.json: нет вопросов');
  }
  if (raw.questions.length > MAX_QUESTIONS) {
    throw new QuestionsError(`questions.json: больше ${MAX_QUESTIONS} вопросов`);
  }

  const seen = new Set();
  const questions = raw.questions.map((question) => {
    if (!question || typeof question !== 'object' || Array.isArray(question)) {
      throw new QuestionsError('questions.json: вопрос должен быть объектом');
    }
    const id = question.id;
    if (typeof id !== 'string' || !QUESTION_ID.test(id)) {
      throw new QuestionsError(`questions.json: неверный id вопроса ${String(id)}`);
    }
    if (seen.has(id)) {
      throw new QuestionsError(`questions.json: повторяющийся id ${id}`);
    }
    seen.add(id);
    if (typeof question.question !== 'string' || question.question.trim().length === 0) {
      throw new QuestionsError(`questions.json: пустой текст вопроса ${id}`);
    }
    const gold = normalizeGold(question.gold, id);
    return {
      id,
      type: typeof question.type === 'string' ? question.type : null,
      difficulty: typeof question.difficulty === 'string' ? question.difficulty : null,
      question: question.question,
      gold,
    };
  });

  return {
    schemaVersion: 1,
    id: typeof raw.id === 'string' ? raw.id : null,
    questions,
  };
}

function normalizeGold(gold, questionId) {
  if (!gold || typeof gold !== 'object' || Array.isArray(gold)) {
    throw new QuestionsError(`questions.json: нет gold у ${questionId}`);
  }
  const result = {};
  for (const index of ['s1', 's2']) {
    const entry = gold[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new QuestionsError(`questions.json: нет gold.${index} у ${questionId}`);
    }
    const chunkIds = normalizeChunkIds(entry.chunk_ids, `${questionId}.gold.${index}.chunk_ids`);
    const required = normalizeChunkIds(
      entry.required_chunk_ids,
      `${questionId}.gold.${index}.required_chunk_ids`,
    );
    const chunkSet = new Set(chunkIds);
    for (const id of required) {
      if (!chunkSet.has(id)) {
        throw new QuestionsError(
          `questions.json: required ${id} отсутствует в chunk_ids у ${questionId}.${index}`,
        );
      }
    }
    result[index] = {
      chunk_ids: chunkIds,
      required_chunk_ids: required,
    };
  }
  return result;
}

function normalizeChunkIds(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new QuestionsError(`questions.json: ${label} должен быть непустым массивом`);
  }
  const result = [];
  const seen = new Set();
  for (const id of value) {
    if (typeof id !== 'string' || !CHUNK_ID.test(id)) {
      throw new QuestionsError(`questions.json: неверный chunk id в ${label}`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export async function loadQuestionSet(file) {
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    throw new QuestionsError(`нет доступного questions.json: ${file} (${error.code ?? error.name})`);
  }
  return normalizeQuestionSet(raw);
}

/**
 * Public metadata only: ids, type/difficulty, and gold counters. The question
 * text, expected answer, required facts, answer documents, and locator never
 * leave the Host.
 */
export function publicQuestionSet(dataset) {
  return {
    count: dataset.questions.length,
    questions: dataset.questions.map((question) => ({
      id: question.id,
      type: question.type,
      difficulty: question.difficulty,
      gold: {
        s1: goldCounts(question.gold.s1),
        s2: goldCounts(question.gold.s2),
      },
    })),
  };
}

function goldCounts(gold) {
  return {
    chunks: gold.chunk_ids.length,
    required: gold.required_chunk_ids.length,
  };
}

/** Batch question for the Java service: selected-index gold only. */
export function toBatchQuestion(question, indexes) {
  const gold = {};
  for (const index of indexes) {
    gold[index] = {
      chunk_ids: [...question.gold[index].chunk_ids],
      required_chunk_ids: [...question.gold[index].required_chunk_ids],
    };
  }
  return { id: question.id, query: question.question, gold };
}
