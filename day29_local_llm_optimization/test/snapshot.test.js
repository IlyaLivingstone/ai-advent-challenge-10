import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { openProject } from '../src/lib/project.js';
import {
  buildSnapshot,
  readSnapshot,
  SnapshotRetrieval,
  validateSnapshot,
  writeSnapshot,
} from '../src/lib/snapshot.js';
import { syntheticDataset, syntheticHits, tempDir } from './helpers.js';

async function makeSnapshot(overrides = {}) {
  const project = await openProject();
  const dataset = syntheticDataset();
  const hits = syntheticHits();
  const results = dataset.questions.map((question) => ({
    questionId: question.id,
    retrievalMs: 42,
    contextSimilarity: Math.max(...hits.map((hit) => hit.vectorSimilarity)),
    hits,
  }));
  const snapshot = buildSnapshot({
    retrieval: { provenance: { mode: 'java', scoreSemantics: 'lucene-cosine' } },
    dataset,
    matrix: project.matrix,
    results,
    host: 'test-host',
  });
  return { project, dataset, snapshot, ...overrides };
}

test('buildSnapshot / validateSnapshot: valid capture passes with gold 10/10', async () => {
  const { project, dataset, snapshot } = await makeSnapshot();
  assert.equal(snapshot.id, 'day29-context-snapshot-v1');
  assert.equal(snapshot.items.length, 10);
  assert.equal(snapshot.index, 's1');
  assert.equal(snapshot.topK, project.matrix.fixed.top_k);
  assert.equal(snapshot.datasetSha256, project.matrix.dataset.sha256);
  const validation = validateSnapshot(snapshot, { matrix: project.matrix, dataset });
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.allGold, true);
  assert.equal(validation.byQuestion.get('q01').retrievalMs, 42);
  assert.match(snapshot.contentSha256, /^[0-9a-f]{64}$/);
});

test('validateSnapshot: wrong hashes, missing items and bad hits are reported', async () => {
  const { project, dataset, snapshot } = await makeSnapshot();
  const broken = structuredClone(snapshot);
  broken.datasetSha256 = 'f'.repeat(64);
  broken.chunksSha256 = 'e'.repeat(64);
  broken.topK = 3;
  broken.items = broken.items.slice(0, 8);
  broken.items[0].hits[0].text = '';
  broken.items[1].hits[0].vectorSimilarity = undefined;
  const validation = validateSnapshot(broken, { matrix: project.matrix, dataset });
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((message) => message.includes('datasetSha256')));
  assert.ok(validation.errors.some((message) => message.includes('chunksSha256')));
  assert.ok(validation.errors.some((message) => message.includes('topK')));
  assert.ok(validation.errors.some((message) => message.includes('нет item для q09')));
  assert.ok(validation.errors.some((message) => message.includes('без text')));
  assert.ok(validation.errors.some((message) => message.includes('без vectorSimilarity')));
});

test('SnapshotRetrieval: replays the identical hits and reports provenance', async () => {
  const { project, dataset, snapshot } = await makeSnapshot();
  const retrieval = new SnapshotRetrieval(snapshot, validateSnapshot(snapshot, {
    matrix: project.matrix,
    dataset,
  }));
  const result = await retrieval.context({ questionId: 'q03', question: 'ignored' });
  assert.equal(result.retrievalMs, 42);
  assert.equal(result.hits.length, syntheticHits().length);
  assert.equal(result.provenance.mode, 'snapshot');
  assert.equal(result.provenance.host, 'test-host');
  assert.equal(result.hits[0].chunk_id, '0123456789abcdef');
  await retrieval.stop();
});

test('SnapshotRetrieval.load: a tampered snapshot is a hard error', async () => {
  const { project, dataset, snapshot } = await makeSnapshot();
  const dir = await tempDir();
  const file = path.join(dir, 'snapshot.json');
  await writeSnapshot(file, snapshot);
  const loaded = await SnapshotRetrieval.load({ file, matrix: project.matrix, dataset });
  assert.equal(loaded.retrieval.byQuestion.size, 10);

  const broken = structuredClone(snapshot);
  broken.schemaVersion = 2;
  await fs.writeFile(file, JSON.stringify(broken), 'utf8');
  await assert.rejects(
    SnapshotRetrieval.load({ file, matrix: project.matrix, dataset }),
    /snapshot невалиден/,
  );
  const read = await readSnapshot(file);
  assert.equal(read.schemaVersion, 2);
});
