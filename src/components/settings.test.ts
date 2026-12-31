// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import type { Channel, ChannelCycleMode, GuideLayout, ManualEpgSource, PlaylistEntry, TzMode } from '../types';
import type { AnimationMode } from '../services/motion-service';
import type { VideoQuality } from '../utils/video-quality';
import type { XtreamAccountInfo, XtreamLiveCategory } from '../services/xtream-client';
import type { ChannelHealthService, ChannelHealthSummary } from '../services/channel-health';
import type { ServiceInfo } from '../services/setup-client';
import type { CustomTheme } from '../config/custom-theme';
import type { LlmConfig } from '../services/llm/types';

const {
  state,
  storageMock,
  cacheMock,
  themeMock,
  toastMock,
  setupMock,
  uploadMock,
  xtreamMock,
  healthMock,
  motionMock,
  llmMock,
} = vi.hoisted(() => {
  const state = {
    // Message overrides, so a test can feed markup through a translation.
    messages: {} as Record<string, string>,
    playlists: [] as {
      id?: string;
      name: string;
      url: string;
      source?: 'upload' | 'url' | 'xtream';
      enabled?: boolean;
      count?: number;
      xtream?: {
        username: string;
        password: string;
        liveCategories?: { mode: 'include' | 'exclude'; ids: string[] };
      };
    }[],
    manualEpgSources: [] as ManualEpgSource[],
    autoPlay: false,
    livePreview: false,
    animationMode: 'reduced' as AnimationMode,
    theme: 'midnight' as string,
    customThemes: [] as CustomTheme[],
    overlayStyle: 'dark' as string,
    textSize: '100' as string,
    tzMode: 'device' as TzMode,
    channelCycleMode: 'global' as ChannelCycleMode,
    liveReconnectAttempts: 3,
    headerPlayback: 'luna' as 'off' | 'luna' | 'proxy',
    videoQuality: 'auto' as VideoQuality,
    numberEntryOsdTimeoutMs: 1200,
    playerOsdTimeoutMs: 5000,
    playlistRefreshHours: 6,
    epgRefreshHours: 6,
    xtreamCatalogRefreshHours: 6,
    showHidden: false,
    tzOffset: null as number | null,
    epgOffsets: {} as Record<string, number>,
    locale: 'system' as const,
    onlineSubtitles: {
      preferredLanguage: '',
      subdl: { apiKey: '' },
      opensubtitles: { apiKey: '', username: '', password: '', token: '', tokenTs: 0 },
      assrt: { apiKey: '' },
    },
    llm: null as unknown as LlmConfig,
  };
  return {
    state,
    llmMock: {
      usageToday: vi.fn(() => ({
        day: '2026-01-01',
        features: { f1: { requests: 3, inputTokens: 1200, outputTokens: 34 } } as Record<string, { requests: number; inputTokens: number; outputTokens: number }>,
      })),
      testConnection: vi.fn<(config: LlmConfig) => Promise<{ models: string[]; capabilities: unknown; contextTokens?: number }>>(),
      listModels: vi.fn<(config: LlmConfig) => Promise<string[]>>(),
    },
    cacheMock: {
      clearAllCachedData: vi.fn(async () => {}),
      getCacheUsage: vi.fn(async () => ({
        total: { bytes: 438 * 1024 * 1024, entries: 12 },
        categories: {
          playlist: { bytes: 19 * 1024 * 1024, entries: 1 },
          epg: { bytes: 92 * 1024 * 1024, entries: 2 },
          catalog: { bytes: 286 * 1024 * 1024, entries: 7 },
          subtitle: { bytes: 41 * 1024 * 1024, entries: 2 },
          health: { bytes: 0, entries: 0 },
          search: { bytes: 3 * 1024 * 1024, entries: 2 },
          ai: { bytes: 0, entries: 0 },
        },
        budgetBytes: 1024 * 1024 * 1024 as number | null,
        originUsageBytes: null,
        quotaBytes: null,
      })),
    },
    themeMock: {
      previewTheme: vi.fn(), applyTheme: vi.fn(), initTheme: vi.fn(), applyTextSize: vi.fn(),
      installCustomThemes: vi.fn(), setDraftTheme: vi.fn(), readPresetVars: vi.fn(() => ({})),
      DRAFT_THEME_ID: 'custom-draft',
    },
    motionMock: {
      applyAnimationMode: vi.fn(),
    },
    storageMock: {
      getPlaylists: vi.fn(() => state.playlists),
      getManualEpgSources: vi.fn(() => state.manualEpgSources.map(source => ({
        ...source,
        playlistIds: source.playlistIds.slice(),
      }))),
      getAutoPlay: vi.fn(() => state.autoPlay),
      getLivePreview: vi.fn(() => state.livePreview),
      getAnimationMode: vi.fn(() => state.animationMode),
      getTheme: vi.fn(() => state.theme),
      getCustomThemes: vi.fn(() => state.customThemes.map(theme => ({ ...theme }))),
      setCustomThemes: vi.fn((themes: CustomTheme[]) => { state.customThemes = themes; return true; }),
      getOverlayStyle: vi.fn(() => state.overlayStyle),
      getTextSize: vi.fn(() => state.textSize),
      getTzMode: vi.fn(() => state.tzMode),
      getGuideLayout: vi.fn((): GuideLayout => 'schedule'),
      getChannelCycleMode: vi.fn(() => state.channelCycleMode),
      getLiveReconnectAttempts: vi.fn(() => state.liveReconnectAttempts),
      getHeaderPlayback: vi.fn(() => state.headerPlayback),
      getVodProxy: vi.fn(() => false),
      setVodProxy: vi.fn<(enabled: boolean) => void>(),
      getVideoQuality: vi.fn(() => state.videoQuality),
      getNumberEntryOsdTimeoutMs: vi.fn(() => state.numberEntryOsdTimeoutMs),
      getUpNextTiming: vi.fn(() => 'after'),
      setUpNextTiming: vi.fn(),
      getPlayerOsdTimeoutMs: vi.fn(() => state.playerOsdTimeoutMs),
      getPlaylistRefreshIntervalHours: vi.fn(() => state.playlistRefreshHours),
      getEpgRefreshIntervalHours: vi.fn(() => state.epgRefreshHours),
      getXtreamCatalogRefreshIntervalHours: vi.fn(
        () => state.xtreamCatalogRefreshHours,
      ),
      getEpgTzOffset: vi.fn(() => state.tzOffset),
      getEpgOffsets: vi.fn(() => ({ ...state.epgOffsets })),
      getLocalePreference: vi.fn(() => state.locale),
      getOnlineSubtitleConfig: vi.fn(() => state.onlineSubtitles),
      getLlmConfig: vi.fn(() => state.llm),
      setLlmConfig: vi.fn((config: LlmConfig) => { state.llm = config; return true; }),
      getSelectedXtreamAccountId: vi.fn((): string | null => null),
      setSelectedXtreamAccountId: vi.fn(),
      getLiveCategorySnapshot: vi.fn(() => null),
      setLiveCategorySnapshot: vi.fn(),
      getShowHiddenChannels: vi.fn(() => state.showHidden),
      setShowHiddenChannels: vi.fn((v: boolean) => { state.showHidden = v; }),
      getChannelCustomization: vi.fn(() => null),
      setChannelCustomization: vi.fn(),
      clearChannelCustomization: vi.fn(),
      setPlaylists: vi.fn<(playlists: PlaylistEntry[]) => boolean>(() => true),
      setManualEpgSources: vi.fn((sources: ManualEpgSource[]) => {
        state.manualEpgSources = sources.map(source => ({
          ...source,
          playlistIds: source.playlistIds.slice(),
        }));
        return true;
      }),
      setAutoPlay: vi.fn(),
      setLivePreview: vi.fn((value: boolean) => { state.livePreview = value; }),
      setAnimationMode: vi.fn((value: AnimationMode) => { state.animationMode = value; }),
      setTheme: vi.fn((id: string) => { state.theme = id; }),
      setOverlayStyle: vi.fn((s: string) => { state.overlayStyle = s; }),
      setTextSize: vi.fn((s: string) => { state.textSize = s; }),
      setTzMode: vi.fn(),
      setGuideLayout: vi.fn(),
      setChannelCycleMode: vi.fn((m: ChannelCycleMode) => { state.channelCycleMode = m; }),
      setHeaderPlayback: vi.fn((mode: 'off' | 'luna' | 'proxy') => { state.headerPlayback = mode; }),
      setVideoQuality: vi.fn((quality: VideoQuality) => { state.videoQuality = quality; }),
      setLiveReconnectAttempts: vi.fn((attempts: number) => {
        state.liveReconnectAttempts = attempts;
      }),
      setNumberEntryOsdTimeoutMs: vi.fn((timeout: number) => {
        state.numberEntryOsdTimeoutMs = timeout;
      }),
      setPlayerOsdTimeoutMs: vi.fn((timeout: number) => {
        state.playerOsdTimeoutMs = timeout;
      }),
      setPlaylistRefreshIntervalHours: vi.fn((hours: number) => {
        state.playlistRefreshHours = hours;
      }),
      setEpgRefreshIntervalHours: vi.fn((hours: number) => {
        state.epgRefreshHours = hours;
      }),
      setXtreamCatalogRefreshIntervalHours: vi.fn((hours: number) => {
        state.xtreamCatalogRefreshHours = hours;
      }),
      setEpgOffsets: vi.fn((offsets: Record<string, number>) => {
        state.epgOffsets = { ...offsets };
      }),
      migrateCatchupEpgOffsets: vi.fn(),
      setLocalePreference: vi.fn(),
      setOnlineSubtitleConfig: vi.fn((cfg: typeof state.onlineSubtitles) => { state.onlineSubtitles = cfg; return true; }),
      remove: vi.fn(),
      clearRecentlyWatched: vi.fn(),
      clearWatchlist: vi.fn(),
      clearResumeList: vi.fn(),
      getResumeList: vi.fn((_accountId: string): unknown[] => []),
      getWatchlist: vi.fn((_accountId: string, _kind: 'vod' | 'series'): unknown[] => []),
    },
    toastMock: { showToast: vi.fn() },
    setupMock: {
      // Default to "service unreachable" so render's async refreshSetupInfo is a
      // no-op for existing tests. Tests can override via mockResolvedValueOnce.
      getInfo: vi.fn(async (): Promise<ServiceInfo | null> => null),
      resetPairing: vi.fn(async (): Promise<boolean> => true),
    },
    uploadMock: {
      remove: vi.fn(async () => true),
      reconcile: vi.fn(async () => undefined),
    },
    // Default to "unverifiable" so a stray Check is inert; tests opt in with
    // mockResolvedValueOnce. Never touches the network.
    xtreamMock: {
      getAccountInfo: vi.fn(async (): Promise<XtreamAccountInfo | null> => null),
      getLiveCategories: vi.fn(async (): Promise<XtreamLiveCategory[]> => []),
    },
    healthMock: {
      getSummary: vi.fn((channels: unknown[]) => ({
        total: channels.length,
        unknown: channels.length,
        healthy: 0,
        suspect: 0,
        unavailable: 0,
      })),
      checkAll: vi.fn(async (
        _channels: Channel[],
        _options?: Parameters<typeof ChannelHealthService.checkAll>[1],
      ): Promise<ChannelHealthSummary> => ({
        total: 0,
        unknown: 0,
        healthy: 0,
        suspect: 0,
        unavailable: 0,
      })),
      reset: vi.fn(),
    },
  };
});

vi.mock('../services/storage-service', () => ({
  NUMBER_ENTRY_OSD_TIMEOUT_MS_OPTIONS: [1200, 1800, 2500, 3000, 3500],
  LIVE_RECONNECT_ATTEMPT_OPTIONS: [0, 1, 2, 3, 4, 5, -1],
  UP_NEXT_TIMING_OPTIONS: ['off', 'after', '30', '60', '120', '180', '300'],
  PLAYER_OSD_TIMEOUT_MS_OPTIONS: [3000, 5000, 8000, 10000, 12000],
  REFRESH_INTERVAL_HOUR_OPTIONS: [0, 1, 3, 6, 12, 24],
  XTREAM_CATALOG_REFRESH_HOUR_OPTIONS: [1, 3, 6, 12, 24],
  StorageService: storageMock,
}));
vi.mock('../services/theme-service', () => themeMock);
vi.mock('../services/llm/llm-service', () => ({ LlmService: llmMock }));
vi.mock('../services/motion-service', () => ({
  ANIMATION_MODES: ['essential', 'reduced', 'full'],
  applyAnimationMode: motionMock.applyAnimationMode,
}));
vi.mock('../services/idb-cache', () => cacheMock);
vi.mock('./toast', () => ({ showToast: toastMock.showToast }));
vi.mock('../services/xtream-client', () => ({
  createXtreamClient: () => ({
    getAccountInfo: xtreamMock.getAccountInfo,
    getLiveCategories: xtreamMock.getLiveCategories,
  }),
}));
vi.mock('../services/upload-client', () => ({
  UploadClient: uploadMock,
  uploadIdFromUrl: (url: string) => {
    const m = url.match(/\/uploads\/([^/]+?)(?:\.m3u)?$/i);
    return m ? decodeURIComponent(m[1]) : '';
  },
}));
vi.mock('../services/reminder-service', () => ({
  ReminderService: {
    migrateEpgOffsets: vi.fn(),
    listManageable: vi.fn(() => []),
  },
}));
vi.mock('../services/setup-client', () => ({ SetupClient: setupMock }));
vi.mock('../services/channel-health', () => ({ ChannelHealthService: healthMock }));
vi.mock('../i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../i18n')>();
  return {
    ...actual,
    t: (key: Parameters<typeof actual.t>[0], params?: Parameters<typeof actual.t>[1]) =>
      state.messages[key] ?? actual.t(key, params),
  };
});

