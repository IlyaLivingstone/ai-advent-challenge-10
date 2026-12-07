import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  parseSwapUsage,
  parseVmStat,
  safetyGuardCheck,
  snapshotFromVmStat,
} from '../src/lib/memory.js';

const fixtures = path.join(import.meta.dirname, '..', 'fixtures');

test('parseVmStat computes occupied and free bytes from pages', () => {
  const text = fs.readFileSync(path.join(fixtures, 'vm_stat.txt'), 'utf8');
  const parsed = parseVmStat(text);
  assert.equal(parsed.pageSizeBytes, 4096);
  assert.equal(parsed.pages.active, 2000);
  assert.equal(parsed.pages.wiredDown, 500);
  assert.equal(parsed.pages.compressorOccupied, 300);
  assert.equal(parsed.occupiedBytes, (2000 + 500 + 300) * 4096);
  assert.equal(parsed.freePagesBytes, (1000 + 3000 + 400) * 4096);
});

test('snapshotFromVmStat derives available RAM and free percentage', () => {
  const text = fs.readFileSync(path.join(fixtures, 'vm_stat.txt'), 'utf8');
  const parsed = parseVmStat(text);
  const ramTotalBytes = 64 * 1024 ** 3;
  const snapshot = snapshotFromVmStat(parsed, ramTotalBytes);
  assert.equal(snapshot.occupiedBytes, 11_468_800);
  assert.equal(snapshot.availableBytes, ramTotalBytes - 11_468_800);
  const expectedPercent = ((1000 + 3000 + 400) * 4096) / ramTotalBytes * 100;
  assert.ok(Math.abs(snapshot.memoryPressureFreePercent - expectedPercent) < 0.01);
});

test('parseSwapUsage converts MiB values to bytes', () => {
  const text = fs.readFileSync(path.join(fixtures, 'swapusage.txt'), 'utf8');
  const swap = parseSwapUsage(text);
  assert.equal(swap.totalBytes, Math.round(7168 * 1024 ** 2));
  assert.equal(swap.usedBytes, Math.round(5742.75 * 1024 ** 2));
  assert.equal(swap.freeBytes, Math.round(1425.25 * 1024 ** 2));
  assert.equal(swap.usedPercent, 80.1);
});

test('safetyGuardCheck triggers at 95% occupied, 2 GiB swap delta or <512 MiB available', () => {
  const ram = 16 * 1024 ** 3;
  assert.equal(
    safetyGuardCheck({ occupiedBytes: Math.ceil(ram * 0.95), availableBytes: ram, swapDeltaBytes: 0, ramTotalBytes: ram }).triggered,
    true,
  );
  assert.equal(
    safetyGuardCheck({ occupiedBytes: 1, availableBytes: ram, swapDeltaBytes: 2 * 1024 ** 3 + 1, ramTotalBytes: ram }).triggered,
    true,
  );
  assert.equal(
    safetyGuardCheck({ occupiedBytes: 1, availableBytes: 512 * 1024 ** 2 - 1, swapDeltaBytes: 0, ramTotalBytes: ram }).triggered,
    true,
  );
  assert.equal(
    safetyGuardCheck({ occupiedBytes: 1, availableBytes: ram, swapDeltaBytes: 0, ramTotalBytes: ram }).triggered,
    false,
  );
});
