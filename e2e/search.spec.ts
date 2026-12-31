import {
  trackWorkerTasks,
  workerTasks,
  seedPlaylist,
  liveLoaded,
  test,
  expect,
  routeLiveManifest,
  SAMPLE_M3U,
  enterTab,
  readUserDataStore,
  settled,
  NOW,
  HOUR_MS,
  startClock,
  runTimers,
  xmltvTime,
  CONFIG,
} from './helpers';

// Seed one M3U playlist and one manual XMLTV guide for local Channels + EPG search.
async function seedSearch(page: import('@playwright/test').Page): Promise<void> {
  await startClock(page);
  const start = new Date(NOW.getTime() + HOUR_MS);
  const stop = new Date(start.getTime() + 60 * 60 * 1000);
  const epg = `<tv>
    <channel id="one"><display-name>Channel One</display-name></channel>
    <programme channel="one" start="${xmltvTime(start)}" stop="${xmltvTime(stop)}">
      <title>Future Report</title><category>News</category>
    </programme>
  </tv>`;
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: SAMPLE_M3U }));
  await page.route('**/guide.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: epg }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'P', url: 'http://host/playlist.m3u' },
    ]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([
      { url: 'http://host/guide.xml', playlistIds: [] },
    ]));
  });
}

// Open the tab bar's search box (results appear once a query is typed).
async function enterSearch(page: import('@playwright/test').Page): Promise<void> {
  await enterTab(page, 'search');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();
}

test('a rejected search rebuild shows a retry hint and Enter retries the same query', async ({ context }) => {
  // Keep the intentional worker failure out of the normal page's worker audit.
  const page = await context.newPage();
  await startClock(page);
  await seedPlaylist(page, 'http://host/playlist.m3u');
  await page.route('**/playlist.m3u', route => route.fulfill({ body: '#EXTM3U\n#EXTINF:-1,Alpha\nhttp://host/a' }));
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const box = page.locator('.tab-bar-search-input');
  await box.fill('alpha');
  await expect(page.locator('.search-channel-tile')).toBeVisible();
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: { task: string; id: number; payload?: { reset?: boolean } }) {
      const reset = message.task === 'search.index' && message.payload?.reset;
      if (!reset && message.task !== 'search.query') return post.apply(this, arguments as never);
      if (reset) Worker.prototype.postMessage = post;
      this.dispatchEvent(new MessageEvent('message', {
        data: { kind: 'success', id: message.id, result: reset ? { accepted: false } : null },
      }));
    } as Worker['postMessage'];
  });
  const failed = page.waitForEvent('console', msg => msg.text().includes('event=search.worker.recovery.failed'));
  await box.fill('alph');
  await expect(page.locator('.search-empty')).toHaveText('Search failed. Try again.');
  expect((await failed).text()).toContain('reason=missing stage=rebuild outcome=rejected');
  await expect(page.locator('.search-channel-tile')).toHaveCount(0);
  await runTimers(page, CONFIG.SEARCH.INDEX_RETRY_DELAY_MS);
  await box.press('Enter');
  await expect(page.locator('.search-channel-tile')).toContainText('Alpha');
  await expect(page.locator('.search-empty')).toHaveCount(0);
});

test('M3U channel results retain visible space above matching programmes', async ({ page }) => {
  await startClock(page);
  const start = new Date(NOW.getTime() + HOUR_MS);
  const stop = new Date(start.getTime() + 60 * 60 * 1000);
  const epg = `<tv>
    <channel id="one"><display-name>Channel One</display-name></channel>
    <programme channel="one" start="${xmltvTime(start)}" stop="${xmltvTime(stop)}">
      <title>Programme One</title>
    </programme>
  </tv>`;
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: SAMPLE_M3U }));
  await page.route('**/guide.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: epg }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'P', url: 'http://host/playlist.m3u' },
    ]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://host/guide.xml', playlistIds: [] }]));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('one');

  const channel = page.locator('#view-search .search-channel-tile').first();
  const programme = page.locator('#view-search .search-program-row').first();
  await expect(channel).toContainText('Channel One');
  await expect(programme).toContainText('Programme One');
  await expect.poll(async () => {
    const channelBox = await channel.boundingBox();
    const programmeBox = await programme.boundingBox();
    if (!channelBox || !programmeBox) return false;
    return channelBox.height >= 80
      && channelBox.y + channelBox.height <= programmeBox.y;
  }).toBe(true);
});

