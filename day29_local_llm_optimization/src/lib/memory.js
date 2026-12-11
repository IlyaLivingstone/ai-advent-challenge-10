import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';

export const VRAM_INTERVAL_MS = 1_000;
export const RSS_INTERVAL_MS = 500;
/** Evaluation gate G4: swap growth must stay within 2 GiB. */
export const SWAP_GATE_BYTES = 2 * 1024 ** 3;
/** Evaluation gate G4: VRAM ceiling on the 16 GB A4000. */
export const VRAM_GATE_MIB = 13_926;
/** Evaluation gate G4: system RAM ceiling in percent. */
export const RAM_GATE_PCT = 85;
/** Evaluation `gpu_offload.flag`: below this the config is not GPU-only. */
export const GPU_OFFLOAD_MIN_PCT = 99;

const execFileAsync = promisify(execFile);

export async function defaultExec(command, args, options = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: options.timeoutMs ?? 10_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr, code: 0 };
  } catch (error) {
    return {
      ok: false,
      stdout: typeof error?.stdout === 'string' ? error.stdout : '',
      stderr: typeof error?.stderr === 'string' ? error.stderr : '',
      code: Number.isInteger(error?.code) ? error.code : null,
      error: error?.code ?? error?.name ?? 'exec_error',
    };
  }
}

function toNumber(value) {
  const number = Number.parseFloat(String(value).trim());
  return Number.isFinite(number) ? number : null;
}

/** Parse `nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits`. */
export function parseNvidiaSmiUsed(text) {
  const gpus = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.toLowerCase() !== 'n/a')
    .map((line) => toNumber(line.split(',')[0]))
    .filter((value) => value !== null);
  if (gpus.length === 0) return null;
  const totalMiB = gpus.reduce((sum, value) => sum + value, 0);
  return { gpus, totalMiB: Math.round(totalMiB) };
}

/** Parse `nvidia-smi --query-gpu=name,memory.total,driver_version`. */
export function parseNvidiaSmiStatic(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  const gpus = [];
  for (const line of lines) {
    const parts = line.split(',').map((part) => part.trim());
    if (parts.length < 3) continue;
    const totalMiB = toNumber(parts[parts.length - 2]);
    if (totalMiB === null) continue;
    gpus.push({
      name: parts.slice(0, parts.length - 2).join(', '),
      totalMiB: Math.round(totalMiB),
      driver: parts[parts.length - 1],
    });
  }
  if (gpus.length === 0) return null;
  return {
    gpus,
    name: gpus.map((gpu) => gpu.name).join(' + '),
    totalMiB: gpus.reduce((sum, gpu) => sum + gpu.totalMiB, 0),
    driver: gpus.map((gpu) => gpu.driver).join(' + '),
  };
}

/** Parse `nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits`. */
export function parseComputeApps(text) {
  const apps = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const [pidRaw, usedRaw] = trimmed.split(',').map((part) => part.trim());
    const pid = Number.parseInt(pidRaw, 10);
    const usedMiB = toNumber(usedRaw);
    if (!Number.isInteger(pid) || usedMiB === null) continue;
    apps.push({ pid, usedMiB: Math.round(usedMiB) });
  }
  return {
    apps,
    totalMiB: Math.round(apps.reduce((sum, app) => sum + app.usedMiB, 0)),
  };
}

/** Parse `/proc/meminfo` into bytes; missing fields stay `null`. */
export function parseMeminfo(text) {
  const values = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const match = /^(\w+):\s+(\d+)\s*kB$/.exec(line.trim());
    if (match) values.set(match[1], Number(match[2]) * 1024);
  }
  const memTotalBytes = values.get('MemTotal') ?? null;
  const memAvailableBytes = values.get('MemAvailable') ?? null;
  const swapTotalBytes = values.get('SwapTotal') ?? null;
  const swapFreeBytes = values.get('SwapFree') ?? null;
  const usedBytes = memTotalBytes !== null && memAvailableBytes !== null
    ? Math.max(0, memTotalBytes - memAvailableBytes)
    : null;
  return {
    memTotalBytes,
    memAvailableBytes,
    swapTotalBytes,
    swapFreeBytes,
    swapUsedBytes: swapTotalBytes !== null && swapFreeBytes !== null
      ? Math.max(0, swapTotalBytes - swapFreeBytes)
      : null,
    usedBytes,
    usedPct: memTotalBytes && usedBytes !== null
      ? Math.round((10_000 * usedBytes) / memTotalBytes) / 100
      : null,
  };
}

/** Parse `VmRSS`/`VmHWM` (kB) from one `/proc/<pid>/status`. */
export function parseProcStatus(text) {
  const pick = (key) => {
    const match = new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, 'm').exec(String(text ?? ''));
    return match ? Number(match[1]) : null;
  };
  return { vmRssKb: pick('VmRSS'), vmHwmKb: pick('VmHWM') };
}

