import {
  dismissPlayerOsd,
  liveLoaded,
  test,
  expect,
  enterTab,
  neuterVideo,
  readUserDataStore,
  routeLiveManifest,
  routePlaylist,
  seedPlaylist,
  scrollAndRender,
} from './helpers';
import type { Page } from '@playwright/test';

async function openManagerWithNewPin(page: Page): Promise<void> {
  await neuterVideo(page);
  await routePlaylist(page);
  await routeLiveManifest(page);
  await seedPlaylist(page);
  await page.goto('/');

  await enterTab(page, 'settings');
  await expect(page.locator('#manage-parental-controls')).toHaveText('Turn on');
  await expect(page.locator('.parental-entry-title .parental-entry-status')).toHaveText('Off');
  await page.locator('#manage-parental-controls').click();

  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt).toBeVisible();
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt.locator('h2')).toContainText('Confirm');
  await prompt.locator('.parental-pin-input').fill('1234');

  await expect(page.locator('#view-parental-controls')).toBeVisible();
}

async function routeLiveCatalog(
  page: Page,
  channels: Array<{ name: string; group: string }>,
): Promise<void> {
  const m3u = ['#EXTM3U', ...channels.map((ch, i) =>
    `#EXTINF:-1 tvg-id="c${String(i)}" group-title="${ch.group}",${ch.name}\nhttp://streams.example.com/c${String(i)}.m3u8`)].join('\n');
  await routePlaylist(page, m3u);
  await seedPlaylist(page);
}

async function createPinFromSettings(page: Page): Promise<void> {
  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt.locator('h2')).toContainText('Confirm');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(page.locator('#view-parental-controls')).toBeVisible();
}

async function chooseOption(page: Page, id: string, value: string): Promise<void> {
  await page.locator('[data-parental-tab="options"]').click();
  await page.locator(`#${id} [data-value="${value}"]`).click();
  await expect(page.locator(`#${id} .active`)).toHaveAttribute('data-value', value);
}

// Leaving the manager starts an unlock session; "Once" leaves content locked.
// Hide mode disables "Once", so lock again from the tab bar instead.
async function leaveLocked(page: Page): Promise<void> {
  await page.locator('[data-parental-tab="options"]').click();
  if (await page.locator('#parental-duration [data-value="once"]').isDisabled()) {
    await page.locator('[data-parental-back]').click();
    await page.locator('.tab-bar [data-lock-now]').click();
    await expect(page.locator('.tab-bar [data-lock-now]')).toHaveCount(0);
    return;
  }
  await chooseOption(page, 'parental-duration', 'once');
  await page.locator('[data-parental-back]').click();
}

test('disables Turn on where the PIN cannot be stored', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window.crypto, 'subtle', { configurable: true, get: () => undefined });
  });
  await neuterVideo(page);
  await routePlaylist(page);
  await seedPlaylist(page);
  await page.goto('/');
  await enterTab(page, 'settings');

  const turnOn = page.locator('#manage-parental-controls');
  await expect(turnOn).toBeDisabled();
  await expect(turnOn).not.toHaveAttribute('data-focusable', /.*/);
  await expect(turnOn.locator('xpath=following-sibling::div[contains(@class,"settings-item-hint")]'))
    .toHaveText("Parental controls aren't available on this device.");
  await turnOn.click({ force: true });
  await expect(page.locator('.parental-pin-prompt')).toBeHidden();
});

async function clickTimelineRow(page: Page, name: string): Promise<void> {
  const row = page.locator('#view-epg .tl-row').filter({ hasText: name });
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  // Left channel column delegates to .epg-tl-surface and plays live directly.
  await page.mouse.click(box.x + 120, box.y + box.height / 2);
}

test('protects a live group and unlocks deferred playback with the PIN', async ({ page }) => {
  await openManagerWithNewPin(page);
  const prompt = page.locator('.parental-pin-prompt');
  const news = page.locator('[data-parental-group]').filter({ hasText: 'News' });
  await expect(news).toBeVisible();
  await news.click();
  await expect(news).toContainText('Locked');

  await leaveLocked(page);
  await enterTab(page, 'epg');
  await clickTimelineRow(page, 'Channel One');

  await expect(prompt).toBeVisible();
  await liveLoaded(page);
  await prompt.locator('.parental-pin-input').fill('0000');
  await expect(prompt.locator('.parental-pin-error')).toContainText('Incorrect');

  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt).toBeHidden();
  await expect(page.locator('#view-player')).toBeVisible();
});

test('a source added after turning on stays locked until the manager opens it', async ({ page }) => {
  await openManagerWithNewPin(page);
  await leaveLocked(page);
  await page.route('**/second.m3u', route => route.fulfill({
    status: 200,
    contentType: 'application/x-mpegurl',
    body: '#EXTM3U\n#EXTINF:-1 group-title="Kids",Channel Three\nhttp://streams.example.com/three.m3u8',
  }));

  await enterTab(page, 'settings');
  await page.locator('#add-playlist').click();
  // Clicked as a viewer would, so the ring moves with the caret: fill()
  // alone moves only the caret, leaving two rings on screen.
  await page.locator('.playlist-name').last().click();
  await page.locator('.playlist-name').last().fill('Second');
  await page.locator('.playlist-url').last().click();
  await page.locator('.playlist-url').last().fill('http://host.example.com/second.m3u');
  await page.locator('.playlist-url').last().blur();
  await page.evaluate(() => {
    document.getElementById('save-settings')!
      .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
  });
  await page.keyboard.press('Enter');

  const prompt = page.locator('.parental-pin-prompt');
  const channel = (name: string) =>
    page.locator('#view-epg .tl-row').filter({ hasText: name });
  await expect(channel('Channel Three')).toBeVisible();
  await clickTimelineRow(page, 'Channel Three');
  await expect(prompt).toBeVisible();
  await prompt.locator('[data-pin-action="cancel"]').click();
  await expect(prompt).toBeHidden();
  await clickTimelineRow(page, 'Channel One');
  await expect(page.locator('#view-player')).toBeVisible();
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');

  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  await prompt.locator('.parental-pin-input').fill('1234');
  const view = page.locator('#view-parental-controls');
  const second = view.locator('[data-parental-source]').filter({ hasText: 'Second' });
  await expect(second).toContainText('1 locked');
  await second.click();
  const kids = view.locator('[data-parental-group]').filter({ hasText: 'Kids' });
  await expect(kids).toContainText('Locked');
  await kids.click();
  await expect(kids).toContainText('Not locked');
});