import { Settings } from './settings';
import { setLocale } from '../i18n';
import { PlaylistService } from '../services/playlist-service';
import { EpgService } from '../services/epg-service';
import { channelKey } from '../utils/channel';
import { xtreamEpgUrl } from '../utils/xtream-url';
import { hide, show } from '../utils/dom';
import { Focus } from '../navigation/focus-scope';
import { CONFIG } from '../config';
import { defaultLlmConfig } from '../services/llm/config';
import { ProgramGenres } from '../services/program-genres';
import { scopeId } from '../test/scope-id';

let container: HTMLElement;
let onSave: Mock<ConstructorParameters<typeof Settings>[1]>;
let onChannelsChanged: Mock<NonNullable<ConstructorParameters<typeof Settings>[2]>>;
let settings: Settings;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  state.messages = {};
  state.playlists = [];
  state.manualEpgSources = [];
  state.autoPlay = false;
  state.livePreview = false;
  state.animationMode = 'reduced';
  state.theme = 'midnight';
  state.customThemes = [];
  state.overlayStyle = 'dark';
  state.textSize = '100';
  state.liveReconnectAttempts = 3;
  state.headerPlayback = 'luna';
  state.videoQuality = 'auto';
  state.numberEntryOsdTimeoutMs = 1200;
  state.playerOsdTimeoutMs = 5000;
  state.playlistRefreshHours = 6;
  state.epgRefreshHours = 6;
  state.xtreamCatalogRefreshHours = 6;
  state.epgOffsets = {};
  PlaylistService.epgSources = [];
  PlaylistService.allChannels = [];
  PlaylistService.channels = [];
  storageMock.getSelectedXtreamAccountId.mockReturnValue(null);
  state.onlineSubtitles = {
    preferredLanguage: '',
    subdl: { apiKey: '' },
    opensubtitles: { apiKey: '', username: '', password: '', token: '', tokenTs: 0 },
    assrt: { apiKey: '' },
  };
  state.llm = { ...defaultLlmConfig(), baseUrl: 'http://ai.test/v1', model: 'm1' };
  vi.clearAllMocks();
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.appendChild(container);
  onSave = vi.fn<ConstructorParameters<typeof Settings>[1]>();
  onChannelsChanged = vi.fn<NonNullable<ConstructorParameters<typeof Settings>[2]>>();
  settings = new Settings(container, onSave, onChannelsChanged);
  Focus.setBase(() => settings.focusScope);
});