// A guide source that lands after a program row took the ring reruns the
// query; the row keeps the ring through the rerun.
test('a focused program row keeps the ring when a late guide source reruns the query', async ({ page }) => {
  await startClock(page);
  const at = (hours: number): string => xmltvTime(NOW.getTime() + hours * HOUR_MS);
  const guide = (channel: string, title: string, from: number): string => `<tv>
    <channel id="${channel}"><display-name>${channel}</display-name></channel>
    <programme channel="${channel}" start="${at(from)}" stop="${at(from + 1)}"><title>${title}</title></programme>
  </tv>`;
  const m3u = ['#EXTM3U', '#EXTINF:-1 tvg-id="c1",Alpha', 'http://host/a', '#EXTINF:-1 tvg-id="c2",Bravo', 'http://host/b'];
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: m3u.join('\n') }));
  await page.route('**/guide.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: guide('c1', 'Report One', 1) }));
  let releaseLate!: () => void;
  const late = new Promise<void>((resolve) => { releaseLate = resolve; });
  await page.route('**/late.xml', async (route) => {
    await late;
    await route.fulfill({ status: 200, contentType: 'application/xml', body: guide('c2', 'Report Two', 2) });
  });
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'P', url: 'http://host/playlist.m3u' },
    ]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([
      { url: 'http://host/guide.xml', playlistIds: [] },
      { url: 'http://host/late.xml', playlistIds: [] },
    ]));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  await input.fill('report');
  const rows = page.locator('#view-search .search-program-row');
  const first = rows.filter({ hasText: 'Report One' });
  await expect(rows).toHaveCount(1);
  await input.press('ArrowDown');
  await expect(first).toHaveClass(/\bfocused\b/);

  releaseLate();
  // The rerun's results carry the late program.
  await expect(rows.filter({ hasText: 'Report Two' })).toHaveCount(1);
  await expect(first).toHaveClass(/\bfocused\b/);
  await expect(page.locator('.focused:visible')).toHaveCount(1);
});

test('M3U-only results show channels as a rail, one Down above the programs', async ({ page }) => {
  await startClock(page);
  const start = new Date(NOW.getTime() + HOUR_MS);
  const stop = new Date(start.getTime() + 60 * 60 * 1000);
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 40; i++) lines.push(`#EXTINF:-1 tvg-id="c${i}",Show ${i}`, `http://host/${i}.m3u8`);
  const programmes = [1, 2, 3].map(i => `
    <channel id="c${i}"><display-name>Show ${i}</display-name></channel>
    <programme channel="c${i}" start="${xmltvTime(start)}" stop="${xmltvTime(stop)}">
      <title>Show Hour ${i}</title>
    </programme>`).join('');
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: lines.join('\n') }));
  await page.route('**/guide.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: `<tv>${programmes}</tv>` }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'P', url: 'http://host/playlist.m3u' },
    ]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://host/guide.xml', playlistIds: [] }]));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  await input.fill('show');

  const tiles = page.locator('#view-search .search-channel-rail .search-channel-tile');
  await expect(page.locator('#view-search .search-program-row').first()).toBeVisible();
  await expect.poll(() => tiles.count()).toBeGreaterThan(3);
  const boxes = await tiles.evaluateAll(els => els.slice(0, 4).map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top };
  }));
  expect(new Set(boxes.map(b => b.y)).size).toBe(1);
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThan(boxes[i - 1].x);

  await input.press('ArrowDown');
  const focused = page.locator('#view-search .focused');
  await expect(focused).toHaveCount(1);
  await expect(focused).toHaveClass(/\bsearch-channel-tile\b/);
  await page.keyboard.press('ArrowDown');
  await expect(focused).toHaveCount(1);
  await expect(focused).toHaveClass(/\bsearch-program-row\b/);
});

test('the worker reopens the last channel of a packed playlist with its stored index', async ({ page }) => {
  const lines = ['#EXTM3U'];
  for (let i = 0; i < 4000; i++) {
    lines.push(`#EXTINF:-1,${i === 3999 ? 'Needle' : `Title ${i}`}`, `http://host/${i}.m3u8`);
  }
  let downloads = 0;
  await page.route('**/playlist.m3u', route => {
    downloads++;
    return route.fulfill({ contentType: 'application/x-mpegurl', body: lines.join('\n') });
  });
  await seedPlaylist(page, 'http://host/playlist.m3u');
  await trackWorkerTasks(page);
  const written = page.waitForEvent('console', msg => msg.text().includes('event=playlist.cache.write.completed'));
  await page.goto('/');
  await written;
  expect((await workerTasks(page)).posted).toEqual(expect.arrayContaining(['cache.measure-held', 'cache.write-held']));

  const ready = page.waitForEvent('console', msg => msg.text().includes('event=search.index.ready'));
  await page.reload();
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('needle');
  await expect(page.locator('#view-search [data-channel-index="3999"]')).toContainText('Needle');
  expect((await ready).text()).toContain('persisted=1 built=0');
  expect(downloads).toBe(1);
});