test('channels hidden from the list are locked with their source', async ({ page }) => {
  await neuterVideo(page);
  await routePlaylist(page);
  await routeLiveManifest(page);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  const pressKey = (keyCode: number) => page.evaluate(
    k => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true })),
    keyCode,
  );
  await enterTab(page, 'settings');
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('.channel-main .channel-item')).toHaveCount(2);
  // Seed the pointer: before its first move, a mouseover can't be told
  // from content sliding under it, so it is ignored after a key.
  await page.mouse.move(1, 1);
  const second = page.locator('.channel-main .channel-item').nth(1);
  await second.hover();
  await expect(second).toHaveClass(/focused/);
  await pressKey(13);
  await pressKey(404);
  await pressKey(405);
  await expect(page.locator('.channel-main .channel-item')).toHaveCount(1);

  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await prompt.locator('.parental-pin-input').fill('1234');
  const movies = page.locator('[data-parental-group]').filter({ hasText: 'Movies' });
  await movies.click();
  await expect(movies).toHaveClass(/active/);
  await movies.click();
  await expect(movies).toContainText('Locked');
  await leaveLocked(page);

  await enterTab(page, 'settings');
  await page.locator('[data-settings-target="sources"]').click();
  await page.locator('#show-hidden [data-value="on"]').click();
  await page.locator('#save-settings').click();
  const hidden = page.locator('#view-epg .tl-row').filter({ hasText: 'Channel Two' });
  await expect(hidden).toBeVisible();
  await clickTimelineRow(page, 'Channel Two');
  await expect(prompt).toBeVisible();
});

test('pointing a reviewed source at a new address locks it again', async ({ page }) => {
  await openManagerWithNewPin(page);
  await leaveLocked(page);
  await page.route('**/second.m3u', route => route.fulfill({
    status: 200,
    contentType: 'application/x-mpegurl',
    body: '#EXTM3U\n#EXTINF:-1 group-title="Kids",Channel Three\nhttp://streams.example.com/three.m3u8',
  }));

  await enterTab(page, 'settings');
  await page.locator('.playlist-url').first().fill('http://host.example.com/second.m3u');
  await page.locator('.playlist-url').first().blur();
  await page.evaluate(() => {
    document.getElementById('save-settings')!
      .dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
  });
  await page.keyboard.press('Enter');

  const prompt = page.locator('.parental-pin-prompt');
  const channel = page.locator('#view-epg .tl-row').filter({ hasText: 'Channel Three' });
  await expect(channel).toBeVisible();
  await clickTimelineRow(page, 'Channel Three');
  await expect(prompt).toBeVisible();
});

test('selects a group with the first click and keeps it while the pointer moves on', async ({ page }) => {
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  const group = (name: string) => view.locator('[data-parental-group]').filter({ hasText: name });
  const itemColumn = view.locator('.parental-column-item');
  const item = itemColumn.locator('[data-parental-item]').filter({ hasText: 'Channel Two' });
  const clear = view.locator('[data-parental-action="blue"]');

  // Hover only highlights; the first click selects and the next one locks.
  await group('Movies').hover();
  await expect(group('Movies')).toHaveClass(/\bfocused\b/);
  await expect(group('News')).toHaveClass(/\bactive\b/);
  await expect(itemColumn.locator('h3')).toHaveText('News');

  await group('Movies').click();
  await expect(group('Movies')).toHaveClass(/\bactive\b/);
  await expect(itemColumn.locator('h3')).toHaveText('Movies');
  await expect(group('Movies').locator('.lock-badge')).not.toHaveClass(/is-locked/);
  await expect(item).toContainText('Not locked');
  await expect(clear).toHaveCount(0);

  await group('Movies').click();
  await expect(group('Movies').locator('.lock-badge')).toHaveClass(/is-locked/);
  await expect(group('News').locator('.lock-badge')).not.toHaveClass(/is-locked/);
  await expect(item).toContainText('Locked');

  // An item is either locked or not; unlocking it inside a locked group sets it separately.
  await item.click();
  await expect(item).toContainText('Not locked');
  await expect(item.locator('.parental-exception')).toHaveText('Set separately');
  await expect(itemColumn.locator('.parental-column-head')).toContainText('1 set separately');
  await expect(group('Movies')).toContainText(/\d+ of \d+ locked/);
  await expect(clear).toHaveText('Clear separate settings in "Movies"');
  // With focus in the items, the color keys act on the current group.
  await expect(view.locator('[data-parental-action="red"]')).toHaveText('Lock all in "Movies"');

  // A partial lock is a stored state, not a property of the group whose items are shown.
  await group('News').click();
  await expect(itemColumn.locator('h3')).toHaveText('News');
  await expect(view.locator('[data-parental-action="red"]')).toHaveText('Lock all groups');
  await expect(group('Movies')).toContainText(/\d+ of \d+ locked/);
  await group('Movies').click();
  await expect(clear).toHaveText('Clear separate settings in "Movies"');

  // Crossing another group on the way to the legend must not change the current group.
  await group('News').hover();
  await expect(group('Movies')).toHaveClass(/\bactive\b/);
  await clear.hover();
  await expect(group('Movies')).toHaveClass(/\bactive\b/);
  await clear.click();
  await expect(item).toContainText('Locked');
  await expect(group('Movies')).toContainText('Locked');
  await expect(clear).toHaveCount(0);

  await view.locator('[data-parental-action="green"]').click();
  await expect(view.locator('[data-parental-group] .lock-badge.is-locked')).toHaveCount(0);
  await view.locator('[data-parental-action="red"]').click();
  for (const name of ['News', 'Movies']) {
    await expect(group(name).locator('.lock-badge')).toHaveClass(/is-locked/);
  }
});

