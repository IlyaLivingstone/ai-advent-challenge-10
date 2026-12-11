import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { checkPrivacy, normalizeForScan } from '../src/lib/privacy.js';
import { syntheticDataset, tempDir } from './helpers.js';

function pathsFor(dir) {
  return {
    projectDir: dir,
    readmeFile: path.join(dir, 'README.md'),
    uiFile: path.join(dir, 'ui', 'index.html'),
    tableFile: path.join(dir, 'reports', 'day29-table.md'),
    tableModelFile: path.join(dir, 'reports', 'day29-table.json'),
    itemsFile: path.join(dir, 'reports', 'day29-items.json'),
    matrixOutFile: path.join(dir, 'reports', 'day29-matrix.json'),
    verdictsFile: path.join(dir, 'reports', 'day29-verdicts.json'),
    rawDir: path.join(dir, 'reports', 'raw'),
    privateDir: path.join(dir, 'reports', 'private'),
    answersFile: path.join(dir, 'reports', 'private', 'day29-answers.jsonl'),
  };
}

async function prepare({ readme = null, report = null, answers = null, privateArtifact = null } = {}) {
  const dir = await tempDir();
  const paths = pathsFor(dir);
  await fs.mkdir(paths.rawDir, { recursive: true });
  if (readme !== null) {
    await fs.writeFile(paths.readmeFile, readme, 'utf8');
  }
  if (report !== null) {
    await fs.mkdir(path.dirname(paths.tableFile), { recursive: true });
    await fs.writeFile(paths.tableFile, report, 'utf8');
  }
  if (answers !== null) {
    await fs.mkdir(paths.privateDir, { recursive: true });
    await fs.writeFile(paths.answersFile, answers, 'utf8');
  }
  if (privateArtifact !== null) {
    await fs.mkdir(paths.privateDir, { recursive: true });
    await fs.writeFile(path.join(paths.privateDir, privateArtifact), 'x', 'utf8');
  }
  return { dir, paths, dataset: syntheticDataset() };
}

test('checkPrivacy: a clean report set passes', async () => {
  const { paths, dataset } = await prepare({
    readme: '# Day 29\n\nHarness для сравнения локальных LLM. Числа и sha256.',
    report: '| C1 | 9/10 | 4600 | 300 | 25.4 |',
  });
  const result = await checkPrivacy({ paths, dataset, phase: 'dev' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.ok(result.checkedFiles.includes('README.md'));
});

test('checkPrivacy: leaked question and expected-answer text are detected', async () => {
  const dataset = syntheticDataset();
  const leakedQuestion = dataset.questions[0].question;
  const leakedAnswer = dataset.questions[1].expectedAnswer;
  const { paths } = await prepare({
    readme: `# Day 29\n\nПример: ${leakedQuestion}\n\nОтвет: ${leakedAnswer}`,
  });
  const result = await checkPrivacy({ paths, dataset, phase: 'dev' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('утечка question:q01')));
  assert.ok(result.errors.some((message) => message.includes('утечка expected:q02')));
});

test('checkPrivacy: a fragment of a private answer/quote is detected in reports', async () => {
  const dataset = syntheticDataset();
  const answerText = 'There are three alpha tokens and the synthetic answer continues with a distinctive phrase.';
  const answers = `${JSON.stringify({
    configId: 'C1',
    questionId: 'q01',
    status: 'answered',
    answer: answerText,
    clarification: null,
    quotes: [{ chunk_id: '0123456789abcdef', quote: 'A synthetic chunk used by the Day 29 harness tests.' }],
  })}\n`;
  const { paths } = await prepare({
    readme: '# Day 29\n\nБез утечек.',
    report: `| C1 | ${answerText} |`,
    answers,
  });
  const result = await checkPrivacy({ paths, dataset, phase: 'dev' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('фрагмент ответа/цитаты')));
});

test('checkPrivacy: text that already exists in the public corpus is not a leak', async () => {
  const dataset = syntheticDataset();
  const publicText = 'Index config: embedder bge-m3, dim 1024, maxTokens 512, batch 8, normalize l2.';
  const privatePhrase = 'Модель добавила собственное пояснение, которого нет в корпусе.';
  const answers = `${JSON.stringify({
    configId: 'C1',
    questionId: 'q03',
    status: 'answered',
    answer: `dim 1024, maxTokens 512, batch 8. ${privatePhrase}`,
    clarification: null,
    quotes: [{ chunk_id: '0123456789abcdef', quote: publicText }],
  })}\n`;
  const { paths } = await prepare({
    readme: '# Day 29\n\nProvenance: embedder bge-m3, dim 1024, maxTokens 512, batch 8.',
    report: '| C1 | provenance | dim 1024 | maxTokens 512 | batch 8 |',
    answers,
  });

  const withCorpus = await checkPrivacy({
    paths,
    dataset,
    phase: 'dev',
    publicTexts: [publicText, 'dim 1024 maxTokens 512 batch 8'],
  });
  assert.equal(withCorpus.ok, true, withCorpus.errors.join('; '));
  assert.equal(withCorpus.publicTextCount, 2);

  // The same scan must still catch model text that is not in the public corpus.
  const withoutCorpus = await checkPrivacy({ paths, dataset, phase: 'dev' });
  assert.equal(withoutCorpus.ok, false);
  assert.ok(withoutCorpus.errors.some((message) => message.includes('фрагмент ответа/цитаты')));
});

test('checkPrivacy: public corpus allowance does not hide private corpus-adjacent prose', async () => {
  const dataset = syntheticDataset();
  const answerText = 'Answer prose that never appears in the public corpus and mentions qwertyuiop.';
  const answers = `${JSON.stringify({
    configId: 'C2',
    questionId: 'q05',
    status: 'answered',
    answer: answerText,
    clarification: null,
    quotes: [{ chunk_id: '0123456789abcdef', quote: 'A public chunk line that is in the corpus.' }],
  })}\n`;
  const { paths } = await prepare({
    readme: `# Day 29\n\n${answerText}`,
    answers,
  });
  const result = await checkPrivacy({
    paths,
    dataset,
    phase: 'dev',
    publicTexts: ['A public chunk line that is in the corpus.'],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('фрагмент ответа/цитаты')));
});

test('checkPrivacy: credential-like patterns fail the release', async () => {
  const { paths, dataset } = await prepare({
    readme: '# Day 29\n\nkey sk-abcdefghijklmnopqrstuvwx and password=hunter2secret\n',
  });
  const result = await checkPrivacy({ paths, dataset, phase: 'dev' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('openai_key')));
  assert.ok(result.errors.some((message) => message.includes('password')));
});

test('checkPrivacy: --phase final fails while private artifacts exist', async () => {
  const { paths, dataset } = await prepare({
    readme: '# Day 29\n\nБез утечек.',
    privateArtifact: 'day29-context.json',
  });
  const dev = await checkPrivacy({ paths, dataset, phase: 'dev' });
  assert.equal(dev.ok, true);
  assert.deepEqual(dev.privateArtifacts, ['day29-context.json']);
  const final = await checkPrivacy({ paths, dataset, phase: 'final' });
  assert.equal(final.ok, false);
  assert.ok(final.errors.some((message) => message.includes('reports/private/')));
});

test('normalizeForScan collapses case and punctuation for comparisons', () => {
  assert.equal(normalizeForScan('Привет, МИР! (2)'), 'привет мир 2');
  const dataset = syntheticDataset();
  const normalized = normalizeForScan(`  ${dataset.questions[0].question.toUpperCase()}  `);
  assert.equal(normalized, normalizeForScan(dataset.questions[0].question));
});
