import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  parseManifest,
  parseOllamaList,
  readModelDisk,
  scanStore,
  splitModelName,
} from '../src/lib/disk.js';

const fixturePath = path.join(import.meta.dirname, '..', 'fixtures', 'manifest-qwen.json');
const manifest = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test('parseManifest deduplicates digests and separates weights from aux', () => {
  const parsed = parseManifest(manifest);
  assert.equal(parsed.duplicateDigests.length, 1);
  assert.equal(parsed.weightsBytes, 1000);
  assert.equal(parsed.auxBytes, 483 + 100 + 130 + 59);
  assert.equal(parsed.uniqueTotalBytes, 1000 + 483 + 100 + 130 + 59);
  assert.equal(parsed.weightsLayers, 1);
  assert.equal(parsed.auxLayers, 4);
});

test('parseManifest rejects an entry without digest', () => {
  assert.throws(() => parseManifest({ layers: [{ mediaType: 'x', size: 1 }] }), /digest/);
});

test('splitModelName handles tags and latest', () => {
  assert.deepEqual(splitModelName('qwen:1.8b'), { name: 'qwen', tag: '1.8b' });
  assert.deepEqual(splitModelName('deepseek-r1'), { name: 'deepseek-r1', tag: 'latest' });
});

function makeModelsDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'day26-models-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifestDir = path.join(root, 'manifests', 'registry.ollama.ai', 'library', 'qwen');
  fs.mkdirSync(manifestDir, { recursive: true });
  fs.writeFileSync(path.join(manifestDir, '1.8b'), JSON.stringify(manifest));
  fs.mkdirSync(path.join(root, 'blobs'), { recursive: true });
  const parsed = parseManifest(manifest);
  for (const entry of parsed.uniqueEntries) {
    const blob = path.join(root, 'blobs', entry.digest.replace(':', '-'));
    fs.writeFileSync(blob, Buffer.alloc(entry.size));
  }
  return root;
}

test('readModelDisk reports exact bytes and validates blobs', (t) => {
  const modelsDir = makeModelsDir(t);
  const model = readModelDisk('qwen:1.8b', {
    modelsDir,
    digest: 'abc',
    details: { family: 'qwen2', parameter_size: '2B', quantization_level: 'Q4_0', context_length: 32768 },
  });
  assert.equal(model.disk.weightsBytes, 1000);
  assert.equal(model.disk.uniqueTotalBytes, 1772);
  assert.equal(model.disk.contextLength ?? model.contextLength, 32768);
  assert.equal(model.disk.blobsMatchManifest, true);
  assert.equal(Number.isFinite(model.disk.gib), true);
  assert.equal(Number.isFinite(model.disk.gb), true);
  assert.equal(model.disk.manifestPath.endsWith(path.join('library', 'qwen', '1.8b')), true);
});

test('readModelDisk flags a blob whose size differs from the manifest', (t) => {
  const modelsDir = makeModelsDir(t);
  const blob = path.join(
    modelsDir,
    'blobs',
    'sha256-2222222222222222222222222222222222222222222222222222222222222222',
  );
  fs.writeFileSync(blob, Buffer.alloc(10));
  const model = readModelDisk('qwen:1.8b', { modelsDir });
  assert.equal(model.disk.blobsMatchManifest, false);
  assert.equal(model.disk.blobChecks.some((check) => check.match === false), true);
});

test('scanStore deduplicates globally across manifests', (t) => {
  const modelsDir = makeModelsDir(t);
  const store = scanStore(modelsDir);
  assert.equal(store.manifestCount, 1);
  assert.equal(store.uniqueBlobCount, 5);
  assert.equal(store.uniqueBytes, 1772);
  assert.deepEqual(store.models, ['qwen:1.8b']);
});

test('parseOllamaList reads the reference size column', () => {
  const rows = parseOllamaList(
    'NAME                ID              SIZE      MODIFIED\n' +
      'qwen:1.8b           b6e8ec2e7126    1.1 GB    7 months ago\n' +
      'deepseek-r1:8b      6995872bfe4c    5.2 GB    15 months ago\n',
  );
  assert.equal(rows['qwen:1.8b'].sizeText, '1.1 GB');
  assert.equal(rows['deepseek-r1:8b'].sizeBytes, 5.2e9);
});
