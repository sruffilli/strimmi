import { CONFIG } from '../config';
import type { Channel } from '../types';
import { channelKey } from '../utils/channel-identity';

const STORAGE_KEY = `${CONFIG.STORAGE_PREFIX}live_dvr_windows`;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FRESH_MS = 10 * 60 * 1000;
const CHANGE_EPSILON_SECS = 30;
const MAX_ENTRIES = 250;
const COVER_SAFETY_SECS = 15;

interface DvrWindowEntry {
  length: number;
  at: number;
}

class LiveDvrRegistryImpl {
  private entries: Record<string, DvrWindowEntry> = Object.create(null);
  private loaded = false;
  private rev = 0;
  private listeners = new Set<() => void>();

  get revision(): number {
    return this.rev;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  recordWindow(channel: Channel, lengthSecs: number): void {
    if (!Number.isFinite(lengthSecs) || lengthSecs < CONFIG.PLAYER.DVR_MIN_WINDOW) return;
    this.record(channel, lengthSecs);
  }

  recordNoDvr(channel: Channel): void {
    this.record(channel, 0);
  }

  getWindowSecs(channel: Channel): number | undefined {
    this.ensureLoaded();
    const key = channelKey(channel);
    const entry = this.entries[key];
    if (!entry) return undefined;
    if (Date.now() - entry.at > TTL_MS) {
      delete this.entries[key];
      return undefined;
    }
    return entry.length;
  }

  isKnownNonDvr(channel: Channel): boolean {
    return this.getWindowSecs(channel) === 0;
  }

  covers(channel: Channel, startMs: number, now = Date.now()): boolean {
    const winSecs = this.getWindowSecs(channel);
    return winSecs !== undefined
      && winSecs > 0
      && startMs <= now
      && (now - startMs) / 1000 < winSecs - CONFIG.PLAYER.DVR_OLDEST_PAD - COVER_SAFETY_SECS;
  }

  reset(): void {
    this.entries = Object.create(null);
    this.loaded = false;
    this.rev += 1;
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage may be unavailable in restricted contexts or tests.
    }
  }

  private record(channel: Channel, lengthSecs: number): void {
    this.ensureLoaded();
    const now = Date.now();
    const key = channelKey(channel);
    const prev = this.entries[key];
    if (prev && now >= prev.at && now - prev.at < FRESH_MS) {
      if (lengthSecs === 0 && prev.length === 0) return;
      if (lengthSecs > 0 && prev.length > 0 && Math.abs(prev.length - lengthSecs) <= CHANGE_EPSILON_SECS) return;
    }
    this.entries[key] = { length: lengthSecs, at: now };
    this.prune(now);
    this.rev += 1;
    this.save();
    this.notify();
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const loaded: Record<string, DvrWindowEntry> = Object.create(null);
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            const record = parsed as Record<string, unknown>;
            const keys = Object.keys(record);
            for (let i = 0; i < keys.length; i++) {
              const key = keys[i];
              const value = record[key];
              if (!value || typeof value !== 'object') continue;
              const { length, at } = value as { length?: unknown; at?: unknown };
              if (typeof length !== 'number' || !Number.isFinite(length)) continue;
              if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) continue;
              if (length !== 0 && length < CONFIG.PLAYER.DVR_MIN_WINDOW) continue;
              loaded[key] = { length, at };
            }
          }
        }
      }
    } catch {
      // Ignore corrupt or inaccessible localStorage payloads.
    }
    this.entries = loaded;
    this.prune(Date.now());
  }

  private prune(now: number): void {
    const keys = Object.keys(this.entries);
    const alive: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (now - this.entries[key].at > TTL_MS) {
        delete this.entries[key];
      } else {
        alive.push(key);
      }
    }
    if (alive.length <= MAX_ENTRIES) return;
    alive.sort((a, b) => this.entries[a].at - this.entries[b].at);
    const removeCount = alive.length - MAX_ENTRIES;
    for (let i = 0; i < removeCount; i++) {
      delete this.entries[alive[i]];
    }
  }

  private save(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.entries));
      }
    } catch {
      // Ignore quota or storage access errors; in-memory state still works.
    }
  }

  private notify(): void {
    const snapshot: Array<() => void> = [];
    this.listeners.forEach(fn => snapshot.push(fn));
    for (let i = 0; i < snapshot.length; i++) {
      snapshot[i]();
    }
  }
}

export const LiveDvrRegistry = new LiveDvrRegistryImpl();
