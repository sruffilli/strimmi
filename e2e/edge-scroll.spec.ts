import {
  dismissPlayerOsd,
  liveLoaded,
  test,
  expect,
  enterTab,
  neuterVideo,
  routeLiveManifest,
  routePlaylist,
  seedPlaylist,
  type Page,
  runTimers,
  startClock,
  holdClock,
  CONFIG,
} from './helpers';
import type { Locator } from '@playwright/test';

// Pointer edge-hover scrolling: a horizontal track marked data-edge-scroll
// scrolls itself while the pointer rests near one of its ends, after a dwell,
// and stops on anything that is not that pointer resting there.

// Every test starts the page clock, so the edge scroll's frames and timers
// can be held and run: what a test measures is clock time, not machine speed.

const EDGE_INSET = 20;
const DWELL_MS = CONFIG.NAVIGATION.EDGE_SCROLL_DWELL_MS;
const MIN_SPEED = CONFIG.NAVIGATION.EDGE_SCROLL_MIN_SPEED_PX_PER_SECOND;
const MAX_SPEED = CONFIG.NAVIGATION.EDGE_SCROLL_MAX_SPEED_PX_PER_SECOND;
const DWELL_PROBE_MS = 100;
const STILL_MS = 800;
const RATE_SAMPLE_MS = 500;
// The controller eases from its slowest to its fastest speed; anything well
// past the top speed is extra motion (stacked smooth scrolls or hover-driven
// scrollIntoView) riding along.
const MAX_RATE = MAX_SPEED * 1.25;
const MIN_RATE = MIN_SPEED * 0.75;
type EdgeSide = 'left' | 'right' | 'outer-left' | 'outer-right';

const left = (track: Locator): Promise<number> => track.evaluate((el) => el.scrollLeft);

// Reads until two reads agree: with the clock held, only a native smooth
// scroll can still be moving the track.
async function settledLeft(track: Locator): Promise<number> {
  let last = Number.NaN;
  await expect.poll(async () => {
    const now = await left(track);
    const settled = now === last;
    last = now;
    return settled;
  }, { intervals: [100], timeout: 5000 }).toBe(true);
  return last;
}
const maxLeft = (track: Locator): Promise<number> =>
  track.evaluate((el) => el.scrollWidth - el.clientWidth);
const ownerScope = (page: Page) =>
  page.locator('[data-ring-owner]').getAttribute('data-focus-scope');

// What a stray scroll of the page itself, rather than the pointed track, would move.
const pageScroll = (page: Page) => page.evaluate(() => ({
  x: window.scrollX,
  y: window.scrollY,
  root: document.scrollingElement ? document.scrollingElement.scrollTop : 0,
  rails: Array.from(document.querySelectorAll('.catalog-rails')).map((el) => el.scrollTop),
}));

async function expectEdgeTrack(track: Locator): Promise<void> {
  await expect(track).toBeVisible();
  await expect(track).toHaveAttribute('data-edge-scroll');
  expect(await maxLeft(track), 'the track must overflow to scroll').toBeGreaterThan(40);
}

// The part of the track on screen: the edge zones sit inside it.
async function visibleBox(track: Locator) {
  return track.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: Math.max(r.left, 0),
      right: Math.min(r.right, window.innerWidth),
      top: Math.max(r.top, 0),
      bottom: Math.min(r.bottom, window.innerHeight),
    };
  });
}

// Genuine mouse movement onto the track's left/right edge zone or its middle.
async function pointAt(
  page: Page,
  track: Locator,
  where: EdgeSide | 'center',
): Promise<{ x: number; y: number }> {
  const box = await visibleBox(track);
  const x = where === 'outer-left' ? 1 : where === 'outer-right' ? 1918
    : where === 'left' ? box.left + EDGE_INSET
    : where === 'right' ? box.right - EDGE_INSET : (box.left + box.right) / 2;
  const y = Math.round((box.top + box.bottom) / 2);
  await page.mouse.move(x, y, { steps: 4 });
  return { x, y };
}

