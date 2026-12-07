import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOTS = ['src', 'test', 'scripts'];
const EXTENSIONS = new Set(['.js', '.mjs']);

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) files.push(full);
  }
  return files;
}

const root = path.resolve(import.meta.dirname, '..');
const files = ROOTS.flatMap((directory) => {
  const target = path.join(root, directory);
  try {
    if (statSync(target).isDirectory()) return walk(target);
  } catch {
    // Missing directory is not a syntax error.
  }
  return [];
}).sort();

if (files.length === 0) {
  console.error('check-syntax: no source files found');
  process.exit(1);
}

let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    console.error(`FAIL ${path.relative(root, file)}`);
    if (result.stderr) console.error(result.stderr.trim());
    if (result.stdout) console.error(result.stdout.trim());
  }
}

if (failed > 0) {
  console.error(`check-syntax: ${failed} file(s) failed of ${files.length}`);
  process.exit(1);
}
console.log(`check-syntax: ${files.length} file(s) OK`);