test('a clicked group loads its items without the D-pad debounce', async ({ page }) => {
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  // Frozen timers: only a load that skips the debounce can show the items.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await view.locator('[data-parental-group]').filter({ hasText: 'Movies' }).click();
  await expect(view.locator('.parental-column-item [data-parental-item]').filter({ hasText: 'Channel Two' }))
    .toBeVisible();
});

test('logs how many items a group loaded for tv.sh diag', async ({ page }) => {
  const logs: string[] = [];
  page.on('console', message => logs.push(message.text()));
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  await view.locator('[data-parental-group]').filter({ hasText: 'Movies' }).click();
  const rows = view.locator('.parental-column-item [data-parental-item]');
  await expect(rows.filter({ hasText: 'Channel Two' })).toBeVisible();
  const count = await rows.count();
  const event = new RegExp(`\\bevent=parental\\.manager\\.items source=\\S+ items=${count} elapsedMs=\\d+`);
  await expect.poll(() => logs.some(line => event.test(line))).toBe(true);
});

test('locks and unlocks everything in a group from the item column', async ({ page }) => {
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  const group = (name: string) => view.locator('[data-parental-group]').filter({ hasText: name });
  const items = view.locator('.parental-column-item [data-parental-item]');
  const red = view.locator('[data-parental-action="red"]');
  const green = view.locator('[data-parental-action="green"]');

  // M3U only: no content-type toggle, avatar, or playlist column.
  await expect(view.locator('#parental-kind')).toHaveCount(0);
  await expect(view.locator('.parental-account')).toBeHidden();
  await expect(view.locator('.parental-column-source')).toHaveCount(0);

  // Left/Right crosses columns even from a row below the shorter item list,
  // and the re-render that follows keeps the D-pad highlight.
  await group('Movies').click();
  await expect(items.first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(red).toHaveText('Lock all in "Movies"');
  await expect(items.first()).toHaveClass(/focused/);
  await page.keyboard.press('ArrowLeft');
  await expect(red).toHaveText('Lock all groups');
  await expect(group('Movies')).toHaveClass(/focused/);

  await group('Movies').hover();
  await items.first().click();
  await expect(items.first()).toContainText('Locked');
  await expect(red).toHaveText('Lock all in "Movies"');
  await red.click();
  await expect(group('Movies')).toContainText('Locked');
  await expect(items.locator('.parental-exception')).toHaveCount(0);
  await expect(items.filter({ hasText: 'Not locked' })).toHaveCount(0);
  await expect(group('News')).toContainText('Not locked');

  await items.first().click();
  await expect(items.first().locator('.parental-exception')).toHaveCount(1);
  await expect(green).toHaveText('Unlock all in "Movies"');
  await green.click();
  await expect(group('Movies')).toContainText('Not locked');
  await expect(items.locator('.lock-badge.is-locked')).toHaveCount(0);
  await expect(items.locator('.parental-exception')).toHaveCount(0);
});

test('sets options and removes all locks from the Options tab', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('[data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news.locator('.lock-badge')).toHaveClass(/is-locked/);

  await page.locator('[data-parental-tab="options"]').click();
  await expect(page.locator('[data-parental-group]')).toHaveCount(0);
  await expect(page.locator('[data-parental-action]')).toHaveCount(0);

  const once = page.locator('#parental-duration [data-value="once"]');
  await expect(page.locator('#parental-duration .active')).toHaveAttribute('data-value', 'once');
  await page.locator('#parental-conceal [data-value="hide-locked"]').click();
  await expect(page.locator('#parental-conceal .active')).toHaveAttribute('data-value', 'hide-locked');
  await expect(page.locator('#parental-conceal [data-value="hide-locked"]')).toHaveClass(/active/);
  await expect(page.locator('#parental-conceal [data-value="hide-locked"]')).toHaveClass(/focused/);
  await expect(once).toBeDisabled();
  await expect(once).not.toHaveAttribute('data-focusable', '');
  await expect(page.locator('#parental-duration .active')).toHaveAttribute('data-value', '5-minutes');
  await page.locator('[data-parental-tab="rules"]').click();
  await page.locator('[data-parental-tab="options"]').click();
  await expect(page.locator('#parental-conceal .active')).toHaveAttribute('data-value', 'hide-locked');

  await expect(page.locator('[data-parental-remove-all]')).toHaveClass(/btn-danger/);
  await expect(page.locator('[data-parental-change-pin]')).not.toHaveClass(/btn-danger/);
  await page.locator('[data-parental-remove-all]').click();
  const confirm = page.locator('.confirmation-prompt');
  await expect(confirm).toContainText('Remove all locks?');
  await confirm.locator('[data-confirm-action="confirm"]').click();
  await expect(page.locator('.toast')).toContainText('All locks removed.');
  await expect(page.locator('.parental-pin-prompt')).toBeHidden();

  await page.locator('[data-parental-tab="rules"]').click();
  await expect(news.locator('.lock-badge')).not.toHaveClass(/is-locked/);
});

test('a reminder launch for a hidden locked channel asks for the PIN and plays', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await leaveLocked(page);

  await page.evaluate(() => {
    const url = 'http://streams.example.com/one.m3u8';
    let h = 0x811c9dc5;
    for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    const reminderChannelKey = (h >>> 0).toString(16).padStart(8, '0');
    document.dispatchEvent(new CustomEvent('webOSRelaunch', { detail: { reminderChannelKey } }));
  });
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('Enter PIN to watch a locked program');
  await expect(prompt).not.toContainText('Channel One');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(page.locator('#view-player')).toContainText('Channel One');
});

