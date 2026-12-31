import type { ManualEpgSource, SetupAction, SetupActionPayload } from '../shared/setup';
import {
  booleanValue,
  httpUrl,
  objectValue,
  stringValue,
} from './validation';

export type { SetupAction, SetupActionPayload } from '../shared/setup';

function parseManualEpgSources(value: unknown): ManualEpgSource[] {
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

export function parseSetupAction(value: unknown): SetupActionPayload {
  const input = objectValue(value);
  if (input.type === 'playlist') {
    return {
      type: 'playlist',
      name: stringValue(input.name, 'playlist name', 120, false),
      url: httpUrl(input.url, 'playlist URL'),
    };
  }
  if (input.type === 'manual-epg-sources') {
    return {
      type: 'manual-epg-sources',
      sources: parseManualEpgSources(input.sources),
    };
  }
  if (input.type === 'remove-source') {
    return {
      type: 'remove-source',
      sourceId: stringValue(input.sourceId, 'source id', 120),
    };
  }
  if (input.type === 'set-source-enabled') {
    return {
      type: 'set-source-enabled',
      sourceId: stringValue(input.sourceId, 'source id', 120),
      enabled: booleanValue(input.enabled, 'source enabled state'),
    };
  }
  throw new Error('Invalid setup action type');
}

export class SetupActionStore {
  private actions: SetupAction[] = [];
  private nextId = 1;

  add(payload: SetupActionPayload): SetupAction {
    if (this.actions.length >= 100) throw new Error('Too many pending setup actions');
    const action = { ...payload, id: this.nextId++ } as SetupAction;
    this.actions.push(action);
    return action;
  }

  list(): SetupAction[] {
    return this.actions.map(action => ({ ...action }));
  }

  remove(id: number): boolean {
    let index = -1;
    for (let i = 0; i < this.actions.length; i++) {
      if (this.actions[i].id === id) {
        index = i;
        break;
      }
    }
    if (index < 0) return false;
    this.actions.splice(index, 1);
    return true;
  }
}
