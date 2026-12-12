/**
 * Syntax check for every JS module in src/, scripts/ and test/ plus the static
 * browser bundle. No test runner and no network.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { APP_ROOT } from '../src/config.js';

const ROOTS = ['src', 'scripts', 'test'];
const files = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) files.push(full);
  }
}

for (const root of ROOTS) walk(path.join(APP_ROOT, root));

let failed = 0;
for (const file of files.sort()) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    failed += 1;
    console.error(`syntax error in ${path.relative(APP_ROOT, file)}`);
    console.error(String(error.stderr ?? error.message));
  }
}
if (failed > 0) {
  console.error(`syntax check failed: ${failed} file(s)`);
  process.exit(1);
}
console.log(`syntax ok: ${files.length} files`);