// A small real movement that stays inside the same edge zone.
async function nudge(page: Page, at: { x: number; y: number }): Promise<void> {
  await page.mouse.move(at.x, at.y - 3);
  await page.mouse.move(at.x, at.y);
}

// Lets the clock run again and waits for the track to move on.
async function expectScrolling(track: Locator, dir: 'left' | 'right', from: number, by = 24): Promise<number> {
  await track.page().clock.resume();
  await expect.poll(() => left(track), { timeout: 5000 })[dir === 'right' ? 'toBeGreaterThan' : 'toBeLessThan'](
    dir === 'right' ? from + by : from - by);
  return left(track);
}

// Moves at the controller's own speed: not stacked with other motion, and not
// held back by a re-render undoing its writes. The floor applies only while
// enough track remains to keep moving for the whole sample.
// A rail bleeds to the screen's left edge while its first poster rests on
// the 80px keyline.
async function expectLeftBleed(track: Locator): Promise<void> {
  const geometry = await track.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const first = el.querySelector('.catalog-tile')!.getBoundingClientRect();
    return { left: box.left, right: box.right, first: first.left - box.left + el.scrollLeft };
  });
  expect(geometry.left, 'the rail bleeds to the left edge').toBe(0);
  expect(geometry.right, 'the rail reaches the right edge').toBeGreaterThanOrEqual(1912);
  expect(Math.round(geometry.first), 'the first poster rests on the keyline').toBe(64);
}

async function expectSteadyRate(page: Page, track: Locator): Promise<void> {
  await holdClock(page);
  const from = await left(track);
  const room = await maxLeft(track) - from;
  await runTimers(page, RATE_SAMPLE_MS);
  const moved = Math.abs(await settledLeft(track) - from);
  await page.clock.resume();
  const rate = (moved * 1000) / RATE_SAMPLE_MS;
  expect(rate, 'edge scroll ran faster than its own speed').toBeLessThan(MAX_RATE);
  expect(moved).toBeGreaterThan(0);
  if (room > 600) expect(rate, 'edge scroll fell behind its own speed').toBeGreaterThan(MIN_RATE);
}

// The box stops moving once a sliding panel has come to rest.
async function expectAtRest(track: Locator): Promise<void> {
  let last = '';
  await expect.poll(async () => {
    const now = await track.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return `${String(r.left)},${String(r.top)}`;
    });
    const settled = now === last;
    last = now;
    return settled;
  }, { intervals: [100] }).toBe(true);
}

// Settles within a couple of samples (a continuous scroll never does, and
// stacked smooth scrolls would keep drifting), then holds while the pointer
// stays where it is.
async function expectStopped(page: Page, track: Locator): Promise<number> {
  let last = Number.NaN;
  await expect.poll(async () => {
    const now = await left(track);
    const settled = now === last;
    last = now;
    return settled;
  }, { intervals: [150], timeout: 5000 }).toBe(true);
  await runTimers(page, STILL_MS);
  expect(await left(track), 'the track restarted without real pointer movement').toBe(last);
  return last;
}

// Inside the edge, the dwell holds the track still before it moves. Hovering
// a clipped tab may first bring it into view once, so compare two positions
// inside the dwell rather than the position before the move. The clock stays
// held, short of the dwell, until the caller runs it.
async function enterEdgeAndDwell(page: Page, track: Locator, side: EdgeSide) {
  await holdClock(page);
  const at = await pointAt(page, track, side);
  await settledLeft(track);
  await runTimers(page, DWELL_PROBE_MS);
  const from = await settledLeft(track);
  await runTimers(page, DWELL_MS - DWELL_PROBE_MS - 20);
  expect(await left(track), 'the track scrolled before the dwell').toBe(from);
  return { at, from };
}

// One M3U playlist with `channels` live channels matching "alpha".
async function seedChannels(page: Page, channels = 60): Promise<void> {
  const m3u = ['#EXTM3U', ...Array.from({ length: channels }, (_, i) => [
    `#EXTINF:-1 tvg-id="ch${String(i)}" group-title="News",Alpha Channel ${String(i)}`,
    `http://streams.example.com/ch${String(i)}.m3u8`,
  ]).flat()].join('\n');
  await routePlaylist(page, m3u);
  await seedPlaylist(page);
}

