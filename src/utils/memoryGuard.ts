import v8 from 'node:v8';
import vm from 'node:vm';
import { log } from './logger.js';

export interface MemorySnapshot {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  heapLimitMb: number;
  externalMb: number;
  arrayBuffersMb: number;
}

const toMb = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10;

export function memorySnapshot(): MemorySnapshot {
  const m = process.memoryUsage();
  return {
    rssMb: toMb(m.rss),
    heapUsedMb: toMb(m.heapUsed),
    heapTotalMb: toMb(m.heapTotal),
    heapLimitMb: toMb(v8.getHeapStatistics().heap_size_limit),
    externalMb: toMb(m.external),
    arrayBuffersMb: toMb(m.arrayBuffers),
  };
}

let gcFn: (() => void) | null | undefined;

/** Best-effort synchronous full GC (works without starting Node with --expose-gc). */
function forceGc(): boolean {
  if (gcFn === undefined) {
    try {
      v8.setFlagsFromString('--expose_gc');
      const fn = vm.runInNewContext('gc');
      gcFn = typeof fn === 'function' ? (fn as () => void) : null;
    } catch {
      gcFn = null;
    }
  }
  if (!gcFn) return false;
  try {
    gcFn();
    return true;
  } catch {
    return false;
  }
}

let timer: NodeJS.Timeout | null = null;
let overHardCount = 0;

/**
 * Periodically log memory usage and keep RSS below the 1 GB Railway container
 * limit. Above the soft limit we run a GC; if RSS stays above the hard limit
 * we exit so the platform restarts a fresh process instead of an OOM kill.
 */
export function startMemoryGuard(): void {
  if (timer) return;
  const intervalMs = Math.max(
    15_000,
    Number(process.env.MEMORY_GUARD_INTERVAL_MS) || 60_000,
  );
  const softLimit = Number(process.env.MEMORY_SOFT_LIMIT_MB) || 720;
  const hardLimit = Number(process.env.MEMORY_HARD_LIMIT_MB) || 900;
  const logEvery = Math.max(1, Number(process.env.MEMORY_LOG_EVERY) || 1);
  let ticks = 0;

  const tick = () => {
    ticks += 1;
    let snap = memorySnapshot();
    if (ticks % logEvery === 0) {
      log.info(
        `[Memory] rss=${snap.rssMb}MB heap=${snap.heapUsedMb}/${snap.heapTotalMb}MB (limit ${snap.heapLimitMb}MB) external=${snap.externalMb}MB arrayBuffers=${snap.arrayBuffersMb}MB`,
      );
    }

    if (snap.rssMb >= softLimit) {
      const before = snap;
      if (forceGc()) snap = memorySnapshot();
      log.info(
        `[Memory] GC above soft limit ${softLimit}MB: rss ${before.rssMb} -> ${snap.rssMb}MB, heap ${before.heapUsedMb} -> ${snap.heapUsedMb}MB`,
      );
    }

    if (snap.rssMb >= hardLimit) {
      overHardCount += 1;
      log.warn(
        `[Memory] RSS ${snap.rssMb}MB above hard limit ${hardLimit}MB (${overHardCount}/2)`,
      );
      if (overHardCount >= 2 && process.uptime() > 180) {
        log.error(
          `[Memory] RSS still ${snap.rssMb}MB after GC — exiting so the platform restarts a clean process`,
        );
        // Give the log a moment to flush, then exit with a failure code.
        setTimeout(() => process.exit(1), 250).unref();
      }
    } else {
      overHardCount = 0;
    }
  };

  timer = setInterval(tick, intervalMs);
  timer.unref();
  // Log the baseline shortly after startup.
  setTimeout(tick, 10_000).unref();
}

export function stopMemoryGuard(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  overHardCount = 0;
}
