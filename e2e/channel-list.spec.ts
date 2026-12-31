import {
  CONFIG,
  startClock,
  runTimers,
  liveLoaded,
  test,
  expect,
  routePlaylist,
  seedPlaylist,
  SEARCH_M3U,
  enterTab,
  routeLiveManifest,
  measureRowTextFit,
  type Page,
  scrollAndRender,
} from './helpers';
import { channelPlaylist } from './fixtures/live';

// The channel list (opened via Settings → Edit channel list): rendering safety
// (XSS), group filtering, virtual scrolling, and edit-mode focus invariants.
// Plus M3U-only Search checks via the docked tab bar.

async function openChannelEditor(page: Page): Promise<void> {
  await enterTab(page, 'settings');
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels .channel-view.editing')).toBeVisible();
  await expect(page.locator('#view-channels .channel-main [data-list-position="0"]')).toBeVisible();
}

test('a malicious channel name from the playlist is escaped, not executed', async ({ page }) => {
  const EVIL = '<img src=x onerror="window.__xssfired=true">';
  const evilM3u = [
    '#EXTM3U',
    `#EXTINF:-1 tvg-id="evil" group-title="News",${EVIL}`,
    'http://streams.example.com/evil.m3u8',
  ].join('\n');

  await routePlaylist(page, evilM3u);
  await seedPlaylist(page);
  await page.goto('/');

  await liveLoaded(page);
  await openChannelEditor(page);
  await expect(page.locator('.channel-main .channel-item')).toHaveCount(1);

  // The name is rendered as literal text, escaped...
  await expect(page.locator('.channel-main .channel-name')).toContainText('<img src=x onerror=');
  // ...so no injected <img> element exists and its onerror never fired.
  await expect(page.locator('.channel-main img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xssfired?: boolean }).__xssfired)).toBeUndefined();
});

test('the sidebar has no inline search magnifier or settings gear (moved to the tab bar)', async ({ page }) => {
  await routePlaylist(page, SEARCH_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await expect(page.locator('#view-channels .search-icon')).toHaveCount(0);
  await expect(page.locator('#view-channels .channel-search')).toHaveCount(0);
  await expect(page.locator('#view-channels .settings-btn')).toHaveCount(0);
  await expect(page.locator('.sidebar-title')).toHaveCount(0);
  // The channel count remains in the sidebar.
  await expect(page.locator('.channel-count')).toBeVisible();
});

test('selecting a group filters the Guide rows', async ({ page }) => {
  await routePlaylist(page, SEARCH_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-row:visible')).toHaveCount(4);

  await page.locator('[data-epg-pill="source:News"]').click();
  await expect(page.locator('#view-epg .tl-row:visible')).toHaveCount(2);
  await expect(page.locator('#view-epg .tl-name:visible')).toHaveText(['Alpha News', 'Beta News']);
});

test('M3U-only Search (via the tab bar) filters channels into the tile rail', async ({ page }) => {
  await routePlaylist(page, SEARCH_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);

  await enterTab(page, 'search');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();
  await page.locator('.tab-bar-search-input').fill('alpha');
  // Channels-only, rendered as the same tile rail as an Xtream account's.
  await expect(page.locator('.search-channel-rail .search-channel-tile')).toHaveCount(2);
  await expect(page.locator('#view-search')).toBeVisible();
  await expect(page.locator('.search-results')).toContainText('Alpha News');
  await expect(page.locator('#view-search .catalog-rail')).toHaveCount(1);
});

test('M3U-only Search: a pointer click plays the channel', async ({ page }) => {
  await routePlaylist(page, SEARCH_M3U);
  await routeLiveManifest(page);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);

  await enterTab(page, 'search');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();
  await page.locator('.tab-bar-search-input').fill('alpha');
  await expect(page.locator('.search-channel-tile')).toHaveCount(2);

  // Dispatch a click at the tile's center, which the view activates by
  // coordinate hit-test.
  await page.locator('.search-channel-tile').first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('click', {
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true,
    }));
  });
  await expect(page.locator('#view-player')).toBeVisible();
});

