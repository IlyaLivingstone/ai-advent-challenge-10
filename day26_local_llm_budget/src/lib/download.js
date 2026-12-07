import { BIN, CRITERIA } from './constants.js';
import { runCommand } from './exec.js';
import { readDiskFreeBytes } from './probe.js';
import { formatGib, isoNow, truncate } from './util.js';

/**
 * Pull exactly one model (`ollama pull`) with disk guards. Only called when the
 * user explicitly enabled `--allow-download` and the boundary was not reached.
 * The model is intentionally kept on disk after measurements.
 */
export async function pullModel({ model, timeoutMs = 2 * 60 * 60_000, log = () => {} } = {}) {
  const diskFreeBeforeBytes = await readDiskFreeBytes();
  const requiredBefore =
    CRITERIA.extraModelMinFreeDiskAfterBytes + CRITERIA.extraModelMaxBytes;
  if (Number.isFinite(diskFreeBeforeBytes) && diskFreeBeforeBytes < requiredBefore) {
    throw new Error(
      `not enough disk for ${model}: ${formatGib(diskFreeBeforeBytes, 1)} free, need at least ${formatGib(requiredBefore, 1)}`,
    );
  }

  const startedAt = isoNow();
  const startedMs = Date.now();
  log(`pulling ${model} (single allowed extra model, <=12 GB)`);
  const result = await runCommand(BIN.ollama, ['pull', model], { timeoutMs });
  const finishedAt = isoNow();
  const diskFreeAfterBytes = await readDiskFreeBytes();

  return {
    name: model,
    command: `ollama pull ${model}`,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedMs,
    ok: result.code === 0 && !result.timedOut,
    exitCode: result.code,
    timedOut: result.timedOut,
    diskFreeBeforeBytes,
    diskFreeAfterBytes,
    allowedByUser: true,
    reason: 'граница по размеру модели не достигнута на 8b',
    error: result.code === 0 ? null : truncate(result.stderr.trim(), 300),
  };
}
