import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_RAM_TOTAL_BYTES,
  GIB,
  MIB,
  BIN,
  modelsDir as defaultModelsDir,
} from './constants.js';
import { runCommand } from './exec.js';
import { readModelDisk, scanStore, parseOllamaList } from './disk.js';
import { snapshotFromVmStat, parseVmStat, parseSwapUsage } from './memory.js';
import { readOllamaPs, parseOllamaPs } from './process.js';
import { isoNow, round, truncate } from './util.js';

export function parseOllamaVersion(text) {
  const match = /(?:version\s+is\s+|^)(\d+\.\d+\.\d+)/im.exec(String(text ?? ''));
  return match ? match[1] : null;
}

export function parseSwVers(text) {
  const values = {};
  for (const line of String(text ?? '').split('\n')) {
    const match = /^([^:]+):\s*(.*)$/.exec(line.trim());
    if (match) values[match[1].trim()] = match[2].trim();
  }
  return {
    productName: values.ProductName ?? null,
    productVersion: values.ProductVersion ?? null,
    buildVersion: values.BuildVersion ?? null,
    os: values.ProductName && values.ProductVersion
      ? `${values.ProductName} ${values.ProductVersion}${values.BuildVersion ? ` (${values.BuildVersion})` : ''}`
      : null,
  };
}

/**
 * `sysctl -n` prints one line per requested key, in order.
 * Keys used here: hw.model, machdep.cpu.brand_string, hw.physicalcpu,
 * hw.logicalcpu, hw.memsize.
 */
export function parseSysctlValues(text, keys) {
  const lines = String(text ?? '').split('\n');
  const values = {};
  keys.forEach((key, index) => {
    values[key] = lines[index]?.trim() ?? null;
  });
  return values;
}

/** `df -k /` available column is the 4th whitespace-separated field (1 KiB blocks). */
export function parseDfAvailableBytes(text) {
  for (const line of String(text ?? '').split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length >= 4 && !line.startsWith('Filesystem') && Number.isFinite(Number(fields[3]))) {
      return Number(fields[3]) * 1024;
    }
  }
  return null;
}

function parseSizeText(text) {
  const match = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(String(text ?? '').trim());
  if (!match) return null;
  const multipliers = { B: 1, KB: 1e3, MB: 1e6, GB: GIB, TB: 1024 * GIB };
  return Math.round(Number(match[1]) * multipliers[match[2].toUpperCase()]);
}

/** Pick the discrete GPU when present; Ollama on this Intel build still uses CPU. */
export function parseGpuInfo(json) {
  const list = Array.isArray(json?.SPDisplaysDataType) ? json.SPDisplaysDataType : [];
  const gpus = list
    .filter((entry) => entry?.sppci_model)
    .map((entry) => ({
      model: entry.sppci_model,
      vramText: entry.spdisplays_vram ?? entry.spdisplays_vram_shared ?? null,
      vramBytes: parseSizeText(entry.spdisplays_vram ?? entry.spdisplays_vram_shared),
      discrete: Boolean(entry.spdisplays_vram) && !entry.spdisplays_vram_shared,
    }));
  const chosen = gpus.find((gpu) => gpu.discrete) ?? gpus[0] ?? null;
  return {
    model: chosen?.model ?? null,
    vramBytes: chosen?.vramBytes ?? null,
    vramText: chosen?.vramText ?? null,
    gpus,
  };
}

export function extractContextLength(show) {
  const info = show?.model_info ?? {};
  for (const [key, value] of Object.entries(info)) {
    if (key.endsWith('.context_length') && Number.isFinite(value)) return value;
  }
  return null;
}

export async function readDiskFreeBytes() {
  const result = await runCommand(BIN.df, ['-k', '/'], { timeoutMs: 10_000 });
  if (result.code !== 0) return null;
  return parseDfAvailableBytes(result.stdout);
}