test('removing a source with locks asks for the PIN', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await leaveLocked(page);

  await enterTab(page, 'settings');
  const rows = page.locator('#playlist-entries [data-source-entry]');
  await expect(rows).toHaveCount(1);
  await rows.first().locator('.remove-playlist').click();
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt).toContainText('Enter PIN to remove "Test"');
  await expect(rows).toHaveCount(1);
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt).toBeHidden();
  await expect(rows).toHaveCount(0);
});

test('auto-play skips a locked last channel at startup', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await leaveLocked(page);
  await page.evaluate(() => {
    const url = 'http://streams.example.com/one.m3u8';
    let h = 0x811c9dc5;
    for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    localStorage.setItem('iptv_auto_play', 'true');
    localStorage.setItem('iptv_last_channel', JSON.stringify({ index: 0, key: (h >>> 0).toString(16).padStart(8, '0') }));
  });
  await page.reload();

  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-row').first()).toBeVisible();
  await expect(page.locator('.parental-pin-prompt')).toBeHidden();
  await expect(page.locator('#view-player')).toBeHidden();
});

test('turns parental controls off and on from the Options tab', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-tab="options"]').click();
  const power = page.locator('#view-parental-controls .source-toggle');
  await expect(power).toHaveAttribute('aria-pressed', 'true');

  await power.click();
  await expect(power).toHaveAttribute('aria-pressed', 'false');
  await expect(power).toHaveClass(/focused/);
  await expect(page.locator('.parental-options-pane')).toHaveClass(/parental-options-off/);

  await expect(page.locator('[data-parental-change-pin]')).toHaveCount(0);

  // Off clears the PIN, so turning back on asks for a new one.
  const prompt = page.locator('.parental-pin-prompt');
  await power.click();
  await expect(prompt.locator('h2')).toHaveText('Set a PIN to turn on parental controls');
  await prompt.locator('[data-pin-action="cancel"]').click();
  await expect(power).toHaveAttribute('aria-pressed', 'false');

  await power.click();
  await prompt.locator('.parental-pin-input').fill('5678');
  await prompt.locator('.parental-pin-input').fill('5678');
  await expect(power).toHaveAttribute('aria-pressed', 'true');
  await expect(power).toHaveClass(/focused/);
  await expect(page.locator('.parental-options-pane')).not.toHaveClass(/parental-options-off/);
  await expect(page.locator('[data-parental-change-pin]')).toBeVisible();
});

test('turning off clears the PIN so Settings offers to turn it on again', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('[data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await page.locator('[data-parental-tab="options"]').click();
  await page.locator('#view-parental-controls .source-toggle').click();
  await page.locator('[data-parental-back]').click();

  const entry = page.locator('#manage-parental-controls');
  await expect(entry).toHaveText('Turn on');
  await expect(page.locator('.parental-entry-title .parental-entry-status')).toHaveText('Off');
  await entry.click();
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt.locator('h2')).toHaveText('Set a PIN to turn on parental controls');
  await prompt.locator('.parental-pin-input').fill('5678');
  await prompt.locator('.parental-pin-input').fill('5678');
  await expect(page.locator('#view-parental-controls')).toBeVisible();
  await expect(news.locator('.lock-badge')).toHaveClass(/is-locked/);
});

test('hides locked content until the manager is left with an unlock session', async ({ page }) => {
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  const news = view.locator('[data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await leaveLocked(page);

  await enterTab(page, 'epg');
  // Pooled free timeline rows stay in the DOM with visibility: hidden.
  const rows = page.locator('#view-epg .tl-row:visible');
  await expect(rows.filter({ hasText: 'Channel Two' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Channel One' })).toHaveCount(0);

  await enterTab(page, 'settings');
  const status = page.locator('.parental-entry-title .parental-entry-status');
  await expect(status).toHaveText('On');
  await expect(status).toHaveClass(/is-on/);
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(news).toBeVisible();

  await chooseOption(page, 'parental-duration', 'until-backgrounded');
  await page.locator('[data-parental-back]').click();
  await enterTab(page, 'epg');
  await expect(rows.filter({ hasText: 'Channel One' })).toBeVisible();
});

test('marks locked content with a lock that opens during an unlock session', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('[data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await leaveLocked(page);

  await enterTab(page, 'epg');
  const rows = page.locator('#view-epg .tl-row');
  await expect(rows.filter({ hasText: 'Channel One' })
    .locator('.lock-badge.is-locked')).toBeVisible();
  await expect(rows.filter({ hasText: 'Channel Two' }).locator('.lock-badge')).toHaveCount(0);

  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await chooseOption(page, 'parental-duration', 'until-backgrounded');
  await page.locator('[data-parental-back]').click();

  await enterTab(page, 'epg');
  await expect(rows.filter({ hasText: 'Channel One' })
    .locator('.lock-badge.is-unlocked')).toBeVisible();

  const lockNow = page.locator('.tab-bar [data-lock-now]');
  await expect(lockNow).toHaveText('Lock now');
  await lockNow.click();
  await expect(lockNow).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Channel One' }).locator('.lock-badge.is-locked')).toBeVisible();
});

test('changes the PIN from the Options tab', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-tab="options"]').click();
  await page.locator('[data-parental-change-pin]').click();
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt.locator('h2')).toHaveText('Enter a new PIN');
  await prompt.locator('.parental-pin-input').fill('5678');
  await expect(prompt.locator('h2')).toHaveText('Confirm the new PIN');
  await prompt.locator('.parental-pin-input').fill('5678');
  await expect(prompt).toBeHidden();
  await expect(page.locator('.toast')).toContainText('PIN changed.');
  await expect(page.locator('#view-parental-controls')).toBeVisible();

  await page.locator('[data-parental-back]').click();
  await expect(page.locator('#manage-parental-controls')).toHaveText('Manage');
  await page.locator('#manage-parental-controls').click();
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt.locator('.parental-pin-error')).toContainText('Incorrect');
  await prompt.locator('.parental-pin-input').fill('5678');
  await expect(page.locator('#view-parental-controls')).toBeVisible();
});