test('a query matching over 100 channels shows 100, and Right stops at the last', async ({ page }) => {
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 120; i++) lines.push(`#EXTINF:-1,Show ${i}`, `http://host/${i}.m3u8`);
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: lines.join('\n') }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'P', url: 'http://host/playlist.m3u' },
    ]));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  await input.fill('show');
  const rail = page.locator('#view-search [data-search-virtual="channels-rail"]');
  await expect(rail.locator('.search-virtual-rail-spacer')).toHaveAttribute('style', /width:\s*30000px/);

  await input.press('ArrowDown');
  const focusedIndex = () => page.locator('#view-search .focused').evaluate(el =>
    el.closest<HTMLElement>('[data-search-index]')?.dataset.searchIndex);
  await expect.poll(focusedIndex).toBe('0');
  for (let i = 0; i < 99; i++) await page.keyboard.press('ArrowRight');
  await expect.poll(focusedIndex).toBe('99');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(focusedIndex).toBe('99');
  await expect(page.locator('#view-search .focused')).toHaveCount(1);
  await expect(rail.locator('.search-virtual-rail-spacer')).toHaveAttribute('style', /width:\s*30000px/);
});

test('search matches local channels only (no movies or series rails) and plays a channel result', async ({ page }) => {
  await seedSearch(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);

  await page.locator('.tab-bar-search-input').fill('one');
  await expect(page.locator('#view-search .catalog-tile[data-channel-index="0"]')).toContainText('Channel One');
  await expect(page.locator('#view-search .catalog-tile[data-stream-id]')).toHaveCount(0);
  await expect(page.locator('#view-search .catalog-tile[data-series-id]')).toHaveCount(0);

  // Hand off from the tab-bar box to the results (Down), then focus the channel
  // tile via a bubbling nav:hover before OK.
  await page.locator('.tab-bar-search-input').press('ArrowDown');
  await page.locator('#view-search .catalog-tile[data-channel-index="0"]')
    .evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
});

interface WorkerEvent {
  event: 'created' | 'terminated';
  generation: number;
}

// The app worker idles out only once nothing, Search included, retains it.
function workerLifecycle(page: import('@playwright/test').Page): WorkerEvent[] {
  const events: WorkerEvent[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    const event = /event=worker\.lifecycle\.(created|terminated)/.exec(text);
    const generation = /generation=(\d+)/.exec(text);
    if (event && generation) {
      events.push({ event: event[1] as WorkerEvent['event'], generation: Number(generation[1]) });
    }
  });
  return events;
}

// The worker generation alive now, which Search holds.
function heldWorker(lifecycle: WorkerEvent[]): number {
  const last = lifecycle[lifecycle.length - 1];
  expect(last?.event).toBe('created');
  return last.generation;
}

async function workerEnded(lifecycle: WorkerEvent[], generation: number): Promise<void> {
  await expect.poll(() => lifecycle.some(e => e.event === 'terminated' && e.generation === generation)).toBe(true);
}

// Every worker created has ended: nothing holds one any more.
async function noWorkerAlive(lifecycle: WorkerEvent[]): Promise<void> {
  await expect.poll(() => lifecycle.filter(e => e.event === 'created')
    .filter(c => !lifecycle.some(e => e.event === 'terminated' && e.generation === c.generation)).length).toBe(0);
}

async function pressKey(page: import('@playwright/test').Page, keyCode: number): Promise<void> {
  await page.evaluate((code) => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { keyCode: code, bubbles: true }));
  }, keyCode);
}