// `count` URL playlists, each its own group of channels, so the Guide and
// player-sidebar playlist tabs overflow.
const GROUP_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWX';
async function seedPlaylists(page: Page, count = 24): Promise<void> {
  await page.route('**/p*.m3u', (route) => {
    const index = Number(/p(\d+)\.m3u/.exec(route.request().url())?.[1] ?? '0');
    const body = ['#EXTM3U', ...[0, 1].map((j) => [
      `#EXTINF:-1 group-title="Group ${GROUP_LETTERS[index]}",Channel ${String(index)}-${String(j)}`,
      `http://streams.example.com/${String(index)}-${String(j)}.m3u8`,
    ]).flat()].join('\n');
    return route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body });
  });
  await page.addInitScript((n) => {
    localStorage.setItem('iptv_playlists', JSON.stringify(Array.from({ length: n }, (_, i) =>
      ({ id: `p${String(i)}`, name: `Playlist ${String(i)}`, url: `http://host/p${String(i)}.m3u` }))));
  }, count);
}

// After a long edge scroll the remote carries on from what the pointer rests
// on, not from a tile the scroll left far behind.
async function scrollFarThenKey(
  page: Page,
  track: Locator,
  tiles: string,
  how: 'key' | 'cursor-hidden',
  outer = false,
): Promise<void> {
  await pointAt(page, track, 'center');
  await expectScrolling(track, 'right', (await enterEdgeAndDwell(page, track, outer ? 'outer-right' : 'right')).from);
  await expect.poll(() => left(track), { timeout: 20_000 }).toBeGreaterThan(2400);
  if (how === 'cursor-hidden') {
    await page.evaluate(() => document.dispatchEvent(
      new CustomEvent('cursorStateChange', { bubbles: true, detail: { visibility: false } })));
  }
  const far = await left(track);
  await page.keyboard.press('ArrowRight');
  const ring = track.locator(`${tiles}.focused`);
  await expect(ring).toHaveCount(1);
  await expect.poll(() => ring.evaluate((tile) => {
    const r = tile.closest('[data-edge-scroll]')!.getBoundingClientRect();
    const b = tile.getBoundingClientRect();
    return b.left >= r.left - 1 && b.right <= r.right + 1;
  }), { message: 'the ring is on screen in the rail' }).toBe(true);
  await runTimers(page, STILL_MS);
  await settledLeft(track);
  expect(await left(track), 'the remote jumped back from where the rail was')
    .toBeGreaterThan(far - 300);
}

test('after a long edge scroll, the remote continues from the pointed result of a virtual Search rail', async ({ page }) => {
  test.setTimeout(90_000);
  await seedChannels(page, 80);
  await startClock(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'search');
  const input = page.locator('.tab-bar-search-input');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();
  await input.fill('alpha');
  const channels = page.locator('#view-search [data-search-virtual="channels-rail"]');
  await expect(channels.locator('.catalog-tile').first()).toBeVisible();
  await input.press('ArrowDown');
  await expect(input).not.toBeFocused();
  await expectEdgeTrack(channels);
  await scrollFarThenKey(page, channels, '.catalog-tile', 'cursor-hidden', true);
});

