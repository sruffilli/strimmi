/**
 * Tests for the shared LAN service HTTP routes. Each test gets its own
 * tempdir and a server bound to a random port.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import * as http from 'http';
import { isLocalHostName, startServer } from './server';

let server: http.Server;
let baseUrl: string;
let setupUrl: string;
let setupToken: string;
let pairingCode: string;
let dataDir: string;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-svc-test-'));
  const result = await startServer(0, dataDir);
  server = result.server;
  baseUrl = `http://127.0.0.1:${result.port}`;
  const info = (await (await fetch(`${baseUrl}/info`)).json()) as {
    setupUrl: string;
    pairingCode: string;
  };
  const parsedSetupUrl = new URL(info.setupUrl);
  setupUrl = baseUrl + parsedSetupUrl.pathname + parsedSetupUrl.search;
  setupToken = parsedSetupUrl.searchParams.get('token')!;
  pairingCode = info.pairingCode;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const f of fs.readdirSync(dataDir)) fs.rmSync(path.join(dataDir, f));
  const actions = (await (await fetch(`${baseUrl}/setup-actions`)).json()) as Array<{ id: number }>;
  for (const action of actions) {
    await fetch(`${baseUrl}/setup-actions/${action.id}`, { method: 'DELETE' });
  }
});

describe('GET /info', () => {
  it('returns the service ip/port and the setup page URL', async () => {
    const res = await fetch(`${baseUrl}/info`);
    expect(res.status).toBe(200);
    const info = (await res.json()) as {
      ip: string;
      port: number;
      setupUrl: string;
      manualUrl: string;
      pairingCode: string;
    };
    expect(info.ip).toBeTruthy();
    expect(info.port).toBeGreaterThan(0);
    expect(info.setupUrl).toMatch(/^http:\/\/.+:\d+\/\?token=[a-f0-9]{32}$/);
    expect(info.manualUrl).toMatch(/^http:\/\/.+:\d+$/);
    expect(info.pairingCode).toMatch(/^\d{4}$/);
  });
});

describe('GET /', () => {
  // The page's own content and strings are tested in phone-page/page.test.ts.
  it('serves the phone page HTML', async () => {
    const res = await fetch(setupUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const body = await res.text();
    expect(body).toMatch(/^<!DOCTYPE html>/);
    expect(body).toContain('id="setup-card"');
  });

  it('serves the pairing page without a setup token', async () => {
    const res = await fetch(baseUrl);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="pair-form"');
  });

  it('does not serve the retired setup and upload page routes', async () => {
    expect((await fetch(`${baseUrl}/setup`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/upload`)).status).toBe(404);
  });
});

describe('POST /pair', () => {
  function pair(code: string): Promise<Response> {
    return fetch(`${baseUrl}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  }

  it('exchanges the four-digit pairing code for the setup token', async () => {
    expect((await pair('99999')).status).toBe(401);
    const res = await pair(pairingCode);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: setupToken });
  });

  it('answers only the setup page, so no other site on the LAN can guess the code', async () => {
    const from = (origin: string) => fetch(`${baseUrl}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: origin },
      body: JSON.stringify({ code: pairingCode }),
    });
    expect((await from('http://host')).status).toBe(403);
    const res = await from(baseUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const lan = lanAddress();
    if (lan) {
      const lanBase = baseUrl.replace('127.0.0.1', lan);
      const fromLan = await fetch(`${lanBase}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', Origin: lanBase },
        body: JSON.stringify({ code: pairingCode }),
      });
      expect(fromLan.status).toBe(200);
      expect(fromLan.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('counts guesses sent together, so firing many at once gains nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-burst-test-'));
    const started = await startServer(0, dir);
    try {
      const guesses = Array.from({ length: 30 }, (_, i) => fetch(`http://127.0.0.1:${started.port}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'x' + i }),
      }).then(res => res.status));
      const statuses = await Promise.all(guesses);
      expect(statuses.filter(status => status === 401).length).toBeLessThanOrEqual(4);
      expect(statuses.filter(status => status === 429).length).toBeGreaterThanOrEqual(26);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('forgets wrong codes from a client after a quiet minute, and a clock set back never lengthens its lock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-quiet-test-'));
    const started = await startServer(0, dir);
    const guess = () => fetch(`http://127.0.0.1:${started.port}/pair`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'x' }),
    }).then(res => res.status);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      for (let i = 0; i < 4; i++) expect(await guess()).toBe(401);
      clock.mockReturnValue(now + 60_001);
      expect(await guess()).toBe(401);
      for (let i = 0; i < 3; i++) expect(await guess()).toBe(401);
      expect(await guess()).toBe(429);
      clock.mockReturnValue(now - 24 * 60 * 60_000);
      expect(await guess()).toBe(401);
    } finally {
      clock.mockRestore();
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resets failures after an expired lockout', async () => {
    const now = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        expect((await pair('99999')).status).toBe(401);
      }
      expect((await pair('99999')).status).toBe(429);
      nowSpy.mockReturnValue(now + 60_001);
      expect((await pair('99999')).status).toBe(401);
      expect((await pair(pairingCode)).status).toBe(200);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('setup state', () => {
  const state = {
    playlists: [{ id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' }],
    xtreamAccounts: [{
      id: 'x1',
      name: 'host',
      serverUrl: 'http://host',
      username: 'u1',
    }],
    uploadedPlaylists: [{ id: 'u1', uploadId: 'upload-1', enabled: false }],
    manualEpgSources: [
      { url: 'http://host/epg.xml', playlistIds: ['p1'] },
      { url: 'http://host/epg-2.xml', playlistIds: [] },
    ],
    onlineSubtitles: {
      preferredLanguage: '',
      subdlConfigured: true,
      assrtConfigured: false,
      opensubtitlesConfigured: true,
      opensubtitlesApiKeyConfigured: true,
      opensubtitlesPasswordConfigured: true,
      opensubtitlesUsername: 'u2',
    },
    ai: {
      baseUrl: 'http://host:8080/v1',
      model: 'm1',
      apiKeyConfigured: true,
      extraHeadersConfigured: false,
    },
  };

  it('accepts a loopback snapshot and returns it only with the setup token', async () => {
    const put = await fetch(`${baseUrl}/setup-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
    expect(put.status).toBe(200);
    expect((await fetch(`${baseUrl}/setup-state`)).status).toBe(403);
    const get = await fetch(`${baseUrl}/setup-state?token=${setupToken}`);
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual(state);
  });

  it('strips credential fields from snapshots', async () => {
    const put = await fetch(`${baseUrl}/setup-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...state,
        xtreamAccounts: [{ ...state.xtreamAccounts[0], password: 'p1' }],
        onlineSubtitles: {
          ...state.onlineSubtitles,
          subdlApiKey: 'k1',
          opensubtitlesPassword: 'p1',
        },
        ai: { ...state.ai, apiKey: 'k3', extraHeaders: 'api-key: k4' },
      }),
    });
    expect(put.status).toBe(200);
    const saved = await (await fetch(`${baseUrl}/setup-state?token=${setupToken}`)).json();
    expect(saved).not.toHaveProperty('xtreamAccounts.0.password');
    expect(saved).not.toHaveProperty('onlineSubtitles.subdlApiKey');
    expect(saved).not.toHaveProperty('onlineSubtitles.opensubtitlesPassword');
    expect(saved).not.toHaveProperty('ai.apiKey');
    expect(saved).not.toHaveProperty('ai.extraHeaders');
  });

  it('keeps the rest of the snapshot when the AI server URL is invalid', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const put = await fetch(`${baseUrl}/setup-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state, ai: { ...state.ai, baseUrl: '192.168.1.5:11434/v1' } }),
    });
    expect(put.status).toBe(200);
    const saved = await (await fetch(`${baseUrl}/setup-state?token=${setupToken}`)).json();
    expect(saved.playlists).toEqual(state.playlists);
    expect(saved.ai).toEqual({
      baseUrl: '', model: '', apiKeyConfigured: false, extraHeadersConfigured: false,
    });
    expect(warn).toHaveBeenCalledWith('[setup]', expect.any(String), 'event=setup.ai_state.invalid',
      'reason=Invalid_AI_server_URL');
    warn.mockRestore();
  });

  it('defaults the AI state for an app that publishes none', async () => {
    const { ai: _ai, ...older } = state;
    const put = await fetch(`${baseUrl}/setup-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(older),
    });
    expect(put.status).toBe(200);
    const saved = await (await fetch(`${baseUrl}/setup-state?token=${setupToken}`)).json();
    expect(saved.ai).toEqual({ baseUrl: '', model: '', apiKeyConfigured: false, extraHeadersConfigured: false,
    });
  });

  it('rejects duplicate program guide URLs in setup snapshots', async () => {
    const put = await fetch(`${baseUrl}/setup-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...state,
        manualEpgSources: [
          { url: 'http://host/epg.xml', playlistIds: ['p1'] },
          { url: 'http://host/epg.xml', playlistIds: ['x1'] },
        ],
      }),
    });
    expect(put.status).toBe(400);
  });
});

describe('setup actions', () => {
  async function postAction(payload: unknown, url = setupUrl): Promise<Response> {
    const token = new URL(url).search;
    return fetch(`${baseUrl}/setup-actions${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  it('queues source additions and removal for the local TV client', async () => {
    expect((await postAction({
      type: 'playlist', name: 'Alpha', url: 'http://host/a.m3u',
    })).status).toBe(201);
    expect((await postAction({
      type: 'xtream', serverUrl: 'http://host', username: 'u1', password: 'p1',
    })).status).toBe(201);
    expect((await postAction({
      type: 'manual-epg-sources',
      sources: [
        { url: 'http://host/epg.xml', playlistIds: ['p1'] },
        { url: 'http://host/epg-2.xml', playlistIds: [] },
      ],
    })).status).toBe(201);
    expect((await postAction({
      type: 'remove-source', sourceId: 'x1',
    })).status).toBe(201);
    expect((await postAction({
      type: 'set-source-enabled', sourceId: 'u1', enabled: false,
    })).status).toBe(201);
    expect((await postAction({
      type: 'online-subtitles',
      preferredLanguage: '',
      subdlApiKey: 'k1',
      opensubtitles: { apiKey: 'k2', username: 'u2', password: 'p2' },
    })).status).toBe(201);
    expect((await postAction({
      type: 'ai', baseUrl: 'http://host:8080/v1', model: 'm1', apiKey: ' k3 ',
    })).status).toBe(201);

    const actions = await (await fetch(`${baseUrl}/setup-actions`)).json();
    expect(actions).toEqual([
      { id: expect.any(Number), type: 'playlist', name: 'Alpha', url: 'http://host/a.m3u' },
      {
        id: expect.any(Number),
        type: 'xtream',
        serverUrl: 'http://host',
        username: 'u1',
        password: 'p1',
      },
      {
        id: expect.any(Number),
        type: 'manual-epg-sources',
        sources: [
          { url: 'http://host/epg.xml', playlistIds: ['p1'] },
          { url: 'http://host/epg-2.xml', playlistIds: [] },
        ],
      },
      { id: expect.any(Number), type: 'remove-source', sourceId: 'x1' },
      {
        id: expect.any(Number),
        type: 'set-source-enabled',
        sourceId: 'u1',
        enabled: false,
      },
      {
        id: expect.any(Number),
        type: 'online-subtitles',
        preferredLanguage: '',
        subdlApiKey: 'k1',
        opensubtitles: { apiKey: 'k2', username: 'u2', password: 'p2' },
      },
      {
        id: expect.any(Number),
        type: 'ai',
        baseUrl: 'http://host:8080/v1',
        model: 'm1',
        apiKey: 'k3',
      },
    ]);
  });

  it('rejects setup mutations without the QR token', async () => {
    const res = await fetch(`${baseUrl}/setup-actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'manual-epg-sources',
        sources: [{ url: 'http://host/epg.xml', playlistIds: [] }],
      }),
    });
    expect(res.status).toBe(403);
    expect(await (await fetch(`${baseUrl}/setup-actions`)).json()).toEqual([]);
  });

  it('validates setup action fields and URL protocols', async () => {
    expect((await postAction({
      type: 'xtream', serverUrl: 'file:///tmp/a', username: 'u1', password: 'p1',
    })).status).toBe(400);
    expect((await postAction({
      type: 'playlist', name: 'Alpha', url: '',
    })).status).toBe(400);
    expect((await postAction({
      type: 'online-subtitles',
      preferredLanguage: 'invalid',
    })).status).toBe(400);
    expect((await postAction({
      type: 'online-subtitles',
      preferredLanguage: '',
      opensubtitles: {},
    })).status).toBe(400);
    expect((await postAction({
      type: 'set-source-enabled',
      sourceId: 'u1',
      enabled: 'false',
    })).status).toBe(400);
    expect((await postAction({
      type: 'ai', baseUrl: '', model: 'm'.repeat(201),
    })).status).toBe(400);
    expect((await postAction({
      type: 'ai', baseUrl: 'file:///tmp/a', model: 'm1',
    })).status).toBe(400);
  });

  it('completes a scheme-less AI server address like the TV does', async () => {
    expect((await postAction({
      type: 'ai', baseUrl: 'localhost:11434/v1', model: 'm1',
    })).status).toBe(201);
    const actions = await (await fetch(`${baseUrl}/setup-actions`)).json();
    expect(actions[actions.length - 1]).toMatchObject({ type: 'ai', baseUrl: 'http://localhost:11434/v1' });
    expect((await postAction({
      type: 'manual-epg-sources',
      sources: [
        { url: 'http://host/epg.xml', playlistIds: ['p1'] },
        { url: 'http://host/epg.xml', playlistIds: ['x1'] },
      ],
    })).status).toBe(400);
  });

  it('acknowledges and removes a consumed action', async () => {
    const created = await postAction({
      type: 'manual-epg-sources',
      sources: [{ url: 'http://host/epg.xml', playlistIds: [] }],
    });
    const { id } = (await created.json()) as { id: number };
    const token = new URL(setupUrl).search;
    expect(await (await fetch(`${baseUrl}/setup-actions/${id}${token}`)).json())
      .toEqual({ id, pending: true });
    const removed = await fetch(`${baseUrl}/setup-actions/${id}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(await (await fetch(`${baseUrl}/setup-actions/${id}${token}`)).json())
      .toEqual({ id, pending: false });
    expect(await (await fetch(`${baseUrl}/setup-actions`)).json()).toEqual([]);
  });
});

// The test machine's own LAN address: a request to it arrives from it, not loopback.
function lanAddress(): string | null {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return null;
}

describe('Host check', () => {
  it('accepts the TV by address or local name and refuses a public name pointed at it', () => {
    for (const host of ['192.0.2.10:16888', 'localhost:16888', 'tv:16888', 'tv.local', 'tv.lan:16888',
      'tv.home.arpa', 'tv.internal', 'TV.LOCAL.', 'tv.localdomain']) {
      expect(isLocalHostName(host), host).toBe(true);
    }
    for (const host of ['example.com:16888', 'tv.example.net', '.local', 'a b', 'tv.local.example.com']) {
      expect(isLocalHostName(host), host).toBe(false);
    }
  });

  it('refuses a request whose Host is a public name', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: Number(new URL(baseUrl).port), path: '/', headers: { Host: 'example.com' },
      }, (res) => { res.resume(); resolve(res.statusCode || 0); });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });
});

describe('POST /pair/reset', () => {
  it('replaces the token and pairing code for loopback callers only', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-reset-test-'));
    const started = await startServer(0, dir);
    const base = `http://127.0.0.1:${started.port}`;
    const info = async () => (await (await fetch(`${base}/info`)).json()) as { setupUrl: string };
    const tokenOf = (url: string) => new URL(url).searchParams.get('token')!;
    try {
      const before = tokenOf((await info()).setupUrl);
      const lan = lanAddress();
      if (lan) {
        const res = await fetch(`http://${lan}:${started.port}/pair/reset`, { method: 'POST' });
        expect(res.status).toBe(403);
        expect(tokenOf((await info()).setupUrl)).toBe(before);
      }

      expect((await fetch(`${base}/pair/reset`, { method: 'POST' })).status).toBe(200);
      const after = tokenOf((await info()).setupUrl);
      expect(after).not.toBe(before);
      expect((await fetch(`${base}/setup-state?token=${before}`)).status).toBe(403);
      expect((await fetch(`${base}/setup-state?token=${after}`)).status).toBe(200);
      expect(fs.readFileSync(path.join(dir, '.setup-token'), 'utf-8')).toBe(after);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('unknown routes', () => {
  it('returns 404 with a hint for any unknown path', async () => {
    const res = await fetch(`${baseUrl}/no-such-path`);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('Not found');
  });

  it('does not serve the retired upload or companion routes', async () => {
    expect((await fetch(`${baseUrl}/uploads`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/companion/state?token=${setupToken}`)).status).toBe(404);
  });
});

describe('startServer onChange callback (Luna push fan-out source)', () => {
  // The webOS entry (index.ts) passes a callback into startServer that
  // broadcasts to all Luna `serviceEvents` subscribers.
  it('fires a setup change after an authenticated source submission', async () => {
    const onChange = vi.fn();
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-svc-cb-'));
    const { server: s } = await startServer(0, localDir, onChange);
    const port = (s.address() as { port: number }).port;
    const localBase = `http://127.0.0.1:${port}`;
    try {
      const info = (await (await fetch(`${localBase}/info`)).json()) as { setupUrl: string };
      const token = new URL(info.setupUrl).search;
      const res = await fetch(`${localBase}/setup-actions${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'manual-epg-sources',
          sources: [{ url: 'http://host/epg.xml', playlistIds: [] }],
        }),
      });
      expect(res.status).toBe(201);
      expect(onChange).toHaveBeenCalledWith('setup-changed');
    } finally {
      await new Promise<void>((resolve) => s.close(() => resolve()));
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });

  it('works without an onChange callback and survives a throwing callback', async () => {
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-svc-cb-'));
    const { server: s1 } = await startServer(0, localDir);
    const p1 = (s1.address() as { port: number }).port;
    try {
      const info = (await (await fetch(`http://127.0.0.1:${p1}/info`)).json()) as { setupUrl: string };
      const token = new URL(info.setupUrl).search;
      const res = await fetch(`http://127.0.0.1:${p1}/setup-actions${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'playlist', name: 'A', url: 'http://host/a.m3u' }),
      });
      expect(res.status).toBe(201);
    } finally {
      await new Promise<void>((resolve) => s1.close(() => resolve()));
    }

    const onChange = vi.fn(() => { throw new Error('boom'); });
    const { server: s2 } = await startServer(0, localDir, onChange);
    const p2 = (s2.address() as { port: number }).port;
    try {
      const info = (await (await fetch(`http://127.0.0.1:${p2}/info`)).json()) as { setupUrl: string };
      const token = new URL(info.setupUrl).search;
      const res = await fetch(`http://127.0.0.1:${p2}/setup-actions${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'playlist', name: 'B', url: 'http://host/b.m3u' }),
      });
      expect(res.status).toBe(201);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve) => s2.close(() => resolve()));
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });
});

describe('closing the server', () => {
  it('ends a kept-alive connection, so nothing reaches it after stop', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-close-'));
    const { server: closing, port } = await startServer(0, dir);
    const socket = net.connect(port, '127.0.0.1');
    await new Promise<void>(resolve => socket.once('connect', () => resolve()));
    // Drain the response so Node delivers the server's FIN once close() destroys the socket.
    const gotResponse = new Promise<void>(resolve => socket.once('data', () => resolve()));
    socket.resume();
    socket.write('GET /info HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n');
    await gotResponse;
    const ended = new Promise<boolean>((resolve) => {
      socket.once('close', () => resolve(true));
      setTimeout(() => resolve(false), 500);
    });
    closing.close();
    expect(await ended).toBe(true);
    socket.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
