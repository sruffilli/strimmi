// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import type { Action } from '../types';
import { TabBar, SEARCH_INPUT_MAX_WIDTH, sectionForView } from './tab-bar';
import { formatTime } from '../utils/time';
import { Focus, Tier } from '../navigation/focus-scope';
import { scopeId } from '../test/scope-id';

type Handlers = ConstructorParameters<typeof TabBar>[0];

let onSwitch: Mock<Handlers['onSwitch']>;
let onEnter: Mock<Handlers['onEnter']>;
let onSearchQuery: Mock<Handlers['onSearchQuery']>;
let onSearchLeave: Mock<Handlers['onSearchLeave']>;
let onSearchClose: Mock<Handlers['onSearchClose']>;
let onLockNow: Mock<Handlers['onLockNow']>;
let onUnlock: Mock<Handlers['onUnlock']>;
let bar: TabBar;

beforeEach(() => {
  document.body.innerHTML = '';
  document.body.className = '';
  onSwitch = vi.fn<Handlers['onSwitch']>();
  onEnter = vi.fn<Handlers['onEnter']>();
  onSearchQuery = vi.fn<Handlers['onSearchQuery']>();
  onSearchLeave = vi.fn<Handlers['onSearchLeave']>(() => true);
  onSearchClose = vi.fn<Handlers['onSearchClose']>();
  onLockNow = vi.fn<Handlers['onLockNow']>();
  onUnlock = vi.fn<Handlers['onUnlock']>();
  bar = new TabBar({
    onSwitch, onEnter, onSearchQuery, onSearchLeave, onSearchClose,
    onLockNow, onUnlock,
  });
  bar.setSections(true); // Xtream by default
  bar.setShown(true);
});

// Close any menu a test left open, so the document listeners each bar's
// switcher leaves behind stay inert in later tests.
afterEach(() => { bar.setShown(false); Focus.uninstall(); });

// Keys reach whichever scope owns them, as App routes them.
const press = (action: Action) => Focus.owner()?.handle(action) ?? false;
const items = () => Array.from(document.querySelectorAll('.tab-bar-item')).map((b) => b.textContent || b.getAttribute('aria-label'));
const focusedLabel = () => {
  Focus.flush();
  return document.querySelector('.tab-bar-item.focused')?.textContent ?? null;
};

