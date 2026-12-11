import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { openProject } from '../src/lib/project.js';
import { buildConfigIndex } from '../src/lib/matrix.js';
import {
  PROJECT_DIR,
  syntheticDataset,
  syntheticHits,
  tempDir,
  writeSyntheticSnapshot,
} from './helpers.js';

const CLI = path.join(PROJECT_DIR, 'src', 'cli.js');

/**
 * Minimal fake of the native Ollama HTTP API. It is a local test double, not a
 * model: it proves the full `run --all` path (warm-up, unload, native
 * metrics, retries, aggregation, table, privacy) without any external model.
 */
function startFakeOllama(matrix) {
  const tags = matrix.configs.map((config) => ({
    name: config.model_tag,
    model: config.model_tag,
    digest: config.expected_manifest_sha256,
    size: 3_000_000_000,
    details: { quantization_level: config.quantization, parameter_size: `${config.parameters_b}B` },
  }));
  let loaded = null;
  let chatCalls = 0;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const pathName = new URL(request.url, 'http://127.0.0.1').pathname;
      const payload = body.length > 0 ? JSON.parse(body) : {};
      const sendJson = (value) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      if (pathName === '/api/version') return sendJson({ version: '0.12.0-test' });
      if (pathName === '/api/tags') return sendJson({ models: tags });
      if (pathName === '/api/show') {
        return sendJson({
          template: 'template-for-tests',
          parameters: 'stop "<|im_end|>"',
          model_info: { 'qwen3.context_length': 262144 },
          details: { quantization_level: 'Q4_K_M' },
        });
      }
      if (pathName === '/api/ps') {
        return sendJson({
          models: loaded
            ? [{ name: loaded, model: loaded, size: 1_000_000, size_vram: 1_000_000 }]
            : [],
        });
      }
      if (pathName === '/api/generate') {
        if (payload.keep_alive === 0) loaded = null;
        return sendJson({ done: true });
      }
      if (pathName === '/api/chat') {
        chatCalls += 1;
        loaded = payload.model;
        const userText = payload.messages?.find((message) => message.role === 'user')?.content ?? '';
        const chunkMatch = /<chunk id="([^"]+)" path="([^"]*)" section="([^"]*)"[^>]*>\n([\s\S]*?)\n<\/chunk>/
          .exec(userText);
        const chunkId = chunkMatch?.[1] ?? '0000000000000000';
        const chunkText = chunkMatch?.[4] ?? 'No chunk was supplied by the fake client.';
        const quote = chunkText.trim().slice(0, 120);
        const answer = JSON.stringify({
          status: 'answered',
          answer: 'Ответ по предоставленному контексту без внешних знаний.',
          clarification: null,
          sources: [{
            source: chunkMatch?.[2] ?? 'docs/test.md',
            section: chunkMatch?.[3] ?? 'Test section',
            chunk_id: chunkId,
          }],
          quotes: [{ chunk_id: chunkId, quote }],
        });
        const lines = [
          `${JSON.stringify({ message: { role: 'assistant', content: answer }, done: false })}\n`,
          `${JSON.stringify({
            model: payload.model,
            done: true,
            done_reason: 'stop',
            total_duration: 2_000_000_000,
            load_duration: 100_000_000,
            prompt_eval_count: 1_200,
            prompt_eval_duration: 400_000_000,
            eval_count: 60,
            eval_duration: 1_000_000_000,
          })}\n`,
        ];
        response.writeHead(200, { 'content-type': 'application/x-ndjson' });
        response.end(lines.join(''));
        return undefined;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: `unknown path ${pathName}` }));
      return undefined;
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        chatCalls: () => chatCalls,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function runCli(args, env) {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: PROJECT_DIR,
    env: { ...process.env, ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve) => {
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('run --all end-to-end against a local fake Ollama (no external models)', {
  skip: !existsSync(path.join(PROJECT_DIR, '..', 'day28_local_rag_minimal', 'public-index', 'datasets')),
}, async () => {
  const project = await openProject();
  const dir = await tempDir();
  const reportsDir = path.join(dir, 'reports');
  const rawDir = path.join(reportsDir, 'raw');
  const snapshotFile = await writeSyntheticSnapshot({
    dir,
    matrix: project.matrix,
    dataset: syntheticDataset(),
    hits: syntheticHits(),
  });
  const fake = await startFakeOllama(project.matrix);
  const env = {
    DAY29_REPORTS_DIR: reportsDir,
    DAY29_OLLAMA_BASE_URL: fake.url,
  };
  try {
    const run = await runCli([
      'run',
      '--all',
      '--snapshot', snapshotFile,
      '--out-dir', rawDir,
      '--reset-private',
    ], env);
    assert.equal(run.code, 0, run.stderr);
    const summary = JSON.parse(run.stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.configs.length, 7);
    assert.equal(summary.selection, 'pending_manual_review');
    assert.equal(fake.chatCalls(), 7 * (1 + 10)); // warm-up + 10 items per config

    // Raw files and reports exist and are privacy-safe.
    const index = buildConfigIndex(project.matrix);
    for (const configId of index.keys()) {
      assert.ok(existsSync(path.join(rawDir, `${configId}.json`)), `missing raw ${configId}`);
    }
    // Memory evidence must survive on disk: otherwise `aggregate` would degrade
    // every config to `vram_unavailable` and G4 could never pass on the VPS.
    const rawC1 = JSON.parse(await fs.readFile(path.join(rawDir, 'C1.json'), 'utf8'));
    assert.equal(typeof rawC1.memory, 'object');
    assert.ok(rawC1.memory !== null);
    assert.equal(typeof rawC1.memory.gpu, 'object');
    assert.equal(typeof rawC1.memory.rss, 'object');
    assert.equal(typeof rawC1.memory.system, 'object');
    const matrix = JSON.parse(await fs.readFile(path.join(reportsDir, 'day29-matrix.json'), 'utf8'));
    assert.equal(matrix.configs.length, 7);
    assert.equal(matrix.configs.reduce((sum, config) => sum + config.itemCount, 0), 70);
    for (const config of matrix.configs) {
      assert.equal(config.errors, 0);
      assert.equal(config.contextTruncated, 0);
      assert.equal(config.formatOk, 10);
      assert.equal(config.correctAuto, 0, 'fake answer does not contain the required facts');
      assert.equal(config.correctManual, null);
      assert.equal(config.gates.G2.status, 'pass');
      assert.equal(config.gates.G3.status, 'pass');
      assert.equal(config.gates.G5.status, 'pass');
      assert.equal(config.gates.G4.status, 'fail', 'Mac test host has no A4000, G4 must fail honestly');
      assert.equal(config.gates.G6.status, 'pass');
    }
    assert.equal(matrix.gates.G7.status, 'pending');
    const table = await fs.readFile(path.join(reportsDir, 'day29-table.md'), 'utf8');
    assert.match(table, /## Итоговая таблица/);
    assert.match(table, /pending 0\/10/);
    assert.equal(table.includes('Synthetic control question'), false);
    assert.equal(table.includes('alpha tokens'), false);

    // Private text file exists during the run and is git-ignored by path.
    const answers = await fs.readFile(path.join(reportsDir, 'private', 'day29-answers.jsonl'), 'utf8');
    assert.equal(answers.trim().split('\n').length, 70);
    assert.match(answers, /"questionId":"q01"/);
    assert.match(answers, /"status":"answered"/);

    // Dev privacy check passes; final fails while private artifacts remain.
    const privacy = await runCli(['privacy', '--phase', 'dev'], env);
    assert.equal(privacy.code, 0, privacy.stdout);
    const finalPrivacy = await runCli(['privacy', '--phase', 'final'], env);
    assert.equal(finalPrivacy.code, 1);
  } finally {
    await fake.close();
  }
});
