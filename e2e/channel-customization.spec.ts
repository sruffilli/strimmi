import {
  liveLoaded,
  test,
  expect,
  routePlaylist,
  seedPlaylist,
  readUserDataStore,
  SEARCH_M3U,
  enterTab,
  type Page,
  NOW,
  startClock,
  xmltvTime,
} from './helpers';

// Channel customization: the in-place edit mode on the Live channel list —
// reorder, hide, rename, regroup, EPG mapping — plus its Settings entry point,
// show-hidden toggle, and reset.

const RED = 403;
const GREEN = 404;
const YELLOW = 405;
const BLUE = 406;
const ENTER = 13;
const LEFT = 37;
const UP = 38;
const RIGHT = 39;
const DOWN = 40;
const BACK = 461;

function key(page: Page, keyCode: number): Promise<void> {
  return page.evaluate(
    (k) => { document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true })); },
    keyCode,
  );
}

function names(page: Page): Promise<string[]> {
  return page.locator('.channel-main .channel-name').allInnerTexts();
}

async function openChannelEditor(page: Page, expectedCount?: number): Promise<void> {
  await enterTab(page, 'settings');
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels .channel-view.editing')).toBeVisible();
  if (expectedCount !== undefined) {
    await expect(page.locator('.channel-main .channel-item')).toHaveCount(expectedCount);
  } else {
    await expect(page.locator('.channel-main .channel-item').first()).toBeVisible();
  }
}

/** Boot into the channel editor (Settings → Edit channel list) with the four-channel sample playlist. */
async function boot(page: Page): Promise<void> {
  await routePlaylist(page, SEARCH_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page, 4);
  // Seed the pointer: before its first move, a mouseover can't be told
  // from content sliding under it, so it is ignored after a key.
  await page.mouse.move(1, 1);
}

/** Move focus onto a channel row by pointer, as the Magic Remote would. */
async function focusChannel(page: Page, index: number): Promise<void> {
  await page.locator('.channel-main .channel-item').nth(index).hover();
  await expect(page.locator('.channel-main .channel-item').nth(index)).toHaveClass(/focused/);
}

test('Edit channel list opens edit mode and shows the color-key hints; yellow leaves to Settings', async ({ page }) => {
  await boot(page);
  await expect(page.locator('.edit-hints')).toBeVisible();

  await key(page, YELLOW);
  await expect(page.locator('.edit-hints')).toHaveCount(0);
  await expect(page.locator('#view-settings')).toBeVisible();
});

test('the edit toolbar buttons use the app font, like the hints beside them', async ({ page }) => {
  await boot(page);
  const fonts = await page.locator('.edit-hints').evaluate(toolbar => ({
    label: getComputedStyle(toolbar.querySelector('span.edit-hint')!).fontFamily,
    buttons: Array.from(toolbar.querySelectorAll('button.edit-action'), b => getComputedStyle(b).fontFamily),
  }));
  expect(fonts.buttons.length).toBeGreaterThan(0);
  for (const font of fonts.buttons) expect(font).toBe(fonts.label);
});

