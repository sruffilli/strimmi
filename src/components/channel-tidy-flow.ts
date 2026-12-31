import { UNCATEGORIZED_GROUP, type Channel } from '../types';
import { channelKey, groupDisplayLabel } from '../utils/channel';
import { ChannelCustomizationService } from '../services/channel-customization';
import { plainChannel } from '../services/live-channel-block';
import {
  genreGroupKey,
  planTidy,
  type TidyChannel,
  type TidyGroupTarget,
  type TidySuggestion,
} from '../services/channel-tidy';
import { runAppWorkerTask } from '../workers/app-worker-client';
import {
  SuggestionReview,
  type ReviewDecision,
  type ReviewItem,
} from './suggestion-review';
import { showToast } from './toast';
import { t } from '../i18n';
import { createLogger } from '../utils/logger';

const log = createLogger('ChannelTidy');

interface Suggestion {
  id: string;
  suggestion: TidySuggestion;
}

// What an applied suggestion replaced, so Undo puts it back.
type Previous = { name: string } | { group: string; target: string } | { hidden: boolean };

export interface ChannelTidyFlowOptions {
  // The visible channels of the list being edited.
  channels: () => Channel[];
  // Every group key a channel can move to.
  groupKeys: () => string[];
  listLabel: () => string;
  playlistName: (id: string) => string;
  // The list can take the review now: no field, picker, menu, or grabbed row.
  idle: () => boolean;
  onChanged: () => void;
  render: () => void;
  // Back on the toolbar button once the flow ends.
  refocus: () => void;
}

// One open review: the plan it came from and the rows it shows.
interface Session {
  // The planned channels as they were, by key.
  byKey: Map<string, Channel>;
  builtIn: Suggestion[];
  rows: Suggestion[];
  decided: Map<string, ReviewDecision>;
}

// The groups a suggestion may move a channel to, worked out once per review.
interface GroupTable {
  // Every group key, hidden ones too.
  keys: Set<string>;
  visible: Array<{ key: string; label: string }>;
  byLabel: Map<string, string>;
  resolved: Map<string, GroupTarget | null>;
}

interface GroupTarget {
  key: string;
  label: string;
}

function targetValue(target: TidyGroupTarget): string {
  if ('group' in target) return `group:${target.group}`;
  if ('country' in target) return `country:${target.country}`;
  return `genre:${target.genre}`;
}

function suggestionId(suggestion: TidySuggestion): string {
  switch (suggestion.kind) {
    case 'rename': return `rename|${suggestion.key}|${suggestion.name}`;
    case 'hide': return `hide|${suggestion.key}|${suggestion.keeper}`;
    case 'group': return `group|${suggestion.key}|${targetValue(suggestion.target)}`;
  }
}

// The bucket for channels the playlist left ungrouped is a key, not a name.
function groupName(group: string): string {
  return group === UNCATEGORIZED_GROUP ? '' : group;
}

function playlistOf(channel: Channel): string {
  return channel.playlistIds[0] ?? '';
}

function tidyInput(channel: Channel): TidyChannel {
  return {
    key: channelKey(channel),
    name: channel.name,
    group: groupName(channel.group),
    tvgId: channel.id,
    tvgShift: channel.tvgShift ?? 0,
    sourceGroups: channel.sourceGroups?.map(groupName),
    playlist: playlistOf(channel),
  };
}

// What the viewer changed on a channel, to spot a suggestion gone stale.
function overrideState(key: string): string {
  const override = ChannelCustomizationService.overrideFor(key);
  return `${override?.name ?? ''}|${override?.hidden === true}|${override?.group ?? ''}`;
}

/**
 * The edit mode's Tidy up: built-in suggestions reviewed one by one.
 * Nothing changes until the viewer applies it.
 */
export class ChannelTidyFlow {
  private readonly review = new SuggestionReview('prompt.channel-tidy-review');
  private planning = false;
  private generation = 0;
  private readonly previous = new Map<string, Previous>();
  // Each planned channel's overrides when the plan was made, or as the review
  // last changed them.
  private planned = new Map<string, string>();
  private groups: GroupTable | null = null;

  constructor(private readonly options: ChannelTidyFlowOptions) {}

  get label(): string {
    return this.planning ? t('common.loading') : t('channel.editTidy');
  }

  /** Plans the suggestions and opens the review. */
  start(): void {
    if (this.planning || this.review.visible) return;
    void this.plan();
  }

  /** Drops whatever runs or shows, as edit mode ends. */
  cancel(): void {
    this.generation++;
    this.planning = false;
    this.groups = null;
    if (this.review.visible) this.review.hide();
  }

  private async plan(): Promise<void> {
    const generation = ++this.generation;
    this.planning = true;
    this.options.render();
    try {
      await this.planList(generation);
    } catch (error) {
      if (generation === this.generation) {
        log.warn('Channel tidy-up failed', 'event=channel.tidy.failed', error);
        showToast(t('channel.tidyFailed'));
      }
    } finally {
      if (generation === this.generation && this.planning) {
        this.planning = false;
        this.options.render();
      }
    }
  }