for (const [key, name, view] of [[403, 'red', '#view-epg'], [406, 'blue', '#view-settings']] as const) {
  test(`a channel played from Search lets the app worker go, and ${name} from playback keeps it gone`, async ({ page }) => {
    const lifecycle = workerLifecycle(page);
    await seedSearch(page);
    await routeLiveManifest(page);
    await trackWorkerTasks(page);
    await page.goto('/');
    await liveLoaded(page);
    await enterSearch(page);
    await page.locator('.tab-bar-search-input').fill('one');
    const tile = page.locator('#view-search .catalog-tile[data-channel-index="0"]');
    await expect(tile).toContainText('Channel One');
    await page.locator('.tab-bar-search-input').press('ArrowDown');
    await tile.evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
    const held = heldWorker(lifecycle);
    await page.keyboard.press('Enter');
    await expect(page.locator('#view-player')).toBeVisible();
    // The worker Search held ends with playback.
    await workerEnded(lifecycle, held);

    const before = (await workerTasks(page)).posted.length;
    await pressKey(page, key);
    await expect(page.locator(view)).toBeVisible();
    // The destination's own refresh and idle work runs its course: whatever
    // worker it starts, Search asks nothing of it and holds none.
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => new Promise(resolve => {
      (window as unknown as { requestIdleCallback(cb: () => void, o: { timeout: number }): void })
        .requestIdleCallback(() => setTimeout(resolve, 0), { timeout: 10_000 });
    }));
    await noWorkerAlive(lifecycle);
    const after = (await workerTasks(page)).posted.slice(before);
    expect(after.filter(task => task === 'search.index' || task === 'search.query')).toEqual([]);
  });
}

// Regression: Blue from Search results opened Settings under the box still
// open, so Search kept its session and the worker.
test('Blue from Search results opens Settings, closing the box and letting the worker go', async ({ page }) => {
  const lifecycle = workerLifecycle(page);
  await seedSearch(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('one');
  const tile = page.locator('#view-search .catalog-tile[data-channel-index="0"]');
  await expect(tile).toContainText('Channel One');
  await page.locator('.tab-bar-search-input').press('ArrowDown');
  await expect(page.locator('#view-search .focused')).toHaveCount(1);
  await expect(page.locator('.tab-bar-search.expanded')).toHaveCount(1);
  const held = heldWorker(lifecycle);

  await pressKey(page, 406);
  await expect(page.locator('#view-settings')).toBeVisible();
  await expect(page.locator('.tab-bar-search.expanded')).toHaveCount(0);
  await expect(page.locator('.tab-bar-item[data-section="settings"].active')).toHaveCount(1);
  await workerEnded(lifecycle, held);
});

// Regression: moving onto the Search tab opened a Search session, and held
// the worker, behind a box that never opened.
test('highlighting the Search tab with its box closed starts no Search', async ({ page }) => {
  await seedSearch(page);
  await routeLiveManifest(page);
  await trackWorkerTasks(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'settings');
  await expect(page.locator('#view-settings')).toBeVisible();
  const barFocused = page.locator('.tab-bar .focused');
  await expect.poll(async () => {
    if (!await barFocused.count()) await pressKey(page, 38);
    return barFocused.count();
  }).toBe(1);
  await expect(barFocused).toContainText('Settings');
  const before = (await workerTasks(page)).posted.length;
  await pressKey(page, 39);
  await expect(page.locator('.tab-bar .search-icon.focused')).toHaveCount(1);
  await expect(page.locator('.tab-bar-search.expanded')).toHaveCount(0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await workerTasks(page)).posted.slice(before).filter(task => task.startsWith('search.'))).toEqual([]);
});