test('Search: a virtual results rail scrolls far and keeps a usable ring; a hidden cursor or document stops a rail', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await seedChannels(page, 80);
  await startClock(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'search');
  const input = page.locator('.tab-bar-search-input');
  await expect(page.locator('.tab-bar-search.expanded')).toBeVisible();
  await input.fill('alpha');
  const channels = page.locator('#view-search [data-search-virtual="channels-rail"]');
  await expect(channels.locator('.catalog-tile').first()).toBeVisible();
  await expectEdgeTrack(channels);
  await expectLeftBleed(channels);
  // Hand the keys from the box to the results.
  await input.press('ArrowDown');
  await expect(input).not.toBeFocused();
  const firstKey = await channels.locator('.catalog-tile').first().getAttribute('data-key');
  const before = await pageScroll(page);

  await pointAt(page, channels, 'center');
  await expectScrolling(channels, 'right', (await enterEdgeAndDwell(page, channels, 'right')).from);
  await expectSteadyRate(page, channels);
  await expect.poll(() => left(channels), { timeout: 30_000 }).toBeGreaterThan(2400);
  await pointAt(page, channels, 'center');
  const far = await expectStopped(page, channels);
  // The virtual window moved on: the first result is gone and the view is filled.
  await expect(channels.locator(`.catalog-tile[data-key="${firstKey ?? ''}"]`)).toHaveCount(0);
  const visible = channels.locator('.catalog-tile');
  const onScreen = await visible.evaluateAll((tiles) => tiles.filter((tile) => {
    const r = tile.parentElement!.closest('[data-search-virtual]')!.getBoundingClientRect();
    const box = tile.getBoundingClientRect();
    return box.left >= r.left - 1 && box.right <= r.right + 1;
  }).map((tile) => tile.getAttribute('data-key')));
  expect(onScreen.length).toBeGreaterThan(2);

  // Hover a result where the rail stopped, then the remote moves from it.
  const target = channels.locator(`.catalog-tile[data-key="${onScreen[1] ?? ''}"]`);
  const box = await target.boundingBox();
  if (!box) throw new Error('no on-screen result');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await page.keyboard.press('ArrowRight');
  const ring = page.locator('#view-search .catalog-tile.focused');
  await expect(ring).toHaveCount(1);
  await expect.poll(() => ring.evaluate((tile) => {
    const r = tile.closest('[data-search-virtual]')!.getBoundingClientRect();
    const b = tile.getBoundingClientRect();
    return b.left >= r.left - 1 && b.right <= r.right + 1;
  })).toBe(true);
  expect(await left(channels), 'the ring stayed in the scrolled window').toBeGreaterThan(far - 1000);
  await page.screenshot({ path: testInfo.outputPath('search-virtual-edge-scroll.png') });

  // A cursor the TV hides stops a rail (webOS cursorStateChange).
  await pointAt(page, channels, 'center');
  await expectScrolling(channels, 'right', (await enterEdgeAndDwell(page, channels, 'right')).from);
  await page.evaluate(() => document.dispatchEvent(
    new CustomEvent('cursorStateChange', { bubbles: true, detail: { visibility: false } })));
  expect(await expectStopped(page, channels)).toBeLessThan(await maxLeft(channels));

  // So does a hidden document.
  await pointAt(page, channels, 'center');
  await expectScrolling(channels, 'right', (await enterEdgeAndDwell(page, channels, 'right')).from);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await expectStopped(page, channels)).toBeLessThan(await maxLeft(channels));
  expect((await pageScroll(page)).y).toBe(before.y);
});

test('Guide playlist tabs scroll and reverse without selecting a playlist, and a press stops them', async ({ page }) => {
  test.setTimeout(60_000);
  await seedPlaylists(page);
  await startClock(page);
  await page.goto('/');
  await liveLoaded(page);
  const tabs = page.locator('#view-epg .playlist-tabs');
  await expect(tabs.locator('.playlist-tab')).toHaveCount(25);
  await expectEdgeTrack(tabs);
  const active = tabs.locator('.playlist-tab.active');
  await expect(active).toHaveText('All');
  const firstChannel = await page.locator('#view-epg .tl-name:visible').first().textContent();
  const before = await pageScroll(page);

  await pointAt(page, tabs, 'center');
  await expectScrolling(tabs, 'right', (await enterEdgeAndDwell(page, tabs, 'right')).from);
  await expectSteadyRate(page, tabs);
  await expect.poll(() => left(tabs), { timeout: 10_000 }).toBeGreaterThan(300);
  await pointAt(page, tabs, 'center');
  const turned = await expectStopped(page, tabs);
  await enterEdgeAndDwell(page, tabs, 'left');
  await expectScrolling(tabs, 'left', turned);
  await pointAt(page, tabs, 'center');
  await expectStopped(page, tabs);

  await expect(active).toHaveText('All');
  await expect(tabs.locator('.playlist-tab.active')).toHaveCount(1);
  expect(await page.locator('#view-epg .tl-name:visible').first().textContent()).toBe(firstChannel);
  expect(await pageScroll(page)).toEqual(before);

  // Pressing the pointer stops it even before the button comes up.
  const { from } = await enterEdgeAndDwell(page, tabs, 'right');
  await expectScrolling(tabs, 'right', from);
  await page.mouse.down();
  expect(await expectStopped(page, tabs)).toBeLessThan(await maxLeft(tabs));
  await page.mouse.up();
});