// The row has a fixed height because the list is virtualized, so its two text
// lines can overflow into the neighbouring row instead of growing the row.
test('channel rows fit both text lines in their fixed box', async ({ page }) => {
  await routePlaylist(page, SEARCH_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);

  const fit = await measureRowTextFit(
    page,
    '.channel-main .channel-item',
    'channel-info',
    'channel-now',
  );
  expect(fit.needed).toBeLessThanOrEqual(fit.available);
});

// Geometry alone puts re-entry focus on whichever row sits nearest the
// sidebar, which is not where the eye left off after scrolling. `.channel-main`
// opts into last-focused re-entry so the row you left is the row you return to.
test('returning from the sidebar restores the channel you left', async ({ page }) => {
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 40; i++) {
    lines.push(`#EXTINF:-1 tvg-id="c${i}" group-title="${i <= 20 ? 'Alpha' : 'Bravo'}",Ch ${i}`);
    lines.push(`http://host/${i}.m3u8`);
  }
  await routePlaylist(page, lines.join('\n'));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);

  for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowDown');

  const key = () => page.evaluate(() =>
    document.querySelector('#view-channels .channel-main .focused')?.getAttribute('data-key') ?? null);
  const left = await key();
  expect(left).not.toBeNull();

  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#view-channels .sidebar .focused')).toHaveCount(1);

  // Right may hop within the sidebar before crossing back into the list.
  for (let i = 0; i < 4 && (await key()) === null; i++) await page.keyboard.press('ArrowRight');
  expect(await key()).toBe(left);
});

function longPlaylist(count: number): string {
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= count; i++) {
    lines.push(`#EXTINF:-1 tvg-id="c${i}" group-title="Alpha",Ch ${i}`);
    lines.push(`http://host/${i}.m3u8`);
  }
  return lines.join('\n');
}

async function focusFirstChannelRow(page: Page): Promise<void> {
  const row0 = page.locator('#view-channels .channel-main [data-list-position="0"]');
  await expect(row0).toBeVisible();
  // Opening via pointer defers the focus ring until a key or hover; seed
  // focus directly on row 0 so the first key after acts on row 0.
  await row0.evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
  await expect(row0).toHaveClass(/\bfocused\b/);
  await page.mouse.move(1, 1);
}

// A key that scrolled the list holds its offset for two frames and reverts
// any scroll in between, so a test scroll waits the hold out.
async function settleVirtualScroll(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }));
}

async function expectBandAtFocusedRow(page: Page, list: 'channel' | 'group' = 'channel'): Promise<number> {
  const { y, top, position } = await page.evaluate(list => {
    const band = document.querySelector<HTMLElement>(`.${list}-focus-band`)!;
    const row = document.querySelector<HTMLElement>(`.${list}-item.focused`)!;
    const y = band.offsetTop + new WebKitCSSMatrix(getComputedStyle(band).transform).m42;
    return { y, top: row.offsetTop, position: Number(row.dataset.groupPosition ?? row.dataset.listPosition) };
  }, list);
  expect(y).toBe(top);
  return position;
}

test('Down after the focused row scrolls out of view stays in the channel list', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);

  // Scroll without the pointer following the rows (cursor hidden, or the wheel
  // over the list padding): the focused row leaves the rendered window.
  const main = page.locator('#view-channels .channel-main');
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 3000; });
  await expect(main.locator('[data-list-position="0"]')).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  expect(await expectBandAtFocusedRow(page)).toBeGreaterThan(1);
  const focused = page.locator('#view-channels .focused');
  await expect(focused).toHaveCount(1);
  await expect(focused).toHaveAttribute('data-list-position', /^\d+$/);
  const view = await main.boundingBox();
  const row = await focused.boundingBox();
  if (!view || !row) throw new Error('no layout');
  expect(row.y).toBeGreaterThanOrEqual(view.y - 1);
  expect(row.y + row.height).toBeLessThanOrEqual(view.y + view.height + 1);
  expect(repairedIn(events, 'channel', 'nearest')).toBe(true);
});

