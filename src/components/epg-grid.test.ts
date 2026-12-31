// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi, type Mock } from 'vitest';
import type { CatchupProgressEntry, ChannelScope, GuideLayout } from '../types';

const { state, playlistMock, epgMock, archiveMock } = vi.hoisted(() => {
  const state = {
    channels: [] as any[],
    playlistTabs: [] as any[],
    programmes: {} as Record<string, any[]>,
  };
  return {
    state,
    playlistMock: {
      groupsRevision: 0,
      get channels() { return state.channels; },
      get playlistTabs() { return state.playlistTabs; },
      getGroupsForPlaylist(playlist?: string) {
        return Array.from(new Set(state.channels
          .filter(ch => !playlist || ch.playlistIds?.includes(playlist))
          .map(ch => ch.group)
          .filter(Boolean)));
      },
      getByGroup(group: string, playlist?: string) {
        return state.channels.filter(ch =>
          (!playlist || ch.playlistIds?.includes(playlist))
          && (group === 'builtin:all'
            || (group === 'builtin:favorites' ? ch.favorite : ch.group === group.slice(7))));
      },
      getGroupCount(group: string, playlist?: string) {
        return this.getByGroup(group, playlist).length;
      },
      indexOf(channel: unknown) {
        return state.channels.indexOf(channel);
      },
    },
    epgMock: {
      getChannelIcon: vi.fn(() => ''),
      get programmes() { return state.programmes; },
      getProgrammes: (id: string) => state.programmes[id] ?? null,
      getProgrammeStartRange() {
        const starts = Object.values(state.programmes).flatMap(list => list.length
          ? [list[0].start.getTime(), list[list.length - 1].start.getTime()]
          : []);
        return starts.length ? { min: Math.min(...starts), max: Math.max(...starts) } : null;
      },
      findChannelId: vi.fn((ch: any) => (state.programmes[ch.name] ? ch.name : null)),
      needsNowNext: vi.fn(() => false),
      getSourceUrl: vi.fn(() => 'http://host/epg.xml'),
      guideRevision: 0,
      mappingRevision: 0,
      getProgrammesIntersectingRange(id: string, from: number, to: number) {
        return (state.programmes[id] ?? [])
          .filter(programme => programme.stop.getTime() > from && programme.start.getTime() < to);
      },
      getProgrammesStartingInRange(id: string, from: number, to: number) {
        return (state.programmes[id] ?? [])
          .filter(programme => programme.start.getTime() >= from && programme.start.getTime() < to);
      },
    },
    archiveMock: {
      getCached: vi.fn(() => null as Set<number> | null | undefined),
      load: vi.fn(async () => null as Set<number> | null),
      isAvailable: vi.fn((channel: { catchupSource?: string }) => !!channel.catchupSource),
    },
  };
});

vi.mock('../services/playlist-service', () => ({ PlaylistService: playlistMock }));
vi.mock('../services/epg-service', () => ({ EpgService: epgMock }));
vi.mock('../services/xtream-archive', () => ({ XtreamArchiveService: archiveMock }));

const { reminderMock, toastMock, recentMock } = vi.hoisted(() => ({
  reminderMock: {
    has: vi.fn(() => false),
    list: vi.fn((): Array<{ channelKey: string; startMs: number; playlistIds?: string[] }> => []),
    add: vi.fn(),
    remove: vi.fn(),
    revision: 0,
    listeners: [] as Array<() => void>,
    onChange(listener: () => void) {
      this.listeners.push(listener);
      return () => { this.listeners = this.listeners.filter(item => item !== listener); };
    },
  },
  toastMock: vi.fn(),
  recentMock: {
    getItems: vi.fn((): Array<{ kind: 'live'; channel: any; channelIndex: number; updatedAt: number }> => []),
  },
}));
vi.mock('../services/reminder-service', () => ({ ReminderService: reminderMock }));
vi.mock('../services/recently-watched', () => ({ RecentlyWatchedService: recentMock }));
vi.mock('./toast', () => ({ showToast: toastMock }));

const { storageMock } = vi.hoisted(() => ({
  storageMock: {
    getCatchupProgressList: vi.fn((): CatchupProgressEntry[] => []),
    clearCatchupProgress: vi.fn(),
    getGuideLayout: vi.fn((): GuideLayout => 'schedule'),
    getLlmConfig: vi.fn((): { enabled: boolean; baseUrl?: string; model?: string } => ({ enabled: false })),
    getCustomThemes: vi.fn(() => []),
    getTheme: vi.fn(() => 'midnight'),
    getThemeCss: vi.fn(() => ''),
    setThemeCss: vi.fn(),
  },
}));
vi.mock('../services/storage-service', () => ({ StorageService: storageMock }));
const { translatePrograms } = vi.hoisted(() => ({
  translatePrograms: vi.fn((items: Array<{ title: string; description: string }>) =>
    Promise.resolve(items.map(text => ({ text })))),
}));
vi.mock('../services/epg-translation', async importOriginal => ({
  ...await importOriginal<typeof import('../services/epg-translation')>(),
  translatePrograms,
}));
const { workerMock } = vi.hoisted(() => ({ workerMock: { failIndexes: false } }));
vi.mock('../workers/app-worker-client', async () => {
  const { ScopedSearchIndex } = await import('../workers/scoped-search-index');
  const index = new ScopedSearchIndex();
  return {
    retainAppWorker: () => () => undefined,
    runAppWorkerTask: (task: string, payload: never) => {
      if (task === 'list-search.index') {
        if (workerMock.failIndexes) return Promise.reject(new Error('App worker failed'));
        return Promise.resolve(index.indexList(payload));
      }
      if (task === 'list-search.query') return Promise.resolve(index.queryList(payload));
      if (task === 'list-search.release') return Promise.resolve(index.releaseList(payload));
      return Promise.reject(new Error(`Unexpected worker task: ${task}`));
    },
  };
});

import { EpgGrid } from './epg-grid';
import { LiveDvrRegistry } from '../services/live-dvr-registry';
import { TimelineView } from './epg-timeline-view';
import { ChannelLogoLoader } from './channel-logo-loader';
import { installCustomThemes } from '../services/theme-service';
import { Focus } from '../navigation/focus-scope';
import { setInputMode } from '../navigation/input-mode';
import { CONFIG } from '../config';
import { bindChannelKey, channelKey } from '../utils/channel';
import { ParentalControlService } from '../services/parental-control';
import { installEdgeScroll } from '../navigation/edge-scroll';
import { LlmService } from '../services/llm/llm-service';
import { ProgramTranslation, resetProgramTranslationForTests, TRANSLATION_DWELL_MS } from './program-translation';
import { scopeId } from '../test/scope-id';

const Y = 2024, M = 5, D = 15; // Sat Jun 15 2024, 12:00 local = "now"

function prog(h1: number, m1: number, h2: number, m2: number, title: string) {
  return {
    start: new Date(Y, M, D, h1, m1),
    stop: new Date(Y, M, D, h2, m2),
    title,
    description: `${title} description`,
    category: '',
    icon: '',
  };
}

let container: HTMLElement;
type EpgGridArgs = ConstructorParameters<typeof EpgGrid>;
let onSelect: Mock<EpgGridArgs[1]>;
let onManageReminders: Mock<NonNullable<EpgGridArgs[3]>>;
let grid: EpgGrid;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Y, M, D, 12, 0, 0));
  Element.prototype.scrollIntoView = vi.fn();
  state.channels = [
    { name: 'Chan A', group: 'News', url: 'http://host/a', playlistIds: ['p1'] },
    { name: 'Chan B', group: 'Sports', url: 'http://host/b', playlistIds: ['p2'] },
  ];
  state.playlistTabs = [];
  state.programmes = {
    'Chan A': [
      prog(10, 0, 11, 0, 'Morning'),
      prog(11, 30, 12, 30, 'Noon Show'),
      prog(13, 0, 14, 0, 'Afternoon'),
      {
        start: new Date(Y, M, D + 1, 9, 0),
        stop: new Date(Y, M, D + 1, 10, 0),
        title: 'Tomorrow AM',
        description: '',
        category: '',
        icon: '',
      },
    ],
  };
  vi.clearAllMocks();
  recentMock.getItems.mockReturnValue([]);
  reminderMock.list.mockReset();
  reminderMock.listeners.length = 0;
  workerMock.failIndexes = false;
  archiveMock.getCached.mockReturnValue(null);
  archiveMock.load.mockResolvedValue(null);
  archiveMock.isAvailable.mockImplementation((channel: { catchupSource?: string }) => !!channel.catchupSource);
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.appendChild(container);
  onSelect = vi.fn<EpgGridArgs[1]>();
  onManageReminders = vi.fn<NonNullable<EpgGridArgs[3]>>();
  grid = new EpgGrid(container, onSelect, undefined, onManageReminders);
  Focus.setBase(() => grid.focusScope);
});

