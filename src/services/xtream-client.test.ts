import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { fetchTextMock } = vi.hoisted(() => ({ fetchTextMock: vi.fn() }));
vi.mock('../utils/fetch-helper', async (importOriginal) => ({
  ...await importOriginal<typeof import('../utils/fetch-helper')>(),
  fetchLimitedText: fetchTextMock,
}));

const { runWorkerTaskMock, retained } = vi.hoisted(() => ({ runWorkerTaskMock: vi.fn(), retained: { count: 0 } }));
vi.mock('../workers/app-worker-client', () => ({
  appWorkerGeneration: () => 1,
  runAppWorkerTask: runWorkerTaskMock,
  retainAppWorker: () => {
    retained.count++;
    let held = true;
    return () => {
      if (held) retained.count--;
      held = false;
    };
  },
}));

import { CONFIG } from '../config';
import { cancelLiveStreamsCatalog, createXtreamClient, loadLiveStreamsCatalog } from './xtream-client';
import { legacyListings } from '../test/xtream/epg';

const creds = { baseUrl: 'http://host:8080', username: 'u1', password: 'p1' };

beforeEach(() => vi.clearAllMocks());

describe('XtreamClient.getAccountInfo', () => {
  it('queries the base player_api.php endpoint (no action)', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({ user_info: { auth: 1 } }));
    await createXtreamClient(creds).getAccountInfo();
    expect(fetchTextMock).toHaveBeenCalledWith(
      'http://host:8080/player_api.php?username=u1&password=p1',
      expect.any(Number),
      expect.any(Number),
      undefined,
    );
  });

  it('parses an active account', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      user_info: {
        auth: 1,
        status: 'Active',
        exp_date: '1700000000',
        max_connections: '2',
        active_cons: '1',
      },
    }));
    expect(await createXtreamClient(creds).getAccountInfo()).toEqual({
      auth: true,
      status: 'Active',
      expiresAt: 1700000000,
      maxConnections: 2,
      activeConnections: 1,
      allowedOutputFormats: [],
    });
  });

  // Mirrors the authentic XUI.one player_api.php payload: a fat object with a
  // string/int type mix (auth + active_cons are ints; exp_date/max_connections
  // are strings) and many sibling fields we must ignore. Identifiers stay
  // synthetic per the repo convention.
  it('parses an authentic full payload (int active_cons, extra fields ignored)', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      user_info: {
        username: 'u1', password: 'p1', message: 'Welcome',
        auth: 1, status: 'Active', exp_date: '1700000000', is_trial: '0',
        active_cons: 0, created_at: '1690000000', max_connections: '5',
        allowed_output_formats: ['ts', 'm3u8', 'rtmp'],
      },
      server_info: { url: 'host', port: '8080', timezone: 'UTC' },
    }));
    expect(await createXtreamClient(creds).getAccountInfo()).toEqual({
      auth: true,
      status: 'Active',
      expiresAt: 1700000000,
      maxConnections: 5,
      activeConnections: 0,
      allowedOutputFormats: ['ts', 'm3u8', 'rtmp'],
    });
  });

  it('filters invalid output format entries', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      user_info: { auth: 1, allowed_output_formats: ['ts', 1, null, 'm3u8'] },
    }));
    expect((await createXtreamClient(creds).getAccountInfo())?.allowedOutputFormats)
      .toEqual(['ts', 'm3u8']);
  });

  it('normalizes panel formats, boolean strings and millisecond expiry without guessing auth', async () => {
    const client = createXtreamClient(creds);
    fetchTextMock.mockResolvedValue(JSON.stringify({ user_info: {
      auth: ' TRUE ', exp_date: '1700000000123', allowed_output_formats: ' TS, M3U8, ,ts ',
    } }));
    expect(await client.getAccountInfo()).toMatchObject({
      auth: true, expiresAt: 1700000000, allowedOutputFormats: ['ts', 'm3u8'],
    });
    fetchTextMock.mockResolvedValue(JSON.stringify({ user_info: { status: 'Active', exp_date: -1 } }));
    expect(await client.getAccountInfo()).toMatchObject({ auth: false, expiresAt: null });
  });

  it('reports auth:0 as a failed login (not null)', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({ user_info: { auth: 0 } }));
    const info = await createXtreamClient(creds).getAccountInfo();
    expect(info).not.toBeNull();
    expect(info!.auth).toBe(false);
  });

  it('treats a null exp_date as unlimited', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      user_info: { auth: 1, status: 'Active', exp_date: null, max_connections: '1', active_cons: '0' },
    }));
    const info = await createXtreamClient(creds).getAccountInfo();
    expect(info!.expiresAt).toBeNull();
  });

  it('returns null on malformed JSON', async () => {
    fetchTextMock.mockResolvedValue('<html>not json</html>');
    expect(await createXtreamClient(creds).getAccountInfo()).toBeNull();
  });

  it('returns null when user_info is missing', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({ server_info: {} }));
    expect(await createXtreamClient(creds).getAccountInfo()).toBeNull();
  });

  it('returns null on a network error', async () => {
    fetchTextMock.mockRejectedValue(new Error('timeout'));
    expect(await createXtreamClient(creds).getAccountInfo()).toBeNull();
  });
});