test('a stationary pointer over the channel list does not trap D-pad Down', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  const main = page.locator('#view-channels .channel-main');
  const start = main.locator('[data-list-position="5"]');
  await expect(start).toBeVisible();
  const box = await start.boundingBox();
  if (!box) throw new Error('no layout');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(start).toHaveClass(/\bfocused\b/);

  const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('ArrowDown');
    // Wait for the hover the browser fires as rows slide under the pointer.
    await page.waitForFunction(({ x, y }) => {
      const row = document.elementFromPoint(x, y)?.closest('[data-list-position]');
      return !!row && row.matches(':hover');
    }, pointer, { polling: 'raf' });
  }
  await expect(main.locator('[data-list-position="25"]')).toHaveClass(/\bfocused\b/);

  // Moving the pointer hands focus back to the row under it.
  await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2);
  const hovered = main.locator('.focused');
  await expect(hovered).toHaveCount(1);
  await expect(hovered).not.toHaveAttribute('data-list-position', '25');
  expect(events.some((text) => text.includes('event=nav.hover.resumed'))).toBe(true);
});

test('one compositor ring follows the Live row and hides when the group takes focus', async ({ page }) => {
  await routePlaylist(page, longPlaylist(30));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const band = page.locator('.channel-focus-band');
  const row = page.locator('.channel-item.focused');
  await expect(band).toHaveCSS('opacity', '1');
  await band.evaluate(el => el.addEventListener('transitionend', event => {
    if ((event as TransitionEvent).propertyName === 'transform') el.setAttribute('data-slide-ended', '');
  }));
  for (const mode of ['reduced', 'essential']) {
    await page.evaluate(value => document.documentElement.dataset.animation = value, mode);
    await page.keyboard.press('ArrowDown');
    await expect(band).toHaveCSS('transition-property', mode === 'essential' ? 'none' : 'transform, opacity');
    await expect(row).toHaveCSS('transition-duration', '0s');
    await expect(row).toHaveCSS('box-shadow', 'none');
    await expect(band).toHaveCSS('opacity', '1');
    await expect.poll(() => band.boundingBox()).toEqual(await row.boundingBox());
    if (mode === 'reduced') await expect(band).toHaveAttribute('data-slide-ended', '');
  }
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.group-item.focused')).toHaveCount(1);
  await expect(band).toHaveCSS('opacity', '0');
});

test('rapid D-pad under full animation moves one row per key press', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  await page.addInitScript(() => localStorage.setItem('iptv_animation_mode', JSON.stringify('full')));
  await routePlaylist(page, longPlaylist(900));
  await seedPlaylist(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-animation', 'full');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowDown');
  await expect(main.locator('[data-list-position="10"]')).toHaveClass(/\bfocused\b/);

  // Each press lands while the previous smooth scroll is still running. A real
  // pause: the native scroll runs on wall time, which a fake clock can't move.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(250);
  }
  await expect(main.locator('[data-list-position="22"]')).toHaveClass(/\bfocused\b/);
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(250);
  }
  await expect(main.locator('[data-list-position="14"]')).toHaveClass(/\bfocused\b/);
  expect(events.filter((text) => text.includes('event=nav.focus.repaired'))).toEqual([]);
});

// One channel per group, so the group sidebar reaches below the short list.
function manyGroupsPlaylist(): string {
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 12; i++) {
    lines.push(`#EXTINF:-1 tvg-id="c${i}" group-title="G${i}",Ch ${i}`);
    lines.push(`http://host/${i}.m3u8`);
  }
  return lines.join('\n');
}