test('the edit toolbar fits one row in every locale at text sizes 100 and 150', async ({ page }) => {
  await boot(page);
  const locales = ['en', 'de', 'es', 'fr', 'it', 'pl', 'pt-BR', 'ru', 'tr', 'uk', 'zh-CN'];

  for (const size of ['100', '150']) {
    for (const locale of locales) {
      await page.evaluate(([value, textSize]) => {
        localStorage.setItem('iptv_locale', JSON.stringify(value));
        localStorage.setItem('iptv_text_size', JSON.stringify(textSize));
      }, [locale, size]);
      await page.reload();
      await liveLoaded(page);
      await openChannelEditor(page, 4);

      const at = `${locale} at ${size}`;
      const layout = await page.locator('.edit-hints').evaluate((toolbar) => {
        const children = Array.from(toolbar.children)
          .filter(child => getComputedStyle(child).position !== 'absolute');
        const last = children[children.length - 1]?.getBoundingClientRect();
        const bounds = toolbar.getBoundingClientRect();
        const middles = children.map((child) => {
          const box = child.getBoundingClientRect();
          return (box.top + box.bottom) / 2;
        });
        return {
          overflow: toolbar.scrollWidth - toolbar.clientWidth,
          contentRight: last?.right ?? 0,
          availableRight: bounds.right - parseFloat(getComputedStyle(toolbar).paddingRight),
          rowSpread: Math.max(...middles) - Math.min(...middles),
          expanded: !!toolbar.querySelector('[data-epg-action]')
            && !!toolbar.querySelector('[data-epg-offset-action]'),
          folded: !!toolbar.querySelector('[data-epg-menu]'),
        };
      });
      expect(layout.overflow, at).toBeLessThanOrEqual(0);
      expect(layout.contentRight, at).toBeLessThanOrEqual(layout.availableRight + 1);
      expect(layout.rowSpread, `${at} keeps one row`).toBeLessThanOrEqual(1);
      // Both EPG actions stay on the bar, or fold into its EPG menu.
      expect(layout.expanded !== layout.folded, at).toBe(true);
      if (size === '100' && locale === 'en') expect(layout.expanded, at).toBe(true);
    }
  }
});

test('the edit toolbar keeps both EPG actions on the bar where they fit', async ({ page }) => {
  await boot(page);
  // Wide locales or larger text sizes fold the EPG actions into the EPG menu;
  // en at 100 always fits expanded.
  await expect(page.locator('.edit-hints [data-epg-action]')).toBeVisible();
  await expect(page.locator('.edit-hints [data-epg-offset-action]')).toBeVisible();
  await expect(page.locator('.edit-hints [data-epg-menu]')).toHaveCount(0);
});