describe('XtreamClient live archive metadata', () => {
  it('lists live categories', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify([
      { category_id: 1, category_name: 'Alpha', parent_id: 0 },
      { category_name: 'missing id' },
    ]));
    expect(await createXtreamClient(creds).getLiveCategories()).toEqual([
      { id: '1', name: 'Alpha', parentId: '0' },
    ]);
    expect(fetchTextMock).toHaveBeenCalledWith(
      expect.stringContaining('action=get_live_categories'),
      expect.any(Number),
      expect.any(Number),
      undefined,
    );
  });

  it('normalizes archive flags and retention days', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify([
      {
        stream_id: 10,
        name: 'Alpha',
        stream_icon: 'http://host/a.png',
        epg_channel_id: 'epg-1',
        category_id: 2,
        direct_source: 'http://host/direct/10',
        tv_archive: 1,
        tv_archive_duration: '7',
      },
      { stream_id: '11', tv_archive: '0', tv_archive_duration: 0 },
      { tv_archive: 1, tv_archive_duration: 3 },
    ]));
    expect(await createXtreamClient(creds).getLiveStreams()).toEqual([
      {
        streamId: '10',
        name: 'Alpha',
        icon: 'http://host/a.png',
        epgChannelId: 'epg-1',
        categoryId: '2',
        categoryIds: ['2'],
        directSource: 'http://host/direct/10',
        archive: true,
        archiveDurationDays: 7,
      },
      {
        streamId: '11',
        name: '',
        icon: '',
        epgChannelId: '',
        categoryId: '',
        categoryIds: [],
        directSource: '',
        archive: false,
        archiveDurationDays: 0,
      },
    ]);
    expect(fetchTextMock).toHaveBeenCalledWith(
      expect.stringContaining('action=get_live_streams'),
      expect.any(Number),
      expect.any(Number),
      undefined,
    );
  });

  it('merges category_ids with category_id for multi-category streams', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify([
      { stream_id: 1, category_id: '3', category_ids: [3, 4, '', 4] },
      { stream_id: 2, category_ids: [5] },
      { stream_id: 3, category_id: '6', category_ids: 'bad' },
    ]));
    const streams = await createXtreamClient(creds).getLiveStreams();
    expect(streams.map(stream => stream.categoryIds)).toEqual([['3', '4'], ['5'], ['6']]);
  });

  it('reads the provider timezone and derives its fixed-offset fallback', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      server_info: {
        timezone: 'Etc/GMT-2',
        timestamp_now: 1784665800,
        time_now: '2026-07-21 22:30:00',
      },
    }));
    expect(await createXtreamClient(creds).getServerClock()).toEqual({
      timeZone: 'Etc/GMT-2',
      offsetMinutes: 120,
    });
  });

  it('returns safe empty values when archive endpoints fail', async () => {
    fetchTextMock.mockResolvedValue('<html>nope</html>');
    expect(await createXtreamClient(creds).getLiveStreams()).toEqual([]);
    expect(await createXtreamClient(creds).getServerClock()).toBeNull();
  });

  it('distinguishes an empty Live catalog from an unavailable endpoint', async () => {
    fetchTextMock.mockResolvedValueOnce('[]');
    expect(await createXtreamClient(creds).getLiveStreamsResult()).toEqual({
      available: true,
      streams: [],
    });

    fetchTextMock.mockResolvedValueOnce('<html>nope</html>');
    expect(await createXtreamClient(creds).getLiveStreamsResult()).toEqual({
      available: false,
      streams: [],
    });
  });
});