test('Down from the last row in edit mode reaches the edit actions', async ({ page }) => {
  await routePlaylist(page, manyGroupsPlaylist());
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await expect(page.locator('.channel-view.editing .edit-hints')).toBeVisible();
  const main = page.locator('#view-channels .channel-main');

  for (let i = 0; i < 11; i++) await page.keyboard.press('ArrowDown');
  await expect(main.locator('[data-list-position="11"]')).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('ArrowDown');
  const actions = page.locator('#view-channels .edit-hints');
  await expect(actions.locator('.focused')).toHaveCount(1);
  for (let i = 0; i < 6 && !(await actions.locator('[data-epg-action].focused').count()); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(actions.locator('[data-epg-action]')).toHaveClass(/\bfocused\b/);
  await expect(page.locator('#view-channels .focused')).toHaveCount(1);
  await page.keyboard.press('ArrowUp');
  await expect(main.locator('[data-list-position="11"]')).toHaveClass(/\bfocused\b/);
});

test('Up from the edit actions skips a remembered row scrolled out of view', async ({ page }) => {
  await routePlaylist(page, manyGroupsPlaylist());
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await expect(page.locator('.channel-view.editing .edit-hints')).toBeVisible();
  const main = page.locator('#view-channels .channel-main');
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
  await expect(page.locator('#view-channels .edit-hints .focused')).toHaveCount(1);

  await settleVirtualScroll(page);
  await scrollAndRender(main, 0);
  await page.keyboard.press('ArrowUp');
  await expect(main.locator('[data-list-position].focused')).toHaveCount(1);
  await expect(main.locator('[data-list-position="11"]')).not.toHaveClass(/\bfocused\b/);
  expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
});

// The list moved focus scrolled out of view to a row of `list`.
function repairedIn(events: string[], list: 'channel' | 'group', target: 'nearest' | 'grabbed'): boolean {
  const fields = [
    /(^|\s)event=nav\.focus\.repaired(\s|$)/,
    /(^|\s)reason=detached(\s|$)/,
    /(^|\s)scope=live\.channels(\s|$)/,
    /(^|\s)distance=\d+(\s|$)/,
    new RegExp(`(^|\\s)list=${list}(\\s|$)`),
    new RegExp(`(^|\\s)target=${target}(\\s|$)`),
  ];
  return events.some((text) => fields.every((field) => field.test(text)));
}

function rowInView(row: { y: number; height: number }, view: { y: number; height: number }): boolean {
  return row.y >= view.y - 1 && row.y + row.height <= view.y + view.height + 1;
}

test('group navigation scrolls once to the nearest edge and crosses virtual windows', async ({ page }) => {
  await routePlaylist(page, channelPlaylist(200, { group: i => `Group ${i}` }));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await page.keyboard.press('ArrowLeft');
  const groups = page.locator('#view-channels .group-list');
  const row = groups.locator('.group-item.focused');
  await expect(row).toHaveAttribute('data-group-position', '0');
  for (const [key, position] of [['ArrowDown', 30], ['ArrowDown', 72], ['ArrowUp', 0]] as const) {
    const from = Number(await row.getAttribute('data-group-position'));
    for (let i = 0; i < Math.abs(position - from); i++) await page.keyboard.press(key);
    await settleVirtualScroll(page);
    await expect(row).toHaveAttribute('data-group-position', String(position));
    const [item, view] = await Promise.all([row.boundingBox(), groups.boundingBox()]);
    expect(item && view && rowInView(item, view)).toBe(true);
    if (position === 30 && item && view) {
      const marginBottom = await row.evaluate((el) => parseFloat(getComputedStyle(el).marginBottom));
      expect(Math.abs(item.y + item.height + marginBottom - view.y - view.height)).toBeLessThanOrEqual(1);
    }
  }
});

test('two Down keys in one frame advance two groups while a smooth scroll starts', async ({ page }) => {
  await startClock(page);
  await routePlaylist(page, channelPlaylist(200, { group: i => `Group ${i}` }));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await page.keyboard.press('ArrowLeft');
  const groups = page.locator('#view-channels .group-list');
  const row = groups.locator('.group-item.focused');
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
  await expect(row).toHaveAttribute('data-group-position', '30');
  await page.evaluate(() => { document.documentElement.dataset.animation = 'full'; });
  await runTimers(page, CONFIG.NAVIGATION.FOCUS_REPEAT_WINDOW_MS * 2);
  await groups.evaluate(list => {
    const next = list.querySelector('[data-group-position="31"]')!;
    if (next.getBoundingClientRect().top < list.getBoundingClientRect().bottom) {
      throw new Error('Expected the next group below the viewport');
    }
    for (let i = 0; i < 2; i++) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
    }
  });
  await expect(row).toHaveAttribute('data-group-position', '32');
  await expect(row).toBeInViewport({ ratio: 1 });
});

