import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Channel, ChannelCustomization } from '../types';
import type { ReviewOptions } from './suggestion-review';

const { storageMock, reviews, showToast, runTask } = vi.hoisted(() => ({
  storageMock: {
    getChannelCustomization: vi.fn(() => null as ChannelCustomization | null),
    setChannelCustomization: vi.fn(),
    clearChannelCustomization: vi.fn(),
  },
  reviews: [] as ReviewOptions[],
  showToast: vi.fn(),
  runTask: vi.fn(),
}));

vi.mock('../services/storage-service', () => ({ StorageService: storageMock }));
vi.mock('./toast', () => ({ showToast }));
vi.mock('../workers/app-worker-client', () => ({ runAppWorkerTask: runTask }));
vi.mock('../services/parental-control', () => ({
  ParentalControlService: { protects: () => false },
  liveParentalRequest: () => ({}),
}));
vi.mock('./suggestion-review', () => ({
  SuggestionReview: class {
    visible = false;
    show(options: ReviewOptions): void {
      this.visible = true;
      // The review hides before it tells its owner it closed.
      reviews.push({ ...options, onClose: () => { this.visible = false; options.onClose(); } });
    }
    update(patch: { items?: ReviewOptions['items']; notice?: string; action?: ReviewOptions['action'] | null }): void {
      const review = reviews[reviews.length - 1];
      if (patch.items) review.items = patch.items;
      if (patch.notice !== undefined) review.labels = { ...review.labels, notice: patch.notice || undefined };
      if (patch.action !== undefined) review.action = patch.action ?? undefined;
    }
    hide(): void { this.visible = false; }
  },
}));

import { ChannelTidyFlow, type ChannelTidyFlowOptions } from './channel-tidy-flow';
import { ChannelCustomizationService, groupKeyOf } from '../services/channel-customization';
import { planTidy } from '../services/channel-tidy';
import { channelKey } from '../utils/channel';

function channel(name: string, url: string, group = '', playlist = 'p1'): Channel {
  return {
    id: '', name, logo: '', group, url, extras: null,
    playlistIds: [playlist], catchup: '', catchupSource: '', catchupDays: 0,
  };
}

let source: Channel[] = [];
let idle = true;
const groupKeys = vi.fn((): string[] => {
  const keys = new Set<string>();
  for (const ch of ChannelCustomizationService.applyTo(source, true)) keys.add(groupKeyOf(ch));
  for (const name of ChannelCustomizationService.customGroups) keys.add(name);
  return Array.from(keys);
});

let options: ChannelTidyFlowOptions;

function flow(): ChannelTidyFlow {
  options = {
    channels: () => ChannelCustomizationService.applyTo(source),
    groupKeys,
    listLabel: () => 'All',
    playlistName: id => `Playlist ${id}`,
    idle: () => idle,
    onChanged: vi.fn(),
    render: vi.fn(),
    refocus: vi.fn(),
  };
  return new ChannelTidyFlow(options);
}

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const review = (): ReviewOptions => reviews[reviews.length - 1];

function rows(): Array<{ title: string; detail?: string; tags: string[] }> {
  return review().items.map(item => ({ title: item.title, detail: item.detail, tags: item.tags.map(tag => tag.label) }));
}

const key = (ch: Channel): string => channelKey(ch);

beforeEach(() => {
  vi.clearAllMocks();
  reviews.length = 0;
  idle = true;
  runTask.mockImplementation(async (_task: string, request: { channels: Parameters<typeof planTidy>[0] }) =>
    planTidy(request.channels));
  storageMock.getChannelCustomization.mockReturnValue(null);
  ChannelCustomizationService.reload();
});

