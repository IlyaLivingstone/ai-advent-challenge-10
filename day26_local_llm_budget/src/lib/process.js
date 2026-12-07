import { BIN } from './constants.js';
import { runCommand } from './exec.js';
import { sleep, toFiniteNumber } from './util.js';

/** Runner processes are matched by full command line; `ps`/`top` are forbidden. */
export async function findRunnerPids({ timeoutMs = 10_000 } = {}) {
  const result = await runCommand(BIN.pgrep, ['-f', 'ollama runner'], { timeoutMs });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
}

/**
 * Find runner pids that hold the given model weights blob. On macOS the
 * `ollama runner` command line contains the blob path (`blobs/sha256-<hex>`),
 * so a full-command-line pgrep by the weights digest is model-specific. This is
 * used to avoid sampling an unrelated/stale runner (finding F3).
 */
export async function findRunnerPidsForBlob(blobDigest, { timeoutMs = 10_000 } = {}) {
  if (!blobDigest) return [];
  const needle = String(blobDigest).trim().replace(/^sha256:/i, '');
  if (!/^[a-f0-9]{16,}$/i.test(needle)) return [];
  const result = await runCommand(BIN.pgrep, ['-f', needle], { timeoutMs });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
}

/**
 * Parse `footprint -p <pid> -f bytes`:
 * `bash [37623]: 64-bit    Footprint: 1323008 B (4096 bytes per page)`.
 * Exact bytes; this is the primary peak-RSS proxy on macOS (contract §5.4).
 */
export function parseFootprintBytes(text) {
  const match = /Footprint:\s*([\d,\s]+)\s*B\b/.exec(String(text ?? ''));
  if (!match) return null;
  const digits = match[1].replace(/[\s,]/g, '');
  const value = Number(digits);
  return Number.isFinite(value) ? value : null;
}

export async function footprintBytes(pid, { timeoutMs = 20_000 } = {}) {
  const result = await runCommand(BIN.footprint, ['-p', String(pid), '-f', 'bytes'], { timeoutMs });
  if (result.code !== 0) return null;
  return parseFootprintBytes(result.stdout);
}

/** Optional control only: vmmap is rounded, so it never feeds numeric JSON. */
export async function vmmapFootprintDisplay(pid, { timeoutMs = 20_000 } = {}) {
  const result = await runCommand(BIN.footprint, ['-p', String(pid), '-f', 'formatted'], { timeoutMs });
  if (result.code !== 0) return null;
  const match = /Footprint:\s*([^\n(]+)/.exec(result.stdout);
  return match ? match[1].trim() : null;
}

export async function waitForNoRunners({ timeoutMs = 30_000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = await findRunnerPids();
    if (pids.length === 0) return true;
    await sleep(intervalMs);
  }
  return false;
}

export async function waitForRunner({ timeoutMs = 20_000, intervalMs = 300 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = await findRunnerPids();
    if (pids.length > 0) return pids;
    await sleep(intervalMs);
  }
  return [];
}

/**
 * Parse `ollama ps` text table:
 * NAME  ID  SIZE  PROCESSOR  CONTEXT  UNTIL
 * Only used to observe PROCESSOR (CPU/GPU) and the reported allocation size.
 */
export function parseOllamaPs(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { rows: [], processor: null };
  const header = lines[0].trim().split(/\s{2,}/);
  const rows = [];
  for (const line of lines.slice(1)) {
    const columns = line.trim().split(/\s{2,}/);
    if (columns.length < 2) continue;
    const row = {};
    header.forEach((name, index) => {
      row[name.toLowerCase()] = columns[index] ?? null;
    });
    if (row.name && row.name.startsWith('NAME')) continue;
    rows.push(row);
  }
  return {
    rows,
    processor: rows.length > 0 ? rows[0].processor ?? null : null,
  };
}

export async function readOllamaPs() {
  const result = await runCommand(BIN.ollama, ['ps'], { timeoutMs: 15_000 });
  if (result.code !== 0) return { rows: [], processor: null };
  return parseOllamaPs(result.stdout);
}

/** `/api/ps` reported allocation size (`size` field, bytes). */
export function ollamaReportedSize(models, modelName) {
  const entry = (models ?? []).find((model) => model.name === modelName || model.model === modelName);
  return entry ? toFiniteNumber(entry.size, null) : null;
}
