// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import type { PlaylistEntry, Programme } from '../types';
import type {
  SearchIndexPersistRequest,
  SearchIndexRequest,
  SearchQueryRequest,
  SearchReleaseRequest,
} from '../workers/tasks';

const {
  catalogMock,
  playlistMock,
  epgMock,
  reminderMock,
  storageMock,
  archiveMock,
  toastMock,
  workerMock,
  cacheMock,
  persistMock,
  llmMock,
  askMock,
  translateMock,
} = vi.hoisted(() => ({
  llmMock: { isReady: vi.fn((_feature?: string) => false), run: vi.fn() },
  persistMock: vi.fn(async (_candidates?: Array<{ key: string; prefix: string }>, _wanted?: () => boolean) => undefined),
  catalogMock: {
    getSearchCatalogExpiresAt: vi.fn(),
    loadVodCategories: vi.fn(async (): Promise<unknown[]> => []),
    loadSeriesCategories: vi.fn(async (): Promise<unknown[]> => []),
    loadVodStreams: vi.fn(async (_account: unknown, _id: string): Promise<unknown[]> => []),
    loadSeries: vi.fn(async (): Promise<unknown[]> => []),
    loadAllVodStreams: vi.fn(),
    loadAllSeries: vi.fn(),
    onCatalogListRefreshed: vi.fn((_listener: (key: string, changed?: boolean) => void) => (): void => undefined),
    syncAllVodStreams: vi.fn(),
    syncAllSeries: vi.fn(),
    forgetAdoptedList: vi.fn(),
    isPartialCatalogList: vi.fn((_list: object) => false),
  },
  playlistMock: {
    channels: [] as unknown[],
    complete: true,
    indexOf: vi.fn((_channel: { name: string }) => 0),
    getChannelCacheSource: vi.fn((): unknown => null),
    indicesOfKey: (_key: string): number[] => [],
    getEpgEligibleChannels(): unknown[] { return this.channels; },
  },
  epgMock: {
    loaded: true,
    guideRevision: 0,
    published: {} as Record<string, Programme[]>,
    // Publishing a guide replaces it and bumps the revision, as the service does.
    get programmes(): Record<string, Programme[]> { return this.published; },
    set programmes(programmes: Record<string, Programme[]>) {
      this.published = programmes;
      this.guideRevision++;
    },
    getProgrammes(id: string): Programme[] | null { return this.published[id] ?? null; },
    scanProgrammes(id: string): Programme[] | null { return this.published[id] ?? null; },
    getUnshiftedProgrammes(id: string): { programmes: Programme[]; offsetMs: number } | null {
      const programmes = this.published[id];
      return programmes ? { programmes, offsetMs: 0 } : null;
    },
    getNowPlaying: vi.fn((_id: string): Programme | null => null),
    findChannelId: vi.fn((channel: { id: string }) => channel.id),
    getSourceUrl: vi.fn(() => 'http://host/epg.xml'),
    programmeCacheOrigin: vi.fn((): unknown => null),
    programmeShiftMinutes: vi.fn(() => 0),
    searchGuideSources: vi.fn((): unknown => null),
    searchMatchSample: vi.fn((): [string, number] => ['', 0]),
  },
  reminderMock: { has: vi.fn(() => false), add: vi.fn(), remove: vi.fn() },
  storageMock: {
    getCatchupProgressList: vi.fn(() => [] as unknown[]),
    clearCatchupProgress: vi.fn(),
    addSearchHistory: vi.fn(),
    getShowHiddenChannels: vi.fn(() => false),
    getLlmConfig: vi.fn(() => ({ baseUrl: 'http://host/v1', model: 'm1' })),
  },
  archiveMock: {
    load: vi.fn(async () => null as Set<number> | null),
    isAvailable: vi.fn((
      channel: { catchupSource?: string }, _start?: number, _now?: number, _catchupId?: string,
    ) => !!channel.catchupSource),
  },
  toastMock: vi.fn(),
  workerMock: {
    run: vi.fn(),
    retain: vi.fn(() => vi.fn()),
    running: false,
    generation: 0,
    restart: (): void => undefined,
    terminate: (): void => undefined,
  },
  cacheMock: {
    records: new Map<string, Record<string, unknown>>(),
    refs: new WeakMap<object, unknown>(),
    discard: vi.fn(async (_key: string, _timestamp?: number): Promise<void> => undefined),
  },
  askMock: vi.fn(),
  translateMock: vi.fn(async (items: ReadonlyArray<{ title: string; description: string }>) =>
    items.map(item => ({ text: { title: `${item.title} (de)`, description: item.description } }))),
}));
vi.mock('../services/ask-search/ask-query', async importOriginal => ({
  ...await importOriginal<typeof import('../services/ask-search/ask-query')>(),
  askSearch: askMock,
}));
vi.mock('../services/epg-translation', async importOriginal => ({
  ...await importOriginal<typeof import('../services/epg-translation')>(),
  translatePrograms: translateMock,
}));
vi.mock('../services/xtream-catalog', () => catalogMock);
vi.mock('../services/playlist-service', () => ({ PlaylistService: playlistMock }));
vi.mock('../services/epg-service', () => ({ EpgService: epgMock }));
vi.mock('../services/channel-customization', async importOriginal => ({
  ...await importOriginal<typeof import('../services/channel-customization')>(),
  ChannelCustomizationService: {
    epgMappings: (): Array<[string, string]> => [],
    epgOffsets: (): Array<[string, number]> => [],
  },
}));
vi.mock('../services/reminder-service', () => ({ ReminderService: reminderMock }));
vi.mock('../services/storage-service', () => ({ StorageService: storageMock }));
vi.mock('../services/xtream-archive', () => ({ XtreamArchiveService: archiveMock }));
vi.mock('./toast', () => ({ showToast: toastMock }));
vi.mock('../services/llm/llm-service', () => ({ LlmService: llmMock }));
vi.mock('../services/search-index-store', () => ({
  persistSearchIndexes: persistMock,
  takeDeclinedIndexes: () => undefined,
}));
vi.mock('../services/idb-cache', async importOriginal => ({
  ...await importOriginal<typeof import('../services/idb-cache')>(),
  cacheRecordRef: (value: object) => cacheMock.refs.get(value) ?? null,
  discardBrokenCatalog: cacheMock.discard,
}));
vi.mock('../workers/app-worker-client', async () => {
  const { SearchWorkerIndex } = await import('../workers/search-index');
  const createIndex = () => new SearchWorkerIndex({
    read: async ref => cacheMock.records.get(`${ref.store}|${ref.key}`) ?? null,
    count: async ref => cacheMock.records.has(`${ref.store}|${ref.key}`) ? 1 : 0,
    write: async (store, value) => {
      cacheMock.records.set(`${store}|${String(value.key)}`, value);
    },
  });
  let index = createIndex();
  // A crash, or an idle termination followed by another task's start: a new, empty worker.
  workerMock.restart = () => {
    index = createIndex();
    workerMock.generation++;
    workerMock.running = true;
  };
  // The worker and its index are gone; the next task starts an empty one.
  workerMock.terminate = () => {
    index = createIndex();
    workerMock.running = false;
  };
  workerMock.run.mockImplementation(async (task: string, payload: unknown) => {
    if (!workerMock.running) workerMock.generation++;
    workerMock.running = true;
    if (task === 'search.index') return index.index(payload as SearchIndexRequest);
    if (task === 'search.query') return index.query(payload as SearchQueryRequest);
    if (task === 'search.release') return index.release(payload as SearchReleaseRequest);
    if (task === 'search.persist') return index.persist(payload as SearchIndexPersistRequest);
    if (task === 'search.programmes') return index.programmes(payload as never);
    if (task === 'search.vocabulary') return index.vocabulary(payload as never);
    if (task === 'search.channels') return index.channels(payload as never);
    if (task === 'search.catalog') return index.catalog(payload as never);
    throw new Error(`Unexpected worker task: ${task}`);
  });
  return {
    runAppWorkerTask: workerMock.run,
    retainAppWorker: workerMock.retain,
    appWorkerGeneration: () => workerMock.running ? workerMock.generation : null,
  };
});

import { Search } from './search';
import { LiveDvrRegistry } from '../services/live-dvr-registry';
import { channelKey } from '../utils/channel';
import type { Channel } from '../types';
import { SearchSession, type SearchSessionHost } from '../services/search/search-engine';
import { SearchCatalogSources } from '../services/search/search-catalog-sources';
import { CONFIG } from '../config';
import { Focus } from '../navigation/focus-scope';
import { SEARCH_INDEX_FORMAT } from '../workers/search-source-index';
import { resetSearchExpansionForTests } from '../services/search-expansion';
import { retains } from '../test/retains';

const account: PlaylistEntry = {
  id: 'x1', name: 'X', url: 'http://host:8080', source: 'xtream', xtream: { username: 'u', password: 'p' },
};
const vod = (id: string, name: string) => ({ accountId: 'x1', streamId: id, name, poster: '', rating: '', categoryId: '1', containerExtension: 'mp4' });
const chan = (name: string) => ({ id: name, name, logo: '', group: '', url: `http://host/${name}`, extras: null, playlistIds: ['x1'], catchup: '', catchupSource: '', catchupDays: 0 });
const prog = (title: string, start: number, stop: number): Programme => ({
  title,
  start: new Date(start),
  stop: new Date(stop),
  description: '',
  category: 'Drama',
  icon: '',
});

let container: HTMLElement;
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
  workerMock.terminate();
  playlistMock.channels = [];
  playlistMock.complete = true;
  playlistMock.indexOf.mockReturnValue(0);
  playlistMock.getChannelCacheSource.mockReturnValue(null);
  playlistMock.indicesOfKey = key => playlistMock.channels
    .flatMap((channel, index) => (channelKey(channel as Channel) === key ? [index] : []));
  epgMock.programmeCacheOrigin.mockReturnValue(null);
  cacheMock.records.clear();
  epgMock.loaded = true;
  epgMock.programmes = {};
  epgMock.getNowPlaying.mockReturnValue(null);
  epgMock.findChannelId.mockImplementation((channel: { id: string }) => channel.id);
  reminderMock.has.mockReturnValue(false);
  llmMock.isReady.mockReturnValue(false);
  resetSearchExpansionForTests();
  storageMock.getCatchupProgressList.mockReturnValue([]);
  archiveMock.load.mockResolvedValue(null);
  archiveMock.isAvailable.mockImplementation((channel: { catchupSource?: string }) => !!channel.catchupSource);
  catalogMock.getSearchCatalogExpiresAt.mockResolvedValue(
    Date.now() + CONFIG.XTREAM.DEFAULT_CATALOG_REFRESH_INTERVAL_MS,
  );
  // No synced record: the lists load on the page, as without a worker.
  catalogMock.syncAllVodStreams.mockResolvedValue(null);
  catalogMock.syncAllSeries.mockResolvedValue(null);
  container = document.createElement('div');
  document.body.appendChild(container);
});

function mkHandlers() {
  return {
    onRevealTabBar: vi.fn(),
    onReleaseTabBar: vi.fn(),
    onBack: vi.fn(),
    onPlayChannel: vi.fn(),
    onOpenMovie: vi.fn(),
    onOpenSeries: vi.fn(),
  };
}

// The view's SearchSession, whose internals some tests drive.
function engineOf(view: Search): unknown {
  return (view as unknown as { engine: unknown }).engine;
}

// Every source has reached the worker, so a query runs at once.
async function indexReady(view: Search): Promise<void> {
  await vi.waitFor(() => {
    expect((engineOf(view) as { pendingIndex: unknown }).pendingIndex).toBeNull();
  }, { timeout: 3000 });
}

function diagEvents(spy: { mock: { calls: unknown[][] } }, event: string): string[] {
  return spy.mock.calls
    .map(call => call.filter(part => typeof part === 'string').join(' '))
    .filter(line => line.includes(`event=${event} `));
}

// Animation frames wait for release(), which runs them and lets later ones through.
function holdFrames() {
  const pending: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    pending.push(callback);
    return pending.length;
  });
  return {
    release: () => {
      if (!vi.isMockFunction(window.requestAnimationFrame)) return;
      frame.mockRestore();
      for (const callback of pending.splice(0)) callback(performance.now());
    },
  };
}

// A worker task that waits for release() before it runs.
function holdWorkerTask(matches: (task: string, payload: SearchIndexRequest) => boolean) {
  const originalRun = workerMock.run.getMockImplementation()!;
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const hold = { held: false, release, restore: () => workerMock.run.mockImplementation(originalRun) };
  workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
    if (!hold.held && matches(task, payload)) {
      hold.held = true;
      await released;
    }
    return originalRun(task, payload);
  });
  return hold;
}

const openViews: Search[] = [];

// Every view is deactivated after its test: a live one's query timers
// would reach the shared worker during a later test.
function mkSearch(handlers: ReturnType<typeof mkHandlers>): Search {
  const view = new Search(container, handlers);
  openViews.push(view);
  return view;
}

async function openWith(opts: { vod?: unknown[]; series?: unknown[] } = {}) {
  catalogMock.loadAllVodStreams.mockResolvedValue(opts.vod ?? []);
  catalogMock.loadAllSeries.mockResolvedValue(opts.series ?? []);
  const handlers = mkHandlers();
  const view = mkSearch(handlers);
  await view.open(account);
  await indexReady(view);
  return { view, handlers };
}

