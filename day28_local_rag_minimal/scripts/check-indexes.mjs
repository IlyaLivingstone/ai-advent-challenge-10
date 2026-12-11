#!/usr/bin/env node
/**
 * Verify public index descriptors read-only: s1 139 chunks (structured),
 * s2 135 chunks (fixed), bge-m3 dim 1024, normalize l2. Nothing is written.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public-index', 'data');
const INDEXES = {
  s1: { directory: process.env.DAY28_INDEX_DIR_S1 ?? path.join(PUBLIC, 'index-s1'), chunks: 139 },
  s2: { directory: process.env.DAY28_INDEX_DIR_S2 ?? path.join(PUBLIC, 'index-s2'), chunks: 135 },
};

let failed = 0;
for (const [id, expected] of Object.entries(INDEXES)) {
  try {
    const meta = JSON.parse(await fs.readFile(path.join(expected.directory, 'index-meta.json'), 'utf8'));
    const problems = [];
    if (meta.chunks !== expected.chunks) problems.push(`chunks=${meta.chunks}, expected ${expected.chunks}`);
    if (meta.dim !== 1024) problems.push(`dim=${meta.dim}, expected 1024`);
    if (meta.normalize !== 'l2') problems.push(`normalize=${meta.normalize}, expected l2`);
    if (typeof meta.embedder !== 'string' || !meta.embedder.includes('bge')) {
      problems.push(`embedder=${meta.embedder}, expected bge-m3`);
    }
    if (problems.length > 0) {
      failed += 1;
      console.error(`[check-indexes] FAIL ${id}: ${problems.join('; ')}`);
    } else {
      console.log(`[check-indexes] ${id}: ${meta.chunks} chunks, ${meta.embedder}, dim ${meta.dim}, ${meta.normalize}`);
    }
  } catch (error) {
    failed += 1;
    console.error(`[check-indexes] FAIL ${id}: ${error.message}`);
  }
}
if (failed > 0) process.exit(1);