function click(selector: string): void {
  container.querySelector<HTMLElement>(selector)!
    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

afterEach(() => Focus.uninstall());

describe('Settings.render', () => {
  it('keeps one category band across renders and only slides to a neighbor', () => {
    settings.render();
    const band = container.querySelector<HTMLElement>('.settings-nav-band')!;
    expect(band).not.toBeNull();
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.settings-nav-item'));
    rows.forEach((row, i) => Object.defineProperty(row, 'offsetTop', { value: i * 64 }));
    const focus = (i: number) => rows[i].dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    const style = vi.spyOn(window, 'getComputedStyle');
    try {
      focus(0);
      style.mockClear();
      focus(1);
      expect(style).not.toHaveBeenCalledWith(band);
      focus(3);
      expect(style).toHaveBeenCalledWith(band);
      expect(band.style.transform).toBe('translate3d(0px, 192px, 0px)');
      settings.render();
      expect(container.querySelector('.settings-nav-band')).toBe(band);
    } finally {
      style.mockRestore();
    }
  });

  it('renders the category sidebar with General first', () => {
    settings.render();
    const labels = Array.from(container.querySelectorAll('.settings-nav-item'))
      .map((item) => item.textContent?.trim());
    expect(labels).toEqual([
      'General',
      'Sources',
      'Program Guide',
      'Appearance',
      'Playback',
      'System',
    ]);
    const navOrder = Array.from(container.querySelectorAll<HTMLElement>('.settings-nav-item'))
      .map(item => item.dataset.settingsTarget);
    const contentOrder = Array.from(
      container.querySelectorAll<HTMLElement>('.settings-scroll > .settings-category'),
    ).map(item => item.dataset.settingsCategory);
    expect(contentOrder).toEqual(navOrder);
    expect(container.querySelector('.settings-nav-item.active')?.getAttribute('data-settings-target'))
      .toBe('general');
    expect(container.querySelector('.settings-nav-help')?.textContent)
      .toContain('Choose category');
    expect(container.querySelector('.settings-nav-help')?.textContent)
      .toContain('Enter / return');
  });

  it('starts a manual channel health check from the Channels section', async () => {
    PlaylistService.allChannels = [{
      id: 'ch1',
      name: 'Alpha',
      logo: '',
      group: '',
      url: 'http://host/a',
      extras: null,
      playlistIds: [],
      catchup: '',
      catchupSource: '',
      catchupDays: 0,
    }];
    PlaylistService.channels = PlaylistService.allChannels;
    settings.render();

    expect(container.querySelector('.channel-health-summary')?.textContent)
      .toContain('Not checked: 1');
    click('#check-channel-health');

    await vi.waitFor(() => {
      expect(healthMock.checkAll).toHaveBeenCalledWith(
        PlaylistService.allChannels,
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          onProgress: expect.any(Function),
        }),
      );
      expect(toastMock.showToast).toHaveBeenCalledWith('Channel health check complete');
    });
  });

  it('pauses, resumes, and cancels a channel health check', async () => {
    PlaylistService.allChannels = [{
      id: 'ch1',
      name: 'Alpha',
      logo: '',
      group: '',
      url: 'http://host/a',
      extras: null,
      playlistIds: [],
      catchup: '',
      catchupSource: '',
      catchupDays: 0,
    }];
    PlaylistService.channels = PlaylistService.allChannels;
    let options: {
      signal?: AbortSignal;
      waitWhilePaused?: () => Promise<void>;
    } = {};
    let finish = (): void => {};
    healthMock.checkAll.mockImplementationOnce(async (_channels, value) => {
      options = value ?? {};
      await new Promise<void>(resolve => { finish = resolve; });
      return {
        total: 1,
        unknown: 1,
        healthy: 0,
        suspect: 0,
        unavailable: 0,
      };
    });
    settings.render();
    click('#check-channel-health');
    await vi.waitFor(() => expect(container.querySelector('#pause-channel-health')).not.toBeNull());

    click('#pause-channel-health');
    expect(container.querySelector('#pause-channel-health')?.textContent?.trim()).toBe('Continue');
    const resumed = options.waitWhilePaused?.();
    click('#pause-channel-health');
    await resumed;
    expect(container.querySelector('#pause-channel-health')?.textContent?.trim()).toBe('Pause');

    click('#pause-channel-health');
    const cancelled = options.waitWhilePaused?.();
    click('#cancel-channel-health');
    await cancelled;
    expect(options.signal?.aborted).toBe(true);
    finish();
    await vi.waitFor(() => expect(container.querySelector('#check-channel-health')).not.toBeNull());
  });

  it('groups language and time zone under General, with autoplay under Playback', () => {
    settings.render();
    expect(container.querySelectorAll('.settings-section > .settings-section-title'))
      .toHaveLength(container.querySelectorAll('.settings-section').length);
    expect(container.querySelector('#app-language')?.closest('[data-settings-category]')
      ?.getAttribute('data-settings-category')).toBe('general');
    expect(container.querySelector('#tz-mode')?.closest('[data-settings-category]')
      ?.getAttribute('data-settings-category')).toBe('guide');
    expect(container.querySelector('#auto-play')?.closest('[data-settings-category]')
      ?.getAttribute('data-settings-category')).toBe('playback');
    expect(container.querySelector('#clear-recently-watched')?.closest('[data-settings-category]')
      ?.getAttribute('data-settings-category')).toBe('system');
    expect(container.querySelector('#settings-general')?.textContent).not.toContain('Display');
    expect(container.querySelector('.settings-section .settings-section')).toBeNull();
  });

  it('opens reminder management from the count-bearing guide entry', () => {
    const onManageReminders = vi.fn();
    settings.focusScope.dispose();
    settings = new Settings(container, onSave, onChannelsChanged, onManageReminders);
    settings.render();

    expect(container.querySelector('#manage-reminders')?.textContent?.trim())
      .toBe('Manage Reminders (0)');
    click('#manage-reminders');
    expect(onManageReminders).toHaveBeenCalledOnce();
  });

  it('shows an empty hint when there are no playlists', () => {
    settings.render();
    expect(container.querySelector('#playlist-entries .empty-hint')?.textContent).toBe('No playlists added yet');
  });

  it('keeps disabled time correction controls visible before an EPG source is loaded', () => {
    settings.render();

    expect(container.querySelector('#epg-offset-source')).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>(
      '#epg-offset-source .dropdown-trigger',
    )?.disabled).toBe(true);
    expect(container.querySelectorAll('.epg-offset-stepper button:disabled')).toHaveLength(3);
    expect(container.querySelector('#settings-guide')?.textContent)
      .not.toContain('Load the program guide to discover sources');
  });

  it('places the EPG source dropdown and offset buttons in one control row', () => {
    state.manualEpgSources = [{ url: 'http://host/epg.xml', playlistIds: [] }];
    settings.render();

    const controls = container.querySelector('.epg-offset-controls')!;
    expect(controls.children[0]?.id).toBe('epg-offset-source');
    expect(controls.children[1]?.classList.contains('epg-offset-stepper')).toBe(true);
  });

  it('renders a row per configured playlist with its values', () => {
    state.playlists = [{ name: 'P1', url: 'http://a' }, { name: 'P2', url: 'http://b' }];
    state.manualEpgSources = [{ url: 'http://epg', playlistIds: [] }];
    settings.render();
    const names = Array.from(container.querySelectorAll<HTMLInputElement>('.playlist-name'));
    const urls = Array.from(container.querySelectorAll<HTMLInputElement>('.playlist-url'));
    expect(names.map(n => n.value)).toEqual(['P1', 'P2']);
    expect(urls.map(u => u.value)).toEqual(['http://a', 'http://b']);
    expect(container.querySelector<HTMLInputElement>('.manual-epg-url')!.value)
      .toBe('http://epg');
  });

  it('uses type="url" on URL inputs so the webOS keyboard shows URL keys', () => {
    state.playlists = [
      { id: 'p1', name: 'P1', url: 'http://a', source: 'url' },
    ];
    state.manualEpgSources = [{ url: 'http://epg', playlistIds: [] }];
    settings.render();
    click('#add-playlist');

    const urlInputs = Array.from(container.querySelectorAll<HTMLInputElement>(
      '.playlist-url, .manual-epg-url'));
    expect(urlInputs).toHaveLength(3);
    expect(urlInputs.map(input => input.type)).toEqual(['url', 'url', 'url']);
    expect(container.querySelector<HTMLInputElement>('.playlist-name')!.type).toBe('text');
  });

  it('persists a disabled M3U source without deleting it', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    click('#playlist-entries .source-toggle');
    expect(container.querySelector('#playlist-entries [data-source-entry]')
      ?.classList.contains('source-disabled')).toBe(true);

    click('#save-settings');

    expect(storageMock.setPlaylists).toHaveBeenCalledWith([
      { id: 'p1', name: 'P1', url: 'http://a', source: 'url', enabled: false },
    ]);
    expect(onSave).toHaveBeenCalledWith('reload');
  });

  it('asks the parental guard before turning a source off, not on', () => {
    const authorize = vi.fn();
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    settings.focusScope.dispose();
    settings = new Settings(
      container, onSave, onChannelsChanged, undefined, undefined, undefined, authorize);
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const entry = () => container.querySelector('#playlist-entries [data-source-entry]')!;

    click('#playlist-entries .source-toggle');
    expect(authorize).toHaveBeenCalledWith('p1', expect.any(Function), true);
    expect(entry().classList.contains('source-disabled')).toBe(false);

    authorize.mock.calls[0][1]();
    expect(entry().classList.contains('source-disabled')).toBe(true);
    click('#playlist-entries .source-toggle');
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(entry().classList.contains('source-disabled')).toBe(false);
  });

  it('reflects the auto-play state on the toggle', () => {
    state.autoPlay = true;
    settings.render();
    expect(container.querySelector('#auto-play .toggle-option.active')!.getAttribute('data-value')).toBe('on');
  });

  it('renders animation, reconnect, and refresh controls under System', () => {
    settings.render();
    const system = container.querySelector('#settings-system')!;
    expect(system.querySelector('.settings-section-title')?.textContent).toBe('System');
    const items = system.querySelectorAll('.settings-advanced-row');
    expect(items).toHaveLength(7);
    expect(Array.from(system.querySelectorAll('.settings-advanced-group'))
      .map(group => group.textContent?.trim())
      .filter(Boolean))
      .toEqual(['Interface', 'Playback', 'On-screen display', 'Background refresh']);
    expect(items[0].querySelector('.settings-item-title')?.textContent)
      .toBe('Animation mode');
    expect(items[0].querySelector('.settings-advanced-control')?.children)
      .toHaveLength(1);
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#animation-mode .toggle-option',
    )).map(option => option.dataset.value))
      .toEqual(['essential', 'reduced', 'full']);
    expect(container.querySelector('#animation-mode .toggle-option.active')
      ?.getAttribute('data-value')).toBe('reduced');
    expect(items[1].querySelector('.settings-item-title')?.textContent)
      .toBe('Live reconnect attempts');
    expect(items[1].querySelector('.settings-advanced-control')?.children).toHaveLength(1);
    expect(container.querySelector('#live-reconnect-attempts')?.getAttribute('data-value'))
      .toBe('3');
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#live-reconnect-attempts [data-dropdown-value]',
    )).map(option => option.dataset.dropdownValue))
      .toEqual(['0', '1', '2', '3', '4', '5', '-1']);
    expect(container.querySelector('#live-reconnect-attempts [data-dropdown-value="-1"]')?.textContent?.trim())
      .toBe('Unlimited');
    expect(items[2].querySelector('.settings-item-title')?.textContent)
      .toBe('HTTP headers');
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#header-playback .toggle-option',
    )).map(option => option.textContent))
      .toEqual(['Off', 'Media service', 'Local proxy']);
    expect(items[3].querySelector('.settings-item-title')?.textContent)
      .toBe('Number Entry OSD timeout');
    expect(container.querySelector('#number-entry-osd-timeout')?.getAttribute('data-value'))
      .toBe('1200');
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#number-entry-osd-timeout [data-dropdown-value]',
    )).map(option => option.textContent))
      .toEqual(['1.2 seconds', '1.8 seconds', '2.5 seconds', '3 seconds', '3.5 seconds']);
    expect(items[4].querySelector('.settings-item-title')?.textContent)
      .toBe('Player OSD auto-hide delay');
    expect(container.querySelector('#player-osd-timeout')?.getAttribute('data-value'))
      .toBe('5000');
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#player-osd-timeout [data-dropdown-value]',
    )).map(option => option.textContent))
      .toEqual(['3 seconds', '5 seconds', '8 seconds', '10 seconds', '12 seconds']);
    expect(container.querySelector('#playlist-refresh-interval')
      ?.getAttribute('data-value')).toBe('6');
    expect(container.querySelector('#epg-refresh-interval')
      ?.getAttribute('data-value')).toBe('6');
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#playlist-refresh-interval [data-dropdown-value]',
    )).map(option => option.dataset.dropdownValue))
      .toEqual(['0', '1', '3', '6', '12', '24']);
    expect(Array.from(container.querySelectorAll<HTMLElement>(
      '#playlist-refresh-interval [data-dropdown-value]',
    )).map(option => option.textContent))
      .toEqual(['Off', '1 hour', '3 hours', '6 hours', '12 hours', '24 hours']);
    expect(container.querySelector('#vod-proxy')).toBeNull();
    expect(container.querySelector('#xtream-catalog-refresh-interval')).toBeNull();
    expect(container.querySelector('#guide-layout')).toBeNull();
    expect(container.querySelector('#overlay-style')).toBeNull();
    expect(container.querySelector('#live-preview-setting')).toBeNull();
    expect(container.querySelector('#up-next-timing')).toBeNull();
    expect(container.querySelector('#settings-subtitles')).toBeNull();
    expect(container.querySelector('#settings-ai')).toBeNull();
  });

  it('persists and applies the selected animation mode', () => {
    settings.render();
    click('#animation-mode [data-value="full"]');
    click('#save-settings');
    expect(storageMock.setAnimationMode).toHaveBeenCalledWith('full');
    expect(motionMock.applyAnimationMode).toHaveBeenCalledWith('full');
  });

  it('persists the selected number entry and player OSD timeouts', () => {
    settings.render();
    click('#number-entry-osd-timeout [data-dropdown-value="1800"]');
    click('#player-osd-timeout [data-dropdown-value="8000"]');
    click('#save-settings');
    expect(storageMock.setNumberEntryOsdTimeoutMs).toHaveBeenCalledWith(1800);
    expect(storageMock.setPlayerOsdTimeoutMs).toHaveBeenCalledWith(8000);
  });

  // Left moves within a line by measuring peers, and a collapsed control has no
  // vertical overlap with its row, so the overlap guard alone rejects it. With
  // the leading swatch collapsed the second one has no peer to its left, so
  // left leaves the row for the category sidebar.
  it('left skips a collapsed peer instead of focusing it', () => {
    settings.render();

    const swatches = Array.from(container.querySelectorAll<HTMLElement>('.theme-swatch'));
    expect(swatches.length).toBeGreaterThan(1);
    swatches[1].dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));

    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function stub(this: Element): DOMRect {
      const index = swatches.indexOf(this as HTMLElement);
      if (index < 0) return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 } as DOMRect;
      if (index === 0) return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 } as DOMRect;
      const left = 110 * index;
      return { width: 100, height: 100, top: 0, left, bottom: 100, right: left + 100 } as DOMRect;
    };
    try {
      settings.handleAction('left');
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }

    expect(swatches[0].classList.contains('focused')).toBe(false);
    expect(container.querySelector('.settings-nav-item.focused')).not.toBeNull();
  });

  type Rect = [number, number, number, number];
  // Lays Settings out on lines (the categories | Language; Refresh All Data,
  // Clear Cache; Cancel, Save) with Reset off to the right, and presses a key.
  const onLines = (
    run: (press: (from: string, action: 'left' | 'right' | 'up' | 'down') => string) => void,
    layout: Record<string, Rect> = {},
  ) => {
    settings.render();
    const $el = (selector: string) => container.querySelector<HTMLElement>(selector)!;
    const rects = new Map<Element, Rect>(
      Array.from(container.querySelectorAll('.settings-nav-item'), (item, i): [Element, Rect] => [item, [0, 100 + 70 * i, 300, 60]]),
    );
    const lines: Record<string, Rect> = {
      '#app-language .dropdown-trigger': [400, 100, 300, 60],
      '#refresh-data': [400, 200, 200, 60],
      '#clear-cache': [720, 200, 200, 60],
      '#cancel-settings': [1300, 900, 200, 60],
      '#save-settings': [1520, 900, 200, 60],
      '#reset-app': [1800, 800, 100, 60],
      ...layout,
    };
    for (const selector of Object.keys(lines)) rects.set($el(selector), lines[selector]);
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function stub(this: Element): DOMRect {
      const [left, top, width, height] = rects.get(this) ?? [0, 0, 0, 0];
      return { left, top, width, height, right: left + width, bottom: top + height } as DOMRect;
    };
    try {
      run((from, action) => {
        $el(from).dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
        settings.handleAction(action);
        const to = container.querySelector<HTMLElement>('[data-focusable].focused');
        if (to?.classList.contains('settings-nav-item')) return 'category';
        return to?.closest('[id]')?.id ?? '';
      });
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  };

  // A control on the next line, or in the actions bar, lies right of the end
  // of a line too: Right must not take it.
  it('keeps Right on the line and stops at its end', () => {
    onLines((press) => {
      expect(press('#app-language .dropdown-trigger', 'right')).toBe('app-language');
      expect(press('#refresh-data', 'right')).toBe('clear-cache');
      expect(press('#clear-cache', 'right')).toBe('clear-cache');
      expect(press('#cancel-settings', 'right')).toBe('save-settings');
      expect(press('#save-settings', 'right')).toBe('save-settings');
    });
  });

  it('keeps Left on the line, and leaves its start for the category', () => {
    onLines((press) => {
      expect(press('#clear-cache', 'left')).toBe('refresh-data');
      expect(press('#refresh-data', 'left')).toBe('category');
      expect(press('#save-settings', 'left')).toBe('cancel-settings');
      expect(press('#cancel-settings', 'left')).toBe('category');
    });
  });

  // The pane's scroll position picks the highlighted category, which a
  // control the pointer left focus on may lie below.
  it('leaves a line for the category of the control, not the one highlighted', () => {
    onLines((press) => {
      expect(container.querySelector<HTMLElement>('.settings-nav-item.active')!.dataset.settingsTarget).toBe('general');
      expect(press('#refresh-data', 'left')).toBe('category');
      expect(container.querySelector<HTMLElement>('.settings-nav-item.focused')!.dataset.settingsTarget).toBe('system');
    });
  });

  // A wide control far up the column of Cancel must not beat the line just
  // above it.
  it('takes Up from the actions bar to the nearest line above', () => {
    onLines((press) => {
      expect(press('#cancel-settings', 'up')).toBe('clear-cache');
    }, {
      '#app-language .dropdown-trigger': [1200, 500, 600, 60],
      '#refresh-data': [400, 800, 200, 60],
      '#clear-cache': [620, 800, 200, 60],
      '#reset-app': [1800, 300, 100, 60],
    });
  });

  it('walks Down the pane line by line, and from its last line to Cancel', () => {
    onLines((press) => {
      expect(press('#app-language .dropdown-trigger', 'down')).toBe('refresh-data');
      expect(press('#clear-cache', 'down')).toBe('reset-app');
      expect(press('#reset-app', 'down')).toBe('cancel-settings');
    }, { '#reset-app': [720, 700, 200, 60] });
  });

  // Clear Cache shares the last line, straight above Cancel: geometry alone
  // would take Up there.
  it('takes Up from Cancel back to the pane control Down left', () => {
    onLines((press) => {
      expect(press('#reset-app', 'down')).toBe('cancel-settings');
      settings.handleAction('up');
      expect(container.querySelector('[data-focusable].focused')?.id).toBe('reset-app');
    }, { '#reset-app': [720, 700, 200, 60], '#clear-cache': [1300, 700, 200, 60] });
  });

  // Mirrors Left from Cancel: the last category has nothing below it in its
  // column, and the pane line beside or below it is not where Down goes.
  it('takes Down from the last category to Cancel and Up back, and Down from any other to the next', () => {
    onLines((press) => {
      const focusedCategory = () => container.querySelector<HTMLElement>('.settings-nav-item.focused')!.dataset.settingsTarget;
      const items = Array.from(container.querySelectorAll<HTMLElement>('.settings-nav-item'));
      for (let i = 0; i < items.length - 1; i++) {
        expect(press(`.settings-nav-item[data-settings-target="${items[i].dataset.settingsTarget}"]`, 'down')).toBe('category');
        expect(focusedCategory()).toBe(items[i + 1].dataset.settingsTarget);
      }
      expect(press(`.settings-nav-item[data-settings-target="${items[items.length - 1].dataset.settingsTarget}"]`, 'down'))
        .toBe('cancel-settings');
      // Up undoes that Down rather than landing in some category's pane.
      settings.handleAction('up');
      expect(focusedCategory()).toBe(items[items.length - 1].dataset.settingsTarget);
    }, {
      '#refresh-data': [400, 590, 200, 60],
      '#clear-cache': [620, 660, 200, 60],
    });
  });

  it('shows and restores the empty hint for manual EPG sources', () => {
    settings.render();

    const entries = container.querySelector('.manual-epg-sources')!;
    expect(entries.querySelector('.empty-hint')?.textContent)
      .toBe('No EPG sources added yet');

    click('#add-epg-source');
    expect(entries.querySelector('.empty-hint')).toBeNull();
    expect(entries.querySelectorAll('[data-manual-epg-source]')).toHaveLength(1);

    click('.remove-epg-source');
    expect(entries.querySelector('[data-manual-epg-source]')).toBeNull();
    expect(entries.querySelector('.empty-hint')?.textContent)
      .toBe('No EPG sources added yet');
  });

  it('adjusts and resets a manual EPG source offset with remote actions', () => {
    state.manualEpgSources = [{ url: 'http://host/epg.xml', playlistIds: [] }];
    settings.render();

    const plus = container.querySelector<HTMLElement>('[data-offset-delta="15"]')!;
    plus.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('select');
    expect(container.querySelector('.epg-offset-value')?.textContent?.trim()).toBe('+15 min');
    expect(container.querySelector('.epg-offset-preview')?.textContent).toContain('20:15');

    const value = container.querySelector<HTMLElement>('.epg-offset-value')!;
    value.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('select');
    expect(container.querySelector('.epg-offset-value')?.textContent?.trim()).toBe('0 min');

    value.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('left');
    expect(container.querySelector('.epg-offset-value')?.textContent?.trim()).toBe('0 min');

    const minus = container.querySelector<HTMLElement>('[data-offset-delta="-15"]')!;
    minus.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('select');
    click('#save-settings');
    expect(storageMock.setEpgOffsets).toHaveBeenCalledWith({
      'http://host/epg.xml': -15,
    });
    expect(onSave).toHaveBeenCalledWith('reload');
  });

  it('rebinds time correction when the manual XMLTV URL is edited', () => {
    state.manualEpgSources = [{ url: 'http://host/old.xml', playlistIds: [] }];
    state.epgOffsets = { 'http://host/old.xml': 30 };
    settings.render();

    const input = container.querySelector<HTMLInputElement>('.manual-epg-url')!;
    input.value = 'http://host/new.xml';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(container.querySelector<HTMLElement>('#epg-offset-source')?.dataset.value)
      .toBe('http://host/new.xml');
    expect(container.querySelector('.epg-offset-value')?.textContent?.trim()).toBe('0 min');
    click('[data-offset-delta="15"]');
    click('#save-settings');
    expect(storageMock.setEpgOffsets).toHaveBeenCalledWith({
      'http://host/new.xml': 15,
    });
  });

  it('orders manual EPG sources and binds each one to selected playlists', () => {
    state.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a' },
      { id: 'p2', name: 'Bravo', url: 'http://host/b' },
    ];
    state.manualEpgSources = [
      { url: 'http://host/a.xml', playlistIds: ['p1'] },
      { url: 'http://host/b.xml', playlistIds: [] },
    ];
    settings.render();

    const rows = container.querySelectorAll<HTMLElement>('[data-manual-epg-source]');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('[data-scope-all]')?.textContent?.trim())
      .toBe('All playlists');
    expect(rows[0].querySelector('[data-playlist-id="p1"]')?.classList)
      .toContain('active');
    expect(rows[0].querySelector('[data-scope-all]')?.classList)
      .not.toContain('active');
    expect(rows[1].querySelector('[data-scope-all]')?.classList)
      .toContain('active');
    expect(rows[0].querySelector<HTMLButtonElement>('.move-epg-earlier')?.disabled)
      .toBe(true);
    expect(rows[0].querySelector('.move-epg-earlier')?.hasAttribute('data-focusable'))
      .toBe(false);
    expect(rows[1].querySelector<HTMLButtonElement>('.move-epg-later')?.disabled)
      .toBe(true);
    expect(rows[1].querySelector('.move-epg-later')?.hasAttribute('data-focusable'))
      .toBe(false);

    rows[1].querySelector<HTMLElement>('[data-playlist-id="p2"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const moveEarlier = rows[1].querySelector<HTMLElement>('.move-epg-earlier')!;
    moveEarlier.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    moveEarlier.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const reordered = container.querySelectorAll<HTMLElement>('[data-manual-epg-source]');
    expect(reordered[0].querySelector<HTMLButtonElement>('.move-epg-earlier')?.disabled)
      .toBe(true);
    expect(reordered[0].querySelector('.move-epg-earlier')?.hasAttribute('data-focusable'))
      .toBe(false);
    expect(reordered[0].querySelector('.move-epg-later')?.hasAttribute('data-focusable'))
      .toBe(true);
    expect(reordered[0].querySelector('.manual-epg-url')?.classList)
      .toContain('focused');
    click('#save-settings');

    expect(storageMock.setManualEpgSources).toHaveBeenCalledWith([
      { url: 'http://host/b.xml', playlistIds: ['p2'] },
      { url: 'http://host/a.xml', playlistIds: ['p1'] },
    ]);
    expect(onSave).toHaveBeenCalledWith('reload');
  });

  it('keeps manual EPG scopes synchronized with playlist edits', () => {
    state.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a' },
    ];
    state.manualEpgSources = [
      { url: 'http://host/a.xml', playlistIds: ['p1'] },
    ];
    settings.render();

    click('#add-playlist');
    const addedPlaylist = Array.from(
      container.querySelectorAll<HTMLElement>(
        '#playlist-entries .settings-row:not(.playlist-header-row)',
      ),
    ).at(-1)!;
    const addedId = addedPlaylist.dataset.id!;
    const name = addedPlaylist.querySelector<HTMLInputElement>('.playlist-name')!;
    name.value = 'Bravo';
    name.dispatchEvent(new Event('input', { bubbles: true }));

    expect(container.querySelector(
      `[data-manual-epg-source] [data-playlist-id="${addedId}"]`,
    )?.textContent?.trim()).toBe('Bravo');
    // The refresh fills the options row; it never nests a second one inside.
    expect(container.querySelector('.manual-epg-scope-options .manual-epg-scope-options')).toBeNull();

    const originalPlaylist = container.querySelector<HTMLElement>(
      '#playlist-entries .settings-row[data-id="p1"]',
    )!;
    originalPlaylist.querySelector<HTMLElement>('.remove-playlist')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const source = container.querySelector<HTMLElement>('[data-manual-epg-source]')!;
    expect(source.querySelector('[data-playlist-id="p1"]')).toBeNull();
    expect(source.querySelector('[data-scope-all]')?.classList).toContain('active');

    click('#add-epg-source');
    const addedSource = Array.from(
      container.querySelectorAll<HTMLElement>('[data-manual-epg-source]'),
    ).at(-1)!;
    expect(addedSource.querySelector(`[data-playlist-id="${addedId}"]`)).not.toBeNull();
  });

  it('rejects duplicate manual EPG URLs before saving any settings', () => {
    state.manualEpgSources = [
      { url: 'http://host/a.xml', playlistIds: [] },
      { url: 'http://host/b.xml', playlistIds: [] },
    ];
    settings.render();
    const inputs = container.querySelectorAll<HTMLInputElement>('.manual-epg-url');
    inputs[1].value = inputs[0].value;

    click('#save-settings');

    expect(storageMock.setPlaylists).not.toHaveBeenCalled();
    expect(storageMock.setManualEpgSources).not.toHaveBeenCalled();
    expect(toastMock.showToast).toHaveBeenCalledWith(
      'Each EPG source must use a unique URL.',
    );
    expect(inputs[1].classList).toContain('focused');
  });

  it('maps each channel to its EPG source by channel key', () => {
    const first = {
      id: 'ch1',
      name: 'Alpha',
      logo: '',
      group: '',
      url: 'http://host/live?id=1',
      extras: null,
      playlistIds: ['p1'],
      catchup: '',
      catchupSource: '',
      catchupDays: 0,
    };
    const second = {
      ...first,
      id: 'ch2',
      name: 'Bravo',
      url: 'http://host/live?id=2',
      playlistIds: ['p2'],
    };
    PlaylistService.channels = [first, second];
    const sourceUrl = vi.spyOn(EpgService, 'getSourceUrl')
      .mockImplementation(channel =>
        channel === first ? 'http://host/a.xml' : 'http://host/b.xml');
    settings.render();

    click('#save-settings');

    const sourceMap = storageMock.migrateCatchupEpgOffsets.mock.calls[0][2];
    expect(sourceMap).toEqual({
      [channelKey(first)]: 'http://host/a.xml',
      [channelKey(second)]: 'http://host/b.xml',
    });
    sourceUrl.mockRestore();
  });

  it('switches between discovered EPG sources without mixing their offsets', () => {
    state.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a' },
      { id: 'p2', name: 'Bravo', url: 'http://host/b' },
    ];
    state.epgOffsets = { 'http://host/b.xml': 60 };
    PlaylistService.epgSources = [
      { url: 'http://host/a.xml', playlistIds: ['p1'], kind: 'm3u' },
      { url: 'http://host/b.xml', playlistIds: ['p2'], kind: 'm3u' },
    ];
    settings.render();

    click('#epg-offset-source [data-dropdown-trigger]');
    click('#epg-offset-source [data-dropdown-value="http://host/b.xml"]');

    expect(container.querySelector('#epg-offset-source .dropdown-current')?.textContent)
      .toBe('Bravo');
    expect(container.querySelector('.epg-offset-value')?.textContent?.trim()).toBe('+1 h');
  });

  it('keeps the guide of an unselected Xtream account in the offset sources', () => {
    const account = (id: string, name: string, username: string): PlaylistEntry => ({
      id, name, url: 'http://host:8080', source: 'xtream', xtream: { username, password: 'p' },
    });
    state.playlists = [account('a1', 'Alpha', 'u1'), account('a2', 'Bravo', 'u2')];
    storageMock.getSelectedXtreamAccountId.mockReturnValue('a1');
    const bravoGuide = xtreamEpgUrl({ baseUrl: 'http://host:8080', username: 'u2', password: 'p' });
    state.epgOffsets = { [bravoGuide]: 60 };
    PlaylistService.epgSources = [{
      url: xtreamEpgUrl({ baseUrl: 'http://host:8080', username: 'u1', password: 'p' }),
      playlistIds: ['a1'],
      kind: 'xtream',
    }];
    settings.render();

    click('#epg-offset-source [data-dropdown-trigger]');
    click(`#epg-offset-source [data-dropdown-value="${bravoGuide}"]`);

    expect(container.querySelector('#epg-offset-source .dropdown-current')?.textContent)
      .toBe('Bravo');
    expect(container.querySelector('.epg-offset-value')?.textContent?.trim()).toBe('+1 h');
  });

  it('uses XMLTV names and numbers unnamed EPG feeds from one playlist', () => {
    state.playlists = [{ id: 'p1', name: 'Alpha', url: 'http://host/a' }];
    PlaylistService.epgSources = [
      { url: 'http://host/a.xml', playlistIds: ['p1'], kind: 'm3u' },
      { url: 'http://host/b.xml', playlistIds: ['p1'], kind: 'm3u' },
      { url: 'http://host/c.xml', playlistIds: ['p1'], kind: 'm3u' },
    ];
    const sourceName = vi.spyOn(EpgService, 'getSourceName')
      .mockImplementation(url => url.endsWith('/a.xml') ? 'Guide Alpha' : null);

    settings.render();

    expect(Array.from(container.querySelectorAll('#epg-offset-source .dropdown-option'))
      .map(option => option.textContent?.trim()))
      .toEqual(['Guide Alpha', 'Alpha — EPG 1', 'Alpha — EPG 2']);
    sourceName.mockRestore();
  });

  it('qualifies duplicate XMLTV names with playlist names', () => {
    state.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a' },
      { id: 'p2', name: 'Bravo', url: 'http://host/b' },
    ];
    PlaylistService.epgSources = [
      { url: 'http://host/a.xml', playlistIds: ['p1'], kind: 'm3u' },
      { url: 'http://host/b.xml', playlistIds: ['p2'], kind: 'm3u' },
    ];
    const sourceName = vi.spyOn(EpgService, 'getSourceName')
      .mockReturnValue('Shared Guide');

    settings.render();

    expect(Array.from(container.querySelectorAll('#epg-offset-source .dropdown-option'))
      .map(option => option.textContent?.trim()))
      .toEqual(['Shared Guide — Alpha', 'Shared Guide — Bravo']);
    sourceName.mockRestore();
  });

  it('shows total and per-category cache usage', async () => {
    settings.render();
    await vi.waitFor(() => {
      expect(container.querySelector('.cache-usage-total')?.textContent)
        .toContain('438 MiB');
    });
    expect(container.querySelector('.cache-usage-total')?.textContent).toContain('1.00 GiB');
    expect(container.querySelector('.cache-usage-ring-used')
      ?.getAttribute('stroke-dasharray')).toBe('42.8 100');
    expect(container.querySelector('.cache-usage-ring-used')
      ?.getAttribute('transform')).toBe('rotate(-90 60 60)');
    const breakdown = container.querySelector('.cache-usage-breakdown')!;
    expect(breakdown.previousElementSibling?.classList.contains('cache-usage-total')).toBe(true);
    expect(breakdown.children).toHaveLength(4);
    expect(breakdown.lastElementChild?.textContent).toBe('Search Index 3.00 MiB');
    expect(breakdown.textContent).toContain('92.0 MiB');
    expect(breakdown.textContent).toContain('Channel Health');
    expect(breakdown.textContent).not.toContain('AI Results');
    expect(breakdown.textContent).not.toContain('Online Subtitles');
  });

  it('shows a dash for the budget when no quota is known', async () => {
    const usage = await cacheMock.getCacheUsage();
    cacheMock.getCacheUsage.mockResolvedValueOnce({ ...usage, budgetBytes: null });
    settings.render();
    await vi.waitFor(() => {
      expect(container.querySelector('.cache-usage-value')?.textContent?.replace(/\s+/g, ' ').trim())
        .toBe('438 MiB / —');
    });
    expect(container.querySelector('.cache-usage-ring-used')
      ?.getAttribute('stroke-dasharray')).toBe('0.0 100');
  });

  it('scrolls a partially clipped input into view when clicked', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const main = container.querySelector<HTMLElement>('.settings-scroll')!;
    const input = container.querySelector<HTMLInputElement>('.playlist-url')!;
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 800 });
    Object.defineProperty(main, 'scrollHeight', { configurable: true, value: 2000 });
    main.scrollTop = 200;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function stub(this: Element): DOMRect {
      if (this === main) return new DOMRect(333, 136, 1527, 812);
      if (this === input) return new DOMRect(360, 908, 1473, 54);
      return new DOMRect(0, 0, 0, 0);
    };
    try {
      input.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(main.scrollTop).toBeGreaterThan(200);
      // Typing or pasting into a scrolled-away input reveals it again.
      main.scrollTop = 200;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(main.scrollTop).toBeGreaterThan(200);
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });
});