afterEach(() => {
  // An active view's unfinished index build or query would run into the next test.
  for (const view of openViews.splice(0)) view.deactivate();
  // A failed assertion skips a test's own mockRestore.
  for (const method of ['log', 'warn', 'error'] as const) {
    if (vi.isMockFunction(console[method])) console[method].mockRestore();
  }
  Focus.setBase(() => null);
  Focus.uninstall();
});

describe('Search', () => {
  it('renders results-only and empty on open (no in-view query box, no hint)', async () => {
    await openWith();
    expect(container.querySelector('.search-results')).not.toBeNull();
    expect(container.querySelector('.search-input')).toBeNull(); // the box lives in the tab bar
    // The results view is only shown once a query is typed, so it renders empty.
    expect(container.querySelector('.search-results')?.textContent?.trim()).toBe('');
  });


  it('starts no catalog load for a session closed before its channels were indexed', async () => {
    playlistMock.channels = [chan('Alpha')];
    const movies = [vod('10', 'Alpha Movie')];
    catalogMock.loadAllVodStreams.mockResolvedValue(movies);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'channels');
    onTestFinished(() => { hold.release(); hold.restore(); });
    const view = mkSearch(mkHandlers());
    const opened = view.open(account);
    await vi.waitFor(() => expect(hold.held).toBe(true));

    view.deactivate();
    hold.release();
    await opened;
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(catalogMock.loadAllVodStreams).not.toHaveBeenCalled();
    expect(retains(view, movies)).toBe(false);
  });






  it('rebuilds the index after the shared worker was terminated while inactive', async () => {
    const { view } = await openWith();
    view.deactivate();
    workerMock.terminate();

    await view.open(account);

    expect(workerMock.run.mock.calls.filter(
      ([task, payload]) => task === 'search.index' && (payload as SearchIndexRequest).reset,
    )).toHaveLength(2);
  });




  it('does not reuse an index while the channel list is still growing in place', async () => {
    const channels = [chan('Alpha')];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [vod('10', 'Alpha Movie')] });

    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    view.deactivate();
    channels.push(chan('Bravo'));
    await view.open(account);
    await indexReady(view);
    await view.setQuery('bravo');

    expect(diagEvents(info, 'search.index.ready'))
      .toEqual([expect.not.stringContaining('mode=reused')]);
    info.mockRestore();
    expect(container.textContent).toContain('Bravo');
  });





  it('finds the channels a load finished while Search was open', async () => {
    const channels = [chan('Alpha')];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    await view.setQuery('bravo');
    expect(container.textContent).not.toContain('Bravo');

    channels.push(chan('Bravo'));
    playlistMock.complete = true;
    await view.refreshChannels();
    await indexReady(view);
    await view.setQuery('bravo');
    expect(container.textContent).toContain('Bravo');
  });

  it('keeps the results on screen while it indexes a finished load, then reruns the query', async () => {
    const channels = [chan('Alpha One')];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    await view.setQuery('alpha');
    expect(container.textContent).toContain('Alpha One');

    channels.push(chan('Alpha Two'));
    playlistMock.complete = true;
    const refreshing = view.refreshChannels();
    expect(container.textContent).toContain('Alpha One');
    await refreshing;
    await vi.waitFor(() => expect(container.textContent).toContain('Alpha Two'));
    expect(container.textContent).toContain('Alpha One');
  });

  it('says more channels may come until a finished load has rerun the query', async () => {
    const hint = () => container.querySelector('.search-loading-more');
    const fillers = Array.from({ length: CONFIG.SEARCH.INDEX_CHUNK_SIZE }, (_, i) => chan(`Filler ${i}`));
    const channels = [chan('Alpha One'), ...fillers];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    view.beginChannelLoad();
    await view.setQuery('alpha');
    expect(container.textContent).toContain('Alpha One');
    expect(hint()).not.toBeNull();

    const originalRun = workerMock.run.getMockImplementation()!;
    let releaseTail!: () => void;
    const tailHeld = new Promise<void>(resolve => { releaseTail = resolve; });
    let held = false;
    workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
      const chunk = payload.chunk;
      if (task === 'search.index' && chunk?.source === 'channels' && chunk.start > 0 && !held) {
        held = true;
        await tailHeld;
      }
      return originalRun(task, payload);
    });
    try {
      channels.push(chan('Alpha Two'));
      playlistMock.complete = true;
      // The load is done but its channels are not indexed yet.
      view.refreshLocks();
      expect(hint()).not.toBeNull();
      const refreshing = view.refreshChannels();
      await vi.waitFor(() => expect(held).toBe(true));
      // A render while the full list indexes still says the results may change.
      view.refreshLocks();
      expect(hint()).not.toBeNull();
      expect(container.querySelector('[data-search-partial="true"]')).not.toBeNull();
      releaseTail();
      await refreshing;
      await vi.waitFor(() => expect(hint()).toBeNull());
      expect(container.textContent).toContain('Alpha Two');
      expect(container.querySelector('[data-search-partial="false"]')).not.toBeNull();
    } finally {
      releaseTail();
      workerMock.run.mockImplementation(originalRun);
    }
  });

  it('says a query with no match yet may still find channels while they arrive', async () => {
    const channels = [chan('Alpha')];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    view.beginChannelLoad();
    await view.setQuery('zulu');
    expect(container.querySelector('.search-loading-more')).not.toBeNull();
    expect(container.textContent).not.toContain('No results');

    playlistMock.complete = true;
    await view.refreshChannels();
    await vi.waitFor(() => expect(container.textContent).toContain('No results'));
    expect(container.querySelector('.search-loading-more')).toBeNull();
  });

  it('drops the loading hint when a load leaves the indexed list as it was', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith({ vod: [] });
    view.beginChannelLoad();
    await view.setQuery('alpha');
    expect(container.querySelector('.search-loading-more')).not.toBeNull();

    await view.refreshChannels();
    expect(container.querySelector('.search-loading-more')).toBeNull();
    expect(container.querySelector('[data-search-partial="false"]')).not.toBeNull();
  });

  it('hands focus to a match that arrives after the loading hint', async () => {
    const channels = [chan('Alpha')];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const box = document.createElement('input');
    box.className = 'tab-bar-search-input';
    document.body.appendChild(box);
    try {
      const { view, handlers } = await openWith({ vod: [] });
      handlers.onRevealTabBar.mockImplementation(() => box.focus());
      handlers.onReleaseTabBar.mockImplementation(() => box.blur());
      Focus.setBase(() => view.focusScope);
      view.beginChannelLoad();
      await view.setQuery('zulu');
      view.focusFirstResult();
      expect(handlers.onRevealTabBar).toHaveBeenCalledTimes(1);

      channels.push(chan('Zulu'));
      playlistMock.complete = true;
      await view.refreshChannels();
      await vi.waitFor(() => expect(container.textContent).toContain('Zulu'));
      await vi.waitFor(() => expect(handlers.onReleaseTabBar).toHaveBeenCalledTimes(1));
    } finally {
      box.remove();
    }
  });

  it('clears the arriving state of an empty query once a finished load is indexed', async () => {
    playlistMock.channels = [chan('Alpha')];
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    view.beginChannelLoad();
    view.refreshLocks();
    expect(container.querySelector('[data-search-partial="true"]')).not.toBeNull();

    playlistMock.complete = true;
    await view.refreshChannels();
    expect(container.querySelector('[data-search-partial="false"]')).not.toBeNull();
  });

  it('skips matching the playlist until a guide is published, then searches its programs', async () => {
    playlistMock.channels = [chan('Alpha')];
    epgMock.loaded = false;
    const { view } = await openWith();
    expect(epgMock.findChannelId).not.toHaveBeenCalled();
    await view.setQuery('report');
    epgMock.programmes = { Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)] };
    epgMock.loaded = true;
    await view.refreshPrograms();
    await vi.waitFor(() => expect(container.textContent).toContain('Late Report'));
  });


  it('keeps the focused program through a channels-only answer during a playlist refresh', async () => {
    playlistMock.channels = [chan('Alpha')];
    playlistMock.complete = false;
    epgMock.programmes = { Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const { view } = await openWith();
    Focus.setBase(() => view.focusScope);
    await view.setQuery('report');
    view.focusFirstResult();
    Focus.flush();
    const focusedProgram = () => container.querySelector('.search-program-row.focused')?.getAttribute('data-key');
    const key = focusedProgram();
    expect(key).toBeTruthy();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'programmes');
    playlistMock.channels.push(chan('Report Channel'));
    playlistMock.complete = true;
    const refreshing = view.refreshChannels();
    try {
      await vi.waitFor(() => expect(hold.held).toBe(true));
      Focus.flush();
      expect(focusedProgram()).toBe(key);
    } finally {
      hold.release();
      await refreshing;
      hold.restore();
    }
    await vi.waitFor(() => expect(container.textContent).toContain('Report Channel'));
    Focus.flush();
    expect(focusedProgram()).toBe(key);
  });

  it('defers recovery for a missing worker answer until the channel refresh settles', async () => {
    playlistMock.channels = [chan('Alpha')];
    playlistMock.complete = false;
    epgMock.programmes = { Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const { view } = await openWith();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'programmes');
    playlistMock.channels.push(chan('Bravo'));
    playlistMock.complete = true;
    const refreshing = view.refreshChannels();
    const resets = () => workerMock.run.mock.calls.filter(
      ([task, payload]) => task === 'search.index' && (payload as SearchIndexRequest).reset,
    ).length;
    const before = resets();
    try {
      await vi.waitFor(() => expect(hold.held).toBe(true));
      workerMock.restart();
      await view.setQuery('bravo');
      expect(resets()).toBe(before);
    } finally {
      hold.release();
      await refreshing;
      hold.restore();
    }
    await vi.waitFor(() => expect(container.textContent).toContain('Bravo'));
    expect(resets()).toBe(before + 1);
  });

  it('holds a query typed while a finished load\'s channels post until they all land', async () => {
    const fillers = Array.from({ length: CONFIG.SEARCH.INDEX_CHUNK_SIZE }, (_, i) => chan(`Filler ${i}`));
    const channels = [chan('Alpha One'), ...fillers];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    await view.setQuery('alpha');
    expect(container.textContent).toContain('Alpha One');

    const originalRun = workerMock.run.getMockImplementation()!;
    let releaseTail!: () => void;
    const tailHeld = new Promise<void>(resolve => { releaseTail = resolve; });
    let held = false;
    workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
      const chunk = payload.chunk;
      if (task === 'search.index' && chunk?.source === 'channels' && chunk.start > 0 && !held) {
        held = true;
        await tailHeld;
      }
      return originalRun(task, payload);
    });
    try {
      channels.push(chan('Alpha Two'));
      playlistMock.complete = true;
      const refreshing = view.refreshChannels();
      await vi.waitFor(() => expect(held).toBe(true));
      const query = view.setQuery('alpha o');
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(container.textContent).not.toContain('No results');
      expect(container.querySelector('[data-search-pending="true"]')).not.toBeNull();
      expect(container.textContent).not.toContain('Alpha One');
      releaseTail();
      await refreshing;
      await query;
      await vi.waitFor(() => expect(container.textContent).toContain('Alpha One'));
    } finally {
      releaseTail();
      workerMock.run.mockImplementation(originalRun);
    }
  });

  it('shifts a guide channel once for every playlist channel sharing it in the page index', async () => {
    const later = (offset: number) => [Date.now() + offset * 3600000, Date.now() + (offset + 1) * 3600000] as const;
    playlistMock.channels = ['Alpha', 'Bravo', 'Charlie'].map(name => chan(name));
    epgMock.programmes = { shared: [prog('Late Report', ...later(1))] };
    epgMock.findChannelId.mockImplementation(() => 'shared');
    const scan = vi.spyOn(epgMock, 'scanProgrammes');
    try {
      const { view } = await openWith({ vod: [] });
      await view.setQuery('report');

      expect(scan.mock.calls.filter(([id]) => id === 'shared')).toHaveLength(1);
      expect(container.querySelectorAll('[data-key^="p:"]')).toHaveLength(3);
    } finally {
      scan.mockRestore();
    }
  });

  it('reuses the index a finished load reposted even when a guide landed during the repost', async () => {
    const later = (offset: number) => [Date.now() + offset * 3600000, Date.now() + (offset + 1) * 3600000] as const;
    const channels = [chan('Alpha')];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    await view.setQuery('alpha');

    channels.push(chan('Bravo'));
    playlistMock.complete = true;
    let guide: Promise<void> | null = null;
    epgMock.findChannelId.mockImplementation((channel: { id: string }) => {
      if (!guide) {
        epgMock.programmes = { Alpha: [prog('Late Report', ...later(1))] };
        guide = view.refreshPrograms();
      }
      return channel.id;
    });
    await view.refreshChannels();
    await guide;
    expect(guide).not.toBeNull();

    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    view.deactivate();
    await view.open(account);
    await view.setQuery('report');
    expect(diagEvents(info, 'search.index.ready')).toEqual([expect.stringContaining('mode=reused')]);
    info.mockRestore();
    expect(container.textContent).toContain('Late Report');
  });

  it('settles the first program index when a finished load\'s repost replaces it mid-build', async () => {
    const channels = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(name => chan(name));
    playlistMock.channels = channels;
    playlistMock.complete = false;
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const view = mkSearch(mkHandlers());
    let refreshing: Promise<void> | null = null;
    // Each channel outlasts a frame's budget, so the first build spans frames.
    epgMock.findChannelId.mockImplementation((channel: { id: string }) => {
      const until = performance.now() + 8;
      while (performance.now() < until) { /* hold the slice */ }
      if (!refreshing) {
        channels.push(chan('Echo'));
        playlistMock.complete = true;
        refreshing = view.refreshChannels();
      }
      return channel.id;
    });
    await view.open(account);
    await vi.waitFor(() => expect(refreshing).not.toBeNull());
    await refreshing;
    await indexReady(view);
    await view.setQuery('echo');
    expect(container.textContent).toContain('Echo');
  });


  it('does not hold a new session\'s query behind the last session\'s channel repost', async () => {
    const fillers = Array.from({ length: CONFIG.SEARCH.INDEX_CHUNK_SIZE }, (_, i) => chan(`Filler ${i}`));
    const channels = [chan('Alpha One'), ...fillers];
    playlistMock.channels = channels;
    playlistMock.complete = false;
    const { view } = await openWith({ vod: [] });
    await view.setQuery('alpha');

    channels.push(chan('Alpha Two'));
    playlistMock.complete = true;
    const hold = holdWorkerTask((task, payload) => task === 'search.index'
      && payload.chunk?.source === 'channels' && payload.chunk.start > 0);
    try {
      const refreshing = view.refreshChannels();
      await vi.waitFor(() => expect(hold.held).toBe(true));
      view.deactivate();
      hold.restore();
      await view.open(account);
      await indexReady(view);
      await view.setQuery('alpha two');
      expect(container.textContent).toContain('Alpha Two');
      hold.release();
      await refreshing;
    } finally {
      hold.release();
      hold.restore();
    }
  });






  it('posts the programmes an EPG refresh replaced during a crash rebuild', async () => {
    const later = (offset: number) => [Date.now() + offset * 3600000, Date.now() + (offset + 1) * 3600000] as const;
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Old Report', ...later(1))] };
    const { view } = await openWith();
    workerMock.restart();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'channels');
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // The query finds the new worker empty and rebuilds; its channels post stalls.
      const query = view.setQuery('report');
      await vi.waitFor(() => expect(hold.held).toBe(true));
      epgMock.programmes = { Alpha: [prog('New Show', ...later(1)), prog('Late Report', ...later(2))] };
      const refresh = view.refreshPrograms();
      await vi.waitFor(() => expect(workerMock.run.mock.calls.some(([task, payload]) => task === 'search.index'
        && JSON.stringify((payload as SearchIndexRequest).chunk?.documents ?? []).includes('Late Report')))
        .toBe(true));
      hold.release();
      await Promise.all([query, refresh]);
      await view.setQuery('report');
      expect(container.querySelector('.search-program-row')?.textContent).toContain('Late Report');

      info.mockClear();
      view.deactivate();
      await view.open(account);
      await view.setQuery('report');
      expect(diagEvents(info, 'search.index.ready')).toEqual([expect.stringContaining('mode=reused')]);
    } finally {
      hold.release();
      hold.restore();
    }

    const rows = Array.from(container.querySelectorAll('.search-program-row'), row => row.textContent);
    expect(rows).toEqual([expect.stringContaining('Late Report')]);
  });

  it('rebuilds the program index for a guide published while closed', async () => {
    const later = (offset: number) => [Date.now() + offset * 3600000, Date.now() + (offset + 1) * 3600000] as const;
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Old Report', ...later(1))] };
    const { view } = await openWith();
    view.deactivate();
    epgMock.programmes = { Alpha: [prog('New Report', ...later(1))] };

    await view.open(account);
    await indexReady(view);
    await view.setQuery('report');

    expect(container.textContent).toContain('New Report');
    expect(container.textContent).not.toContain('Old Report');
  });

  it('spaces program rows further apart at a larger text size', async () => {
    const later = (offset: number) => [Date.now() + offset * 3600000, Date.now() + (offset + 1) * 3600000] as const;
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Report 1', ...later(1)), prog('Report 2', ...later(2))] };
    const root = document.documentElement;
    onTestFinished(() => {
      delete root.dataset.textSize;
      root.style.removeProperty('--font-scale');
    });
    const { view } = await openWith();
    const step = () => {
      const cell = container.querySelector<HTMLElement>('[data-search-section="programmes"][data-search-index="1"]');
      return parseFloat(cell!.style.top);
    };
    await view.setQuery('report');
    const normal = step();

    root.dataset.textSize = '150';
    root.style.setProperty('--font-scale', '1.5');
    (view as unknown as { render(): void }).render();

    expect(step()).toBeGreaterThan(normal * 1.3);
  });

  it('posts the channels a playlist change replaced during a crash rebuild', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith();
    workerMock.restart();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'channels');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const query = view.setQuery('alpha');
      await vi.waitFor(() => expect(hold.held).toBe(true));
      playlistMock.channels = [chan('Bravo'), chan('Alpha')];
      hold.release();
      await query;
      await view.setQuery('alpha');
    } finally {
      hold.release();
      hold.restore();
    }

    expect(container.textContent).toContain('Alpha');
    expect(container.textContent).not.toContain('Bravo');
  });








  it('does not reuse an index a crash rebuild finished after the guide refreshed while closed', async () => {
    const later = (offset: number) => [Date.now() + offset * 3600000, Date.now() + (offset + 1) * 3600000] as const;
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Old Report', ...later(1))] };
    const { view } = await openWith();
    workerMock.restart();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'channels');
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // The query finds the new worker empty and rebuilds; its channels post stalls.
      const query = view.setQuery('report');
      await vi.waitFor(() => expect(hold.held).toBe(true));
      view.deactivate();
      epgMock.programmes = { Alpha: [prog('New Report', ...later(1))] };
      await view.refreshPrograms();
      hold.release();
      await query;
      // Closed, the rebuild posts nothing more, so it marks no index ready.
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(diagEvents(info, 'search.worker.index.ready')).toEqual([]);

      info.mockClear();
      await view.open(account);
      await indexReady(view);
      await view.setQuery('report');
      expect(diagEvents(info, 'search.index.ready')).toEqual([expect.not.stringContaining('mode=reused')]);
    } finally {
      hold.release();
      hold.restore();
    }

    const rows = Array.from(container.querySelectorAll('.search-program-row'), row => row.textContent);
    expect(rows).toEqual([expect.stringContaining('New Report')]);
  });


  it('rebuilds the index when playlist data changes while inactive', async () => {
    const { view } = await openWith();
    view.deactivate();
    playlistMock.channels = [chan('Bravo')];

    await view.open(account);
    await view.setQuery('bravo');

    expect(workerMock.run.mock.calls.filter(
      ([task, payload]) => task === 'search.index' && (payload as SearchIndexRequest).reset,
    )).toHaveLength(2);
    expect(container.textContent).toContain('Bravo');
  });






  it('publishes only the newest query scheduled in one frame', async () => {
    playlistMock.channels = [chan('Alpha'), chan('Bravo')];
    const { view } = await openWith();
    view.scheduleQuery('alpha');
    view.scheduleQuery('bravo');
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(container.textContent).toContain('Bravo');
    expect(container.textContent).not.toContain('Alpha');
  });

  it('discards a slower response from an older query', async () => {
    playlistMock.channels = [chan('Alpha'), chan('Bravo')];
    const { view } = await openWith();
    const originalRun = workerMock.run.getMockImplementation()!;
    let resolveAlpha!: (value: unknown) => void;
    workerMock.run.mockImplementation((task: string, payload: SearchQueryRequest) => {
      if (task === 'search.query' && payload.query === 'alpha') {
        return new Promise(resolve => { resolveAlpha = resolve; });
      }
      return originalRun(task, payload);
    });

    const alpha = view.setQuery('alpha');
    await view.setQuery('bravo');
    resolveAlpha({
      channels: { indices: [0] },
      programmes: { indices: [] },
      movies: { indices: [] },
      series: { indices: [] },
    });
    await alpha;

    expect(container.textContent).toContain('Bravo');
    expect(container.textContent).not.toContain('Alpha');
    workerMock.run.mockImplementation(originalRun);
  });

  it('rebuilds worker indexes after a query failure', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith();
    const originalRun = workerMock.run.getMockImplementation()!;
    let failed = false;
    workerMock.run.mockImplementation((task: string, payload: SearchQueryRequest) => {
      if (task === 'search.query' && !failed) {
        failed = true;
        return Promise.reject(new Error('worker restarted'));
      }
      return originalRun(task, payload);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await view.setQuery('alpha');

    expect(container.textContent).toContain('Alpha');
    expect(diagEvents(info, 'search.worker.recovery.completed'))
      .toEqual([expect.stringMatching(/reason=query_failed elapsedMs=\d+$/)]);
    info.mockRestore();
    expect(workerMock.run).toHaveBeenCalledWith(
      'search.index',
      expect.objectContaining({ reset: true }),
    );
    workerMock.run.mockImplementation(originalRun);
  });

  it('does not rebuild the index for a session dropped under a failing query', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith();
    const internals = engineOf(view) as { workerSession: number };
    const originalRun = workerMock.run.getMockImplementation()!;
    let fail!: () => void;
    const failing = new Promise<void>(resolve => { fail = resolve; });
    let held = false;
    workerMock.run.mockImplementation(async (task: string, payload: SearchQueryRequest) => {
      if (task === 'search.query' && !held) {
        held = true;
        await failing;
        throw new Error('App worker failed');
      }
      return originalRun(task, payload);
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const resets = (session: number) => workerMock.run.mock.calls.filter(([task, payload]) =>
      task === 'search.index'
      && (payload as SearchIndexRequest).reset
      && (payload as SearchIndexRequest).sessionId === session);
    try {
      const stale = view.setQuery('alpha');
      await vi.waitFor(() => expect(held).toBe(true));
      const staleSession = internals.workerSession;
      // Settings drop the catalog under the live view; no query has started since.
      view.invalidateCatalog();
      const staleResets = resets(staleSession).length;
      fail();
      await stale;
      // Its reset would wipe whatever index the worker holds for a newer session.
      expect(resets(staleSession)).toHaveLength(staleResets);
      expect(diagEvents(error, 'search.worker.query.failed')).toEqual([]);

      await view.setQuery('alpha');
      expect(resets(internals.workerSession)).toHaveLength(1);
      expect(diagEvents(error, 'search.worker.recovery.failed')).toEqual([]);
    } finally {
      fail();
      workerMock.run.mockImplementation(originalRun);
    }

    expect(container.textContent).toContain('Alpha');
  });

  it.each([
    ['completes', true],
    ['fails', false],
  ])('drops a query superseded while the rebuild of its missing index %s', async (_outcome, rebuilt) => {
    const alpha = chan('Alpha');
    const bravo = chan('Bravo');
    playlistMock.channels = [alpha, bravo];
    vi.mocked(playlistMock.indexOf).mockImplementation(
      ((channel: unknown) => playlistMock.channels.indexOf(channel)) as () => number,
    );
    const { view } = await openWith();
    // The new worker is empty, so the query finds no index and rebuilds it.
    workerMock.restart();
    const originalRun = workerMock.run.getMockImplementation()!;
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
      if (task === 'search.index' && payload.reset && !held) {
        held = true;
        await released;
        if (!rebuilt) return { accepted: false };
      }
      return originalRun(task, payload);
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failures = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const internals = view as unknown as { render: () => void };
    const render = internals.render.bind(view);
    const rendered: string[] = [];
    try {
      const stale = view.setQuery('alpha');
      await vi.waitFor(() => expect(held).toBe(true));
      internals.render = () => {
        render();
        rendered.push(container.textContent ?? '');
      };
      const current = view.setQuery('bravo');
      release();
      await Promise.all([stale, current]);

      expect(diagEvents(warn, 'search.worker.index.missing')).toHaveLength(1);
      expect(diagEvents(failures, 'search.worker.recovery.failed')).toEqual(rebuilt ? [] : [
        expect.stringContaining('reason=missing stage=rebuild outcome=rejected'),
      ]);
      expect(rendered.filter(text => text.includes('Alpha'))).toEqual([]);
    } finally {
      release();
      Reflect.deleteProperty(view, 'render');
      workerMock.run.mockImplementation(originalRun);
    }

    expect(container.textContent).toContain(rebuilt ? 'Bravo' : 'Search failed. Try again.');
    expect(container.textContent).not.toContain('Alpha');
  });

  it('shows a retry hint instead of ranking locally or showing stale results after recovery fails', async () => {
    playlistMock.channels = [chan('Alpha'), chan('Bravo')];
    const { view } = await openWith();
    await view.setQuery('alpha');
    expect(container.textContent).toContain('Alpha');
    workerMock.restart();
    const originalRun = workerMock.run.getMockImplementation()!;
    workerMock.run.mockImplementation(async () => { throw new Error('App worker failed'); });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await view.setQuery('bravo');
      expect(container.querySelector('.search-empty')?.textContent).toBe('Search failed. Try again.');
      expect(container.querySelector('.search-channel-tile')).toBeNull();
      expect(container.querySelector('.search-view')?.getAttribute('data-search-pending')).toBe('false');
      await view.setQuery('');
      expect(container.textContent).not.toContain('Search failed.');
    } finally {
      workerMock.run.mockImplementation(originalRun);
    }
  });

  it('drops stale results for the same query and backs off when the rebuilt worker has no answer', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith();
    await view.setQuery('alpha');
    expect(container.textContent).toContain('Alpha');
    playlistMock.channels = [chan('Bravo')];
    const run = workerMock.run.getMockImplementation()!;
    onTestFinished(() => { workerMock.run.mockImplementation(run); });
    workerMock.run.mockImplementation(async (task: string, payload: unknown) =>
      task === 'search.query' ? null : run(task, payload));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await view.setQuery('alpha');
    expect(container.querySelector('.search-channel-tile')).toBeNull();
    expect(container.textContent).toContain('Search failed. Try again.');
    const resets = () => workerMock.run.mock.calls.filter(([task, payload]) =>
      task === 'search.index' && (payload as SearchIndexRequest).reset).length;
    const count = resets();
    await view.setQuery('bravo');
    expect(resets()).toBe(count);
    expect(diagEvents(error, 'search.worker.recovery.failed')).toEqual([
      expect.stringContaining('reason=missing stage=query outcome=no_response retryMs=5000'),
    ]);
  });

  it('shows failure without rebuilding until the retry delay passes', async () => {
    const alpha = chan('Alpha');
    playlistMock.channels = [alpha];
    const { view } = await openWith();
    // The new worker is empty and fails every rebuild.
    workerMock.restart();
    const originalRun = workerMock.run.getMockImplementation()!;
    let failing = true;
    workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
      if (failing && task === 'search.index' && payload.reset) throw new Error('App worker failed');
      return originalRun(task, payload);
    });
    const resets = () => workerMock.run.mock.calls.filter(
      ([task, payload]) => task === 'search.index' && (payload as SearchIndexRequest).reset,
    ).length;
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      await view.setQuery('alpha');
      const firstResets = resets();
      expect(diagEvents(error, 'search.worker.recovery.failed')).toEqual([
        expect.stringMatching(/scope=unified session=\d+ reason=missing stage=rebuild outcome=error retryMs=5000$/),
      ]);
      expect(container.textContent).toContain('Search failed. Try again.');

      await view.setQuery('alph');
      vi.advanceTimersByTime(CONFIG.SEARCH.INDEX_RETRY_DELAY_MS - 1);
      await view.setQuery('alp');
      expect(resets()).toBe(firstResets);
      expect(container.textContent).toContain('Search failed. Try again.');

      // The worker still fails once the delay passes: one more rebuild, not logged again.
      vi.advanceTimersByTime(1);
      await view.setQuery('al');
      expect(resets()).toBe(firstResets + 1);
      expect(diagEvents(error, 'search.worker.recovery.failed')).toHaveLength(1);
      expect(container.textContent).toContain('Search failed. Try again.');

      // Enter retries without making the viewer edit the query.
      failing = false;
      vi.advanceTimersByTime(CONFIG.SEARCH.INDEX_RETRY_DELAY_MS);
      view.focusFirstResult();
      await vi.waitFor(() => expect(container.textContent).toContain('Alpha'));
      expect(resets()).toBe(firstResets + 2);
      expect(diagEvents(info, 'search.worker.recovery.completed')).toHaveLength(1);
      expect(container.textContent).not.toContain('Search failed.');
      expect(container.textContent).toContain('Alpha');

      // A later failure starts a new streak, logged again and not delayed by the old one.
      workerMock.restart();
      failing = true;
      await view.setQuery('alph');
      expect(resets()).toBe(firstResets + 3);
      expect(diagEvents(error, 'search.worker.recovery.failed')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      workerMock.run.mockImplementation(originalRun);
    }
  });

  it('rebuilds at once on a new worker that replaced the one a rebuild failed on', async () => {
    const alpha = chan('Alpha');
    playlistMock.channels = [alpha];
    const { view } = await openWith();
    workerMock.restart();
    const originalRun = workerMock.run.getMockImplementation()!;
    let failing = true;
    workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
      if (failing && task === 'search.index' && payload.reset) throw new Error('App worker failed');
      return originalRun(task, payload);
    });
    const resets = () => workerMock.run.mock.calls.filter(
      ([task, payload]) => task === 'search.index' && (payload as SearchIndexRequest).reset,
    ).length;
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      await view.setQuery('alpha');
      const firstResets = resets();
      // The failing worker crashed; another task started a new one.
      failing = false;
      workerMock.restart();
      await view.setQuery('alph');
      expect(resets()).toBe(firstResets + 1);
      expect(diagEvents(info, 'search.worker.recovery.completed')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      workerMock.run.mockImplementation(originalRun);
    }
    expect(container.textContent).toContain('Alpha');
  });

  it('plays a channel result on select via its playlist index', async () => {
    playlistMock.channels = [chan('Channel One')];
    playlistMock.indexOf.mockReturnValue(7);
    const { view, handlers } = await openWith();
    await view.setQuery('one');
    const tile = container.querySelector('.catalog-tile[data-channel-index="7"]') as HTMLElement;
    tile.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    view.handleAction('select');
    expect(handlers.onPlayChannel).toHaveBeenCalledWith(7);
  });








  it('marks the index ready when the catalog fails to load', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockRejectedValue(new Error('offline'));
    catalogMock.loadAllSeries.mockRejectedValue(new Error('offline'));
    const view = mkSearch(mkHandlers());
    await view.open(account, 'alpha');

    await vi.waitFor(() => expect(container.querySelector('.catalog-tile[data-channel-index="0"]')).not.toBeNull());
    expect(container.textContent).not.toContain('Preparing search…');
    error.mockRestore();
  });

  it('posts a source the worker cannot read in frame-sized chunks', async () => {
    const total = CONFIG.SEARCH.INDEX_CHUNK_SIZE * 2 + 5;
    playlistMock.channels = Array.from({ length: total }, (_, i) => chan(`Channel ${i}`));
    const view = mkSearch(mkHandlers());
    await view.open(null);
    await indexReady(view);

    const chunks = workerMock.run.mock.calls
      .map(([, payload]) => (payload as SearchIndexRequest).chunk)
      .filter(chunk => chunk?.source === 'channels');
    expect(chunks.map(chunk => [chunk!.start, chunk!.documents!.length, chunk!.total])).toEqual([
      [0, CONFIG.SEARCH.INDEX_CHUNK_SIZE, total],
      [CONFIG.SEARCH.INDEX_CHUNK_SIZE, CONFIG.SEARCH.INDEX_CHUNK_SIZE, total],
      [CONFIG.SEARCH.INDEX_CHUNK_SIZE * 2, 5, total],
    ]);
    await view.setQuery(`channel ${total - 1}`);
    expect(container.querySelector('[data-channel-index]')).not.toBeNull();
  });




  it('logs each source a rejected channel post leaves incomplete', async () => {
    playlistMock.channels = [chan('Alpha')];
    const run = workerMock.run.getMockImplementation()!;
    onTestFinished(() => { workerMock.run.mockImplementation(run); });
    let rejected = false;
    workerMock.run.mockImplementation(async (task: string, payload: unknown) => {
      if (!rejected && (payload as SearchIndexRequest).chunk?.source === 'channels') {
        rejected = true;
        return { accepted: false };
      }
      return run(task, payload);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const view = mkSearch(mkHandlers());
      await view.open(null);
      await indexReady(view);
      expect(diagEvents(warn, 'search.index.lost')).toEqual([
        expect.stringMatching(/source=channels reason=rejected$/),
        expect.stringMatching(/source=programmes reason=rejected$/),
      ]);
    } finally {
      warn.mockRestore();
      workerMock.run.mockImplementation(run);
    }
  });

  it('runs one rebuild of a lost index for queries typed while it runs', async () => {
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Evening Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const run = workerMock.run.getMockImplementation()!;
    onTestFinished(() => { workerMock.run.mockImplementation(run); });
    let rejected = false;
    const held: Array<() => void> = [];
    let resets = 0;
    workerMock.run.mockImplementation(async (task: string, payload: unknown) => {
      const request = payload as SearchIndexRequest;
      if (!rejected && request.chunk?.source === 'programmes') {
        rejected = true;
        return { accepted: false };
      }
      if (rejected && request.reset) {
        resets++;
        await new Promise<void>(resolve => held.push(resolve));
      }
      return run(task, payload);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const view = mkSearch(mkHandlers());
      await view.open(null, 'report');
      await vi.waitFor(() => expect(held).toHaveLength(1));
      void view.setQuery('evening');
      void view.setQuery('evening report');
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(resets).toBe(1);
      expect((engineOf(view) as { workerIndexReady: boolean }).workerIndexReady).toBe(false);

      held.splice(0).forEach(release => release());
      await vi.waitFor(() => expect(container.querySelector('.search-program-row')?.textContent)
        .toContain('Evening Report'));
      expect(resets).toBe(1);
      expect((engineOf(view) as { workerIndexReady: boolean }).workerIndexReady).toBe(true);
      await view.setQuery('alpha');
      expect(container.textContent).toContain('Alpha');
      expect(resets).toBe(1);
    } finally {
      held.splice(0).forEach(release => release());
      warn.mockRestore();
      workerMock.run.mockImplementation(run);
    }
  });



  it('leaves the remote where it went while the catalog loaded', async () => {
    let finishVod!: (items: unknown[]) => void;
    catalogMock.loadAllVodStreams.mockReturnValue(new Promise((resolve) => { finishVod = resolve; }));
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const box = document.createElement('input');
    box.className = 'tab-bar-search-input';
    document.body.appendChild(box);
    const handlers = mkHandlers();
    handlers.onRevealTabBar.mockImplementation(() => box.focus());
    const view = mkSearch(handlers);
    Focus.setBase(() => view.focusScope);
    const opening = view.open(account);
    view.scheduleQuery('movie');
    view.focusFirstResult();
    await new Promise((resolve) => setTimeout(resolve, 50));
    box.blur();

    finishVod([vod('10', 'Movie One')]);
    await opening;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(handlers.onRevealTabBar).toHaveBeenCalledTimes(1);
    expect(handlers.onReleaseTabBar).not.toHaveBeenCalled();
    expect(container.querySelector('.catalog-tile.focused')).toBeNull();
    box.remove();
  });

  it('hands focus back to the search box when the query matches nothing', async () => {
    const { view, handlers } = await openWith({ vod: [vod('10', 'Movie One')] });
    await view.setQuery('zzz');
    view.focusFirstResult();
    expect(handlers.onRevealTabBar).toHaveBeenCalledTimes(1);
  });



  it('offers the indexes the worker built from IndexedDB records for storing', async () => {
    const source = [chan('Bravo'), chan('Alpha')];
    playlistMock.channels = [source[1]];
    cacheMock.records.set('playlist-cache|offer', { timestamp: 4, data: { channels: source } });
    playlistMock.getChannelCacheSource.mockReturnValue({
      record: { store: 'playlist-cache', key: 'offer', timestamp: 4 },
      length: 2,
      selection: new Uint32Array([1]),
    });

    await openWith();
    expect(persistMock).toHaveBeenCalledWith([
      expect.objectContaining({ key: `playlist-cache|offer|4|v${SEARCH_INDEX_FORMAT}`, prefix: 'playlist-cache|offer|' }),
    ], expect.any(Function));
  });

  describe('guide matching in the worker', () => {
    const url = 'http://host/epg.xml';
    afterEach(() => {
      epgMock.searchGuideSources.mockReturnValue(null);
      epgMock.searchMatchSample.mockReturnValue(['', 0]);
    });
    const later = (hours: number): number => Date.now() + hours * 3600000;

    function guideSetup(): { programmes: Record<string, Programme[]> } {
      const source = [chan('Bravo'), chan('Alpha')];
      playlistMock.channels = source;
      const programmes = {
        Alpha: [prog('Alpha Report', later(1), later(2))],
        Bravo: [prog('Bravo Morning', later(1), later(2)), prog('Bravo Report', later(2), later(3))],
      };
      epgMock.programmes = programmes;
      cacheMock.records.set('playlist-cache|k', { timestamp: 1, data: { channels: source } });
      cacheMock.records.set(`epg-cache|${url}`, {
        timestamp: 2,
        data: { channels: { Alpha: { name: 'Alpha' }, Bravo: { name: 'Bravo' } }, programmes },
      });
      playlistMock.getChannelCacheSource.mockReturnValue({
        record: { store: 'playlist-cache', key: 'k', timestamp: 1 },
        length: 2,
        selection: new Uint32Array([0, 1]),
      });
      epgMock.searchGuideSources.mockReturnValue([{
        url, kind: 'manual', playlistIds: [], record: { store: 'epg-cache', key: url, timestamp: 2 },
      }]);
      return { programmes };
    }

    it('lets the worker match the channels, and looks up only the programmes it shows', async () => {
      const { programmes } = guideSetup();
      epgMock.searchMatchSample.mockImplementation(((channel: { id: string }) =>
        [`${encodeURIComponent(url)}::${channel.id}`, programmes[channel.id].length]) as never);
      const { view, handlers } = await openWith();
      const requests = workerMock.run.mock.calls
        .filter(([task]) => task === 'search.index')
        .map(([, payload]) => payload as SearchIndexRequest);
      expect(requests.some(request => request.guideProgrammes)).toBe(true);
      expect(requests.some(request => request.cachedProgrammes || request.chunk?.source === 'programmes')).toBe(false);

      epgMock.findChannelId.mockClear();
      await view.setQuery('bravo report');
      const rows = Array.from(container.querySelectorAll('.search-program-row'));
      expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining('Bravo Report')]);
      expect(epgMock.findChannelId.mock.calls.length).toBeLessThanOrEqual(rows.length);

      await view.setQuery('alpha report');
      const row = container.querySelector<HTMLElement>('.search-program-row')!;
      expect(row.textContent).toContain('Alpha Report');
      (view as unknown as { nav: { focus(el: HTMLElement): void } }).nav.focus(row);
      view.handleAction('select');
      expect(handlers.onPlayChannel).not.toHaveBeenCalled();
      expect(reminderMock.add).toHaveBeenCalledWith(expect.objectContaining({ channelName: 'Alpha', title: 'Alpha Report' }));
    });


    function matchAll(programmes: Record<string, Programme[]>): void {
      epgMock.searchMatchSample.mockImplementation(((channel: { id: string }) =>
        [`${encodeURIComponent(url)}::${channel.id}`, programmes[channel.id].length]) as never);
    }

    it('shows no programme of a newer guide until it is matched again', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      // A guide refresh published; Search has not matched it yet.
      epgMock.programmes = {
        ...programmes,
        Bravo: [prog('Bravo Morning', later(1), later(2)), prog('Bravo Weather', later(2), later(3))],
      };
      await view.setQuery('bravo report');
      expect(container.querySelector('.search-program-row')).toBeNull();
    });

    it('rebuilds the programmes on the page once a result no longer matches the guide', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { view } = await openWith();
      // The shown guide lost a programme the worker indexed, under the same revision.
      epgMock.published = { ...programmes, Bravo: [prog('Bravo Report', later(2), later(3))] };
      await view.setQuery('bravo report');
      expect(diagEvents(warn, 'search.programmes.stale'))
        .toEqual([expect.stringMatching(/missed=1$/)]);
      await vi.waitFor(() =>
        expect(container.querySelector('.search-program-row')?.textContent).toContain('Bravo Report'));
    });

    it('reopens with a fresh index, matched on the page, after programme results went stale', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { view } = await openWith();
      epgMock.published = { ...programmes, Bravo: [prog('Bravo Report', later(2), later(3))] };
      await view.setQuery('bravo report');
      expect(diagEvents(warn, 'search.programmes.stale')).toHaveLength(1);
      // Closed before the page rebuilt the programmes.
      view.deactivate();
      workerMock.run.mockClear();
      await view.open(account);
      await indexReady(view);
      expect(diagEvents(info, 'search.index.ready').pop()).not.toContain('mode=reused');
      const requests = workerMock.run.mock.calls
        .filter(([task]) => task === 'search.index')
        .map(([, payload]) => payload as SearchIndexRequest);
      expect(requests.some(request => request.guideProgrammes)).toBe(false);
      await view.setQuery('bravo report');
      expect(container.querySelector('.search-program-row')?.textContent).toContain('Bravo Report');
    });


    it('waits for the newest session before a shared catalog load lands on the page', async () => {
      const view = mkSearch(mkHandlers());
      const internals = engineOf(view) as { catalogGate: Promise<unknown>; awaitCatalogGate(): Promise<void> };
      let first!: () => void;
      let second!: () => void;
      internals.catalogGate = new Promise<void>(resolve => { first = resolve; });
      let passed = false;
      void internals.awaitCatalogGate().then(() => { passed = true; });
      internals.catalogGate = new Promise<void>(resolve => { second = resolve; });
      first();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(passed).toBe(false);
      second();
      await vi.waitFor(() => expect(passed).toBe(true));
    });

    async function staleMiss(): Promise<{ view: Search; programmes: Record<string, Programme[]> }> {
      const { programmes } = guideSetup();
      matchAll(programmes);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { view } = await openWith();
      epgMock.published = { ...programmes, Bravo: [prog('Bravo Report', later(2), later(3))] };
      await view.setQuery('bravo report');
      await vi.waitFor(() =>
        expect(container.querySelector('.search-program-row')?.textContent).toContain('Bravo Report'));
      return { view, programmes };
    }

    it('keeps the results when an unchanged playlist lands after programme results went stale', async () => {
      const { view } = await staleMiss();
      const open = vi.spyOn(view, 'open');
      await view.refreshChannels();
      expect(open).not.toHaveBeenCalled();
      expect(container.querySelector('.search-program-row')?.textContent).toContain('Bravo Report');
    });

    it('forgets the stale verdict once the channel list it was for is replaced', async () => {
      const { view } = await staleMiss();
      const internals = engineOf(view) as { pageProgrammesFor: unknown };
      expect(internals.pageProgrammesFor).not.toBeNull();
      playlistMock.channels = [...playlistMock.channels];
      await view.refreshPrograms();
      expect(internals.pageProgrammesFor).toBeNull();
    });


    it('settles the programmes when the recovery that superseded the worker match fails', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      view.deactivate();
      epgMock.programmes = { ...programmes };
      const run = workerMock.run.getMockImplementation()!;
      onTestFinished(() => { workerMock.run.mockImplementation(run); });
      let release!: () => void;
      const released = new Promise<void>(resolve => { release = resolve; });
      let matching = false;
      let failed = false;
      let reset = false;
      let rejected = false;
      workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
        if (task === 'search.query' && !failed) {
          failed = true;
          throw new Error('worker query failed');
        }
        // The worker restarts mid-rebuild: it refuses the rebuild's channels.
        if (failed && task === 'search.index' && payload.reset) reset = true;
        if (reset && !rejected && payload.chunk?.source === 'channels') {
          rejected = true;
          return { accepted: false };
        }
        const result = await run(task, payload);
        if (task === 'search.index' && payload.guideProgrammes && !matching) {
          matching = true;
          await released;
        }
        return result;
      });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      void view.open(account, 'bravo report');
      await vi.waitFor(() => expect(rejected).toBe(true));
      release();
      await indexReady(view);
      await vi.waitFor(() => expect(container.textContent).toContain('Search failed. Try again.'));
    });

    it('carries a recovery on when a newer page program build replaces its own', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      const internals = engineOf(view) as {
        workerSession: number;
        collectProgramIndex(): Promise<boolean>;
        rebuildWorkerIndex(sessionId: number): Promise<boolean>;
      };
      vi.spyOn(internals, 'collectProgramIndex').mockResolvedValueOnce(false);
      expect(await internals.rebuildWorkerIndex(internals.workerSession)).toBe(true);
    });

    it('leaves the query to a newer program build that replaced this one', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      await view.setQuery('bravo');
      const engine = engineOf(view) as {
        buildProgramIndex(force: boolean, sessionId: number): Promise<boolean | null>;
      };
      vi.spyOn(engine, 'buildProgramIndex').mockResolvedValueOnce(null);
      const query = vi.spyOn(view as unknown as { startQuery(generation: number): Promise<void> }, 'startQuery');
      await view.refreshPrograms();
      expect(query).not.toHaveBeenCalled();
    });


    it('lets two callers that retry a replaced program build both finish', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      const internals = engineOf(view) as { collectProgramIndex(): Promise<boolean> };
      // Enough channels that each build takes several frames.
      playlistMock.channels = Array.from({ length: 20000 }, (_, i) => chan(i % 2 ? 'Alpha' : 'Bravo'));
      // As a channel repost and a recovery rebuild each retry a build that was replaced.
      const retrying = async (): Promise<void> => {
        while (!await internals.collectProgramIndex()) { /* retry */ }
      };
      const outcome = await Promise.race([
        Promise.all([retrying(), retrying()]).then(() => 'done'),
        new Promise(resolve => setTimeout(() => resolve('stuck'), 8000)),
      ]);
      view.deactivate();
      expect(outcome).toBe('done');
    });

    it('shows the newest guide when one programme refresh replaces another', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      await view.setQuery('bravo');
      epgMock.programmes = { ...programmes, Bravo: [prog('Bravo Interim', later(1), later(2))] };
      const first = view.refreshPrograms();
      epgMock.programmes = { ...programmes, Bravo: [prog('Bravo Latest', later(1), later(2))] };
      matchAll(epgMock.programmes);
      const second = view.refreshPrograms();
      await Promise.all([first, second]);
      await vi.waitFor(() => {
        const rows = Array.from(container.querySelectorAll('.search-program-row')).map(row => row.textContent);
        expect(rows.some(text => text?.includes('Bravo Latest'))).toBe(true);
        expect(rows.some(text => text?.includes('Bravo Interim'))).toBe(false);
      });
    });

    it('reuses the index on a reopen once the page rebuilt the stale programmes', async () => {
      const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { view } = await staleMiss();
      view.deactivate();
      await view.open(account);
      expect(diagEvents(info, 'search.index.ready').pop()).toContain('mode=reused');
    });

    it('drops a recovery whose page program index Search closed before it was built', async () => {
      const { programmes } = guideSetup();
      matchAll(programmes);
      const { view } = await openWith();
      const internals = engineOf(view) as {
        workerSession: number;
        workerIndexReady: boolean;
        rebuildWorkerIndex(sessionId: number): Promise<boolean>;
      };
      view.deactivate();
      expect(await internals.rebuildWorkerIndex(internals.workerSession)).toBe(false);
      expect(internals.workerIndexReady).toBe(false);
    });


    it('builds the program index on the page when the worker disagrees with its samples', async () => {
      guideSetup();
      epgMock.searchMatchSample.mockReturnValue([`${encodeURIComponent(url)}::Alpha`, 9]);
      const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { view } = await openWith();
      expect(diagEvents(info, 'search.worker.cache.fallback'))
        .toEqual([expect.stringMatching(/source=programmes reason=sample_mismatch$/)]);
      await view.setQuery('bravo report');
      expect(container.querySelector('.search-program-row')?.textContent).toContain('Bravo Report');
    });
  });

  it('posts the documents a stale IndexedDB record cannot provide', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    epgMock.programmes = {
      Alpha: [prog('Evening Report', Date.now() + 3600000, Date.now() + 7200000)],
    };
    cacheMock.records.set('playlist-cache|stale', { timestamp: 9, data: { channels: [channel] } });
    playlistMock.getChannelCacheSource.mockReturnValue({
      record: { store: 'playlist-cache', key: 'stale', timestamp: 1 },
      length: 1,
      selection: new Uint32Array([0]),
    });
    epgMock.programmeCacheOrigin.mockReturnValue({ url: 'http://host/stale.xml', id: 'Alpha', timestamp: 2 });

    const { view } = await openWith();
    const posted = workerMock.run.mock.calls
      .filter(([task]) => task === 'search.index')
      .map(([, payload]) => payload as SearchIndexRequest);
    expect(posted.some(request => request.chunk?.source === 'channels'
      && request.chunk.documents?.length === 1)).toBe(true);
    expect(posted.some(request => request.chunk?.source === 'programmes'
      && request.chunk.documents?.length === 1)).toBe(true);
    expect(diagEvents(info, 'search.worker.cache.fallback')).toEqual([
      expect.stringMatching(/source=channels reason=record_changed$/),
      expect.stringMatching(/source=programmes reason=\w+$/),
    ]);
    expect(diagEvents(info, 'search.index.ready')[0]).toContain('mode=fallback');

    await view.setQuery('report');
    expect(container.querySelector('.search-program-row')?.textContent).toContain('Evening Report');
    info.mockRestore();
  });

  it('searches EPG program metadata and shows its channel and airtime', async () => {
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    epgMock.programmes = { Alpha: [prog('Evening Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const { view } = await openWith();
    await view.setQuery('report');
    const row = container.querySelector('.search-program-row');
    expect(row?.textContent).toContain('Evening Report');
    expect(row?.textContent).toContain('Alpha');
    expect(row?.textContent).toContain('Set reminder');
  });

  it('lets overlapping chunked program posts take turns instead of colliding', async () => {
    const total = CONFIG.SEARCH.INDEX_CHUNK_SIZE * 2 + 5;
    const start = Date.now() + 3600000;
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = {
      Alpha: Array.from({ length: total }, (_, i) => prog(`Show ${i}`, start + i * 60000, start + (i + 1) * 60000)),
    };
    const view = mkSearch(mkHandlers());
    await view.open(null);
    await indexReady(view);
    const internals = engineOf(view) as {
      workerSession: number;
      postSource(sessionId: number, source: string, total: number, at: (i: number) => string[]): Promise<boolean>;
    };
    const sessionId = internals.workerSession;
    const older = internals.postSource(sessionId, 'programmes', total, i => [`Old ${i}`]);
    const newer = internals.postSource(sessionId, 'programmes', total, i => [`Show ${i}`]);

    expect(await Promise.all([older, newer])).toEqual([true, true]);
    await view.setQuery(`show ${total - 1}`);
    expect(container.querySelector('.search-program-row')?.textContent).toContain(`Show ${total - 1}`);
  });

  it('runs a query typed while preparing once a program post is rejected', async () => {
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Evening Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const run = workerMock.run.getMockImplementation()!;
    onTestFinished(() => { workerMock.run.mockImplementation(run); });
    let rejected = false;
    workerMock.run.mockImplementation(async (task: string, payload: unknown) => {
      if (!rejected && (payload as SearchIndexRequest).chunk?.source === 'programmes') {
        rejected = true;
        return { accepted: false };
      }
      return run(task, payload);
    });
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const view = mkSearch(mkHandlers());
      await view.open(null, 'report');
      await vi.waitFor(() => expect(container.querySelector('.search-program-row')?.textContent)
        .toContain('Evening Report'));
      expect(container.textContent).not.toContain('Preparing search…');
      expect(diagEvents(warn, 'search.index.lost'))
        .toEqual([expect.stringMatching(/source=programmes reason=rejected$/)]);
      expect(diagEvents(info, 'search.index.ready')).toEqual([expect.stringContaining('mode=lost')]);
      expect(diagEvents(info, 'search.worker.recovery.completed'))
        .toEqual([expect.stringContaining('reason=lost')]);
      warn.mockRestore();
      info.mockRestore();
    } finally {
      workerMock.run.mockImplementation(run);
    }
  });



  it('recovers program results when a refresh loses its worker post', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith();
    await view.setQuery('report');
    epgMock.programmes = { Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const run = workerMock.run.getMockImplementation()!;
    onTestFinished(() => { workerMock.run.mockImplementation(run); });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let crashed = false;
    workerMock.run.mockImplementation(async (task: string, payload: unknown) => {
      if (!crashed && (payload as SearchIndexRequest).chunk?.source === 'programmes') {
        crashed = true;
        throw new Error('worker crashed');
      }
      return run(task, payload);
    });
    try {
      await view.refreshPrograms();
      await vi.waitFor(() => expect(container.querySelector('.search-program-row')?.textContent)
        .toContain('Late Report'));
    } finally {
      workerMock.run.mockImplementation(run);
      error.mockRestore();
    }
  });

  it('refreshes program results when EPG finishes loading after Search opens', async () => {
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    const { view } = await openWith();
    await view.setQuery('report');
    expect(container.querySelector('.search-program-row')).toBeNull();

    epgMock.programmes = { Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)] };
    await view.refreshPrograms();
    expect(container.querySelector('.search-program-row')?.textContent).toContain('Late Report');
  });

  it('keeps the focused program row while a guide refresh reruns the query', async () => {
    playlistMock.channels = [chan('Alpha')];
    epgMock.programmes = { Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)] };
    const { view } = await openWith();
    Focus.setBase(() => view.focusScope);
    await view.setQuery('report');
    view.focusFirstResult();
    Focus.flush();
    const row = (): Element | null => container.querySelector('.search-program-row.focused');
    const key = row()?.getAttribute('data-key');
    expect(key).toBeTruthy();

    const hold = holdWorkerTask(task => task === 'search.query');
    try {
      const refresh = view.refreshPrograms();
      await vi.waitFor(() => expect(hold.held).toBe(true));
      Focus.flush();
      expect(row()?.getAttribute('data-key')).toBe(key);
      hold.release();
      await refresh;
    } finally {
      hold.restore();
    }
    Focus.flush();
    expect(view.focusScope.focusKey).toBe(key);
    expect(row()?.getAttribute('data-key')).toBe(key);
  });








  it('lets go of a guide replaced while Search is closed, then finds the new one', async () => {
    playlistMock.channels = [chan('Alpha')];
    const replaced = prog('Old Report', Date.now() + 3600000, Date.now() + 7200000);
    epgMock.programmes = { Alpha: [replaced] };
    const { view } = await openWith();
    await view.setQuery('report');
    expect(container.querySelector('.search-program-row')?.textContent).toContain('Old Report');
    view.deactivate();

    epgMock.programmes = { Alpha: [prog('New Report', Date.now() + 3600000, Date.now() + 7200000)] };
    await view.refreshPrograms();

    expect(retains(view, replaced)).toBe(false);
    await view.open(account);
    await indexReady(view);
    await view.setQuery('report');
    const rows = Array.from(container.querySelectorAll('.search-program-row'), row => row.textContent);
    expect(rows).toEqual([expect.stringContaining('New Report')]);
  });

  it('lets go of a replaced guide when Search closed while rebuilding its index', async () => {
    playlistMock.channels = [chan('Alpha')];
    const replaced = prog('Old Report', Date.now() + 3600000, Date.now() + 7200000);
    epgMock.programmes = { Alpha: [replaced] };
    const { view } = await openWith();
    await view.setQuery('report');
    view.deactivate();
    // An idle worker was stopped, so the reopen rebuilds; it closes mid-build.
    workerMock.terminate();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && payload.chunk?.source === 'channels');
    try {
      const reopening = view.open(account, 'report');
      await vi.waitFor(() => expect(hold.held).toBe(true));
      view.deactivate();
      hold.release();
      await reopening;
      await new Promise(resolve => setTimeout(resolve, 0));
    } finally {
      hold.release();
      hold.restore();
    }

    epgMock.programmes = { Alpha: [prog('New Report', Date.now() + 3600000, Date.now() + 7200000)] };
    await view.refreshPrograms();

    expect(retains(view, replaced)).toBe(false);
    await view.open(account);
    await indexReady(view);
    await view.setQuery('report');
    const rows = Array.from(container.querySelectorAll('.search-program-row'), row => row.textContent);
    expect(rows).toEqual([expect.stringContaining('New Report')]);
  });

  it('keeps its index for a reopen while the guide and channels stay the same', async () => {
    playlistMock.channels = [chan('Alpha')];
    const kept = prog('Late Report', Date.now() + 3600000, Date.now() + 7200000);
    epgMock.programmes = { Alpha: [kept] };
    const { view } = await openWith();
    await view.setQuery('report');
    view.deactivate();

    await view.refreshPrograms();

    expect(retains(view, kept)).toBe(true);
  });

  it('refreshes a query typed while the initial program index is building', async () => {
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    epgMock.programmes = {
      Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)],
    };
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const view = mkSearch(mkHandlers());

    const opening = view.open(account);
    await view.setQuery('report');
    await opening;

    expect(container.querySelector('.search-program-row')?.textContent)
      .toContain('Late Report');
  });

  it('does not build the program index until Search opens', async () => {
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    epgMock.programmes = {
      Alpha: [prog('Late Report', Date.now() + 3600000, Date.now() + 7200000)],
    };
    const view = mkSearch(mkHandlers());

    await view.refreshPrograms();
    expect(epgMock.findChannelId).not.toHaveBeenCalled();

    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    await view.open(null);
    expect(epgMock.findChannelId).toHaveBeenCalledWith(channel);
  });








  it('toggles a reminder for a future program', async () => {
    const now = Date.now();
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    epgMock.programmes = { Alpha: [prog('Future Report', now + 60000, now + 120000)] };
    const { view } = await openWith();
    await view.setQuery('future');
    const row = container.querySelector('.search-program-row') as HTMLElement;
    row.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    view.handleAction('select');
    expect(reminderMock.add).toHaveBeenCalledWith(expect.objectContaining({
      channelName: 'Alpha',
      title: 'Future Report',
    }));
    expect(storageMock.addSearchHistory).not.toHaveBeenCalled();
  });


  it('shows a no-results message when nothing matches', async () => {
    const { view } = await openWith();
    await view.setQuery('zzz');
    expect(container.textContent).toContain('No results');
  });

  it('focusFirstResult moves focus into the first result (tab bar handoff)', async () => {
    playlistMock.channels = [chan('Channel One')];
    const { view } = await openWith();
    Focus.setBase(() => view.focusScope);
    await view.setQuery('one');
    view.focusFirstResult();
    Focus.flush();
    expect(container.querySelector('.catalog-tile.focused')).not.toBeNull();
  });

  it('reveals the tab bar when Up cannot move within the view', async () => {
    const { view, handlers } = await openWith();
    view.handleAction('up');
    expect(handlers.onRevealTabBar).toHaveBeenCalled();
  });

  it('goes back to Live from Search', async () => {
    const { view, handlers } = await openWith();
    view.handleAction('back');
    expect(handlers.onBack).toHaveBeenCalled();
  });




  it('does not retain the previous account catalog when the next load fails', async () => {
    const { view } = await openWith({ vod: [vod('v1', 'Alpha Movie')] });
    const a2: PlaylistEntry = {
      id: 'a2',
      name: 'A2',
      url: 'http://host/a',
      source: 'xtream',
      xtream: { username: 'u2', password: 'p2' },
    };
    catalogMock.loadAllVodStreams.mockRejectedValue(new Error('failed'));
    catalogMock.loadAllSeries.mockRejectedValue(new Error('failed'));

    await view.open(a2);
    await indexReady(view);
    await view.setQuery('movie');

    expect(container.textContent).not.toContain('Alpha Movie');
  });

});

