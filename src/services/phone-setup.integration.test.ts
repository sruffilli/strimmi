// @vitest-environment jsdom

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { startServer } from '../../bundled-service/src/lan/server';
import { StorageService } from './storage-service';
import { setServicePort } from './service-http';
import { SetupClient } from './setup-client';

let server: http.Server;
let baseUrl: string;
let setupToken: string;
let dataDir: string;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-setup-test-'));
  const result = await startServer(0, dataDir);
  server = result.server;
  baseUrl = `http://127.0.0.1:${result.port}`;
  setServicePort(result.port);
  const info = (await (await fetch(`${baseUrl}/info`)).json()) as { setupUrl: string };
  setupToken = new URL(info.setupUrl).search;
});

afterAll(async () => {
  setServicePort(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  localStorage.clear();
  const actions = (await (await fetch(`${baseUrl}/setup-actions`)).json()) as Array<{ id: number }>;
  for (const action of actions) {
    await fetch(`${baseUrl}/setup-actions/${action.id}`, { method: 'DELETE' });
  }
});

async function submit(payload: unknown): Promise<void> {
  const response = await fetch(`${baseUrl}/setup-actions${setupToken}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  expect(response.status).toBe(201);
}

describe('phone setup synchronization', () => {
  it('applies phone playlist and manual EPG actions to TV storage and acknowledges them', async () => {
    await submit({ type: 'playlist', name: 'Alpha', url: 'http://host/a.m3u' });
    await submit({
      type: 'manual-epg-sources',
      sources: [
        { url: 'http://host/epg.xml', playlistIds: [] },
        { url: 'http://host/epg-2.xml', playlistIds: [] },
      ],
    });

    await expect(SetupClient.applyPendingActions()).resolves.toBe(true);

    expect(StorageService.getPlaylists()).toEqual([
      {
        id: expect.any(String),
        name: 'Alpha',
        url: 'http://host/a.m3u',
        source: 'url',
      },
    ]);
    expect(StorageService.getManualEpgSources()).toEqual([
      { url: 'http://host/epg.xml', playlistIds: [] },
      { url: 'http://host/epg-2.xml', playlistIds: [] },
    ]);
    expect(await (await fetch(`${baseUrl}/setup-actions`)).json()).toEqual([]);

    const state = await (await fetch(`${baseUrl}/setup-state${setupToken}`)).json();
    expect(state).toEqual({
      playlists: [{
        id: expect.any(String),
        name: 'Alpha',
        url: 'http://host/a.m3u',
      }],
      manualEpgSources: [
        { url: 'http://host/epg.xml', playlistIds: [] },
        { url: 'http://host/epg-2.xml', playlistIds: [] },
      ],
    });

    const playlistId = StorageService.getPlaylists()[0].id;
    await submit({ type: 'remove-source', sourceId: playlistId });
    await expect(SetupClient.applyPendingActions()).resolves.toBe(true);
    expect(StorageService.getPlaylists()).toEqual([]);
    expect(await (await fetch(`${baseUrl}/setup-state${setupToken}`)).json())
      .toMatchObject({ playlists: [] });
  });
});