describe('Settings theme picker', () => {
  beforeEach(() => settings.render());

  it('renders a swatch per registered theme with the saved theme active', () => {
    expect(container.querySelectorAll('.theme-swatch[data-theme-id]')).toHaveLength(17);
    expect(container.querySelector('.theme-swatch.active')!.getAttribute('data-theme-id')).toBe('midnight');
  });

  it('marks the saved theme active on open', () => {
    state.theme = 'plum-night';
    settings.render();
    const active = container.querySelectorAll('.theme-swatch.active');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute('data-theme-id')).toBe('plum-night');
  });

  it('selecting a swatch previews it and moves the active marker', () => {
    click('.theme-swatch[data-theme-id="arctic"]');
    expect(themeMock.previewTheme).toHaveBeenCalledWith('arctic');
    const active = container.querySelectorAll('.theme-swatch.active');
    expect(active).toHaveLength(1);
    expect(active[0].getAttribute('data-theme-id')).toBe('arctic');
  });

  it('previews on pointer hover and restores the selected theme when the pointer leaves', async () => {
    // Select Arctic (pending), then hover a different swatch and move the pointer off.
    click('.theme-swatch[data-theme-id="arctic"]');
    const amber = container.querySelector<HTMLElement>('.theme-swatch[data-theme-id="vintage-amber"]')!;
    amber.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    expect(themeMock.previewTheme).toHaveBeenLastCalledWith('vintage-amber');
    // Leaving to a non-swatch restores the selected (Arctic), not the saved (midnight).
    amber.dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
    await Promise.resolve();
    expect(themeMock.previewTheme).toHaveBeenLastCalledWith('arctic');
  });

  it('keeps previewing when the pointer moves between swatches', async () => {
    const arctic = container.querySelector<HTMLElement>('.theme-swatch[data-theme-id="arctic"]')!;
    const amber = container.querySelector<HTMLElement>('.theme-swatch[data-theme-id="vintage-amber"]')!;
    arctic.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    themeMock.previewTheme.mockClear();
    arctic.dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
    amber.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    await Promise.resolve();
    // Each theme change restyles the whole document, so swatch→swatch must
    // not restore the selected theme in between.
    expect(themeMock.previewTheme.mock.calls).toEqual([['vintage-amber']]);
  });

  it('persists the selected theme only on Save & Apply', () => {
    click('.theme-swatch[data-theme-id="vintage-amber"]');
    expect(storageMock.setTheme).not.toHaveBeenCalled();
    click('#save-settings');
    expect(storageMock.setTheme).toHaveBeenCalledWith('vintage-amber');
  });

  it('shows built-in themes only without custom theme editor or overlay glass controls', () => {
    expect(container.querySelector('[data-theme-new]')).toBeNull();
    expect(container.querySelector('[data-theme-action]')).toBeNull();
    expect(container.querySelector('#overlay-style')).toBeNull();
  });

  it('labels the theme swatches as a child setting', () => {
    settings.render();
    expect(container.querySelector('#settings-appearance .settings-item-title')?.textContent)
      .toBe('Theme');
  });

  it('reflects the saved text size on the dropdown', () => {
    state.textSize = '120';
    settings.render();
    const dd = container.querySelector('#text-size')!;
    expect(dd.getAttribute('data-value')).toBe('120');
    expect(dd.querySelector('.dropdown-current')!.textContent).toBe('120%');
  });

  it('offers every percentage step and marks 100% as the default', () => {
    settings.render();
    const labels = Array.from(container.querySelectorAll('#text-size .dropdown-option'))
      .map(o => o.getAttribute('data-dropdown-value'));
    expect(labels).toEqual(['80', '90', '100', '110', '120', '130', '140', '150']);
    expect(container.querySelector('#text-size .dropdown-option[data-dropdown-value="100"]')!.textContent)
      .toBe('100% (Default)');
  });

  it('previews the text size immediately and persists it on Save & Apply', () => {
    click('#text-size .dropdown-option[data-dropdown-value="130"]');
    expect(themeMock.applyTextSize).toHaveBeenCalledWith('130');
    expect(storageMock.setTextSize).not.toHaveBeenCalled();
    click('#save-settings');
    expect(storageMock.setTextSize).toHaveBeenCalledWith('130');
  });
});