test('the D-pad walks a long list while only nearby rows are mounted', async ({ page }) => {
  const channels = Array.from({ length: 200 }, (_, index) => ({
    name: `Channel ${index}`, group: 'Cat A',
  }));
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, channels);
  await page.goto('/');
  await createPinFromSettings(page);

  const view = page.locator('#view-parental-controls');
  const category = view.locator('[data-parental-group]').filter({ hasText: 'Cat A' });
  await category.click();
  const items = view.locator('[data-parental-item]');
  await expect(items.first()).toContainText('Channel 0');
  await page.keyboard.press('ArrowRight');
  await expect(view.locator('[data-parental-item].focused')).toContainText('Channel 0');

  for (let step = 0; step < 40; step++) await page.keyboard.press('ArrowDown');
  const focused = view.locator('[data-parental-item].focused');
  await expect(focused).toHaveAttribute('data-parental-item', '40');
  await expect(focused).toBeInViewport();
  expect(await items.count()).toBeLessThan(60);
  await expect(items.filter({ hasText: /^Channel 0\b/ })).toHaveCount(0);

  await page.keyboard.press('Enter');
  await expect(focused).toContainText('Not locked');
  await expect(view.locator('.parental-column-item .parental-column-note'))
    .toContainText(['Locked', '1 set separately']);

  for (let step = 0; step < 40; step++) await page.keyboard.press('ArrowUp');
  await expect(view.locator('[data-parental-item].focused')).toHaveAttribute('data-parental-item', '0');
  await expect(items.first()).toContainText('Channel 0');
});

for (const key of ['ArrowLeft', 'Enter'] as const) {
  test(`${key} acts from a focused row that a wheel scroll unmounted`, async ({ page }) => {
    const channels = Array.from({ length: 200 }, (_, index) => ({
      name: `Channel ${index}`, group: 'Cat A',
    }));
    await neuterVideo(page);
    await routeLiveManifest(page);
    await routeLiveCatalog(page, channels);
    await page.goto('/');
    await createPinFromSettings(page);

    const view = page.locator('#view-parental-controls');
    await view.locator('[data-parental-group]').filter({ hasText: 'Cat A' }).click();
    await expect(view.locator('[data-parental-item]').first()).toContainText('Channel 0');
    await page.mouse.move(0, 0);
    // First key unconceals the clicked group; second Right enters the items column.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    for (let step = 0; step < 5; step++) await page.keyboard.press('ArrowDown');
    await expect(view.locator('[data-parental-item].focused')).toHaveAttribute('data-parental-item', '5');

    await expect(async () => {
      await view.locator('[data-parental-list="item"]').evaluate(list => { list.scrollTop = 8000; });
      await expect(view.locator('[data-parental-item="5"]')).toHaveCount(0, { timeout: 200 });
    }).toPass();
    await page.keyboard.press(key);
    if (key === 'ArrowLeft') {
      await expect(view.locator('[data-parental-group].focused')).toContainText('Cat A');
    } else {
      await expect(view.locator('[data-parental-item="5"] .parental-exception')).toHaveText('Set separately');
    }
  });
}

test('the D-pad resumes from a row that a wheel scroll unmounted', async ({ page }) => {
  const channels = Array.from({ length: 200 }, (_, index) => ({
    name: `Channel ${index}`, group: 'Cat A',
  }));
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, channels);
  await page.goto('/');
  await createPinFromSettings(page);

  const view = page.locator('#view-parental-controls');
  await view.locator('[data-parental-group]').filter({ hasText: 'Cat A' }).click();
  await expect(view.locator('[data-parental-item]').first()).toContainText('Channel 0');
  await page.keyboard.press('ArrowRight');
  for (let step = 0; step < 5; step++) await page.keyboard.press('ArrowDown');
  await expect(view.locator('[data-parental-item].focused')).toHaveAttribute('data-parental-item', '5');

  await expect(async () => {
    await view.locator('[data-parental-list="item"]').evaluate(list => { list.scrollTop = 8000; });
    await expect(view.locator('[data-parental-item="5"]')).toHaveCount(0, { timeout: 200 });
  }).toPass();
  await page.keyboard.press('ArrowDown');
  const focused = view.locator('[data-parental-item].focused');
  await expect(focused).toHaveAttribute('data-parental-item', '6');
  await expect(focused).toBeInViewport();
});

test('a focused row scrolled away and back by the wheel still shows its ring', async ({ page }) => {
  const channels = Array.from({ length: 200 }, (_, index) => ({
    name: `Channel ${index}`, group: 'Cat A',
  }));
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, channels);
  await page.goto('/');
  await createPinFromSettings(page);

  const view = page.locator('#view-parental-controls');
  await view.locator('[data-parental-group]').filter({ hasText: 'Cat A' }).click();
  await expect(view.locator('[data-parental-item]').first()).toContainText('Channel 0');
  await page.mouse.move(0, 0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  for (let step = 0; step < 5; step++) await page.keyboard.press('ArrowDown');
  const row = view.locator('[data-parental-item="5"]');
  await expect(row).toHaveClass(/\bfocused\b/);

  const list = view.locator('[data-parental-list="item"]');
  await expect(async () => {
    await list.evaluate(node => { node.scrollTop = 8000; });
    await expect(row).toHaveCount(0, { timeout: 200 });
  }).toPass();
  await list.evaluate(node => { node.scrollTop = 0; });

  await expect(row).toHaveClass(/\bfocused\b/);
  await expect(view.locator('.focused')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(view.locator('[data-parental-item="6"]')).toHaveClass(/\bfocused\b/);
});

test('a scrolled-away first group still leads Up to Lock suggested', async ({ page }) => {
  const channels = [{ name: 'Ch 0', group: 'Adult' }].concat(Array.from(
    { length: 60 }, (_, index) => ({ name: `Ch ${index + 1}`, group: `Cat ${index + 1}` })));
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, channels);
  await page.goto('/');
  await createPinFromSettings(page);

  const view = page.locator('#view-parental-controls');
  await view.locator('[data-parental-group="1"]').click();
  // A resting cursor would hover-focus whatever row scrolls under it.
  await page.mouse.move(0, 0);
  // The pointer left the clicked group, so the first key only shows it.
  await page.keyboard.press('ArrowUp');
  await expect(view.locator('[data-parental-group].focused')).toHaveAttribute('data-parental-group', '1');
  await page.keyboard.press('ArrowUp');
  await expect(view.locator('[data-parental-group].focused')).toHaveAttribute('data-parental-group', '0');

  await expect(async () => {
    await view.locator('[data-parental-list="group"]').evaluate(list => { list.scrollTop = 3000; });
    await expect(view.locator('[data-parental-group="0"]')).toHaveCount(0, { timeout: 200 });
  }).toPass();
  await page.keyboard.press('ArrowUp');
  await expect(view.locator('[data-parental-suggest]')).toHaveClass(/\bfocused\b/);
});

