import { test, expect, routeLiveManifest, SAMPLE_M3U, enterTab, liveLoaded } from './helpers';

// Seed one M3U playlist with the sample channels so the docked bar loads Guide.
async function seedM3u(page: import('@playwright/test').Page): Promise<void> {
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: SAMPLE_M3U }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'Test', url: 'http://host.example.com/playlist.m3u' },
    ]));
  });
}

test('the tab bar is docked (always visible) and offsets the content below it', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  // Always visible — no pointer reveal needed. Reduced to Guide, Settings, Search.
  await expect(page.locator('.tab-bar')).toBeVisible();
  await expect(page.locator('.tab-bar-item')).toHaveText(['Guide', 'Settings', '']);
  await expect(page.locator('.tab-bar-item[data-section="movies"]')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item[data-section="series"]')).toHaveCount(0);
  await expect(page.locator('.account-avatar')).toHaveCount(0);
  // Search is the far-right magnifier icon (no text label).
  await expect(page.locator('.tab-bar-item[data-section="search"] svg')).toBeVisible();
  // Docked → the view sits below the bar (top offset applied via the body class).
  await expect(page.locator('body.tabbar-docked')).toHaveCount(1);
});

test('the Guide sits below the docked bar, and Back from Guide invokes platformBack without opening Live', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.addInitScript(() => {
    const w = window as unknown as {
      webOS?: { platformBack?: () => void };
      __platformBackCount?: number;
    };
    w.__platformBackCount = 0;
    w.webOS = {
      platformBack: () => { w.__platformBackCount = (w.__platformBackCount ?? 0) + 1; },
    };
  });
  await page.goto('/');
  await liveLoaded(page);

  await expect(page.locator('#view-epg')).toBeVisible();
  // The guide is a section now: the bar stays docked with Guide active.
  await expect(page.locator('.tab-bar')).toBeVisible();
  await expect(page.locator('.tab-bar-item[data-section="epg"].active')).toHaveCount(1);
  const bar = (await page.locator('.tab-bar').boundingBox())!;
  const epg = (await page.locator('#view-epg .epg-view').boundingBox())!;
  expect(epg.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);

  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __platformBackCount?: number }).__platformBackCount ?? 0)).toBe(1);
  await expect(page.locator('#view-epg')).toBeVisible();
  await expect(page.locator('#view-channels')).toBeHidden();
  await expect(page.locator('.tab-bar-item[data-section="epg"].active')).toHaveCount(1);
});

test('the Settings tab opens the settings view', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  await enterTab(page, 'settings');
  await expect(page.locator('#view-settings')).toBeVisible();
});

test('the tab bar is hidden during full-screen playback', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('.tab-bar')).toBeVisible();

  // Play the focused channel; the player takes over full-screen and the bar hides.
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(page.locator('.tab-bar')).toBeHidden();
  await expect(page.locator('body.tabbar-docked')).toHaveCount(0);
});

test('the search box keeps the current view until a query is typed, then covers it', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  // Open the search box from the guide view.
  await enterTab(page, 'search');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();

  // No results view yet (no "Type to search" hint covering the content).
  await expect(page.locator('#view-search')).toBeHidden();
  await liveLoaded(page);

  // Typing shows the results view over the current one.
  await page.locator('.tab-bar-search-input').fill('Channel');
  await expect(page.locator('#view-search')).toBeVisible();

  // Clearing the box restores the underlying view.
  await page.locator('.tab-bar-search-input').fill('');
  await expect(page.locator('#view-search')).toBeHidden();
  await liveLoaded(page);
});

test('M3U-only shows a docked bar with Guide/Settings/Search only (no Movies/Series)', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  // The bar is docked with the 3-section layout.
  await expect(page.locator('.tab-bar')).toBeVisible();
  await expect(page.locator('.tab-bar-item')).toHaveText(['Guide', 'Settings', '']);
  await expect(page.locator('.tab-bar-item[data-section="movies"]')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item[data-section="series"]')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item[data-section="search"] svg')).toBeVisible();
  await expect(page.locator('body.tabbar-docked')).toHaveCount(1);

  // With no account slot the search magnifier stays flush against the bar's right edge.
  await expect(page.locator('.account-avatar')).toHaveCount(0);
  const inner = (await page.locator('.tab-bar-inner').boundingBox())!;
  const icon = (await page.locator('.tab-bar-search .search-icon').boundingBox())!;
  expect((inner.x + inner.width) - (icon.x + icon.width)).toBeLessThan(4);
});