describe('Settings editing', () => {
  beforeEach(() => settings.render());

  it('adds a playlist row and removes the empty hint', () => {
    click('#add-playlist');
    expect(container.querySelectorAll('#playlist-entries .settings-row:not(.playlist-header-row)')).toHaveLength(1);
    expect(container.querySelector('#playlist-entries .empty-hint')).toBeNull();
  });

  it('removes a playlist row', () => {
    state.playlists = [{ name: 'P1', url: 'http://a' }];
    settings.render();
    expect(container.querySelectorAll('#playlist-entries .settings-row:not(.playlist-header-row)')).toHaveLength(1);
    click('.remove-playlist');
    expect(container.querySelectorAll('#playlist-entries .settings-row:not(.playlist-header-row)')).toHaveLength(0);
  });

  it('keeps each survivor\'s name and stable id when a middle row is removed', () => {
    // Reproduces: add 5 with blank names, delete the 3rd, save. The 5th must
    // keep its "Playlist 5" name AND its original id — no positional renumber,
    // no re-id — so its tab/channels stay put.
    const urls = ['http://a', 'http://b', 'http://c', 'http://d', 'http://e'];
    for (let i = 0; i < 5; i++) {
      click('#add-playlist');
      const urlInputs = container.querySelectorAll<HTMLInputElement>('.playlist-url');
      urlInputs[urlInputs.length - 1].value = urls[i];
    }
    const rows = () => Array.from(container.querySelectorAll<HTMLElement>(
      '#playlist-entries .settings-row:not(.playlist-header-row)'));
    const idBefore = rows().map(r => r.dataset.id);
    expect(rows().map(r => r.querySelector<HTMLInputElement>('.playlist-name')!.value))
      .toEqual(['Playlist 1', 'Playlist 2', 'Playlist 3', 'Playlist 4', 'Playlist 5']);

    container.querySelectorAll<HTMLElement>('.remove-playlist')[2]
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    click('#save-settings');

    const saved = storageMock.setPlaylists.mock.calls.at(-1)![0] as { id: string; name: string }[];
    expect(saved.map(p => p.name)).toEqual(['Playlist 1', 'Playlist 2', 'Playlist 4', 'Playlist 5']);
    expect(saved.map(p => p.id)).toEqual([idBefore[0], idBefore[1], idBefore[3], idBefore[4]]);
  });

  it('removes the row whose button was clicked, even after edits churn the row order', () => {
    // Regression: removal used to key off a positional data-index that went
    // stale/duplicate after an add-following-a-remove, so clicking one row's
    // Remove could delete a different row. It now deletes the row the button
    // sits in (closest), independent of ordering.
    const addRow = (name: string) => {
      click('#add-playlist');
      const last = Array.from(container.querySelectorAll<HTMLElement>(
        '#playlist-entries .settings-row:not(.playlist-header-row)')).at(-1)!;
      last.querySelector<HTMLInputElement>('.playlist-name')!.value = name;
      last.querySelector<HTMLInputElement>('.playlist-url')!.value = 'http://' + name;
    };
    const rowNames = () =>
      Array.from(container.querySelectorAll<HTMLInputElement>('.playlist-name')).map(n => n.value);
    const removeByName = (name: string) =>
      Array.from(container.querySelectorAll<HTMLElement>('.settings-row'))
        .find(r => r.querySelector<HTMLInputElement>('.playlist-name')?.value === name)!
        .querySelector<HTMLElement>('.remove-playlist')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    addRow('A'); addRow('B'); addRow('C');
    removeByName('B');   // churn the middle
    addRow('D');         // re-add: under the old scheme D reused C's stale index
    expect(rowNames()).toEqual(['A', 'C', 'D']);

    removeByName('C');   // the old positional logic deleted D here instead
    expect(rowNames()).toEqual(['A', 'D']);
  });

  it("seeds the next-add name past the highest existing 'Playlist N'", () => {
    const urls = ['http://a', 'http://b', 'http://c', 'http://d'];
    for (let i = 0; i < 4; i++) {
      click('#add-playlist');
      container.querySelectorAll<HTMLInputElement>('.playlist-url')[i].value = urls[i];
    }
    container.querySelectorAll<HTMLElement>('.remove-playlist')[2] // remove 'Playlist 3'
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    click('#add-playlist');
    const names = Array.from(container.querySelectorAll<HTMLInputElement>('.playlist-name')).map(n => n.value);
    expect(names).toEqual(['Playlist 1', 'Playlist 2', 'Playlist 4', 'Playlist 5']);
  });

  it('shows Name/URL labels only once as column headers, not on every row', () => {
    state.playlists = [
      { name: 'P1', url: 'http://a' },
      { name: 'P2', url: 'http://b' },
      { name: 'P3', url: 'http://c' },
    ];
    settings.render();
    // Exactly two labels in #playlist-entries: one "Name", one "URL".
    const labels = Array.from(container.querySelectorAll<HTMLLabelElement>('#playlist-entries label'))
      .map((l) => l.textContent?.trim());
    expect(labels).toEqual(['Name', 'URL']);
    // The data rows themselves contain no labels (just inputs + Remove button).
    const dataRows = container.querySelectorAll('#playlist-entries .settings-row:not(.playlist-header-row)');
    for (const row of dataRows) {
      expect(row.querySelectorAll('label')).toHaveLength(0);
    }
  });

  it('removing the last playlist row also removes the column-header row', () => {
    state.playlists = [{ name: 'P1', url: 'http://a' }];
    settings.render();
    expect(container.querySelector('#playlist-entries .playlist-header-row')).not.toBeNull();
    click('.remove-playlist');
    expect(container.querySelector('#playlist-entries .playlist-header-row')).toBeNull();
    expect(container.querySelector('#playlist-entries .empty-hint')?.textContent).toBe('No playlists added yet');
  });

  it('add-playlist on an empty list inserts the header row first', () => {
    expect(container.querySelector('#playlist-entries .playlist-header-row')).toBeNull();
    click('#add-playlist');
    expect(container.querySelector('#playlist-entries .playlist-header-row')).not.toBeNull();
    expect(container.querySelectorAll('#playlist-entries .settings-row:not(.playlist-header-row)')).toHaveLength(1);
  });

  it('selecting On activates auto-play', () => {
    const activeVal = () => container.querySelector('#auto-play .toggle-option.active')!.getAttribute('data-value');
    expect(activeVal()).toBe('off');
    click('#auto-play [data-value="on"]');
    expect(activeVal()).toBe('on');
  });

  it('stops AI program genres before it clears the cache, so a finishing batch writes nothing back', async () => {
    const cancel = vi.spyOn(ProgramGenres, 'cancel');
    click('#clear-cache');
    settings.handleAction('left');
    settings.handleAction('select');
    await vi.waitFor(() => expect(cacheMock.clearAllCachedData).toHaveBeenCalled());
    expect(cancel).toHaveBeenCalled();
    expect(cancel.mock.invocationCallOrder[0])
      .toBeLessThan(cacheMock.clearAllCachedData.mock.invocationCallOrder[0]);
    cancel.mockRestore();
  });

  it('explains the cache scope and requires confirmation before clearing', async () => {
    click('#clear-cache');
    expect(document.querySelector('.confirmation-title')?.textContent).toBe('Clear cache?');
    expect(document.querySelector('.confirmation-message')?.textContent)
      .toContain('channel health results');
    expect(document.querySelector('.confirmation-message')?.textContent)
      .toContain('Accounts, settings, favorites, and viewing history are kept.');
    expect(cacheMock.clearAllCachedData).not.toHaveBeenCalled();

    settings.handleAction('left');
    settings.handleAction('select');

    await vi.waitFor(() => {
      expect(cacheMock.clearAllCachedData).toHaveBeenCalled();
      expect(healthMock.reset).toHaveBeenCalled();
      expect(onChannelsChanged).toHaveBeenCalled();
      expect(toastMock.showToast).toHaveBeenCalledWith('Cache cleared');
    });
  });

  it('waits for an active health check to stop before clearing cache', async () => {
    PlaylistService.allChannels = [{
      id: 'ch1',
      name: 'Alpha',
      logo: '',
      group: '',
      url: 'http://host/a',
      extras: null,
      playlistIds: [],
      catchup: '',
      catchupSource: '',
      catchupDays: 0,
    }];
    let signal: AbortSignal | undefined;
    let finish = (): void => {};
    healthMock.checkAll.mockImplementationOnce(async (_channels, options) => {
      signal = options?.signal;
      await new Promise<void>(resolve => { finish = resolve; });
      return {
        total: 1,
        unknown: 1,
        healthy: 0,
        suspect: 0,
        unavailable: 0,
      };
    });
    settings.render();
    click('#check-channel-health');
    await vi.waitFor(() => expect(signal).toBeDefined());

    click('#clear-cache');
    settings.handleAction('left');
    settings.handleAction('select');

    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    expect(cacheMock.clearAllCachedData).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(cacheMock.clearAllCachedData).toHaveBeenCalled());
  });

  it('requires confirmation before requesting a full app reset', () => {
    click('#reset-app');
    expect(document.querySelector('.confirmation-title')?.textContent).toBe('Reset the app?');
    expect(onSave).not.toHaveBeenCalledWith('reset');

    settings.handleAction('left');
    settings.handleAction('select');

    expect(onSave).toHaveBeenCalledWith('reset');
  });

  it('reports a reset failure instead of leaving an unhandled rejection', async () => {
    onSave.mockRejectedValueOnce(new Error('clear failed'));
    click('#reset-app');

    settings.handleAction('left');
    settings.handleAction('select');

    await vi.waitFor(() => {
      expect(toastMock.showToast).toHaveBeenCalledWith(
        'Reset could not be completed. Restart the app and try again.',
      );
    });
  });

  it('cancel discards; refresh reloads', () => {
    click('#cancel-settings');
    expect(onSave).toHaveBeenLastCalledWith('cancel');
    click('#refresh-data');
    expect(onSave).toHaveBeenLastCalledWith('reload');
  });
});

