#!/usr/bin/env node
/**
 * Validate the public course datasets against the generated public indexes.
 * Read-only; private work indexes and corpora are never referenced.
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public-index');
const CONTROL = process.env.DAY28_CONTROL_FILE
  ?? path.join(PUBLIC, 'datasets', 'control-questions.json');
const TRAP = process.env.DAY28_TRAP_FILE
  ?? path.join(PUBLIC, 'datasets', 'trap-questions.json');
const MANIFEST = path.join(PUBLIC, 'corpus-public', 'manifest.json');
const S1 = path.join(PUBLIC, 'data', 's1-chunks.jsonl');
const S2 = path.join(PUBLIC, 'data', 's2-chunks.jsonl');

let failed = 0;
async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
async function readChunks(file) {
  try {
    const text = await fs.readFile(file, 'utf8');
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function fail(message) {
  failed += 1;
  console.error(`[check-datasets] FAIL ${message}`);
}

const [control, trap] = await Promise.all([readJson(CONTROL), readJson(TRAP)]);
const [s1, s2, manifest] = await Promise.all([
  readChunks(S1), readChunks(S2),
  fs.readFile(MANIFEST).then((buffer) => JSON.parse(buffer.toString('utf8'))).catch(() => null),
]);

if (control.questions.length !== 10) fail(`control count ${control.questions.length}, expected 10`);
if (trap.questions.length !== 5) fail(`trap count ${trap.questions.length}, expected 5`);

const controlIds = control.questions.map((q) => q.id);
const trapIds = trap.questions.map((q) => q.id);
if (new Set(controlIds).size !== controlIds.length) fail('duplicate control ids');
if (new Set(trapIds).size !== trapIds.length) fail('duplicate trap ids');
if (manifest) {
  const sha = createHash('sha256').update(await fs.readFile(MANIFEST)).digest('hex');
  for (const [name, dataset] of [['control', control], ['trap', trap]]) {
    if (dataset.corpus?.manifest_sha256 !== sha) {
      fail(`${name} manifest_sha256 does not match ${MANIFEST}`);
    }
    if (dataset.corpus?.manifest_documents !== manifest.totals?.documents) {
      fail(`${name} manifest_documents does not match manifest`);
    }
  }
}
if (s1 && s2) {
  const ids = {
    s1: new Set(s1.map((row) => row.chunk_id)),
    s2: new Set(s2.map((row) => row.chunk_id)),
  };
  for (const question of control.questions) {
    for (const side of ['s1', 's2']) {
      const required = question.gold?.[side]?.required_chunk_ids ?? [];
      if (required.length === 0) fail(`${question.id} has no ${side} required gold chunks`);
      for (const id of required) {
        if (!ids[side].has(id)) fail(`${question.id} ${side} missing gold ${id}`);
      }
    }
  }
  const allText = [...s1, ...s2].map((row) => row.text).join('\n').toLowerCase();
  for (const question of trap.questions) {
    for (const term of question.absent_terms ?? []) {
      if (allText.includes(term.toLowerCase())) {
        fail(`${question.id} absent term is present: ${term}`);
      }
    }
  }
} else {
  console.log('[check-datasets] generated index chunks absent; gold/absence checks skipped');
}

if (failed > 0) process.exit(1);
console.log(`[check-datasets] ok: ${CONTROL} (10), ${TRAP} (5)`);