afterEach(() => {
  vi.useRealTimers();
  Focus.uninstall();
});

// [M6 declutter] Retired schedule-layout describe blocks removed; Guide is locked to timeline layout.

describe('EpgGrid timeline layout', () => {
  const elementRect = Element.prototype.getBoundingClientRect;
  const rect = (width: number, height: number): DOMRect => ({
    x: 0, y: 0, width, height, top: 0, left: 0, right: width, bottom: height, toJSON: () => ({}),
  });
  const detail = () => container.querySelector('.epg-hero')?.textContent?.replace(/\s+/g, ' ') ?? '';
  // The focused row's channel: the hero names the channel, and tests inspect the focused row too.
  const focusedChannel = () => {
    const g = grid as unknown as { timelineRows(): { channel: { name: string } }[]; timeline: { row: number } };
    return g.timelineRows()[g.timeline.row]?.channel.name ?? '';
  };

  beforeEach(() => {
    storageMock.getGuideLayout.mockReturnValue('timeline');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('epg-tl-surface') ? rect(1920, 690) : elementRect.call(this);
    });
    grid.render(true);
    Focus.flush();
  });

  it('resumes missing logos when a queued frame runs after leaving the timeline', async () => {
    const preload = vi.spyOn(ChannelLogoLoader.prototype, 'preload').mockResolvedValue(true);
    onTestFinished(() => { preload.mockRestore(); });
    state.channels = [{ ...state.channels[0], logo: 'http://host/a.png' }];
    grid.render();
    for (const listener of reminderMock.listeners) listener();
    grid.leaveView();
    container.classList.add('view', 'hidden');
    await vi.advanceTimersByTimeAsync(50);
    expect(container.querySelector('.channel-logo')).toBeNull();
    container.classList.remove('hidden');
    grid.render();
    await vi.advanceTimersByTimeAsync(50);
    expect(container.querySelector('.channel-logo')?.getAttribute('src')).toBe('http://host/a.png');
  });

  it('shows the guide in one surface and opens on the program airing now', () => {
    expect(container.querySelector('.epg-tl-surface .tl-row')).not.toBeNull();
    expect(container.querySelector('.epg-channel-list')).toBeNull();
    expect(detail()).toContain('Noon Show');
    expect(container.querySelector('.epg-tl-focus')?.classList.contains('focused')).toBe(true);
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('moves between programs and channels with the D-pad', () => {
    grid.handleAction('right');
    expect(detail()).toContain('Afternoon');

    grid.handleAction('down');
    expect(focusedChannel()).toBe('Chan B');
    expect(detail()).toContain('Chan B');
    expect(detail()).toContain('Watch live');
    expect(detail()).not.toContain('No information');
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('hands the keys to the group filter pills above the first channel', () => {
    grid.handleAction('up');
    Focus.flush();

    expect(container.querySelector('.epg-group-pill.focused')).not.toBeNull();
    expect(container.querySelector('.epg-tl-focus.focused')).toBeNull();
  });

  it('plays the channel for the program airing now', () => {
    grid.handleAction('select');

    expect(onSelect).toHaveBeenCalledWith(0, undefined, { group: 'builtin:all', playlist: undefined });
  });

  it('red leaves the search box for the program airing now', () => {
    grid.handleAction('right');
    grid.handleAction('yellow');
    const input = container.querySelector<HTMLInputElement>('.epg-search-input')!;
    expect(document.activeElement).toBe(input);

    grid.handleAction('red');
    Focus.flush();
    expect(document.activeElement).not.toBe(input);
    expect(detail()).toContain('Noon Show');
    expect(container.querySelector('.epg-tl-focus')?.classList.contains('focused')).toBe(true);
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('red closes the overflow group menu and goes back to now', () => {
    Focus.install();
    state.channels = Array.from({ length: 18 }, (_, i) => ({
      name: i === 0 ? 'Chan A' : `ch${String(i + 1)}`,
      group: `G${String(i + 1)}`,
      url: `http://host/${String(i + 1)}`,
      playlistIds: ['p1'],
    }));
    grid.render();
    grid.handleAction('right');
    grid.handleAction('up');
    container.querySelector<HTMLElement>('[data-epg-group-toggle]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(container.querySelector('.epg-group-menu')).not.toBeNull();

    grid.handleAction('red');
    Focus.flush();
    expect(container.querySelector('.epg-group-menu')).toBeNull();
    expect(detail()).toContain('Noon Show');
    expect(container.querySelector('.epg-tl-focus')?.classList.contains('focused')).toBe(true);
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('offers no OK in the hero for an aired program an Xtream archive lacks', async () => {
    state.channels = [{
      ...state.channels[0],
      catchupSource: 'http://host/catchup/{start}',
      catchupAccountId: 'x1',
      catchupStreamId: '101',
    }, state.channels[1]];
    archiveMock.getCached.mockReturnValue(new Set());
    archiveMock.load.mockResolvedValue(new Set());
    archiveMock.isAvailable.mockReturnValue(false);
    grid.render();
    grid.handleAction('left'); // Morning, aired
    expect(detail()).toContain('Morning');
    expect(container.querySelector('.epg-hero .epg-hero-hint')).toBeNull();
    grid.handleAction('select');
    await Promise.resolve();
    expect(onSelect).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith("This program isn't available for catch-up.");
  });

  it('offers a way back to now once the page left it', () => {
    expect(container.querySelector('.epg-now-pill')).toBeNull();

    grid.handleAction('right');
    grid.handleAction('right');
    expect(detail()).toContain('Tomorrow AM');
    const pill = container.querySelector<HTMLElement>('.epg-now-pill.is-earlier');
    expect(pill?.textContent).toContain('Back to now');

    pill!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    Focus.flush();
    expect(detail()).toContain('Noon Show');
    expect(container.querySelector('.epg-now-pill')).toBeNull();
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('shows an existing manual reminder on the merged timeline row', () => {
    const shared = state.channels[0];
    const manual = channelKey(shared);
    shared.playlistIds = ['m', 'x'];
    bindChannelKey(shared, 'xc:x:101');
    reminderMock.list.mockReturnValue([{ channelKey: manual, startMs: new Date(Y, M, D, 13, 0).getTime() }]);
    reminderMock.revision++;
    grid.render();
    grid.handleAction('right');
    expect(container.querySelector('.epg-hero .epg-bell-glyph.set')).not.toBeNull();
    expect(container.querySelector('.epg-hero .epg-hero-hint')?.textContent).toContain('Remove reminder');
  });

  it('tells what OK does to the focused program, and only while the timeline has the keys', () => {
    grid.handleAction('right');
    const hint = () => container.querySelector('.epg-hero .epg-hero-hint')?.textContent ?? '';
    expect(container.querySelector('.epg-hero .epg-bell-glyph.unset')).not.toBeNull();
    expect(hint()).toContain('Set reminder');

    reminderMock.list.mockReturnValue([{ channelKey: channelKey(state.channels[0]), startMs: new Date(Y, M, D, 13, 0).getTime() }]);
    reminderMock.revision++;
    grid.render();
    expect(container.querySelector('.epg-hero .epg-bell-glyph.set')).not.toBeNull();
    expect(hint()).toContain('Remove reminder');

    grid.handleAction('left');
    expect(container.querySelector('.epg-hero .epg-bell-glyph')).toBeNull();
    expect(hint()).toContain('Watch now');

    grid.handleAction('down'); // Chan B has no programs; OK still tunes it in
    expect(hint()).toContain('Watch live');
    grid.handleAction('up');

    grid.handleAction('right');
    grid.handleAction('up');
    expect(container.querySelector('.epg-hero .epg-hero-hint')).toBeNull();
  });

  it('tells that OK replays an aired program with catch-up', () => {
    state.channels = [{ ...state.channels[0], catchupSource: 'http://host/c' }];
    grid.render();
    grid.handleAction('left');
    expect(detail()).toContain('Morning');
    expect(container.querySelector('.epg-hero .epg-hero-hint')?.textContent).toContain('Play catch-up');
  });

  it('defaults to the timeline layout before its first render', () => {
    Focus.uninstall();
    const fresh = new EpgGrid(container, onSelect, undefined, onManageReminders);
    expect((fresh as unknown as { layout: GuideLayout }).layout).toBe('timeline');
  });

  it('keeps a steady 6-row viewport height without a bottom detail bar', () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(690);
    const timeline = (grid as unknown as { timeline: { visibleRows(): number; rowHeight: number } }).timeline;
    grid.render();
    expect(timeline.rowHeight).toBe(104);
    expect(timeline.visibleRows()).toBe(6);

    grid.handleAction('down'); // Chan B has no programs; viewport height never shifts
    expect(focusedChannel()).toBe('Chan B');
    expect(timeline.visibleRows()).toBe(6);
  });

  it('sets a reminder for an upcoming program picked by pointer', () => {
    // 13:00 sits a third of the way along the 12:00-15:00 page; row one is below the ruler.
    container.querySelector('.epg-tl-surface')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1100, clientY: 90 }));

    expect(detail()).toContain('Afternoon');
    expect(reminderMock.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Afternoon' }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  const surface = () => container.querySelector<HTMLElement>('.epg-tl-surface')!;
  const fire = (type: string, detail: object) =>
    surface().dispatchEvent(new CustomEvent(type, { bubbles: true, cancelable: true, detail }));
  const spyDraw = () => {
    const draw = vi.spyOn(TimelineView.prototype, 'draw').mockReturnValue(false);
    grid.render();
    draw.mockClear();
    return draw;
  };

  it('plays a channel with no guide live on OK', () => {
    grid.handleAction('down');
    grid.handleAction('select');

    expect(onSelect).toHaveBeenCalledWith(1, undefined, { group: 'builtin:all', playlist: undefined });
  });

  it('tunes the channel clicked in the channel column, not its focused program', () => {
    grid.handleAction('right');
    expect(detail()).toContain('Afternoon');

    surface().dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 90 }));

    expect(reminderMock.add).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(0, undefined, { group: 'builtin:all', playlist: undefined });
  });

  const searchInput = () => container.querySelector<HTMLInputElement>('.epg-search-input')!;
  const typeQuery = async (value: string) => {
    const input = searchInput();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(searchInput().dataset.searchPending).toBe('false'));
    Focus.flush();
  };
  const leaveSearch = (key: string) => {
    searchInput().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    Focus.flush();
  };
  const rowCount = () => (grid as unknown as { timelineRows: () => unknown[] }).timelineRows().length;
  const ringOn = (selector: string) => {
    expect(container.querySelector(`${selector}.focused`)).not.toBeNull();
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  };

  it('locks layout permanently to timeline even when stored preference is schedule', () => {
    storageMock.getGuideLayout.mockReturnValue('schedule');
    grid.render(true);
    expect(container.querySelector('.epg-view--timeline')).not.toBeNull();
    expect(container.querySelector('.epg-channel-list')).toBeNull();
  });

  it('opens on the playing channel among the searched ones, else on the first match', async () => {
    grid.render();
    await typeQuery('Chan');
    grid.focusChannel(1);
    grid.render(true);
    expect(focusedChannel()).toBe('Chan B');

    await typeQuery('Chan A');
    grid.focusChannel(1);
    grid.render(true);
    expect(focusedChannel()).toBe('Chan A');
    expect(rowCount()).toBe(1);
  });

  it('puts the group filter pills beside compact search and reminder actions in the top stage', () => {
    const pills = Array.from(container.querySelectorAll('.epg-group-pills [data-epg-pill]'))
      .map(el => el.getAttribute('data-epg-pill'));
    expect(pills).toEqual(['builtin:all', 'builtin:favorites', 'builtin:recently-watched', 'source:News', 'source:Sports']);
    const actions = container.querySelector('.epg-pill-actions')!;
    expect(actions.querySelector('.epg-search-input')?.getAttribute('data-key')).toBe('epg-search');
    expect(actions.querySelector('[data-epg-reminders]')).not.toBeNull();
  });

  it('filters the timeline rows by channel name while the caret stays in the box', async () => {
    grid.handleAction('yellow');
    await typeQuery('Chan B');

    expect(rowCount()).toBe(1);
    expect(focusedChannel()).toBe('Chan B');
    expect(document.activeElement).toBe(searchInput());
    ringOn('.epg-search-wrap');
  });

  it.each(['Enter', 'ArrowDown'])('leaves the search box with %s on the first match airing now', async (key) => {
    grid.handleAction('down');
    grid.handleAction('yellow');
    await typeQuery('Chan');
    expect(focusedChannel()).toBe('Chan B');

    leaveSearch(key);

    expect(document.activeElement).not.toBe(searchInput());
    expect(detail()).toContain('Noon Show');
    ringOn('.epg-tl-focus');
  });

  it('repaints once per keystroke and once per result, hit-testing the new rows', async () => {
    const draw = spyDraw();
    grid.handleAction('yellow');
    await typeQuery('Chan B');
    vi.advanceTimersToNextFrame();
    expect(draw).toHaveBeenCalledTimes(2);

    surface().dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1100, clientY: 90 }));
    expect(onSelect).toHaveBeenCalledWith(1, undefined, { group: 'builtin:all', playlist: undefined });
  });

  it('opens the search box with Yellow from the timeline', () => {
    grid.handleAction('yellow');
    Focus.flush();

    expect(document.activeElement).toBe(searchInput());
    ringOn('.epg-search-wrap');
  });

  it('keeps the caret and shows the empty state when nothing matches', async () => {
    grid.handleAction('yellow');
    searchInput().value = 'zz';
    searchInput().dispatchEvent(new Event('input', { bubbles: true }));
    Focus.flush();
    expect(document.activeElement).toBe(searchInput());
    ringOn('.epg-search-wrap');

    await typeQuery('zzz');

    expect(container.querySelector('.epg-tl-empty')?.textContent).toBe('No channels found');
    expect(document.activeElement).toBe(searchInput());
    ringOn('.epg-search-wrap');
  });

  it('restores every row on clearing the query, keeping the selected channel', async () => {
    grid.handleAction('down');
    grid.handleAction('yellow');
    await typeQuery('Chan B');
    await typeQuery('');

    expect(rowCount()).toBe(2);
    expect(focusedChannel()).toBe('Chan B');
    leaveSearch('Escape');
    ringOn('.epg-search-wrap');
  });

  it('walks the top stage: tabs above pills, then search, reminders, and optional PiP', () => {
    state.playlistTabs = [{ id: 'p1', name: 'Playlist 1' }, { id: 'p2', name: 'Playlist 2' }];
    grid.setPipChannel(state.channels[0]);
    grid.handleAction('up');
    Focus.flush();
    ringOn('.epg-group-pill[data-epg-pill="builtin:all"]');

    grid.handleAction('up');
    Focus.flush();
    ringOn('.playlist-tab');
    grid.handleAction('right');
    grid.handleAction('right');
    grid.handleAction('right');
    Focus.flush();
    ringOn('.playlist-tab[data-playlist="p2"]');
    grid.handleAction('down');
    Focus.flush();
    ringOn('.epg-group-pill[data-epg-pill="builtin:all"]');

    // Step across All, Favorites, Recently Watched, News, Sports -> Search -> Reminders -> PiP.
    for (let i = 0; i < 5; i++) grid.handleAction('right');
    Focus.flush();
    ringOn('.epg-search-wrap');
    grid.handleAction('right');
    Focus.flush();
    ringOn('.epg-reminder-entry');
    grid.handleAction('right');
    Focus.flush();
    ringOn('.epg-pip-slot');
    grid.handleAction('left');
    grid.handleAction('left');
    grid.handleAction('select');
    Focus.flush();
    expect(document.activeElement).toBe(searchInput());
    ringOn('.epg-search-wrap');
  });

  it('counts the channels over the channel column, following the group pill filter', () => {
    const count = () => container.querySelector('.epg-tl-count')?.textContent?.trim();
    expect(count()).toBe('2 channels');

    container.querySelector<HTMLElement>('[data-epg-pill="source:Sports"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(count()).toBe('1 channel');
  });

  it('hands the keys to the active group pill when no channel is left', () => {
    state.channels = [];
    grid.render();
    Focus.flush();

    expect(container.querySelector('.epg-group-pill.focused')).not.toBeNull();
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
    grid.handleAction('down');
    Focus.flush();
    expect(container.querySelector('.epg-group-pill.focused')).not.toBeNull();
  });

  it('returns focus from the All pill to the timeline when cold-boot channels arrive', () => {
    const initial = state.channels.slice();
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, undefined, onManageReminders);
    Focus.setBase(() => grid.focusScope);
    state.channels = [];
    grid.setLoading(true);
    grid.render(true);
    Focus.flush();
    expect(container.querySelector('.epg-group-pill.focused')).not.toBeNull();

    state.channels = initial;
    grid.setLoading(false);
    grid.render();
    Focus.flush();
    expect(container.querySelector('.epg-tl-focus.focused')).not.toBeNull();
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('keeps focus on the pills if the user moves them while cold-boot channels are still loading', () => {
    const initial = state.channels.slice();
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, undefined, onManageReminders);
    Focus.setBase(() => grid.focusScope);
    state.channels = [];
    grid.setLoading(true);
    grid.render(true);
    grid.handleAction('right');
    Focus.flush();
    expect(container.querySelector('.epg-group-pill[data-epg-pill="builtin:favorites"].focused')).not.toBeNull();

    state.channels = initial;
    grid.setLoading(false);
    grid.render();
    Focus.flush();
    expect(container.querySelector('.epg-group-pill[data-epg-pill="builtin:favorites"].focused')).not.toBeNull();
    expect(container.querySelector('.epg-tl-focus.focused')).toBeNull();
  });

  const catchupRows = (count: number) => {
    state.channels = Array.from({ length: count }, (_, i) => ({
      name: i ? `ch${String(i + 1)}` : 'Chan A',
      url: `http://host/${String(i + 1)}`,
      catchupSource: 'http://host/catchup/{start}',
      catchupAccountId: 'acc1',
      catchupStreamId: `s${String(i + 1)}`,
    }));
    archiveMock.getCached.mockReturnValue(undefined);
    const loads: Array<(value: Set<number> | null) => void> = [];
    archiveMock.load.mockImplementation(() => new Promise(resolve => { loads.push(resolve); }));
    return loads;
  };

  it('rechecks expired archive data on the next minute without a focus move', () => {
    catchupRows(1);
    archiveMock.getCached.mockReturnValue(new Set());
    grid.render();
    vi.advanceTimersByTime(200);
    expect(archiveMock.load).not.toHaveBeenCalled();
    archiveMock.getCached.mockReturnValue(undefined);
    vi.advanceTimersByTime(60000 + 300);
    expect(archiveMock.load).toHaveBeenCalledWith(state.channels[0], 'guide');
  });

  it('asks for the archive of the row the focus rests on, not every row passed', () => {
    catchupRows(4);
    grid.render();
    vi.advanceTimersByTime(150);
    archiveMock.load.mockClear();

    for (let i = 0; i < 3; i++) {
      grid.handleAction('down');
      vi.advanceTimersByTime(50);
    }
    expect(archiveMock.load).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);

    expect(archiveMock.load).toHaveBeenCalledOnce();
    expect(archiveMock.load).toHaveBeenCalledWith(state.channels[3], 'guide');
  });

  it('repaints replay marks once an archive loads, though the focus moved on', async () => {
    const loads = catchupRows(2);
    const draw = spyDraw();
    vi.advanceTimersByTime(150);
    grid.handleAction('down');
    vi.advanceTimersByTime(150);
    expect(loads).toHaveLength(2);
    vi.advanceTimersToNextFrame();
    draw.mockClear();

    loads[0](new Set());
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersToNextFrame();

    expect(draw).toHaveBeenCalledOnce();
  });

  it('moves the now line of a Guide shown again without a render', () => {
    const draw = spyDraw();
    container.classList.add('view', 'hidden');
    vi.advanceTimersByTime(61000);
    vi.advanceTimersToNextFrame();
    expect(draw).not.toHaveBeenCalled();

    container.classList.remove('hidden');
    vi.advanceTimersByTime(60000);
    vi.advanceTimersToNextFrame();

    expect(draw).toHaveBeenCalled();
  });

  it('leaves the overflow group menu to scroll while the wheel steps the timeline rows', () => {
    state.channels = Array.from({ length: 18 }, (_, i) => ({
      name: `ch${String(i + 1)}`,
      group: `G${String(i + 1)}`,
      url: `http://host/${String(i + 1)}`,
      playlistIds: ['p1'],
    }));
    grid.render();
    vi.advanceTimersByTime(1000);
    const wheel = (el: Element) => el.dispatchEvent(new CustomEvent('nav:wheel', {
      bubbles: true, cancelable: true, detail: { step: true, deltaY: 100 },
    }));

    expect(wheel(surface())).toBe(false);
    expect(focusedChannel()).toBe('ch2');

    container.querySelector<HTMLElement>('[data-epg-group-toggle]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(wheel(container.querySelector('.epg-group-options')!)).toBe(true);
  });

  it('reads the reminder list once for a whole page of bells', () => {
    state.channels = Array.from({ length: 8 }, (_, i) => ({ name: `ch${String(i + 1)}`, url: `http://host/${String(i + 1)}` }));
    state.programmes = Object.fromEntries(state.channels.map(channel => [channel.name,
      Array.from({ length: 12 }, (_, i) => prog(12 + Math.floor(i / 4), (i % 4) * 15, 12 + Math.floor((i + 1) / 4), ((i + 1) % 4) * 15, `P${String(i)}`))]));
    reminderMock.list.mockReturnValue([{ channelKey: channelKey(state.channels[0] as never), startMs: new Date(Y, M, D, 12, 15).getTime() }]);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, {
      get: (_target, name) => (name === 'measureText' ? () => ({ width: 10 }) : () => undefined),
      set: () => true,
    }) as CanvasRenderingContext2D);
    reminderMock.revision++;
    grid.render();
    grid.handleAction('right');

    expect(detail()).toContain('P1');
    expect(container.querySelector('.epg-hero .epg-bell-glyph.set')).not.toBeNull();
    expect(reminderMock.list).toHaveBeenCalledOnce();
    expect(reminderMock.has).not.toHaveBeenCalled();
  });

  it('draws on render and keeps the minute moving on the timeline', () => {
    const draw = spyDraw();
    (grid as unknown as { timelineDrawnStamp: string }).timelineDrawnStamp = '';
    grid.render();
    expect(draw).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(61_000);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('red from the top stage brings the ring down to the program airing now', () => {
    grid.handleAction('right');
    grid.handleAction('up');
    Focus.flush();
    expect(container.querySelector('.epg-group-pill.focused')).not.toBeNull();

    grid.handleAction('red');
    Focus.flush();

    expect(detail()).toContain('Noon Show');
    expect(container.querySelector('.epg-tl-focus.focused')).not.toBeNull();
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('repaints when a reminder changes elsewhere', () => {
    const draw = spyDraw();
    reminderMock.has.mockReturnValue(true);
    reminderMock.revision++;
    for (const listener of reminderMock.listeners) listener();
    vi.advanceTimersToNextFrame();

    expect(draw).toHaveBeenCalledOnce();
  });

  it('keeps the timeline while the group menu moves, drawing it again only at a new size', () => {
    const draw = spyDraw();
    const style = vi.spyOn(TimelineView.prototype, 'setStyle');
    grid.handleAction('up');
    grid.handleAction('select');
    grid.handleAction('down');
    expect(draw).not.toHaveBeenCalled();
    expect(style).not.toHaveBeenCalled();

    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    grid.handleAction('down');
    expect(draw).toHaveBeenCalledOnce();
  });

  it('reads the timeline font again when a custom theme changes under the same id', () => {
    const style = vi.spyOn(TimelineView.prototype, 'setStyle');
    grid.render();
    style.mockClear();
    grid.render();
    expect(style).not.toHaveBeenCalled();
    installCustomThemes();
    grid.render();
    expect(style).toHaveBeenCalledOnce();
  });

  it('keeps the row the wheel moved to while the pointer only jitters', () => {
    vi.advanceTimersByTime(1000);
    Focus.pointer(1100, 90);
    fire('nav:wheel', { deltaY: 100 });
    expect(focusedChannel()).toBe('Chan B');

    fire('nav:pointermove', { clientX: 1104, clientY: 94 });
    expect(focusedChannel()).toBe('Chan B');

    fire('nav:pointermove', { clientX: 1150, clientY: 90 });
    expect(focusedChannel()).toBe('Chan A');
  });

  it('drops the OK hint while the search box has the caret, and shows it once the caret leaves', () => {
    const hint = () => container.querySelector('.epg-hero .epg-hero-hint')?.textContent ?? '';
    expect(hint()).toContain('Watch now');
    const input = container.querySelector<HTMLInputElement>('.epg-search-input')!;
    input.focus();
    expect(hint()).toBe('');

    fire('nav:pointermove', { clientX: 1100, clientY: 90 });
    expect(detail()).toContain('Afternoon');
    expect(hint()).toBe('');

    input.blur();
    expect(hint()).toContain('Set reminder');
  });

  it('red leaves the search box after the pointer moved the timeline under its caret', () => {
    grid.handleAction('yellow');
    const input = searchInput();
    expect(document.activeElement).toBe(input);
    fire('nav:pointermove', { clientX: 1100, clientY: 90 });
    expect(detail()).toContain('Afternoon');

    grid.handleAction('red');
    Focus.flush();

    expect(document.activeElement).not.toBe(input);
    expect(detail()).toContain('Noon Show');
    ringOn('.epg-tl-focus');
  });

  it('drops the way back to now once the clock walks into the page', () => {
    (grid as unknown as { timeline: { edgeStep(axis: 'x', direction: number): boolean } }).timeline.edgeStep('x', 1);
    grid.render();
    expect(container.querySelector('.epg-tl-now-slot .epg-now-pill.is-earlier')).not.toBeNull();

    // Past 12:30, the start of the 12:30-15:30 page.
    vi.advanceTimersByTime(31 * 60000);

    expect(container.querySelector('.epg-now-pill')).toBeNull();
  });

  it('shows the channels of another group pill in rows it already drew', () => {
    const draw = TimelineView.prototype.draw;
    if (vi.isMockFunction(draw)) draw.mockRestore();
    (grid as unknown as { timelineDrawnHost: HTMLElement | null }).timelineDrawnHost = null;
    grid.render();
    const names = () => Array.from(container.querySelectorAll<HTMLElement>('.tl-row'))
      .filter(row => row.style.visibility !== 'hidden')
      .map(row => `${row.querySelector('.tl-num')?.textContent ?? ''} ${row.querySelector('.tl-name')?.textContent ?? ''}`);
    expect(names()).toEqual(['1 Chan A', '2 Chan B']);

    container.querySelector<HTMLElement>('[data-epg-pill="source:Sports"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(names()).toEqual(['2 Chan B']);
  });

  it('acts on the ringed row when the wheel that moved it is pressed', () => {
    vi.advanceTimersByTime(1000);
    Focus.pointer(1100, 90);
    fire('nav:wheel', { deltaY: 100 });
    expect(focusedChannel()).toBe('Chan B');

    surface().dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1103, clientY: 93 }));

    expect(reminderMock.add).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(1, undefined, { group: 'builtin:all', playlist: undefined });
  });

  it('acts on the row under the pointer once it really moved after the wheel', () => {
    vi.advanceTimersByTime(1000);
    Focus.pointer(1100, 90);
    fire('nav:wheel', { deltaY: 100 });

    surface().dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1100, clientY: 130 }));

    expect(detail()).toContain('Afternoon');
    expect(onSelect).not.toHaveBeenCalled();
  });

  // A stand-in Element.animate with full animation; each call's animation
  // reports the currentTime the test sets on it.
  const stubAnimate = () => {
    const runs: { cancel: Mock<() => void>; currentTime: number | null }[] = [];
    const animate = vi.fn<(frames: Keyframe[], options: KeyframeAnimationOptions) => Animation>(() => {
      const run = { cancel: vi.fn<() => void>(), currentTime: null as number | null };
      runs.push(run);
      return run as unknown as Animation;
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
    document.documentElement.setAttribute('data-animation', 'full');
    return {
      animate,
      runs,
      restore: () => {
        document.documentElement.removeAttribute('data-animation');
        delete (HTMLElement.prototype as { animate?: unknown }).animate;
      },
    };
  };
  const translateOf = (transform: unknown) =>
    (/translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(String(transform)) ?? []).slice(1).map(Number);
  const ring = () => container.querySelector<HTMLElement>('.epg-tl-focus')!;

  it('moves the ring once per key, after the details settle the rows', () => {
    state.channels = Array.from({ length: 8 }, (_, i) => ({ name: `ch${String(i + 1)}`, url: `http://host/${String(i + 1)}` }));
    state.programmes = { ch7: [prog(11, 30, 12, 30, 'Seventh')] };
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(880);
    const detailHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('epg-tl-detail')) return 0;
      return this.querySelector('.epg-tl-desc') ? 250 : 104;
    });
    const { animate, restore } = stubAnimate();
    try {
      grid.render();
      for (let i = 0; i < 5; i++) grid.handleAction('down');
      const timeline = (grid as unknown as { timeline: { scrollGoal: number } }).timeline;
      expect(timeline.scrollGoal).toBe(0);
      const from = translateOf(ring().style.transform);
      animate.mockClear();

      grid.handleAction('down'); // ch7's description grows the details over its row
      expect(timeline.scrollGoal).toBeGreaterThan(0);
      expect(animate).toHaveBeenCalledOnce();
      const [frames] = animate.mock.calls[0];
      expect(translateOf(frames[0].transform)).toEqual(from);
      expect(translateOf(frames[1].transform)).toEqual(translateOf(ring().style.transform));
    } finally {
      restore();
      height.mockRestore();
      detailHeight.mockRestore();
    }
  });

  it('does not fly the ring in from where it was when the Guide opens again', () => {
    const { animate, restore } = stubAnimate();
    try {
      grid.handleAction('right');
      expect(animate).toHaveBeenCalledOnce();

      grid.focusChannel(0);
      grid.render(true);

      expect(detail()).toContain('Noon Show');
      expect(animate).toHaveBeenCalledOnce();
    } finally {
      restore();
    }
  });

  it('changes a ring size more than twice over at once, sliding only its place', () => {
    const { animate, restore } = stubAnimate();
    try {
      grid.handleAction('down'); // Chan B has no programs: its ring spans the page
      const [frames] = animate.mock.calls[0];
      expect(String(frames[0].transform)).not.toContain('scale');
      expect(translateOf(frames[1].transform)).toEqual(translateOf(ring().style.transform));
    } finally {
      restore();
    }
  });

  it('starts a quick repeat from where the ring shows, part way through its slide', () => {
    const { animate, runs, restore } = stubAnimate();
    try {
      const noon = translateOf(ring().style.transform)[0];
      grid.handleAction('right');
      const afternoon = translateOf(ring().style.transform)[0];
      runs[0].currentTime = 80;
      grid.handleAction('left');

      expect(animate).toHaveBeenCalledTimes(2);
      const x = translateOf(animate.mock.calls[1][0][0].transform)[0];
      expect(x).toBeGreaterThan(noon);
      expect(x).toBeLessThan(afternoon);
      expect(runs[0].cancel).toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('shows the parental lock of a locked channel in its row, not again in the details', () => {
    const enabled = vi.spyOn(ParentalControlService, 'enabled', 'get').mockReturnValue(true);
    const lockState = vi.spyOn(ParentalControlService, 'lockState').mockReturnValue('locked');
    onTestFinished(() => { enabled.mockRestore(); lockState.mockRestore(); });
    const draw = TimelineView.prototype.draw;
    if (vi.isMockFunction(draw)) draw.mockRestore();
    (grid as unknown as { timelineDrawnHost: HTMLElement | null }).timelineDrawnHost = null;
    grid.render();

    expect(container.querySelector('.tl-row .tl-name .lock-badge.is-locked')).not.toBeNull();
    expect(container.querySelector('.epg-tl-detail .lock-badge')).toBeNull();
  });

  it('slides and resizes the ring together with full animation', () => {
    const animate = vi.fn<(frames: Keyframe[], options: KeyframeAnimationOptions) => Animation>()
      .mockReturnValue({ cancel: vi.fn() } as unknown as Animation);
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
    document.documentElement.setAttribute('data-animation', 'full');
    try {
      const ring = container.querySelector<HTMLElement>('.epg-tl-focus')!;
      const before = ring.style.width;
      grid.handleAction('right');

      expect(ring.style.width).not.toBe(before);
      expect(animate).toHaveBeenCalledOnce();
      const [frames] = animate.mock.calls[0];
      expect(String(frames[0].transform)).toMatch(new RegExp(`scale\\(${parseFloat(before) / parseFloat(ring.style.width)}, 1\\)`));
      expect(frames[1].transform).toBe(ring.style.transform.replace(/\s+/g, ' '));
    } finally {
      document.documentElement.removeAttribute('data-animation');
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });

  // Edge scrolling over the timeline, as key-handler installs it, with the
  // pointer resting where `rest` puts it.
  const edgeScrolling = () => {
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => window.setTimeout(() => fn(performance.now()), 16));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => surface() });
    setInputMode('pointer');
    const dispose = installEdgeScroll(() => {});
    onTestFinished(() => {
      dispose();
      vi.unstubAllGlobals();
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    });
    let screen = 0;
    return (x: number, y: number) => {
      screen++;
      Focus.pointer(x, y);
      surface().dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, screenX: screen, screenY: screen }));
    };
  };
  const timelineOf = () => (grid as unknown as {
    timeline: { windowStartMs: number; scrollGoal: number; row: number };
  }).timeline;

  it('pages forward while the pointer rests at the right edge of the cells, until it moves away', () => {
    const rest = edgeScrolling();
    rest(1000, 120);
    const start = timelineOf().windowStartMs;
    rest(1890, 120);
    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS + 100);

    const paged = timelineOf().windowStartMs;
    expect(paged).toBeGreaterThan(start);
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
    rest(1000, 120);
    vi.advanceTimersByTime(1000);
    expect(timelineOf().windowStartMs).toBe(paged);
  });

  it('scrolls the rows while the pointer rests at their foot, the ring following it', () => {
    state.channels = Array.from({ length: 20 }, (_, i) => ({ name: `ch${String(i + 1)}`, url: `http://host/${String(i + 1)}` }));
    grid.render();
    const rest = edgeScrolling();
    rest(1000, 400);
    rest(1000, 680);
    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS + 600);

    const timeline = timelineOf();
    expect(timeline.scrollGoal).toBeGreaterThanOrEqual(208);
    expect(focusedChannel()).toBe(`ch${String(timeline.row + 1)}`);
    expect(timeline.row).toBeGreaterThan(Math.floor((680 - 58) / 104));
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('scrolls tall rows under the pointer for the wheel, keeping the focus there through a jitter', () => {
    state.channels = Array.from({ length: 20 }, (_, i) => ({ name: `ch${String(i + 1)}`, url: `http://host/${String(i + 1)}` }));
    grid.render();
    setInputMode('pointer');
    vi.advanceTimersByTime(1000);
    const timeline = timelineOf();
    // Row four sits under y=400, below the 58px ruler; 3 wheel steps scroll 312px (3 rows).
    for (let i = 0; i < 3; i++) {
      fire('nav:wheel', { deltaY: 100, clientX: 1000, clientY: 400 });
      vi.advanceTimersByTime(200);
    }
    expect(timeline.scrollGoal).toBe(312);
    expect(focusedChannel()).toBe('ch7');

    fire('nav:pointermove', { clientX: 1020, clientY: 410 });
    expect(focusedChannel()).toBe('ch7');
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  const hourly = (count: number, withDescription = (_i: number) => true) => {
    state.channels = Array.from({ length: count }, (_, i) => ({ name: `ch${String(i + 1)}`, url: `http://host/${String(i + 1)}` }));
    state.programmes = Object.fromEntries(state.channels.map((channel, i) => [channel.name,
      [10, 11, 12, 13, 14, 15].map(h => ({ ...prog(h, 0, h + 1, 0, `P${String(h)}`), description: withDescription(i) ? 'd' : '' }))]));
    grid.render();
  };
  // The focused row's place in the rows' view, from the ring.
  const ringTop = () => parseFloat(/translate\([^,]+, ([-\d.]+)px\)/.exec(ring().style.transform)?.[1] ?? 'NaN');

  it('keeps the focus on a shown row while the rows edge-scroll under a gap between cells', () => {
    hourly(30);
    const rest = edgeScrolling();
    // 13:00 is where the cells of every row leave a gap.
    const gap = Math.round(480 + 1440 / 3);
    rest(gap, 400);
    rest(gap, 680);
    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS + 1500);

    expect(timelineOf().scrollGoal).toBeGreaterThan(0);
    expect(ringTop()).toBeGreaterThanOrEqual(52);
    expect(ringTop() + 80).toBeLessThanOrEqual(690);
    expect(container.querySelectorAll('.focused')).toHaveLength(1);
  });

  it('shows a lock as soon as the parental state changes', () => {
    const enabled = vi.spyOn(ParentalControlService, 'enabled', 'get').mockReturnValue(true);
    const lockState = vi.spyOn(ParentalControlService, 'lockState').mockReturnValue(null);
    onTestFinished(() => { enabled.mockRestore(); lockState.mockRestore(); });
    const draw = TimelineView.prototype.draw;
    if (vi.isMockFunction(draw)) draw.mockRestore();
    (grid as unknown as { timelineDrawnHost: HTMLElement | null }).timelineDrawnHost = null;
    grid.render();
    expect(container.querySelector('.tl-row .lock-badge')).toBeNull();

    lockState.mockReturnValue('locked');
    (ParentalControlService as unknown as { listeners: Set<(changed: boolean) => void> }).listeners
      .forEach(listener => listener(false));
    vi.advanceTimersToNextFrame();

    expect(container.querySelector('.tl-row .tl-name .lock-badge.is-locked')).not.toBeNull();
  });

  it('pages into the past from the left edge only once paged away from the present', () => {
    const rest = edgeScrolling();
    const present = timelineOf().windowStartMs;
    rest(1000, 120);
    rest(500, 120);
    vi.advanceTimersByTime(2000);
    expect(timelineOf().windowStartMs).toBe(present);

    rest(1000, 120);
    rest(1890, 120);
    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS + 50);
    expect(timelineOf().windowStartMs).toBeGreaterThan(present);
    rest(1000, 120);
    rest(500, 120);
    vi.advanceTimersByTime(2000);
    expect(timelineOf().windowStartMs).toBe(present);
  });

  it('pages forward with the pointer pushed against the right edge of the screen', () => {
    const rest = edgeScrolling();
    const start = timelineOf().windowStartMs;
    rest(1000, 120);
    rest(1915, 120);
    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS + 100);
    expect(timelineOf().windowStartMs).toBeGreaterThan(start);
  });

  it('steps rows at about two a second at first and never more than eight', () => {
    state.channels = Array.from({ length: 200 }, (_, i) => ({ name: `ch${String(i + 1)}`, url: `http://host/${String(i + 1)}` }));
    grid.render();
    const rest = edgeScrolling();
    const rows = () => timelineOf().scrollGoal / 104;
    rest(1000, 400);
    rest(1000, 680);
    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS + 1000);
    expect(rows()).toBeGreaterThanOrEqual(2);
    expect(rows()).toBeLessThanOrEqual(4);

    vi.advanceTimersByTime(CONFIG.NAVIGATION.EDGE_SCROLL_RAMP_MS);
    const ramped = rows();
    vi.advanceTimersByTime(1000);
    expect(rows() - ramped).toBeGreaterThanOrEqual(7);
    expect(rows() - ramped).toBeLessThanOrEqual(9);
  });

  it('follows the clock to the next present page, its left edge staying shut under a resting pointer', () => {
    const rest = edgeScrolling();
    rest(1000, 120);
    rest(500, 120);
    vi.advanceTimersByTime(2000);
    expect(timelineOf().windowStartMs).toBe(new Date(Y, M, D, 12, 0).getTime());

    vi.advanceTimersByTime(31 * 60000);

    expect(timelineOf().windowStartMs).toBe(new Date(Y, M, D, 12, 30).getTime());
    // Noon Show ended at 12:30; the focus moves on to what comes next.
    expect(detail()).toContain('Afternoon');
  });

  it('leaves the archive lookup alone on a key that moves nothing', () => {
    grid.handleAction('left'); // Morning, the first program
    vi.advanceTimersByTime(1000);
    const schedule = vi.spyOn(EpgGrid.prototype as unknown as { scheduleArchiveLoad: () => void }, 'scheduleArchiveLoad');
    onTestFinished(() => schedule.mockRestore());

    grid.handleAction('left');

    expect(detail()).toContain('Morning');
    expect(schedule).not.toHaveBeenCalled();
  });

  it('never edge-scrolls from the ruler', () => {
    const rest = edgeScrolling();
    const start = timelineOf().windowStartMs;
    rest(1830, 20);
    vi.advanceTimersByTime(2000);
    expect(timelineOf().windowStartMs).toBe(start);
  });

  it('shows focused programme hero above the grid and a calm Watch live hint with no EPG data', () => {
    const hero = () => container.querySelector('.epg-hero')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    expect(hero()).toContain('Chan A');
    expect(hero()).toContain('11:30 – 12:30');
    expect(hero()).toContain('Sat 06/15 · 1h 0m');
    expect(hero()).toContain('Noon Show');
    expect(hero()).toContain('Noon Show description');

    grid.handleAction('down'); // Chan B has no programs
    expect(hero()).toContain('Chan B');
    expect(hero()).toContain('Watch live');
    expect(hero()).not.toContain('No information');
  });

  it('sizes the number column again for a new row list only', () => {
    const zeros: string[] = [];
    const measure = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, {
      get: (_target, name) => (name === 'measureText'
        ? (text: string) => { if (/^0+$/.test(text)) zeros.push(text); return { width: 10 * text.length }; }
        : () => undefined),
      set: () => true,
    }) as CanvasRenderingContext2D);
    onTestFinished(() => { measure.mockRestore(); });
    state.channels = Array.from({ length: 30 }, (_, i) => ({
      name: `ch${String(i + 1)}`, group: i < 5 ? 'News' : 'Sports', url: `http://host/${String(i + 1)}`,
    }));
    grid.render();
    const source = (timelineOf() as unknown as { source: { row(index: number): unknown } }).source;
    const row = vi.spyOn(source, 'row');
    zeros.length = 0;

    vi.advanceTimersByTime(60000);
    reminderMock.revision++;
    grid.render();
    epgMock.guideRevision++;
    grid.render();
    expect(zeros).toEqual([]);
    expect(row.mock.calls.every(([index]) => index < 12)).toBe(true);

    container.querySelector<HTMLElement>('[data-epg-pill="source:News"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(zeros).toEqual(['0']);
  });

  it('widens the name offset when the number column widens', () => {
    const measure = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, {
      get: (_target, name) => (name === 'measureText' ? () => ({ width: 100 }) : () => undefined),
      set: () => true,
    }) as CanvasRenderingContext2D);
    onTestFinished(() => { measure.mockRestore(); });
    state.channels = state.channels.slice();
    grid.render();

    expect(container.style.getPropertyValue('--tl-name-left')).toBe('210px');
  });

  it('offers to watch live from an aired programme without catch-up or a row without programs', () => {
    const hint = () => container.querySelector('.epg-hero .epg-hero-hint')?.textContent?.trim() ?? '';
    expect(hint()).toContain('Watch now'); // Noon Show, airing
    grid.handleAction('left'); // Morning, aired
    expect(hint()).toContain('Watch live');
    grid.handleAction('down'); // Chan B has no programs
    expect(hint()).toContain('Watch live');
  });

  it('asks before starting the program on air over from the timeline', async () => {
    state.channels = [{ ...state.channels[0], catchupSource: 'http://host/catchup/{start}' }];
    grid.render();
    grid.handleAction('select'); // Noon Show, airing
    grid.handleAction('right');
    grid.handleAction('select');
    await vi.advanceTimersByTimeAsync(0);
    expect(onSelect).toHaveBeenCalledWith(0, expect.objectContaining({ title: 'Noon Show' }), expect.anything());
  });

  it('marks a replayable aired programme with a replay state pill in the hero', () => {
    state.channels = [{ ...state.channels[0], catchupSource: 'http://host/c' }];
    grid.render();
    grid.handleAction('left'); // Morning, aired
    expect(container.querySelector('.epg-hero .epg-hero-state.is-replay .epg-replay-glyph')).not.toBeNull();
  });

  it('claims the wheel over the timeline only, leaving the top stage its own', () => {
    vi.advanceTimersByTime(1000);
    const wheel = (el: Element) => el.dispatchEvent(new CustomEvent('nav:wheel', {
      bubbles: true, cancelable: true, detail: { step: true, deltaY: 100 },
    }));
    for (const selector of ['.epg-search-wrap', '.epg-group-pill', '.epg-reminder-entry']) {
      expect(wheel(container.querySelector(selector)!), selector).toBe(true);
    }
    expect(focusedChannel()).toBe('Chan A');
    expect(wheel(surface())).toBe(false);
    expect(focusedChannel()).toBe('Chan B');
  });

  it('filters to Recently Watched pill items and reveals TabBar on Up from pills', () => {
    const onRevealTabBar = vi.fn();
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, onRevealTabBar, onManageReminders);
    Focus.setBase(() => grid.focusScope);
    recentMock.getItems.mockReturnValue([
      { kind: 'live', channel: state.channels[1], channelIndex: 1, updatedAt: 200 },
    ]);
    grid.render();
    container.querySelector<HTMLElement>('[data-epg-pill="builtin:recently-watched"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(rowCount()).toBe(1);
    expect(focusedChannel()).toBe('Chan B');
    grid.handleAction('up');
    expect(onRevealTabBar).toHaveBeenCalledOnce();
  });

  it('renders top-right PiP slot and expands on click, D-pad OK, or OK on playing channel', () => {
    const onExpandPip = vi.fn();
    const isPlayingChannel = vi.fn((idx: number) => idx === 0);
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, undefined, onManageReminders, {
      onExpandPip,
      isPlayingChannel,
    });
    Focus.setBase(() => grid.focusScope);
    grid.render();
    expect(container.querySelector('.epg-pip-slot')).toBeNull();
    expect(container.querySelector('.epg-view--timeline.has-epg-pip')).toBeNull();

    grid.setPipChannel(state.channels[0]);
    const slot = container.querySelector<HTMLElement>('.epg-pip-slot[data-epg-pip-expand]')!;
    expect(slot).not.toBeNull();
    expect(container.querySelector('.epg-view--timeline.has-epg-pip')).not.toBeNull();
    expect(slot.textContent).toContain('Chan A');

    // Clicking PiP slot expands without reloading.
    slot.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onExpandPip).toHaveBeenCalledTimes(1);

    // OK on the currently playing live channel expands without calling onChannelSelect.
    grid.handleAction('select');
    expect(onExpandPip).toHaveBeenCalledTimes(2);
    expect(onSelect).not.toHaveBeenCalled();

    // D-pad into PiP slot and press OK.
    grid.handleAction('up');
    for (let i = 0; i < 7; i++) grid.handleAction('right');
    Focus.flush();
    ringOn('.epg-pip-slot');
    grid.handleAction('select');
    expect(onExpandPip).toHaveBeenCalledTimes(3);

    grid.setPipChannel(null);
    expect(container.querySelector('.epg-pip-slot')).toBeNull();
    expect(container.querySelector('.epg-view--timeline.has-epg-pip')).toBeNull();
  });

  it('leaves the wheel to a modal prompt', () => {
    const prompt = document.createElement('div');
    document.body.appendChild(prompt);
    const modal = Focus.register({ id: scopeId('test.prompt'), root: prompt, restrict: 'self-only' });
    Focus.push(modal);
    vi.advanceTimersByTime(1000);
    fire('nav:wheel', { deltaY: 100 });
    Focus.pop(modal);

    expect(focusedChannel()).toBe('Chan A');
  });
});