test('Down from a scrolled-away last item leaves the list as it would in view', async ({ page }) => {
  const channels = Array.from({ length: 40 }, (_, index) => ({
    name: `Channel ${index}`, group: 'Cat A',
  }));
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, channels);
  await page.goto('/');
  await createPinFromSettings(page);

  const view = page.locator('#view-parental-controls');
  const list = view.locator('[data-parental-list="item"]');
  const last = view.locator('[data-parental-item="39"]');
  await view.locator('[data-parental-group]').filter({ hasText: 'Cat A' }).click();
  await page.mouse.move(0, 0);
  await expect(view.locator('[data-parental-item]').first()).toContainText('Channel 0');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  for (let step = 0; step < 39; step++) await page.keyboard.press('ArrowDown');
  await expect(last).toHaveClass(/\bfocused\b/);
  const focusedKey = () => page.evaluate(() =>
    document.querySelector('#view-parental-controls .focused')?.getAttribute('data-key') ?? null);

  await page.keyboard.press('ArrowDown');
  const inView = await focusedKey();
  expect(inView).toBe('parental:back');
  await page.keyboard.press('ArrowUp');
  await expect(last).toHaveClass(/\bfocused\b/);

  // The scroll guard reverts a scroll that lands while it holds the D-pad's offset.
  await expect(async () => {
    await list.evaluate(element => { element.scrollTop = 0; });
    await expect(last).toHaveCount(0, { timeout: 200 });
  }).toPass();
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedKey).toBe(inView);
});

test('Reset App clears a forgotten PIN', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await page.locator('[data-parental-back]').click();
  await expect(page.locator('#manage-parental-controls')).toHaveText('Manage');
  expect(await readUserDataStore(page, 'parental-control')).toHaveLength(1);

  await page.locator('#reset-app').click();
  await page.locator('[data-confirm-action="confirm"]').click();
  await page.waitForEvent('load');

  expect(await readUserDataStore(page, 'parental-control')).toHaveLength(0);
  await enterTab(page, 'settings');
  await expect(page.locator('#manage-parental-controls')).toHaveText('Turn on');
  await expect(page.locator('.parental-entry-title .parental-entry-status')).toHaveText('Off');
});

test('backgrounding closes an open PIN challenge', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await leaveLocked(page);
  await enterTab(page, 'epg');
  await clickTimelineRow(page, 'Channel One');
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(prompt).toBeHidden();
});

test('backgrounding closes an open Change PIN prompt', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-tab="options"]').click();
  await page.locator('[data-parental-change-pin]').click();
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(prompt).toBeHidden();
  await expect(page.locator('#view-settings')).toBeVisible();
});

test('relocking drops hidden channels from open search results', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('[data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await chooseOption(page, 'parental-duration', '5-minutes');
  await page.locator('[data-parental-back]').click();

  await enterTab(page, 'search');
  await page.locator('.tab-bar-search-input').fill('channel');
  const rows = page.locator('#view-search .search-channel-tile');
  await expect(rows.filter({ hasText: 'Channel One' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Channel Two' })).toHaveCount(1);

  await page.locator('[data-lock-now]').click();
  await expect(rows.filter({ hasText: 'Channel One' })).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Channel Two' })).toHaveCount(1);
});

test('Reset Customization asks for the PIN while live locks apply', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await leaveLocked(page);
  const prompt = page.locator('.parental-pin-prompt');

  await enterTab(page, 'settings');
  await page.locator('#reset-customization').click();
  await expect(prompt).toBeVisible();
  await expect(prompt.locator('h2')).toContainText('Reset Customization');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(page.locator('[data-confirm-action="confirm"]')).toBeVisible();
});

test('lists copies that differ only by a token as one channel row', async ({ page }) => {
  await neuterVideo(page);
  await routePlaylist(page, [
    '#EXTM3U',
    '#EXTINF:-1 group-title="Kids",Channel One',
    'http://streams.example.com/one.m3u8?token=t1',
    '#EXTINF:-1 group-title="Kids",Channel One',
    'http://streams.example.com/one.m3u8?token=t2',
    '#EXTINF:-1 group-title="Kids",Channel Two',
    'http://streams.example.com/two.m3u8',
  ].join('\n'));
  await routeLiveManifest(page);
  await seedPlaylist(page);
  await page.goto('/');
  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt.locator('h2')).toContainText('Confirm');
  await prompt.locator('.parental-pin-input').fill('1234');

  const view = page.locator('#view-parental-controls');
  const kids = view.locator('[data-parental-group]').filter({ hasText: 'Kids' });
  await kids.click();
  const items = view.locator('.parental-column-item [data-parental-item]');
  await expect(items.filter({ hasText: 'Channel Two' })).toHaveCount(1);
  await expect(items.filter({ hasText: 'Channel One' })).toHaveCount(1);
  const keys = await view.locator('.parental-column-item [data-key]')
    .evaluateAll(rows => rows.map(row => row.getAttribute('data-key')));
  expect(new Set(keys).size).toBe(keys.length);
});

test('shows a merged channel locked by its group in another playlist', async ({ page }) => {
  await neuterVideo(page);
  await routePlaylist(page);
  await routeLiveManifest(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'Alpha', url: 'http://host.example.com/a/playlist.m3u' },
      { id: 'p2', name: 'Bravo', url: 'http://host.example.com/b/playlist.m3u' },
    ]));
  });
  await page.goto('/');
  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt.locator('h2')).toContainText('Confirm');
  await prompt.locator('.parental-pin-input').fill('1234');

  const view = page.locator('#view-parental-controls');
  const playlists = view.locator('.parental-column-source [data-parental-source]');
  const news = view.locator('[data-parental-group]').filter({ hasText: 'News' });
  const item = view.locator('.parental-column-item [data-parental-item]')
    .filter({ hasText: 'Channel One' });
  await playlists.filter({ hasText: 'Bravo' }).click();
  await news.click();
  await expect(news.locator('.lock-badge')).toHaveClass(/is-locked/);

  await playlists.filter({ hasText: 'Alpha' }).click();
  await expect(news.locator('.lock-badge')).not.toHaveClass(/is-locked/);
  await expect(item).toContainText('Locked');
  await expect(item).not.toContainText('Not locked');

  // Unlocking it here records an exception that also overrides the other playlist's lock.
  await item.click();
  await expect(item).toContainText('Not locked');
});

