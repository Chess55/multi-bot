import { readdirSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Keep this much room free on the data volume so JSON files and sessions can always be saved. */
export const FREE_RESERVE_BYTES = Math.max(
  10,
  Number(process.env.DATA_FREE_RESERVE_MB) || 60,
) * 1024 * 1024;

/** Free bytes available to the process on the filesystem holding `path`. */
export function freeDiskBytes(path: string): number {
  try {
    const stats = statfsSync(path);
    const bavail = Number(stats.bavail);
    const bsize = Number(stats.bsize);
    const free = bavail * bsize;
    return Number.isFinite(free) ? free : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Recursive size and file count of a directory (missing directory counts as empty). */
export function directoryUsage(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;

  const walk = (current: string) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      try {
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          bytes += statSync(full).size;
          files++;
        }
      } catch {
        // A file can disappear between readdir and stat; ignore it.
      }
    }
  };

  walk(dir);
  return { bytes, files };
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value)) return 'unknown';
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}
