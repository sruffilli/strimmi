import type { Action, CatchupInfo, Channel, PlaylistEntry, Programme, VodItem, SeriesItem } from '../types';
import { SpatialNav, isFocusMove } from '../navigation/spatial-nav';
import { Focus, type FocusScope } from '../navigation/focus-scope';
import { InputMode } from '../navigation/input-mode';
import { fontScale, html, raw, type Safe } from '../utils/dom';
import { liveSource, programTitle, programView } from './program-translation';
import { channelLockBadge } from './parental-badge';
import { PosterTiles } from './poster-tiles';
import { morph } from '../utils/morph';
import { PlaylistService } from '../services/playlist-service';
import { EpgService } from '../services/epg-service';
import { ReminderService } from '../services/reminder-service';
import { StorageService } from '../services/storage-service';
import { LiveDvrRegistry } from '../services/live-dvr-registry';
import { channelExactStreamKey, channelKey } from '../utils/channel';
import { formatDayLabel, formatTime, getProgress } from '../utils/time';
import { showToast } from './toast';
import { CatchupResumePrompt } from './catchup-resume-prompt';
import { CONFIG } from '../config';
import { createLogger } from '../utils/logger';
import { t } from '../i18n';
import { VirtualList } from '../utils/virtual-list';
import { VirtualScrollGuard, type VirtualScrollAxis } from '../utils/virtual-scroll';
import {
  liveParentalRequest,
  ParentalControlService,
} from '../services/parental-control';
import type { SearchQueryResponse } from '../workers/tasks';
import {
  SearchSession,
  type ProgramResult,
  type ResultLists,
  type SearchExpansionReader,
} from '../services/search/search-engine';

// [M6 declutter] Search was pruned to fast local Channels + EPG Programmes only.
// Movies/Series rails, Xtream account/catalog loading, AI search (Ask mode), AI query
// expansion, AI program translation, and AI genre badges were removed from this UI
// surface. Underlying search-engine, ask-search, search-expansion, and program-genres
// modules remain dormant for upstream cherry-picks. Keep `settledOn: () => true` so
// pure local non-AI Cyrillic <-> Latin transliteration in the search worker stays on.
const NO_EXPANSION: SearchExpansionReader = {
  alternativesFor: () => undefined,
  settledOn: () => true,
};

const log = createLogger('Search');
const SEARCH_LIST_VIEWPORT = 420;
const SEARCH_RAIL_VIEWPORT = 1792;
const SEARCH_CHANNEL_RAIL_STRIDE = 300;
const SEARCH_ROW_OVERSCAN = 6;
// A program row's height, as `.search-program-row` sets it in css/search.css,
// plus the 8px gap to the next row: the part that grows with the text size,
// and the part that doesn't.
const SEARCH_PROGRAM_ROW_TEXT = 76;
const SEARCH_PROGRAM_ROW_FIXED = 44;

function programGenreText(programme: Programme): Safe | string {
  // [M6 declutter] Guide category only; AI genre fallback badge removed.
  return programme.category ? html` · ${programme.category}` : '';
}

function programRowStride(scale: number): number {
  return SEARCH_PROGRAM_ROW_FIXED + SEARCH_PROGRAM_ROW_TEXT * scale;
}
const SEARCH_RAIL_OVERSCAN = 4;

export interface SearchHandlers {
  onRevealTabBar: () => void;
  // A result arrived after the remote waited in the box: let it go.
  onReleaseTabBar: () => void;
  onBack: () => void;
  onPlayChannel: (index: number, catchup?: CatchupInfo) => void;
  onPlayLiveDvr?: (index: number, targetMs: number, optimistic?: boolean) => void;
  // [M6 declutter] Optional unused compatibility hooks while app.ts drops Movies/Series wiring.
  onOpenMovie?: (account: PlaylistEntry, vod: VodItem) => void;
  onOpenSeries?: (account: PlaylistEntry, series: SeriesItem) => void;
}

// The result the remote was on, by what it shows rather than where it sat:
// a channel's or programme's place in the list can change while Search is away.
interface FocusTarget {
  key: string;
  id: string | null;
}

// The Search section: one query box over local Channels and EPG Programmes.
// A SearchSession holds the index and answers the queries (always passed a null
// account so no Xtream VOD/series catalog is loaded).
export class Search {
  private nav: SpatialNav;
  readonly focusScope: FocusScope;
  private readonly engine: SearchSession;
  private query = '';
  private queryFailed = false;
  // The query the results shown answer.
  private resultsQuery: string | null = null;
  // Do not pin a previous guide just to recognize a failed refresh.
  private resultSources: WeakSet<object> | null = null;
  private resultGuideRevision = -1;
  private visibleChannels: Channel[] = [];
  private visiblePrograms: ProgramResult[] = [];
  private resumePrompt = new CatchupResumePrompt('prompt.search');
  private programVirtualizer = this.createVirtualizer(programRowStride(1), SEARCH_ROW_OVERSCAN, SEARCH_LIST_VIEWPORT);
  private programStride = programRowStride(1);
  // The text size the program rows were last sized for.
  private programTextSize: string | null = null;
  private readonly channelRailVirtualizer = this.createVirtualizer(SEARCH_CHANNEL_RAIL_STRIDE, SEARCH_RAIL_OVERSCAN, SEARCH_RAIL_VIEWPORT);
  private scrollFrame: number | null = null;
  // The window each virtual rail last rendered; its cells sit at fixed
  // offsets, so a scroll inside the window needs no render.
  private readonly railWindows = new Map<string, string>();
  private queryFrame: number | null = null;
  private queryGeneration = 0;
  private queryPending = false;
  // Down/Enter handed focus over before the results existed; focus them once a query renders.
  private focusPending = false;
  private focusWaitingInBox = false;
  // Resumed over the results it kept: they and their focus stand until the
  // rebuilt index reruns the query.
  private keptForResume = false;
  // A pending focus that waits without handing the keys to the search box,
  // for the result the remote was on when Search was left, if it comes back.
  private focusQuietly = false;
  private quietFocus: FocusTarget | null = null;
  private quietTimer: number | null = null;
  // The result the remote was on when Search was left.
  private leftFocus: FocusTarget | null = null;
  private readonly scrollGuard = new VirtualScrollGuard();
  private readonly posters: PosterTiles;

