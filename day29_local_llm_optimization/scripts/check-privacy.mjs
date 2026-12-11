#!/usr/bin/env node
/**
 * Privacy check for committed Day 29 artifacts.
 *
 * Usage:
 *   node scripts/check-privacy.mjs [--phase dev|final]
 *
 * `dev` allows the text-bearing `reports/private/` directory (needed while the
 * evaluator is doing the blind manual review). `final` additionally fails if
 * that directory is non-empty, as required before the final verification.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { openProject } from '../src/lib/project.js';
import { checkPrivacy } from '../src/lib/privacy.js';

const args = process.argv.slice(2);
const phaseIndex = args.indexOf('--phase');
const phase = phaseIndex >= 0 ? args[phaseIndex + 1] : 'dev';
if (!['dev', 'final'].includes(phase)) {
  process.stderr.write('[check-privacy] --phase должен быть dev или final\n');
  process.exit(2);
}

/**
 * Public corpus text is not a private leak: every literal quote is an exact
 * substring of a public chunk. Load it exactly like the CLI privacy command
 * does, otherwise verified quotes look like model-generated text.
 */
async function loadPublicCorpusTexts(project) {
  try {
    const file = path.join(project.day28.indexDirS1, 'chunks.jsonl');
    const text = await fs.readFile(file, 'utf8');
    return text.split('\n').flatMap((line) => {
      if (line.trim().length === 0) return [];
      try {
        const chunk = JSON.parse(line);
        return typeof chunk?.text === 'string' && chunk.text.length > 0 ? [chunk.text] : [];
      } catch (_) {
        return [];
      }
    });
  } catch (_) {
    return [];
  }
}

try {
  const project = await openProject();
  const result = await checkPrivacy({
    paths: project.paths,
    dataset: project.dataset,
    phase,
    publicTexts: await loadPublicCorpusTexts(project),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  process.stderr.write(`[check-privacy] ${error?.code ?? 'error'}: ${error?.message ?? error}\n`);
  process.exit(1);
}