  private async planList(generation: number): Promise<void> {
    const channels = this.options.channels();
    const input = channels.map(tidyInput);
    this.planned = new Map(input.map(channel => [channel.key, overrideState(channel.key)]));
    let planned: TidySuggestion[];
    try {
      planned = await runAppWorkerTask('channel.tidy', { channels: input });
    } catch (error) {
      // Without a worker the plan runs here, which can stall a long list.
      log.warn('Tidy-up worker unavailable, planning in place', error);
      planned = planTidy(input);
    }
    if (generation !== this.generation) return;
    this.planning = false;
    this.options.render();
    const builtIn = this.fresh(planned.map(suggestion => ({
      id: suggestionId(suggestion), suggestion,
    })));
    log.info('Channel tidy-up planned', 'event=channel.tidy.plan', `channels=${channels.length}`,
      `rename=${builtIn.filter(item => item.suggestion.kind === 'rename').length}`,
      `hide=${builtIn.filter(item => item.suggestion.kind === 'hide').length}`,
      `group=${builtIn.filter(item => item.suggestion.kind === 'group').length}`);
    // The viewer went on to something else while the plan ran: the button
    // plans again when pressed.
    if (!this.options.idle()) return;
    this.open({
      // Copies, as applying a change renames or moves the list's own channel.
      byKey: new Map(channels.map(channel => [channelKey(channel), { ...plainChannel(channel) }])),
      builtIn,
      rows: [],
      decided: new Map(),
    });
  }

  // Suggestions not dismissed before.
  private fresh(items: Suggestion[]): Suggestion[] {
    return items.filter(item => !ChannelCustomizationService.tidyDismissed(item.id));
  }

  private groupTable(): GroupTable {
    const keys = this.options.groupKeys();
    const visible = keys.filter(key => !ChannelCustomizationService.isGroupHidden(key))
      .map(key => ({ key, label: ChannelCustomizationService.groupLabel(key) }));
    const byLabel = new Map<string, string>();
    for (const group of visible) {
      const label = group.label.toLowerCase();
      if (!byLabel.has(label)) byLabel.set(label, group.key);
    }
    return { keys: new Set(keys), visible, byLabel, resolved: new Map() };
  }

  // The group a target moves a channel to: a visible group already named for
  // it (a genre's in whatever language), else a new one. Null when the only
  // match is a group the viewer hid, as moving a channel there hides it.
  private resolve(target: TidyGroupTarget): GroupTarget | null {
    const table = this.groups ?? (this.groups = this.groupTable());
    const id = targetValue(target);
    if (table.resolved.has(id)) return table.resolved.get(id) ?? null;
    const found = (key: string): GroupTarget => ({
      key, label: groupDisplayLabel(ChannelCustomizationService.groupLabel(key)),
    });
    let result: GroupTarget | null = null;
    const name = 'group' in target ? target.group : 'country' in target ? target.country : t(`genre.${target.genre}`);
    if ('group' in target && table.keys.has(target.group)) {
      result = ChannelCustomizationService.isGroupHidden(target.group) ? null : found(target.group);
    } else {
      const byGenre = 'genre' in target ? genreGroupKey(target.genre, table.visible) : null;
      const byLabel = byGenre ?? table.byLabel.get(name.toLowerCase());
      if (byLabel !== undefined) result = found(byLabel);
      else if (!table.keys.has(name)) result = { key: name, label: name };
      else if (!ChannelCustomizationService.isGroupHidden(name)) result = found(name);
    }
    table.resolved.set(id, result);
    return result;
  }

  private change(suggestion: TidySuggestion, byKey: Map<string, Channel>): string {
    switch (suggestion.kind) {
      case 'rename': return t('channel.tidyRenameTo', { name: suggestion.name });
      case 'hide': return t('channel.tidyDuplicateOf', { name: byKey.get(suggestion.keeper)?.name ?? '' });
      case 'group': return t('channel.tidyMoveTo', { group: this.resolve(suggestion.target)?.label ?? '' });
    }
  }

  // Still about the channels as they are: none the viewer changed since the
  // plan, nor one moved out of the list, and never into a hidden group.
  private current(item: Suggestion, byKey: Map<string, Channel>): boolean {
    const suggestion = item.suggestion;
    const unchanged = (key: string): boolean => byKey.has(key) && this.planned.get(key) === overrideState(key);
    if (!unchanged(suggestion.key)) return false;
    if (suggestion.kind === 'hide') return unchanged(suggestion.keeper);
    if (suggestion.kind === 'group') return this.resolve(suggestion.target) !== null;
    return true;
  }


  private currentChannels(): Map<string, Channel> {
    return new Map(this.options.channels().map(channel => [channelKey(channel), channel]));
  }