describe('EpgGrid program translation (M6 declutter)', () => {
  let ready: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetProgramTranslationForTests();
    vi.restoreAllMocks();
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, undefined, onManageReminders);
    Focus.setBase(() => grid.focusScope);
    ready = vi.spyOn(LlmService, 'isReady').mockReturnValue(true);
    storageMock.getLlmConfig.mockReturnValue({ enabled: true, baseUrl: 'http://host/v1', model: 'm1' });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    resetProgramTranslationForTests();
    ready.mockRestore();
    storageMock.getLlmConfig.mockReturnValue({ enabled: false });
  });

  it('omits the AI translate hint in the hero and ignores Green', async () => {
    grid.render(true);
    expect(container.querySelector('[data-epg-translate]')).toBeNull();
    expect(container.querySelector('.epg-hint-translate')).toBeNull();
    grid.handleAction('green');
    await vi.advanceTimersByTimeAsync(TRANSLATION_DWELL_MS);
    expect(ProgramTranslation.active).toBe(false);
    expect(translatePrograms).not.toHaveBeenCalled();
  });
});

describe('EpgGrid live DVR', () => {
  let onPlayLiveDvr: Mock<(index: number, targetMs: number, scope?: ChannelScope, optimistic?: boolean) => void>;

  beforeEach(() => {
    LiveDvrRegistry.reset();
    storageMock.getGuideLayout.mockReturnValue('timeline');
    storageMock.getCatchupProgressList.mockReturnValue([]);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    onPlayLiveDvr = vi.fn();
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, undefined, onManageReminders, {
      onPlayLiveDvr,
    });
    Focus.setBase(() => grid.focusScope);
  });

  afterEach(() => {
    LiveDvrRegistry.reset();
  });

  it('updates timeline marks and hero replay state via LiveDvrRegistry subscription', () => {
    grid.render();
    const timeline = (grid as unknown as {
      timeline: {
        source: {
          revision(): string;
          marks(row: number, programme: unknown, now: number): { reminder: boolean; replay: boolean };
        };
      };
    }).timeline;
    const morning = state.programmes['Chan A'][0];
    const now = Date.now();
    const revBefore = timeline.source.revision();
    expect(timeline.source.marks(0, morning, now).replay).toBe(false);

    grid.handleAction('left'); // focus Morning (aired 10:00-11:00)
    expect(container.querySelector('.epg-hero .epg-hero-state.is-replay')).toBeNull();
    expect(container.querySelector('.epg-hero .epg-hero-hint')?.textContent).toContain('Watch live');

    LiveDvrRegistry.recordWindow(state.channels[0], 4 * 3600);
    expect(timeline.source.revision()).not.toBe(revBefore);
    expect(timeline.source.marks(0, morning, now).replay).toBe(true);
    expect(container.querySelector('.epg-hero .epg-hero-state.is-replay .epg-replay-glyph')).not.toBeNull();
    expect(container.querySelector('.epg-hero .epg-hero-hint')?.textContent).toContain('Watch from start');
  });

  it('calls onPlayLiveDvr optimistically within 12h when DVR status is unknown', async () => {
    const startMs = state.programmes['Chan A'][0].start.getTime(); // 2h ago
    grid.render();
    grid.handleAction('left'); // Morning (aired 10:00-11:00)
    grid.handleAction('select');
    await vi.advanceTimersByTimeAsync(0);

    expect(onPlayLiveDvr).toHaveBeenCalledWith(0, startMs, { group: 'builtin:all', playlist: undefined }, true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not call onPlayLiveDvr for a past program when recordNoDvr was recorded', async () => {
    LiveDvrRegistry.recordNoDvr(state.channels[0]);
    grid.render();
    grid.handleAction('left'); // Morning
    grid.handleAction('select');
    await vi.advanceTimersByTimeAsync(0);

    expect(onPlayLiveDvr).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(0, undefined, { group: 'builtin:all', playlist: undefined });
  });

  it('does not call onPlayLiveDvr optimistically for a past program older than 12h', async () => {
    state.programmes['Chan A'] = [
      {
        start: new Date(Y, M, D - 1, 22, 0), // 14h before noon
        stop: new Date(Y, M, D - 1, 23, 0),
        title: 'Old Show',
        description: '',
        category: '',
        icon: '',
      },
      ...state.programmes['Chan A'],
    ];
    grid.resetDay();
    grid.render();
    // Move left past Morning to Old Show (14h earlier).
    grid.handleAction('left');
    grid.handleAction('left');
    grid.handleAction('select');
    await vi.advanceTimersByTimeAsync(0);

    expect(onPlayLiveDvr).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(0, undefined, { group: 'builtin:all', playlist: undefined });
  });

  it('opens live start-over prompt on currently airing program >60s in when DVR covers it', async () => {
    const startMs = state.programmes['Chan A'][1].start.getTime(); // Noon Show 11:30-12:30 (30m in)
    LiveDvrRegistry.recordWindow(state.channels[0], 4 * 3600);
    grid.render();

    // Timeline opens directly on Noon Show (currently airing)
    grid.handleAction('select');
    expect(grid.isPromptVisible).toBe(true);
    const buttons = Array.from(document.querySelectorAll('.catchup-resume-btn')).map(el => el.textContent);
    expect(buttons).toEqual(['Watch live', 'Start over', 'Cancel']);
    grid.handleAction('select');
    expect(onSelect).toHaveBeenCalledWith(0, undefined, { group: 'builtin:all', playlist: undefined });
    expect(onPlayLiveDvr).not.toHaveBeenCalled();

    // Start over
    onSelect.mockClear();
    grid.handleAction('select');
    expect(grid.isPromptVisible).toBe(true);
    grid.handleAction('right');
    grid.handleAction('select');
    await vi.advanceTimersByTimeAsync(0);
    expect(onPlayLiveDvr).toHaveBeenCalledWith(0, startMs, { group: 'builtin:all', playlist: undefined }, false);

    // Cancel
    onPlayLiveDvr.mockClear();
    grid.handleAction('select');
    expect(grid.isPromptVisible).toBe(true);
    grid.handleAction('right');
    grid.handleAction('right');
    grid.handleAction('select');
    expect(onPlayLiveDvr).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('expands PiP when choosing Watch live from the live DVR prompt on the playing PiP channel', () => {
    const onExpandPip = vi.fn();
    Focus.uninstall();
    grid = new EpgGrid(container, onSelect, undefined, onManageReminders, {
      onPlayLiveDvr,
      isPlayingChannel: idx => idx === 0,
      onExpandPip,
    });
    Focus.setBase(() => grid.focusScope);
    LiveDvrRegistry.recordWindow(state.channels[0], 4 * 3600);
    grid.render();
    grid.handleAction('select');
    expect(grid.isPromptVisible).toBe(true);
    grid.handleAction('select');
    expect(onExpandPip).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('tunes live directly when airing program is younger than 60s even if DVR covers it', () => {
    state.programmes['Chan A'] = [
      prog(11, 59, 12, 30, 'Just Started'),
    ];
    state.programmes['Chan A'][0].start = new Date(Y, M, D, 11, 59, 30); // 30s before noon
    LiveDvrRegistry.recordWindow(state.channels[0], 4 * 3600);
    grid.render();
    grid.handleAction('select');
    expect(grid.isPromptVisible).toBe(false);
    expect(onSelect).toHaveBeenCalledWith(0, undefined, { group: 'builtin:all', playlist: undefined });
    expect(onPlayLiveDvr).not.toHaveBeenCalled();
  });
});