test('a wide virtual search rail keeps its full scrollable width', async ({ page }) => {
  await seedSearch(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('one');

  const rail = page.locator('[data-search-virtual="channels-rail"]');
  await expect(rail.locator('.search-virtual-rail-spacer')).toBeVisible();
  const metrics = await rail.evaluate((element) => {
    const spacer = element.querySelector<HTMLElement>('.search-virtual-rail-spacer');
    if (!spacer) throw new Error('virtual rail spacer not found');
    spacer.style.width = '12000000px';
    element.scrollLeft = element.scrollWidth;
    return {
      flexShrink: getComputedStyle(spacer).flexShrink,
      spacerWidth: spacer.getBoundingClientRect().width,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      scrollLeft: element.scrollLeft,
    };
  });

  expect(metrics.flexShrink).toBe('0');
  expect(metrics.spacerWidth).toBe(12_000_000);
  expect(metrics.scrollWidth).toBeGreaterThanOrEqual(12_000_000);
  // Past 2^23px a scroll offset is float-rounded, so allow 1px either way.
  expect(Math.abs(metrics.scrollLeft - (metrics.scrollWidth - metrics.clientWidth)))
    .toBeLessThanOrEqual(1);
});

test('program search shows XMLTV metadata and toggles a future reminder', async ({ page }) => {
  await seedSearch(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);

  await page.locator('.tab-bar-search-input').fill('report');
  const result = page.locator('#view-search .search-program-row');
  await expect(result).toContainText('Future Report');
  await expect(result).toContainText('Channel One');
  await expect(result).toContainText('Set reminder');
  // Only the poster rails bleed; a list keeps both screen margins.
  const box = await result.boundingBox();
  expect(Math.round(box!.x)).toBe(64);
  expect(Math.round(1920 - box!.x - box!.width)).toBe(64);

  await result.click();
  await expect(result).toContainText('Reminder set');
  await expect.poll(async () =>
    (await readUserDataStore(page, 'reminders')).length).toBe(1);
});

test('program results at the largest text size do not overlap, and Down keeps the focused one in view', async ({ page }) => {
  await startClock(page);
  const base = NOW.getTime() + HOUR_MS;
  const programmes = Array.from({ length: 6 }, (_, i) => {
    const start = new Date(base + i * 60 * 60 * 1000);
    const stop = new Date(start.getTime() + 60 * 60 * 1000);
    return `<programme channel="one" start="${xmltvTime(start)}" stop="${xmltvTime(stop)}">
      <title>Report ${i}</title><category>News</category></programme>`;
  }).join('');
  await seedSearch(page);
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    body: `<tv><channel id="one"><display-name>Channel One</display-name></channel>${programmes}</tv>`,
  }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('report');
  const rows = page.locator('#view-search .search-program-row');
  await expect(rows.nth(2)).toBeVisible();

  // The rows keep the 8px gap the list's stride reserves, so CSS and JS
  // drifting apart either way shows.
  const gaps = () => rows.evaluateAll((els) => {
    const rects = els.map(el => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    return rects.slice(1).map((rect, i) => rect.top - rects[i].bottom);
  });
  const expectGaps = async () => {
    const found = await gaps();
    expect(found.length).toBeGreaterThan(1);
    for (const gap of found) expect(gap).toBeCloseTo(8, 0);
  };
  await expectGaps();
  // Each row holds its own lines.
  const contained = await rows.first().evaluate((row) => {
    const box = row.getBoundingClientRect();
    return Array.from(row.querySelectorAll('.search-program-time, .search-program-channel'))
      .every(el => el.getBoundingClientRect().bottom <= box.bottom);
  });
  expect(contained).toBe(true);

  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  const focused = page.locator('#view-search .search-program-row.focused');
  await expect(focused).toContainText('Report 5');
  const [focusBox, scrollBox] = await Promise.all([
    focused.boundingBox(),
    page.locator('[data-search-virtual="programmes"]').boundingBox(),
  ]);
  expect(focusBox!.y + focusBox!.height).toBeLessThanOrEqual(scrollBox!.y + scrollBox!.height + 1);
  await expectGaps();
});

test('tile names in the result rails at the largest text size stay inside their rail', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('one');
  const rail = page.locator('#view-search [data-search-virtual="channels-rail"]');
  await expect(rail.locator('.catalog-tile-name').first()).toBeVisible();
  const overhang = await rail.evaluate((el) => {
    const spacer = el.querySelector('.search-virtual-rail-spacer')!.getBoundingClientRect();
    const name = el.querySelector('.catalog-tile-name')!.getBoundingClientRect();
    return name.bottom - spacer.bottom;
  });
  expect(overhang, 'channels-rail').toBeLessThanOrEqual(0.5);
});

test('a reminder set in Search shows in the timeline guide it returns to', async ({ page }) => {
  await seedSearch(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  const detail = page.locator('#view-epg .epg-hero');
  await expect(detail).toContainText('Future Report');
  await expect(detail.locator('.epg-bell-glyph.set')).toHaveCount(0);

  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('report');
  const result = page.locator('#view-search .search-program-row');
  await result.click();
  await expect(result).toContainText('Reminder set');
  await expect.poll(async () => {
    await pressBack(page);
    return page.locator('#view-epg').isVisible();
  }).toBe(true);

  await expect(detail.locator('.epg-bell-glyph.set')).toHaveCount(1);
});

const BACK = 461;
async function pressBack(page: import('@playwright/test').Page): Promise<void> {
  // Back reaches the app even from the search box (an input passthrough key).
  await page.evaluate((code) => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { keyCode: code, bubbles: true }));
  }, BACK);
}