test('Down after the focused group scrolls out of view stays in the group list', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 200; i++) {
    lines.push(`#EXTINF:-1 group-title="Group ${String(i)}",Ch ${String(i)}`, `http://host/${String(i)}.m3u8`);
  }
  await routePlaylist(page, lines.join('\n'));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const groups = page.locator('#view-channels .group-list');
  for (let i = 0; i < 4 && (await groups.locator('.focused').count()) === 0; i++) {
    await page.keyboard.press('ArrowLeft');
  }
  const start = groups.locator('.focused');
  await expect(start).toHaveAttribute('data-group-position', /^\d+$/);
  const startPosition = await start.getAttribute('data-group-position');

  await settleVirtualScroll(page);
  await groups.evaluate((el) => { el.scrollTop = 5000; });
  await expect(groups.locator(`[data-group-position="${String(startPosition)}"]`)).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  expect(await expectBandAtFocusedRow(page, 'group')).toBeGreaterThan(Number(startPosition));
  const focused = page.locator('#view-channels .focused');
  await expect(focused).toHaveCount(1);
  await expect(focused).toHaveAttribute('data-group-position', /^\d+$/);
  const view = await groups.boundingBox();
  const row = await focused.boundingBox();
  if (!view || !row) throw new Error('no layout');
  expect(rowInView(row, view)).toBe(true);
  expect(repairedIn(events, 'group', 'nearest')).toBe(true);
});

// The first OK only brings focus back into view, as it does outside edit mode.
test('OK in edit mode after the focused row scrolls away does not grab the hidden row', async ({ page }) => {
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await expect(page.locator('.edit-hints')).toBeVisible();
  const main = page.locator('#view-channels .channel-main');
  await page.keyboard.press('ArrowDown');
  const hidden = main.locator('[data-list-position="1"]');
  await expect(hidden).toHaveClass(/\bfocused\b/);

  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 3000; });
  await expect(hidden).toHaveCount(0);

  await page.keyboard.press('Enter');
  const focused = main.locator('.focused');
  await expect(focused).toHaveCount(1);
  const view = await main.boundingBox();
  const row = await focused.boundingBox();
  if (!view || !row) throw new Error('no layout');
  expect(rowInView(row, view)).toBe(true);

  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 0; });
  await expect(hidden).toBeVisible();
  await expect(page.locator('.grabbed')).toHaveCount(0);
});

test('OK in edit mode with a grabbed row scrolled away brings the grabbed row back', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await expect(page.locator('.edit-hints')).toBeVisible();
  const main = page.locator('#view-channels .channel-main');
  await page.keyboard.press('ArrowDown');
  const grabbed = main.locator('[data-list-position="1"]');
  await expect(grabbed).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('Enter');
  await expect(grabbed).toHaveClass(/\bgrabbed\b/);

  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 3000; });
  await expect(grabbed).toHaveCount(0);

  await page.keyboard.press('Enter');
  await expect(grabbed).toHaveClass(/\bgrabbed\b/);
  await expect(grabbed).toHaveClass(/\bfocused\b/);
  await expect(page.locator('.grabbed')).toHaveCount(1);
  const view = await main.boundingBox();
  const row = await grabbed.boundingBox();
  if (!view || !row) throw new Error('no layout');
  expect(rowInView(row, view)).toBe(true);
  expect(repairedIn(events, 'channel', 'grabbed')).toBe(true);

  // The grabbed channel moves to a new index without focus changing channels.
  await page.keyboard.press('ArrowDown');
  expect(await expectBandAtFocusedRow(page)).toBe(2);
  await page.keyboard.press('Enter');
  await expect(page.locator('.grabbed')).toHaveCount(0);
});

test('a focused row scrolled just out of view, still rendered, is not acted on', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  await page.keyboard.press('ArrowDown');
  const hidden = main.locator('[data-list-position="1"]');
  await expect(hidden).toHaveClass(/\bfocused\b/);

  // Within the virtual list's overscan: the row stays in the DOM.
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 500; });
  await expect(hidden).toHaveCount(1);
  const view = await main.boundingBox();
  if (!view) throw new Error('no layout');
  expect(((await hidden.boundingBox())?.y ?? 0) + 124).toBeLessThanOrEqual(view.y);

  await page.keyboard.press('Enter');
  await expect(page.locator('.grabbed')).toHaveCount(0);
  const focused = main.locator('.focused');
  await expect(focused).toHaveCount(1);
  const row = await focused.boundingBox();
  if (!row) throw new Error('no layout');
  expect(rowInView(row, view)).toBe(true);
  expect(repairedIn(events, 'channel', 'nearest')).toBe(true);
});