test('stored dormant Xtream account still shows Guide/Settings/Search only (no avatar)', async ({ page }) => {
  await page.route('**/get.php*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: SAMPLE_M3U }));
  await page.route('**/xmltv.php*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: '<tv></tv>' }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'x1', name: 'X Account', url: 'http://host.example.com:8080',
        source: 'xtream', xtream: { username: 'u', password: 'p' } },
    ]));
  });
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  await expect(page.locator('.tab-bar-item')).toHaveText(['Guide', 'Settings', '']);
  await expect(page.locator('.tab-bar-item[data-section="movies"]')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item[data-section="series"]')).toHaveCount(0);
  await expect(page.locator('.account-avatar')).toHaveCount(0);
});

test('no playlist or account configured shows Guide/Settings/Search only (no Movies/Series)', async ({ page }) => {
  // Seed nothing — first run opens onboarding Settings with the bar docked.
  await page.goto('/');
  await expect(page.locator('#view-settings')).toBeVisible();

  await expect(page.locator('.tab-bar')).toBeVisible();
  await expect(page.locator('.tab-bar-item[data-section="movies"]')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item[data-section="series"]')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item')).toHaveText(['Guide', 'Settings', '']);
  await expect(page.locator('.account-avatar')).toHaveCount(0);
});

test('leaving Settings (Cancel) moves the active tab back to Guide', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  await enterTab(page, 'settings');
  await expect(page.locator('#view-settings')).toBeVisible();
  await expect(page.locator('.tab-bar-item.active')).toHaveText('Settings');

  // Cancel returns to the Guide — and the active tab follows.
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await expect(page.locator('.tab-bar-item.active')).toHaveText('Guide');
});