test('recent searches drop down over the current view, refill the query, and clear without confirming', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['one', 'Channel']));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);

  const dropdown = page.locator('.search-history-dropdown');
  const tiles = dropdown.locator('.search-history-tile');
  const input = page.locator('.tab-bar-search-input');
  await expect(tiles).toHaveText(['one', 'Channel']);
  await liveLoaded(page);
  await expect(page.locator('#view-search')).toBeHidden();

  // Down from the box focuses the first recent search; Up from the top row
  // goes straight back to the box, past the clear button, which Right reaches.
  await input.press('ArrowDown');
  await expect(tiles.first()).toHaveClass(/focused/);
  await page.keyboard.press('ArrowUp');
  await expect(input).toBeFocused();
  await expect(dropdown.locator('[data-history-clear]')).not.toHaveClass(/focused/);
  await input.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(tiles.nth(1)).toHaveClass(/focused/);
  await page.keyboard.press('ArrowRight');
  await expect(dropdown.locator('[data-history-clear]')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowUp');
  await expect(input).toBeFocused();
  await expect(dropdown.locator('.search-history-panel')).toBeVisible();

  // OK on a recent search refills the query and shows its results.
  await input.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('one');
  await expect(page.locator('#view-search .catalog-tile[data-channel-index="0"]')).toContainText('Channel One');
  await expect(dropdown.locator('.search-history-panel')).toBeHidden();

  // Emptying the box restores the view underneath and drops the recent
  // searches back down; clearing them puts focus back in the box.
  await input.fill('');
  await liveLoaded(page);
  await expect(tiles).toHaveCount(2);
  await dropdown.locator('[data-history-clear]').click();
  await expect(page.locator('.confirmation-prompt:not(.hidden)')).toHaveCount(0);
  await expect(dropdown.locator('.search-history-panel')).toBeHidden();
  await liveLoaded(page);
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('iptv_search_history'))).toBeNull();

  // With nothing left below, Down and OK keep the remote in the box.
  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(input).toBeFocused();
  await page.keyboard.type('one');
  await expect(input).toHaveValue('one');
});

test('picking a recent search that matches nothing keeps the remote in the box', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['zzz']));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  await expect(page.locator('.search-history-tile')).toHaveText(['zzz']);
  await input.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('zzz');
  await expect(page.locator('#view-search')).toBeVisible();
  await expect(input).toBeFocused();
});

test('a click on the dimmed view leaves search and restores the tab underneath', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['one']));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const dropdown = page.locator('.search-history-dropdown');
  await expect(dropdown.locator('.search-history-tile')).toHaveCount(1);

  await page.mouse.click(200, 800);
  await expect(dropdown.locator('.search-history-panel')).toBeHidden();
  await expect(page.locator('.tab-bar-search.expanded')).toHaveCount(0);
  await liveLoaded(page);
  await expect(page.locator('.tab-bar-item[data-section="epg"]')).toHaveClass(/active/);
  await expect(page.locator('.tab-bar .search-icon')).not.toHaveClass(/active/);
});

test('recent searches line up with the search input, not the icon', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['one']));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const panel = page.locator('.search-history-panel');
  await expect(panel).toBeVisible();
  const [panelBox, inputBox] = await settled(() => Promise.all([
    panel.boundingBox(), page.locator('.tab-bar-search-input').boundingBox(),
  ]));
  expect(Math.abs(panelBox!.x - inputBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs((panelBox!.x + panelBox!.width) - (inputBox!.x + inputBox!.width))).toBeLessThanOrEqual(1);
});

// Regression: at 150% text the French "clear" label spilled past the panel.
test('a long clear label at the largest text size widens recent searches to fit', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['one']));
    localStorage.setItem('iptv_locale', JSON.stringify('fr'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const panel = page.locator('.search-history-panel');
  await expect(panel).toBeVisible();
  const [panelBox, clearBox] = await Promise.all([
    panel.boundingBox(), page.locator('.search-history-clear').boundingBox(),
  ]);
  expect(clearBox!.x + clearBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width);
});