describe('Settings Recently Watched clearing', () => {
  beforeEach(() => settings.render());

  it('groups the scope explanation and clear action in one setting', () => {
    const action = container.querySelector('#settings-system .settings-system-data .settings-item--action');
    expect(action?.textContent).toContain('Recently Watched');
    expect(action?.textContent).toContain('Clear recent live channels and catch-up progress');
    expect(action?.querySelector('#clear-recently-watched')).not.toBeNull();
    expect(Array.from(action?.children ?? []).map(child => child.className)).toEqual([
      'settings-item-title',
      'btn btn-danger',
      'settings-item-hint',
    ]);
  });

  it('places maintenance actions after history settings', () => {
    const section = container.querySelector('#settings-system .settings-system-data')!;
    const recent = section.querySelector('.settings-item--action')!;
    const maintenance = section.querySelector('.settings-maintenance')!;
    expect(recent.compareDocumentPosition(maintenance) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });

  it('requires confirmation before clearing Recently Watched', () => {
    click('#clear-recently-watched');
    expect(settings.isPromptVisible).toBe(true);
    expect(document.querySelector('.confirmation-title')?.textContent).toBe('Clear Recently Watched?');
    expect(storageMock.clearRecentlyWatched).not.toHaveBeenCalled();

    settings.handleAction('left');
    settings.handleAction('select');

    expect(storageMock.clearRecentlyWatched).toHaveBeenCalledTimes(1);
    expect(toastMock.showToast).toHaveBeenCalledWith('Recently Watched cleared');
    expect(settings.isPromptVisible).toBe(false);
  });

  it('notifies playback after resetting channel customization', () => {
    settings.render();
    click('#reset-customization');
    settings.handleAction('left');
    settings.handleAction('select');

    expect(onChannelsChanged).toHaveBeenCalledTimes(1);
  });

  it('notifies playback when changing hidden-channel visibility', () => {
    state.showHidden = true;
    settings.render();
    click('#show-hidden [data-value="off"]');
    click('#edit-channel-list');

    expect(state.showHidden).toBe(false);
    expect(onChannelsChanged).toHaveBeenCalledTimes(1);
  });

  it('guards editing the channel list behind authorizeLiveEditing', () => {
    const save = vi.fn();
    let allow: (() => void) | null = null;
    const authorize = vi.fn((_name: string, proceed: () => void) => { allow = proceed; });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    settings.focusScope.dispose();
    settings = new Settings(container, save, onChannelsChanged, () => {}, () => {}, authorize);
    Focus.setBase(() => settings.focusScope);
    settings.render();
    state.showHidden = true;
    click('#show-hidden [data-value="off"]');
    click('#edit-channel-list');

    expect(authorize).toHaveBeenCalledWith('Edit Channel List', expect.any(Function));
    expect(save).not.toHaveBeenCalled();
    expect(state.showHidden).toBe(true);
    allow!();
    expect(state.showHidden).toBe(false);
    expect(save).toHaveBeenCalledWith('edit-channels');
  });

  it('cancels without clearing', () => {
    click('#clear-recently-watched');
    settings.handleAction('back');
    expect(storageMock.clearRecentlyWatched).not.toHaveBeenCalled();
    expect(settings.isPromptVisible).toBe(false);
  });
});

describe('Settings.save', () => {
  beforeEach(() => {
    state.playlists = [{ name: '', url: '' }, { name: '', url: '' }];
    settings.render();
  });

  it('preserves dormant stored sources and preferences removed from Settings UI', () => {
    state.playlists = [
      { id: 'p1', name: 'Manual', url: 'http://manual', source: 'url' },
      { id: 'x1', name: 'Dormant Xtream', url: 'http://host:8080', source: 'xtream', xtream: { username: 'u', password: 'p' } },
      { id: 'u1', name: 'Dormant Upload', url: 'http://127.0.0.1:16888/uploads/list.m3u', source: 'upload' },
    ];
    settings.render();
    click('#save-settings');

    expect(storageMock.setPlaylists).toHaveBeenCalledWith([
      { id: 'p1', name: 'Manual', url: 'http://manual', source: 'url' },
      { id: 'x1', name: 'Dormant Xtream', url: 'http://host:8080', source: 'xtream', xtream: { username: 'u', password: 'p' } },
      { id: 'u1', name: 'Dormant Upload', url: 'http://127.0.0.1:16888/uploads/list.m3u', source: 'upload' },
    ]);
    expect(storageMock.setLivePreview).not.toHaveBeenCalled();
    expect(storageMock.setGuideLayout).not.toHaveBeenCalled();
    expect(storageMock.setOverlayStyle).not.toHaveBeenCalled();
    expect(storageMock.setVodProxy).not.toHaveBeenCalled();
    expect(storageMock.setUpNextTiming).not.toHaveBeenCalled();
    expect(storageMock.setXtreamCatalogRefreshIntervalHours).not.toHaveBeenCalled();
    expect(storageMock.setOnlineSubtitleConfig).not.toHaveBeenCalled();
    expect(storageMock.setLlmConfig).not.toHaveBeenCalled();
  });

  it('persists trimmed playlists, EPG and auto-play, then reloads', () => {
    const names = container.querySelectorAll<HTMLInputElement>('.playlist-name');
    const urls = container.querySelectorAll<HTMLInputElement>('.playlist-url');
    names[0].value = 'My';
    urls[0].value = '  http://x  ';
    names[1].value = 'Unnamed';
    urls[1].value = '   '; // blank URL -> dropped
    click('#add-epg-source');
    container.querySelector<HTMLInputElement>('.manual-epg-url')!.value = ' http://epg ';
    click('#auto-play [data-value="on"]');

    click('#save-settings');

    expect(storageMock.setPlaylists).toHaveBeenCalledWith([{ id: expect.any(String), name: 'My', url: 'http://x', source: 'url' }]);
    expect(storageMock.setManualEpgSources).toHaveBeenCalledWith([
      { url: 'http://epg', playlistIds: [] },
    ]);
    expect(storageMock.setAutoPlay).toHaveBeenCalledWith(true);
    expect(onSave).toHaveBeenCalledWith('reload'); // playlist + EPG changed
  });

  it("reloads when a playlist is re-id'd (same name+url, new id)", () => {
    // Delete + re-add of the same name/url gives the row a fresh id; the
    // signature must notice the id changed (else cache keeps the old id).
    state.playlists = [{ id: 'a', name: 'P', url: 'http://p' }];
    settings.render();
    container.querySelector<HTMLElement>(
      '#playlist-entries .settings-row:not(.playlist-header-row)')!.dataset.id = 'b';
    click('#save-settings');
    expect(onSave).toHaveBeenCalledWith('reload');
  });

  it('applies a display-only change without a full reload', () => {
    state.playlists = [{ id: 'p1', name: 'P', url: 'http://p' }]; // unchanged by the form
    settings.render();
    click('#tz-mode [data-value="feed"]'); // only the time zone changes
    click('#save-settings');
    expect(storageMock.setTzMode).toHaveBeenCalledWith('feed');
    expect(onSave).toHaveBeenCalledWith('apply'); // no re-fetch
  });

  it('persists the selected app language as a display-only change', () => {
    state.playlists = [{ id: 'p1', name: 'P', url: 'http://p' }];
    settings.render();
    click('#app-language [data-dropdown-trigger]');
    click('#app-language [data-dropdown-value="zh-CN"]');
    click('#save-settings');
    expect(storageMock.setLocalePreference).toHaveBeenCalledWith('zh-CN');
    expect(onSave).toHaveBeenCalledWith('apply');
  });

  it('saves reconnect attempts without forcing a full data reload', () => {
    state.playlists = [];
    settings.render();

    click('#live-reconnect-attempts [data-dropdown-value="5"]');
    click('#save-settings');

    expect(storageMock.setLiveReconnectAttempts).toHaveBeenCalledWith(5);
    expect(onSave).toHaveBeenCalledWith('apply');
  });

  it.each(['max1080', 'max1440'])('saves the Video quality %s under Playback', quality => {
    state.playlists = [];
    settings.render();
    const dropdown = container.querySelector('#settings-playback #video-quality');
    expect(dropdown).not.toBeNull();

    click('#video-quality [data-dropdown-trigger]');
    click(`#video-quality [data-dropdown-value="${quality}"]`);
    click('#save-settings');

    expect(storageMock.setVideoQuality).toHaveBeenCalledWith(quality);
    expect(onSave).toHaveBeenCalledWith('apply');
  });

  it('saves the HTTP headers mode, Local proxy included', () => {
    state.playlists = [];
    settings.render();
    const option = (value: string) => container.querySelector<HTMLButtonElement>(`#header-playback [data-value="${value}"]`)!;
    expect(option('luna').classList.contains('active')).toBe(true);
    expect(option('proxy').disabled).toBe(false);
    expect(option('proxy').hasAttribute('data-focusable')).toBe(true);

    click('#header-playback [data-value="off"]');
    click('#save-settings');

    expect(storageMock.setHeaderPlayback).toHaveBeenCalledWith('off');
    expect(onSave).toHaveBeenCalledWith('apply');

    click('#header-playback [data-value="proxy"]');
    click('#save-settings');

    expect(storageMock.setHeaderPlayback).toHaveBeenLastCalledWith('proxy');
    expect(state.headerPlayback).toBe('proxy');
  });

  it('saves playlist and guide refresh intervals without forcing a data reload', () => {
    settings.render();

    click('#playlist-refresh-interval [data-dropdown-value="12"]');
    click('#epg-refresh-interval [data-dropdown-value="0"]');
    state.playlists = [];
    click('#save-settings');

    expect(storageMock.setPlaylistRefreshIntervalHours).toHaveBeenCalledWith(12);
    expect(storageMock.setEpgRefreshIntervalHours).toHaveBeenCalledWith(0);
    expect(storageMock.setXtreamCatalogRefreshIntervalHours).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledWith('apply');
  });

  it('renders the Settings title in Simplified Chinese', () => {
    setLocale('zh-CN');
    settings.render();
    expect(container.querySelector('.settings-title')?.textContent).toBe('设置');
    expect(container.querySelector('#app-language')?.closest('.settings-section')
      ?.querySelector('h3')?.textContent).toBe('语言 / Language');
    expect(container.querySelector('#app-language .dropdown-current')?.textContent).toBe('跟随系统');
  });

  it('defaults a missing name to "Playlist N"', () => {
    const urls = container.querySelectorAll<HTMLInputElement>('.playlist-url');
    urls[0].value = 'http://only';
    click('#save-settings');
    expect(storageMock.setPlaylists).toHaveBeenCalledWith([{ id: expect.any(String), name: 'Playlist 1', url: 'http://only', source: 'url' }]);
  });

  it('selecting the Feed option persists the feed mode', () => {
    const activeTz = () => container.querySelector('#tz-mode .toggle-option.active')!.getAttribute('data-value');
    expect(activeTz()).toBe('device'); // default
    click('#tz-mode [data-value="feed"]');
    expect(activeTz()).toBe('feed');
    click('#save-settings');
    expect(storageMock.setTzMode).toHaveBeenCalledWith('feed');
  });

  it('selecting Active persists the channel cycle mode, defaulting to Global', () => {
    const activeMode = () => container.querySelector('#channel-cycle-mode .toggle-option.active')!.getAttribute('data-value');
    expect(activeMode()).toBe('global'); // default — preserves pre-scoping behavior
    click('#channel-cycle-mode [data-value="active"]');
    expect(activeMode()).toBe('active');
    click('#save-settings');
    expect(storageMock.setChannelCycleMode).toHaveBeenCalledWith('active');
  });
});

describe('Settings.handleAction', () => {
  const hover = (el: Element) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
  const unhover = (el: Element) => el.dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
  const rings = () => Array.from(container.querySelectorAll('.focused'));
  const key = (el: Element, init: KeyboardEventInit) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  it('tints the Advanced row of the focused control only', () => {
    settings.render();
    const trigger = container.querySelector('#number-entry-osd-timeout .dropdown-trigger')!;
    hover(trigger);
    expect(rings()).toEqual([trigger]);
    expect(trigger.closest('.settings-advanced-row')?.classList.contains('is-current')).toBe(true);
    unhover(trigger);
    expect(rings()).toEqual([]);
    expect(container.querySelector('.settings-advanced-row.is-current')).toBeNull();
  });

  it('only shows a field the pointer left on the next OK, without taking the caret', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const field = container.querySelector<HTMLInputElement>('.playlist-url')!;
    hover(field);
    unhover(field);
    expect(rings()).toEqual([]);

    expect(settings.handleAction('select')).toBe(true);
    expect(rings()).toEqual([field]);
    expect(document.activeElement).not.toBe(field);

    settings.handleAction('select');
    expect(document.activeElement).toBe(field);
  });

  it('keeps the ring on a field with the caret and hands it to the hovered control after', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const field = container.querySelector<HTMLInputElement>('.playlist-name')!;
    const other = container.querySelector<HTMLInputElement>('.playlist-url')!;
    hover(field);
    settings.handleAction('select');
    expect(document.activeElement).toBe(field);

    hover(other);
    expect(rings()).toEqual([field]);
    unhover(field);
    expect(rings()).toEqual([field]);

    field.blur();
    expect(rings()).toEqual([other]);
  });

  it('lets Back and Up take the caret out of a field', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const field = container.querySelector<HTMLInputElement>('.playlist-url')!;
    hover(field);
    settings.handleAction('select');
    expect(document.activeElement).toBe(field);

    key(field, { key: 'Escape', keyCode: 27 });
    expect(document.activeElement).not.toBe(field);
    expect(rings()).toEqual([field]);

    settings.handleAction('select');
    key(field, { key: 'ArrowUp', keyCode: 38 });
    expect(document.activeElement).not.toBe(field);
    expect(rings()).toHaveLength(1);
  });

  it('takes the caret out of a field on a remote arrow that names only its key code', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const field = container.querySelector<HTMLInputElement>('.playlist-url')!;
    hover(field);
    settings.handleAction('select');
    expect(document.activeElement).toBe(field);

    expect(key(field, { keyCode: CONFIG.KEYS.UP })).toBe(false);
    expect(document.activeElement).not.toBe(field);
    expect(rings()).toHaveLength(1);

    hover(field);
    settings.handleAction('select');
    expect(document.activeElement).toBe(field);
    expect(key(field, { keyCode: CONFIG.KEYS.DOWN })).toBe(false);
    expect(document.activeElement).not.toBe(field);
    expect(rings()).toHaveLength(1);
  });

  it('takes the caret out of a field when something above Settings takes the keys', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const field = container.querySelector<HTMLInputElement>('.playlist-url')!;
    hover(field);
    settings.handleAction('select');
    const elsewhere = Focus.register({ id: scopeId('test.elsewhere'), root: document.body });
    Focus.push(elsewhere);
    Focus.flush();
    expect(document.activeElement).not.toBe(field);
    Focus.pop(elsewhere);
  });

  it('does not preview the hovered swatch when Settings gives the keys away from a field', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    const field = container.querySelector<HTMLInputElement>('.playlist-url')!;
    const swatch = container.querySelector<HTMLElement>('.theme-swatch[data-theme-id="arctic"]')!;
    hover(field);
    settings.handleAction('select');
    const before = settings.focusScope.focusKey;
    hover(swatch);
    themeMock.previewTheme.mockClear();
    const elsewhere = Focus.register({ id: scopeId('test.elsewhere'), root: document.body });
    Focus.push(elsewhere);
    Focus.flush();
    expect(document.activeElement).not.toBe(field);
    expect(themeMock.previewTheme).not.toHaveBeenCalledWith('arctic');
    expect(settings.focusScope.focusKey).toBe(before);
    Focus.pop(elsewhere);
  });

  it('leaves Up from the first category to the host', () => {
    settings.render();
    const general = container.querySelector('[data-settings-target="general"]');
    expect(general?.classList.contains('focused')).toBe(true);
    expect(settings.handleAction('up')).toBe(false);
    expect(general?.classList.contains('focused')).toBe(true);
  });

  it('returns to the trigger of a dropdown that closed while Settings was away', () => {
    settings.render();
    click('#app-language [data-dropdown-trigger]');
    settings.handleAction('down');
    const option = container.querySelector('#app-language .dropdown-option.focused');
    expect(option).not.toBeNull();

    settings.render();
    const trigger = container.querySelector('#app-language .dropdown-trigger');
    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(false);
    expect(rings()).toEqual([trigger]);
    settings.handleAction('select');
    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(true);
  });

  it('marks the category of the control it returns to', () => {
    settings.render();
    const control = container.querySelector<HTMLElement>('#settings-guide [data-focusable]')!;
    hover(control);
    expect(rings()).toEqual([control]);

    settings.render();
    expect(rings()).toEqual([container.querySelector('#settings-guide [data-focusable]')]);
    expect(Array.from(container.querySelectorAll<HTMLElement>('.settings-nav-item.active'))
      .map(item => item.dataset.settingsTarget)).toEqual(['guide']);
  });

  it('returns to the same playlist option after a playlist is added before it', () => {
    state.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a' },
      { id: 'p2', name: 'Bravo', url: 'http://host/b' },
    ];
    state.manualEpgSources = [{ url: 'http://host/a.xml', playlistIds: [] }];
    settings.render();
    hover(container.querySelector('[data-manual-epg-source] [data-playlist-id="p2"]')!);

    state.playlists = [{ id: 'p0', name: 'Charlie', url: 'http://host/c' }, ...state.playlists];
    settings.render();
    expect(rings().map(el => (el as HTMLElement).dataset.playlistId)).toEqual(['p2']);
  });

  it('returns to the same EPG source button after another source is added', () => {
    state.manualEpgSources = [
      { url: 'http://host/a.xml', playlistIds: [] },
      { url: 'http://host/b.xml', playlistIds: [] },
    ];
    settings.render();
    const second = () => container.querySelectorAll('[data-manual-epg-source]')[1];
    hover(second().querySelector('.remove-epg-source')!);

    state.manualEpgSources = [...state.manualEpgSources, { url: 'http://host/c.xml', playlistIds: [] }];
    settings.render();
    expect(rings()).toEqual([second().querySelector('.remove-epg-source')]);
  });

  it('keeps Up inside an open dropdown', () => {
    settings.render();
    click('#app-language [data-dropdown-trigger]');
    expect(settings.handleAction('up')).toBe(true);
    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(true);
  });

  it('dismisses an open dropdown and restores focus to its trigger', () => {
    settings.render();
    click('#app-language [data-dropdown-trigger]');
    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(true);

    expect(settings.dismissDropdown()).toBe(true);
    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(false);
    expect(container.querySelector('#app-language .dropdown-trigger')?.classList.contains('focused'))
      .toBe(true);
    expect(settings.dismissDropdown()).toBe(false);
  });

  it('closes an open dropdown when clicking elsewhere in Settings', () => {
    settings.render();
    click('#app-language [data-dropdown-trigger]');
    click('.settings-title');
    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(false);
  });

  it('closes an open dropdown before moving left to the category sidebar', () => {
    settings.render();
    click('#app-language [data-dropdown-trigger]');

    settings.handleAction('left');

    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(false);
    expect(container.querySelector('[data-settings-target="general"]')
      ?.classList.contains('focused')).toBe(true);
    expect(settings.dismissDropdown()).toBe(false);
  });

  it('keeps remote actions in an open dropdown after pointer focus escapes', () => {
    settings.render();
    click('#app-language [data-dropdown-trigger]');
    const save = container.querySelector<HTMLElement>('#save-settings')!;
    save.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));

    settings.handleAction('down');

    expect(container.querySelector('#app-language')?.classList.contains('open')).toBe(true);
    expect(container.querySelector('#app-language .dropdown-option.focused')).not.toBeNull();
    expect(storageMock.setPlaylists).not.toHaveBeenCalled();

    save.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('select');

    expect(container.querySelector('#app-language .dropdown-option.active')
      ?.classList.contains('focused')).toBe(true);
    expect(storageMock.setPlaylists).not.toHaveBeenCalled();
  });

  it('select activates the focused control (remote OK)', () => {
    state.playlists = [{ name: 'P1', url: 'http://a' }];
    settings.render();
    container.querySelector<HTMLElement>('#save-settings')!
      .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('select');
    expect(storageMock.setPlaylists).toHaveBeenCalled();
  });

  it('moves right from a category to its first control', () => {
    settings.render();
    const appearance = container.querySelector<HTMLElement>(
      '[data-settings-target="appearance"]',
    )!;
    appearance
      .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('right');
    expect(container.querySelector('.theme-swatch.focused')).not.toBeNull();
    container.querySelector('.settings-scroll')!
      .dispatchEvent(new Event('scroll', { bubbles: true }));
    expect(appearance.classList.contains('active')).toBe(true);
  });

  it('moves left from a content boundary back to the active category', () => {
    settings.render();
    click('[data-settings-target="guide"]');
    container.querySelector<HTMLElement>('#add-epg-source')!
      .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('left');
    expect(container.querySelector('[data-settings-target="guide"]')?.classList.contains('focused'))
      .toBe(true);
  });

  it('brings a picked category to the top of the pane and marks it', () => {
    settings.render();
    const main = container.querySelector<HTMLElement>('.settings-scroll')!;
    const target = container.querySelector<HTMLElement>('#settings-system')!;
    let scrolled = 0;
    Object.defineProperty(main, 'scrollTop', {
      configurable: true, get: () => scrolled, set: (v: number) => { scrolled = v; },
    });
    Object.defineProperty(main, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(main, 'clientHeight', { value: 800, configurable: true });
    main.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
    target.getBoundingClientRect = () => ({ top: 300 - scrolled } as DOMRect);

    click('[data-settings-target="system"]');

    expect(target.getBoundingClientRect().top).toBe(main.getBoundingClientRect().top);
    expect(container.querySelector('.settings-nav-item.active')?.getAttribute('data-settings-target'))
      .toBe('system');
  });

  it('leaves room for the focus glow when revealing a control in the settings scroller', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    Focus.setBase(() => settings.focusScope);
    const main = container.querySelector<HTMLElement>('.settings-scroll')!;
    const urlInput = container.querySelector<HTMLElement>('.playlist-url')!;
    const key = `=${urlInput.dataset.key}`;
    let scrolled = 0;
    Object.defineProperty(main, 'scrollTop', {
      configurable: true, get: () => scrolled, set: (v: number) => { scrolled = v; },
    });
    Object.defineProperty(main, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(main, 'clientHeight', { value: 600, configurable: true });
    main.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600 } as DOMRect);
    urlInput.getBoundingClientRect = () => ({
      top: 570 - scrolled,
      bottom: 620 - scrolled,
      height: 50,
    } as DOMRect);

    settings.focusScope.focus(key, 'key');
    Focus.flush();

    // Scrolled past the input's bottom edge by at least 24px so the 20px glow clears the scroller.
    expect(scrolled).toBeGreaterThanOrEqual(44);
    expect(urlInput.getBoundingClientRect().bottom).toBeLessThanOrEqual(600 - 24);
  });

  it('does not log a clipped repair when nudging a control inside the glow margin only', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    Focus.setBase(() => settings.focusScope);
    const main = container.querySelector<HTMLElement>('.settings-scroll')!;
    const urlInput = container.querySelector<HTMLElement>('.playlist-url')!;
    const key = `=${urlInput.dataset.key}`;
    let scrolled = 0;
    Object.defineProperty(main, 'scrollTop', {
      configurable: true, get: () => scrolled, set: (v: number) => { scrolled = v; },
    });
    Object.defineProperty(main, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(main, 'clientHeight', { value: 600, configurable: true });
    main.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600 } as DOMRect);
    // Fully inside viewport (bottom 590 <= 600) but within the 24px glow margin.
    urlInput.getBoundingClientRect = () => ({
      top: 540 - scrolled,
      bottom: 590 - scrolled,
      height: 50,
    } as DOMRect);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      settings.focusScope.focus(key, 'key');
      Focus.flush();
      expect(scrolled).toBe(14);
      // Scroll back into the 24px margin (still unclipped) so the second pass reaches the return line.
      scrolled = 0;
      settings.focusScope.focus(key, 'key');
      Focus.flush();
      expect(scrolled).toBe(14);
      const clippedLogs = logSpy.mock.calls.filter(args => args.join(' ').includes('reason=clipped'));
      expect(clippedLogs).toHaveLength(0);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('uses instant scroll-behavior=auto when revealing repeated key moves in settings', () => {
    state.playlists = [{ id: 'p1', name: 'P1', url: 'http://a', source: 'url' }];
    settings.render();
    Focus.setBase(() => settings.focusScope);
    const main = container.querySelector<HTMLElement>('.settings-scroll')!;
    const first = container.querySelector<HTMLElement>('.playlist-name')!;
    const second = container.querySelector<HTMLElement>('.playlist-url')!;
    let scrolled = 0;
    const behaviors: string[] = [];
    Object.defineProperty(main, 'scrollTop', {
      configurable: true,
      get: () => scrolled,
      set: (v: number) => {
        behaviors.push(main.style.getPropertyValue('scroll-behavior'));
        scrolled = v;
      },
    });
    Object.defineProperty(main, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(main, 'clientHeight', { value: 600, configurable: true });
    main.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600 } as DOMRect);
    first.getBoundingClientRect = () => ({ top: 610 - scrolled, bottom: 660 - scrolled, height: 50 } as DOMRect);
    second.getBoundingClientRect = () => ({ top: 720 - scrolled, bottom: 770 - scrolled, height: 50 } as DOMRect);

    settings.focusScope.focus(`=${first.dataset.key}`, 'key');
    Focus.flush();
    settings.focusScope.focus(`=${second.dataset.key}`, 'key');
    Focus.flush();

    expect(behaviors).toEqual(['', 'auto']);
    expect(main.style.getPropertyValue('scroll-behavior')).toBe('');
  });

  it('updates the weak active category when content scrolling reaches the bottom', async () => {
    settings.render();
    const main = container.querySelector<HTMLElement>('.settings-scroll')!;
    Object.defineProperties(main, {
      scrollTop: { value: 900, configurable: true },
      clientHeight: { value: 100, configurable: true },
      scrollHeight: { value: 1000, configurable: true },
    });
    main.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(container.querySelector('.settings-nav-item.active')?.getAttribute('data-settings-target'))
      .toBe('system');
  });

  it('keeps the active category while Magic Remote hover moves elsewhere', () => {
    settings.render();
    click('[data-settings-target="appearance"]');
    container.querySelector<HTMLElement>('[data-settings-target="playback"]')!
      .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    expect(container.querySelector('.settings-nav-item.active')?.getAttribute('data-settings-target'))
      .toBe('appearance');
    expect(container.querySelector('[data-settings-target="playback"]')?.classList.contains('focused'))
      .toBe(true);
  });
});