test('OK in edit mode with a grabbed group scrolled away brings the group back', async ({ page }) => {
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 200; i++) {
    lines.push(`#EXTINF:-1 group-title="Group ${String(i)}",Ch ${String(i)}`, `http://host/${String(i)}.m3u8`);
  }
  await routePlaylist(page, lines.join('\n'));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const groups = page.locator('#view-channels .group-list');
  for (let i = 0; i < 4 && (await groups.locator('.focused').count()) === 0; i++) {
    await page.keyboard.press('ArrowLeft');
  }
  for (let i = 0; i < 6 && !(await groups.locator('.focused').getAttribute('data-group') ?? '').startsWith('source:'); i++) {
    await page.keyboard.press('ArrowDown');
  }
  const start = groups.locator('.focused');
  await expect(start).toHaveAttribute('data-group', /^source:/);
  const key = await start.getAttribute('data-key');
  const grabbed = groups.locator(`[data-key="${String(key)}"]`);
  await page.keyboard.press('Enter');
  await expect(grabbed).toHaveClass(/\bgrabbed\b/);

  await settleVirtualScroll(page);
  await groups.evaluate((el) => { el.scrollTop = 5000; });
  await expect(grabbed).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(grabbed).toHaveClass(/\bfocused\b/);
  await expect(groups.locator('.grabbed')).toHaveCount(1);
  await expect(grabbed).toHaveClass(/\bgrabbed\b/);

  // Down only brings it back, like Up; the next Down moves it. Scroll after
  // the virtual list's own scroll settles, as a user would.
  const position = await grabbed.getAttribute('data-group-position');
  await settleVirtualScroll(page);
  await groups.evaluate((el) => { el.scrollTop = 5000; });
  await expect(grabbed).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(grabbed).toHaveClass(/\bfocused\b/);
  await expect(grabbed).toHaveAttribute('data-group-position', String(position));
  await page.keyboard.press('ArrowDown');
  await expect(grabbed).toHaveClass(/\bfocused\b/);
  await expect(grabbed).not.toHaveAttribute('data-group-position', String(position));
  await page.keyboard.press('Enter');
  await expect(page.locator('.grabbed')).toHaveCount(0);
});

test('focus resumed in edit mode is not hidden under the hints bar', async ({ page }) => {
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown');
  await expect(main.locator('[data-list-position="40"]')).toHaveClass(/\bfocused\b/);

  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 0; });
  await expect(main.locator('[data-list-position="40"]')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  const focused = main.locator('.focused');
  await expect(focused).toHaveCount(1);
  const row = await focused.boundingBox();
  const hints = await page.locator('.edit-hints').boundingBox();
  if (!row || !hints) throw new Error('no layout');
  expect(row.y + row.height).toBeLessThanOrEqual(hints.y + 1);
});

test('Up on a focused first row just out of view resumes instead of leaving the list', async ({ page }) => {
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  const row0 = main.locator('[data-list-position="0"]');
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 500; });
  await expect(row0).toHaveCount(1);

  // Up on row 0 would otherwise hand focus to the tab bar.
  await page.keyboard.press('ArrowUp');
  const focused = page.locator('#view-channels .channel-main .focused');
  await expect(focused).toHaveCount(1);
  await expect(focused).not.toHaveAttribute('data-list-position', '0');
  const view = await main.boundingBox();
  const row = await focused.boundingBox();
  if (!view || !row) throw new Error('no layout');
  expect(rowInView(row, view)).toBe(true);
});

test('OK commits a rename even after the renamed row scrolls out of view', async ({ page }) => {
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  const field = page.locator('.edit-text-input');
  await field.fill('Renamed');
  // Closing the on-screen keyboard leaves the field open but unfocused, so
  // the remote's OK reaches the list.
  await field.evaluate((el) => { (el as HTMLInputElement).blur(); });
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 500; });

  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 0; });
  await expect(main.locator('[data-list-position="0"] .channel-name')).toHaveText('Renamed');
});

