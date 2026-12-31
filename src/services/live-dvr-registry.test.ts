// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../config';
import type { Channel } from '../types';
import { LiveDvrRegistry } from './live-dvr-registry';

const STORAGE_KEY = `${CONFIG.STORAGE_PREFIX}live_dvr_windows`;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

function makeChannel(id: string): Channel {
  return {
    id,
    name: `Channel ${id}`,
    logo: '',
    group: '',
    url: `http://host/live/${id}.m3u8`,
    extras: null,
    playlistIds: [],
    catchup: '',
    catchupSource: '',
    catchupDays: 0,
  };
}

describe('LiveDvrRegistry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T12:00:00Z'));
    localStorage.clear();
    LiveDvrRegistry.reset();
  });

  afterEach(() => {
    LiveDvrRegistry.reset();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('ignores windows below DVR_MIN_WINDOW or non-finite values', () => {
    const ch = makeChannel('ch1');
    const rev = LiveDvrRegistry.revision;
    const listener = vi.fn<() => void>();
    const unsub = LiveDvrRegistry.subscribe(listener);

    LiveDvrRegistry.recordWindow(ch, CONFIG.PLAYER.DVR_MIN_WINDOW - 1);
    LiveDvrRegistry.recordWindow(ch, NaN);
    LiveDvrRegistry.recordWindow(ch, Infinity);

    expect(LiveDvrRegistry.getWindowSecs(ch)).toBeUndefined();
    expect(LiveDvrRegistry.revision).toBe(rev);
    expect(listener).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    unsub();
  });

  it('records windows, persists them, notifies subscribers, and deduplicates fresh near-equal updates', () => {
    const ch = makeChannel('ch1');
    const listener = vi.fn<() => void>();
    const unsub = LiveDvrRegistry.subscribe(listener);
    const rev0 = LiveDvrRegistry.revision;

    LiveDvrRegistry.recordWindow(ch, 3600);
    expect(LiveDvrRegistry.getWindowSecs(ch)).toBe(3600);
    expect(LiveDvrRegistry.isKnownNonDvr(ch)).toBe(false);
    expect(LiveDvrRegistry.revision).toBe(rev0 + 1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(STORAGE_KEY)).toContain('"length":3600');

    // Within ±30s and within 10 min: skipped.
    vi.advanceTimersByTime(5 * 60 * 1000);
    LiveDvrRegistry.recordWindow(ch, 3625);
    expect(LiveDvrRegistry.revision).toBe(rev0 + 1);
    expect(listener).toHaveBeenCalledTimes(1);

    // Outside ±30s: recorded.
    LiveDvrRegistry.recordWindow(ch, 3700);
    expect(LiveDvrRegistry.getWindowSecs(ch)).toBe(3700);
    expect(LiveDvrRegistry.revision).toBe(rev0 + 2);
    expect(listener).toHaveBeenCalledTimes(2);

    // Same length after 10 min: refreshed.
    vi.advanceTimersByTime(10 * 60 * 1000);
    LiveDvrRegistry.recordWindow(ch, 3700);
    expect(LiveDvrRegistry.revision).toBe(rev0 + 3);
    expect(listener).toHaveBeenCalledTimes(3);

    unsub();
    LiveDvrRegistry.recordWindow(ch, 4200);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('records non-DVR channels and checks coverage bounds', () => {
    const ch1 = makeChannel('ch1');
    const ch2 = makeChannel('ch2');
    const now = Date.now();
    const padMs = (CONFIG.PLAYER.DVR_OLDEST_PAD + 15) * 1000;

    LiveDvrRegistry.recordWindow(ch1, 3600);
    expect(LiveDvrRegistry.covers(ch1, now - 1800_000, now)).toBe(true);
    expect(LiveDvrRegistry.covers(ch1, now, now)).toBe(true);
    expect(LiveDvrRegistry.covers(ch1, now + 1000, now)).toBe(false);
    expect(LiveDvrRegistry.covers(ch1, now - 3600_000 + padMs + 1, now)).toBe(true);
    expect(LiveDvrRegistry.covers(ch1, now - 3600_000 + padMs, now)).toBe(false);

    LiveDvrRegistry.recordNoDvr(ch2);
    expect(LiveDvrRegistry.getWindowSecs(ch2)).toBe(0);
    expect(LiveDvrRegistry.isKnownNonDvr(ch2)).toBe(true);
    expect(LiveDvrRegistry.covers(ch2, now - 60_000, now)).toBe(false);

    LiveDvrRegistry.recordNoDvr(ch1);
    expect(LiveDvrRegistry.isKnownNonDvr(ch1)).toBe(true);
    expect(LiveDvrRegistry.covers(ch1, now - 60_000, now)).toBe(false);
  });

  it('expires entries after 7 days', () => {
    const ch = makeChannel('ch1');
    LiveDvrRegistry.recordWindow(ch, 1800);
    vi.advanceTimersByTime(TTL_MS - 1000);
    expect(LiveDvrRegistry.getWindowSecs(ch)).toBe(1800);
    vi.advanceTimersByTime(2000);
    expect(LiveDvrRegistry.getWindowSecs(ch)).toBeUndefined();
  });

  it('caps storage at 250 entries by evicting the oldest', () => {
    for (let i = 0; i < 255; i++) {
      LiveDvrRegistry.recordWindow(makeChannel(`ch${i}`), 1800);
      vi.advanceTimersByTime(1000);
    }
    for (let i = 0; i < 5; i++) {
      expect(LiveDvrRegistry.getWindowSecs(makeChannel(`ch${i}`))).toBeUndefined();
    }
    for (let i = 5; i < 255; i++) {
      expect(LiveDvrRegistry.getWindowSecs(makeChannel(`ch${i}`))).toBe(1800);
    }
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Record<string, unknown>;
    expect(Object.keys(stored)).toHaveLength(250);
  });

  it('lazy-loads persisted windows and ignores corrupt storage', () => {
    const ch = makeChannel('ch1');
    LiveDvrRegistry.recordWindow(ch, 2400);
    const saved = localStorage.getItem(STORAGE_KEY)!;

    LiveDvrRegistry.reset();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    localStorage.setItem(STORAGE_KEY, saved);
    expect(LiveDvrRegistry.getWindowSecs(ch)).toBe(2400);

    LiveDvrRegistry.reset();
    localStorage.setItem(STORAGE_KEY, '{broken');
    expect(LiveDvrRegistry.getWindowSecs(ch)).toBeUndefined();
  });
});
