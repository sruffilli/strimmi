import {
  liveLoaded,
  test, expect, type Page, routePlaylist, routeLiveManifest, seedPlaylist, PLAYLIST_URL, enterTab, afterQueuedTasks,
} from './helpers';
import type { Locator } from '@playwright/test';

// All Settings coverage: navigation, playlist save/removal, and on-demand phone setup.

test.describe('Settings navigation', () => {
  test('the category band slides one step and snaps on jumps, re-entry and essential motion', async ({ page }) => {
    await page.goto('/');
    const list = page.locator('.settings-nav-list');
    await list.locator('[data-settings-target="general"]').hover();
    const category = list.locator('[data-settings-target="general"]');
    await expect(category).toHaveCSS('transition-property', 'transform');
    await expect(category).toHaveCSS('transition-duration', '0.16s');
    await expect(category).toHaveCSS('transition-delay', '0.18s');
    await expect.poll(() => category.evaluate(el => new WebKitCSSMatrix(getComputedStyle(el).transform).m11))
      .toBeCloseTo(1.02, 3);
    const positions = await list.evaluate(root => {
      const rows = root.querySelectorAll<HTMLElement>('.settings-nav-item');
      const band = root.querySelector<HTMLElement>('.settings-nav-band')!;
      const y = () => new WebKitCSSMatrix(getComputedStyle(band).transform).m42;
      const hover = (i: number) => rows[i].dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
      const down = () => document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 40 }));
      // Sample in the input task: a stale start position must not pass by settling later.
      down();
      const start = rows[0].offsetTop;
      const adjacent = y();
      const moved = rows[1].classList.contains('focused');
      rows[1].dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
      hover(1);
      const sameRowReentry = [y(), rows[1].offsetTop];
      hover(3);
      const jump = [y(), rows[3].offsetTop];
      rows[3].dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
      const hidden = getComputedStyle(band).opacity;
      hover(4);
      const reentry = [y(), rows[4].offsetTop];
      document.documentElement.dataset.animation = 'essential';
      down();
      return { adjacent, start, moved, sameRowReentry, jump, hidden, reentry, essential: [y(), rows[5].offsetTop],
        transition: getComputedStyle(band).transitionProperty,
        rowTransition: getComputedStyle(rows[5]).transitionDuration,
        shadow: getComputedStyle(rows[5]).boxShadow };
    });
    expect(positions.moved).toBe(true);
    expect(positions.adjacent).toBe(positions.start);
    for (const [actual, target] of [positions.sameRowReentry, positions.jump, positions.reentry, positions.essential]) {
      expect(actual).toBe(target);
    }
    expect(positions.hidden).toBe('0');
    expect(positions.transition).toBe('none');
    expect(positions.rowTransition).toBe('0s');
    expect(positions.shadow).toBe('none');
  });

  test('the Settings tab on the channel list opens settings', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);

    await page.goto('/');
    await liveLoaded(page);

    await enterTab(page, 'settings');

    await expect(page.locator('#view-settings')).toBeVisible();
    // The configured playlist URL is populated in the settings form.
    await expect(page.locator('.playlist-url').first()).toHaveValue(PLAYLIST_URL);
  });

  test('an open dropdown closes on an outside click or Back before leaving Settings', async ({ page }) => {
    await page.goto('/');
    const dropdown = page.locator('#app-language');
    const trigger = dropdown.locator('.dropdown-trigger');

    await trigger.click();
    await expect(dropdown).toHaveClass(/open/);
    await page.locator('[data-settings-target="appearance"]').click();
    await expect(dropdown).not.toHaveClass(/open/);

    await trigger.click();
    await expect(dropdown).toHaveClass(/open/);
    await page.keyboard.press('Escape');
    await expect(dropdown).not.toHaveClass(/open/);
    await expect(page.locator('#view-settings')).toBeVisible();
  });

  // A closed menu is `display: none` from the stylesheet, so its options carry
  // no hiding of their own and SpatialNav must keep d-pad out on measurement.
  // jsdom has no layout, so a real engine is the only place this can be checked.
  test('a closed dropdown keeps its options out of d-pad navigation', async ({ page }) => {
    await page.goto('/');
    const dropdown = page.locator('#app-language');
    const options = dropdown.locator('.dropdown-option');
    await expect(options.first()).not.toBeVisible();

    // The trigger is the first control of its pane, so nothing legitimate sits
    // above it. A hidden option measures as a zero-sized box at the viewport
    // origin, which is above everything and in the same container, so it is the
    // one thing Up could reach if measurement did not rule it out.
    await dropdown.locator('.dropdown-trigger')
      .evaluate(el => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
    await page.keyboard.press('ArrowUp');

    expect(await page.locator('.dropdown-option.focused').count()).toBe(0);
  });

  test('an open dropdown keeps d-pad inside its own options', async ({ page }) => {
    await page.goto('/');
    const dropdown = page.locator('#app-language');
    await dropdown.locator('.dropdown-trigger').click();
    await expect(dropdown).toHaveClass(/open/);

    const optionCount = await dropdown.locator('.dropdown-option').count();
    expect(optionCount).toBeGreaterThan(1);

    // Walk past the end of the list; every step must stay among the options.
    for (let step = 0; step < optionCount + 3; step++) {
      await page.keyboard.press('ArrowDown');
      const inside = await page.evaluate(() =>
        !!document.querySelector('#view-settings .focused')?.closest('.dropdown.open'));
      expect(inside).toBe(true);
    }
  });

  // Pointer hover can move focus to the view behind an open menu. The next
  // keypress must re-enter the menu rather than continue through the background.
  test('an open dropdown recaptures focus after pointer hover escapes', async ({ page }) => {
    await page.goto('/');
    const dropdown = page.locator('#app-language');
    const trigger = dropdown.locator('.dropdown-trigger');
    const outside = page.locator('[data-settings-target="appearance"]');
    await expect(trigger).toBeVisible();
    // Seed the pointer: before its first move, a mouseover can't be told
    // from content sliding under it, so it is ignored after a key.
    await page.mouse.move(1, 1);

    await trigger.evaluate(el => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
    await page.keyboard.press('Enter');
    await expect(dropdown).toHaveClass(/open/);

    await outside.dispatchEvent('mouseover');
    await expect(outside).toHaveClass(/focused/);

    await page.keyboard.press('ArrowDown');

    const index = await page.evaluate(() => {
      const options = Array.from(document.querySelectorAll('#app-language .dropdown-option'));
      return options.findIndex(o => o.classList.contains('focused'));
    });
    expect(index).toBe(0);
  });

  // Entering a category focuses its first element in DOM order, with no
  // geometry to fall back on — so the visibility check is the only thing
  // standing between focus and an invisible element. A stylesheet rule is the
  // case no attribute selector on the element could ever catch, and jsdom
  // applies no stylesheets, so this needs a real engine.
  test('entering a category skips a first control hidden by a stylesheet', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#view-settings')).toBeVisible();

    const swatches = page.locator('#settings-appearance .theme-swatch');
    const names = await swatches.evaluateAll(els => els.map(el => el.getAttribute('data-theme')));
    expect(names.length).toBeGreaterThan(1);

    await page.addStyleTag({
      content: `#settings-appearance [data-theme="${names[0]}"] { display: none; }`,
    });

    await page.locator('[data-settings-target="appearance"]').click();
    await page.keyboard.press('ArrowRight');

    const focused = await page.evaluate(() =>
      document.querySelector('#view-settings .focused')?.getAttribute('data-theme') ?? null);
    expect(focused).toBe(names[1]);
  });

  test('lays out System settings as a continuous three-column matrix', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-settings-target="system"]').click();

    await expect(page.locator('#settings-system .settings-section-title')).toHaveText('System');
    const layouts = await page.locator(
      '#settings-system .settings-advanced-row',
    )
      .evaluateAll((rows) => rows.map((row) => {
        const bounds = row.getBoundingClientRect();
        const group = row.querySelector<HTMLElement>('.settings-advanced-group')!
          .getBoundingClientRect();
        const title = row.querySelector<HTMLElement>('.settings-item-title')!
          .getBoundingClientRect();
        const control = row.querySelector<HTMLElement>('.dropdown, .toggle-group')!
          .getBoundingClientRect();
        const hint = row.querySelector<HTMLElement>('.settings-item-hint')!
          .getBoundingClientRect();
        return {
          rowCenter: bounds.top + bounds.height / 2,
          controlCenter: control.top + control.height / 2,
          controlRightGap: bounds.right - control.right,
          groupRight: group.right,
          titleLeft: title.left,
          titleBottom: title.bottom,
          hintTop: hint.top,
        };
      }));

    expect(layouts).toHaveLength(7);
    for (const layout of layouts) {
      expect(Math.abs(layout.controlCenter - layout.rowCenter)).toBeLessThanOrEqual(1);
      expect(layout.controlRightGap).toBe(20);
      expect(layout.titleLeft).toBeGreaterThan(layout.groupRight);
      expect(layout.hintTop).toBeGreaterThan(layout.titleBottom);
    }

    const numberEntry = page.locator('#number-entry-osd-timeout .dropdown-trigger');
    await numberEntry.click();
    const focusedRow = numberEntry.locator(
      'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "),'
        + ' " settings-advanced-row ")][1]',
    );
    await expect(focusedRow).not.toHaveCSS('box-shadow', 'none');
  });

  test('persists Essential mode and disables only costly motion', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-settings-target="system"]').click();
    const animationOptions = page.locator('#animation-mode .toggle-option');
    await expect(animationOptions).toHaveCount(3);
    expect(await animationOptions.evaluateAll(options => options.map(
      option => (option as HTMLElement).dataset.value,
    )))
      .toEqual(['essential', 'reduced', 'full']);
    const animationRow = await page.evaluate(() => {
      const row = document.querySelector(
        '#settings-system .settings-advanced-row',
      )!.getBoundingClientRect();
      const options = document.querySelector('#animation-mode')!.getBoundingClientRect();
      return {
        rowCenter: row.top + row.height / 2,
        optionsCenter: options.top + options.height / 2,
      };
    });
    expect(animationRow.optionsCenter).toBeCloseTo(animationRow.rowCenter, 0);
    await page.locator('#animation-mode [data-value="essential"]').click();
    await page.locator('#save-settings').click();

    await expect(page.locator('html')).toHaveAttribute('data-animation', 'essential');
    const durations = await page.evaluate(() => {
      const seconds = (value: string): number[] => value.split(',')
        .map(part => parseFloat(part.trim()))
        .filter(Number.isFinite);
      const liveBadge = document.createElement('span');
      liveBadge.className = 'live-badge-dot';
      document.body.appendChild(liveBadge);
      const motionFixtures = document.createElement('div');
      motionFixtures.innerHTML = `
        <span class="playing-indicator"></span>
        <div class="search-history-scrim"></div>
        <div class="search-history-panel"></div>
        <div class="epg-programme-item state-live"></div>
        <div class="player-sidebar visible channels-only group-picker-hint">
          <div class="sidebar-picker-arrow"><svg></svg></div>
          <div class="sidebar-ch-item focused">
            <div class="ch-name"><span class="ch-name-text scrolling"></span></div>
            <div class="ch-now"><span class="ch-now-text scrolling"></span></div>
          </div>
          <div class="row-focus-layer"><i class="row-focus-band sidebar-focus-band"></i></div>
        </div>
      `;
      document.body.appendChild(motionFixtures);
      const result = {
        button: seconds(getComputedStyle(document.querySelector('#save-settings')!)
          .transitionDuration),
        search: seconds(getComputedStyle(document.querySelector('.tab-bar-search-input')!)
          .transitionDuration),
        sidebarBand: seconds(getComputedStyle(motionFixtures.querySelector('.sidebar-focus-band')!)
          .transitionDuration),
        liveBadge: getComputedStyle(liveBadge).animationName,
        playingIndicator: getComputedStyle(
          motionFixtures.querySelector('.playing-indicator')!,
        ).animationName,
        historyScrim: getComputedStyle(
          motionFixtures.querySelector('.search-history-scrim')!,
        ).animationName,
        historyPanel: getComputedStyle(
          motionFixtures.querySelector('.search-history-panel')!,
        ).animationName,
        epgLiveRail: getComputedStyle(
          motionFixtures.querySelector('.epg-programme-item')!,
          '::before',
        ).animationName,
        groupPicker: getComputedStyle(
          motionFixtures.querySelector('.sidebar-picker-arrow svg')!,
        ).animationName,
        channelMarquee: getComputedStyle(
          motionFixtures.querySelector('.ch-name-text')!,
        ).animationName,
        programmeMarquee: getComputedStyle(
          motionFixtures.querySelector('.ch-now-text')!,
        ).animationName,
      };
      liveBadge.remove();
      motionFixtures.remove();
      return result;
    });
    expect(durations.search.every(value => value <= 0.000001)).toBe(true);
    expect(durations.button.some(value => value >= 0.1)).toBe(true);
    expect(durations.sidebarBand.every(value => value <= 0.000001)).toBe(true);
    expect(durations.liveBadge).toBe('liveBadgeDotPulse');
    expect(durations.playingIndicator).toBe('none');
    expect(durations.historyScrim).toBe('none');
    expect(durations.historyPanel).toBe('none');
    expect(durations.epgLiveRail).toBe('epgRailPulse');
    expect(durations.groupPicker).toBe('none');
    expect(durations.channelMarquee).toBe('marquee-bounce');
    expect(durations.programmeMarquee).toBe('marquee-bounce');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-animation', 'essential');
  });

  test('Reduced mode keeps the playing pulse and the history fade', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-animation', 'reduced');
    const motion = await page.evaluate(() => {
      const fixtures = document.createElement('div');
      fixtures.innerHTML = `
        <span class="playing-indicator"></span>
        <div class="search-history-scrim"></div>
        <div class="search-history-panel"></div>
      `;
      document.body.appendChild(fixtures);
      const style = (selector: string) => getComputedStyle(fixtures.querySelector(selector)!);
      const result = {
        playingIndicator: style('.playing-indicator').animationName,
        historyScrim: style('.search-history-scrim').animationName,
        historyPanel: style('.search-history-panel').animationName,
      };
      fixtures.remove();
      return result;
    });
    expect(motion.playingIndicator).toBe('pulse');
    expect(motion.historyScrim).toBe('search-history-in');
    expect(motion.historyPanel).toBe('search-history-in');
  });

  test('data-animation CSS owns the navigation scroll policy', async ({ page }) => {
    await page.goto('/');
    for (const [mode, expected] of [
      ['essential', 'auto'],
      ['reduced', 'auto'],
      ['full', 'smooth'],
    ] as const) {
      await page.evaluate((value) => {
        localStorage.setItem('iptv_animation_mode', JSON.stringify(value));
      }, mode);
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-animation', mode);
      const policy = await page.locator('.settings-scroll').evaluate((element) => ({
        supported: typeof document.documentElement.style.scrollBehavior === 'string',
        value: getComputedStyle(element).scrollBehavior,
      }));
      expect(policy.supported).toBe(true);
      expect(policy.value).toBe(expected);
    }
  });

  test('keeps localized animation profile controls on one line', async ({ page }) => {
    const locales = ['en', 'de', 'es', 'fr', 'it', 'pt-BR', 'ru', 'uk', 'zh-CN'];
    await page.goto('/');

    for (const locale of locales) {
      await page.evaluate((value) => {
        localStorage.setItem('iptv_locale', JSON.stringify(value));
      }, locale);
      await page.reload();
      await page.locator('[data-settings-target="system"]').click();

      const layout = await page.locator('#animation-mode').evaluate((group) => {
        const section = group.closest<HTMLElement>('.settings-section')!;
        const row = group.closest<HTMLElement>('.settings-advanced-row')!;
        const buttons = Array.from(group.querySelectorAll<HTMLElement>('.toggle-option'));
        const matrixGroups = Array.from(
          section.querySelectorAll<HTMLElement>('.settings-advanced-group'),
        );
        return {
          buttonCount: buttons.length,
          wrapped: buttons.filter((button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            return range.getClientRects().length !== 1;
          }).map(button => button.textContent?.trim() ?? ''),
          groupOverlaps: matrixGroups.filter((matrixGroup) => {
            if (!matrixGroup.textContent?.trim()) return false;
            const range = document.createRange();
            range.selectNodeContents(matrixGroup);
            const description = matrixGroup.nextElementSibling!.getBoundingClientRect();
            return range.getBoundingClientRect().right > description.left;
          }).map(matrixGroup => matrixGroup.textContent?.trim() ?? ''),
          groupRight: Math.round(group.getBoundingClientRect().right),
          hintRight: Math.round(
            row.querySelector<HTMLElement>('.settings-item-hint')!
              .getBoundingClientRect().right,
          ),
          sectionRight: Math.round(section.getBoundingClientRect().right),
        };
      });

      expect(layout.buttonCount, locale).toBe(3);
      expect(layout.wrapped, locale).toEqual([]);
      expect(layout.groupOverlaps, locale).toEqual([]);
      expect(layout.groupRight, locale).toBeLessThanOrEqual(layout.sectionRight);
      expect(layout.hintRight, locale).toBeLessThanOrEqual(layout.sectionRight);
    }
  });

  test('keeps the HTTP headers options one line and as tall as other toggles beside a long hint', async ({ page }) => {
    const locales = ['en', 'de', 'es', 'fr', 'it', 'pl', 'pt-BR', 'ru', 'tr', 'uk', 'zh-CN'];
    await page.goto('/');

    for (const locale of locales) {
      await page.evaluate((value) => {
        localStorage.setItem('iptv_locale', JSON.stringify(value));
        localStorage.setItem('iptv_text_size', JSON.stringify('150'));
      }, locale);
      await page.reload();
      await page.locator('[data-settings-target="system"]').click();

      const layout = await page.locator('#header-playback').evaluate((group) => {
        const buttons = Array.from(group.querySelectorAll<HTMLElement>('.toggle-option'));
        const section = group.closest<HTMLElement>('.settings-section')!;
        return {
          wrapped: buttons.filter((button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            return range.getClientRects().length !== 1;
          }).map(button => button.textContent?.trim() ?? ''),
          heights: buttons.map(button => Math.round(button.getBoundingClientRect().height)),
          reference: Math.round(document.querySelector<HTMLElement>('#animation-mode .toggle-option')!
            .getBoundingClientRect().height),
          groupRight: Math.round(group.getBoundingClientRect().right),
          sectionRight: Math.round(section.getBoundingClientRect().right),
        };
      });

      expect(layout.wrapped, locale).toEqual([]);
      expect(layout.heights, locale).toEqual([layout.reference, layout.reference, layout.reference]);
      expect(layout.groupRight, locale).toBeLessThanOrEqual(layout.sectionRight);
    }
  });

  test('the action bar sits below the scroll viewport and stays put while scrolling', async ({ page }) => {
    await page.goto('/');
    const main = page.locator('.settings-main');
    const scroll = page.locator('.settings-scroll');
    const actions = page.locator('.settings-actions');

    const [mainBox, scrollBox, actionBox] = await Promise.all([
      main.boundingBox(),
      scroll.boundingBox(),
      actions.boundingBox(),
    ]);
    expect(mainBox).not.toBeNull();
    expect(scrollBox).not.toBeNull();
    expect(actionBox).not.toBeNull();
    expect(actionBox!.x).toBeLessThanOrEqual(mainBox!.x);
    expect(actionBox!.y).toBeGreaterThanOrEqual(scrollBox!.y + scrollBox!.height - 1);
    expect(actionBox!.y + actionBox!.height).toBeLessThanOrEqual(mainBox!.y + mainBox!.height + 1);

    // `position: sticky` is Chromium 56, so the bar must hold its place
    // through the layout itself rather than through the scroll position.
    await scroll.evaluate((el) => {
      el.style.scrollBehavior = 'auto';
      el.scrollTop = el.scrollHeight;
    });
    const scrolled = await actions.boundingBox();
    expect(scrolled!.y).toBeCloseTo(actionBox!.y, 0);
  });

  test('clicking Cancel in settings (opened via the tab bar) returns to the channel list, not the player', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await liveLoaded(page);

    // Open settings via the tab bar, then dismiss with Cancel.
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.locator('#cancel-settings').click();

    // Let the document-level deferred select (setTimeout 0) fire, then assert
    // we still land on the channel list rather than the player. Before the fix,
    // that second select fired on the channels view and played the focused
    // channel.
    await afterQueuedTasks(page);
    await liveLoaded(page);
    await expect(page.locator('#view-player')).toBeHidden();
    await expect(page.locator('#view-settings')).toBeHidden();
  });

  test('keeps Magic Remote hover separate from the weak scroll-position indicator', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#view-settings')).toBeVisible();

    const general = page.locator('[data-settings-target="general"]');
    const appearance = page.locator('[data-settings-target="appearance"]');
    const playback = page.locator('[data-settings-target="playback"]');
    const system = page.locator('[data-settings-target="system"]');

    await playback.hover();
    await expect(playback).toHaveClass(/focused/);
    await expect(general).toHaveClass(/active/);

    await appearance.click();
    await expect(appearance).toHaveClass(/active/);
    await page.locator('.settings-scroll').evaluate((main) => {
      (main as HTMLElement).style.scrollBehavior = 'auto';
      main.scrollTop = main.scrollHeight;
      main.dispatchEvent(new Event('scroll'));
    });

    await expect(system).toHaveClass(/active/);
    await playback.hover();
    await expect(playback).toHaveClass(/focused/);
    await expect(system).toHaveClass(/active/);
  });

  test('scales buttons consistently for pointer and D-pad focus', async ({ page }) => {
    await page.goto('/');
    const playback = page.locator('[data-settings-target="playback"]');

    await playback.hover();
    await expect(playback).toHaveCSS('transform', 'matrix(1.02, 0, 0, 1.02, 0, 0)');

    await page.locator('.settings-title').hover();
    await expect(playback).not.toHaveClass(/focused/);
    await expect(playback).toHaveCSS('transform', 'none');

    await page.keyboard.press('ArrowDown');
    const focusedButton = page.locator('#view-settings button.focused');
    await expect(focusedButton).toHaveCount(1);
    await expect(focusedButton).toHaveCSS('transform', 'matrix(1.02, 0, 0, 1.02, 0, 0)');

    const toggle = page.locator('.toggle-option').first();
    await toggle.hover();
    await expect(toggle).toHaveClass(/focused/);
    await expect(toggle).toHaveCSS('transform', 'none');
  });

  test('keeps scaled dropdown controls inside their scroll containers', async ({ page }) => {
    await page.goto('/');
    const dropdown = page.locator('#app-language');
    const trigger = dropdown.locator('.dropdown-trigger');

    await trigger.hover();
    await expect(trigger).toHaveCSS('transform', 'matrix(1.02, 0, 0, 1.02, 0, 0)');
    const triggerBounds = await page.evaluate(() => {
      const main = document.querySelector('.settings-main')!.getBoundingClientRect();
      const control = document.querySelector('#app-language .dropdown-trigger')!
        .getBoundingClientRect();
      return {
        leftInset: control.left - main.left,
        rightInset: main.right - control.right,
      };
    });
    expect(triggerBounds.leftInset).toBeGreaterThanOrEqual(0);
    expect(triggerBounds.rightInset).toBeGreaterThanOrEqual(0);

    await trigger.click();
    const option = dropdown.locator('.dropdown-option').first();
    await option.hover();
    await expect(option).toHaveCSS('transform', 'matrix(1.02, 0, 0, 1.02, 0, 0)');
    const optionBounds = await page.evaluate(() => {
      const menu = document.querySelector('#app-language .dropdown-menu')!
        .getBoundingClientRect();
      const item = document.querySelector('#app-language .dropdown-option')!
        .getBoundingClientRect();
      return {
        leftInset: item.left - menu.left,
        rightInset: menu.right - item.right,
        topInset: item.top - menu.top,
      };
    });
    expect(optionBounds.leftInset).toBeGreaterThanOrEqual(0);
    expect(optionBounds.rightInset).toBeGreaterThanOrEqual(0);
    expect(optionBounds.topInset).toBeGreaterThanOrEqual(0);
  });

  test('keeps the clicked indicator and System title visible after smooth scrolling', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.evaluate(() => {
      const changes: string[] = [];
      (window as typeof window & { __settingsActiveChanges: string[] }).__settingsActiveChanges = changes;
      new MutationObserver(() => {
        const active = document.querySelector<HTMLElement>('.settings-nav-item.active')
          ?.dataset.settingsTarget;
        if (active && changes[changes.length - 1] !== active) changes.push(active);
      }).observe(document.querySelector('.settings-nav-list')!, {
        attributes: true,
        subtree: true,
        attributeFilter: ['class'],
      });
    });

    const system = page.locator('[data-settings-target="system"]');
    await system.hover();
    await page.evaluate(() => {
      (window as typeof window & { __settingsActiveChanges: string[] }).__settingsActiveChanges.length = 0;
    });
    await system.click();
    await expect.poll(() => page.evaluate(() => {
      const main = document.querySelector('.settings-main')!.getBoundingClientRect();
      const title = document.querySelector('#settings-system .settings-section-title')!
        .getBoundingClientRect();
      return title.top >= main.top - 1 && title.bottom <= main.bottom + 1;
    })).toBe(true);

    const changes = await page.evaluate(() =>
      (window as typeof window & { __settingsActiveChanges: string[] }).__settingsActiveChanges);
    expect(changes).toEqual(['system']);
  });

  test('Right enters the selected sidebar category without changing its weak indicator', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#view-settings')).toBeVisible();

    const guide = page.locator('[data-settings-target="guide"]');
    await guide.dispatchEvent('nav:hover');
    await page.keyboard.press('ArrowRight');

    await expect(page.locator('#add-epg-source')).toHaveClass(/focused/);
    await expect(guide).toHaveClass(/active/);
  });

  test('Left returns from a category content boundary to its sidebar item', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#view-settings')).toBeVisible();

    const guide = page.locator('[data-settings-target="guide"]');
    await guide.dispatchEvent('nav:hover');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#add-epg-source')).toHaveClass(/focused/);

    await page.keyboard.press('ArrowLeft');
    await expect(guide).toHaveClass(/focused/);
  });

  test('keeps every localized sidebar label on one line', async ({ page }) => {
    const locales = ['en', 'de', 'es', 'fr', 'it', 'pl', 'pt-BR', 'ru', 'tr', 'uk', 'zh-CN'];
    await page.goto('/');

    for (const locale of locales) {
      await page.evaluate((value) => {
        localStorage.setItem('iptv_locale', JSON.stringify(value));
      }, locale);
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('lang', locale);

      const result = await page.locator('.settings-sidebar').evaluate((sidebar) => {
        const bad = Array.from(sidebar.querySelectorAll<HTMLElement>(
          '.settings-nav-item, .settings-nav-help-row'))
          .filter((item) => {
            const label = item.lastElementChild;
            if (!label) return true;
            const range = document.createRange();
            range.selectNodeContents(label);
            return range.getClientRects().length !== 1 || item.scrollWidth > item.clientWidth;
          })
          .map((item) => item.textContent?.trim() ?? '');
        return { bad, width: Math.round(sidebar.getBoundingClientRect().width) };
      });

      expect(result.bad, locale).toEqual([]);
      expect(result.width, locale).toBeGreaterThanOrEqual(252);
      expect(result.width, locale).toBeLessThanOrEqual(328);
    }
  });

  test('keeps every localized sidebar label inside the sidebar at text sizes 80 and 150', async ({ page }) => {
    const locales = ['en', 'de', 'es', 'fr', 'it', 'pl', 'pt-BR', 'ru', 'tr', 'uk', 'zh-CN'];
    await page.goto('/');

    for (const size of ['80', '150'] as const) {
      for (const locale of locales) {
        const tag = `${locale}@${size}`;
        await page.evaluate(([loc, sz]) => {
          localStorage.setItem('iptv_locale', JSON.stringify(loc));
          localStorage.setItem('iptv_text_size', JSON.stringify(sz));
        }, [locale, size]);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('lang', locale);

        const result = await page.locator('#view-settings').evaluate((view) => {
          const sidebar = view.querySelector<HTMLElement>('.settings-sidebar')!;
          const title = sidebar.querySelector<HTMLElement>('.settings-title')!;
          const bad = Array.from(sidebar.querySelectorAll<HTMLElement>(
            '.settings-nav-item, .settings-nav-help-row'))
            .filter((item) => {
              const label = item.lastElementChild;
              if (!label) return true;
              const range = document.createRange();
              range.selectNodeContents(label);
              const innerRight = item.getBoundingClientRect().right
                - parseFloat(getComputedStyle(item).paddingRight);
              return range.getClientRects().length !== 1
                || item.scrollWidth > item.clientWidth
                || label.getBoundingClientRect().right > innerRight + 0.5;
            })
            .map((item) => item.textContent?.trim() ?? '');
          const dropdown = view.querySelector<HTMLElement>('#app-language')!.getBoundingClientRect();
          const scrollRight = view.querySelector<HTMLElement>('.settings-scroll')!.getBoundingClientRect().right;
          const preview = view.querySelector<HTMLElement>('.theme-swatch-preview')!;
          const previewInnerRight = preview.getBoundingClientRect().right
            - parseFloat(getComputedStyle(preview).paddingRight);
          const lastTab = preview.querySelector<HTMLElement>('.tsp-tab:last-child')!;
          const swatchTabOverflow = Math.round(lastTab.getBoundingClientRect().right - previewInnerRight);
          return {
            bad,
            titleOverflow: title.scrollWidth - title.clientWidth,
            dropdownOverflow: Math.round(dropdown.right - scrollRight),
            swatchTabOverflow,
          };
        });

        expect(result.bad, tag).toEqual([]);
        expect(result.titleOverflow, tag).toBeLessThanOrEqual(0);
        expect(result.dropdownOverflow, tag).toBeLessThanOrEqual(0);
        expect(result.swatchTabOverflow, tag).toBeLessThanOrEqual(0);
      }
    }
  });

  test('keeps localized EPG time correction text and controls within the section', async ({ page }) => {
    const locales = ['en', 'de', 'es', 'fr', 'it', 'pt-BR', 'ru', 'uk', 'zh-CN'];
    await page.goto('/');

    for (const locale of locales) {
      await page.evaluate((value) => {
        localStorage.setItem('iptv_locale', JSON.stringify(value));
      }, locale);
      await page.reload();
      await page.locator('[data-settings-target="guide"]').click();

      const layout = await page.locator('.epg-offset-controls').evaluate((controls) => {
        const item = controls.closest<HTMLElement>('.settings-item')!;
        const section = controls.closest<HTMLElement>('.settings-section')!;
        const dropdown = controls.querySelector<HTMLElement>('.dropdown')!;
        const stepper = controls.querySelector<HTMLElement>('.epg-offset-stepper')!;
        const sectionRight = section.getBoundingClientRect().right;
        const overflowing = Array.from(item.querySelectorAll<HTMLElement>(
          '.settings-item-title, .settings-item-hint, .epg-offset-controls',
        )).filter(element =>
          element.scrollWidth > element.clientWidth + 1
          || element.getBoundingClientRect().right > sectionRight + 1)
          .map(element => element.textContent?.trim() ?? '');
        const hintLines = Array.from(item.querySelectorAll<HTMLElement>('.settings-item-hint'))
          .map(element => Math.round(
            element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
          ));
        return {
          overflowing,
          hintLines,
          dropdownTop: Math.round(dropdown.getBoundingClientRect().top),
          stepperTop: Math.round(stepper.getBoundingClientRect().top),
          controlsRight: Math.round(controls.getBoundingClientRect().right),
          sectionRight: Math.round(sectionRight),
        };
      });

      expect(layout.overflowing, locale).toEqual([]);
      expect(Math.max(...layout.hintLines), locale).toBeLessThanOrEqual(2);
      expect(layout.stepperTop, locale).toBe(layout.dropdownTop);
      expect(layout.controlsRight, locale).toBeLessThanOrEqual(layout.sectionRight);
    }
  });

  test('lays out the 17 theme swatches five per row', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-settings-target="appearance"]').click();

    const rowCounts = await page.locator('.theme-swatch').evaluateAll((swatches) => {
      const rows = new Map<number, number>();
      for (const swatch of swatches) {
        const top = Math.round(swatch.getBoundingClientRect().top);
        rows.set(top, (rows.get(top) ?? 0) + 1);
      }
      return Array.from(rows.values());
    });

    expect(rowCounts).toEqual([5, 5, 5, 2]);
    await expect(page.locator('[data-theme-new]')).toHaveCount(0);
  });

  test('selects and saves Local proxy for HTTP headers', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="system"]').click();

    const proxy = page.locator('#header-playback .toggle-option[data-value="proxy"]');
    await expect(proxy).toBeEnabled();
    await proxy.click();
    await expect(proxy).toHaveClass(/active/);
    await page.locator('#save-settings').click();
    await liveLoaded(page);
    expect(await page.evaluate(() => localStorage.getItem('iptv_header_playback'))).toBe('"proxy"');

    await page.reload();
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="system"]').click();
    await expect(proxy).toHaveClass(/active/);
  });

  test('the text size picker scales only fonts and persists', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();

    const title = page.locator('.settings-title');
    const fontSize = () => title.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const base = await fontSize();

    await page.locator('[data-settings-target="appearance"]').click();
    await page.locator('#text-size .dropdown-trigger').click();
    const option = page.locator('#text-size .dropdown-option[data-dropdown-value="130"]');
    await expect(option).toBeVisible();
    await option.click();
    // Live preview: the scale applies before saving.
    expect(await fontSize()).toBeCloseTo(base * 1.3, 1);

    await page.locator('#save-settings').click();
    await liveLoaded(page);

    // Persisted across a relaunch and applied outside Settings, without
    // changing the dimensions of controls (measured on the channel editor rows).
    await page.reload();
    await liveLoaded(page);
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    await page.locator('#edit-channel-list').click();
    await expect(page.locator('#view-channels')).toBeVisible();
    const row = page.locator('.channel-item').first();
    const metrics = () => row.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        font: parseFloat(getComputedStyle(el.querySelector('.channel-name')!).fontSize),
        height: parseFloat(cs.height),
        padding: parseFloat(cs.paddingLeft),
        logo: parseFloat(getComputedStyle(el.querySelector('.channel-logo-wrap')!).width),
      };
    });
    const scaled = await metrics();
    // Same measurements at the default size, from a clean load.
    await page.evaluate(() => localStorage.removeItem('iptv_text_size'));
    await page.reload();
    await liveLoaded(page);
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    await page.locator('#edit-channel-list').click();
    await expect(page.locator('#view-channels')).toBeVisible();
    const unscaled = await metrics();
    expect(scaled.font).toBeCloseTo(unscaled.font * 1.3, 1);
    for (const key of ['height', 'padding', 'logo'] as const)
      expect(scaled[key], key).toBeCloseTo(unscaled[key], 1);
  });
});