/**
 * Which processes are Ollama model runners? On Linux the tag worker shows up
 * as `ollama runner ...` or `llama-server ...`; the `ollama serve` daemon is
 * not a runner and must be excluded.
 */
export function isOllamaRunnerCommand(cmdline) {
  const command = String(cmdline ?? '').replaceAll('\u0000', ' ').trim();
  if (command.length === 0) return false;
  if (/\bollama\b.*\bserve\b/.test(command)) return false;
  return /\bollama\b.*\brunner\b/.test(command) || /\bllama-server\b|\bollama_llama_server\b/.test(command);
}

function round2(value) {
  return value === null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;
}

/**
 * Samples GPU and system memory while a configuration runs. Every probe is
 * best-effort: a missing `nvidia-smi` or an unreadable `/proc` entry degrades
 * the metric to `available:false`, it never aborts a measurement.
 */
export class MemorySampler {
  constructor(options = {}) {
    this.exec = options.exec ?? defaultExec;
    this.readFile = options.readFile ?? ((file) => fs.readFile(file, 'utf8'));
    this.readdir = options.readdir ?? ((dir) => fs.readdir(dir));
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => Date.now());
    this.vramIntervalMs = options.vramIntervalMs ?? VRAM_INTERVAL_MS;
    this.rssIntervalMs = options.rssIntervalMs ?? RSS_INTERVAL_MS;
    this.timer = null;
    this.rssTimer = null;
    this.samples = [];
    this.errors = 0;
    this.ticking = false;
    this.rssTicking = false;
    this.startedAt = null;
    this.static = null;
    this.baseline = null;
    this.lastRunner = { pids: [], rssMiB: null, hwmMiB: null, available: false };
  }

  async runCommand(command, args) {
    try {
      return await this.exec(command, args);
    } catch (error) {
      return { ok: false, stdout: '', stderr: '', error: error?.message ?? 'exec_error' };
    }
  }

  async probeGpuStatic() {
    if (this.platform !== 'linux') {
      return { available: false, reason: 'unsupported_platform', name: null, totalMiB: null, driver: null };
    }
    const result = await this.runCommand('nvidia-smi', [
      '--query-gpu=name,memory.total,driver_version',
      '--format=csv,noheader',
    ]);
    if (!result.ok) return { available: false, reason: 'nvidia_smi_unavailable' };
    const parsed = parseNvidiaSmiStatic(result.stdout);
    if (!parsed) return { available: false, reason: 'nvidia_smi_unparsable' };
    return { available: true, ...parsed };
  }

  async probeGpuUsed() {
    if (this.platform !== 'linux') return null;
    const result = await this.runCommand('nvidia-smi', [
      '--query-gpu=memory.used',
      '--format=csv,noheader,nounits',
    ]);
    if (!result.ok) return null;
    return parseNvidiaSmiUsed(result.stdout);
  }

  async probeComputeApps() {
    if (this.platform !== 'linux') return null;
    const result = await this.runCommand('nvidia-smi', [
      '--query-compute-apps=pid,used_memory',
      '--format=csv,noheader,nounits',
    ]);
    if (!result.ok) return null;
    return parseComputeApps(result.stdout);
  }

  async probeSystem() {
    if (this.platform !== 'linux') {
      return { available: false, reason: 'unsupported_platform' };
    }
    let text;
    try {
      text = await this.readFile('/proc/meminfo');
    } catch (_) {
      return { available: false, reason: 'meminfo_unreadable' };
    }
    const parsed = parseMeminfo(text);
    if (parsed.memTotalBytes === null) return { available: false, reason: 'meminfo_unparsable' };
    return { available: true, ...parsed };
  }

  async listProcPids() {
    try {
      const entries = await this.readdir('/proc');
      return entries
        .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
        .filter((name) => /^\d+$/.test(String(name)));
    } catch (_) {
      return [];
    }
  }

  /** Sum VmRSS of Ollama model runners; `ps` fallback on non-Linux hosts. */
  async probeRunnerRss() {
    if (this.platform === 'linux') {
      const pids = [];
      let rssKb = 0;
      let hwmKb = 0;
      let matched = false;
      for (const pid of await this.listProcPids()) {
        let cmdline;
        try {
          // eslint-disable-next-line no-await-in-loop
          cmdline = await this.readFile(`/proc/${pid}/cmdline`);
        } catch (_) {
          continue;
        }
        if (!isOllamaRunnerCommand(cmdline)) continue;
        matched = true;
        pids.push(Number(pid));
        let status;
        try {
          // eslint-disable-next-line no-await-in-loop
          status = await this.readFile(`/proc/${pid}/status`);
        } catch (_) {
          continue;
        }
        const parsed = parseProcStatus(status);
        if (parsed.vmRssKb !== null) rssKb += parsed.vmRssKb;
        if (parsed.vmHwmKb !== null) hwmKb += parsed.vmHwmKb;
      }
      return {
        available: matched,
        pids,
        rssMiB: matched ? Math.round(rssKb / 1024) : null,
        hwmMiB: matched ? Math.round(hwmKb / 1024) : null,
      };
    }
    const result = await this.runCommand('ps', ['-axo', 'pid=,rss=,command=']);
    if (!result.ok) return { available: false, pids: [], rssMiB: null, hwmMiB: null };
    let rssKb = 0;
    const pids = [];
    for (const line of result.stdout.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      if (!isOllamaRunnerCommand(match[3])) continue;
      pids.push(Number(match[1]));
      rssKb += Number(match[2]);
    }
    return {
      available: pids.length > 0 || os.platform() !== 'linux',
      pids,
      rssMiB: Math.round(rssKb / 1024),
      hwmMiB: null,
    };
  }

  async sample() {
    const [gpu, system, runner, compute] = await Promise.all([
      this.probeGpuUsed(),
      this.probeSystem(),
      this.probeRunnerRss(),
      this.probeComputeApps(),
    ]);
    const sample = {
      atMs: this.now(),
      gpuUsedMiB: gpu ? gpu.totalMiB : null,
      rssMiB: runner?.rssMiB ?? null,
      rssHwmMiB: runner?.hwmMiB ?? null,
      systemUsedPct: system?.usedPct ?? null,
      swapUsedBytes: system?.swapUsedBytes ?? null,
      computeUsedMiB: compute ? compute.totalMiB : null,
      runnerPids: runner?.pids ?? [],
    };
    this.samples.push(sample);
    this.lastRunner = runner ?? this.lastRunner;
    return sample;
  }

  start() {
    if (this.timer || this.rssTimer) return;
    this.startedAt = this.now();
    // Global VRAM and system RAM at 1 Hz; per-process RSS at 2 Hz, as frozen in
    // the evaluation rules. Each timer is unref'ed so it can never keep the
    // process alive after a run.
    this.timer = setInterval(() => {
      if (this.ticking) return;
      this.ticking = true;
      Promise.all([this.probeGpuUsed(), this.probeSystem(), this.probeComputeApps()])
        .then(([gpu, system, compute]) => {
          this.samples.push({
            atMs: this.now(),
            gpuUsedMiB: gpu ? gpu.totalMiB : null,
            rssMiB: null,
            rssHwmMiB: null,
            systemUsedPct: system?.usedPct ?? null,
            swapUsedBytes: system?.swapUsedBytes ?? null,
            computeUsedMiB: compute ? compute.totalMiB : null,
            runnerPids: [],
          });
        })
        .catch(() => {
          this.errors += 1;
        })
        .finally(() => {
          this.ticking = false;
        });
    }, this.vramIntervalMs);
    this.timer.unref?.();
    this.rssTimer = setInterval(() => {
      if (this.rssTicking) return;
      this.rssTicking = true;
      this.probeRunnerRss()
        .then((runner) => {
          this.lastRunner = runner;
          this.samples.push({
            atMs: this.now(),
            gpuUsedMiB: null,
            rssMiB: runner?.rssMiB ?? null,
            rssHwmMiB: runner?.hwmMiB ?? null,
            systemUsedPct: null,
            swapUsedBytes: null,
            computeUsedMiB: null,
            runnerPids: runner?.pids ?? [],
          });
        })
        .catch(() => {
          this.errors += 1;
        })
        .finally(() => {
          this.rssTicking = false;
        });
    }, this.rssIntervalMs);
    this.rssTimer.unref?.();
  }

  async stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.rssTimer) {
      clearInterval(this.rssTimer);
      this.rssTimer = null;
    }
    await this.sample();
    return this.summary();
  }

  /** Capture the pre-config baseline: VRAM, system RAM, swap, runner RSS. */
  async captureBaseline() {
    this.static = await this.probeGpuStatic();
    const [gpu, system, runner] = await Promise.all([
      this.probeGpuUsed(),
      this.probeSystem(),
      this.probeRunnerRss(),
    ]);
    this.baseline = {
      capturedAt: new Date().toISOString(),
      gpuUsedMiB: gpu ? gpu.totalMiB : null,
      systemUsedPct: system?.usedPct ?? null,
      systemUsedBytes: system?.usedBytes ?? null,
      systemTotalBytes: system?.memTotalBytes ?? null,
      swapUsedBytes: system?.swapUsedBytes ?? null,
      runnerRssMiB: runner?.rssMiB ?? null,
    };
    return this.baseline;
  }

  maxRunnerRss() {
    return this.samples.reduce(
      (max, sample) => (sample.rssMiB !== null && sample.rssMiB > max ? sample.rssMiB : max),
      this.lastRunner?.rssMiB ?? 0,
    );
  }

  summary() {
    const gpuSamples = this.samples.filter((sample) => sample.gpuUsedMiB !== null);
    const rssSamples = this.samples.filter((sample) => sample.rssMiB !== null);
    const systemSamples = this.samples.filter((sample) => sample.systemUsedPct !== null);
    const gpuPeakMiB = gpuSamples.length > 0
      ? Math.max(...gpuSamples.map((sample) => sample.gpuUsedMiB))
      : null;
    const baselineGpu = this.baseline?.gpuUsedMiB ?? null;
    const vramDeltaMiB = gpuPeakMiB !== null && baselineGpu !== null
      ? Math.max(0, gpuPeakMiB - baselineGpu)
      : (gpuPeakMiB !== null ? gpuPeakMiB : null);
    const swapValues = this.samples
      .map((sample) => sample.swapUsedBytes)
      .filter((value) => value !== null);
    const baselineSwap = this.baseline?.swapUsedBytes ?? null;
    const swapPeakBytes = swapValues.length > 0 ? Math.max(...swapValues) : null;
    const swapDeltaBytes = swapPeakBytes !== null && baselineSwap !== null
      ? swapPeakBytes - baselineSwap
      : null;
    const systemPeakPct = systemSamples.length > 0
      ? Math.max(...systemSamples.map((sample) => sample.systemUsedPct))
      : null;
    const memTotalBytes = this.baseline?.systemTotalBytes ?? null;
    return {
      samples: this.samples.length,
      errors: this.errors,
      durationMs: this.startedAt !== null ? Math.max(0, this.now() - this.startedAt) : 0,
      gpu: {
        ...(this.static ?? { available: false, reason: 'not_probed' }),
        baselineUsedMiB: baselineGpu,
        peakUsedMiB: gpuPeakMiB,
        peakMiB: vramDeltaMiB,
        computePeakMiB: this.samples.reduce(
          (max, sample) => (sample.computeUsedMiB !== null && sample.computeUsedMiB > max
            ? sample.computeUsedMiB
            : max),
          0,
        ),
        sampleCount: gpuSamples.length,
      },
      rss: {
        available: rssSamples.length > 0 || this.lastRunner?.available === true,
        peakMiB: this.maxRunnerRss(),
        hwmMiB: this.samples.reduce(
          (max, sample) => (sample.rssHwmMiB !== null && sample.rssHwmMiB > max
            ? sample.rssHwmMiB
            : max),
          0,
        ) || null,
        sampleCount: rssSamples.length,
        pidsMax: this.samples.reduce(
          (max, sample) => Math.max(max, Array.isArray(sample.runnerPids) ? sample.runnerPids.length : 0),
          0,
        ),
      },
      system: {
        available: systemSamples.length > 0,
        totalGiB: memTotalBytes !== null ? round2(memTotalBytes / 1024 ** 3) : null,
        peakPct: systemPeakPct === null ? null : round2(systemPeakPct),
        peakGiB: memTotalBytes !== null && systemPeakPct !== null
          ? round2((memTotalBytes * systemPeakPct) / 100 / 1024 ** 3)
          : null,
        swapDeltaBytes,
        swapPeakBytes,
        sampleCount: systemSamples.length,
      },
      oomDetected: false,
      baseline: this.baseline,
    };
  }
}