describe('TabBar', () => {
  it('renders only Guide/Settings/Search without Live, wordmark, Movies, Series, or account avatar', () => {
    expect(bar.shown).toBe(true);
    expect(document.querySelector('.tab-bar-title')).toBeNull();
    expect(items()).toEqual(['Guide', 'Settings', 'Search']);
    expect(document.querySelector('.tab-bar-account')).toBeNull();
    expect(focusedLabel()).toBe(null); // shown but not focused → no ring
    expect(document.body.classList.contains('tabbar-docked')).toBe(true);
  });

  it('maps the channel editor view to settings and Guide to epg', () => {
    expect(sectionForView('epg')).toBe('epg');
    expect(sectionForView('channels')).toBe('settings');
    expect(sectionForView('settings')).toBe('settings');
    expect(sectionForView('player')).toBeNull();
  });

  it('renders an aria-hidden HH:MM clock that updates on the minute boundary and clears when hidden', () => {
    bar.setShown(false);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 5, 12, 22, 18, 30));
      bar.setShown(true);
      const clock = document.querySelector<HTMLElement>('.tab-bar-clock');
      expect(clock?.getAttribute('aria-hidden')).toBe('true');
      expect(clock?.textContent).toBe(formatTime(new Date(2026, 5, 12, 22, 18, 30)));

      vi.advanceTimersByTime(30_000);
      expect(clock?.textContent).toBe(formatTime(new Date(2026, 5, 12, 22, 19, 0)));

      bar.setShown(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores setSections(true) and setAccounts(...) (M6 declutter no-ops)', () => {
    bar.setSections(true);
    bar.setAccounts([
      { id: 'a1', name: 'Alpha', url: 'http://host/a', source: 'xtream', xtream: { username: 'u', password: 'p' } },
    ], 'a1');
    expect(items()).toEqual(['Guide', 'Settings', 'Search']);
    expect(document.querySelector('.account-avatar')).toBeNull();
    expect(bar.accountMenuOpen).toBe(false);
  });

  it('focus() puts the ring on the active tab', () => {
    bar.focus();
    expect(bar.focused).toBe(true);
    expect(focusedLabel()).toBe('Guide');
  });

  it('blur() gives up focus so later input is no longer captured', () => {
    bar.focus();
    expect(bar.focused).toBe(true);
    bar.blur();
    expect(bar.focused).toBe(false);
    // A subsequent action is inert (handleAction returns early when not focused).
    press('select');
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('right/left switch the active section live across Guide and Settings', () => {
    bar.focus();
    press('right');
    expect(focusedLabel()).toBe('Settings');
    expect(bar.focused).toBe(true);
    expect(onSwitch).toHaveBeenLastCalledWith('settings');
    press('left');
    expect(focusedLabel()).toBe('Guide');
    expect(onSwitch).toHaveBeenLastCalledWith('epg');
    expect(bar.focused).toBe(true);
  });

  it('down/select enters the active section and drops focus', () => {
    bar.focus();
    press('right');   // → settings (live switch)
    press('select');
    expect(onEnter).toHaveBeenCalledWith('settings', 'key', true);
    expect(bar.focused).toBe(false);
    expect(focusedLabel()).toBe(null);
  });

  it('back drops focus back into the content it came from', () => {
    bar.focus();
    press('back');
    expect(onEnter).toHaveBeenCalledWith('epg', 'key');
    expect(bar.focused).toBe(false);
  });

  it('Down enters the shown section by key, whether or not the bar switched away and back', () => {
    bar.focus();
    press('down');
    expect(onEnter).toHaveBeenLastCalledWith('epg', 'key');

    bar.focus();
    press('right');
    press('left');
    press('down');
    expect(onEnter).toHaveBeenLastCalledWith('epg', 'key');
  });

  it('up is a no-op on the bar (topmost)', () => {
    bar.focus();
    press('up');
    expect(bar.focused).toBe(true);
    expect(focusedLabel()).toBe('Guide');
    expect(onEnter).not.toHaveBeenCalled();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('ignores key input while not focused', () => {
    press('right');
    press('select');
    expect(onSwitch).not.toHaveBeenCalled();
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('setShown(false) hides the bar, clears focus, and undocks', () => {
    bar.focus();
    bar.setShown(false);
    expect(bar.shown).toBe(false);
    expect(bar.focused).toBe(false);
    expect(document.body.classList.contains('tabbar-docked')).toBe(false);
    expect(document.querySelector('.tab-bar')?.classList.contains('tab-bar--hidden')).toBe(true);
  });

  it('enters a tab on a pointer click by coordinate hit-test', () => {
    bar.init();
    const settingsBtn = document.querySelectorAll('.tab-bar-item')[1] as HTMLElement;
    settingsBtn.getBoundingClientRect = () =>
      ({ left: 200, top: 0, width: 100, height: 40, right: 300, bottom: 40, x: 200, y: 0, toJSON() {} }) as DOMRect;
    const origFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => settingsBtn;
    document.dispatchEvent(new MouseEvent('click', { clientX: 250, clientY: 20, bubbles: true }));
    document.elementFromPoint = origFromPoint;
    expect(onEnter).toHaveBeenCalledWith('settings', 'pointer');
    expect(bar.focused).toBe(false);
  });

  it('takes the keys when a content scope leaves upward, and only while shown', () => {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const content = Focus.register({ id: scopeId('view.test'), root: view, leaveFor: { up: 'tabbar' } });
    Focus.setBase(() => content);
    bar.setActive('settings');

    expect(content.leave('up')).toBe(true);
    expect(bar.focused).toBe(true);
    expect(Focus.owner()?.id).toBe('tabbar');
    expect(focusedLabel()).toBe('Settings');

    press('back');
    expect(Focus.owner()).toBe(content);
    bar.setShown(false);
    expect(content.leave('up')).toBe(false);
    expect(bar.focused).toBe(false);
  });

  describe('pointer hover on content', () => {
    const hover = (el: Element) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    let row: HTMLElement;
    let contentHover: Mock<(e: Event) => void>;
    beforeEach(() => {
      bar.init();
      const view = document.createElement('div');
      row = document.createElement('div');
      row.setAttribute('data-focusable', '');
      view.appendChild(row);
      document.body.appendChild(view);
      contentHover = vi.fn<(e: Event) => void>();
      view.addEventListener('nav:hover', contentHover);
      const content = Focus.register({ id: scopeId('view.test'), root: view });
      Focus.setBase(() => content);
    });

    it('releases the bar so the next key acts in the content', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      bar.focus();
      hover(row);
      const lines = spy.mock.calls.map((args) => args.join(' '));
      spy.mockRestore();
      expect(bar.focused).toBe(false);
      expect(focusedLabel()).toBe(null);
      expect(lines.find((l) => l.includes('event=tab_bar.blur'))).toContain('reason=hover');
      press('right');
      expect(onSwitch).not.toHaveBeenCalled();
    });

    it('releases the bar when a rail below starts edge scrolling from a gutter', () => {
      bar.focus();
      row.parentElement!.dispatchEvent(new CustomEvent('nav:edge-scroll', { bubbles: true }));
      expect(bar.focused).toBe(false);
      expect(contentHover).not.toHaveBeenCalled();
      press('right');
      expect(onSwitch).not.toHaveBeenCalled();
    });

    it('keeps the keys while the pointer moves on the bar', () => {
      bar.focus();
      hover(document.querySelector('.tab-bar-item')!);
      expect(bar.focused).toBe(true);
    });

    it('keeps the keys while the pointer moves on a prompt above the bar', () => {
      const prompt = document.createElement('div');
      const button = document.createElement('button');
      prompt.appendChild(button);
      document.body.appendChild(prompt);
      const scope = Focus.register({ id: scopeId('prompt.test'), root: prompt, restrict: 'self-only', tier: Tier.prompt });
      bar.focus();
      Focus.push(scope);
      hover(button);
      expect(bar.focused).toBe(true);
      expect(Focus.owner()).toBe(scope);
      Focus.pop(scope);
      expect(Focus.owner()?.id).toBe('tabbar');
    });

    it('hands the keys to a menu under the bar when the pointer moves on the view', () => {
      const menu = document.createElement('div');
      menu.appendChild(document.createElement('div'));
      document.body.appendChild(menu);
      const scope = Focus.register({ id: scopeId('menu.test'), root: menu, restrict: 'self-only', tier: Tier.overlay });
      Focus.push(scope);
      bar.focus();
      expect(Focus.owner()?.id).toBe('tabbar');
      hover(row);
      expect(bar.focused).toBe(false);
      expect(Focus.owner()).toBe(scope);
      // The hover outside the self-only scope must not reach the content.
      expect(contentHover).not.toHaveBeenCalled();
      press('right');
      expect(onSwitch).not.toHaveBeenCalled();
    });

    it('hands the keys to a scope under the bar when the pointer moves on it', () => {
      const menu = document.createElement('div');
      const item = document.createElement('div');
      menu.appendChild(item);
      document.body.appendChild(menu);
      const scope = Focus.register({ id: scopeId('menu.test'), root: menu, restrict: 'self-only', tier: Tier.overlay });
      Focus.push(scope);
      bar.focus();
      expect(Focus.owner()?.id).toBe('tabbar');
      hover(item);
      expect(bar.focused).toBe(false);
      expect(Focus.owner()).toBe(scope);
      press('right');
      expect(onSwitch).not.toHaveBeenCalled();

      bar.focus();
      hover(row);
      expect(bar.focused).toBe(false);
      expect(Focus.owner()).toBe(scope);
      expect(contentHover).not.toHaveBeenCalled();
    });

    it('keeps the keys in the open search box', () => {
      bar.setActive('search');
      bar.focus();
      press('select');
      hover(row);
      expect(bar.focused).toBe(true);
      expect(bar.searchOpen).toBe(true);
    });
  });
});

describe('TabBar inline search', () => {
  const input = () => document.querySelector<HTMLInputElement>('.tab-bar-search-input');
  const expanded = () => !!document.querySelector('.tab-bar-search.expanded');

  it('Down after closing the box resumes the view it was opened over', () => {
    onSearchClose.mockImplementation(() => bar.setActive('settings'));
    bar.setActive('search');
    bar.focus();
    press('select');
    press('back');
    expect(bar.focused).toBe(true);
    press('down');
    expect(onEnter).toHaveBeenLastCalledWith('settings', 'key');
  });

  it('Select on the Search tab expands the inline box (without switching views yet)', () => {
    bar.setActive('search');
    bar.focus();
    expect(Focus.owner()?.surface).toBe('tabbar:tabs');
    press('select');
    expect(expanded()).toBe(true);
    expect(onEnter).toHaveBeenCalledWith('search', 'key');
    expect(bar.focused).toBe(true);
    expect(Focus.owner()?.surface).toBe('tabbar:search');
  });

  it('typing in the box reports the query', () => {
    bar.setActive('search');
    bar.focus();
    press('select');
    const box = input()!;
    box.value = 'abc';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onSearchQuery).toHaveBeenLastCalledWith('abc');
  });

  it('ArrowDown / Enter in the box hands off to the results and releases the bar', () => {
    bar.setActive('search');
    bar.focus();
    press('select');
    input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(onSearchLeave).toHaveBeenCalled();
    expect(bar.focused).toBe(false);
  });

  it('keeps the box focused when nothing below can take the handoff', () => {
    onSearchLeave.mockReturnValue(false);
    bar.setActive('search');
    bar.focus();
    press('select');
    input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onSearchLeave).toHaveBeenCalled();
    expect(bar.focused).toBe(true);
    expect(document.activeElement).toBe(input());
  });

  it('takes D-pad keys back into the box after its input lost DOM focus', () => {
    bar.setActive('search');
    bar.focus();
    press('select');
    input()!.blur();
    press('left');
    expect(document.activeElement).toBe(input());
    input()!.blur();
    press('down');
    expect(onSearchLeave).toHaveBeenCalled();
    expect(bar.focused).toBe(false);
  });

  it('Escape collapses the box and notifies close', () => {
    bar.setActive('search');
    bar.focus();
    press('select');
    const box = input()!;
    box.value = 'abc';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(expanded()).toBe(false);
    expect(onSearchClose).toHaveBeenCalled();
  });

  it('Back collapses the expanded box and notifies close, keeping the bar focused', () => {
    bar.setActive('search');
    bar.focus();
    press('select');
    expect(expanded()).toBe(true);
    press('back');
    expect(expanded()).toBe(false);
    expect(onSearchClose).toHaveBeenCalled();
    expect(bar.focused).toBe(true);
  });

  it('closeSearch() collapses the box from outside and notifies close', () => {
    bar.setActive('search');
    bar.focus();
    press('select');
    bar.closeSearch();
    expect(expanded()).toBe(false);
    expect(onSearchClose).toHaveBeenCalledTimes(1);
    bar.closeSearch();
    expect(onSearchClose).toHaveBeenCalledTimes(1);
  });

  describe('afterSearchExpanded()', () => {
    const transitionEnd = (propertyName: string) =>
      input()!.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName }));

    beforeEach(() => {
      vi.useFakeTimers();
      bar.setActive('search');
      bar.focus();
      press('select');
    });
    afterEach(() => vi.useRealTimers());

    it('waits for the width slide to finish, once', () => {
      const done = vi.fn();
      bar.afterSearchExpanded(done);
      transitionEnd('opacity');
      expect(done).not.toHaveBeenCalled();
      transitionEnd('width');
      expect(done).toHaveBeenCalledTimes(1);
      vi.runAllTimers();
      expect(done).toHaveBeenCalledTimes(1);
    });

    it('falls back to a timer when no transition ends', () => {
      const done = vi.fn();
      bar.afterSearchExpanded(done);
      vi.advanceTimersByTime(319);
      expect(done).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(done).toHaveBeenCalledTimes(1);
    });

    it('skips a box that closed, or one superseded by a later expand', () => {
      const first = vi.fn();
      bar.afterSearchExpanded(first);
      const second = vi.fn();
      bar.afterSearchExpanded(second);
      vi.runAllTimers();
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);

      const closed = vi.fn();
      bar.afterSearchExpanded(closed);
      bar.closeSearch();
      vi.runAllTimers();
      expect(closed).not.toHaveBeenCalled();
    });

    it('logs how each slide settled for tv.sh diag', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      bar.afterSearchExpanded(vi.fn());
      transitionEnd('width');
      bar.afterSearchExpanded(vi.fn());
      bar.closeSearch();
      vi.runAllTimers();
      const lines = spy.mock.calls.map((args) => args.join(' '));
      spy.mockRestore();
      expect(lines.find((l) => l.includes('event=search.box.expand.settled') && l.includes('source=transitionend')))
        .toContain('reason=run');
      expect(lines.find((l) => l.includes('event=search.box.collapsed'))).toContain('reason=dismiss');
      expect(lines.find((l) => l.includes('event=search.box.expand.settled') && l.includes('source=timeout')))
        .toContain('reason=stale');
    });
  });

  it('a second click on the magnifier collapses the box (toggle)', () => {
    bar.init();
    const icon = document.querySelector('.tab-bar-search .search-icon') as HTMLElement;
    icon.getBoundingClientRect = () =>
      ({ left: 900, top: 0, width: 44, height: 44, right: 944, bottom: 44, x: 900, y: 0, toJSON() {} }) as DOMRect;
    const orig = document.elementFromPoint;
    document.elementFromPoint = () => icon;
    document.dispatchEvent(new MouseEvent('click', { clientX: 920, clientY: 20, bubbles: true }));
    expect(expanded()).toBe(true);
    document.dispatchEvent(new MouseEvent('click', { clientX: 920, clientY: 20, bubbles: true }));
    expect(expanded()).toBe(false);
    document.elementFromPoint = orig;
  });

  it('caps the expanded box width so it does not span the whole bar (M3U-only leaves a big gap)', () => {
    bar.setSections(false); // M3U-only: only Guide / Settings / Search, so the gap is largest
    bar.setActive('search');
    bar.focus();
    press('select'); // expands
    const box = document.querySelector<HTMLInputElement>('.tab-bar-search-input')!;
    const icon = document.querySelector<HTMLElement>('.tab-bar-search .search-icon')!;
    const settings = document.querySelector<HTMLElement>('.tab-bar-item[data-section="settings"]')!;
    const rect = (left: number, right: number): DOMRect =>
      ({ left, right, top: 0, bottom: 44, width: right - left, height: 44, x: left, y: 0, toJSON() {} }) as DOMRect;
    icon.getBoundingClientRect = () => rect(1760, 1804);
    settings.getBoundingClientRect = () => rect(120, 240); // far left → a ~1500px gap the old code would fill
    (bar as unknown as { setSearchWidth(i: HTMLInputElement): void }).setSearchWidth(box);
    expect(parseInt(box.style.width, 10)).toBe(SEARCH_INPUT_MAX_WIDTH);
  });
});

