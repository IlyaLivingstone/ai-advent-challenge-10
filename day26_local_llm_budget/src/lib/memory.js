import { BIN, DEFAULT_RAM_TOTAL_BYTES, GIB, MIB } from './constants.js';
import { runCommand } from './exec.js';
import { isoNow, round } from './util.js';

const PAGE_SIZE_RE = /page size of (\d+) bytes/;
const LINE_RE = /^"?([^":]+)"?\s*:\s*([\d]+)\.?\s*$/;

/**
 * Parse `vm_stat` output (macOS). Keys keep their original wording mapped to
 * camelCase names; `occupiedBytes` follows docs/day26-contract.md §5.4:
 * active + wired down + occupied by compressor.
 */
export function parseVmStat(text) {
  const pageSizeMatch = PAGE_SIZE_RE.exec(text ?? '');
  const pageSizeBytes = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096;
  const pages = {};

  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.trim();
    const match = LINE_RE.exec(line);
    if (!match) continue;
    pages[match[1].trim()] = Number(match[2]);
  }

  const free = pages['Pages free'] ?? 0;
  const active = pages['Pages active'] ?? 0;
  const inactive = pages['Pages inactive'] ?? 0;
  const speculative = pages['Pages speculative'] ?? 0;
  const throttled = pages['Pages throttled'] ?? 0;
  const wiredDown = pages['Pages wired down'] ?? 0;
  const purgeable = pages['Pages purgeable'] ?? 0;
  const compressorOccupied = pages['Pages occupied by compressor'] ?? 0;
  const compressorStored = pages['Pages stored in compressor'] ?? 0;

  return {
    pageSizeBytes,
    pages: {
      free,
      active,
      inactive,
      speculative,
      throttled,
      wiredDown,
      purgeable,
      compressorOccupied,
      compressorStored,
    },
    occupiedBytes: (active + wiredDown + compressorOccupied) * pageSizeBytes,
    freePagesBytes: (free + inactive + speculative) * pageSizeBytes,
  };
}

/**
 * Build the memory snapshot used by the harness. `availableBytes` is the
 * contract definition (RAM total − occupied); `freePercent` is a vm_stat-based
 * proxy for "System-wide memory free percentage" because running
 * `memory_pressure` without arguments would allocate memory on macOS.
 */
export function snapshotFromVmStat(parsed, ramTotalBytes = DEFAULT_RAM_TOTAL_BYTES) {
  const total = Number.isFinite(ramTotalBytes) && ramTotalBytes > 0 ? ramTotalBytes : DEFAULT_RAM_TOTAL_BYTES;
  const occupiedBytes = parsed.occupiedBytes;
  const availableBytes = Math.max(0, total - occupiedBytes);
  return {
    occupiedBytes,
    availableBytes,
    freePagesBytes: parsed.freePagesBytes,
    memoryPressureFreePercent: round((parsed.freePagesBytes / total) * 100, 2),
    memoryPressureSource: 'vm_stat: (free+inactive+speculative)/ramTotal',
    pageSizeBytes: parsed.pageSizeBytes,
    pages: parsed.pages,
    capturedAt: isoNow(),
  };
}

function suffixToBytes(value, suffix) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const multipliers = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  return Math.round(number * (multipliers[String(suffix).toUpperCase()] ?? 1));
}

/** Parse `sysctl -n vm.swapusage`:
 *  `total = 7168.00M  used = 5742.75M  free = 1425.25M  (encrypted)` */
export function parseSwapUsage(text) {
  const source = String(text ?? '');
  const field = (name) => {
    const match = new RegExp(`${name}\\s*=\\s*([\\d.]+)\\s*([BKMG])`, 'i').exec(source);
    return match ? suffixToBytes(match[1], match[2]) : null;
  };
  const totalBytes = field('total');
  const usedBytes = field('used');
  const freeBytes = field('free');
  const usedPercent = totalBytes && totalBytes > 0 && usedBytes !== null ? round((usedBytes / totalBytes) * 100, 1) : null;
  return { totalBytes, usedBytes, freeBytes, usedPercent, raw: source.trim() };
}

export async function readVmStat() {
  const result = await runCommand(BIN.vmStat, [], { timeoutMs: 10_000 });
  if (result.code !== 0) {
    throw new Error(`vm_stat failed (code ${result.code}): ${result.stderr.trim().slice(0, 200)}`);
  }
  return parseVmStat(result.stdout);
}

export async function readSwapUsage() {
  const result = await runCommand(BIN.sysctl, ['-n', 'vm.swapusage'], { timeoutMs: 10_000 });
  if (result.code !== 0) {
    throw new Error(`sysctl vm.swapusage failed (code ${result.code})`);
  }
  return parseSwapUsage(result.stdout);
}

export async function readMemorySnapshot(ramTotalBytes = DEFAULT_RAM_TOTAL_BYTES) {
  const parsed = await readVmStat();
  return snapshotFromVmStat(parsed, ramTotalBytes);
}

/** Safety guard from contract §5.8: abort a point before the machine freezes. */
export function safetyGuardCheck(
  { occupiedBytes, availableBytes, swapDeltaBytes, ramTotalBytes },
  thresholds = {},
) {
  const {
    occupiedRatio = 0.95,
    swapDelta = 2 * GIB,
    minAvailableBytes = 512 * MIB,
  } = thresholds;
  const reasons = [];
  if (Number.isFinite(occupiedBytes) && Number.isFinite(ramTotalBytes) && ramTotalBytes > 0) {
    if (occupiedBytes >= occupiedRatio * ramTotalBytes) reasons.push('occupied>=95%');
  }
  if (Number.isFinite(swapDeltaBytes) && swapDeltaBytes > swapDelta) reasons.push('swapDelta>2GiB');
  if (Number.isFinite(availableBytes) && availableBytes < minAvailableBytes) reasons.push('available<512MiB');
  return { triggered: reasons.length > 0, reasons };
}
