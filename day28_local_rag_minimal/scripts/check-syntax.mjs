#!/usr/bin/env node
/**
 * Syntax check for every project ESM file (no bundler, no install).
 * Skips generated/runtime directories and third-party/test fixture JSON.
 */

import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.dsh-home', 'node_modules', 'target', '.m2-local', '.git', 'reports']);
const EXTENSIONS = new Set(['.js', '.mjs']);

async function walk(directory, files = []) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(absolute, files);
    else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) files.push(absolute);
  }
  return files;
}

const files = await walk(ROOT);
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    console.error(`[check-syntax] FAIL ${path.relative(ROOT, file)}`);
    console.error(result.stderr.trim());
  }
}
if (failed > 0) {
  console.error(`[check-syntax] ${failed} file(s) failed`);
  process.exit(1);
}
console.log(`[check-syntax] ok: ${files.length} files`);