test('Right after the pointer hid the ring in recent searches shows it, not the clear button', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['one', 'Channel', 'abc']));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);

  const dropdown = page.locator('.search-history-dropdown');
  const first = dropdown.locator('.search-history-tile').first();
  await page.locator('.tab-bar-search-input').press('ArrowDown');
  await expect(first).toHaveClass(/\bfocused\b/);
  // Onto the tile, then off it inside the panel: the ring hides.
  await first.hover();
  await dropdown.locator('.search-history-title').hover();
  await expect(first).not.toHaveClass(/\bfocused\b/);
  await page.keyboard.press('ArrowRight');
  await expect(first).toHaveClass(/\bfocused\b/);
  await expect(dropdown.locator('.search-history-clear')).not.toHaveClass(/\bfocused\b/);
});

// Regression: Back from a recent search or a result used to jump to Live.
test('Back steps from recent searches and results to the box, then to the view search opened over', async ({ page }) => {
  await seedSearch(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_search_history', JSON.stringify(['one']));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('#view-epg')).toBeVisible();
  await enterSearch(page);

  const dropdown = page.locator('.search-history-dropdown');
  const input = page.locator('.tab-bar-search-input');
  await input.press('ArrowDown');
  await expect(dropdown.locator('.search-history-tile').first()).toHaveClass(/focused/);
  await pressBack(page);
  await expect(dropdown.locator('.search-history-panel')).toBeHidden();
  await expect(input).toBeFocused();
  await expect(page.locator('#view-epg')).toBeVisible();

  await input.fill('one');
  await expect(page.locator('#view-search .catalog-tile[data-channel-index="0"]')).toContainText('Channel One');
  await input.press('ArrowDown');
  await expect(page.locator('#view-search .focused')).toHaveCount(1);
  await pressBack(page);
  await expect(input).toBeFocused();
  await expect(page.locator('#view-search')).toBeVisible();
  await expect(page.locator('#view-search .focused')).toHaveCount(0);

  await pressBack(page);
  await expect(page.locator('.tab-bar-search.expanded')).toHaveCount(0);
  await expect(page.locator('#view-epg')).toBeVisible();
  await expect(page.locator('.focused:visible')).toHaveCount(1);
});

test('opening a search result records the query as a recent search', async ({ page }) => {
  await seedSearch(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('one');
  const channel = page.locator('#view-search .catalog-tile[data-channel-index="0"]');
  await expect(channel).toContainText('Channel One');
  await page.locator('.tab-bar-search-input').press('ArrowDown');
  await channel.evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('iptv_search_history'))).toBe('["one"]');
});

// Hover a row, then let the pointer leave it: the highlight hides but focus stays.
async function hoverThenLeave(el: import('@playwright/test').Locator): Promise<void> {
  await el.evaluate((node) => {
    node.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true }));
    node.dispatchEvent(new CustomEvent('nav:unhover', { bubbles: true }));
  });
}

