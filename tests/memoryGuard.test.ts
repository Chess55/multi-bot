import assert from 'node:assert/strict';
import test from 'node:test';
import { memorySnapshot, startMemoryGuard, stopMemoryGuard } from '../src/utils/memoryGuard.js';

test('memory snapshot reports bounded, numeric fields', () => {
  const snap = memorySnapshot();
  for (const value of Object.values(snap)) {
    assert.equal(typeof value, 'number');
    assert.ok(Number.isFinite(value) && value >= 0);
  }
  assert.ok(snap.heapLimitMb > 0, 'heap limit is reported');
  assert.ok(snap.rssMb > 0, 'rss is reported');
  assert.ok(snap.heapUsedMb <= snap.heapTotalMb + 1, 'heap used fits in heap total');
});

test('memory guard can start and stop without keeping the process alive', () => {
  assert.doesNotThrow(() => startMemoryGuard());
  assert.doesNotThrow(() => startMemoryGuard()); // idempotent
  assert.doesNotThrow(() => stopMemoryGuard());
});
