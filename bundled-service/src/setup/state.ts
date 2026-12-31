import type { ManualEpgSource, SetupState } from '../shared/setup';
import {
  booleanValue,
  httpUrl,
  objectValue,
  stringValue,
} from './validation';

export type { ManualEpgSource, SetupState } from '../shared/setup';

function enabledState(value: unknown): { enabled?: false } {
  if (value === undefined) return {};
  return booleanValue(value, 'source enabled state') ? {} : { enabled: false };
}

function manualEpgSources(value: unknown): ManualEpgSource[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error('Invalid program guide sources');
  }
  const seen: Record<string, boolean> = {};
  return value.map(source => {
    const item = objectValue(source);
    if (!Array.isArray(item.playlistIds) || item.playlistIds.length > 100) {
      throw new Error('Invalid program guide playlist scope');
    }
    const url = httpUrl(item.url, 'program guide URL');
    const playlistIds = item.playlistIds.map(id =>
      stringValue(id, 'playlist id', 120));
    if (seen[url]) throw new Error('Duplicate program guide source URL');
    seen[url] = true;
    return { url, playlistIds };
  });
}

export function parseSetupState(value: unknown): SetupState {
  const input = objectValue(value);
  if (!Array.isArray(input.playlists) || input.playlists.length > 100) {
    throw new Error('Invalid setup state');
  }
  const playlists = input.playlists.map(value => {
    const item = objectValue(value);
    return {
      id: stringValue(item.id, 'playlist id', 120),
      name: stringValue(item.name, 'playlist name', 120),
      url: httpUrl(item.url, 'playlist URL'),
      ...enabledState(item.enabled),
    };
  });
  return {
    playlists,
    manualEpgSources: manualEpgSources(input.manualEpgSources),
  };
}

export class SetupStateStore {
  private state: SetupState = {
    playlists: [],
    manualEpgSources: [],
  };

  set(state: SetupState): void {
    this.state = {
      playlists: state.playlists.map(item => ({ ...item })),
      manualEpgSources: state.manualEpgSources.map(item => ({
        url: item.url,
        playlistIds: item.playlistIds.slice(),
      })),
    };
  }

  get(): SetupState {
    return {
      playlists: this.state.playlists.map(item => ({ ...item })),
      manualEpgSources: this.state.manualEpgSources.map(item => ({
        url: item.url,
        playlistIds: item.playlistIds.slice(),
      })),
    };
  }
}