// What shows focus in Settings: lit controls, plus a field with the caret.
const rings = (page: Page) => page.evaluate(() => {
  const view = document.getElementById('view-settings')!;
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight;
  };
  const lit: Element[] = Array.from(view.querySelectorAll('.focused')).filter(shown);
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && view.contains(active) && !lit.includes(active)) lit.push(active);
  return lit.map(el => el.id || el.className);
});

test.describe('Settings hover under the tab bar', () => {
  const lit = (locator: Locator) => locator.evaluate(el => el.classList.contains('focused'));

  test('a control hovered after the pointer left the focused one, while the tab bar has the keys, lights', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();

    const first = page.locator('#view-settings .settings-nav-item').first();
    await first.hover();
    await expect.poll(() => lit(first)).toBe(true);
    // Up from the first category leaves for the tab bar.
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.tab-bar .focused')).toHaveCount(1);

    const save = page.locator('#save-settings');
    await save.hover();
    await expect.poll(() => rings(page)).toEqual(['save-settings']);
    await expect(page.locator('#view-settings')).toHaveAttribute('data-ring-owner', '');
    await expect(page.locator('.tab-bar .focused')).toHaveCount(0);
  });
});

test.describe('Settings text fields', () => {
  test('OK on a field the pointer left only shows it', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-settings-target="sources"]').click();
    await page.locator('#add-playlist').click();
    const field = page.locator('.playlist-name').first();
    await field.blur();

    await field.hover();
    await expect(field).toHaveClass(/focused/);
    await page.locator('#settings-sources .settings-section-title').first().hover();
    await expect(field).not.toHaveClass(/focused/);

    // Nobody can see the field, so OK must not put a caret in it.
    await page.keyboard.press('Enter');
    await expect(field).toHaveClass(/focused/);
    await expect(field).not.toBeFocused();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
  });

  test('a field with the caret keeps the only ring, and Back or Up let the caret go', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-settings-target="sources"]').click();
    await page.locator('#add-playlist').click();
    const field = page.locator('.playlist-name').first();
    const save = page.locator('#save-settings');

    await field.click();
    await expect(field).toBeFocused();
    // While the caret is in the field, a hovered button is not lit beside it.
    await save.hover();
    await expect.poll(() => rings(page)).toHaveLength(1);
    await expect.poll(() => rings(page).then(r => r[0])).toMatch(/playlist-name/);

    await page.keyboard.press('Escape');
    await expect(field).not.toBeFocused();
    await expect.poll(() => rings(page)).toHaveLength(1);
    await expect.poll(() => rings(page).then(r => r[0])).toMatch(/playlist-name/);

    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(field).not.toBeFocused();
    await expect.poll(async () => (await rings(page)).length).toBe(1);
    await expect(save).not.toHaveClass(/focused/);
    await expect(field).not.toHaveClass(/focused/);
  });
});