test('after the pointer leaves a result, the first key shows it and the next one moves', async ({ page }) => {
  await seedSearch(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('channel');
  const tile = (index: number) => page.locator(`#view-search .catalog-tile[data-channel-index="${String(index)}"]`);
  await expect(tile(1)).toBeVisible();
  await page.locator('.tab-bar-search-input').press('ArrowDown');
  // Step along the channel results, which search moves through by itself.
  const section = await tile(0).evaluate((el) =>
    el.closest<HTMLElement>('[data-search-section]')?.dataset.searchSection ?? '');
  const along = section === 'channels-rail' ? 'ArrowRight' : 'ArrowDown';
  await hoverThenLeave(tile(0));
  await expect(page.locator('#view-search .focused')).toHaveCount(0);

  await page.keyboard.press(along);
  await expect(tile(0)).toHaveClass(/\bfocused\b/);
  await page.keyboard.press(along);
  await expect(tile(1)).toHaveClass(/\bfocused\b/);
});

test('Up back to the box leaves no ring on a result, while typing too', async ({ page }) => {
  await seedSearch(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  await input.fill('on');
  const tile = page.locator('#view-search .catalog-tile[data-channel-index="0"]');
  await expect(tile).toContainText('Channel One');
  await input.press('ArrowDown');
  await expect(page.locator('#view-search .focused')).toHaveCount(1);

  for (let i = 0; i < 4; i++) {
    if (await input.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('ArrowUp');
  }
  await expect(input).toBeFocused();
  await expect(page.locator('#view-search .focused')).toHaveCount(0);
  await page.keyboard.type('e');
  await expect(page.locator('#view-search [data-search-query]')).toHaveAttribute('data-search-query', 'one');
  await expect(tile).toBeVisible();
  await expect(page.locator('#view-search .focused')).toHaveCount(0);
});

test('Down from the box after Up rings a result at once, and one Right moves', async ({ page }) => {
  await seedSearch(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  // Two channel tiles, so Right has a neighbor on the line.
  await input.fill('channel');
  await expect(page.locator('#view-search .search-channel-tile')).toHaveCount(2);
  await expect(page.locator('#view-search .search-view')).toHaveAttribute('data-search-partial', 'false');
  await input.press('ArrowDown');
  const focused = page.locator('#view-search .focused');
  await expect(focused).toHaveCount(1);
  const first = await focused.getAttribute('data-key');

  for (let i = 0; i < 4; i++) {
    if (await input.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('ArrowUp');
  }
  await expect(input).toBeFocused();
  await expect(focused).toHaveCount(0);

  await input.press('ArrowDown');
  await expect(focused).toHaveCount(1);
  await expect(focused).toHaveAttribute('data-key', first ?? '');
  await page.keyboard.press('ArrowRight');
  await expect(focused).toHaveCount(1);
  await expect(focused).not.toHaveAttribute('data-key', first ?? '');
});

test('Left and Right keep a program result on its line, past the channel tiles above', async ({ page }) => {
  await seedSearch(page);
  await startClock(page);
  const start = new Date(NOW.getTime() + HOUR_MS);
  const stop = new Date(start.getTime() + 60 * 60 * 1000);
  const lines = ['#EXTM3U'];
  for (let i = 1; i <= 8; i++) lines.push(`#EXTINF:-1 tvg-id="c${i}" group-title="News",One ${i}`, `http://host/${i}.m3u8`);
  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: lines.join('\n') }));
  await page.route('**/guide.xml', (route) => route.fulfill({ status: 200, contentType: 'application/xml', body: `<tv>
    <channel id="c1"><display-name>One 1</display-name></channel>
    <programme channel="c1" start="${xmltvTime(start)}" stop="${xmltvTime(stop)}"><title>One Show</title></programme>
  </tv>` }));
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const input = page.locator('.tab-bar-search-input');
  await input.fill('one');
  const row = page.locator('#view-search .search-program-row');
  await expect(row).toContainText('One Show');
  await expect(page.locator('#view-search .search-channel-tile')).toHaveCount(8);
  await input.press('ArrowDown');
  await row.evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
  await expect(row).toHaveClass(/\bfocused\b/);

  const focused = page.locator('#view-search .focused');
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    await page.keyboard.press(key);
    await expect(focused).toHaveCount(1);
    await expect(row).toHaveClass(/\bfocused\b/);
  }
});

test('Left and Right keep a recent search on its line', async ({ page }) => {
  await seedSearch(page);
  const history = Array.from({ length: 10 }, (_, i) => `query number ${String(i + 1)} ${'x'.repeat(i % 3 * 6)}`);
  await page.addInitScript((list) => {
    localStorage.setItem('iptv_search_history', JSON.stringify(list));
  }, history);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  const tiles = page.locator('.search-history-dropdown .search-history-tile');
  await expect(tiles).toHaveCount(10);
  const tops = await tiles.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  const lineStarts = tops.map((top, i) => (i > 0 && top !== tops[i - 1] ? i : -1)).filter((i) => i > 0);
  // The tiles wrap onto at least three lines.
  expect(lineStarts.length).toBeGreaterThanOrEqual(2);

  await page.locator('.tab-bar-search-input').press('ArrowDown');
  await expect(tiles.first()).toHaveClass(/\bfocused\b/);
  const ringOn = async (i: number) => {
    await tiles.nth(i).evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
    await expect(tiles.nth(i)).toHaveClass(/\bfocused\b/);
  };
  // The start of the second line, and the end of the second line.
  await ringOn(lineStarts[0]);
  await page.keyboard.press('ArrowLeft');
  await expect(tiles.nth(lineStarts[0])).toHaveClass(/\bfocused\b/);
  await ringOn(lineStarts[1] - 1);
  await page.keyboard.press('ArrowRight');
  await expect(tiles.nth(lineStarts[1] - 1)).toHaveClass(/\bfocused\b/);
});

test('a Cyrillic query finds a channel written in Latin letters without AI', async ({ page }) => {
  await seedSearch(page);
  await routeLiveManifest(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterSearch(page);
  await page.locator('.tab-bar-search-input').fill('чаннел');
  await expect(page.locator('#view-search .catalog-tile[data-channel-index="0"]')).toContainText('Channel One');
});