function remoteKey(page: Page, keyCode: number): Promise<void> {
  return page.evaluate(
    (k) => { document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true })); },
    keyCode,
  );
}

test('the Red and Blue keys act inside the manager instead of leaving it', async ({ page }) => {
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  await remoteKey(page, 403);
  for (const name of ['News', 'Movies']) {
    await expect(view.locator('[data-parental-group]').filter({ hasText: name })
      .locator('.lock-badge')).toHaveClass(/is-locked/);
  }
  await remoteKey(page, 406);
  await expect(view).toBeVisible();
  await expect(page.locator('#view-epg')).toBeHidden();
});

test('backgrounding closes the manager and restores concealment', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-group]').filter({ hasText: 'News' }).click();
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await chooseOption(page, 'parental-duration', '5-minutes');

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#view-parental-controls')).toBeHidden();
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await enterTab(page, 'epg');
  // Pooled free timeline rows stay in the DOM with visibility: hidden.
  await expect(page.locator('#view-epg .tl-row:visible').filter({ hasText: 'Channel Two' }))
    .toHaveCount(1);
  await expect(page.locator('#view-epg .tl-row:visible').filter({ hasText: 'Channel One' }))
    .toHaveCount(0);

  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  await expect(page.locator('.parental-pin-prompt')).toBeVisible();
});

test('Up in the PIN field does not enter a digit', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-back]').click();
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  const input = prompt.locator('.parental-pin-input');
  await expect(input).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('');
  await expect(prompt.locator('.parental-pin-slots .filled')).toHaveCount(0);
});

// Hover a row, then let the pointer leave it: the highlight hides but focus stays.
async function hoverThenLeave(el: import('@playwright/test').Locator): Promise<void> {
  await el.evaluate((node) => {
    node.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    node.dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
  });
}

test('a re-render keeps a pointer-hidden highlight hidden until the next key shows it', async ({ page }) => {
  const channels = Array.from({ length: 200 }, (_, index) => ({
    name: `Channel ${index}`, group: 'Cat A',
  }));
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, channels);
  await page.goto('/');
  await createPinFromSettings(page);
  const view = page.locator('#view-parental-controls');
  await view.locator('[data-parental-group]').filter({ hasText: 'Cat A' }).click();
  const item = (index: number) => view.locator(`[data-parental-item="${String(index)}"]`);
  await expect(item(2)).toContainText('Channel 2');
  // Park the real cursor the clicks left over the lists, or it hovers a row.
  await page.mouse.move(0, 0);

  await hoverThenLeave(item(2));
  // A small scroll re-renders the virtual list with the row still mounted.
  await scrollAndRender(view.locator('[data-parental-list="item"]'), 20);
  await expect(view.locator('.focused')).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await expect(item(2)).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('ArrowDown');
  await expect(item(3)).toHaveClass(/\bfocused\b/);
});

