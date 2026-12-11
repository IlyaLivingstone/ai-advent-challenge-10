import { HarnessError } from './errors.js';
import { readJson, sha256File } from './fsutil.js';

const CONTROL_IDS = Object.freeze(
  Array.from({ length: 10 }, (_, index) => `q${String(index + 1).padStart(2, '0')}`),
);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Load the 10 Day 28 control questions from the read-only public dataset.
 *
 * The returned objects contain question text and expected answers, so they are
 * kept in memory only: public reports carry ids, scores and counts, while the
 * text-bearing manual-review file lives under `reports/private/`.
 */
export async function loadControlSet({ file, expectedSha256, expectedIds = CONTROL_IDS }) {
  const sha256 = await sha256File(file);
  if (expectedSha256 && sha256 !== expectedSha256) {
    throw new HarnessError(
      'dataset_changed',
      'контрольный dataset Day 28 изменился: sha256 не совпадает с матрицей '
        + `(ожидался ${expectedSha256}, фактический ${sha256})`,
      { expectedSha256, actualSha256: sha256 },
    );
  }
  const raw = await readJson(file, 'control-questions.json');
  if (raw.schema_version !== 1) {
    throw new HarnessError('dataset_invalid', 'control-questions.json: schema_version должен быть 1');
  }
  if (!Array.isArray(raw.questions) || raw.questions.length !== 10) {
    throw new HarnessError('dataset_invalid', 'control-questions.json: требуется ровно 10 control');
  }

  const questions = raw.questions.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new HarnessError('dataset_invalid', `control #${index + 1}: ожидается объект`);
    }
    const expectedId = expectedIds[index];
    if (entry.id !== expectedId) {
      throw new HarnessError(
        'dataset_invalid',
        `control #${index + 1}: ожидается id ${expectedId}, получено ${String(entry.id)}`,
      );
    }
    if (typeof entry.question !== 'string' || entry.question.trim().length === 0) {
      throw new HarnessError('dataset_invalid', `${expectedId}: пустой question`);
    }
    if (typeof entry.expected_answer !== 'string' || entry.expected_answer.trim().length === 0) {
      throw new HarnessError('dataset_invalid', `${expectedId}: пустой expected_answer`);
    }
    if (!Array.isArray(entry.required_facts) || entry.required_facts.length === 0) {
      throw new HarnessError('dataset_invalid', `${expectedId}: пустой required_facts`);
    }
    const requiredFacts = entry.required_facts.map((fact) => {
      if (typeof fact !== 'string' || fact.trim().length === 0) {
        throw new HarnessError('dataset_invalid', `${expectedId}: пустой required_fact`);
      }
      return fact.trim();
    });
    const goldS1 = Array.isArray(entry.gold?.s1?.chunk_ids)
      ? entry.gold.s1.chunk_ids.filter((id) => typeof id === 'string')
      : [];
    return {
      id: expectedId,
      kind: 'control',
      type: typeof entry.type === 'string' ? entry.type : null,
      difficulty: typeof entry.difficulty === 'string' ? entry.difficulty : null,
      question: entry.question,
      expectedAnswer: entry.expected_answer,
      requiredFacts,
      goldChunkIdsS1: goldS1,
    };
  });

  return {
    id: typeof raw.id === 'string' ? raw.id : 'day28-public-control-set',
    sha256,
    file,
    questions,
    ids: questions.map((question) => question.id),
    /** Explicit marker: the payload contains text and must not be committed. */
    textBearing: true,
  };
}

export function publicControlSet(dataset) {
  return {
    id: dataset.id,
    sha256: dataset.sha256,
    count: dataset.questions.length,
    questions: dataset.questions.map((question) => ({
      id: question.id,
      type: question.type,
      difficulty: question.difficulty,
      requiredFacts: question.requiredFacts.length,
      goldChunksS1: question.goldChunkIdsS1.length,
    })),
  };
}
