#!/usr/bin/env node
/**
 * Cleanup check: :3096 must be free of this gateway, no Java child may keep the
 * copied runner as cwd, and the protected ports must still be alive.
 * Read-only (`lsof` only).
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.DAY28_MINIMAL_PORT ?? 3096);
const PROTECTED = [3080, 3089, 3095];

function lsof(args) {
  try {
    return execFileSync('lsof', args, { encoding: 'utf8' });
  } catch (error) {
    return error.stdout ?? '';
  }
}

const listeners = lsof(['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN']);
let failed = 0;
if (listeners.trim().length > 0) {
  failed += 1;
  console.error(`[check-cleanup] FAIL :${PORT} still has a listener:\n${listeners.trim()}`);
} else {
  console.log(`[check-cleanup] :${PORT} free`);
}

const javaProcesses = lsof(['-nP', '-c', 'java']).split('\n').filter((line) => line.includes('cwd'));
for (const line of javaProcesses) {
  if (line.includes(ROOT)) {
    failed += 1;
    console.error(`[check-cleanup] FAIL Java orphan with project cwd: ${line.trim()}`);
  }
}
console.log(`[check-cleanup] java entries scanned: ${javaProcesses.length}`);

for (const port of PROTECTED) {
  const output = lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN']);
  if (output.trim().length === 0) {
    console.warn(`[check-cleanup] WARN :${port} is not listening (protected port; check it was not stopped)`);
  } else {
    console.log(`[check-cleanup] :${port} alive`);
  }
}

if (failed > 0) process.exit(1);
console.log('[check-cleanup] ok');
