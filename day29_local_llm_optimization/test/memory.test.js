import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MemorySampler,
  GPU_OFFLOAD_MIN_PCT,
  RAM_GATE_PCT,
  SWAP_GATE_BYTES,
  VRAM_GATE_MIB,
  evaluateMemoryGate,
  isOllamaRunnerCommand,
  parseComputeApps,
  parseMeminfo,
  parseNvidiaSmiStatic,
  parseNvidiaSmiUsed,
  parseProcStatus,
} from '../src/lib/memory.js';

const MEMINFO = `MemTotal:       32768000 kB
MemFree:         1234567 kB
MemAvailable:   20000000 kB
SwapTotal:       8388608 kB
SwapFree:        8000000 kB
`;

test('parseNvidiaSmiUsed / parseNvidiaSmiStatic', () => {
  assert.deepEqual(parseNvidiaSmiUsed('1234\n5678\n'), { gpus: [1234, 5678], totalMiB: 6912 });
  assert.equal(parseNvidiaSmiUsed('N/A\n'), null);
  const stat = parseNvidiaSmiStatic('NVIDIA RTX A4000, 16376, 550.54.15\n');
  assert.equal(stat.name, 'NVIDIA RTX A4000');
  assert.equal(stat.totalMiB, 16376);
  assert.equal(stat.driver, '550.54.15');
  assert.equal(parseNvidiaSmiStatic('garbage'), null);
});

test('parseComputeApps ignores N/A rows', () => {
  const parsed = parseComputeApps('1234, 1024\n2345, N/A\n');
  assert.deepEqual(parsed.apps, [{ pid: 1234, usedMiB: 1024 }]);
  assert.equal(parsed.totalMiB, 1024);
});

test('parseMeminfo computes used percent, swap and GiB inputs', () => {
  const parsed = parseMeminfo(MEMINFO);
  assert.equal(parsed.memTotalBytes, 32_768_000 * 1024);
  assert.equal(parsed.memAvailableBytes, 20_000_000 * 1024);
  assert.equal(parsed.usedPct, 38.96);
  assert.equal(parsed.swapUsedBytes, (8_388_608 - 8_000_000) * 1024);
  assert.equal(parseMeminfo('nonsense').memTotalBytes, null);
});

test('parseProcStatus reads VmRSS and VmHWM', () => {
  const parsed = parseProcStatus('Name:\tollama\nVmPeak:\t 9000 kB\nVmHWM:\t 4096 kB\nVmRSS:\t 3000 kB\n');
  assert.equal(parsed.vmRssKb, 3000);
  assert.equal(parsed.vmHwmKb, 4096);
});

test('isOllamaRunnerCommand selects runners and excludes the daemon', () => {
  assert.equal(isOllamaRunnerCommand('/usr/local/bin/ollama runner --model x'), true);
  assert.equal(isOllamaRunnerCommand('/usr/lib/ollama/llama-server --model x'), true);
  assert.equal(isOllamaRunnerCommand('ollama serve'), false);
  assert.equal(isOllamaRunnerCommand('/usr/local/bin/ollama serve --host 127.0.0.1'), false);
  assert.equal(isOllamaRunnerCommand('node src/cli.js'), false);
  assert.equal(isOllamaRunnerCommand(''), false);
});

function makeSampler({ gpuUsed = '5000', baselineUsed = '400', meminfo = MEMINFO, rss = 3_000 } = {}) {
  let gpuReads = 0;
  const runnerCmdline = '/usr/local/bin/ollama\u0000runner\u0000--model\u0000qwen';
  const readFile = async (file) => {
    if (file === '/proc/meminfo') return meminfo;
    if (file === '/proc/4242/cmdline') return runnerCmdline;
    if (file === '/proc/4242/status') return `VmRSS:\t ${rss} kB\nVmHWM:\t ${rss + 100} kB\n`;
    if (file === '/proc/1/cmdline') return '/sbin/init';
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };
  const readdir = async () => ['1', '4242', 'self'];
  const exec = async (command, args) => {
    if (command === 'nvidia-smi' && args[0].includes('memory.used')) {
      gpuReads += 1;
      return { ok: true, stdout: `${gpuReads === 1 ? baselineUsed : gpuUsed}\n`, stderr: '' };
    }
    if (command === 'nvidia-smi' && args[0].includes('name,memory.total')) {
      return { ok: true, stdout: 'NVIDIA RTX A4000, 16376, 550.54.15\n', stderr: '' };
    }
    if (command === 'nvidia-smi' && args[0].includes('compute-apps')) {
      return { ok: true, stdout: '4242, 4500\n', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: '', code: 1 };
  };
  return new MemorySampler({ exec, readFile, readdir, platform: 'linux', now: () => 1000 });
}

test('MemorySampler: baseline, peak and delta VRAM plus RSS/system summary', async () => {
  const sampler = makeSampler();
  await sampler.captureBaseline();
  await sampler.sample();
  const summary = sampler.summary();
  assert.equal(summary.gpu.available, true);
  assert.equal(summary.gpu.name, 'NVIDIA RTX A4000');
  assert.equal(summary.gpu.peakUsedMiB, 5000);
  assert.equal(summary.gpu.peakMiB, 4600);
  assert.equal(summary.rss.peakMiB, 3);
  assert.equal(summary.system.available, true);
  assert.equal(summary.system.peakPct, 38.96);
  assert.equal(summary.oomDetected, false);
});

test('MemorySampler: no nvidia-smi degrades to unavailable without throwing', async () => {
  const sampler = new MemorySampler({
    exec: async () => ({ ok: false, stdout: '', stderr: '' }),
    readFile: async () => '',
    readdir: async () => [],
    platform: 'linux',
  });
  await sampler.captureBaseline();
  const summary = await sampler.stop();
  assert.equal(summary.gpu.available, false);
  assert.equal(summary.gpu.peakMiB, null);
  const gate = evaluateMemoryGate(summary);
  assert.equal(gate.ok, false);
  assert.ok(gate.reasons.includes('vram_unavailable'));
});

test('evaluateMemoryGate: thresholds come from the frozen evaluation rules', () => {
  const good = {
    gpu: { available: true, peakMiB: VRAM_GATE_MIB - 1 },
    rss: { available: true, peakMiB: 4000, hwmMiB: 4100 },
    system: { available: true, peakPct: RAM_GATE_PCT - 1, swapDeltaBytes: 0 },
    oomDetected: false,
  };
  assert.equal(evaluateMemoryGate(good).ok, true);
  const bad = structuredClone(good);
  bad.gpu.peakMiB = VRAM_GATE_MIB + 1;
  bad.system.peakPct = RAM_GATE_PCT + 1;
  bad.system.swapDeltaBytes = SWAP_GATE_BYTES + 1;
  const result = evaluateMemoryGate(bad);
  assert.equal(result.ok, false);
  assert.equal(result.reasons.length, 3);
  assert.equal(GPU_OFFLOAD_MIN_PCT, 99);
});