describe('Xtream Live catalog in the app worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('parses the catalog off the UI thread when a worker is available', async () => {
    vi.stubGlobal('Worker', class {});
    runWorkerTaskMock.mockResolvedValueOnce({ available: true, streams: [] });
    expect(await createXtreamClient(creds).getLiveStreamsResult()).toEqual({
      available: true,
      streams: [],
    });
    expect(runWorkerTaskMock).toHaveBeenCalledWith('xtream.live-streams', expect.objectContaining({
      url: expect.stringContaining('action=get_live_streams'),
    }));
    expect(fetchTextMock).not.toHaveBeenCalled();
  });

  it('falls back to this thread when the worker fails', async () => {
    vi.stubGlobal('Worker', class {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    runWorkerTaskMock.mockRejectedValueOnce(new Error('worker crashed'));
    fetchTextMock.mockResolvedValueOnce('[{"stream_id":1,"name":"ch1"}]');
    const result = await createXtreamClient(creds).getLiveStreamsResult();
    expect(result.available).toBe(true);
    expect(result.streams).toHaveLength(1);
    expect(fetchTextMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[Xtream]',
      'Xtream live catalog worker failed',
      'event=xtream.live_catalog.worker_failed',
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it('keeps a request failure the worker reports without refetching', async () => {
    vi.stubGlobal('Worker', class {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    runWorkerTaskMock.mockResolvedValueOnce({ available: false, streams: [], failure: 'invalid_json' });
    expect(await createXtreamClient(creds).getLiveStreamsResult())
      .toEqual({ available: false, streams: [] });
    expect(fetchTextMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // Regression: an account switch waited out the old account's whole catalog.
  it('stops the worker download when the caller cancels', async () => {
    vi.stubGlobal('Worker', class {});
    runWorkerTaskMock
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => Promise.resolve());
    const abort = new AbortController();
    const result = createXtreamClient(creds).getLiveStreamsResult(abort.signal);
    abort.abort();

    await expect(result).rejects.toMatchObject({ code: 'cancelled' });
    const [, request] = runWorkerTaskMock.mock.calls[0] as [string, { token: string }];
    expect(runWorkerTaskMock).toHaveBeenLastCalledWith('xtream.live-streams.cancel', { token: request.token });
    expect(fetchTextMock).not.toHaveBeenCalled();
  });

  it('aborts the worker side of a cancelled load', async () => {
    let signal: AbortSignal | undefined;
    fetchTextMock.mockImplementationOnce((_url: string, _max: number, _timeout: number, given?: AbortSignal) => {
      signal = given;
      return new Promise((_, reject) => given?.addEventListener('abort', () => reject(new Error('aborted'))));
    });
    const loading = loadLiveStreamsCatalog({ url: 'http://host/a', timeout: 1000, maxBytes: 1000, token: 't1' });
    await vi.waitFor(() => expect(signal).toBeDefined());
    cancelLiveStreamsCatalog('t1');

    expect((await loading).available).toBe(false);
    expect(signal?.aborted).toBe(true);
  });

  it('returns a failure code instead of throwing in the worker', async () => {
    const request = { url: 'http://host/a', timeout: 1000, maxBytes: 1000 };
    fetchTextMock.mockResolvedValueOnce('<html>nope</html>');
    expect(await loadLiveStreamsCatalog(request))
      .toEqual({ available: false, streams: [], failure: 'invalid_json' });
    fetchTextMock.mockResolvedValueOnce('[{"stream_id":1,"name":"ch1"}]');
    const loaded = await loadLiveStreamsCatalog(request);
    expect(loaded.available).toBe(true);
    expect(loaded.streams).toHaveLength(1);
    expect(loaded.failure).toBeUndefined();
  });
});

describe('XtreamClient program archive listings', () => {
  it('keeps ambiguous plain titles and archive flags with blank stream IDs', async () => {
    const row = { start_timestamp: 100, stop_timestamp: 200, has_archive: 0 };
    fetchTextMock.mockResolvedValue(JSON.stringify({ epg_listings: [
      { ...row, stream_id: ' ', title: 'Kids', description: 'Snow' },
      { ...row, stream_id: '', title: 'Snow', description: 'A plain description' },
      { ...row, title: 'QWJj', description: 'RGVzY3JpcHRpb24=' },
      { ...row, title: 'Kids', description: 'RGVzY3JpcHRpb24=' },
      { ...row, title: 'VGhlIFNob3c=', description: 'Snow' },
    ] }));
    expect(await createXtreamClient(creds).getArchiveListings('101')).toMatchObject([
      { title: 'Kids', description: 'Snow', hasArchive: false },
      { title: 'Snow', description: 'A plain description', hasArchive: false },
      { title: 'QWJj', description: 'Description' },
      { title: 'Kids', description: 'Description' },
      { title: 'The Show', description: 'Snow' },
    ]);
  });

  it('reads mixed UTF-8 Base64 and plain text, ignoring invalid ranges and other streams', async () => {
    const row = { stream_id: 101, start_timestamp: '1709978400000', stop_timestamp: 1709982000 };
    fetchTextMock.mockResolvedValue(JSON.stringify({ epg_listings: [
      { ...row, title: '5paw6Ze7', description: 'Plain text' },
      { ...row, title: 'News', description: 'AAEC' },
      { ...row, title: 'Other', stream_id: 102 },
      { ...row, title: 'Invalid', stop_timestamp: 1 },
    ] }));
    const items = await createXtreamClient(creds).getShortEpg('101');
    expect(items).toMatchObject([
      { title: '新闻', description: 'Plain text', start: 1709978400, stop: 1709982000 },
      { title: 'News', description: 'AAEC' },
    ]);
    const params = new URL(fetchTextMock.mock.calls[0][0]).searchParams;
    expect(params.get('action')).toBe('get_short_epg');
    expect(params.get('stream_id')).toBe('101');
    expect(params.get('limit')).toBe(String(CONFIG.XTREAM.SHORT_EPG_LIMIT));
  });

  it('keeps unknown flags distinct from explicit false and normalizes archive times to seconds', async () => {
    const client = createXtreamClient(creds);
    fetchTextMock.mockResolvedValue(JSON.stringify([{ stream_id: 1, tv_archive: 'true' }]));
    expect((await client.getLiveStreams())[0].archive).toBe(true);
    fetchTextMock.mockResolvedValue(JSON.stringify({ epg_listings: ['True', 'false', '', 'unknown'].map(flag => ({
      start_timestamp: 1709978400000, stop_timestamp: '1709982000000', has_archive: flag,
    })) }));
    const listings = await client.getArchiveListings('1');
    expect(listings?.map(entry => entry.hasArchive)).toEqual([true, false, null, null]);
    expect(listings?.[0]).toMatchObject({ start: 1709978400, stop: 1709982000 });
  });
  it('parses timestamps and explicit has_archive flags', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      epg_listings: [
        { start_timestamp: '1709978400', stop_timestamp: '1709982000', has_archive: 1 },
        { start_timestamp: 1709982000, stop_timestamp: 1709985600, has_archive: '0' },
        { start_timestamp: '1709985600', stop_timestamp: '1709989200' },
      ],
    }));
    expect(await createXtreamClient(creds).getArchiveListings('101')).toEqual([
      { start: 1709978400, stop: 1709982000, hasArchive: true },
      { start: 1709982000, stop: 1709985600, hasArchive: false },
      { start: 1709985600, stop: 1709989200, hasArchive: null },
    ]);
    expect(fetchTextMock).toHaveBeenCalledWith(
      expect.stringMatching(/action=get_simple_data_table.*stream_id=101/),
      expect.any(Number),
      expect.any(Number),
      undefined,
    );
  });

  it('drops malformed time ranges', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({
      epg_listings: [
        { start_timestamp: 0, stop_timestamp: 1, has_archive: 1 },
        { start_timestamp: 100, stop_timestamp: 100, has_archive: 1 },
        { start_timestamp: 100, stop_timestamp: 200, has_archive: 1 },
      ],
    }));
    expect(await createXtreamClient(creds).getArchiveListings('101')).toEqual([
      { start: 100, stop: 200, hasArchive: true },
    ]);
  });

  it('returns null when the endpoint is unsupported or malformed', async () => {
    fetchTextMock.mockResolvedValue(JSON.stringify({ server_info: {} }));
    expect(await createXtreamClient(creds).getArchiveListings('101')).toBeNull();
    fetchTextMock.mockResolvedValue('<html>nope</html>');
    expect(await createXtreamClient(creds).getArchiveListings('101')).toBeNull();
  });

  it('falls back to the historical get_simple_date_table spelling', async () => {
    fetchTextMock
      .mockResolvedValueOnce(JSON.stringify({ server_info: {} }))
      .mockResolvedValueOnce(JSON.stringify(legacyListings()));

    expect(await createXtreamClient(creds).getArchiveListings('101')).toEqual([
      { start: 1709978400, stop: 1709982000, hasArchive: true },
    ]);
    expect(fetchTextMock.mock.calls.map(([url]) => new URL(url).searchParams.get('action')))
      .toEqual(['get_simple_data_table', 'get_simple_date_table']);
  });
});

