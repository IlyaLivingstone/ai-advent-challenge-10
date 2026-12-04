#!/usr/bin/env node
/**
 * Local trap-set absence check (contract §17.2).
 *
 * Reads `datasets/trap-questions.json` and both chunk files
 * (`data/index-s1/chunks.jsonl`, `data/index-s2/chunks.jsonl`, overridable
 * with CITATION_INDEX_DIR_S1/_S2). Every `absent_terms` entry must be absent
 * case-insensitively from the NFC+LF-normalized text of all chunks. Prints
 * only question ids and terms — never chunk text. Exit codes: 0 clean,
 * 1 a term was found, 2 indexes are missing/unreadable.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function resolveFromRoot(value, fallback) {
  if (!value) return fallback;
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}

const trapFile = resolveFromRoot(process.env.CITATION_TRAP_FILE, path.join(ROOT, 'datasets', 'trap-questions.json'));
const indexDirs = {
  s1: resolveFromRoot(process.env.CITATION_INDEX_DIR_S1, path.join(ROOT, 'data', 'index-s1')),
  s2: resolveFromRoot(process.env.CITATION_INDEX_DIR_S2, path.join(ROOT, 'data', 'index-s2')),
};

function normalize(text) {
  return text.normalize('NFC').replace(/\r\n/g, '\n').replace(/\r/g, '\n').toLowerCase();
}

async function loadChunks(id, directory) {
  const file = path.join(directory, 'chunks.jsonl');
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    process.stderr.write(
      `[citation-lab] нет ${file} (${error.code ?? error.name}); ` +
      'укажите CITATION_INDEX_DIR_S1/_S2 на локальные индексы Day 21\n',
    );
    process.exit(2);
  }
  const texts = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let chunk;
    try {
      chunk = JSON.parse(trimmed);
    } catch (_) {
      process.stderr.write(`[citation-lab] ${file}: строка не JSON\n`);
      process.exit(2);
    }
    const text = typeof chunk.text === 'string'
      ? chunk.text
      : (typeof chunk.chunk_text === 'string' ? chunk.chunk_text : '');
    texts.push(normalize(text));
  }
  process.stdout.write(`[citation-lab] ${id}: ${texts.length} chunks из ${file}\n`);
  return texts;
}

let trapSet;
try {
  trapSet = JSON.parse(await fs.readFile(trapFile, 'utf8'));
} catch (error) {
  process.stderr.write(`[citation-lab] не удалось прочитать ${trapFile}: ${error.code ?? error.name}\n`);
  process.exit(2);
}
if (!Array.isArray(trapSet.questions) || trapSet.questions.length !== 5) {
  process.stderr.write(`[citation-lab] ${trapFile}: ожидается ровно 5 trap-вопросов\n`);
  process.exit(2);
}

const chunks = [
  ...(await loadChunks('s1', indexDirs.s1)),
  ...(await loadChunks('s2', indexDirs.s2)),
];

let found = 0;
let checked = 0;
for (const question of trapSet.questions) {
  const terms = Array.isArray(question.absent_terms) ? question.absent_terms : [];
  for (const term of terms) {
    if (typeof term !== 'string' || term.trim().length === 0) {
      process.stderr.write(`[citation-lab] ${question.id}: пустой absent_term\n`);
      process.exit(2);
    }
    checked += 1;
    const needle = normalize(term.trim());
    const hit = chunks.some((text) => text.includes(needle));
    if (hit) {
      found += 1;
      process.stdout.write(`[citation-lab] FOUND ${question.id}: «${term}»\n`);
    }
  }
}

process.stdout.write(
  `[citation-lab] проверено ${checked} absent_terms в s1+s2; найдено ${found}\n`,
);
if (found > 0) {
  process.stderr.write('[citation-lab] trap-набор невалиден: термин присутствует в корпусе\n');
  process.exit(1);
}
process.stdout.write('[citation-lab] OK: все absent_terms отсутствуют в обоих индексах\n');
