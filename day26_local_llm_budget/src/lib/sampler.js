import { CRITERIA } from './constants.js';
import { readMemorySnapshot, readSwapUsage } from './memory.js';
import { findRunnerPids, findRunnerPidsForBlob, footprintBytes } from './process.js';
import { maxOf, minOf, sleep } from './util.js';

/**
 * Samples system RAM, swap and the model runner footprint while a request is in
 * flight. Peak footprint is exact bytes from `footprint -p <pid> -f bytes`
 * (contract §5.4). The safety guard aborts the in-flight request before the
 * machine starts thrashing.
 */
export class PeakSampler {
  constructor({
    ramTotalBytes,
    swapBaselineBytes = null,
    intervalMs = 500,
    weightsDigest = null,
    weightsBytes = null,
    findPid = findRunnerPids,
    findModelPids = findRunnerPidsForBlob,
    readFootprint = footprintBytes,
    readMemory = readMemorySnapshot,
    readSwap = readSwapUsage,
  } = {}) {
    this.ramTotalBytes = ramTotalBytes;
    this.swapBaselineBytes = swapBaselineBytes;
    this.intervalMs = intervalMs;
    this.weightsDigest = weightsDigest;
    this.weightsBytes = weightsBytes;
    this.findPid = findPid;
    this.findModelPids = findModelPids;
    this.readFootprint = readFootprint;
    this.readMemory = readMemory;
    this.readSwap = readSwap;

    this.pid = null;
    this.pidVerified = false;
    this.footprintVerified = false;
    this.footprintSamples = 0;
    this.acceptedFootprintSamples = 0;
    this.unverifiedFootprintSamples = 0;
    this.rejectedFootprintSamples = 0;
    this.rawPeakFootprintBytes = null;
    this.unverifiedPeakFootprintBytes = null;
    this.samples = 0;
    this.peakFootprintBytes = null;
    this.peakOccupiedBytes = null;
    this.minAvailableBytes = null;
    this.peakSwapBytes = null;
    this.memoryFreePercentAtPeak = null;
    this.lastMemory = null;

    this.guardReasons = [];
    this.guardTriggered = false;
    this.guardHandler = null;

    this._running = false;
    this._loop = null;
  }

  async start() {
    if (this._running) return;
    this._running = true;
    await this._tick();
    this._loop = this._loopTicks();
  }

  async _loopTicks() {
    while (this._running) {
      await sleep(this.intervalMs);
      if (!this._running) break;
      await this._tick();
    }
  }

  async _resolvePid() {
    // Re-check the pid on every tick: a runner that was exiting when sampling
    // started can be replaced by a new pid of the model being measured. Caching
    // the old pid silently produced absurd footprints (e.g. 1.3 MiB for 8b).
    const pids = await this.findPid().catch(() => []);
    if (this.pid && this.pidVerified && pids.includes(this.pid)) {
      return this.pid;
    }
    this.pidVerified = false;
    let verified = [];
    if (this.weightsDigest) {
      verified = await this.findModelPids(this.weightsDigest).catch(() => []);
    }
    if (verified.length > 0) {
      this.pid = verified[0];
      this.pidVerified = true;
      return this.pid;
    }
    if (this.pid && !pids.includes(this.pid)) this.pid = null;
    // A fallback to a single unrelated runner is only allowed for diagnostics;
    // its footprint is never trusted (see _tick / applyMemoryToPoint).
    if (!this.pid && pids.length === 1) this.pid = pids[0];
    this.pidVerified = false;
    return this.pid;
  }

