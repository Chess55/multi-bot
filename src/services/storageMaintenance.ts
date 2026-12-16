import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { log } from '../utils/logger.js';
import { directoryUsage, formatBytes, freeDiskBytes } from '../utils/disk.js';
import { maintainStatusStorage } from './statusMedia.js';
import { maintainDeletedStorage } from './deletedMessages.js';
import { maintainViewOnceStorage } from '../plugins/basic/viewOnce.js';

const DATA_DIR = join(process.cwd(), 'data');

/**
 * Keep the single 500 MB Railway volume healthy: trim expired/orphaned media
 * for status recovery, anti-delete media and view-once captures, then log how
 * much room is left. Runs once at boot (aggressively clearing files that can
 * no longer be referenced) and periodically while the bot is running.
 */
export function runStorageMaintenance(options: { startup?: boolean } = {}): void {
  const startup = options.startup ?? false;
  const parts: string[] = [];

  try {
    const status = maintainStatusStorage({ startup });
    parts.push(`status=${formatBytes(status.bytes)}/200`);
    if (status.removedFiles || status.removedRecords) {
      log.info(
        `🧹 [Storage] status-media cleaned: ${status.removedFiles} orphan file(s), ` +
          `${status.removedRecords} expired record(s), now ${formatBytes(status.bytes)}`,
      );
    }
  } catch (err) {
    log.error('[Storage] status-media maintenance failed:', err as object);
  }

  try {
    const deleted = maintainDeletedStorage({ startup });
    parts.push(`anti-delete=${formatBytes(deleted.bytes)}`);
    if (deleted.removedFiles) {
      log.info(
        `🧹 [Storage] anti-delete media cleaned: ${deleted.removedFiles} orphan file(s), ` +
          `now ${formatBytes(deleted.bytes)}`,
      );
    }
  } catch (err) {
    log.error('[Storage] anti-delete maintenance failed:', err as object);
  }

  try {
    const viewOnce = maintainViewOnceStorage({ startup });
    parts.push(`view-once=${formatBytes(viewOnce.bytes)}`);
    if (viewOnce.removedFiles) {
      log.info(
        `🧹 [Storage] view-once media cleaned: ${viewOnce.removedFiles} file(s), ` +
          `now ${formatBytes(viewOnce.bytes)}`,
      );
    }
  } catch (err) {
    log.error('[Storage] view-once maintenance failed:', err as object);
  }

  const base = existsSync(DATA_DIR) ? DATA_DIR : process.cwd();
  const free = freeDiskBytes(base);
  const total = directoryUsage(DATA_DIR);
  log.info(
    `💾 [Storage] free=${formatBytes(free)} | data total=${formatBytes(total.bytes)} ` +
      `(${total.files} files) | ${parts.join(' ')}${startup ? ' | startup sweep' : ''}`,
  );
}

let timer: NodeJS.Timeout | null = null;

/** Periodic light cleanup; the timer never keeps the process alive by itself. */
export function startStorageMaintenance(intervalMs = 30 * 60 * 1000): void {
  if (timer) return;
  timer = setInterval(() => runStorageMaintenance(), intervalMs);
  timer.unref?.();
}