test('OK on a rename whose row left the rendered list brings it back with the typed name', async ({ page }) => {
  const events: string[] = [];
  page.on('console', (msg) => events.push(msg.text()));
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  const row0 = main.locator('[data-list-position="0"]');
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  const field = page.locator('.edit-text-input');
  await field.fill('Renamed');
  await field.evaluate((el) => { (el as HTMLInputElement).blur(); });
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 3000; });
  await expect(row0).toHaveCount(0);

  await page.keyboard.press('Enter');
  await expect(row0.locator('.edit-text-input')).toHaveValue('Renamed');
  expect(events.some((text) => text.includes('event=channel_edit.rename.restored kind=channel'))).toBe(true);
  await row0.locator('.edit-text-input').evaluate((el) => { (el as HTMLInputElement).blur(); });
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(row0.locator('.channel-name')).toHaveText('Renamed');
});

test('Blue on a grabbed row scrolled out of view opens the rename on that row', async ({ page }) => {
  await routePlaylist(page, longPlaylist(300));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  await page.keyboard.press('ArrowDown');
  const row1 = main.locator('[data-list-position="1"]');
  await expect(row1).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('Enter');
  await expect(row1).toHaveClass(/\bgrabbed\b/);
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 3000; });
  await expect(row1).toHaveCount(0);

  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  await expect(row1.locator('.edit-text-input')).toHaveCount(1);
});

// Hover a row, then let the pointer leave it: the highlight hides but focus stays.
async function hoverThenLeave(el: import('@playwright/test').Locator): Promise<void> {
  await el.evaluate((node) => {
    node.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    node.dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
  });
}

test('after the pointer leaves, the first Down shows the row and the next one moves', async ({ page }) => {
  await routePlaylist(page, longPlaylist(30));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  const main = page.locator('#view-channels .channel-main');
  const row = main.locator('[data-list-position="5"]');
  await expect(row).toBeVisible();
  await hoverThenLeave(row);
  await expect(main.locator('.focused')).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await expect(row).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('ArrowDown');
  await expect(main.locator('[data-list-position="6"]')).toHaveClass(/\bfocused\b/);
});

async function hoverCenter(page: Page, selector: string): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 2 });
}

test('a hover outside the rename box lights nothing while it keeps the caret', async ({ page }) => {
  await routePlaylist(page, longPlaylist(60));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  const field = page.locator('.edit-text-input');
  await expect(field).toBeFocused();

  await hoverCenter(page, '#view-channels .edit-hints [data-key="edit:yellow"]');
  await hoverCenter(page, '#view-channels [data-list-position="3"]');
  await expect(field).toBeFocused();
  await expect(page.locator('#view-channels .focused:not(:has(.edit-text-input))')).toHaveCount(0);
});

test('Escape cancels a rename as Back does', async ({ page }) => {
  await routePlaylist(page, longPlaylist(60));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const row0 = page.locator('#view-channels .channel-main [data-list-position="0"]');
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  const field = page.locator('.edit-text-input');
  await field.fill('Renamed');

  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(page.locator('.edit-hints')).toBeVisible();
  await expect(row0.locator('.channel-name')).toHaveText('Ch 1');
});

test('a key typed into the rename box brings back its row scrolled half away', async ({ page }) => {
  await routePlaylist(page, longPlaylist(60));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await focusFirstChannelRow(page);
  const main = page.locator('#view-channels .channel-main');
  const row0 = main.locator('[data-list-position="0"]');
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  const field = page.locator('.edit-text-input');
  await expect(field).toBeFocused();
  await settleVirtualScroll(page);
  await main.evaluate((el) => { el.scrollTop = 40; });
  await settleVirtualScroll(page);
  await expect.poll(async () => {
    const [r, l] = await Promise.all([row0.boundingBox(), main.boundingBox()]);
    return !!r && !!l && rowInView(r, l);
  }).toBe(false);

  await page.keyboard.press('ArrowDown');
  await expect(field).toBeFocused();
  await expect.poll(async () => {
    const [r, l] = await Promise.all([row0.boundingBox(), main.boundingBox()]);
    return !!r && !!l && rowInView(r, l);
  }).toBe(true);
});