describe('TabBar parental lock', () => {
  const lock = () => { Focus.flush(); return document.querySelector<HTMLElement>('[data-lock-now]'); };

  it('shows Lock now only during an unlock session, after Search, wrapping back to Guide', () => {
    expect(lock()).toBe(null);
    bar.setParentalLock('unlocked');
    expect(lock()?.textContent).toBe('Lock now');

    bar.setActive('search');
    bar.focus();
    onSwitch.mockClear();
    press('right');
    expect(lock()?.classList.contains('focused')).toBe(true);
    expect(onSwitch).not.toHaveBeenCalled();
    press('select');
    expect(onLockNow).toHaveBeenCalledTimes(1);

    press('right');
    Focus.flush();
    expect(focusedLabel()).toBe('Guide');

    bar.setParentalLock(null);
    expect(lock()).toBe(null);
  });

  it('turns into Unlock while content is concealed, and leaves the button once it changes', () => {
    const unlock = () => { Focus.flush(); return document.querySelector<HTMLElement>('[data-unlock]'); };
    bar.setParentalLock('locked');
    expect(unlock()?.textContent).toBe('Unlock');
    expect(lock()).toBe(null);

    bar.setActive('epg');
    bar.focus();
    press('left');
    expect(unlock()?.classList.contains('focused')).toBe(true);
    press('select');
    expect(onUnlock).toHaveBeenCalledTimes(1);
    expect(onLockNow).not.toHaveBeenCalled();

    // An OK after the last PIN digit must not lock again.
    bar.setParentalLock('unlocked');
    expect(unlock()).toBe(null);
    expect(focusedLabel()).toBe('Guide');
    press('select');
    expect(onLockNow).not.toHaveBeenCalled();
  });
});