test.describe('Settings re-entry', () => {
  const RED = 403;
  const BLUE = 406;
  const WEBOS_BACK = 461;
  const remoteKey = (page: Page, keyCode: number) => page.evaluate(
    (code) => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: code, bubbles: true })),
    keyCode,
  );
  const activeCategory = (page: Page) => page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('#view-settings .settings-nav-item.active'))
      .map(item => item.dataset.settingsTarget));
  // The category once the pane has held still for a while.
  const settledCategory = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve) => {
    const pane = document.querySelector<HTMLElement>('#view-settings .settings-scroll')!;
    let last = pane.scrollTop;
    let still = 0;
    const step = () => {
      still = pane.scrollTop === last ? still + 1 : 0;
      last = pane.scrollTop;
      if (still < 30) { requestAnimationFrame(step); return; }
      resolve(Array.from(document.querySelectorAll<HTMLElement>('#view-settings .settings-nav-item.active'))
        .map(item => item.dataset.settingsTarget!));
    };
    requestAnimationFrame(step);
  }));
  // The category the focused control sits in.
  const focusedCategory = (page: Page) => page.evaluate(() =>
    document.querySelector<HTMLElement>('#view-settings .settings-scroll [data-focusable].focused')
      ?.closest<HTMLElement>('.settings-category')?.dataset.settingsCategory ?? null);
  // The category whose heading has reached the top of the pane.
  const scrolledCategory = (page: Page) => page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('#view-settings .settings-scroll')!;
    const sections = Array.from(pane.querySelectorAll<HTMLElement>('.settings-category'));
    if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) {
      return sections[sections.length - 1].dataset.settingsCategory!;
    }
    const threshold = pane.getBoundingClientRect().top + 48;
    let active = sections[0].dataset.settingsCategory!;
    for (const section of sections) {
      if (section.getBoundingClientRect().top > threshold) break;
      active = section.dataset.settingsCategory!;
    }
    return active;
  });
  // Leaves Settings on Add playlist for Live and comes back.
  const leaveFromAddPlaylist = async (page: Page) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    await page.keyboard.press('ArrowRight');
    const add = page.locator('#add-playlist');
    for (let step = 0; step < 20 && !(await add.evaluate(el => el.classList.contains('focused'))); step++) {
      await page.keyboard.press('ArrowDown');
    }
    await expect(add).toHaveClass(/\bfocused\b/);

    await enterTab(page, 'epg');
    await liveLoaded(page);
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => rings(page)).toEqual(['add-playlist']);
  };

  test('a dropdown option left for another section comes back as its trigger', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    const dropdown = page.locator('#app-language');
    const trigger = dropdown.locator('.dropdown-trigger');
    await trigger.click();
    await expect(dropdown).toHaveClass(/open/);
    await page.keyboard.press('ArrowDown');
    await expect(dropdown.locator('.dropdown-option.focused')).toHaveCount(1);

    await remoteKey(page, RED);
    await expect(page.locator('#view-epg')).toBeVisible();
    await remoteKey(page, BLUE);
    await expect(page.locator('#view-settings')).toBeVisible();

    await expect(dropdown).not.toHaveClass(/open/);
    await expect.poll(() => rings(page)).toEqual([await trigger.getAttribute('class')]);
    await page.keyboard.press('Enter');
    await expect(dropdown).toHaveClass(/open/);
  });

  test('switching back from another tab returns to the last control and its category', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="guide"]').click();
    await page.keyboard.press('ArrowRight');
    const control = page.locator('#settings-guide [data-focusable].focused');
    await expect(control).toHaveCount(1);
    const name = await control.evaluate(el => el.id || el.className);

    await enterTab(page, 'epg');
    await liveLoaded(page);
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => rings(page)).toEqual([name]);
    await expect.poll(() => activeCategory(page)).toEqual(['guide']);
  });

  test('with full animation, coming back to a lower control keeps its category once the scroll settles', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('iptv_animation_mode', JSON.stringify('full')));
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    await page.keyboard.press('ArrowRight');
    const add = page.locator('#add-playlist');
    for (let step = 0; step < 20 && !(await add.evaluate(el => el.classList.contains('focused'))); step++) {
      await page.keyboard.press('ArrowDown');
    }
    await expect(add).toHaveClass(/\bfocused\b/);

    await enterTab(page, 'epg');
    await liveLoaded(page);
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => rings(page)).toEqual(['add-playlist']);

    expect(await settledCategory(page)).toEqual(['sources']);
    await expect(add).toBeInViewport();
  });

  test('Down into the next category while the pane settles marks that category', async ({ page }) => {
    await leaveFromAddPlaylist(page);

    // A held key: each press follows the last with no pause.
    for (let step = 0; step < 30 && (await focusedCategory(page)) !== 'guide'; step++) {
      await page.keyboard.press('ArrowDown');
    }
    expect(await focusedCategory(page)).toBe('guide');
    expect(await settledCategory(page)).toEqual(['guide']);
  });

  test('with full animation, a wheel while the pane settles lets the scroll pick the category', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('iptv_animation_mode', JSON.stringify('full')));
    await leaveFromAddPlaylist(page);

    const pane = await page.locator('#view-settings .settings-scroll').boundingBox();
    if (!pane) throw new Error('the settings pane has no bounding box');
    // In the pane's padding, so no control comes under the pointer as it scrolls.
    await page.mouse.move(pane.x + 4, pane.y + pane.height / 2);
    for (let step = 0; step < 12; step++) await page.mouse.wheel(0, 300);

    const settled = await settledCategory(page);
    const scrolled = await scrolledCategory(page);
    expect(scrolled).not.toBe('sources');
    expect(settled).toEqual([scrolled]);
  });

  test('with full animation, Right from a category keeps it once the pane settles', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('iptv_animation_mode', JSON.stringify('full')));
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    const guide = page.locator('[data-settings-target="guide"]');
    for (let step = 0; step < 6 && !(await guide.evaluate(el => el.classList.contains('focused'))); step++) {
      await page.keyboard.press('ArrowDown');
    }
    await expect(guide).toHaveClass(/\bfocused\b/);
    expect(await settledCategory(page)).toEqual(['general']);

    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focusedCategory(page)).toBe('guide');
    expect(await settledCategory(page)).toEqual(['guide']);
  });

  test('Back from parental controls returns to the control that opened them', async ({ page }) => {
    await routePlaylist(page);
    await routeLiveManifest(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    const manage = page.locator('#manage-parental-controls');
    await manage.click();
    const prompt = page.locator('.parental-pin-prompt');
    await prompt.locator('.parental-pin-input').fill('1234');
    await expect(prompt.locator('h2')).toContainText('Confirm');
    await prompt.locator('.parental-pin-input').fill('1234');
    await expect(page.locator('#view-parental-controls')).toBeVisible();

    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#view-settings')).toBeVisible();
    await expect.poll(() => rings(page)).toEqual(['manage-parental-controls']);
    const category = await manage.evaluate(el =>
      el.closest<HTMLElement>('.settings-category')?.dataset.settingsCategory);
    await expect.poll(() => activeCategory(page)).toEqual([category]);
  });

  test('coming back from the channel editor returns to its button', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    await page.locator('#edit-channel-list').click();
    await expect(page.locator('#view-channels')).toBeVisible();
    await expect(page.locator('.edit-hints')).toBeVisible();

    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => rings(page)).toEqual(['edit-channel-list']);
    await expect.poll(() => activeCategory(page)).toEqual(['sources']);
  });

  test('the remote Back key in a text field lets the caret go and stays in Settings', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-settings-target="sources"]').click();
    await page.locator('#add-playlist').click();
    const field = page.locator('.playlist-name').first();
    await field.click();
    await expect(field).toBeFocused();

    await field.evaluate((input, code) => input.dispatchEvent(
      new KeyboardEvent('keydown', { keyCode: code, bubbles: true, cancelable: true })), WEBOS_BACK);
    await expect(field).not.toBeFocused();
    await expect.poll(() => rings(page)).toHaveLength(1);
    await expect.poll(() => rings(page).then(r => r[0])).toMatch(/playlist-name/);
    await expect(page.locator('#view-settings')).toBeVisible();
  });
});