  constructor(private container: HTMLElement, private handlers: SearchHandlers) {
    this.posters = new PosterTiles(container);
    this.focusScope = Focus.register({
      id: 'view.search',
      root: container,
      leaveFor: { up: 'tabbar' },
      defaultKey: () => this.navKey(),
      resolve: (key) => this.resolveKey(key),
      // The keys went elsewhere: a result waited for no longer comes.
      onRelease: () => this.viewerMoved(),
    });
    this.nav = new SpatialNav(container, undefined, { scope: this.focusScope });
    // Activate the result under the pointer by coordinate hit-test, so it lands
    // here regardless of D-pad focus; the container is marked `data-self-activate`
    // so the global click handler skips this subtree and doesn't double-fire.
    this.container.setAttribute('data-self-activate', '');
    this.container.addEventListener('click', (e: MouseEvent) => this.onPointerRelease(e.clientX, e.clientY));
    this.container.addEventListener('scroll', (e: Event) => this.onVirtualScroll(e), true);
    this.container.addEventListener('nav:hover', () => this.viewerMoved());
    // The wheel scrolls the results pane itself, which no virtual list sees.
    this.container.addEventListener('nav:wheel', () => this.viewerMoved());
    this.engine = new SearchSession({
      expansion: NO_EXPANSION,
      indexChanged: (wasPartial, settled) => {
        if (this.keptForResume) {
          if (!settled) return;
          this.keptForResume = false;
          if (this.query.trim()) {
            void this.startQuery(++this.queryGeneration, true);
            return;
          }
        }
        if (this.query.trim()) this.requery(wasPartial);
        else if (settled) this.render();
      },
      catalogSettled: () => this.applyPendingFocus(),
      catalogRefreshed: () => {
        // Keep current results and focus on screen when they already belong to this query.
        const keep = !this.queryPending && this.queryFrame === null;
        return this.query.trim() ? this.startQuery(++this.queryGeneration, keep) : Promise.resolve();
      },
      // The same query reruns: its results, and the focus on them, stay up until
      // the new ones replace them, so a guide landing never blanks the focused row.
      programmesRefreshed: () => (
        this.query.trim() ? this.startQuery(++this.queryGeneration, true) : Promise.resolve()
      ),
      // The results on screen, their focus, and how many are shown stay until
      // the query reruns on the new list.
      channelsRefreshed: (reindexed) => {
        if (reindexed && this.query.trim()) this.requery(true);
        else this.render();
      },
      reopen: () => this.reopen(),
      released: () => this.clearResults(),
    }, 'search');
  }

  get active(): boolean {
    return this.engine.active;
  }

  get hasQuery(): boolean {
    return !!this.query.trim();
  }