describe('Settings on-demand Phone Setup', () => {
  const setupInfo: ServiceInfo = {
    ip: '192.168.1.2',
    port: 16888,
    setupUrl: 'http://192.168.1.2:16888/?token=abc123',
    manualUrl: 'http://192.168.1.2:16888',
    pairingCode: '1234',
  };

  function makeSettings(options?: {
    isRunning?: () => boolean;
    onStart?: () => Promise<boolean>;
    onStop?: () => void;
  }): void {
    settings.focusScope.dispose();
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    settings = new Settings(
      container,
      onSave,
      onChannelsChanged,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      options,
    );
  }

  it('starts stopped inside Sources above Playlists without calling /info on render', () => {
    makeSettings({ isRunning: () => false });
    settings.render();

    const section = container.querySelector('#phone-setup-section')!;
    expect(section.closest('#settings-sources')).not.toBeNull();
    const heads = Array.from(container.querySelectorAll('.settings-section-title'))
      .map(h => h.textContent);
    expect(heads.indexOf('Set up from your phone or computer'))
      .toBeLessThan(heads.indexOf('Playlists'));
    expect(container.querySelector('#setup-info')?.textContent)
      .toContain('Start a temporary local web server');
    expect(container.querySelector('#start-phone-setup')?.textContent?.trim())
      .toBe('Start phone setup');
    expect(container.querySelector('#stop-phone-setup')).toBeNull();
    expect(container.querySelector('#reset-pairing')).toBeNull();
    expect(container.querySelector('#upload-entries')).toBeNull();
    expect(container.querySelector('#xtream-entries')).toBeNull();
    expect(setupMock.getInfo).not.toHaveBeenCalled();
  });

  it('starts on demand, preserves unsaved edits, renders QR + pairing code, and stops cleanly', async () => {
    state.playlists = [{ id: 'p1', name: 'Alpha', url: 'http://host/a', source: 'url' }];
    let finishStart: (ok: boolean) => void = () => {};
    const onStart = vi.fn(() => new Promise<boolean>((resolve) => { finishStart = resolve; }));
    const onStop = vi.fn();
    let running = false;
    setupMock.getInfo.mockResolvedValueOnce(setupInfo);

    makeSettings({ isRunning: () => running, onStart, onStop });
    settings.render();

    const name = container.querySelector<HTMLInputElement>('.playlist-name')!;
    name.value = 'Unsaved Playlist';

    click('#start-phone-setup');
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#setup-info')?.textContent).toContain('Starting setup server…');
    expect(container.querySelector<HTMLButtonElement>('#start-phone-setup')?.disabled).toBe(true);

    running = true;
    finishStart(true);
    await vi.waitFor(() => expect(container.querySelector('#setup-info .setup-url')?.textContent)
      .toBe('http://192.168.1.2:16888'));
    expect(container.querySelector('#setup-info .setup-pairing-code')?.textContent).toBe('1234');
    expect(container.querySelector<HTMLImageElement>('img.setup-qr')?.src.startsWith('data:image/')).toBe(true);
    expect(container.querySelector('#stop-phone-setup')?.textContent?.trim()).toBe('Stop setup server');
    expect(container.querySelector('#reset-pairing')).not.toBeNull();
    expect(name.value).toBe('Unsaved Playlist');

    click('#stop-phone-setup');
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#start-phone-setup')).not.toBeNull();
    expect(container.querySelector('#stop-phone-setup')).toBeNull();
    expect(name.value).toBe('Unsaved Playlist');
  });

  it('shows unavailable toast and stays stopped when starting fails', async () => {
    const onStart = vi.fn(async () => false);
    makeSettings({ isRunning: () => false, onStart });
    settings.render();

    click('#start-phone-setup');
    await vi.waitFor(() => expect(toastMock.showToast)
      .toHaveBeenCalledWith('The setup service is currently unavailable.'));
    expect(container.querySelector('#start-phone-setup')).not.toBeNull();
    expect(container.querySelector('#stop-phone-setup')).toBeNull();
  });

  it('syncs back to stopped when idle timeout or background stops the server', async () => {
    setupMock.getInfo.mockResolvedValueOnce(setupInfo);
    makeSettings({ isRunning: () => true });
    settings.render();
    await vi.waitFor(() => expect(container.querySelector('#setup-info .setup-url')).not.toBeNull());

    settings.syncSetupServerState(false);
    expect(container.querySelector('#start-phone-setup')).not.toBeNull();
    expect(container.querySelector('#setup-info .setup-qr')).toBeNull();
  });

  it('shows unavailable message when running server /info is unreachable', async () => {
    makeSettings({ isRunning: () => true });
    settings.render();
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector('#setup-info')?.textContent)
      .toContain('The setup service is currently unavailable.');
  });

  it('shows the current code after a reset the service could not save', async () => {
    makeSettings({ isRunning: () => true });
    settings.render();
    await new Promise((r) => setTimeout(r, 0));
    setupMock.resetPairing.mockResolvedValueOnce(false);
    setupMock.getInfo.mockResolvedValueOnce({
      ip: '192.0.2.10', port: 16888, pairingCode: '5678',
      setupUrl: 'http://192.0.2.10:16888/?token=t2', manualUrl: 'http://192.0.2.10:16888',
    });

    click('#reset-pairing');
    document.querySelector<HTMLElement>('.confirmation-btn[data-confirm-action="confirm"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(toastMock.showToast).toHaveBeenCalledWith('The setup service is currently unavailable.');
    expect(container.querySelector('#setup-info .setup-pairing-code')?.textContent).toBe('5678');
  });

  it('keeps the newest pairing code when an earlier answer arrives last', async () => {
    makeSettings({ isRunning: () => true });
    settings.render();
    await new Promise((r) => setTimeout(r, 0));
    const info = (pairingCode: string): ServiceInfo => ({
      ip: '192.0.2.10', port: 16888, pairingCode,
      setupUrl: `http://192.0.2.10:16888/?token=t${pairingCode}`, manualUrl: 'http://192.0.2.10:16888',
    });
    let answerOld: (value: ServiceInfo) => void = () => {};
    setupMock.getInfo
      .mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }))
      .mockResolvedValueOnce(info('5678'));

    const older = settings.refreshSetupInfo();
    await settings.refreshSetupInfo();
    answerOld(info('1234'));
    await older;

    expect(container.querySelector('#setup-info .setup-pairing-code')?.textContent).toBe('5678');
  });
});

