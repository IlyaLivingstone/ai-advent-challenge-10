import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { HarnessError } from './errors.js';

export async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch (_) {
    return false;
  }
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function readText(file, label = 'file') {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new HarnessError('not_found', `${label} не найден: ${file}`);
    }
    throw new HarnessError('io_error', `${label}: ${error.message}`);
  }
}

export async function readJson(file, label = 'JSON') {
  const text = await readText(file, label);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new HarnessError('invalid_json', `${label} не JSON: ${file} (${error.message})`);
  }
}

export async function writeText(file, text) {
  await ensureDir(path.dirname(file));
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, text, 'utf8');
  await fs.rename(temporary, file);
  return file;
}

export async function writeJson(file, value) {
  return writeText(file, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readJsonLines(file, label = 'JSONL') {
  const text = await readText(file, label);
  const rows = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim().length === 0) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (error) {
      throw new HarnessError(
        'invalid_json',
        `${label}: строка ${index + 1} не JSON (${error.message})`,
      );
    }
  }
  return rows;
}

export async function writeJsonLines(file, rows) {
  const text = rows.map((row) => JSON.stringify(row)).join('\n');
  return writeText(file, text.length > 0 ? `${text}\n` : '');
}

export async function appendJsonLine(file, row) {
  await ensureDir(path.dirname(file));
  await fs.appendFile(file, `${JSON.stringify(row)}\n`, 'utf8');
  return file;
}

export function sha256Bytes(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256Text(text) {
  return sha256Bytes(Buffer.from(text, 'utf8'));
}

export async function sha256File(file) {
  let buffer;
  try {
    buffer = await fs.readFile(file);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new HarnessError('not_found', `файл не найден: ${file}`);
    }
    throw new HarnessError('io_error', `не удалось прочитать ${file}: ${error.message}`);
  }
  return sha256Bytes(buffer);
}

export async function fileSize(file) {
  const stat = await fs.stat(file);
  return stat.size;
}

export async function listJsonFiles(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw new HarnessError('io_error', `не удалось прочитать каталог ${dir}: ${error.message}`);
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}