test.describe('Settings playlists', () => {
  test('saving a playlist in settings reloads and shows its channels', async ({ page }) => {
    await routePlaylist(page);
    await page.goto('/');

    // First run with no playlist opens settings.
    await expect(page.locator('#view-settings')).toBeVisible();

    // Add a playlist row and fill in its URL.
    await page.locator('#add-playlist').click();
    await page.locator('.playlist-name').first().fill('Saved');
    await page.locator('.playlist-url').first().fill(PLAYLIST_URL);

    // Drive Save via the remote-style focus + Enter path (avoids the click's
    // deferred select firing on the channel view after the reload). Use an
    // explicit CustomEvent so SpatialNav's parent-bound listener receives a
    // bubbling nav:hover.
    await page.locator('.playlist-url').first().blur();
    await page.evaluate(() => {
      document.getElementById('save-settings')!
        .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    });
    await page.keyboard.press('Enter');

    await liveLoaded(page);
    await expect(page.locator('.tl-row:visible .tl-name').filter({ hasText: 'Channel One' })).toBeVisible();
    await expect(page.locator('.tl-row:visible .tl-name').filter({ hasText: 'Channel Two' })).toBeVisible();
  });

  test('removing the last playlist clears in-memory channels so back returns an empty list', async ({ page }) => {
    await routePlaylist(page);
    await seedPlaylist(page);
    await page.goto('/');

    // Channels render from the configured playlist.
    await liveLoaded(page);
    await expect(page.locator('.tl-row:visible')).toHaveCount(2);

    // Open settings, remove the only playlist, and save.
    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.locator('.remove-playlist').first().click();
    await expect(page.locator('#playlist-entries .settings-row')).toHaveCount(0);
    // Save via the keyboard path so the deferred-select skip-list does not
    // matter here (this test is about stale in-memory state, not click wiring).
    // Use page.evaluate for an explicit CustomEvent so SpatialNav's parent-
    // bound listener definitely receives the bubbling nav:hover.
    await page.evaluate(() => {
      document.getElementById('save-settings')!
        .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    });
    await page.keyboard.press('Enter');

    // loadData re-opens settings because there are no playlists now. Wait for
    // its completion toast before pressing Back; Settings was already visible
    // before Save, so visibility alone cannot distinguish completion.
    await expect(page.locator('.toast.visible'))
      .toContainText('Welcome! Add a playlist URL to get started.');

    // Press Back to return to the channel list — it must NOT show the previous
    // playlist's channels (the bug: PlaylistService kept stale in-memory state).
    // Use dispatchEvent(KeyboardEvent) rather than page.keyboard.press('Escape')
    // — in this Playwright/Chromium combo press('Escape') gets consumed by
    // native key handling before any JS keydown listener fires (verified by
    // tracing: keyCode=13 Enter pressed via press() reaches KeyHandler, but
    // keyCode=27 Escape pressed via press() never does).
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    });
    await liveLoaded(page);
    await expect(page.locator('.tl-row:visible')).toHaveCount(0);
    await expect(page.locator('.epg-tl-empty')).toContainText('No channels found');
  });

  // Regression: a global document click handler fired a deferred "select" after
  // the clicked Remove button detached (its `.settings-view` ancestor gone, so
  // the guard missed it), deleting a second row — clicking Remove on row N wiped
  // out N and N+1. afterQueuedTasks lets that deferred select fire.
  test.describe('playlist removal', () => {
    // Seed three playlists and stub their URLs so the app boots into the channel
    // list without real network.
    async function seedThree(page: Page): Promise<void> {
      const stream = '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:-1,\nhttp://streams.example.com/s.ts';
      await page.route('**/one.m3u8', r => r.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: stream }));
      await page.route('**/two.m3u8', r => r.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: stream }));
      await page.route('**/four.m3u', r => r.fulfill({ status: 200, contentType: 'application/x-mpegurl',
        body: '#EXTM3U\n#EXTINF:-1,Alpha\nhttp://streams.example.com/a\n#EXTINF:-1,Bravo\nhttp://streams.example.com/b' }));
      await page.addInitScript(() => {
        localStorage.setItem('iptv_playlists', JSON.stringify([
          { name: 'Playlist 1', url: 'http://host.example.com/one.m3u8', source: 'url', id: 'id1' },
          { name: 'Playlist 2', url: 'http://host.example.com/two.m3u8', source: 'url', id: 'id2' },
          { name: 'Playlist 4', url: 'http://host.example.com/four.m3u', source: 'url', id: 'id3' },
        ]));
      });
    }

    async function openSettings(page: Page): Promise<void> {
      await page.goto('/');
      await page.waitForSelector('.tab-bar-item[data-section="settings"]', { timeout: 20000 });
      await enterTab(page, 'settings');
      await page.waitForSelector('.remove-playlist');
    }

    const names = (page: Page) =>
      page.$$eval('.playlist-name', els => (els as HTMLInputElement[]).map(e => e.value));

    test('Remove deletes only the clicked row', async ({ page }) => {
      await seedThree(page);
      await openSettings(page);
      await page.locator('.remove-playlist').first().click();
      await afterQueuedTasks(page);
      expect(await names(page)).toEqual(['Playlist 2', 'Playlist 4']);
    });

    test('removing a middle row leaves the rest intact', async ({ page }) => {
      await seedThree(page);
      await openSettings(page);
      await page.locator('.remove-playlist').nth(1).click();
      await afterQueuedTasks(page);
      expect(await names(page)).toEqual(['Playlist 1', 'Playlist 4']);
    });

    test('deleting down to the last row clears it (no spurious re-add)', async ({ page }) => {
      // Removing the last row left focus on "+ Add Playlist"; the deferred select
      // then "clicked" it and re-added an empty row, so the last one never went.
      await seedThree(page);
      await openSettings(page);
      for (let i = 0; i < 3; i++) {
        await page.locator('.remove-playlist').first().click();
        await afterQueuedTasks(page);
      }
      await expect(page.locator('.playlist-name')).toHaveCount(0);
      await expect(page.locator('#playlist-entries .empty-hint')).toBeVisible();
    });
  });
});

