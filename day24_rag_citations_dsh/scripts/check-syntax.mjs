#!/usr/bin/env node
/**
 * `npm run check`: syntax-check every Host/panel source without network,
 * model, corpus or DSH runtime. Each package is checked as the ESM modules the
 * DSH loader will import; the client bundle is checked as a plain script
 * because it runs inside the Web module factory.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

async function walk(directory, result = []) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(target, result);
    else if (entry.isFile() && entry.name.endsWith('.js')) result.push(target);
  }
  return result;
}

const files = await walk(path.join(ROOT, 'packages'));
files.sort();
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    process.stderr.write(error.stderr?.toString?.() ?? String(error));
    process.stderr.write(`\n[citation-lab] syntax error: ${file}\n`);
    process.exit(1);
  }
}
process.stdout.write(`[citation-lab] syntax ok: ${files.length} files\n`);