  private open(session: Session): void {
    this.groups = this.groupTable();
    const current = this.currentChannels();
    session.rows = session.builtIn.filter(item => this.current(item, current));
    if (!session.rows.length) {
      this.groups = null;
      showToast(t('parental.noSuggestions'));
      return;
    }
    const byId = (id: string): Suggestion | undefined => session.rows.find(item => item.id === id);
    this.review.show({
      labels: {
        title: t('parental.reviewTitle'),
        subtitle: this.options.listLabel(),
        accept: t('channel.tidyApply'),
        reject: t('parental.reviewDismiss'),
        undo: t('parental.reviewUndo'),
        accepted: t('channel.tidyApplied'),
        rejected: t('parental.reviewDismissed'),
        acceptAllHigh: count => t('channel.tidyApplyAllLikely', { count }),
        empty: t('parental.noSuggestions'),
      },
      items: this.reviewItems(session),
      onDecide: (ids, decision) => {
        ids.forEach(id => session.decided.set(id, decision));
        this.decide(ids.map(byId).filter(isSuggestion), decision);
      },
      onUndo: (id, decision) => {
        session.decided.delete(id);
        const item = byId(id);
        if (item) this.undo(item, decision);
      },
      onClose: () => {
        this.previous.clear();
        this.groups = null;
        this.options.refocus();
      },
    });
  }

  private reviewItems(session: Session): ReviewItem[] {
    const byKey = session.byKey;
    // The channels each title names: one channel may have more than one row.
    const titles = new Map<string, Set<string>>();
    const playlists = new Set<string>();
    for (const item of session.rows) {
      const channel = byKey.get(item.suggestion.key)!;
      const keys = titles.get(channel.name) ?? new Set<string>();
      keys.add(item.suggestion.key);
      titles.set(channel.name, keys);
      playlists.add(playlistOf(channel));
    }
    return session.rows.map((item) => {
      const channel = byKey.get(item.suggestion.key)!;
      const detail = [this.change(item.suggestion, byKey)];
      // Rows of one name tell their channels apart by group and playlist.
      if ((titles.get(channel.name)?.size ?? 0) > 1) {
        detail.push(groupDisplayLabel(channel.group));
        if (playlists.size > 1) detail.push(this.options.playlistName(playlistOf(channel)));
      }
      return {
        key: item.id,
        title: channel.name,
        detail: detail.filter(Boolean).join(' · '),
        tags: [],
        high: true,
        section: t('parental.builtInSection'),
        ai: false,
      };
    });
  }

  private decide(items: Suggestion[], decision: ReviewDecision): void {
    if (decision === 'rejected') {
      ChannelCustomizationService.setTidyDismissed(items.map(item => item.id), true);
      return;
    }
    ChannelCustomizationService.batch(() => {
      for (const item of items) this.apply(item);
    });
    items.forEach(item => this.replan(item.suggestion.key));
    this.options.onChanged();
  }

  // The review's own change keeps the AI's later suggestions for the channel.
  private replan(key: string): void {
    if (this.planned.has(key)) this.planned.set(key, overrideState(key));
  }

  private apply(item: Suggestion): void {
    const suggestion = item.suggestion;
    const override = ChannelCustomizationService.overrideFor(suggestion.key);
    switch (suggestion.kind) {
      case 'rename':
        this.previous.set(item.id, { name: override?.name ?? '' });
        ChannelCustomizationService.rename(suggestion.key, suggestion.name);
        break;
      case 'hide':
        this.previous.set(item.id, { hidden: override?.hidden === true });
        ChannelCustomizationService.setHidden(suggestion.key, true);
        break;
      case 'group': {
        const target = this.resolve(suggestion.target);
        if (!target) return;
        this.previous.set(item.id, { group: override?.group ?? '', target: target.key });
        ChannelCustomizationService.setGroup(suggestion.key, target.key);
        break;
      }
    }
  }

  private undo(item: Suggestion, decision: ReviewDecision): void {
    if (decision === 'rejected') {
      ChannelCustomizationService.setTidyDismissed([item.id], false);
      return;
    }
    const previous = this.previous.get(item.id);
    this.previous.delete(item.id);
    if (!previous) return;
    const key = item.suggestion.key;
    ChannelCustomizationService.batch(() => {
      if ('name' in previous) ChannelCustomizationService.rename(key, previous.name);
      else if ('hidden' in previous) ChannelCustomizationService.setHidden(key, previous.hidden);
      else {
        ChannelCustomizationService.setGroup(key, previous.group);
        // A group the review made goes with the last channel moved back out.
        if (!this.groups?.keys.has(previous.target)) {
          ChannelCustomizationService.removeCustomGroupIfUnused(previous.target);
        }
      }
    });
    this.replan(key);
    this.options.onChanged();
  }
}

function isSuggestion(item: Suggestion | undefined): item is Suggestion {
  return !!item;
}