test('the remove-all prompt owns the remote ring, not the manager behind it', async ({ page }) => {
  await openManagerWithNewPin(page);
  await page.locator('[data-parental-tab="options"]').click();
  await page.locator('[data-parental-remove-all]').click();
  const confirm = page.locator('.confirmation-prompt');
  await expect(confirm).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(confirm.locator('[data-confirm-action="cancel"]')).toHaveClass(/\bfocused\b/);
  await expect(page.locator('#view-parental-controls .focused')).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(confirm.locator('[data-confirm-action="confirm"]')).toHaveClass(/\bfocused\b/);
  await expect(page.locator('#view-parental-controls .focused')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(page.locator('[data-parental-remove-all]')).toHaveClass(/\bfocused\b/);
  await expect(page.locator('.focused:visible')).toHaveCount(1);
});

test('Unlock in the bar brings hidden channels back on the same screen', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('#view-parental-controls [data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await leaveLocked(page);
  await enterTab(page, 'epg');
  const one = page.locator('#view-epg .tl-row').filter({ hasText: 'Channel One' });
  const unlock = page.locator('.tab-bar [data-unlock]');
  const lockNow = page.locator('.tab-bar [data-lock-now]');
  await expect(one).toHaveCount(0);
  await expect(unlock).toHaveText('Unlock');

  // Offered from the start after a restart, too.
  await page.reload();
  await liveLoaded(page);
  await expect(unlock).toBeVisible();
  await expect(one).toHaveCount(0);

  // After a pointer tab click, step Up onto the tab bar and Left onto Unlock.
  await enterTab(page, 'epg');
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 4 && !(await page.locator('.tab-bar-item.focused').count()); i++) {
    await page.keyboard.press('ArrowUp');
  }
  await page.keyboard.press('ArrowLeft');
  await expect(unlock).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('Enter');
  const prompt = page.locator('.parental-pin-prompt');
  await expect(prompt.locator('h2')).toHaveText('Enter PIN to show locked content');
  await prompt.locator('.parental-pin-input').fill('9999');
  await expect(prompt.locator('.parental-pin-error')).toHaveText('Incorrect PIN. Try again.');
  await expect(one).toHaveCount(0);
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt).toBeHidden();
  await expect(one).toBeVisible();
  await expect(page.locator('#view-epg')).toBeVisible();
  await expect(unlock).toHaveCount(0);

  // OK pressed out of habit after the last digit keeps the content unlocked.
  await page.keyboard.press('Enter');
  await expect(lockNow).toBeVisible();
  await expect(one).toBeVisible();

  await lockNow.click();
  await expect(one).toHaveCount(0);
  await unlock.click();
  await expect(prompt).toBeVisible();
  await prompt.locator('[data-pin-action="cancel"]').click();
  await expect(prompt).toBeHidden();
  await expect(one).toHaveCount(0);
});

test('Unlock over an open search box refreshes its results and gives the keys back', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('#view-parental-controls [data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await leaveLocked(page);
  await enterTab(page, 'search');
  const input = page.locator('.tab-bar-search-input');
  await input.fill('channel');
  const rows = page.locator('#view-search .search-channel-tile');
  await expect(rows.filter({ hasText: 'Channel Two' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Channel One' })).toHaveCount(0);

  await page.locator('.tab-bar [data-unlock]').click();
  await page.locator('.parental-pin-input').fill('1234');
  await expect(rows.filter({ hasText: 'Channel One' })).toHaveCount(1);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('channel');
});

test('Lock now under Search hides channels in Guide once Search closes', async ({ page }) => {
  await openManagerWithNewPin(page);
  const news = page.locator('#view-parental-controls [data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await page.locator('[data-parental-back]').click();
  await enterTab(page, 'epg');
  const guide = page.locator('#view-epg');
  await expect(guide.locator('.tl-row').filter({ hasText: 'Channel One' })).toBeVisible();

  await enterTab(page, 'search');
  await page.locator('.tab-bar-search-input').fill('channel');
  await expect(page.locator('#view-search')).toBeVisible();
  await page.locator('.tab-bar [data-lock-now]').click();
  await page.locator('.tab-bar-item[data-section="search"]').click();
  await expect(guide).toBeVisible();
  await expect(guide.locator('.tl-row:visible').filter({ hasText: 'Channel Two' })).toBeVisible();
  await expect(guide.locator('.tl-row:visible').filter({ hasText: 'Channel One' })).toHaveCount(0);
});

test('Lock now from the bar resumes Guide on a row still shown', async ({ page }) => {
  await openManagerWithNewPin(page);
  const view = page.locator('#view-parental-controls');
  const news = view.locator('[data-parental-group]').filter({ hasText: 'News' });
  await news.click();
  await expect(news).toContainText('Locked');
  await chooseOption(page, 'parental-conceal', 'hide-locked');
  await chooseOption(page, 'parental-duration', 'until-backgrounded');
  await page.locator('[data-parental-back]').click();

  await enterTab(page, 'epg');
  const rows = page.locator('#view-epg .tl-row');
  const one = rows.filter({ hasText: 'Channel One' });
  await expect(one).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#view-epg .epg-tl-focus')).toHaveClass(/\bfocused\b/);

  // Up onto the bar, Left onto Lock now, and lock with OK.
  for (let i = 0; i < 4 && !(await page.locator('.tab-bar-item.focused').count()); i++) {
    await page.keyboard.press('ArrowUp');
  }
  await page.keyboard.press('ArrowLeft');
  const lockNow = page.locator('.tab-bar [data-lock-now]');
  await expect(lockNow).toHaveClass(/\bfocused\b/);
  await page.keyboard.press('Enter');
  await expect(lockNow).toHaveCount(0);
  await expect(one).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.tab-bar .focused')).toHaveCount(0);
  await expect(page.locator('#view-epg .focused')).toHaveCount(1);
  await expect(page.locator('#view-epg .focused')).toBeInViewport();
});

const SUGGESTION_GROUPS = [
  { name: 'Ch 1', group: 'Adult' },
  { name: 'Ch 2', group: 'Group Bravo' },
  { name: 'Ch 3', group: 'Group Charlie' },
  { name: 'Ch 4', group: 'Group Delta' },
];

async function openLiveRules(page: Page): Promise<void> {
  await neuterVideo(page);
  await routeLiveManifest(page);
  await routeLiveCatalog(page, SUGGESTION_GROUPS);
  await page.goto('/');
  await createPinFromSettings(page);
  await expect(page.locator('#view-parental-controls [data-parental-group]')).toHaveCount(4);
}

test('without AI the suggestion row opens the review and nothing is sent', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('ai.test')) requests.push(request.url()); });
  await openLiveRules(page);
  const view = page.locator('#view-parental-controls');
  await expect(view.locator('[data-parental-ai]')).toHaveCount(0);
  await view.locator('[data-parental-suggest]').click();
  const review = page.locator('.suggestion-review');
  await expect(review.locator('.suggestion-review-row')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(review.locator('.suggestion-review-row.is-accepted')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(review.locator('.suggestion-review-row.is-accepted')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(view.locator('[data-parental-group]', { hasText: 'Adult' }).locator('strong.is-locked')).toHaveCount(0);
  expect(requests).toEqual([]);
});