async function readDuKib(target) {
  const result = await runCommand(BIN.du, ['-sk', target], { timeoutMs: 30_000 });
  if (result.code !== 0) return null;
  const match = /^(\d+)/.exec(result.stdout.trim());
  return match ? Number(match[1]) * 1024 : null;
}

/**
 * Full environment probe (contract §5.1). Does not load a model: only CLI
 * version/list/ps, the HTTP API (version/tags/show), and macOS tools.
 */
export async function collectEnvironment({
  client,
  modelsDir = defaultModelsDir(),
  apiAvailable = null,
  serverPreexisting = null,
  log = () => {},
} = {}) {
  const warnings = [];
  const apiVersion = apiAvailable === false
    ? null
    : await client.getVersion({ timeoutMs: 3_000 }).catch(() => null);
  const apiUp = Boolean(apiVersion);

  const sysctlKeys = ['hw.model', 'machdep.cpu.brand_string', 'hw.physicalcpu', 'hw.logicalcpu', 'hw.memsize'];
  const [
    cliVersionResult,
    swVersResult,
    sysctlResult,
    dfResult,
    gpuResult,
    vmStatResult,
    swapResult,
    ollamaListResult,
    ollamaPsResult,
  ] = await Promise.all([
    runCommand(BIN.ollama, ['--version'], { timeoutMs: 15_000 }),
    runCommand(BIN.swVers, [], { timeoutMs: 10_000 }),
    runCommand(BIN.sysctl, ['-n', ...sysctlKeys], { timeoutMs: 10_000 }),
    runCommand(BIN.df, ['-k', '/'], { timeoutMs: 10_000 }),
    runCommand(BIN.systemProfiler, ['SPDisplaysDataType', '-json'], { timeoutMs: 30_000 }),
    runCommand(BIN.vmStat, [], { timeoutMs: 10_000 }),
    runCommand(BIN.sysctl, ['-n', 'vm.swapusage'], { timeoutMs: 10_000 }),
    runCommand(BIN.ollama, ['list'], { timeoutMs: 15_000 }),
    runCommand(BIN.ollama, ['ps'], { timeoutMs: 15_000 }),
  ]);

  if (cliVersionResult.code !== 0) warnings.push('ollama --version failed');
  if (vmStatResult.code !== 0) warnings.push('vm_stat failed');
  if (swapResult.code !== 0) warnings.push('sysctl vm.swapusage failed');
  if (gpuResult.code !== 0) warnings.push('system_profiler failed');

  const sysctl = parseSysctlValues(sysctlResult.stdout, sysctlKeys);
  const swVers = parseSwVers(swVersResult.stdout);
  const ramTotalBytes = Number(sysctl['hw.memsize']) || DEFAULT_RAM_TOTAL_BYTES;
  let gpu = { model: null, vramBytes: null, vramText: null, gpus: [] };
  if (gpuResult.code === 0) {
    try {
      gpu = parseGpuInfo(JSON.parse(gpuResult.stdout));
    } catch {
      warnings.push('system_profiler JSON parse failed');
    }
  }

  let vmSnapshot = null;
  if (vmStatResult.code === 0) {
    vmSnapshot = snapshotFromVmStat(parseVmStat(vmStatResult.stdout), ramTotalBytes);
  } else {
    vmSnapshot = {
      occupiedBytes: null,
      availableBytes: null,
      memoryPressureFreePercent: null,
      pages: {},
      capturedAt: isoNow(),
    };
  }
  const swap = parseSwapUsage(swapResult.stdout);

  const ollamaList = parseOllamaList(ollamaListResult.stdout);
  const psInfo = parseOllamaPs(ollamaPsResult.stdout);
  const tags = apiUp ? await client.listTags({ timeoutMs: 15_000 }).catch(() => []) : [];
  const shows = new Map();
  if (apiUp) {
    for (const tag of tags) {
      shows.set(tag.name, await client.show(tag.name, { timeoutMs: 20_000 }).catch(() => null));
    }
  }

  const store = scanStore(modelsDir);
  const storeDuBytes = await readDuKib(path.join(modelsDir, 'blobs'));
  const names = tags.length > 0 ? tags.map((tag) => tag.name) : store.models;
  const models = names.map((name) => {
    const tag = tags.find((entry) => entry.name === name) ?? null;
    const show = shows.get(name) ?? null;
    try {
      return readModelDisk(name, {
        modelsDir,
        digest: tag?.digest ?? null,
        display: ollamaList[name]?.sizeText ?? null,
        details: {
          ...(tag?.details ?? {}),
          ...(show?.details ?? {}),
          context_length: extractContextLength(show),
        },
      });
    } catch (error) {
      return { name, error: truncate(error?.message ?? String(error), 300) };
    }
  });

  const usedByOllama = psInfo.rows.length > 0 && psInfo.processor
    ? String(psInfo.processor).toUpperCase().includes('GPU')
    : null;

  const environment = {
    ollamaVersion: parseOllamaVersion(cliVersionResult.stdout) ?? (apiUp ? apiVersion : null),
    apiVersion: apiVersion ?? null,
    nodeVersion: process.version,
    os: swVers.os,
    hostModel: sysctl['hw.model'],
    cpu: sysctl['machdep.cpu.brand_string'],
    coresPhysical: Number(sysctl['hw.physicalcpu']) || null,
    coresLogical: Number(sysctl['hw.logicalcpu']) || null,
    ramTotalBytes,
    gpu: {
      model: gpu.model,
      vramBytes: gpu.vramBytes,
      vramText: gpu.vramText,
      usedByOllama,
    },
    ollamaProcessor: psInfo.processor ?? 'not-loaded',
    diskFreeBytes: dfResult.code === 0 ? parseDfAvailableBytes(dfResult.stdout) : null,
    baseline: {
      occupiedBytes: vmSnapshot.occupiedBytes,
      availableBytes: vmSnapshot.availableBytes,
      memoryPressureFreePercent: vmSnapshot.memoryPressureFreePercent,
      memoryPressureSource: vmSnapshot.memoryPressureSource ?? null,
      swapUsedBytes: swap.usedBytes,
      swapTotalBytes: swap.totalBytes,
      capturedAt: vmSnapshot.capturedAt,
    },
    serverPreexisting,
  };

  if (store.uniqueBytes > 0 && storeDuBytes && Math.abs(storeDuBytes - store.uniqueBytes) / store.uniqueBytes > 0.01) {
    warnings.push('model store size differs from du by more than 1%');
  }

  const storeRecord = {
    path: modelsDir,
    manifestsPath: store.manifestsRoot,
    manifestCount: store.manifestCount,
    modelCount: store.modelCount,
    uniqueBlobCount: store.uniqueBlobCount,
    uniqueBytes: store.uniqueBytes,
    manifestFilesBytes: store.manifestFilesBytes,
    duBlobsBytes: storeDuBytes,
    duConvergencePct:
      store.uniqueBytes > 0 && storeDuBytes
        ? round((Math.abs(storeDuBytes - store.uniqueBytes) / store.uniqueBytes) * 100, 4)
        : null,
  };

  return {
    generatedAt: isoNow(),
    environment,
    models,
    store: storeRecord,
    checks: {
      apiAvailable: apiUp,
      serverPreexisting:
        serverPreexisting === null ? null : Boolean(serverPreexisting),
      cliAvailable: cliVersionResult.code === 0,
      ollamaListParsed: Object.keys(ollamaList).length,
    },
    warnings,
  };
}

export function describeDisk(bytes) {
  return bytes === null || bytes === undefined
    ? '—'
    : `${bytes} B (${round(bytes / GIB, 2)} GiB, ${round(bytes / MIB, 0)} MiB)`;
}

export function fileExists(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}
