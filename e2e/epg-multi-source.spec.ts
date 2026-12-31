import { test, expect, type Page, liveLoaded, pinClock } from './helpers';


function playlist(name: string, stream: string, epgUrl = '', group = 'News', extraGroups = 0): string {
  const lines = [
    epgUrl ? `#EXTM3U url-tvg="${epgUrl}"` : '#EXTM3U',
    `#EXTINF:-1 tvg-id="shared" group-title="${group}",${name}`,
    stream,
  ];
  for (let i = 1; i <= extraGroups; i++) {
    lines.push(`#EXTINF:-1 tvg-id="extra${String(i)}" group-title="Extra ${String(i)}",Extra ${String(i)}`);
    lines.push(`http://host/extra${String(i)}.m3u8`);
  }
  return lines.join('\n');
}

function epg(name: string, title: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="shared"><display-name>${name}</display-name></channel>
<programme channel="shared" start="20240309110000 +0000" stop="20240309130000 +0000">
  <title>${title}</title>
</programme>
</tv>`;
}

async function setup(page: Page, extraGroups = 0): Promise<void> {
  await pinClock(page);
  await page.route('**/list.m3u', (route) => route.fulfill({
    status: 200,
    contentType: 'application/x-mpegurl',
    body: playlist('Alpha', 'http://host/a.m3u8', 'http://host/m3u.xml', 'News', extraGroups),
  }));
  await page.route('**/list2.m3u', (route) => route.fulfill({
    status: 200,
    contentType: 'application/x-mpegurl',
    body: playlist('Bravo', 'http://host/b.m3u8', 'http://host/m3u2.xml', 'News'),
  }));
  await page.route('**/list3.m3u', (route) => route.fulfill({
    status: 200,
    contentType: 'application/x-mpegurl',
    body: playlist('Charlie', 'http://host/c.m3u8', 'http://host/m3u3.xml', 'Sports'),
  }));
  await page.route('**/m3u.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: epg('Alpha', 'Alpha Program') }));
  await page.route('**/m3u2.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: epg('Bravo', 'Bravo Program') }));
  await page.route('**/m3u3.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: epg('Charlie', 'Charlie Program') }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'm3u', name: 'M3U', url: 'http://host/list.m3u', source: 'url' },
      { id: 'm3u2', name: 'M3U 2', url: 'http://host/list2.m3u', source: 'url' },
      { id: 'm3u3', name: 'M3U 3', url: 'http://host/list3.m3u', source: 'url' },
    ]));
    localStorage.setItem('iptv_tz_mode', JSON.stringify('device'));
  });
}

async function focusTimelineChannel(page: Page, name: string): Promise<void> {
  const row = page.locator('#view-epg .tl-row').filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  // Focus the first programme cell in the row so the hero updates without playing.
  await page.mouse.move(box.x + 420, box.y + box.height / 2);
  await expect(page.locator('#view-epg .epg-hero-channel')).toHaveText(name);
}

test('each playlist channel uses its own EPG when XMLTV ids collide', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Alpha Program');

  const rows = page.locator('#view-epg .tl-row:visible');
  await expect(rows).toHaveCount(3);

  await focusTimelineChannel(page, 'Bravo');
  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Bravo Program');

  await focusTimelineChannel(page, 'Charlie');
  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Charlie Program');
});

test('applies the saved time correction only to its EPG source', async ({ page }) => {
  await setup(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_epg_offsets', JSON.stringify({
      'http://host/m3u.xml': 60,
    }));
  });
  await page.goto('/');
  await liveLoaded(page);

  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Alpha Program');
  await expect(page.locator('#view-epg .epg-hero-time')).toHaveText('12:00 – 14:00');

  await focusTimelineChannel(page, 'Bravo');
  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Bravo Program');
  await expect(page.locator('#view-epg .epg-hero-time')).toHaveText('11:00 – 13:00');
});

test('filters EPG channels by source, group, and channel name', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await liveLoaded(page);

  await page.locator('#epg-playlists [data-playlist="m3u3"]').click();
  await expect(page.locator('#view-epg .tl-row:visible')).toHaveCount(1);
  await expect(page.locator('#view-epg .tl-row:visible')).toContainText('Charlie');

  await page.locator('#epg-playlists [data-playlist=""]').click();
  await page.locator('[data-epg-pill="source:Sports"]').click();
  await expect(page.locator('#view-epg .tl-row:visible')).toHaveCount(1);
  await expect(page.locator('#view-epg .tl-row:visible')).toContainText('Charlie');

  await page.locator('[data-epg-pill="builtin:all"]').click();
  await page.locator('.epg-pill-search').click();
  await page.locator('.epg-search-input').fill('Bravo');
  await expect(page.locator('#view-epg .tl-row:visible')).toHaveCount(1);
  await expect(page.locator('#view-epg .tl-row:visible')).toContainText('Bravo');
});

test('Back closes EPG filters before exiting the guide', async ({ page }) => {
  await setup(page, 17);
  await page.addInitScript(() => {
    const w = window as unknown as { webOS?: { platformBack?: () => void }; __backCount?: number };
    w.__backCount = 0;
    w.webOS = { platformBack: () => { w.__backCount = (w.__backCount ?? 0) + 1; } };
  });
  await page.goto('/');
  await liveLoaded(page);

  await page.locator('[data-epg-group-toggle]').click();
  await expect(page.locator('.epg-group-menu')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('.epg-group-menu')).toHaveCount(0);
  await expect(page.locator('#view-epg')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __backCount?: number }).__backCount ?? 0)).toBe(0);

  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __backCount?: number }).__backCount ?? 0)).toBe(1);
});

test('an open groups menu holds the only ring, which returns to its button on Back', async ({ page }) => {
  await setup(page, 17);
  await page.goto('/');
  await liveLoaded(page);

  const button = page.locator('[data-epg-group-toggle]');
  await button.click();
  await expect(page.locator('.epg-group-menu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.epg-group-option.focused')).toHaveCount(1);
  await expect(button).not.toHaveClass(/\bfocused\b/);
  await expect(page.locator('.focused:visible')).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(page.locator('.epg-group-menu')).toHaveCount(0);
  await expect(button).toHaveClass(/\bfocused\b/);
  await expect(page.locator('.focused:visible')).toHaveCount(1);
});

test('Blue leaves EPG search without stale keyboard focus', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await liveLoaded(page);

  await page.evaluate(() =>
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 405, bubbles: true })));
  await expect(page.locator('.epg-search-input')).toBeFocused();

  await page.evaluate(() =>
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 406, bubbles: true })));
  await expect(page.locator('#view-settings')).toBeVisible();
  await expect(page.locator('.epg-search-input')).not.toBeFocused();

  await page.evaluate(() =>
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 403, bubbles: true })));
  await expect(page.locator('#view-epg')).toBeVisible();
  await expect(page.locator('.epg-group-menu')).toHaveCount(0);
  await expect(page.locator('.epg-search-input')).not.toBeFocused();
});