describe('ChannelTidyFlow', () => {
  it('saves a batch of applied suggestions once', async () => {
    source = [
      channel('Alpha HD', 'http://host/a', 'News'),
      channel('Bravo HD', 'http://host/b', 'News'),
      channel('Charlie HD', 'http://host/c', 'News'),
    ];
    flow().start();
    await flush();
    const opened = reviews[0];
    expect(opened.items).toHaveLength(3);
    storageMock.setChannelCustomization.mockClear();
    opened.onDecide(opened.items.map(item => item.key), 'accepted');
    expect(storageMock.setChannelCustomization).toHaveBeenCalledTimes(1);
    storageMock.setChannelCustomization.mockClear();
    opened.onDecide(opened.items.map(item => item.key), 'rejected');
    expect(storageMock.setChannelCustomization).toHaveBeenCalledTimes(1);
  });

  it('looks the groups up once per review, for its detail lines and every apply', async () => {
    source = [
      channel('Alpha Sports', 'http://host/a'),
      channel('Bravo Sports', 'http://host/b'),
      channel('Charlie Kids', 'http://host/c'),
      channel('Delta', 'http://host/d', 'Sports'),
    ];
    flow().start();
    await flush();
    expect(rows().map(row => row.detail)).toEqual(['Move to “Sports”', 'Move to “Sports”', 'Move to “Kids”']);
    expect(rows().map(row => row.tags)).toEqual([[], [], []]);
    review().onDecide(review().items.map(item => item.key), 'accepted');
    expect(groupKeys).toHaveBeenCalledTimes(1);
    expect(ChannelCustomizationService.overrideFor(key(source[0]))?.group).toBe('Sports');
    expect(ChannelCustomizationService.overrideFor(key(source[2]))?.group).toBe('Kids');
  });

  it('opens the review at once without an AI action and refocuses on close', async () => {
    source = [channel('Alpha HD', 'http://host/a', 'News')];
    flow().start();
    await flush();
    expect(review().action).toBeUndefined();
    review().onClose();
    expect(options.refocus).toHaveBeenCalledTimes(1);
  });

  it('shows a toast when there is nothing to suggest', async () => {
    source = [
      channel('Alpha Sports', 'http://host/a'),
      channel('Delta', 'http://host/d', 'Sports'),
    ];
    ChannelCustomizationService.toggleGroupHidden('Sports');
    flow().start();
    await flush();
    expect(reviews).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith('No suggestions');
  });

  it('opens nothing when the plan ends while the list is busy, and plans again on the next press', async () => {
    source = [channel('Alpha HD', 'http://host/a', 'News')];
    const tidy = flow();
    idle = false;
    tidy.start();
    await flush();
    expect(reviews).toHaveLength(0);
    idle = true;
    tidy.start();
    await flush();
    expect(reviews).toHaveLength(1);
    expect(runTask).toHaveBeenCalledTimes(2);
  });

  it('removes a group the review made once its last channel moves back', async () => {
    source = [channel('Alpha Kids', 'http://host/a'), channel('Bravo Kids', 'http://host/b')];
    flow().start();
    await flush();
    const [first, second] = review().items.map(item => item.key);
    review().onDecide([first, second], 'accepted');
    expect(ChannelCustomizationService.customGroups).toEqual(['Kids']);
    review().onUndo(first, 'accepted');
    expect(ChannelCustomizationService.customGroups).toEqual(['Kids']);
    review().onUndo(second, 'accepted');
    expect(ChannelCustomizationService.customGroups).toEqual([]);
  });

  it('resets after a failed plan, says so, and leaves no rejection', async () => {
    runTask.mockRejectedValue(new Error('no worker'));
    source = [channel('Alpha HD', 'http://host/a', 'News')];
    const tidy = flow();
    const broken = vi.spyOn(ChannelCustomizationService, 'overrideFor').mockImplementation(() => {
      throw new Error('broken');
    });
    tidy.start();
    expect(tidy.label).toBe('Loading…');
    await flush();
    broken.mockRestore();
    expect(tidy.label).toBe('Tidy up channels');
    expect(showToast).toHaveBeenCalledWith('Couldn’t tidy up channels. Try again.');
    tidy.start();
    await flush();
    expect(reviews).toHaveLength(1);
  });

  it('keeps channels of two playlists apart and tells same-named rows apart', async () => {
    source = [
      channel('Kappa Sports', 'http://host/a', 'Other', 'p1'),
      channel('Kappa Sports', 'http://host/b', 'Misc', 'p2'),
    ];
    ChannelCustomizationService.reload();
    flow().start();
    await flush();
    expect(rows()).toEqual([
      { title: 'Kappa Sports', detail: 'Move to “Sports” · Other · Playlist p1', tags: [] },
      { title: 'Kappa Sports', detail: 'Move to “Sports” · Misc · Playlist p2', tags: [] },
    ]);
  });
});