test('player sidebar tabs scroll without switching playlists and stop when the pointer leaves the window', async ({ page }) => {
  await neuterVideo(page);
  await routeLiveManifest(page);
  await seedPlaylists(page);
  await startClock(page);
  await page.goto('/');
  await liveLoaded(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await dismissPlayerOsd(page);
  await page.keyboard.press('ArrowLeft');
  const sidebar = page.locator('#player-sidebar');
  await expect(sidebar).toBeVisible();
  const tabs = sidebar.locator('.sidebar-tabs');
  await expectEdgeTrack(tabs);
  await expectAtRest(tabs);
  const active = await sidebar.locator('.sidebar-tab.active').textContent();
  const playing = await sidebar.locator('.sidebar-ch-item.playing').textContent();
  const scope = await ownerScope(page);

  await pointAt(page, tabs, 'center');
  await expectScrolling(tabs, 'right', (await enterEdgeAndDwell(page, tabs, 'right')).from);
  await expectSteadyRate(page, tabs);
  await expect(sidebar).toBeVisible();

  // The pointer leaves the window: a mouseout with no related target.
  await page.evaluate(() => {
    document.documentElement.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
    document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: null }));
  });
  expect(await expectStopped(page, tabs)).toBeLessThan(await maxLeft(tabs));
  await expect(sidebar.locator('.sidebar-tab.active')).toHaveText(active ?? '');
  await expect(sidebar.locator('.sidebar-ch-item.playing')).toHaveText(playing ?? '');
  expect(await ownerScope(page)).toBe(scope);
});

// channelKey mirrors src/utils/channel.ts (fnv1a of the URL sans query/fragment).
function channelKey(url: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

test('a prompt that takes the keys stops the scroll, and the pointer cannot scroll the surface under it', async ({ page }) => {
  test.setTimeout(90_000);
  await neuterVideo(page);
  await routeLiveManifest(page);
  await seedPlaylists(page);
  await startClock(page);
  await page.goto('/');
  await liveLoaded(page);

  // A PIN-locked group: a reminder launch into it asks for the PIN.
  await enterTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const prompt = page.locator('.parental-pin-prompt');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(prompt.locator('h2')).toContainText('Confirm');
  await prompt.locator('.parental-pin-input').fill('1234');
  await expect(page.locator('#view-parental-controls')).toBeVisible();
  await page.locator('[data-parental-group]').filter({ hasText: 'Group A' }).first().click();
  await page.locator('[data-parental-tab="options"]').click();
  await page.locator('#parental-duration [data-value="once"]').click();
  await page.locator('[data-parental-back]').click();
  await enterTab(page, 'epg');
  const tabs = page.locator('#view-epg .playlist-tabs');
  await liveLoaded(page);
  await expectEdgeTrack(tabs);

  await pointAt(page, tabs, 'center');
  const { at, from } = await enterEdgeAndDwell(page, tabs, 'right');
  await expectScrolling(tabs, 'right', from);
  await page.evaluate((reminderChannelKey) => document.dispatchEvent(
    new CustomEvent('webOSRelaunch', { detail: { reminderChannelKey } })),
  channelKey('http://streams.example.com/0-1.m3u8'));
  await expect(prompt).toBeVisible();
  await expect.poll(() => ownerScope(page)).toBe('prompt.parental_pin');
  const stopped = await expectStopped(page, tabs);
  expect(stopped).toBeLessThan(await maxLeft(tabs));

  // Real movement in the edge of a track the prompt covers does nothing.
  await nudge(page, at);
  await runTimers(page, DWELL_MS + STILL_MS);
  expect(await left(tabs)).toBe(stopped);
  await expect(prompt).toBeVisible();
});
