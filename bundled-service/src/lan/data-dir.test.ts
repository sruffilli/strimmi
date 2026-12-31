import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveDataDir } from './data-dir';

vi.mock('fs', { spy: true });

const FALLBACK = '/tmp/iptv-uploads';

describe('resolveDataDir', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-dir-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(fs.mkdirSync).mockReset();
    vi.mocked(fs.unlinkSync).mockReset();
    vi.mocked(fs.writeFileSync).mockReset();
    fs.rmSync(dataDir, { recursive: true });
  });

  // Only the last candidate can be written; no directory outside dataDir is touched.
  function refuseWrites(code: string) {
    vi.mocked(fs.mkdirSync).mockImplementation(() => undefined);
    vi.mocked(fs.unlinkSync).mockImplementation(() => undefined);
    vi.mocked(fs.writeFileSync).mockImplementation((file) => {
      if (path.dirname(String(file)) !== FALLBACK) throw Object.assign(new Error(code), { code });
    });
  }

  it('uses the first writable candidate directory', () => {
    expect(resolveDataDir(dataDir)).toBe(dataDir);
    expect(fs.existsSync(path.join(dataDir, '.probe'))).toBe(false);
  });

  it('moves on from a full candidate directory', () => {
    refuseWrites('ENOSPC');

    expect(resolveDataDir(dataDir)).toBe(FALLBACK);
  });

  it('moves on from an unwritable candidate directory', () => {
    refuseWrites('EACCES');

    expect(resolveDataDir(dataDir)).toBe(FALLBACK);
  });
});