  async _tick() {
    const [memoryResult, swapResult, pid] = await Promise.all([
      this.readMemory(this.ramTotalBytes).catch(() => null),
      this.readSwap().catch(() => null),
      this._resolvePid(),
    ]);

    let footprint = null;
    let footprintAccepted = false;
    if (pid) {
      const raw = await this.readFootprint(pid).catch(() => null);
      if (Number.isFinite(raw)) {
        footprint = raw;
        this.footprintSamples += 1;
        this.rawPeakFootprintBytes = Math.max(this.rawPeakFootprintBytes ?? 0, raw);
        const plausible =
          !Number.isFinite(this.weightsBytes) || raw >= this.weightsBytes * 0.5;
        if (this.pidVerified && plausible) {
          footprintAccepted = true;
          this.acceptedFootprintSamples += 1;
          this.footprintVerified = true;
        } else if (this.pidVerified) {
          this.rejectedFootprintSamples += 1;
          this.unverifiedPeakFootprintBytes = Math.max(this.unverifiedPeakFootprintBytes ?? 0, raw);
        } else {
          this.unverifiedFootprintSamples += 1;
          this.unverifiedPeakFootprintBytes = Math.max(this.unverifiedPeakFootprintBytes ?? 0, raw);
        }
      }
    }

    this.samples += 1;
    if (footprintAccepted) {
      this.peakFootprintBytes = Math.max(this.peakFootprintBytes ?? 0, footprint);
    }
    if (memoryResult) {
      this.lastMemory = memoryResult;
      this.peakOccupiedBytes = Math.max(this.peakOccupiedBytes ?? 0, memoryResult.occupiedBytes);
      this.minAvailableBytes =
        this.minAvailableBytes === null
          ? memoryResult.availableBytes
          : Math.min(this.minAvailableBytes, memoryResult.availableBytes);
      if (memoryResult.occupiedBytes === this.peakOccupiedBytes) {
        this.memoryFreePercentAtPeak = memoryResult.memoryPressureFreePercent;
      }
    }
    if (swapResult && Number.isFinite(swapResult.usedBytes)) {
      this.peakSwapBytes = Math.max(this.peakSwapBytes ?? 0, swapResult.usedBytes);
    }

    const swapDelta =
      Number.isFinite(this.peakSwapBytes) && Number.isFinite(this.swapBaselineBytes)
        ? this.peakSwapBytes - this.swapBaselineBytes
        : null;
    const reasons = [];
    if (
      Number.isFinite(this.peakOccupiedBytes) &&
      this.peakOccupiedBytes >= CRITERIA.failureOccupiedRatio * this.ramTotalBytes
    ) {
      reasons.push('occupied>=95%');
    }
    if (Number.isFinite(swapDelta) && swapDelta > CRITERIA.safetySwapDeltaBytes) {
      reasons.push('swapDelta>2GiB');
    }
    if (Number.isFinite(this.minAvailableBytes) && this.minAvailableBytes < CRITERIA.safetyAvailableBytes) {
      reasons.push('available<512MiB');
    }
    if (reasons.length > 0 && !this.guardTriggered) {
      this.guardTriggered = true;
      this.guardReasons = reasons;
      try {
        this.guardHandler?.(reasons);
      } catch {
        // The handler only aborts a fetch; failures here must not stop sampling.
      }
    }
  }

  async stop() {
    this._running = false;
    if (this._loop) await this._loop;
    // One post-request sample: short generations may not be caught by the loop.
    await this._tick();
    const swapDeltaBytes =
      Number.isFinite(this.peakSwapBytes) && Number.isFinite(this.swapBaselineBytes)
        ? Math.max(0, this.peakSwapBytes - this.swapBaselineBytes)
        : null;
    return {
      peakFootprintBytes: this.peakFootprintBytes,
      rawPeakFootprintBytes: this.rawPeakFootprintBytes,
      unverifiedPeakFootprintBytes: this.unverifiedPeakFootprintBytes,
      footprintVerified: this.footprintVerified,
      pidVerified: this.pidVerified,
      footprintSamples: this.footprintSamples,
      acceptedFootprintSamples: this.acceptedFootprintSamples,
      unverifiedFootprintSamples: this.unverifiedFootprintSamples,
      rejectedFootprintSamples: this.rejectedFootprintSamples,
      peakOccupiedBytes: this.peakOccupiedBytes,
      minAvailableBytes: this.minAvailableBytes,
      peakSwapBytes: this.peakSwapBytes,
      swapDeltaBytes,
      memoryFreePercentAtPeak: this.memoryFreePercentAtPeak,
      guardTriggered: this.guardTriggered,
      guardReasons: [...this.guardReasons],
      samples: this.samples,
      pid: this.pid,
      lastMemory: this.lastMemory,
    };
  }
}

export function summarizeSamples(samples) {
  const footprints = (samples ?? []).map((sample) => sample.footprintBytes).filter(Number.isFinite);
  const occupied = (samples ?? []).map((sample) => sample.occupiedBytes).filter(Number.isFinite);
  return {
    peakFootprintBytes: maxOf(footprints),
    minFootprintBytes: minOf(footprints),
    peakOccupiedBytes: maxOf(occupied),
    sampleCount: (samples ?? []).length,
  };
}
