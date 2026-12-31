import * as fs from 'fs';
import * as path from 'path';
import { mkdirRecursive } from '../compat';
import { createLogger } from '../logger';

const log = createLogger('lan');

/**
 * Probe candidate directories and return the first writable one.
 * The service install dir is read-only and /tmp is wiped on reboot, so prefer
 * persistent storage for `.setup-token` and `.lan-port`.
 */
export function resolveDataDir(envOverride?: string): string {
  const candidates: string[] = [
    envOverride,
    '/media/internal/iptv-uploads',
    path.join(__dirname, '..', 'uploads'),
    '/tmp/iptv-uploads',
  ].filter((candidate): candidate is string => !!candidate);

  for (const dir of candidates) {
    try {
      mkdirRecursive(dir);
      const probe = path.join(dir, '.probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      log.info('resolveDataDir: using ' + dir);
      return dir;
    } catch (e) {
      log.info('resolveDataDir: candidate ' + dir + ' not writable: ' +
        (e instanceof Error ? e.message : String(e)));
    }
  }

  const fallback = '/tmp/iptv-uploads';
  try { mkdirRecursive(fallback); } catch { /* ignore */ }
  log.warn('resolveDataDir: all candidates failed, falling back to ' + fallback);
  return fallback;
}