/** Gate helper: does the measured memory fit the A4000 budget? */
export function evaluateMemoryGate(summary, { vramGateMiB = VRAM_GATE_MIB, ramGatePct = RAM_GATE_PCT } = {}) {
  const reasons = [];
  const vram = summary?.gpu?.peakMiB ?? null;
  if (vram === null || !summary?.gpu?.available) {
    reasons.push('vram_unavailable');
  } else if (vram > vramGateMiB) {
    reasons.push(`vram_peak=${vram} > ${vramGateMiB}`);
  }
  const ramPct = summary?.system?.peakPct ?? null;
  if (ramPct === null || !summary?.system?.available) {
    reasons.push('system_ram_unavailable');
  } else if (ramPct > ramGatePct) {
    reasons.push(`system_ram_peak=${ramPct}% > ${ramGatePct}%`);
  }
  const swap = summary?.system?.swapDeltaBytes ?? null;
  if (swap === null) {
    reasons.push('swap_unavailable');
  } else if (swap > SWAP_GATE_BYTES) {
    reasons.push(`swap_delta=${swap} > ${SWAP_GATE_BYTES}`);
  }
  if (summary?.oomDetected === true) reasons.push('oom_detected');
  const rss = summary?.rss?.peakMiB ?? null;
  if (rss === null || rss === 0) reasons.push('rss_unavailable');
  return { ok: reasons.length === 0, reasons };
}