describe('Search (M3U-only, no account)', () => {
  async function openM3U() {
    const handlers = mkHandlers();
    const view = mkSearch(handlers);
    await view.open(null);
    return { view, handlers };
  }

  it('does not load a catalog for an M3U-only account', async () => {
    await openM3U();
    expect(catalogMock.loadAllVodStreams).not.toHaveBeenCalled();
    expect(catalogMock.loadAllSeries).not.toHaveBeenCalled();
  });

  it('renders channel results as the tile rail, with initials for a missing logo', async () => {
    playlistMock.channels = [chan('Alpha News'), chan('Beta News')];
    playlistMock.indexOf.mockImplementation((ch: { name: string }) => (ch.name === 'Alpha News' ? 0 : 1));
    const { view } = await openM3U();
    await view.setQuery('news');
    const rail = container.querySelector('.search-channel-rail');
    expect(rail?.querySelectorAll('.search-channel-tile').length).toBe(2);
    expect(rail?.closest('.catalog-rail')?.querySelector('.catalog-rail-title')?.textContent).toBe('Channels');
    expect(Array.from(rail?.querySelectorAll('.catalog-poster-empty') ?? [], el => el.textContent).sort())
      .toEqual(['A', 'B']);
    const cells = container.querySelectorAll<HTMLElement>('.search-virtual-rail-cell');
    expect(cells[0].style.left).toBe('0px');
    expect(cells[1].style.left).toBe('300px');
  });

  it('shows the active programme title and progress bar on a channel card when EPG has one', async () => {
    const now = Date.now();
    playlistMock.channels = [chan('Alpha News'), chan('Beta News')];
    playlistMock.indexOf.mockImplementation((ch: { name: string }) => (ch.name === 'Alpha News' ? 0 : 1));
    epgMock.getNowPlaying.mockImplementation((id: string) => (
      id === 'Alpha News'
        ? prog('<b>Evening</b> Journal', now - 30 * 60_000, now + 30 * 60_000)
        : null
    ));
    const { view } = await openM3U();
    await view.setQuery('news');
    const alpha = container.querySelector<HTMLElement>('.search-channel-tile[data-key="ch:0"]')!;
    const beta = container.querySelector<HTMLElement>('.search-channel-tile[data-key="ch:1"]')!;
    expect(alpha.querySelector('.search-channel-now')?.textContent).toBe('<b>Evening</b> Journal');
    expect(alpha.querySelector('.search-channel-now b')).toBeNull();
    const fill = alpha.querySelector<HTMLElement>('.search-channel-progress-fill');
    expect(fill).not.toBeNull();
    const pct = parseInt(fill!.style.width, 10);
    expect(pct).toBeGreaterThanOrEqual(45);
    expect(pct).toBeLessThanOrEqual(55);
    expect(beta.querySelector('.search-channel-now')).toBeNull();
    expect(beta.querySelector('.search-channel-progress')).toBeNull();
  });

  it('plays a channel tile on select', async () => {
    playlistMock.channels = [chan('Alpha News')];
    playlistMock.indexOf.mockReturnValue(3);
    const { view, handlers } = await openM3U();
    await view.setQuery('news');
    const row = container.querySelector('.search-channel-tile') as HTMLElement;
    row.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    view.handleAction('select');
    expect(handlers.onPlayChannel).toHaveBeenCalledWith(3);
  });

  it('plays a channel tile on a pointer click', async () => {
    playlistMock.channels = [chan('Alpha News')];
    playlistMock.indexOf.mockReturnValue(5);
    const { handlers, view } = await openM3U();
    await view.setQuery('news');
    const row = container.querySelector('.search-channel-tile') as HTMLElement;
    const orig = document.elementFromPoint;
    document.elementFromPoint = () => row;
    container.dispatchEvent(new MouseEvent('click', { clientX: 100, clientY: 50, bubbles: true }));
    document.elementFromPoint = orig;
    expect(handlers.onPlayChannel).toHaveBeenCalledWith(5);
  });
});