// Resolve a theme token to its computed rgb() through a transition-free probe.
function tokenColor(page: import('@playwright/test').Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('div');
    probe.style.color = `var(${name})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, token);
}

test('the Search magnifier rests bare and draws the focus circle on hover and D-pad focus', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  const icon = page.locator('.tab-bar-search .search-icon');
  const look = () => icon.evaluate((el) => {
    const s = getComputedStyle(el);
    return { border: s.borderTopColor, shadow: s.boxShadow, transform: s.transform };
  });
  const rest = await look();
  expect(rest.border).toBe('rgba(0, 0, 0, 0)');
  expect(rest.shadow).toBe('none');
  // Its parent must not clip the glow.
  expect(await page.locator('.tab-bar-search').evaluate((el) => getComputedStyle(el).overflow)).toBe('visible');

  const box = (await icon.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const ring = await tokenColor(page, '--focus-ring');
  await expect.poll(async () => (await look()).border).toBe(ring);
  const hover = await look();
  expect(hover.shadow).not.toBe('none');
  expect(hover.transform).toBe('none');
  await page.mouse.move(960, 1070);
  await expect.poll(async () => (await look()).shadow).toBe('none');

  // D-pad: Up onto the bar, then Right along the ring to the magnifier.
  for (let i = 0; i < 4 && !(await page.locator('.tab-bar-item.focused').count()); i++) {
    await page.keyboard.press('ArrowUp');
  }
  for (let i = 0; i < 8 && !(await icon.evaluate((el) => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(icon).toHaveClass(/focused/);
  const focusBg = await tokenColor(page, '--focus-bg');
  await expect.poll(async () => (await look()).border).toBe(focusBg);
  expect((await look()).transform).toBe('none');
});

test('a hovered text tab brightens to the active tab color', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  const color = (section: string) => page.locator(`.tab-bar-item[data-section="${section}"]`)
    .evaluate((el) => getComputedStyle(el).color);
  const active = await color('epg');
  expect(await color('settings')).not.toBe(active);
  const box = (await page.locator('.tab-bar-item[data-section="settings"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => color('settings')).toBe(active);
});

test('the open Search shows the text tabs\' accent underline under the magnifier', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  const icon = page.locator('.tab-bar-search .search-icon');
  const underline = () => icon.evaluate((el) => getComputedStyle(el, '::after').content);
  expect(await underline()).toBe('none');

  await enterTab(page, 'search');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();
  await page.mouse.move(960, 1070); // off the icon, so hover doesn't hide the underline
  await expect.poll(underline).not.toBe('none');
  expect(await icon.evaluate((el) => getComputedStyle(el, '::after').backgroundColor))
    .toBe(await tokenColor(page, '--accent'));
  // Only the straight bar: the circle's own border stays clear.
  await expect.poll(() => icon.evaluate((el) => getComputedStyle(el).borderBottomColor)).toBe('rgba(0, 0, 0, 0)');
  // The underline sits on the same baseline as the text tabs' underline.
  const iconBottom = (await icon.boundingBox())!;
  const tab = (await page.locator('.tab-bar-item[data-section="epg"]').boundingBox())!;
  expect(Math.abs((iconBottom.y + iconBottom.height) - (tab.y + tab.height))).toBeLessThanOrEqual(1.5);
});

test('switching to the D-pad drops a resting pointer\'s hover circle on the magnifier', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  const icon = page.locator('.tab-bar-search .search-icon');
  const look = () => icon.evaluate((el) => {
    const s = getComputedStyle(el);
    return { border: s.borderTopColor, shadow: s.boxShadow };
  });
  const box = (await icon.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(async () => (await look()).border).toBe(await tokenColor(page, '--focus-ring'));

  // The pointer stays put while the D-pad moves focus into the list.
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await look()).shadow).toBe('none');
  expect((await look()).border).toBe('rgba(0, 0, 0, 0)');

  // Moving the pointer brings the hover look back.
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
  await expect.poll(async () => (await look()).shadow).not.toBe('none');
});

// KeyHandler takes a pointer's first move as its resting position, so move
// twice for a hover to register.
async function pointAt(page: import('@playwright/test').Page, target: import('@playwright/test').Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('no layout');
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

function pressGreen(page: import('@playwright/test').Page): Promise<void> {
  return page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 404, bubbles: true }));
  });
}

test.describe('a pointer click on a section tab', () => {
  test('shows no ring in Guide until a key, which only reveals the entry point', async ({ page }) => {
    const events: string[] = [];
    page.on('console', (msg) => events.push(msg.text()));
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    const surface = page.locator('.epg-tl-surface');
    await expect(surface).toBeVisible();
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);

    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    const item = page.locator('#view-settings .settings-nav-item').nth(1);
    await pointAt(page, item);
    await expect(item).toHaveClass(/\bfocused\b/);

    await enterTab(page, 'epg');
    await liveLoaded(page);
    await expect(page.locator('#view-epg')).toHaveAttribute('data-ring-owner', 'deferred');
    await expect(page.locator('#view-epg .focused')).toHaveCount(0);
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused-parked\b/);

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);
    await expect(page.locator('#view-epg .focused')).toHaveCount(1);
    await expect(page.locator('#view-epg')).toHaveAttribute('data-ring-owner', '');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.tl-name.is-focused:visible')).toHaveText('Channel Two');
    await expect(page.locator('.tab-bar-item.focused')).toHaveCount(0);

    expect(events.some((text) => /event=nav\.focus\.deferred view=settings\b/.test(text))).toBe(true);
    expect(events.some((text) => /event=nav\.focus\.deferred view=epg\b/.test(text))).toBe(true);
    expect(events.some((text) =>
      /event=nav\.focus\.shown via=key action=down consumed=yes/.test(text))).toBe(true);
  });

  test('from the hovered reminder button, shows no ring in Guide until a key', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    const reminderBtn = page.locator('#view-epg .epg-reminder-entry');
    await expect(reminderBtn).toBeVisible();
    await pointAt(page, reminderBtn);

    await enterTab(page, 'epg');
    await expect(page.locator('#view-epg .focused')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#view-epg .focused')).toHaveCount(1);
  });

  test('shows no ring in the Guide until a key', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    await expect(page.locator('.epg-tl-focus')).toBeVisible();

    await enterTab(page, 'epg');
    await expect(page.locator('.epg-tl-focus')).toBeVisible();
    await expect(page.locator('#view-epg .focused')).toHaveCount(0);

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.epg-tl-focus.focused')).toHaveCount(1);
    await expect(page.locator('#view-epg .focused')).toHaveCount(1);
  });

  test('shows no ring in Settings until a key', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);

    await enterTab(page, 'settings');
    const first = page.locator('#view-settings .settings-nav-item').first();
    await expect(first).toBeVisible();
    await expect(page.locator('#view-settings .focused')).toHaveCount(0);

    await page.keyboard.press('ArrowDown');
    await expect(first).toHaveClass(/\bfocused\b/);
    await expect(page.locator('#view-settings .focused')).toHaveCount(1);
  });

  test('takes Green as the first key to show the Guide ring, not to act on it', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    await expect(page.locator('.epg-tl-focus')).toBeVisible();

    await enterTab(page, 'epg');
    await expect(page.locator('#view-epg .focused')).toHaveCount(0);
    await pressGreen(page);
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);
    await expect(page.locator('#view-epg')).toHaveAttribute('data-ring-owner', '');
    await expect(page.locator('#view-epg .focused')).toHaveCount(1);
    await expect(page.locator('#view-player')).toBeHidden();
  });
});

test('a clicked tab draws no native focus ring', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);

  // After a key press the engine draws a ring for any focused button.
  await page.keyboard.press('Shift');
  const outline = await page.locator('.tab-bar-item[data-section="epg"]').evaluate((el) => {
    (el as HTMLElement).focus();
    return getComputedStyle(el).outlineStyle;
  });
  expect(outline).toBe('none');
});

test.describe('hovering content after D-pad Up onto the tab bar', () => {
  test('hands the keys back to the Guide timeline', async ({ page }) => {
    const events: string[] = [];
    page.on('console', (msg) => events.push(msg.text()));
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    const surface = page.locator('.epg-tl-surface');
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);

    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.tab-bar-item[data-section="epg"].focused')).toHaveCount(1);

    const box = (await surface.boundingBox())!;
    await page.mouse.move(box.x + 120, box.y + 58 + 104 + 52 + 2);
    await page.mouse.move(box.x + 120, box.y + 58 + 104 + 52);
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.tab-bar-item.focused')).toHaveCount(0);
    await expect(page.locator('#view-epg')).toHaveAttribute('data-ring-owner', '');

    // Right acts in the Guide instead of switching the bar to Settings.
    await page.keyboard.press('ArrowRight');
    await liveLoaded(page);
    await expect(page.locator('#view-settings')).toBeHidden();
    await expect(page.locator('.tab-bar-item[data-section="epg"].active')).toHaveCount(1);
    await expect(page.locator('.tab-bar .focused')).toHaveCount(0);
    await expect(page.locator('#view-epg')).toHaveAttribute('data-ring-owner', '');
    expect(events.some((text) => /event=tab_bar\.blur reason=hover\b/.test(text))).toBe(true);
  });

  test('hands the keys back to Settings', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);

    // Up twice onto Guide, then Right once along the bar to Settings.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.tab-bar-item[data-section="settings"].focused')).toHaveCount(1);
    await expect(page.locator('#view-settings')).toBeVisible();
    const items = page.locator('#view-settings .settings-nav-item');

    await pointAt(page, items.nth(1));
    await expect(items.nth(1)).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.tab-bar-item.focused')).toHaveCount(0);

    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#view-settings')).toBeVisible();
    await expect(page.locator('.tab-bar-search.expanded')).toHaveCount(0);
    await expect(page.locator('.tab-bar .focused')).toHaveCount(0);
    await expect(page.locator('#view-settings')).toHaveAttribute('data-ring-owner', '');
    await expect(page.locator('#view-settings .focused')).toHaveCount(1);
  });
});

test.describe('D-pad Up in Settings', () => {
  async function openSettings(page: import('@playwright/test').Page) {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    await enterTab(page, 'settings');
    const first = page.locator('#view-settings .settings-nav-item').first();
    await page.keyboard.press('ArrowDown');
    await expect(first).toHaveClass(/\bfocused\b/);
    return first;
  }

  test('reaches the tab bar from the first category', async ({ page }) => {
    const first = await openSettings(page);

    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.tab-bar-item[data-section="settings"].focused')).toHaveCount(1);
    await expect(page.locator('#view-settings .focused')).toHaveCount(0);
    await expect(page.locator('#view-settings .dropdown.open')).toHaveCount(0);

    await page.keyboard.press('ArrowDown');
    await expect(first).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.tab-bar .focused')).toHaveCount(0);
  });

  test('reaches the tab bar from the top of the pane', async ({ page }) => {
    await openSettings(page);
    await page.keyboard.press('ArrowRight');
    const language = page.locator('#view-settings [data-dropdown-trigger]').first();
    await expect(language).toHaveClass(/\bfocused\b/);

    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.tab-bar-item[data-section="settings"].focused')).toHaveCount(1);
    await expect(page.locator('#view-settings .focused')).toHaveCount(0);
  });

  test('keeps Up inside an open dropdown', async ({ page }) => {
    await openSettings(page);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    const menu = page.locator('#view-settings .dropdown.open');
    await expect(menu).toHaveCount(1);
    const options = menu.locator('.dropdown-option');
    await options.first().evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
    await expect(options.first()).toHaveClass(/\bfocused\b/);

    await page.keyboard.press('ArrowUp');
    await expect(menu).toHaveCount(1);
    await expect(options.first()).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.tab-bar .focused')).toHaveCount(0);
  });
});

test('Up to the tab bar and back keeps unsaved Settings and their position', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'settings');

  const active = page.locator('#auto-play .toggle-option.active');
  const changed = await active.getAttribute('data-value') === 'on' ? 'off' : 'on';
  await page.locator(`#auto-play .toggle-option[data-value="${changed}"]`).click();
  await expect(active).toHaveAttribute('data-value', changed);

  // Back to the top of the pane by keys (auto-play defaults to On in M3, so clicking Off needs two Lefts past On).
  const nav = page.locator('#view-settings .settings-nav-item');
  for (let i = 0; i < 3 && !(await page.locator('#view-settings .settings-nav-item.focused').count()); i++) {
    await page.keyboard.press('ArrowLeft');
  }
  await expect(page.locator('#view-settings .settings-nav-item.focused')).toHaveCount(1);
  for (let i = 0; i < 8; i++) {
    if (await nav.first().evaluate((el) => el.classList.contains('focused'))) break;
    await page.keyboard.press('ArrowUp');
  }
  await expect(nav.first()).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('ArrowRight');
  const language = page.locator('#view-settings [data-dropdown-trigger]').first();
  await expect(language).toHaveClass(/\bfocused\b/);

  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.tab-bar-item[data-section="settings"].focused')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(language).toHaveClass(/\bfocused\b/);
  await expect(nav.first()).toHaveClass(/\bactive\b/);
  await expect(active).toHaveAttribute('data-value', changed);
});

