#!/usr/bin/env node
/**
 * Syntax check for every ESM file in this project. Uses `node --check` so the
 * test suite never needs a build step or third-party tooling.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIRS = ['src', 'scripts', 'test'];
const problems = [];

async function walk(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      // eslint-disable-next-line no-await-in-loop
      await walk(file);
    } else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.js')) {
      // eslint-disable-next-line no-await-in-loop
      // The ESM `require` guard only applies to src/**; this checker itself
      // contains the marker string in its own source.
      if (file.startsWith(path.join(ROOT, 'src'))) {
        const text = await fs.readFile(file, 'utf8');
        if (text.includes("require('node:") || text.includes('require("node:')) {
          problems.push(`${path.relative(ROOT, file)}: ESM-файл использует require()`);
        }
      }
      const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (result.status !== 0) {
        problems.push(`${path.relative(ROOT, file)}: ${(result.stderr ?? '').trim()}`);
      }
    }
  }
}

for (const dir of DIRS) await walk(path.join(ROOT, dir));

if (problems.length > 0) {
  process.stderr.write(`[check-syntax] ${problems.length} проблем(ы):\n${problems.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write('[check-syntax] ok\n');