// [M6 declutter] Retired worker-held catalog records, AI program translation, and AI search
// describe blocks removed; Search indexes local Channels + EPG Programmes only.
describe('Search M6 declutter', () => {
  it('ignores an Xtream account and never loads VOD/series catalogs, AI ask UI, or translations', async () => {
    playlistMock.channels = [chan('Alpha News')];
    epgMock.programmes = { Alpha: [prog('Evening Report', Date.now() + 3600_000, Date.now() + 7200_000)] };
    llmMock.isReady.mockReturnValue(true);
    const view = mkSearch(mkHandlers());
    await view.open(account, 'alpha');
    await indexReady(view);
    await view.setQuery('alpha');
    expect(catalogMock.loadAllVodStreams).not.toHaveBeenCalled();
    expect(catalogMock.loadAllSeries).not.toHaveBeenCalled();
    expect(container.querySelector('[data-search-virtual="movies"]')).toBeNull();
    expect(container.querySelector('[data-search-virtual="series"]')).toBeNull();
    expect(container.querySelector('[data-search-ask]')).toBeNull();
    expect(container.querySelector('.search-expanded')).toBeNull();
    expect(translateMock).not.toHaveBeenCalled();
  });
});

describe('SearchSession', () => {
  function mkHost(calls: string[]): SearchSessionHost {
    return {
      expansion: { alternativesFor: () => undefined, settledOn: () => false },
      indexChanged: (wasPartial, settled) => { calls.push(`index partial=${String(wasPartial)} settled=${String(settled)}`); },
      catalogSettled: () => { calls.push('catalog'); },
      catalogRefreshed: async () => { calls.push('catalogRefreshed'); },
      programmesRefreshed: async () => { calls.push('programmesRefreshed'); },
      channelsRefreshed: (reindexed) => { calls.push(`channels reindexed=${String(reindexed)}`); },
      reopen: async () => { calls.push('reopen'); },
      released: () => { calls.push('released'); },
    };
  }

  const sessions: SearchSession[] = [];
  afterEach(() => {
    for (const session of sessions.splice(0)) session.dispose();
  });

  function mkSession(calls: string[]): SearchSession {
    const session = new SearchSession(mkHost(calls), 'search');
    sessions.push(session);
    return session;
  }

  it('reports channels, then programs, then the catalog, and settles the catalog once a session', async () => {
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockResolvedValue([vod('1', 'Alpha Movie')]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const calls: string[] = [];
    const session = mkSession(calls);
    expect(session.prepare(account)).toBe(false);
    await session.start('alpha');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    expect(calls).toEqual([
      'index partial=false settled=false',
      'index partial=true settled=false',
      'index partial=true settled=true',
      'catalog',
    ]);

  });

  it('settles the catalog of only the newest session when an older load lands late', async () => {
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    let release!: () => void;
    catalogMock.syncAllVodStreams.mockImplementationOnce(
      () => new Promise(resolve => { release = () => resolve(null); }),
    );
    const calls: string[] = [];
    const session = mkSession(calls);
    session.prepare(account);
    await session.start('alpha');
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(calls).not.toContain('catalog');

    session.invalidateCatalog();
    session.prepare(account);
    await session.start('alpha');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.filter(call => call === 'catalog')).toEqual(['catalog']);
    expect(calls[calls.length - 1]).toBe('catalog');
  });

  it('reports nothing for sources that settle after the session closed', async () => {
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const calls: string[] = [];
    const session = mkSession(calls);
    session.prepare(account);
    const started = session.start('');
    session.deactivate();
    await started;
    await vi.waitFor(() => expect(session.catalogLoading).toBe(false));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toEqual([]);
  });

  it('releases its worker session when it leaves the index for good, not when it closes', async () => {
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const releases = (): unknown[] => workerMock.run.mock.calls
      .filter(([task]) => task === 'search.release')
      .map(([, payload]) => payload);
    const session = mkSession([]);
    session.prepare(account);
    await session.start('');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    const indexed = session.session;
    workerMock.run.mockClear();

    session.deactivate();
    expect(releases()).toEqual([]);
    session.invalidateCatalog();
    expect(releases()).toEqual([{ owner: 'search', sessionId: indexed }]);
    expect(await workerMock.run('search.query', {
      owner: 'search', sessionId: indexed, query: 'alpha', limit: 10, includeCatalog: false,
    })).toBeNull();

    session.prepare(account);
    await session.start('');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    const reopened = session.session;
    workerMock.run.mockClear();
    session.dispose();
    expect(releases()).toEqual([{ owner: 'search', sessionId: reopened }]);
  });

  function releasesPosted(): unknown[] {
    return workerMock.run.mock.calls
      .filter(([task]) => task === 'search.release')
      .map(([, payload]) => payload);
  }

  async function indexedSession(): Promise<SearchSession> {
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    const session = mkSession([]);
    session.prepare(account);
    await session.start('');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    workerMock.run.mockClear();
    return session;
  }

  it('releases a worker session whose reset an abandoned open is still waiting for', async () => {
    playlistMock.channels = [chan('Alpha')];
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    // A running worker, which the real client starts as the reset is sent.
    workerMock.restart();
    const hold = holdWorkerTask((task, payload) => task === 'search.index' && !!payload.reset);
    try {
      const session = mkSession([]);
      session.prepare(account);
      void session.start('');
      await vi.waitFor(() => expect(hold.held).toBe(true));
      const sent = session.session;
      session.abandon();
      expect(releasesPosted()).toEqual([{ owner: 'search', sessionId: sent }]);
    } finally {
      hold.release();
      hold.restore();
    }
  });

  it('releases its worker session when a closed session lets its programs go', async () => {
    const session = await indexedSession();
    const indexed = session.session;
    session.deactivate();
    epgMock.programmes = { Alpha: [] };
    await session.refreshPrograms();
    expect(releasesPosted()).toEqual([{ owner: 'search', sessionId: indexed }]);
  });

  it('posts no release to a worker that replaced the one holding its session', async () => {
    const session = await indexedSession();
    workerMock.restart();
    session.invalidateCatalog();
    expect(releasesPosted()).toEqual([]);
  });

  it('stops its catalog load and refresh subscription once disposed', async () => {
    const unsubscribe = vi.fn();
    catalogMock.onCatalogListRefreshed.mockReturnValueOnce(unsubscribe);
    let signal: AbortSignal | undefined;
    catalogMock.syncAllVodStreams.mockImplementation((_account: unknown, loadSignal: AbortSignal) => {
      signal = loadSignal;
      return new Promise(() => undefined);
    });
    playlistMock.channels = [chan('Alpha')];
    const session = new SearchSession(mkHost([]), 'search');
    session.prepare(account);
    void session.start('');
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(SearchCatalogSources.loadingOther(session, 'x2')).toBe(true);

    session.dispose();
    expect(signal!.aborted).toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(SearchCatalogSources.loadingOther(session, 'x2')).toBe(false);
    expect(workerMock.retain.mock.results[0].value).toHaveBeenCalledTimes(1);

    workerMock.retain.mockClear();
    expect(session.prepare(account)).toBe(false);
    await session.start('');
    expect(workerMock.retain).not.toHaveBeenCalled();
    expect(session.active).toBe(false);
  });

  it('aborts its finished catalog load\'s signal once it leaves, so no stale list\'s refresh loads for it', async () => {
    let signal: AbortSignal | undefined;
    catalogMock.syncAllVodStreams.mockImplementation(async (_account: unknown, loadSignal: AbortSignal) => {
      signal = loadSignal;
      return null;
    });
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    playlistMock.channels = [chan('Alpha')];
    const session = mkSession([]);
    session.prepare(account);
    await session.start('');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    await vi.waitFor(() => expect(SearchCatalogSources.loadingOther(session, 'x2')).toBe(false));
    expect(signal!.aborted).toBe(false);
    session.deactivate();
    expect(signal!.aborted).toBe(true);
    session.dispose();
  });

  it('keeps the other list\'s refresh allowed when one list\'s refresh lands while Search stays open', async () => {
    const seriesSignals: AbortSignal[] = [];
    catalogMock.syncAllVodStreams.mockResolvedValue(null);
    catalogMock.syncAllSeries.mockImplementation(async (_account: unknown, loadSignal: AbortSignal) => {
      seriesSignals.push(loadSignal);
      return null;
    });
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
    playlistMock.channels = [chan('Alpha')];
    const session = mkSession([]);
    session.prepare(account);
    await session.start('');
    await vi.waitFor(() => expect(session.pendingIndex).toBeNull());
    await vi.waitFor(() => expect(SearchCatalogSources.loadingOther(session, 'x2')).toBe(false));
    const lent = seriesSignals[0];
    const listeners = catalogMock.onCatalogListRefreshed.mock.calls;
    const refreshed = listeners[listeners.length - 1][0];

    refreshed('x1|vod_all', true);
    await vi.waitFor(() => expect(seriesSignals.length).toBe(2));
    expect(lent.aborted).toBe(false);

    session.prepare({ ...account, id: 'x2' });
    expect(lent.aborted).toBe(true);
    session.dispose();
  });
});