test.describe('Settings phone setup card', () => {
  async function installFakeSetupService(page: Page, port = 8890): Promise<{
    calls: () => Promise<string[]>;
    setCode: (code: string, token: string) => void;
    resetPosts: () => number;
  }> {
    let pairingCode = '123456';
    let token = 'abc123';
    let resetPostCount = 0;
    await page.addInitScript((servicePort) => {
      const w = window as unknown as {
        PalmServiceBridge?: unknown;
        __lunaCalls?: string[];
      };
      w.__lunaCalls = [];
      class FakePalmServiceBridge {
        onservicecallback: ((message: string) => void) | null = null;

        call(uri: string): void {
          const method = uri.slice(uri.lastIndexOf('/') + 1);
          w.__lunaCalls!.push(method);
          const response = method === 'start'
            ? { returnValue: true, running: true, port: servicePort }
            : method === 'serviceEvents'
              ? { returnValue: true, subscribed: true }
              : method === 'getDevMode'
                ? { returnValue: true, devmode: false }
                : { returnValue: true };
          setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), 0);
        }

        cancel(): void {
          this.onservicecallback = null;
        }
      }
      w.PalmServiceBridge = FakePalmServiceBridge;
    }, port);
    await page.route(`http://127.0.0.1:${port}/info`, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ip: '10.0.0.2',
        port,
        setupUrl: `http://10.0.0.2:${port}/?token=${token}`,
        manualUrl: `http://10.0.0.2:${port}`,
        pairingCode,
      }),
    }));
    await page.route(`http://127.0.0.1:${port}/setup-state`, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{"updated":true}',
    }));
    await page.route(`http://127.0.0.1:${port}/pair/reset`, (route) => {
      resetPostCount++;
      pairingCode = '654321';
      token = 'xyz789';
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });
    return {
      calls: () => page.evaluate(() => (window as unknown as { __lunaCalls?: string[] }).__lunaCalls ?? []),
      setCode: (nextCode: string, nextToken: string) => {
        pairingCode = nextCode;
        token = nextToken;
      },
      resetPosts: () => resetPostCount,
    };
  }

  // The QR sits beside its instructions via flex `gap`.
  test('keeps the QR spaced from its instructions', async ({ page }) => {
    await installFakeSetupService(page, 8890);

    await page.goto('/');
    await page.locator('[data-settings-target="sources"]').click();
    await expect(page.locator('#start-phone-setup')).toBeVisible();
    await page.locator('#start-phone-setup').click();
    await expect(page.locator('.setup-qr')).toBeVisible();

    const layout = await page.evaluate(() => {
      const qr = document.querySelector('.setup-qr')!.getBoundingClientRect();
      const text = document.querySelector('.setup-instructions')!.getBoundingClientRect();
      return {
        gap: Math.round(text.left - qr.right),
        centerOffset: Math.round((text.top + text.height / 2) - (qr.top + qr.height / 2)),
      };
    });

    expect(layout.gap).toBe(24);
    expect(layout.centerOffset).toBe(0);
  });

  test('starts off at boot, runs on demand, resets pairing, stops on click, and auto-stops when leaving Settings', async ({ page }) => {
    const service = await installFakeSetupService(page, 8890);
    await routePlaylist(page);
    await seedPlaylist(page);

    await page.goto('/');
    await liveLoaded(page);
    // On-demand server must stay off on boot.
    expect((await service.calls()).filter(c => c === 'start')).toEqual([]);

    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    const section = page.locator('#phone-setup-section');
    await expect(section.locator('#start-phone-setup')).toBeVisible();
    await expect(section.locator('#stop-phone-setup')).toHaveCount(0);
    await expect(section.locator('#reset-pairing')).toHaveCount(0);
    await expect(section.locator('.setup-qr')).toHaveCount(0);
    await expect(section.locator('#setup-info')).toHaveClass(/device-setup-card--stopped/);

    // Start on demand -> QR, manual URL, and pairing code render safely.
    await section.locator('#start-phone-setup').click();
    await expect(section.locator('.setup-qr')).toBeVisible();
    await expect(section.locator('#stop-phone-setup')).toBeVisible();
    await expect(section.locator('#reset-pairing')).toBeVisible();
    await expect(section.locator('#start-phone-setup')).toHaveCount(0);
    await expect(section.locator('.setup-url')).toHaveText('http://10.0.0.2:8890');
    await expect(section.locator('.setup-pairing-code')).toHaveText('123456');
    expect(await section.locator('.setup-qr').getAttribute('src')).toMatch(/^data:image\//);
    expect((await service.calls()).filter(c => c === 'start')).toHaveLength(1);

    // Reset pairing prompts, calls POST /pair/reset, and refreshes the card.
    await section.locator('#reset-pairing').click();
    await expect(page.locator('.confirmation-prompt')).toBeVisible();
    await page.locator('.confirmation-prompt [data-confirm-action="confirm"]').click();
    await expect(section.locator('.setup-pairing-code')).toHaveText('654321');
    expect(service.resetPosts()).toBe(1);

    // Explicit Stop shuts down the server and returns the card to stopped state.
    await section.locator('#stop-phone-setup').click();
    await expect(section.locator('#start-phone-setup')).toBeVisible();
    await expect(section.locator('.setup-qr')).toHaveCount(0);
    await expect.poll(async () => (await service.calls()).filter(c => c === 'stop').length).toBe(1);

    // Starting again and leaving Settings auto-stops the server.
    await section.locator('#start-phone-setup').click();
    await expect(section.locator('.setup-qr')).toBeVisible();
    await expect.poll(async () => (await service.calls()).filter(c => c === 'start').length).toBe(2);
    await page.locator('#cancel-settings').click();
    await liveLoaded(page);
    await expect.poll(async () => (await service.calls()).filter(c => c === 'stop').length).toBe(2);

    // Re-entering Settings shows the stopped card until started again.
    await enterTab(page, 'settings');
    await page.locator('[data-settings-target="sources"]').click();
    await expect(section.locator('#start-phone-setup')).toBeVisible();
    await expect(section.locator('.setup-qr')).toHaveCount(0);

    // Switching tabs away from Settings also auto-stops a running setup server.
    await section.locator('#start-phone-setup').click();
    await expect(section.locator('.setup-qr')).toBeVisible();
    await enterTab(page, 'epg');
    await liveLoaded(page);
    await expect.poll(async () => (await service.calls()).filter(c => c === 'stop').length).toBe(3);
  });

  test('keeps setup card QR, URL, and pairing code inside Sources at text sizes 80 and 150', async ({ page }) => {
    const locales = ['en', 'de', 'es', 'fr', 'it', 'pl', 'pt-BR', 'ru', 'tr', 'uk', 'zh-CN'];
    const service = await installFakeSetupService(page, 9999);
    service.setCode('1234', 'abc123');
    await page.route('http://127.0.0.1:9999/info', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ip: '192.168.100.200',
        port: 9999,
        setupUrl: 'http://192.168.100.200:9999/?token=abc123',
        manualUrl: 'http://192.168.100.200:9999',
        pairingCode: '1234',
      }),
    }));
    await page.goto('/');

    for (const size of ['80', '150'] as const) {
      for (const locale of locales) {
        const tag = `${locale}@${size}`;
        await page.evaluate(([loc, sz]) => {
          localStorage.setItem('iptv_locale', JSON.stringify(loc));
          localStorage.setItem('iptv_text_size', JSON.stringify(sz));
        }, [locale, size]);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await page.locator('[data-settings-target="sources"]').click();
        await page.locator('#start-phone-setup').click();
        await expect(page.locator('#setup-info .setup-url')).toBeVisible();

        const result = await page.locator('#phone-setup-section').evaluate((section) => {
          const card = section.querySelector<HTMLElement>('#setup-info')!;
          const cardRight = card.getBoundingClientRect().right;
          const setupUrl = card.querySelector<HTMLElement>('.setup-url')!;
          const urlRange = document.createRange();
          urlRange.selectNodeContents(setupUrl);
          const overflow = Array.from(card.querySelectorAll<HTMLElement>(
            '.setup-qr, .setup-url, .setup-pairing-code'))
            .filter((el) => el.getBoundingClientRect().right > cardRight + 0.5)
            .map((el) => el.className);
          return { overflow, urlLines: urlRange.getClientRects().length };
        });

        expect(result.overflow, tag).toEqual([]);
        expect(result.urlLines, tag).toBe(1);
      }
    }
  });
});

test('Auto A/V resync defaults to On and persists when toggled Off', async ({ page }) => {
  await routePlaylist(page);
  await seedPlaylist(page);

  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'settings');
  await page.locator('[data-settings-target="playback"]').click();

  const toggle = page.locator('#auto-av-resync');
  await expect(toggle.locator('.toggle-option.active')).toHaveAttribute('data-value', 'on');
  await toggle.locator('[data-value="off"]').click();
  await expect(toggle.locator('.toggle-option.active')).toHaveAttribute('data-value', 'off');
  await page.locator('#save-settings').click();

  await expect.poll(() => page.evaluate(() => localStorage.getItem('iptv_auto_av_resync'))).toBe('false');

  await page.reload();
  await liveLoaded(page);
  await enterTab(page, 'settings');
  await page.locator('[data-settings-target="playback"]').click();
  await expect(page.locator('#auto-av-resync .toggle-option.active')).toHaveAttribute('data-value', 'off');
});