describe('Settings listener lifecycle', () => {
  it('binds persistent-container listeners once, not per render', () => {
    const c = document.createElement('div');
    document.body.appendChild(c);
    const spy = vi.spyOn(c, 'addEventListener');
    settings.focusScope.dispose();
    const s = new Settings(c, vi.fn());
    s.render();
    s.render();
    s.render();
    const count = (type: string) =>
      spy.mock.calls.filter(([t]) => t === type).length;
    expect(count('nav:hover')).toBe(1);
    expect(count('keydown')).toBe(1);
    expect(count('click')).toBe(1);
  });
});

describe('Settings re-render', () => {
  const XSS = '<img src=x onerror=alert(1)>';
  const hover = (el: Element) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
  const reopen = () => {
    container.classList.add('view');
    hide(container);
    settings.render();
    show(container);
  };

  beforeEach(() => {
    state.playlists = [
      { id: 'p1', name: 'Alpha', url: 'http://host/a', source: 'url' },
      { id: 'x1', name: 'Bravo', url: 'http://host/b', source: 'xtream', xtream: { username: 'u', password: 'p' } },
    ];
    state.manualEpgSources = [{ url: 'http://host/g.xml', playlistIds: [] }];
  });

  it('keeps every control node, so focus and listeners survive', () => {
    settings.render();
    const selectors = [
      '#save-settings', '.playlist-url', '.manual-epg-url',
      '.theme-swatch', '.settings-nav-item', '#app-language .dropdown-trigger',
      '#auto-play .toggle-option', '#playlist-entries .source-toggle', '.settings-scroll',
    ];
    const before = selectors.map(s => container.querySelector(s));
    expect(before.every(Boolean)).toBe(true);

    settings.render();
    expect(selectors.map(s => container.querySelector(s))).toEqual(before);
    selectors.forEach((s, i) => expect(container.querySelector(s), s).toBe(before[i]));
  });

  // A render reopens Settings: even the field being typed in shows what is stored.
  it('drops the text being typed when it renders', () => {
    settings.render();
    const url = container.querySelector<HTMLInputElement>('.playlist-url')!;
    hover(url);
    settings.handleAction('select');
    expect(document.activeElement).toBe(url);
    url.value = 'http://host/typing';

    settings.render();
    expect(container.querySelector('.playlist-url')).toBe(url);
    expect(url.value).toBe('http://host/a');
  });

  it('shows the stored values again when reopened, dropping unsaved edits', () => {
    settings.render();
    const name = container.querySelector<HTMLInputElement>('.playlist-name')!;
    name.value = 'Edited';
    click('#auto-play [data-value="on"]');
    click('#add-playlist');
    expect(container.querySelectorAll('#playlist-entries [data-source-entry]')).toHaveLength(2);

    reopen();
    expect(container.querySelector('.playlist-name')).toBe(name);
    expect(name.value).toBe('Alpha');
    expect(container.querySelector('#auto-play .toggle-option.active')?.getAttribute('data-value'))
      .toBe('off');
    expect(container.querySelectorAll('#playlist-entries [data-source-entry]')).toHaveLength(1);
  });

  it('follows a stored value that changed since the field was edited', () => {
    settings.render();
    const name = container.querySelector<HTMLInputElement>('.playlist-name')!;
    name.value = 'Edited';
    reopen();
    state.playlists = [{ ...state.playlists[0], name: 'Charlie' }, state.playlists[1]];
    reopen();
    expect(name.value).toBe('Charlie');
  });

  it('renders markup in source names and URLs as text everywhere', () => {
    state.playlists = [
      { id: 'p1', name: XSS, url: `http://host/a?${XSS}`, source: 'url' },
      { id: 'x1', name: XSS, url: `http://host/b?${XSS}`, source: 'xtream', xtream: { username: XSS, password: XSS } },
    ];
    state.manualEpgSources = [{ url: `http://host/g.xml?${XSS}`, playlistIds: ['p1'] }];
    settings.render();
    settings.render();
    click('#add-epg-source');

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('.playlist-name')!.value).toBe(XSS);
    expect(container.querySelector<HTMLInputElement>('.manual-epg-url')!.value)
      .toBe(`http://host/g.xml?${XSS}`);
    const scopes = Array.from(container.querySelectorAll('.manual-epg-source'))
      .map(row => row.querySelector('[data-playlist-id="p1"]')!.textContent!.trim());
    expect(scopes).toEqual([XSS, XSS]);
  });

  it('builds an added playlist row and its header as text, not markup', () => {
    state.playlists = [];
    state.messages = { 'settings.name': XSS, 'settings.playlistDefault': XSS };
    settings.render();
    click('#add-playlist');

    expect(container.querySelector('#playlist-entries img')).toBeNull();
    expect(container.querySelector('.playlist-header-row label')!.textContent).toBe(XSS);
    expect(container.querySelector<HTMLInputElement>('.playlist-name')!.value).toBe(XSS);
  });
});

describe('Settings live corner PiP', () => {
  const sampleChannel = (name = 'Rai 1'): Channel => ({
    id: 'ch1',
    name,
    url: 'http://host/live/1',
    logo: '',
    group: 'News',
    extras: null,
    playlistIds: ['p1'],
    catchup: '',
    catchupSource: '',
    catchupDays: 0,
  });

  it('toggles .has-settings-pip without discarding unsaved input edits and updates label in place', () => {
    state.playlists = [{ id: 'p1', name: 'Alpha', url: 'http://host/a', source: 'url' }];
    const onExpandPip = vi.fn();
    settings.focusScope.dispose();
    settings = new Settings(
      container, onSave, onChannelsChanged, undefined, undefined, undefined, undefined, undefined,
      { onExpandPip },
    );
    settings.render();

    const name = container.querySelector<HTMLInputElement>('.playlist-name')!;
    name.value = 'Unsaved Edit';
    const view = container.querySelector<HTMLElement>('.settings-view')!;
    expect(view.classList.contains('has-settings-pip')).toBe(false);
    expect(container.querySelector('.settings-pip-rail')).toBeNull();
    expect(container.querySelector('.settings-scroll')?.getAttribute('data-nav-leave-right')).toBe('');
    expect(container.querySelector('.settings-actions')?.getAttribute('data-nav-leave-right')).toBe('');

    settings.setPipChannel(sampleChannel('Rai 1'));
    expect(view.classList.contains('has-settings-pip')).toBe(true);
    expect(name.value).toBe('Unsaved Edit');
    expect(container.querySelector('.settings-scroll')?.getAttribute('data-nav-leave-right')).toBe('.settings-pip-slot');
    expect(container.querySelector('.settings-actions')?.getAttribute('data-nav-leave-right')).toBe('.settings-pip-slot');
    const slot = container.querySelector<HTMLElement>('.settings-pip-slot')!;
    expect(slot.getAttribute('data-key')).toBe('settings-pip');
    expect(slot.hasAttribute('data-focusable')).toBe(true);
    expect(slot.hasAttribute('data-settings-pip-expand')).toBe(true);
    expect(container.querySelector('.settings-pip-label-text')?.textContent).toBe('LIVE · Rai 1');
    expect(container.querySelector('.settings-pip-dot')).not.toBeNull();
    expect(container.querySelector('.settings-pip-filler')).not.toBeNull();

    settings.setPipChannel(sampleChannel('Rai 2'));
    expect(container.querySelector('.settings-pip-slot')).toBe(slot);
    expect(container.querySelector('.settings-pip-label-text')?.textContent).toBe('LIVE · Rai 2');
    expect(name.value).toBe('Unsaved Edit');

    settings.setPipChannel(null);
    expect(view.classList.contains('has-settings-pip')).toBe(false);
    expect(container.querySelector('.settings-pip-rail')).toBeNull();
    expect(container.querySelector('.settings-scroll')?.getAttribute('data-nav-leave-right')).toBe('');
    expect(container.querySelector('.settings-actions')?.getAttribute('data-nav-leave-right')).toBe('');
    expect(name.value).toBe('Unsaved Edit');
  });

  it('expands on click or OK, handles left/up navigation, and recovers focus when PiP clears', () => {
    const onExpandPip = vi.fn();
    let currentPip: Channel | null = sampleChannel('Rai 1');
    settings.focusScope.dispose();
    settings = new Settings(
      container, onSave, onChannelsChanged, undefined, undefined, undefined, undefined, undefined,
      { getPipChannel: () => currentPip, onExpandPip },
    );
    settings.render();

    const slot = container.querySelector<HTMLElement>('.settings-pip-slot')!;
    expect(slot).not.toBeNull();
    slot.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onExpandPip).toHaveBeenCalledTimes(1);

    slot.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    settings.handleAction('select');
    expect(onExpandPip).toHaveBeenCalledTimes(2);

    expect(settings.handleAction('up')).toBe(false);

    settings.handleAction('left');
    expect(settings.focusScope.focusKey).toBe('=app-language:trigger');

    slot.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    expect(settings.focusScope.focusKey).toBe('=settings-pip');
    currentPip = null;
    settings.setPipChannel(null);
    expect(container.querySelector('.settings-pip-slot')).toBeNull();
    expect(settings.focusScope.focusKey).toBe('=settings-nav:general');
  });

  it('returns focus from PiP into .settings-scroll when a focusable control is laid out', () => {
    settings.focusScope.dispose();
    settings = new Settings(
      container, onSave, onChannelsChanged, undefined, undefined, undefined, undefined, undefined,
      { getPipChannel: () => sampleChannel('Rai 1') },
    );
    settings.render();

    const slot = container.querySelector<HTMLElement>('.settings-pip-slot')!;
    const langTrigger = container.querySelector<HTMLElement>('#app-language .dropdown-trigger')!;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function stub(this: Element): DOMRect {
      if (this === slot) {
        return { left: 1376, top: 108, width: 480, height: 270, right: 1856, bottom: 378 } as DOMRect;
      }
      if (this === langTrigger) {
        return { left: 400, top: 120, width: 300, height: 60, right: 700, bottom: 180 } as DOMRect;
      }
      return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 } as DOMRect;
    };
    try {
      slot.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
      settings.handleAction('left');
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }

    expect(settings.focusScope.focusKey).toBe(`=${langTrigger.dataset.key}`);
  });
});
