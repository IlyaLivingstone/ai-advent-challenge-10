import { promises as fs } from 'node:fs';
import path from 'node:path';

import { listJsonFiles } from './fsutil.js';

export const LEAK_GRAM = 24;

const SECRET_PATTERNS = Object.freeze([
  { name: 'openai_key', regex: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { name: 'github_token', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'aws_key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private_key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'bearer_token', regex: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/ },
  { name: 'password_assignment', regex: /\bpassword\s*[:=]\s*\S{6,}/i },
  { name: 'api_key_assignment', regex: /\b(?:DEEPSEEK|OPENAI|OLLAMA)_API_KEY\s*[:=]\s*\S{6,}/ },
]);

export function normalizeForScan(text) {
  return String(text ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function grams(text, size = LEAK_GRAM) {
  const normalized = normalizeForScan(text);
  const result = new Set();
  if (normalized.length < size) {
    if (normalized.length > 0) result.add(normalized);
    return result;
  }
  for (let index = 0; index + size <= normalized.length; index += 1) {
    result.add(normalized.slice(index, index + size));
  }
  return result;
}

/** Collect every committed, human-readable report file under the project. */
export async function collectCommittedFiles(paths) {
  const files = [];
  const add = async (file) => {
    try {
      const stat = await fs.stat(file);
      if (stat.isFile()) files.push(file);
    } catch (_) {
      // absent files are fine
    }
  };
  await add(paths.readmeFile);
  await add(paths.videoScriptFile);
  await add(paths.uiFile);
  await add(paths.tableFile);
  await add(paths.tableModelFile);
  await add(paths.itemsFile);
  await add(paths.matrixOutFile);
  await add(paths.verdictsFile);
  // Every other top-level report file (including the scope baseline) is
  // scanned as well, so a new artifact cannot bypass the check.
  let entries = [];
  try {
    entries = await fs.readdir(paths.reportsDir, { withFileTypes: true });
  } catch (_) {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith('.json') && !entry.name.endsWith('.md')) continue;
    await add(path.join(paths.reportsDir, entry.name));
  }
  for (const file of await listJsonFiles(paths.rawDir)) await add(file);
  return files;
}

async function listPrivateArtifacts(privateDir) {
  const found = [];
  const walk = async (dir, prefix = '') => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const relative = path.join(prefix, entry.name);
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relative);
      else found.push(relative);
    }
  };
  await walk(privateDir);
  return found.sort();
}

/**
 * Scan committed reports/README/UI for two classes of defect:
 *
 *  1. leaked dataset/answer text — a 24-character normalized substring of a
 *     question, expected answer, or a private run answer/quote that is not
 *     already public;
 *  2. credential patterns that must never reach a committed file.
 *
 * `publicTexts` is the read-only public corpus (Day 28 chunks). Text that
 * already exists there is not private: every literal quote is by contract an
 * exact substring of a public chunk, and provenance blocks legitimately repeat
 * public index metadata (for example `dim 1024 maxTokens 512 batch 8`). Only
 * answer text that does not occur in the public corpus can leak private data.
 *
 * The scan is intentionally independent from the harness: it reads the
 * dataset directory (read-only) and the private answers file if it still
 * exists. `phase=final` additionally fails if any private artifact remains.
 */
export async function checkPrivacy({
  paths,
  dataset,
  phase = 'dev',
  extraContents = [],
  publicTexts = [],
}) {
  const files = await collectCommittedFiles(paths);
  const errors = [];
  const checkedFiles = files.map((file) => path.relative(paths.projectDir, file));
  for (const extra of extraContents) checkedFiles.push(extra.name);

  const needles = [];
  for (const question of dataset?.questions ?? []) {
    needles.push({ label: `question:${question.id}`, text: question.question });
    needles.push({ label: `expected:${question.id}`, text: question.expectedAnswer });
  }

  let privateAnswerRows = [];
  try {
    const text = await fs.readFile(paths.answersFile, 'utf8');
    privateAnswerRows = text
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    privateAnswerRows = [];
  }

  // Public corpus text cannot be a private leak. Literal quotes are verified
  // substrings of these chunks, so excluding them keeps the check strict for
  // model-generated prose while removing the public-corpus false positives.
  const publicGrams = new Set();
  for (const text of publicTexts) {
    for (const gram of grams(text)) publicGrams.add(gram);
  }

  const answerGrams = new Set();
  for (const row of privateAnswerRows) {
    for (const value of [row.answer, row.clarification, ...(row.quoteTexts ?? [])]) {
      for (const gram of grams(value)) {
        if (!publicGrams.has(gram)) answerGrams.add(gram);
      }
    }
    for (const quote of row.quotes ?? []) {
      for (const gram of grams(quote.quote)) {
        if (!publicGrams.has(gram)) answerGrams.add(gram);
      }
    }
  }

  const sources = [
    ...files.map((file) => ({ name: path.relative(paths.projectDir, file), read: () => fs.readFile(file, 'utf8') })),
    ...extraContents.map((extra) => ({ name: extra.name, read: () => extra.content })),
  ];
  for (const source of sources) {
    let content;
    try {
      // eslint-disable-next-line no-await-in-loop
      content = await source.read();
    } catch (error) {
      errors.push(`${source.name}: не читается (${error.message})`);
      continue;
    }
    const normalized = normalizeForScan(content);
    for (const needle of needles) {
      const wanted = normalizeForScan(needle.text);
      if (wanted.length >= LEAK_GRAM && normalized.includes(wanted)) {
        errors.push(`${source.name}: найдена утечка ${needle.label}`);
      }
    }
    if (answerGrams.size > 0) {
      const fileGrams = grams(content);
      for (const gram of fileGrams) {
        if (answerGrams.has(gram)) {
          errors.push(
            `${source.name}: найден фрагмент ответа/цитаты (${LEAK_GRAM} символов)`,
          );
          break;
        }
      }
    }
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.regex.test(content)) {
        errors.push(`${source.name}: похоже на секрет (${pattern.name})`);
      }
    }
  }

  const privateArtifacts = await listPrivateArtifacts(paths.privateDir);
  if (phase === 'final' && privateArtifacts.length > 0) {
    errors.push(
      `reports/private/ не пуст (${privateArtifacts.join(', ')}): удалите приватные артефакты до финальной проверки`,
    );
  }

  return {
    ok: errors.length === 0,
    phase,
    checkedFiles,
    privateArtifacts,
    privateDir: path.relative(paths.projectDir, paths.privateDir),
    publicTextCount: publicTexts.length,
    errors,
    note: 'проверяются reports/README/UI; config/prompts — замороженный публичный вход, private/ — только на машине прогона; текст, уже присутствующий в публичном корпусе, утечкой не считается',
  };
}