describe('Search open', () => {
  afterEach(() => {
    for (const view of openViews.splice(0)) view.deactivate();
  });

  it('rejects, rather than throws, when opening fails before the index build', async () => {
    const view = mkSearch(mkHandlers());
    vi.spyOn(engineOf(view) as { prepare(account: PlaylistEntry | null): boolean }, 'prepare')
      .mockImplementation(() => { throw new Error('boom'); });
    let opened: Promise<void> | undefined;
    expect(() => { opened = view.open(account); }).not.toThrow();
    await expect(opened).rejects.toThrow('boom');
  });
});

describe('Search resume', () => {
  const hour = 60 * 60 * 1000;
  const preparing = () => container.querySelector('.search-results .search-empty')?.textContent;

  async function shownFor(query: string) {
    const now = Date.now();
    playlistMock.channels = [chan('ch1')];
    epgMock.programmes = { ch1: [prog('Alpha Show', now + hour, now + 2 * hour)] };
    const { view } = await openWith();
    await view.setQuery(query);
    expect(container.textContent).toContain('Alpha Show');
    return view;
  }

  it('searches again, showing no stale results, when the guide changed while away', async () => {
    const view = await shownFor('alpha');
    view.deactivate();
    const now = Date.now();
    epgMock.programmes = { ch1: [prog('Alpha Late', now + 3 * hour, now + 4 * hour)] };
    await view.refreshPrograms();

    const resumed = view.resume(account);
    expect(container.textContent).not.toContain('Alpha Show');
    expect(preparing()).toBe('Preparing search…');
    await resumed;
    await indexReady(view);
    await vi.waitFor(() => expect(container.textContent).toContain('Alpha Late'));
    expect(container.textContent).not.toContain('Alpha Show');
  });

  it('searches again, showing no stale results, when concealment changed while away', async () => {
    const view = await shownFor('alpha');
    view.deactivate();
    view.invalidateCatalog();

    const resumed = view.resume(account);
    expect(container.querySelector('.search-program-row')).toBeNull();
    expect(preparing()).toBe('Preparing search…');
    await resumed;
    await indexReady(view);
    await vi.waitFor(() => expect(container.textContent).toContain('Alpha Show'));
  });

  it('runs the query again when it resumes on a reused index with nothing shown', async () => {
    playlistMock.channels = [chan('Alpha')];
    const { view } = await openWith();
    await view.setQuery('zulu');
    expect(container.textContent).toContain('No results found.');
    view.deactivate();

    await view.resume(account);
    await vi.waitFor(() => expect(container.querySelector('.search-view')?.getAttribute('data-search-pending')).toBe('false'));
    await vi.waitFor(() => expect(container.textContent).toContain('No results found.'));
  });

  it('focuses the first new result when it resumes from scratch after the remote was on one', async () => {
    const view = await shownFor('alpha');
    Focus.setBase(() => view.focusScope);
    view.focusFirstResult();
    Focus.flush();
    expect(container.querySelector('.search-program-row.focused')).not.toBeNull();
    view.deactivate();
    view.invalidateCatalog();

    await view.resume(account);
    await indexReady(view);
    await vi.waitFor(() => {
      Focus.flush();
      expect(container.querySelector('.search-program-row.focused')).not.toBeNull();
    });
  });

  // Two shows, the remote on the given row, then Search left and its results
  // cleared, so resuming rebuilds them from scratch.
  async function leftFromRow(row: number) {
    const now = Date.now();
    playlistMock.channels = [chan('ch1')];
    epgMock.programmes = { ch1: [
      prog('Alpha Show', now + hour, now + 2 * hour),
      prog('Alpha Late', now + 3 * hour, now + 4 * hour),
    ] };
    const { view, handlers } = await openWith();
    await view.setQuery('alpha');
    Focus.setBase(() => view.focusScope);
    const nav = (view as unknown as { nav: { focus(el: HTMLElement): void; focused: HTMLElement | null } }).nav;
    nav.focus(container.querySelectorAll<HTMLElement>('.search-program-row')[row]);
    Focus.flush();
    const key = view.focusScope.focusKey;
    view.deactivate();
    view.invalidateCatalog();
    return { view, handlers, nav, key };
  }

  for (const action of ['down', 'left'] as const) {
    it(`keeps waiting for results when ${action} is pressed while a resumed Search rebuilds`, async () => {
      const { view, handlers } = await leftFromRow(0);
      const resumed = view.resume(account);
      view.handleAction(action);
      await resumed;
      await indexReady(view);
      await vi.waitFor(() => {
        Focus.flush();
        expect(container.querySelector('.search-program-row.focused')).not.toBeNull();
      });
      expect(handlers.onRevealTabBar).not.toHaveBeenCalled();
    });
  }

  it('gives up the focus it waited for once the keys left Search', async () => {
    const { view, nav } = await leftFromRow(0);
    const resumed = view.resume(account);
    Focus.setBase(() => null);
    await resumed;
    await indexReady(view);
    await vi.waitFor(() => expect(container.querySelector('.search-program-row')).not.toBeNull());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(nav.focused && container.contains(nav.focused)).toBeFalsy();
  });

  it('drops the focus it waited for when Search opens again on a new query', async () => {
    const { view, handlers } = await leftFromRow(0);
    void view.resume(account);
    await view.open(account);
    await indexReady(view);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(handlers.onRevealTabBar).not.toHaveBeenCalled();
  });

  it('focuses the result the remote was on again when it resumes from scratch', async () => {
    const { view, key } = await leftFromRow(1);
    expect(key).toMatch(/^p:/);
    await view.resume(account);
    await indexReady(view);
    await vi.waitFor(() => {
      Focus.flush();
      expect(container.querySelector('.search-program-row.focused')?.getAttribute('data-key')).toBe(key);
    });
  });


  it('focuses the channel the remote was on again after a reload moved it', async () => {
    playlistMock.channels = [chan('Alpha One'), chan('Alpha Two')];
    playlistMock.indexOf.mockImplementation((channel: { name: string }) => playlistMock.channels.indexOf(channel));
    const { view } = await openWith();
    await view.setQuery('alpha');
    Focus.setBase(() => view.focusScope);
    const nav = (view as unknown as { nav: { focus(el: HTMLElement): void } }).nav;
    nav.focus(container.querySelector<HTMLElement>('.search-channel-tile[data-key="ch:1"]')!);
    Focus.flush();
    view.deactivate();
    // A reload puts the other match where the focused one was.
    playlistMock.channels = [chan('Alpha Two'), chan('Alpha One')];

    await view.resume(account);
    await indexReady(view);
    await vi.waitFor(() => {
      Focus.flush();
      const focused = container.querySelector('.search-channel-tile.focused');
      expect(focused?.textContent).toContain('Alpha Two');
      expect(focused?.getAttribute('data-key')).toBe('ch:0');
    });
  });

  it('hands the keys back once a resumed Search has waited too long', async () => {
    const { view, handlers } = await leftFromRow(0);
    const settings = CONFIG.SEARCH as unknown as { RESUME_FOCUS_WAIT_MS: number };
    const wait = settings.RESUME_FOCUS_WAIT_MS;
    settings.RESUME_FOCUS_WAIT_MS = 50;
    onTestFinished(() => { settings.RESUME_FOCUS_WAIT_MS = wait; });
    const originalRun = workerMock.run.getMockImplementation()!;
    // The rebuild never answers.
    workerMock.run.mockImplementation((task: string, payload: unknown) =>
      task === 'search.index' ? new Promise(() => undefined) : originalRun(task, payload));
    onTestFinished(() => { workerMock.run.mockImplementation(originalRun); });

    void view.resume(account);
    view.handleAction('down');
    expect(handlers.onRevealTabBar).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 100));
    view.handleAction('down');
    expect(handlers.onRevealTabBar).toHaveBeenCalled();
  });

  it('reports a resume that fails and shows none of the results it kept', async () => {
    const view = await shownFor('alpha');
    view.deactivate();
    vi.spyOn(engineOf(view) as { prepare(account: PlaylistEntry | null): boolean }, 'prepare')
      .mockImplementation(() => { throw new Error('boom'); });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await view.resume(account);
    expect(diagEvents(error, 'search.resume.failed')).toEqual([expect.stringContaining('mode=kept')]);
    expect(container.querySelector('.search-program-row')).toBeNull();
  });

  it('focuses the copy of a channel the remote was on, not another copy with its name', async () => {
    const copy = (token: string, name = 'Alpha') => ({ ...chan(name), url: `http://host/a?token=${token}` });
    playlistMock.channels = [copy('1'), copy('2')];
    playlistMock.indexOf.mockImplementation((channel: { name: string }) => playlistMock.channels.indexOf(channel));
    const { view } = await openWith();
    await view.setQuery('alpha');
    Focus.setBase(() => view.focusScope);
    const nav = (view as unknown as { nav: { focus(el: HTMLElement): void } }).nav;
    nav.focus(container.querySelector<HTMLElement>('.search-channel-tile[data-key="ch:1"]')!);
    Focus.flush();
    view.deactivate();
    playlistMock.channels = [copy('1'), { ...chan('Alpha Beta') }, copy('2')];

    await view.resume(account);
    await indexReady(view);
    await vi.waitFor(() => {
      Focus.flush();
      expect(container.querySelector('.search-channel-tile.focused')?.getAttribute('data-key')).toBe('ch:2');
    });
  });

  it('lets go of a resume that failed after holding the worker, and tries again on the next', async () => {
    const view = await shownFor('alpha');
    view.deactivate();
    workerMock.terminate();
    const engine = engineOf(view) as { start(query: string): Promise<void> };
    const start = vi.spyOn(engine, 'start').mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const holds = workerMock.retain.mock.results.length;

    await view.resume(account);
    expect(workerMock.retain.mock.results.length).toBe(holds + 1);
    expect(workerMock.retain.mock.results[holds].value).toHaveBeenCalled();
    expect(view.active).toBe(false);
    expect(container.textContent).not.toContain('Preparing search…');

    start.mockRestore();
    await view.resume(account);
    await indexReady(view);
    await vi.waitFor(() => expect(container.textContent).toContain('Alpha Show'));
  });

  it('posts nothing more of an index once Search closes in the middle of posting it', async () => {
    const settings = CONFIG.SEARCH as unknown as { INDEX_CHUNK_SIZE: number };
    const size = settings.INDEX_CHUNK_SIZE;
    settings.INDEX_CHUNK_SIZE = 1;
    onTestFinished(() => { settings.INDEX_CHUNK_SIZE = size; });
    playlistMock.channels = [chan('Alpha'), chan('Bravo'), chan('Charlie')];
    const queue: FrameRequestCallback[] = [];
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      queue.push(callback);
      return queue.length;
    });
    onTestFinished(() => frame.mockRestore());
    const flush = (): void => queue.splice(0).forEach(callback => callback(performance.now()));
    const chunks = () => workerMock.run.mock.calls.filter(([task, payload]) =>
      task === 'search.index' && (payload as SearchIndexRequest).chunk?.source === 'channels');
    const view = mkSearch(mkHandlers());
    void view.open(null);
    flush();
    await vi.waitFor(() => expect(chunks()).toHaveLength(1));

    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    view.deactivate();
    for (let i = 0; i < 4; i++) {
      flush();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(chunks()).toHaveLength(1);
    // Leaving is no failure: the channels it left unindexed are only noted.
    await vi.waitFor(() => expect(diagEvents(info, 'search.index.lost')).toEqual([
      expect.stringMatching(/source=channels reason=closed/),
      expect.stringMatching(/source=programmes reason=closed/),
    ]));
    expect(diagEvents(warn, 'search.index.lost')).toEqual([]);
  });

  it('runs no query typed just before Search closed', async () => {
    const view = await shownFor('alpha');
    const queries = () => workerMock.run.mock.calls.filter(([task]) => task === 'search.query').length;
    const holds = holdFrames();
    view.scheduleQuery('alp');
    const before = queries();
    view.deactivate();
    holds.release();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(queries()).toBe(before);
  });

  it('opens its session again when typing reaches it after a failed resume', async () => {
    const view = await shownFor('alpha');
    view.deactivate();
    workerMock.terminate();
    vi.spyOn(engineOf(view) as { start(query: string): Promise<void> }, 'start')
      .mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await view.resume(account);
    expect(view.active).toBe(false);

    await view.setQuery('alpha');
    expect(view.active).toBe(true);
    await indexReady(view);
    await vi.waitFor(() => expect(container.textContent).toContain('Alpha Show'));
  });


  it('stores no index from a reply that lands once Search closed', async () => {
    playlistMock.channels = [chan('Alpha')];
    playlistMock.getChannelCacheSource.mockReturnValue({
      record: { store: 'playlist-cache', key: 'k', timestamp: 1 },
      length: 1,
      selection: new Uint32Array([0]),
    });
    const originalRun = workerMock.run.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    workerMock.run.mockImplementation(async (task: string, payload: SearchIndexRequest) => {
      if (task !== 'search.index' || !payload.cachedChannels) return originalRun(task, payload);
      await held;
      return { accepted: true, persist: [{ key: 'k', prefix: 'k|', bytes: 1 }] };
    });
    onTestFinished(() => { workerMock.run.mockImplementation(originalRun); });
    const view = mkSearch(mkHandlers());
    void view.open(null);
    await vi.waitFor(() => expect(workerMock.run.mock.calls.some(([task, payload]) =>
      task === 'search.index' && !!(payload as SearchIndexRequest).cachedChannels)).toBe(true));

    view.deactivate();
    release();
    await vi.waitFor(() => expect(persistMock).toHaveBeenCalled());
    const [candidates, wanted] = persistMock.mock.calls[persistMock.mock.calls.length - 1];
    expect(candidates).toEqual([{ key: 'k', prefix: 'k|', bytes: 1 }]);
    expect(wanted?.()).toBe(false);
  });

  it('runs the query the box holds again when it resumes on the index it kept', async () => {
    const view = await shownFor('alpha');
    view.scheduleQuery('zulu');
    view.deactivate();
    expect(container.textContent).toContain('Alpha Show');

    await view.resume(account);
    await vi.waitFor(() => expect(container.textContent).toContain('No results found.'));
    expect(container.textContent).not.toContain('Alpha Show');
  });

  it('shows no results of an older query while the one typed before leaving reruns', async () => {
    const view = await shownFor('alpha');
    view.scheduleQuery('zulu');
    view.deactivate();
    const hold = holdWorkerTask(task => task === 'search.query');
    onTestFinished(() => { hold.release(); hold.restore(); });

    void view.resume(account);
    await vi.waitFor(() => expect(hold.held).toBe(true));
    expect(container.querySelector('.search-program-row')).toBeNull();
    expect(container.querySelector('.search-view')?.getAttribute('data-search-pending')).toBe('true');
    hold.release();
    await vi.waitFor(() => expect(container.textContent).toContain('No results found.'));
  });


  it('shows what changed while away on the results it kept', async () => {
    const view = await shownFor('alpha');
    expect(container.querySelector('.search-program-action')?.textContent).toBe('Set reminder');
    view.deactivate();
    reminderMock.has.mockReturnValue(true);

    const resumed = view.resume(account);
    expect(container.querySelector('.search-program-action')?.textContent).toBe('Reminder set');
    await resumed;
  });
});

