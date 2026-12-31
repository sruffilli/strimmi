import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PlaylistEntry } from '../types';

const { storageMock, fetchWithTimeoutMock } = vi.hoisted(() => ({
  storageMock: {
    playlists: [] as Array<Omit<PlaylistEntry, 'id'> & { id?: string }>,
    manualEpgSources: [] as Array<{ url: string; playlistIds: string[] }>,
    getPlaylists: vi.fn(),
    setPlaylists: vi.fn(),
    getManualEpgSources: vi.fn(),
    setManualEpgSources: vi.fn(),
  },
  fetchWithTimeoutMock: vi.fn(),
}));
storageMock.getPlaylists.mockImplementation(() => storageMock.playlists);
storageMock.setPlaylists.mockImplementation((next: typeof storageMock.playlists) => {
  storageMock.playlists = next;
  return true;
});
storageMock.getManualEpgSources.mockImplementation(() => storageMock.manualEpgSources);
storageMock.setManualEpgSources.mockImplementation(
  (sources: typeof storageMock.manualEpgSources) => {
    storageMock.manualEpgSources = sources;
    return true;
  },
);

vi.mock('../services/storage-service', () => ({ StorageService: storageMock }));
vi.mock('../utils/fetch-helper', () => ({ fetchWithTimeout: fetchWithTimeoutMock }));
const guardedSourceIds = vi.hoisted(() => new Set<string>());
vi.mock('../services/parental-control', () => ({
  ParentalControlService: {
    guardsSourceRemoval: (id: string) => guardedSourceIds.has(id),
  },
}));

import { setServicePort } from './service-http';
import { SetupClient } from './setup-client';

function jsonResponse(data: unknown, status = 200): { ok: boolean; status: number; json: () => Promise<unknown> } {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

beforeEach(() => {
  storageMock.playlists = [];
  storageMock.manualEpgSources = [];
  storageMock.getPlaylists.mockClear();
  storageMock.setPlaylists.mockClear();
  storageMock.getManualEpgSources.mockClear();
  storageMock.setManualEpgSources.mockClear();
  guardedSourceIds.clear();
  fetchWithTimeoutMock.mockReset();
  setServicePort(8890);
});

describe('LAN clients when the service port is not yet known', () => {
  beforeEach(() => setServicePort(null));

  it('getInfo no-ops to null without calling fetch', async () => {
    expect(await SetupClient.getInfo()).toBeNull();
    expect(fetchWithTimeoutMock).not.toHaveBeenCalled();
  });
});

describe('SetupClient.applyPendingActions', () => {
  it('publishes only M3U playlists and manual EPG sources', async () => {
    storageMock.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u', source: 'url' },
      {
        id: 'x1',
        name: 'host',
        url: 'http://host',
        source: 'xtream',
        xtream: { username: 'u1', password: 'secret', liveOutput: 'ts' },
      },
      {
        id: 'u1',
        name: 'Uploaded',
        url: 'http://host/uploads/u1.m3u',
        source: 'upload',
      },
    ];
    storageMock.manualEpgSources = [
      { url: 'http://host/epg.xml', playlistIds: ['p1'] },
      { url: 'http://host/epg-2.xml', playlistIds: [] },
    ];
    fetchWithTimeoutMock.mockResolvedValueOnce(jsonResponse({ updated: true }));

    await expect(SetupClient.publishState()).resolves.toBe(true);

    const request = fetchWithTimeoutMock.mock.calls[0];
    expect(request[0]).toBe('http://127.0.0.1:8890/setup-state');
    expect(JSON.parse(String(request[1].body))).toEqual({
      playlists: [{ id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' }],
      manualEpgSources: [
        { url: 'http://host/epg.xml', playlistIds: ['p1'] },
        { url: 'http://host/epg-2.xml', playlistIds: [] },
      ],
    });
  });

  it('applies playlist, manual EPG, enable/disable, and remove actions', async () => {
    storageMock.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u', source: 'url' },
    ];
    fetchWithTimeoutMock
      .mockResolvedValueOnce(jsonResponse([
        { id: 1, type: 'playlist', name: 'Beta', url: 'http://host/b.m3u' },
        { id: 2, type: 'set-source-enabled', sourceId: 'p1', enabled: false },
        { id: 3, type: 'manual-epg-sources', sources: [{ url: 'http://host/epg.xml', playlistIds: ['p1'] }] },
      ]))
      .mockResolvedValue(jsonResponse({ updated: true }));

    await expect(SetupClient.applyPendingActions()).resolves.toBe(true);
    expect(storageMock.playlists).toEqual([
      { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u', source: 'url', enabled: false },
      { id: expect.any(String), name: 'Beta', url: 'http://host/b.m3u', source: 'url' },
    ]);
    expect(storageMock.manualEpgSources).toEqual([{ url: 'http://host/epg.xml', playlistIds: ['p1'] }]);
    for (const id of [1, 2, 3]) {
      expect(fetchWithTimeoutMock).toHaveBeenCalledWith(
        `http://127.0.0.1:8890/setup-actions/${id}`,
        { method: 'DELETE' },
        4000,
      );
    }
  });

  it('refuses to remove or disable a parental-locked source', async () => {
    storageMock.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u', source: 'url' },
    ];
    guardedSourceIds.add('p1');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchWithTimeoutMock
      .mockResolvedValueOnce(jsonResponse([
        { id: 4, type: 'remove-source', sourceId: 'p1' },
        { id: 5, type: 'set-source-enabled', sourceId: 'p1', enabled: false },
      ]))
      .mockResolvedValue(jsonResponse({ updated: true }));

    await expect(SetupClient.applyPendingActions()).resolves.toBe(false);
    expect(storageMock.playlists).toHaveLength(1);
    expect(storageMock.playlists[0].enabled).toBeUndefined();
    warn.mockRestore();
  });

  it('acknowledges only actions whose storage write succeeded', async () => {
    storageMock.setPlaylists.mockReturnValueOnce(false);
    fetchWithTimeoutMock
      .mockResolvedValueOnce(jsonResponse([
        { id: 6, type: 'playlist', name: 'Alpha', url: 'http://host/a.m3u' },
        { id: 7, type: 'manual-epg-sources', sources: [{ url: 'http://host/epg.xml', playlistIds: [] }] },
      ]))
      .mockResolvedValue(jsonResponse({ updated: true }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(SetupClient.applyPendingActions()).resolves.toBe(true);
    expect(fetchWithTimeoutMock).not.toHaveBeenCalledWith(
      'http://127.0.0.1:8890/setup-actions/6',
      { method: 'DELETE' },
      4000,
    );
    expect(fetchWithTimeoutMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8890/setup-actions/7',
      { method: 'DELETE' },
      4000,
    );
    err.mockRestore();
  });

  it('ignores unsupported legacy action types without modifying storage', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchWithTimeoutMock.mockResolvedValueOnce(jsonResponse([
      { id: 8, type: 'xtream', serverUrl: 'http://host', username: 'u', password: 'p' },
      { id: 9, type: 'online-subtitles', preferredLanguage: '' },
      { id: 10, type: 'ai', baseUrl: 'http://host/v1', model: 'm1' },
    ]));

    await expect(SetupClient.applyPendingActions()).resolves.toBe(false);
    expect(storageMock.setPlaylists).not.toHaveBeenCalled();
    expect(storageMock.setManualEpgSources).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