test('a channel number that lands while the bar owns the keys still clears its readout', async ({ page }) => {
  await seedM3u(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'settings');
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels .channel-main [data-channel-index]').first()).toBeVisible();
  const committed = page.waitForEvent('console', (m) => m.text().includes('event=key.number '));
  await page.keyboard.press('2');
  await expect(page.locator('.number-entry')).toHaveClass(/\bvisible\b/);
  await enterTab(page, 'search');
  await expect(page.locator('.tab-bar-search-input')).toBeFocused();
  await committed;
  // Read at once: the readout's own fallback timer would hide it a moment later.
  expect(await page.locator('.number-entry').evaluate((el) => el.classList.contains('visible'))).toBe(false);
});

test.describe('switching sections from the bar with the D-pad', () => {
  test('Down onto Guide rings its entry point, not the bar, and never two rings', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.tl-name.is-focused:visible')).toHaveText('Channel Two');

    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.tab-bar-item[data-section="settings"]')).toHaveClass(/\bfocused\b/);
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.tab-bar-item[data-section="epg"]')).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.focused:visible')).toHaveCount(1);
    await liveLoaded(page);

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.epg-tl-focus')).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.tl-name.is-focused:visible')).toHaveText('Channel One');
    await expect(page.locator('.focused:visible')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.tl-name.is-focused:visible')).toHaveText('Channel Two');
  });

  test('a tab click between keys leaves the content dark until the next key', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    await expect(page.locator('.epg-tl-focus')).toBeVisible();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.tab-bar-item[data-section="epg"]')).toHaveClass(/\bfocused\b/);

    await enterTab(page, 'settings');
    await expect(page.locator('#view-settings')).toBeVisible();
    await expect(page.locator('.focused:visible')).toHaveCount(0);
    await expect(page.locator('#view-settings')).toHaveAttribute('data-ring-owner', 'deferred');
    await expect(page.locator('.settings-nav-band')).toHaveCSS('opacity', '0');

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#view-settings .settings-nav-item').first()).toHaveClass(/\bfocused\b/);
    await expect(page.locator('.settings-nav-band')).toHaveCSS('opacity', '1');
    await expect(page.locator('.focused:visible')).toHaveCount(1);
  });

  test('Up from a Search result reaches the box, and Down from the box returns to the results', async ({ page }) => {
    await seedM3u(page);
    await routeLiveManifest(page);
    await page.goto('/');
    await liveLoaded(page);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    for (let i = 0; i < 6 && !(await page.locator('.tab-bar-item[data-section="search"].focused').count()); i++) {
      await page.keyboard.press('ArrowRight');
    }
    await page.keyboard.press('Enter');
    const input = page.locator('.tab-bar-search-input');
    await expect(input).toBeFocused();
    await page.keyboard.type('Channel');
    const result = page.locator('#view-search [data-focusable].focused');
    await page.keyboard.press('ArrowDown');
    await expect(result).toHaveCount(1);

    await page.keyboard.press('ArrowUp');
    await expect(input).toBeFocused();
    await expect(page.locator('#view-search .focused')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(result).toHaveCount(1);
    await expect(page.locator('.focused:visible')).toHaveCount(1);
  });
});