test('a folded toolbar reaches both EPG actions through its EPG menu by keys', async ({ page }) => {
  await startClock(page);
  const now = NOW.getTime();
  await page.addInitScript(() => {
    localStorage.setItem('iptv_locale', JSON.stringify('ru'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await routePlaylist(page, SEARCH_M3U.replace('#EXTM3U', '#EXTM3U url-tvg="http://host/guide.xml"'));
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="guide-alpha"><display-name>Alpha News</display-name></channel>
<programme channel="guide-alpha" start="${xmltvTime(new Date(now - 3_600_000))}"
           stop="${xmltvTime(new Date(now + 3_600_000))}">
  <title>Alpha Programme</title>
</programme>
</tv>`,
  }));
  await seedPlaylist(page);
  const guideResponse = page.waitForResponse('**/guide.xml');
  await page.goto('/');
  await guideResponse;
  await liveLoaded(page);
  await openChannelEditor(page, 4);
  await page.mouse.move(1, 1);

  const button = page.locator('.edit-hints [data-epg-menu]');
  await expect(button).toBeVisible();
  await expect(page.locator('.edit-hints [data-epg-action]')).toHaveCount(0);
  await focusChannel(page, 0);
  await key(page, ENTER);
  await expect(page.locator('.channel-main .channel-item').first()).toHaveClass(/grabbed/);

  // OK opens the menu on its first action; Up and Down stay inside it.
  const menu = page.locator('.edit-epg-menu');
  const mapping = menu.locator('[data-epg-action]');
  const offset = menu.locator('[data-epg-offset-action]');
  await button.hover();
  await expect(button).toHaveClass(/focused/);
  await page.mouse.move(1, 1);
  await key(page, ENTER);
  await expect(menu).toBeVisible();
  await expect(mapping).toHaveClass(/focused/);
  await expect(page.locator('[data-focus-scope="live.channels:epg-menu"]')).toHaveCount(1);
  // Above its button, on the button's left edge, in every engine.
  const place = await page.evaluate(() => {
    const opener = document.querySelector('.edit-hints [data-epg-menu]')!.getBoundingClientRect();
    const box = document.querySelector('.edit-epg-menu')!.getBoundingClientRect();
    const bar = document.querySelector('.edit-hints')!.getBoundingClientRect();
    return { left: box.left - opener.left, bottom: box.bottom, barTop: bar.top };
  });
  expect(Math.abs(place.left)).toBeLessThanOrEqual(1);
  expect(place.bottom).toBeLessThanOrEqual(place.barTop);
  await key(page, UP);
  await expect(mapping).toHaveClass(/focused/);
  await key(page, DOWN);
  await expect(offset).toHaveClass(/focused/);
  await key(page, DOWN);
  await expect(offset).toHaveClass(/focused/);
  await key(page, LEFT);
  await key(page, RED);
  await expect(offset).toHaveClass(/focused/);
  await expect(page.locator('.group-picker')).toHaveCount(0);

  // Back closes it onto its button.
  await key(page, BACK);
  await expect(menu).toHaveCount(0);
  await expect(button).toHaveClass(/focused/);
  await expect(page.locator('.channel-view.editing')).toHaveCount(1);

  await key(page, ENTER);
  await expect(mapping).toHaveClass(/focused/);
  await key(page, ENTER);
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.epg-mapping-search')).toBeFocused();
  await key(page, BACK);
  await expect(page.locator('.epg-mapping-picker')).toHaveCount(0);

  await button.hover();
  await page.mouse.move(1, 1);
  await key(page, ENTER);
  await key(page, DOWN);
  await key(page, ENTER);
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.epg-offset-current')).toBeVisible();
  await key(page, RIGHT);
  await expect(page.locator('.channel-main .channel-item').first()
    .locator('.epg-offset-badge')).toBeVisible();
  await key(page, BACK);
  await expect(page.locator('.epg-offset-picker')).toHaveCount(0);

  // A click outside the menu only closes it.
  await button.click();
  await expect(menu).toBeVisible();
  await page.locator('.channel-main .channel-item').nth(2).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.channel-main .channel-item').first()).toHaveClass(/grabbed/);
});

test('the EPG menu closes on Yellow, on a click outside the list, and on a section switch', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('iptv_locale', JSON.stringify('ru'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await boot(page);
  const button = page.locator('.edit-hints [data-epg-menu]');
  const menu = page.locator('.edit-epg-menu');

  // Yellow ends edit mode, returning to Settings.
  await button.click();
  await expect(menu).toBeVisible();
  await key(page, YELLOW);
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.channel-view.editing')).toHaveCount(0);
  await expect(page.locator('#view-settings')).toBeVisible();

  // A click outside the channel list closes it.
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels .channel-view.editing')).toBeVisible();
  await button.click();
  await expect(menu).toBeVisible();
  await page.locator('.tab-bar').click({ position: { x: 4, y: 4 } });
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.channel-view.editing')).toHaveCount(1);

  // Leaving the section closes it with edit mode.
  await button.click();
  await expect(menu).toBeVisible();
  await page.locator('.tab-bar-item[data-section="epg"]').click();
  await expect(menu).toHaveCount(0);
  await liveLoaded(page);
  await expect(page.locator('.channel-view.editing')).toHaveCount(0);
});

test('back leaves edit mode and returns to Settings', async ({ page }) => {
  await boot(page);
  await expect(page.locator('.edit-hints')).toBeVisible();

  await key(page, BACK);
  await expect(page.locator('.edit-hints')).toHaveCount(0);
  await expect(page.locator('#view-settings')).toBeVisible();
});

test('grab and move reorders a channel, and the order survives a reload', async ({ page }) => {
  await boot(page);
  expect(await names(page)).toEqual(['Alpha News', 'Beta News', 'Alpha Movies', 'Delta Sports']);

  await focusChannel(page, 3);
  await key(page, ENTER);
  await expect(page.locator('.channel-main .channel-item').nth(3)).toHaveClass(/grabbed/);

  await key(page, UP);
  await key(page, UP);
  await key(page, UP);
  expect(await names(page)).toEqual(['Delta Sports', 'Alpha News', 'Beta News', 'Alpha Movies']);

  // Dropping keeps the row where it was moved to.
  await key(page, ENTER);
  await expect(page.locator('.grabbed')).toHaveCount(0);

  await page.reload();
  await liveLoaded(page);
  await openChannelEditor(page, 4);
  expect(await names(page)).toEqual(['Delta Sports', 'Alpha News', 'Beta News', 'Alpha Movies']);
  // Channel numbers follow the custom order.
  await expect(page.locator('.channel-main .channel-item').first()).toContainText('1');
});

test('green hides a channel in edit mode, and the hidden state survives a reload', async ({ page }) => {
  await boot(page);

  await focusChannel(page, 1);
  await key(page, ENTER);
  await key(page, GREEN);
  // Hidden channels stay listed while editing, marked, so they can be brought back.
  await expect(page.locator('.channel-main .channel-item')).toHaveCount(4);
  await expect(page.locator('.channel-main .channel-item').nth(1)).toHaveClass(/hidden-entry/);

  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Alpha News', 'Alpha Movies', 'Delta Sports']);

  await page.reload();
  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Alpha News', 'Alpha Movies', 'Delta Sports']);
});

test('a pointer drag in edit mode reorders channels, even released off the list', async ({ page }) => {
  await boot(page);
  const rows = page.locator('.channel-main .channel-item');
  const before = await names(page);
  const center = async (index: number): Promise<{ x: number; y: number }> => {
    const box = await rows.nth(index).boundingBox();
    if (!box) throw new Error('no layout');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  const from = await center(2);
  await page.mouse.move(from.x + 2, from.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const to = await center(0);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await expect(rows.first()).toHaveClass(/grabbed/);
  await page.mouse.move(1, 1, { steps: 4 });
  await page.mouse.up();

  await expect(page.locator('.channel-main .grabbed')).toHaveCount(0);
  expect(await names(page)).toEqual([before[2], before[0], before[1], before[3]]);
});

test('a pointer drag lands above the row it reaches after the grabbed row scrolled away', async ({ page }) => {
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 70; i++) {
    lines.push(`#EXTINF:-1 group-title="Alpha",Ch ${String(i)}`, `http://host/${String(i)}.m3u8`);
  }
  await routePlaylist(page, lines.join('\n'));
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  const main = page.locator('#view-channels .channel-main');
  const row = (position: number) => main.locator(`[data-list-position="${String(position)}"]`);
  await expect(row(0)).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(page.locator('.edit-hints')).toBeVisible();

  // Row 40 near the bottom of the list, so the wheel brings row 2 in view.
  const pitch = await main.evaluate((el) => {
    const rows = el.querySelectorAll<HTMLElement>('[data-list-position]');
    return rows[1].offsetTop - rows[0].offsetTop;
  });
  await main.evaluate((el, step) => { el.scrollTop = 43 * step - el.clientHeight; }, pitch);
  await expect(row(40)).toBeVisible();
  await expect(row(39)).toBeVisible();
  const center = async (position: number): Promise<{ x: number; y: number }> => {
    const box = await row(position).boundingBox();
    if (!box) throw new Error('no layout');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  const from = await center(40);
  await page.mouse.move(from.x + 2, from.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const up = await center(39);
  await page.mouse.move(up.x, up.y, { steps: 4 });
  await expect(row(39)).toHaveClass(/\bgrabbed\b/);
  await expect(row(39).locator('.channel-name')).toHaveText('Ch 41');

  // Wheel over the list's side padding, which hovers no row.
  const list = await main.boundingBox();
  if (!list) throw new Error('no layout');
  await page.mouse.move(list.x + list.width - 4, up.y);
  await page.mouse.wheel(0, -35 * pitch);
  await expect(row(2)).toBeVisible();
  await expect.poll(async () => {
    const b = await row(2).boundingBox();
    return !!b && b.y >= list.y && b.y + b.height <= list.y + list.height;
  }).toBe(true);
  await expect(main.locator('.grabbed')).toHaveCount(0);

  const to = await center(2);
  await page.mouse.move(to.x, to.y, { steps: 2 });
  await expect(row(2)).toHaveClass(/\bgrabbed\b/);
  await page.mouse.up();

  await expect(main.locator('.grabbed')).toHaveCount(0);
  await expect(row(2).locator('.channel-name')).toHaveText('Ch 41');
  await expect(row(3).locator('.channel-name')).toHaveText('Ch 3');
});

test('a click in edit mode that wobbles slightly does not reorder', async ({ page }) => {
  await boot(page);
  const rows = page.locator('.channel-main .channel-item');
  const before = await names(page);
  const upper = await rows.nth(1).boundingBox();
  if (!upper) throw new Error('no layout');
  const x = upper.x + upper.width / 2;
  const from = upper.y + upper.height / 2;
  const to = from + 6;
  // Stay under DRAG_START_DISTANCE (8px) and inside the row.
  expect(to - from).toBeLessThan(8);

  await page.mouse.move(x + 2, from);
  await page.mouse.move(x, from);
  await expect(rows.nth(1)).toHaveClass(/\bfocused\b/);
  await page.mouse.down();
  await page.mouse.move(x, to);
  await page.mouse.up();

  // The click is OK on the row under the pointer: it grabs, not moves, it.
  await expect(page.locator('.channel-main .grabbed')).toHaveCount(1);
  expect(await names(page)).toEqual(before);
});

test('leaving edit mode through the tab bar keeps hidden channels out of Search', async ({ page }) => {
  await boot(page);
  await focusChannel(page, 1);
  await key(page, ENTER);
  await key(page, GREEN);
  await expect(page.locator('.channel-main .channel-item').nth(1)).toHaveClass(/hidden-entry/);

  await enterTab(page, 'search');
  await page.locator('.tab-bar-search-input').fill('Beta News');

  await expect(page.locator('.search-channel-tile')).toHaveCount(0);
  await expect(page.locator('.edit-hints')).toHaveCount(0);
});

test('blue renames a channel, and an empty rename restores the source name', async ({ page }) => {
  await boot(page);
  await focusChannel(page, 0);
  await key(page, ENTER);

  await key(page, BLUE);
  await page.locator('.edit-text-input').fill('My Channel');
  await page.keyboard.press('Enter');
  await expect(page.locator('.channel-main .channel-name').first()).toHaveText('My Channel');
  // The source name stays visible while editing so the origin is still clear.
  await expect(page.locator('.channel-main .channel-item').first()
    .locator('.channel-source-name')).toContainText('Alpha News');
  await expect.poll(async () => {
    const records = await readUserDataStore<{ name?: string }>(page, 'channel-state');
    return records.some(record => record.value.name === 'My Channel');
  }).toBe(true);

  await page.reload();
  await liveLoaded(page);
  await openChannelEditor(page, 4);
  await expect(page.locator('.channel-main .channel-name').first()).toHaveText('My Channel');

  await focusChannel(page, 0);
  await key(page, ENTER);
  await key(page, BLUE);
  await page.locator('.edit-text-input').fill('');
  await page.keyboard.press('Enter');
  await expect(page.locator('.channel-main .channel-name').first()).toHaveText('Alpha News');
});

test('a renamed channel is escaped, not executed', async ({ page }) => {
  await boot(page);
  await focusChannel(page, 0);
  await key(page, ENTER);
  await key(page, BLUE);
  await page.locator('.edit-text-input').fill('<img src=x onerror="window.__xssfired=true">');
  await key(page, ENTER);

  await expect(page.locator('.channel-main .channel-name').first())
    .toContainText('<img src=x onerror=');
  await expect(page.locator('.channel-main img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xssfired?: boolean }).__xssfired))
    .toBeUndefined();
});

test('back cancels an open rename without changing the name', async ({ page }) => {
  await boot(page);
  await focusChannel(page, 0);
  await key(page, ENTER);
  await key(page, BLUE);
  await page.locator('.edit-text-input').fill('Discarded');

  await key(page, BACK);
  await expect(page.locator('.edit-text-input')).toHaveCount(0);
  await expect(page.locator('.channel-main .channel-name').first()).toHaveText('Alpha News');
  // Still editing — one back closes the field, not the mode.
  await expect(page.locator('.edit-hints')).toBeVisible();
});

test('maps a channel to an XMLTV entry and keeps the override after reload', async ({ page }) => {
  await startClock(page);
  const now = NOW.getTime();
  const playlist = SEARCH_M3U.replace('#EXTM3U', '#EXTM3U url-tvg="http://host/guide.xml"');
  const guideChannels = Array.from({ length: 120 }, (_, index) => {
    const number = String(index + 1).padStart(3, '0');
    return `<channel id="guide-${number}"><display-name>Guide ${number}</display-name></channel>`;
  }).join('\n');
  await routePlaylist(page, playlist);
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="guide-beta"><display-name>Guide Beta</display-name></channel>
${guideChannels}
<programme channel="guide-beta" start="${xmltvTime(new Date(now - 86_400_000))}"
           stop="${xmltvTime(new Date(now + 86_400_000))}">
  <title>Beta Programme</title>
</programme>
</tv>`,
  }));
  await seedPlaylist(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_epg_offsets', JSON.stringify({
      'http://host/guide.xml': 60,
    }));
  });
  const guideResponse = page.waitForResponse('**/guide.xml');
  await page.goto('/');
  await guideResponse;
  await liveLoaded(page);
  await openChannelEditor(page, 4);

  await focusChannel(page, 0);
  await key(page, ENTER);
  await page.locator('[data-epg-action]').click();
  const search = page.locator('.epg-mapping-search');
  await expect(search).toBeVisible();
  await search.fill('');
  const mappingList = page.locator('.epg-mapping-list');
  expect(await mappingList.locator('[data-epg-position]').count()).toBeLessThan(20);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-epg-position="1"]')).toBeFocused();
  await mappingList.hover();
  await page.mouse.wheel(0, 10000);
  await expect(mappingList).toContainText('Guide 120');
  const scrollState = await mappingList.evaluate((element) => {
    const focused = document.activeElement as HTMLElement | null;
    return {
      scrollTop: element.scrollTop,
      maxScrollTop: element.scrollHeight - element.clientHeight,
      focusedTop: focused?.offsetTop ?? -1,
      focusedBottom: (focused?.offsetTop ?? -1) + (focused?.offsetHeight ?? 0),
      viewportBottom: element.scrollTop + element.clientHeight,
    };
  });
  expect(scrollState.scrollTop).toBe(scrollState.maxScrollTop);
  expect(scrollState.focusedTop).toBeGreaterThanOrEqual(scrollState.scrollTop);
  expect(scrollState.focusedBottom).toBeLessThanOrEqual(scrollState.viewportBottom);
  expect(await mappingList.locator('[data-epg-position]').count()).toBeLessThan(20);
  await search.fill('Guide Beta');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-epg-position="0"]')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(search).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-epg-channel]').filter({ hasText: 'Guide Beta' })).toBeFocused();
  const mappingReload = page.waitForResponse('**/guide.xml');
  await page.keyboard.press('Enter');
  await mappingReload;
  await expect(page.locator('.channel-main .channel-item').first()
    .locator('.epg-mapped-badge')).toHaveText('EPG mapped');
  await expect.poll(async () => {
    const records = await readUserDataStore<{ epgChannelId?: string }>(page, 'channel-state');
    return records.some(record => record.value.epgChannelId?.endsWith('::guide-beta'));
  }).toBe(true);

  await page.locator('[data-epg-offset-action]').click();
  await expect(page.locator('.epg-offset-current')).toHaveText('+1 h');
  const offsetLayout = await page.locator('.channel-epg-offset-controls')
    .evaluate((controls) => {
    const elements = Array.from(controls.querySelectorAll('button'));
    const buttons = elements.map(button => button.getBoundingClientRect());
    const bounds = controls.getBoundingClientRect();
    return {
      heights: elements.map(button => button.offsetHeight),
      buttonsCenter: Math.round((buttons[0].left + buttons[2].right) / 2),
      controlsCenter: Math.round((bounds.left + bounds.right) / 2),
    };
  });
  expect(offsetLayout.heights).toEqual([54, 54, 54]);
  expect(offsetLayout.buttonsCenter).toBeCloseTo(offsetLayout.controlsCenter, 0);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.epg-offset-current')).toHaveText('+1 h 15 min');
  await expect(page.locator('.channel-main .channel-item').first()
    .locator('.epg-offset-badge')).toContainText('+1 h 15 min');
  await expect.poll(async () => {
    const records = await readUserDataStore<{
      epgOffsetDeltaMinutes?: number;
    }>(page, 'channel-state');
    return records.some(record => record.value.epgOffsetDeltaMinutes === 15);
  }).toBe(true);
  await key(page, BACK);

  await page.reload();
  await liveLoaded(page);
  await openChannelEditor(page, 4);
  await focusChannel(page, 0);
  await key(page, ENTER);
  await expect(page.locator('.channel-main .channel-item').first()
    .locator('.epg-mapped-badge')).toHaveText('EPG mapped');
  await page.locator('[data-epg-action]').click();
  await expect(page.locator('[data-epg-channel]').filter({ hasText: 'Guide Beta' }))
    .toHaveClass(/active/);
  await key(page, BACK);
  await page.locator('[data-epg-offset-action]').click();
  await expect(page.locator('.epg-offset-current')).toHaveText('+1 h 15 min');
  await expect(page.locator('.channel-main .channel-item').first()
    .locator('.epg-offset-badge')).toContainText('+1 h 15 min');

  for (const locale of ['en', 'de', 'es', 'fr', 'it', 'pt-BR', 'ru', 'uk', 'zh-CN']) {
    await page.evaluate(value => {
      localStorage.setItem('iptv_locale', JSON.stringify(value));
    }, locale);
    await page.reload();
    await liveLoaded(page);
    await openChannelEditor(page, 4);
    await focusChannel(page, 0);
    await key(page, ENTER);
    const offsetBtn = page.locator('[data-epg-offset-action]');
    if (!(await offsetBtn.isVisible())) {
      await page.locator('[data-epg-menu]').click();
    }
    await offsetBtn.click();

    const localizedLayout = await page.locator('.epg-offset-picker').evaluate((picker) => {
      const source = picker.querySelector<HTMLElement>('.channel-epg-offset-source')!;
      const controls = picker.querySelector<HTMLElement>('.channel-epg-offset-controls')!;
      const buttons = Array.from(controls.querySelectorAll('button'));
      const first = buttons[0].getBoundingClientRect();
      const last = buttons[buttons.length - 1].getBoundingClientRect();
      const bounds = controls.getBoundingClientRect();
      const pickerBounds = picker.getBoundingClientRect();
      const pickerStyle = getComputedStyle(picker);
      const pickerLeft = pickerBounds.left + parseFloat(pickerStyle.paddingLeft);
      const pickerRight = pickerBounds.right - parseFloat(pickerStyle.paddingRight);
      return {
        sourceFits: source.scrollWidth <= source.clientWidth,
        sourceWidth: source.offsetWidth,
        controlsFit: first.left >= pickerLeft - 1 && last.right <= pickerRight + 1,
        whiteSpace: getComputedStyle(source).whiteSpace,
        heights: buttons.map(button => button.offsetHeight),
        buttonsCenter: Math.round((first.left + last.right) / 2),
        controlsCenter: Math.round((bounds.left + bounds.right) / 2),
      };
    });
    expect(localizedLayout.sourceFits, locale).toBe(true);
    expect(localizedLayout.sourceWidth, locale).toBeLessThan(440);
    expect(localizedLayout.controlsFit, locale).toBe(true);
    expect(localizedLayout.whiteSpace, locale).toBe('nowrap');
    expect(localizedLayout.heights, locale).toEqual([54, 54, 54]);
    expect(localizedLayout.buttonsCenter, locale)
      .toBeCloseTo(localizedLayout.controlsCenter, 0);
  }
});

test('red moves a channel into another group', async ({ page }) => {
  await boot(page);
  await focusChannel(page, 0);
  await key(page, ENTER);

  await key(page, RED);
  await expect(page.locator('.group-picker')).toBeVisible();
  await page.locator('.group-picker-option[data-group-choice="Sports"]').hover();
  await key(page, ENTER);
  await expect(page.locator('.group-picker')).toHaveCount(0);

  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await page.locator('[data-epg-pill="source:Sports"]').click();
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Alpha News', 'Delta Sports']);
  await page.locator('[data-epg-pill="source:News"]').click();
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Beta News']);
});

test('red can place a channel in a new custom group', async ({ page }) => {
  await boot(page);
  await focusChannel(page, 0);
  await key(page, ENTER);

  await key(page, RED);
  await page.locator('.group-picker-option[data-group-choice="new"]').hover();
  await key(page, ENTER);
  await page.locator('.edit-text-input').fill('Favorites Plus');
  await key(page, ENTER);

  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await expect(page.locator('[data-epg-pill="source:Favorites Plus"]')).toBeVisible();
  await page.locator('[data-epg-pill="source:Favorites Plus"]').click();
  await expect(page.locator('#view-epg .tl-name:visible')).toHaveText(['Alpha News']);
});

test('a group row can be reordered, renamed, and hidden', async ({ page }) => {
  await boot(page);

  // Reorder: grab Sports (last source group) and move it above Entertainment.
  await page.locator('[data-group="source:Sports"]').hover();
  await key(page, ENTER);
  await key(page, UP);
  const groups = page.locator('.group-item[data-group^="source:"] .group-name');
  await expect(groups).toHaveText(['News', 'Sports', 'Entertainment']);
  await key(page, ENTER);

  // Rename: the label changes, the channels stay in the group.
  await page.locator('[data-group="source:News"]').hover();
  await key(page, ENTER);
  await key(page, BLUE);
  await page.locator('.edit-text-input').fill('Headlines');
  await key(page, ENTER);
  await expect(page.locator('[data-group="source:Headlines"]')).toBeVisible();

  // Hide: every channel of the group drops out once edit mode ends.
  await page.locator('[data-group="source:Headlines"]').hover();
  await key(page, GREEN);
  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Alpha Movies', 'Delta Sports']);
});

test('Settings enters edit mode, reveals hidden channels, and resets everything', async ({ page }) => {
  await boot(page);

  // Hide one channel, then leave edit mode back to Settings.
  await focusChannel(page, 1);
  await key(page, ENTER);
  await key(page, GREEN);
  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('[data-settings-target="sources"]').click();
  await expect(page.locator('#channel-customization-settings')).toBeVisible();

  // Show hidden reveals the hidden channel in Guide.
  await page.locator('#show-hidden [data-value="on"]').click();
  await page.locator('#save-settings').click();
  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-name:visible')).toHaveCount(4);

  // Reset clears the customization after a confirmation.
  await enterTab(page, 'settings');
  await page.locator('[data-settings-target="sources"]').click();
  await page.locator('#reset-customization').click();
  await expect(page.locator('.confirmation-prompt')).toBeVisible();
  await page.locator('.confirmation-btn').first().click();
  await page.locator('#save-settings').click();
  await liveLoaded(page);
  await openChannelEditor(page, 4);
  await expect(page.locator('.channel-main .hidden-entry')).toHaveCount(0);
});

test('the Settings edit-channel-list button opens the channel editor in edit mode', async ({ page }) => {
  await routePlaylist(page, SEARCH_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'settings');
  await page.locator('[data-settings-target="sources"]').click();
  await page.locator('#edit-channel-list').click();

  await expect(page.locator('#view-channels')).toBeVisible();
  await expect(page.locator('.edit-hints')).toBeVisible();
});