describe('Search live DVR', () => {
  beforeEach(() => {
    LiveDvrRegistry.reset();
    catalogMock.loadAllVodStreams.mockResolvedValue([]);
    catalogMock.loadAllSeries.mockResolvedValue([]);
  });

  afterEach(() => {
    LiveDvrRegistry.reset();
  });

  async function openPastProgram(ageMs: number) {
    const now = Date.now();
    const startMs = now - ageMs;
    const stopMs = Math.min(now - 60_000, startMs + 3600_000);
    const channel = chan('Alpha');
    playlistMock.channels = [channel];
    epgMock.programmes = { Alpha: [prog('Alpha Past', startMs, stopMs)] };
    const onPlayLiveDvr = vi.fn();
    const handlers = { ...mkHandlers(), onPlayLiveDvr };
    const view = new Search(container, handlers);
    onTestFinished(() => view.deactivate());
    await view.open(account);
    await indexReady(view);
    await view.setQuery('alpha past');
    await vi.waitFor(() => expect(container.querySelector('.search-program-row')).not.toBeNull());
    return { channel, startMs, view, handlers, onPlayLiveDvr };
  }

  it('shows Watch from start and calls onPlayLiveDvr confirmed when LiveDvrRegistry covers a past program', async () => {
    const channel = chan('Alpha');
    LiveDvrRegistry.recordWindow(channel, 4 * 3600);
    const { startMs, view, handlers, onPlayLiveDvr } = await openPastProgram(2 * 3600_000);

    expect(container.querySelector('.search-program-action')?.textContent).toBe('Watch from start');

    Focus.setBase(() => view.focusScope);
    view.focusFirstResult();
    view.handleAction('select');
    await vi.waitFor(() => expect(onPlayLiveDvr).toHaveBeenCalledWith(0, startMs, false));
    expect(handlers.onPlayChannel).not.toHaveBeenCalled();
    expect(storageMock.addSearchHistory).toHaveBeenCalledWith('alpha past');
  });

  it('calls onPlayLiveDvr optimistically within 12h when DVR status is unknown', async () => {
    const { startMs, view, handlers, onPlayLiveDvr } = await openPastProgram(2 * 3600_000);

    expect(container.querySelector('.search-program-action')?.textContent).toBe('Open channel');

    Focus.setBase(() => view.focusScope);
    view.focusFirstResult();
    view.handleAction('select');
    await vi.waitFor(() => expect(onPlayLiveDvr).toHaveBeenCalledWith(0, startMs, true));
    expect(handlers.onPlayChannel).not.toHaveBeenCalled();
    expect(storageMock.addSearchHistory).toHaveBeenCalledWith('alpha past');
  });

  it('falls back to onPlayChannel when channel is known non-DVR', async () => {
    const channel = chan('Alpha');
    LiveDvrRegistry.recordNoDvr(channel);
    const { view, handlers, onPlayLiveDvr } = await openPastProgram(2 * 3600_000);

    Focus.setBase(() => view.focusScope);
    view.focusFirstResult();
    view.handleAction('select');
    await vi.waitFor(() => expect(handlers.onPlayChannel).toHaveBeenCalledWith(0, undefined));
    expect(onPlayLiveDvr).not.toHaveBeenCalled();
  });

  it('falls back to onPlayChannel when past program is older than 12h', async () => {
    const { view, handlers, onPlayLiveDvr } = await openPastProgram(14 * 3600_000);

    Focus.setBase(() => view.focusScope);
    view.focusFirstResult();
    view.handleAction('select');
    await vi.waitFor(() => expect(handlers.onPlayChannel).toHaveBeenCalledWith(0, undefined));
    expect(onPlayLiveDvr).not.toHaveBeenCalled();
  });
});
