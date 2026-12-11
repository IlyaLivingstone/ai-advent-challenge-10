#!/usr/bin/env node
/**
 * Privacy check: imported store, `/results` model and server-rendered HTML must
 * never contain question/answer/quote/expected/required/prompt/chunk text.
 * Public datasets are the only allowed place for question/gold text.
 */

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Day28Importer } from '../packages/dsh-day28-minimal-gateway/src/import-day28.js';
import { buildResultsModel } from '../packages/dsh-day28-minimal-gateway/src/table-model.js';
import { renderPage } from '../packages/dsh-day28-minimal-gateway/src/render.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function datasetStrings() {
  const strings = new Set();
  const chunkIds = new Set();
  for (const file of ['control-questions.json', 'trap-questions.json']) {
    const json = JSON.parse(await fs.readFile(path.join(ROOT, 'public-index', 'datasets', file), 'utf8'));
    for (const question of json.questions ?? []) {
      for (const field of ['question', 'expected_answer']) {
        if (typeof question[field] === 'string' && question[field].length >= 25) strings.add(question[field]);
      }
      for (const fact of question.required_facts ?? []) {
        if (typeof fact === 'string' && fact.length >= 25) strings.add(fact);
      }
      for (const index of ['s1', 's2']) {
        for (const id of question.gold?.[index]?.chunk_ids ?? []) chunkIds.add(id);
      }
    }
  }
  return { strings: [...strings], chunkIds: [...chunkIds] };
}

function walkKeys(value, keys = []) {
  if (!value || typeof value !== 'object') return keys;
  if (Array.isArray(value)) {
    for (const entry of value) walkKeys(entry, keys);
    return keys;
  }
  for (const [key, child] of Object.entries(value)) {
    keys.push(key);
    walkKeys(child, keys);
  }
  return keys;
}

const FORBIDDEN_KEYS = new Set([
  'rationale',
  'expected_answer',
  'expectedAnswer',
  'required_facts',
  'requiredFacts',
  'gold',
  'chunkText',
]);

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'day28-minimal-privacy-'));
let failed = 0;
try {
  const { strings, chunkIds } = await datasetStrings();
  assert.ok(strings.length >= 10, 'dataset private strings not loaded');
  const importer = new Day28Importer({
    home,
    projectRoot: ROOT,
    reportPath: path.join(
      ROOT, 'packages', 'dsh-day28-minimal-gateway', 'test', 'fixtures', 'day28-public-results.json',
    ),
    runsDir: path.join(home, 'no-runtime-runs'),
  });
  const result = await importer.importNow({});
  assert.equal(result.imported, true, importer.state.error ?? 'import failed');

  const storeText = await fs.readFile(
    path.join(home, 'day28-minimal-rag', 'imported', `${importer.store.importId}.json`),
    'utf8',
  );
  const store = JSON.parse(storeText);
  const keys = new Set(walkKeys(store));
  for (const key of FORBIDDEN_KEYS) {
    if (keys.has(key)) {
      failed += 1;
      console.error(`[check-privacy] FAIL imported store contains key ${key}`);
    }
  }

  // Scan every JSON file in the runtime store, not only the imported snapshot.
  const storeFiles = [];
  async function walkJson(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await walkJson(absolute);
      else if (entry.isFile() && entry.name.endsWith('.json')) storeFiles.push(absolute);
    }
  }
  await walkJson(path.join(home, 'day28-minimal-rag'));
  for (const file of storeFiles) {
    const text = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(text);
    const fileKeys = new Set(walkKeys(parsed));
    for (const key of FORBIDDEN_KEYS) {
      if (fileKeys.has(key)) {
        failed += 1;
        console.error(`[check-privacy] FAIL ${path.basename(file)} contains key ${key}`);
      }
    }
    for (const privateText of strings) {
      if (text.includes(privateText)) {
        failed += 1;
        console.error(`[check-privacy] FAIL ${path.basename(file)} leaks dataset text`);
      }
    }
  }

  const model = buildResultsModel({ view: 'imported', imported: store });
  const modelText = JSON.stringify(model);
  const html = renderPage(model);
  for (const text of [storeText, modelText, html]) {
    if (text.includes('<question>') || text.includes('<chunk ')) {
      failed += 1;
      console.error('[check-privacy] FAIL prompt markup leaked');
    }
    for (const privateText of strings) {
      if (text.includes(privateText)) {
        failed += 1;
        console.error(`[check-privacy] FAIL dataset text leaked: ${privateText.slice(0, 48)}…`);
      }
    }
    for (const chunkId of chunkIds) {
      if (text.includes(chunkId)) {
        failed += 1;
        console.error(`[check-privacy] FAIL gold chunk id leaked: ${chunkId}`);
      }
    }
  }
  if (!html.includes('id="summary-table"') || !html.includes('id="variants-table"') || !html.includes('id="conclusion"')) {
    failed += 1;
    console.error('[check-privacy] FAIL server HTML is missing mandatory tables');
  }
  if (failed === 0) console.log('[check-privacy] ok: no private text/keys in store, /results or HTML');
} catch (error) {
  failed += 1;
  console.error(`[check-privacy] FAIL ${error.message}`);
} finally {
  await fs.rm(home, { recursive: true, force: true });
}
if (failed > 0) process.exit(1);