  private onPointerRelease(x: number, y: number): void {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-focusable]');
    if (!el || !this.container.contains(el)) return;
    if (this.focusQuietly) this.cancelPendingFocus();
    this.nav.focus(el, 'pointer');
    this.onSelect();
  }

  private navKey(): string | null {
    const el = this.nav.focused;
    return el && this.container.contains(el) ? el.dataset.key ?? null : null;
  }

  // A channel can show as both a tile and a row: the ring goes on the one
  // the nav holds.
  private resolveKey(key: string): HTMLElement | null {
    const el = this.nav.focused;
    if (el && this.container.contains(el) && el.dataset.key === key) return el;
    return Array.from(this.container.querySelectorAll<HTMLElement>('[data-focusable][data-key]'))
      .find((item) => item.dataset.key === key) ?? null;
  }

  open(_account: PlaylistEntry | null = null, query = ''): Promise<void> {
    // [M6 declutter] Always pass null account so Search indexes local Channels + EPG
    // Programmes only and never loads Xtream VOD/series catalogs.
    try {
      const reuseWorkerIndex = this.engine.prepare(null);
      this.cancelScheduledQuery();
      // A focus handoff waiting for the last query's results is not for this one.
      if (query.trim() !== this.query.trim()) this.cancelPendingFocus();
      this.query = query;
      if (!reuseWorkerIndex) this.clearResults();
      this.render();
      if (reuseWorkerIndex) {
        this.engine.reuse();
        return Promise.resolve();
      }
      return this.engine.start(query);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  // Shown again after leaving for something it does not return from, such as
  // playback: the session opens again over the query and results it kept.
  resume(_account: PlaylistEntry | null = null): Promise<void> {
    let mode = 'kept';
    const query = this.query;
    let session = this.engine.session;
    // Results the session could not reopen over must not stand for it.
    const failed = (error: unknown): void => {
      log.error('Search resume failed', 'event=search.resume.failed', `mode=${mode}`, error);
      // A newer open or query took over since: the failure is not its own.
      if (this.engine.session !== session || this.query !== query) return;
      this.cancelPendingFocus();
      this.keptForResume = false;
      // Nothing this attempt began stays pending or holds the worker; the next
      // showing of Search tries again.
      this.engine.abandon();
      this.clearResults();
      try {
        this.render();
      } catch {
        // The failure above is already reported; nothing more is shown.
      }
    };
    try {
      // Results kept for another query than the one now in the box, as one
      // typed but not run before leaving, are no answer to show for it.
      const shown = this.resultsQuery === this.query.trim()
        && (this.visibleChannels.length > 0 || this.visiblePrograms.length > 0);
      // Results cleared or out of date while away: search again from the start.
      if (!this.query.trim() || !shown || !this.engine.canResumeOver(null)) {
        mode = 'fresh';
        const target = this.leftFocus;
        this.queryPending = !!this.query.trim();
        const opened = this.open(null, this.query);
        session = this.engine.session;
        // A reused index settles nothing that would run the query.
        if (this.query.trim() && !this.engine.pendingIndex) void this.startQuery(++this.queryGeneration);
        if (target) {
          // The remote was on a result: it, or else the first new one, takes the focus.
          this.focusPending = true;
          this.focusWaitingInBox = false;
          this.focusQuietly = true;
          this.quietFocus = target;
          this.quietTimer = window.setTimeout(() => {
            this.quietTimer = null;
            if (this.focusQuietly) this.quietWaitExpired();
          }, CONFIG.SEARCH.RESUME_FOCUS_WAIT_MS);
        }
        return opened.catch(failed);
      }
      const reuse = this.engine.prepare(null);
      this.keptForResume = !reuse;
      // Locks and translations may have changed while away.
      this.render();
      if (!reuse) {
        const started = this.engine.start(this.query);
        session = this.engine.session;
        return started.catch(failed);
      }
      this.engine.reuse();
      // The results kept may answer an older query, or one a lock changed
      // since: the query runs again over them, keeping their place and focus.
      void this.startQuery(++this.queryGeneration, true);
      return Promise.resolve();
    } catch (error) {
      failed(error);
      return Promise.resolve();
    }
  }

  // Opens over the query the box holds (account parameter ignored in M6 declutter).
  reopenOn(_account: PlaylistEntry | null, query: string): Promise<void> {
    const opened = this.open(null, query);
    if (query.trim() && this.active && !this.engine.pendingIndex) void this.startQuery(++this.queryGeneration);
    return opened;
  }

  // Typing reached a Search whose session ended, as a failed resume leaves
  // it: the session opens again, and the query runs once its index is in.
  private reopenForTyping(query: string): void {
    if (this.active || !query.trim()) return;
    this.open(null, query).catch((err: unknown) => log.error(
      'Search open failed',
      'event=xtream.view.open.failed',
      'operation=search_typing',
      err,
    ));
  }

  // The index starts over on the same query, which stays pending.
  private reopen(): Promise<void> {
    this.queryPending = !!this.query.trim();
    return this.open(null, this.query);
  }

  /** The tab bar's search box drives the query; re-render the results for it. */
  async setQuery(query: string): Promise<void> {
    this.reopenForTyping(query);
    this.focusPending = false;
    this.keptForResume = false;
    this.cancelScheduledQuery();
    this.query = query;
    if (!query.trim()) {
      this.clearResults();
      this.render();
      return;
    }
    await this.startQuery(this.queryGeneration);
  }

  scheduleQuery(query: string): void {
    this.reopenForTyping(query);
    this.focusPending = false;
    this.keptForResume = false;
    this.query = query;
    const generation = ++this.queryGeneration;
    if (this.queryFrame !== null) cancelAnimationFrame(this.queryFrame);
    if (!query.trim()) {
      this.queryFrame = null;
      this.clearResults();
      this.render();
      return;
    }
    this.queryFrame = requestAnimationFrame(() => {
      this.queryFrame = null;
      if (generation !== this.queryGeneration) return;
      void this.startQuery(generation);
    });
  }

  refreshPrograms(): Promise<void> {
    return this.engine.refreshPrograms();
  }

  beginChannelLoad(): void {
    this.engine.beginChannelLoad();
  }

  refreshChannels(): Promise<void> {
    return this.engine.refreshChannels();
  }

  refreshLocks(): void {
    if (!this.container.querySelector('.search-view')) return;
    this.render();
  }

  // Locked content was hidden or revealed: drop the rendered results at once,
  // since their indexes point into the old channel list, then search again.
  async refreshConcealment(): Promise<void> {
    this.invalidateCatalog();
    if (!this.active) return;
    await this.reopen();
  }

  invalidateCatalog(): void {
    this.engine.invalidateCatalog();
    this.nav.resetRecovery();
    this.clearResults();
  }

  dismissPrompt(): void {
    this.resumePrompt.hide();
  }

  /** [M6 declutter] AI program translation retired from Search; kept as no-ops for app.ts compatibility. */
  syncTranslation(): void {}

  releaseTranslation(): void {}

  deactivate(): void {
    if (this.active) this.leftFocus = this.focusTarget(this.focusScope.focusKey);
    // A query typed but not yet run has no session to run on.
    if (this.queryFrame !== null) this.cancelScheduledQuery();
    this.engine.deactivate();
    this.keptForResume = false;
    this.releaseTranslation();
    this.cancelPendingFocus();
    this.queryPending = false;
  }

  handleAction(action: Action): void {
    const wasPending = this.focusPending;
    this.focusPending = false;
    // Keys while a resumed Search waits for results with nothing to move to
    // keep waiting for them, rather than send the remote up to the tab bar.
    if (wasPending && this.focusQuietly && !this.firstResult() && !this.resumePrompt.visible
      && (action === 'down' || action === 'left' || action === 'right' || action === 'select')) {
      this.focusPending = true;
      return;
    }
    // Any other key is the viewer's own move: the result waited for no longer comes.
    if (wasPending && this.focusQuietly) this.cancelPendingFocus();
    if (this.resumePrompt.visible) {
      this.resumePrompt.handleAction(action);
      return;
    }
    if (isFocusMove(action) && this.nav.showConcealed()) return;
    if (this.moveVirtualFocus(action)) return;
    switch (action) {
      case 'up':
        if (!this.nav.move('up')) this.handlers.onRevealTabBar();
        return;
      case 'down':
        if (!this.nav.move('down') && !this.firstResult()
          && (this.queryPending || this.engine.pendingIndex || this.engine.catalogLoading || this.engine.channelsArriving())) {
          if (wasPending && (this.focusWaitingInBox || this.focusQuietly)) this.focusPending = true;
          else this.focusFirstResult();
        }
        return;
      case 'left':
      case 'right':
        this.nav.move(action);
        return;
      case 'select':
        this.onSelect();
        return;
      case 'back':
        this.handlers.onBack();
        return;
      default:
        return;
    }
  }

  private requery(wasPartial: boolean): void {
    const generation = ++this.queryGeneration;
    if (!wasPartial) {
      void this.startQuery(generation);
      return;
    }
    // Keep the partial results on screen, and their focus, until the fuller set replaces them.
    this.engine.beginCompletion(generation);
    void this.startQuery(generation, true).then(() => {
      this.engine.endCompletion(generation);
      if (generation !== this.queryGeneration) return;
      this.applyPendingFocus();
    });
  }

  private onSelect(): void {
    const el = this.nav.focused;
    // A result a re-render removed opens nothing; the next arrow recovers focus.
    if (!el || !this.container.contains(el)) return;
    if (el.classList.contains('search-input')) {
      const input = el as HTMLInputElement;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      return;
    }
    // Only a query that opened something is worth remembering, not every keystroke.
    const query = this.query;
    if (el.dataset.channelIndex !== undefined) {
      const index = parseInt(el.dataset.channelIndex, 10);
      const channel = PlaylistService.channels[index];
      if (channel) rememberQuery(query, liveParentalRequest(channel));
      this.handlers.onPlayChannel(index);
    } else if (el.dataset.programIndex !== undefined) {
      void this.activateProgram(parseInt(el.dataset.programIndex, 10), query);
    }
  }

  private firstResult(): HTMLElement | null {
    return this.container.querySelector<HTMLElement>('.search-results [data-focusable]');
  }

  /** Move focus into the first result (called when the tab bar's search box
   *  hands off with Enter / Down). */
  focusFirstResult(): void {
    this.focusPending = true;
    this.focusWaitingInBox = false;
    this.focusQuietly = false;
    this.quietFocus = null;
    if (this.queryFrame !== null || (this.queryFailed && !this.queryPending
      && !this.engine.recoveryRetryPending(this.engine.session))) {
      this.cancelScheduledQuery();
      void this.startQuery(this.queryGeneration);
    }
    this.applyPendingFocus();
  }

  private waitInSearchBox(): void {
    if (!this.focusWaitingInBox) {
      this.focusWaitingInBox = true;
      this.handlers.onRevealTabBar();
    }
  }

  // Waits out superseded queries and a catalog still loading: only a render of
  // the latest query with something to focus completes the handoff.
  private applyPendingFocus(): void {
    if (!this.focusPending || !this.active) return;
    // The viewer moved on from Search while it waited quietly.
    if (this.focusQuietly && Focus.owner() !== this.focusScope) {
      this.cancelPendingFocus();
      return;
    }
    if (this.queryPending) {
      // Wait in the search box, not on a blank screen, while the query runs.
      if (!this.focusQuietly) this.waitInSearchBox();
      return;
    }
    const first = this.firstResult();
    if (!first && (this.engine.catalogLoading || this.engine.pendingIndex || this.engine.channelsArriving())) {
      // Wait in the search box, not on a blank screen, for the catalog or channels.
      if (!this.focusQuietly) this.waitInSearchBox();
      return;
    }
    const waited = this.focusWaitingInBox;
    const target = this.focusQuietly ? this.quietFocus : null;
    let kept: HTMLElement | null = null;
    if (target && first) {
      const key = this.currentKey(target);
      kept = key ? this.revealFocusedKey(key) : null;
      // Its source still indexes, or the answer with it is on its way.
      if (!kept && this.targetPending(target.key)) return;
    }
    this.cancelPendingFocus();
    // Nothing matched: keep the remote in the search box, not on a blank screen.
    if (!first) {
      if (!waited) this.handlers.onRevealTabBar();
      return;
    }
    if (waited) {
      // The remote moved on from the box meanwhile: don't pull it back.
      if (!document.activeElement?.classList.contains('tab-bar-search-input')) return;
      this.handlers.onReleaseTabBar();
    }
    this.nav.focus(kept ?? first);
  }

  private cancelPendingFocus(): void {
    this.focusPending = false;
    this.focusWaitingInBox = false;
    this.focusQuietly = false;
    this.quietFocus = null;
    if (this.quietTimer !== null) window.clearTimeout(this.quietTimer);
    this.quietTimer = null;
  }

  // The pointer, a scroll, or the keys left the wait: what they reached stays.
  private viewerMoved(): void {
    if (this.focusQuietly) this.cancelPendingFocus();
  }

  // Waited long enough: the first result takes the focus Search still owns,
  // or, with none, the keys go up to the bar as from an empty search.
  private quietWaitExpired(): void {
    const first = this.firstResult();
    const owns = this.active && Focus.owner() === this.focusScope;
    this.cancelPendingFocus();
    if (!owns) return;
    if (first) this.nav.focus(first);
    else this.handlers.onRevealTabBar();
  }

  // What the result rendered for `key` is, read from what it showed, so a
  // list that changes position under it cannot change the answer.
  private focusTarget(key: string | null): FocusTarget | null {
    if (!key) return null;
    return { key, id: this.resolveKey(key)?.getAttribute('data-focus-id') ?? null };
  }

  // The key the target has among the results shown; null when it is gone or
  // more than one result now claims it.
  private currentKey(target: FocusTarget): string | null {
    const id = target.id;
    if (!id) return null;
    const one = <T>(matches: T[]): T | null => (matches.length === 1 ? matches[0] : null);
    if (id.startsWith('ch|')) {
      const channel = one(this.visibleChannels.filter(ch => channelFocusId(ch) === id));
      return channel ? `ch:${String(PlaylistService.indexOf(channel))}` : null;
    }
    if (id.startsWith('p|')) {
      const result = one(this.visiblePrograms.filter(r => programFocusId(r) === id));
      return result ? `p:${String(result.channelIndex)}:${String(result.programme.start.getTime())}` : null;
    }
    return null;
  }

  // Results of the target's kind may still arrive.
  private targetPending(key: string): boolean {
    const engine = this.engine;
    if (engine.completingPartial !== null) return true;
    if (key.startsWith('p:')) return !!engine.pendingIndex?.programmes;
    return !!engine.pendingIndex?.channels || engine.channelsArriving();
  }

  private virtualRail<T>(
    title: string,
    key: string,
    items: T[],
    virtualizer: VirtualList,
    renderItem: (item: T) => ReturnType<typeof html>,
  ): ReturnType<typeof html> {
    const viewport = this.container.querySelector<HTMLElement>(
      `[data-search-virtual="${key}"]`,
    )?.clientWidth || SEARCH_RAIL_VIEWPORT;
    const range = virtualizer.getRange(items.length, viewport);
    this.railWindows.set(key, this.railWindow(items.length, range));
    // Left and Right stop at a section's ends; only Up and Down leave it.
    return html`
      <div class="catalog-rail" data-nav-container data-nav-leave-left="" data-nav-leave-right="">
        <h2 class="catalog-rail-title">${title}</h2>
        <div class="catalog-rail-track search-virtual-rail ${
               key === 'channels-rail' ? 'search-channel-rail' : ''
             }"
             data-edge-scroll data-search-virtual="${key}" data-search-axis="horizontal">
          <div class="search-virtual-rail-spacer"
               style="width:${virtualizer.getTotalSize(items.length)}px">
            ${items.slice(range.start, range.end).map((item, offset) => {
              const index = range.start + offset;
              return html`
                <div class="search-virtual-rail-cell"
                     data-key="${key}:${index}"
                     data-search-section="${key}" data-search-index="${index}"
                     style="left:${virtualizer.getItemOffset(index)}px">
                  ${renderItem(item)}
                </div>
              `;
            })}
          </div>
        </div>
      </div>
    `;
  }

  private virtualList<T>(
    title: string,
    key: string,
    items: T[],
    virtualizer: VirtualList,
    renderItem: (item: T, index: number) => ReturnType<typeof html>,
  ): ReturnType<typeof html> {
    const viewport = this.container.querySelector<HTMLElement>(
      `[data-search-virtual="${key}"]`,
    )?.clientHeight || SEARCH_LIST_VIEWPORT;
    const range = virtualizer.getRange(items.length, viewport);
    return html`
      <div class="search-virtual-section ${key === 'programmes' ? 'search-programs' : ''}" data-nav-container data-nav-leave-left="" data-nav-leave-right="">
        <h2 class="catalog-rail-title">${title}</h2>
        <div class="search-virtual-scroll"
             data-search-virtual="${key}" data-search-axis="vertical">
          <div class="search-virtual-list-spacer"
               style="height:${virtualizer.getTotalSize(items.length)}px">
            ${items.slice(range.start, range.end).map((item, offset) => {
              const index = range.start + offset;
              return html`
                <div class="search-virtual-list-cell"
                     data-key="${key}:${index}"
                     data-search-section="${key}" data-search-index="${index}"
                     style="top:${virtualizer.getItemOffset(index)}px">
                  ${renderItem(item, index)}
                </div>
              `;
            })}
          </div>
        </div>
      </div>
    `;
  }

  private channelTile(ch: Channel): ReturnType<typeof html> {
    const idx = PlaylistService.indexOf(ch);
    const epgId = EpgService.loaded ? EpgService.findChannelId(ch, true) : null;
    const nowPlaying = epgId ? EpgService.getNowPlaying(epgId) : null;
    const progressPct = nowPlaying ? Math.round(getProgress(nowPlaying.start, nowPlaying.stop) * 100) : 0;
    const nowTitle = nowPlaying ? programTitle(programView(liveSource(ch), nowPlaying)) : '';
    return html`
      <div class="catalog-tile search-channel-tile" data-focusable data-key="ch:${String(idx)}"
           data-focus-id="${channelFocusId(ch)}"
           data-channel-index="${String(idx)}">
        <div class="catalog-poster-wrap">${this.posters.cell(ch.name, ch.logo, 'logo')}${
          raw(channelLockBadge(ch))}</div>
        <div class="catalog-tile-name">${ch.name}</div>
        ${nowPlaying ? html`
          <div class="search-channel-now">${nowTitle}</div>
          <div class="search-channel-progress">
            <div class="search-channel-progress-fill" style="width:${String(progressPct)}%"></div>
          </div>
        ` : ''}
      </div>
    `;
  }

  private startQuery(generation: number, preserveOffsets = false): Promise<void> {
    return this.runWorkerQuery(generation, preserveOffsets).catch(error => {
      log.error(
        'Search result update failed',
        'event=search.results.update.failed',
        error,
      );
    });
  }

  private async runWorkerQuery(generation: number, preserveOffsets: boolean): Promise<void> {
    // A closed session has no worker to ask; reopening it runs the query.
    if (!this.active) return;
    const repost = this.engine.pendingRepost();
    if (repost) {
      // A new query must not leave the last one's results up to be picked.
      if (!preserveOffsets && this.query.trim()) {
        this.queryPending = true;
        this.render();
      }
      await repost;
      if (generation !== this.queryGeneration || !this.active) return;
    }
    const query = this.query;
    const engine = this.engine;
    const sessionId = engine.session;
    if (!query.trim()) return;
    // The repost's final query restores programs. Don't remove a focused row in the meantime.
    const keepProgram = (): boolean => preserveOffsets && engine.repostingChannels
      && Focus.owner() === this.focusScope && !!this.navKey()?.startsWith('p:');
    if (keepProgram()) return;
    const partial = engine.partialIndex();
    // Kept results stand until the whole index is back, as the hint would.
    if (engine.pendingIndex && (!partial || this.keptForResume)) {
      // The ready index runs this query; until then the hint stands in.
      engine.hintShown();
      this.render();
      this.applyPendingFocus();
      return;
    }
    if (!preserveOffsets) {
      this.queryPending = true;
      this.render();
    }
    let response: SearchQueryResponse | null = null;
    let recoveryAttempted = false;
    // Don't repeatedly rebuild a failed index as the viewer types.
    let retryPending = false;
    const lists = engine.indexedLists();
    const channels = PlaylistService.channels;
    try {
      if (engine.workerLost && !partial) {
        if (engine.repostingChannels) return;
        recoveryAttempted = true;
        retryPending = engine.recoveryRetryPending(sessionId);
        if (!retryPending) response = await engine.recoverWorkerQuery(sessionId, query, 'lost');
      } else {
        const { pending, worker } = engine.queryWorker(sessionId, query);
        response = await pending;
        engine.keepDelivered(response, worker);
      }
    } catch (error) {
      if (generation !== this.queryGeneration || sessionId !== engine.session || !this.active) return;
      if (engine.repostingChannels) {
        log.warn('Search worker query failed during channel refresh; retrying after refresh', error);
        return;
      }
      recoveryAttempted = true;
      retryPending = engine.recoveryRetryPending(sessionId);
      if (!retryPending) {
        log.error(
          'Search worker query failed; rebuilding its index',
          'event=search.worker.query.failed',
          'scope=unified',
          `session=${String(sessionId)}`,
          error,
        );
        response = await engine.recoverWorkerQuery(sessionId, query, 'query_failed');
      }
    }
    if (sessionId !== engine.session || !this.active) return;
    if (generation !== this.queryGeneration) {
      // A newly indexed source can overtake the channel reply. Only the
      // channel indices still refer to the same list while the fuller query runs.
      if (partial && response && this.queryPending && query === this.query
        && engine.completingPartial === this.queryGeneration && !engine.repostingChannels
        && channels === PlaylistService.channels) {
        const hits = engine.channelResults(response);
        if (hits.length) {
          this.showResults({ channels: hits, programs: [], movies: [], series: [] });
          this.queryPending = false;
          this.resetVirtualOffsets();
          this.render();
          this.applyPendingFocus();
        }
      }
      return;
    }
    // The refresh reruns the latest query; only that query should rebuild a lost worker.
    if (keepProgram() || (!response && engine.repostingChannels)) return;
    if (!response && !recoveryAttempted) {
      retryPending = engine.recoveryRetryPending(sessionId);
    }
    if (!response && !recoveryAttempted && !retryPending) {
      log.warn(
        'Search worker lost its index; rebuilding it',
        'event=search.worker.index.missing',
        'scope=unified',
        `session=${String(sessionId)}`,
      );
      response = await engine.recoverWorkerQuery(sessionId, query, 'missing');
      if (generation !== this.queryGeneration || sessionId !== engine.session || !this.active) {
        return;
      }
    }
    if (response && engine.listsMoved(lists)) {
      // The lists changed under the reply, so its indices may not map onto them.
      return this.runWorkerQuery(generation, preserveOffsets);
    }
    if (response) {
      this.showResults(engine.workerResults(response));
    } else {
      // A failed refresh can keep the same query's results, never another query's.
      if (this.resultsQuery !== query.trim()
        || !engine.indexedLists().every(list => this.resultSources?.has(list))
        || (this.visiblePrograms.length && this.resultGuideRevision !== EpgService.guideRevision)) {
        this.clearResults();
      }
      this.queryFailed = !this.visibleChannels.length && !this.visiblePrograms.length;
    }
    this.queryPending = false;
    if (generation === this.queryGeneration) this.engine.clearCompletion();
    if (!preserveOffsets) this.resetVirtualOffsets();
    this.renderKeepingFocus(preserveOffsets);
    this.applyPendingFocus();
  }

  private renderKeepingFocus(preserveOffsets: boolean): void {
    const focused = preserveOffsets
      && Focus.owner() === this.focusScope
      && this.nav.focused
      && this.container.contains(this.nav.focused)
      ? this.nav.focused
      : null;
    const focusedKey = focused?.dataset.key ?? null;
    const activeRing = InputMode.current === 'keys' && !this.focusScope.concealed;
    this.render();
    if (focused && (!this.nav.focused || !this.container.contains(this.nav.focused))) {
      if (activeRing) {
        const replacement = (focusedKey ? this.revealFocusedKey(focusedKey) : null) ?? this.firstResult();
        if (replacement) this.nav.focus(replacement);
        else this.handlers.onRevealTabBar();
      } else {
        const replacement = (focusedKey ? this.resolveKey(focusedKey) : null) ?? this.firstResult();
        this.nav.focused = replacement;
        this.focusScope.track(replacement?.dataset.key ?? null);
      }
    }
  }

  private revealFocusedKey(key: string): HTMLElement | null {
    const found = this.resolveKey(key);
    if (found) return found;
    let section: 'channels-rail' | 'programmes' | null = null;
    let index = -1;
    if (key.startsWith('ch:')) {
      const chIdx = parseInt(key.slice(3), 10);
      section = 'channels-rail';
      index = this.visibleChannels.findIndex(ch => PlaylistService.indexOf(ch) === chIdx);
    } else if (key.startsWith('p:')) {
      const parts = key.slice(2).split(':');
      const chIdx = parseInt(parts[0], 10);
      const startMs = parseInt(parts[1], 10);
      section = 'programmes';
      index = this.visiblePrograms.findIndex(
        r => r.channelIndex === chIdx && r.programme.start.getTime() === startMs,
      );
    }
    if (!section || index < 0) return null;
    const horizontal = section !== 'programmes';
    const scroll = this.container.querySelector<HTMLElement>(`[data-search-virtual="${section}"]`);
    this.virtualizers()[section].ensureVisible(
      index,
      horizontal
        ? this.railContentWidth(scroll)
        : scroll?.clientHeight || SEARCH_LIST_VIEWPORT,
    );
    this.render();
    return this.resolveKey(key);
  }


  private showResults(results: ResultLists): void {
    this.queryFailed = false;
    this.resultsQuery = this.query.trim();
    this.resultSources = new WeakSet(this.engine.indexedLists());
    this.resultGuideRevision = EpgService.guideRevision;
    this.visibleChannels = results.channels;
    this.visiblePrograms = results.programs;
  }

  private clearResults(): void {
    this.resultsQuery = null;
    this.resultSources = null;
    this.keptForResume = false;
    this.queryFailed = false;
    this.visibleChannels = [];
    this.visiblePrograms = [];
    this.queryPending = false;
    this.resetVirtualOffsets();
  }

  private programRow(result: ProgramResult, index: number): ReturnType<typeof html> {
    const { channel, programme } = result;
    const now = Date.now();
    const state = programme.stop.getTime() <= now ? 'past' : programme.start.getTime() > now ? 'future' : 'live';
    const day = formatDayLabel(programme.start);
    // [M6 declutter] Xtream archive lookup removed from Search; keep Live-DVR
    // replay + reminders + live tune.
    const action = state === 'live'
      ? t('search.liveNow')
      : state === 'future'
        ? (ReminderService.has(channelKey(channel), programme.start.getTime()) ? t('search.reminderSet') : t('search.setReminder'))
        : LiveDvrRegistry.covers(channel, programme.start.getTime(), now)
          ? t('epg.watchFromStart')
          : t('search.openChannel');
    return html`
      <div class="search-program-row state-${state}" data-focusable
           data-key="p:${String(result.channelIndex)}:${String(programme.start.getTime())}"
           data-focus-id="${programFocusId(result)}" data-program-index="${String(index)}">
        <div class="search-program-time">${day.weekday} ${day.date}<br>${formatTime(programme.start)}</div>
        <div class="search-program-body">
          <div class="search-program-title">${programTitle(programView(liveSource(channel), programme))}</div>
          <div class="search-program-channel">${channel.name}${programGenreText(programme)}</div>
        </div>
        <div class="search-program-action">${action}</div>
      </div>
    `;
  }

  private async activateProgram(index: number, query: string): Promise<void> {
    const result = this.visiblePrograms[index];
    if (!result) return;
    const { channel, programme } = result;
    const now = Date.now();
    if (programme.start.getTime() > now) {
      const key = channelKey(channel);
      const startMs = programme.start.getTime();
      if (ReminderService.has(key, startMs)) {
        ReminderService.remove(key, startMs);
        showToast(t('epg.reminderRemoved'));
      } else {
        ReminderService.add({
          channelKey: key,
          channelName: channel.name,
          playlistIds: channel.playlistIds.slice(),
          epgSourceUrl: EpgService.getSourceUrl(channel) ?? undefined,
          title: programme.title,
          startMs,
          stopMs: programme.stop.getTime(),
        });
        showToast(t('epg.reminderSet'));
      }
      this.render();
      return;
    }

    this.playProgram(result, query);
  }

  private playProgram(result: ProgramResult, query: string): void {
    const { channel, channelIndex, programme } = result;
    rememberQuery(query, liveParentalRequest(channel));
    const now = Date.now();
    const startMs = programme.start.getTime();
    if (programme.stop.getTime() <= now && this.handlers.onPlayLiveDvr) {
      if (LiveDvrRegistry.covers(channel, startMs, now)) {
        this.handlers.onPlayLiveDvr(channelIndex, startMs, false);
        return;
      }
      if (!LiveDvrRegistry.isKnownNonDvr(channel)
          && (now - startMs) <= CONFIG.PLAYER.DVR_OPTIMISTIC_MAX_AGE_SECS * 1000) {
        this.handlers.onPlayLiveDvr(channelIndex, startMs, true);
        return;
      }
    }
    this.handlers.onPlayChannel(channelIndex, undefined);
  }

  // The program rows on screen translate once the results stop changing; a
  // pending query shows none, so typing sends nothing.
  private showTranslations(): void {
    // [M6 declutter] AI program translation retired from Search.
  }

  private render(): void {
    this.syncProgramStride();
    const q = this.query.trim();
    const hasResults = this.visibleChannels.length > 0 || this.visiblePrograms.length > 0;
    const programSection = this.visiblePrograms.length
      ? this.virtualList(
          t('search.programs'),
          'programmes',
          this.visiblePrograms,
          this.programVirtualizer,
          (result, index) => this.programRow(result, index),
        )
      : '';

    // [M6 declutter] Local Channels rail + EPG Programmes list only; Movies/Series
    // rails, AI search bar, and AI query expansion hints were removed.
    const partial = this.engine.partialIndex();
    const moreComing = partial || this.engine.channelsArriving();
    const sectionsShown = (): Array<ReturnType<typeof html>> => {
      const out: Array<ReturnType<typeof html>> = [];
      if (this.visibleChannels.length) {
        out.push(this.virtualRail(
          t('common.channels'),
          'channels-rail',
          this.visibleChannels,
          this.channelRailVirtualizer,
          (ch) => this.channelTile(ch),
        ));
      }
      if (programSection) out.push(programSection);
      return out;
    };
    const resultsBody = !q
      ? html``
      : this.engine.pendingIndex && !this.keptForResume && (!partial || (!hasResults && !this.queryPending))
        ? html`<p class="catalog-hint search-empty">${t('search.preparing')}</p>`
      : this.queryPending
        ? html``
        : !hasResults && this.queryFailed
        ? html`<p class="catalog-hint search-empty">${t('search.failed')}</p>`
        : !hasResults && this.engine.channelsArriving()
        ? html`<p class="catalog-hint search-loading-more">${t('common.loading')}</p>`
        : !hasResults
        ? html`<p class="catalog-hint search-empty">${t('search.empty')}</p>`
        : html`${sectionsShown()}`;

    // The query box lives in the tab bar; this view renders results only.
    morph(this.container, html`
      <div class="search-view" data-nav-container data-search-query="${q}"
           data-search-pending="${this.queryPending ? 'true' : 'false'}"
           data-search-partial="${moreComing ? 'true' : 'false'}">
        <div class="search-results">${resultsBody}${moreComing && q && hasResults && !this.queryPending
          ? html`<p class="catalog-hint search-loading-more">${t('common.loading')}</p>`
          : ''}</div>
      </div>
    `);
    this.restoreVirtualOffsets();
    this.showTranslations();
  }

  private createVirtualizer(
    itemSize: number,
    overscan: number,
    viewport: number,
  ): VirtualList {
    return new VirtualList({
      itemSize,
      overscan,
      fallbackViewportSize: viewport,
    });
  }

  // Program rows grow with the text size, so their stride follows it. Reading
  // the computed style is costly; redo it only when the text size changes.
  private syncProgramStride(): void {
    const textSize = document.documentElement.dataset.textSize ?? '';
    if (textSize === this.programTextSize) return;
    this.programTextSize = textSize;
    const stride = programRowStride(fontScale());
    if (stride === this.programStride) return;
    const offset = this.programVirtualizer.scrollOffset * stride / this.programStride;
    this.programVirtualizer = this.createVirtualizer(stride, SEARCH_ROW_OVERSCAN, SEARCH_LIST_VIEWPORT);
    this.programVirtualizer.setScrollOffset(offset);
    this.programStride = stride;
  }

  private virtualizers(): Record<string, VirtualList> {
    this.syncProgramStride();
    return {
      programmes: this.programVirtualizer,
      'channels-rail': this.channelRailVirtualizer,
    };
  }

  private resetVirtualOffsets(): void {
    const virtualizers = this.virtualizers();
    Object.keys(virtualizers).forEach(key => virtualizers[key].setScrollOffset(0));
    this.container.querySelectorAll<HTMLElement>('[data-search-virtual]').forEach((el) => {
      const axis = el.dataset.searchAxis === 'horizontal' ? 'horizontal' : 'vertical';
      this.scrollGuard.syncOffset(el, axis, 0);
    });
  }

  private restoreVirtualOffsets(): void {
    const virtualizers = this.virtualizers();
    Object.keys(virtualizers).forEach((key) => {
      const el = this.container.querySelector<HTMLElement>(`[data-search-virtual="${key}"]`);
      if (!el) return;
      const offset = virtualizers[key].scrollOffset;
      const axis = el.dataset.searchAxis === 'horizontal' ? 'horizontal' : 'vertical';
      this.scrollGuard.syncOffset(el, axis, offset);
    });
  }

  private onVirtualScroll(event: Event): void {
    const target = event.target as HTMLElement;
    const key = target.dataset.searchVirtual;
    if (!key) return;
    const virtualizer = this.virtualizers()[key];
    if (!virtualizer) return;
    const axis: VirtualScrollAxis = target.dataset.searchAxis === 'horizontal'
      ? 'horizontal'
      : 'vertical';
    const offset = this.scrollGuard.readUserOffset(target, axis);
    if (offset === null) return;
    this.viewerMoved();
    virtualizer.setScrollOffset(offset);
    if (this.scrollFrame !== null) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      const latest = this.scrollGuard.readUserOffset(target, axis);
      if (latest !== null) virtualizer.setScrollOffset(latest);
      if (axis === 'horizontal' && this.railWindows.get(key) === this.railWindow(
        this.resultCount(key),
        virtualizer.getRange(this.resultCount(key), target.clientWidth || SEARCH_RAIL_VIEWPORT),
      )) return;
      this.render();
    });
  }

  private railWindow(count: number, range: { start: number; end: number }): string {
    return `${String(count)}:${String(range.start)}:${String(range.end)}`;
  }

  private moveVirtualFocus(action: Action): boolean {
    const focused = this.nav.focused;
    // Focus a re-render removed recovers through the nav first.
    if (!focused || !this.container.contains(focused)) return false;
    const cell = focused.closest<HTMLElement>('[data-search-section]');
    const key = cell?.dataset.searchSection;
    const rawIndex = cell?.dataset.searchIndex;
    if (!key || rawIndex === undefined) return false;
    const horizontal = key === 'channels-rail';
    if ((horizontal && action !== 'left' && action !== 'right')
        || (!horizontal && action !== 'up' && action !== 'down')) return false;
    const next = parseInt(rawIndex, 10) + (action === 'left' || action === 'up' ? -1 : 1);
    if (next < 0 || next >= this.resultCount(key)) return false;
    const scroll = this.container.querySelector<HTMLElement>(`[data-search-virtual="${key}"]`);
    const virtualizer = this.virtualizers()[key];
    virtualizer.ensureVisible(
      next,
      horizontal
        ? this.railContentWidth(scroll)
        : scroll?.clientHeight || SEARCH_LIST_VIEWPORT,
    );
    this.render();
    this.nav.focus(
      this.container.querySelector<HTMLElement>(
        `[data-search-section="${key}"][data-search-index="${next}"] [data-focusable]`,
      ),
    );
    return true;
  }

  // Item offsets start after the rail's padding, so a tile kept in view
  // rests on the left keyline and clears the right edge's ring gutter.
  private railContentWidth(rail: HTMLElement | null): number {
    if (!rail?.clientWidth) return SEARCH_RAIL_VIEWPORT;
    const style = getComputedStyle(rail);
    return rail.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  }

  private resultCount(key: string): number {
    if (key === 'channels-rail') return this.visibleChannels.length;
    return this.visiblePrograms.length;
  }

  private cancelScheduledQuery(): void {
    this.queryGeneration++;
    if (this.queryFrame !== null) cancelAnimationFrame(this.queryFrame);
    this.queryFrame = null;
  }
}

// What each result is, apart from where it sits in a list: a channel by its
// exact stream, so a copy on another account or with another token differs.
function channelFocusId(channel: Channel): string {
  return `ch|${channelExactStreamKey(channel)}`;
}

function programFocusId(result: ProgramResult): string {
  return `p|${channelExactStreamKey(result.channel)}|${String(result.programme.start.getTime())}`;
}

// A query that led to PIN-guarded content stays out of recent searches, which
// anyone can see once the session is locked again (or the PIN was canceled).
function rememberQuery(query: string, request: Parameters<typeof ParentalControlService.protects>[0]): void {
  if (!ParentalControlService.protects(request)) StorageService.addSearchHistory(query);
}
