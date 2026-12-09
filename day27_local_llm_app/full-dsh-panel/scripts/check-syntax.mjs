#!/usr/bin/env node
/**
 * `npm run check`: syntax-check every Host source, fixture, script and test as
 * plain ESM, without network, model, DSH runtime or repository state.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SKIP_DIRS = new Set(['node_modules', '.dsh-home', '.git', 'spike']);

async function walk(directory, result = []) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(target, result);
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
      result.push(target);
    }
  }
  return result;
}

const roots = ['packages', 'scripts', 'fixtures'];
const files = [];
for (const root of roots) {
  try {
    await walk(path.join(ROOT, root), files);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}
files.sort();

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    process.stderr.write(error.stderr?.toString?.() ?? String(error));
    process.stderr.write(`\n[local-llm-lab] syntax error: ${file}\n`);
    process.exit(1);
  }
}
process.stdout.write(`[local-llm-lab] syntax ok: ${files.length} files\n`);
