import {
  liveLoaded,
  test,
  expect,
  enterTab,
  isChromium53,
  type Page,
  routeLiveManifest,
  routePlaylist,
  seedPlaylist,
  pinClock,
  NOW,
  xmltvTime,
  startClock,
  runTimers,
} from './helpers';
import { contrast, normalizeHex } from '../src/config/custom-theme';
import { THEMES } from '../src/config/themes';
import { fnv1a } from '../src/utils/channel-identity';

// EPG guide: the LIVE badge and the day/time-zone handling, on a pinned clock.

// The guide shows before its cache write lands, so this waits for the entry.
async function ageCachedGuide(page: Page, url: string, timestamp: number): Promise<void> {
  await expect.poll(() => page.evaluate(({ url, timestamp }) => new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open('iptv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('epg-cache', 'readwrite');
      const store = tx.objectStore('epg-cache');
      const read = store.get(url);
      read.onerror = () => reject(read.error);
      read.onsuccess = () => {
        if (read.result) store.put({ ...read.result, timestamp });
      };
      tx.oncomplete = () => {
        db.close();
        resolve(!!read.result);
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    };
  }), { url, timestamp }), { message: 'EPG cache entry was not stored' }).toBe(true);
}

// The next launch's cached-guide read waits for `releaseGuideRead(page)`.
async function holdGuideRead(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { releaseGuide: () => void };
    const released = new Promise<void>((resolve) => { w.releaseGuide = resolve; });
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      const request = get.call(this, query);
      if (this.name !== 'epg-cache') return request;
      Object.defineProperty(request, 'onsuccess', {
        set(listener: (event: Event) => void) {
          IDBRequest.prototype.addEventListener.call(request, 'success', (event: Event) => {
            void released.then(() => listener.call(request, event));
          });
        },
      });
      return request;
    };
  });
}

async function releaseGuideRead(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { releaseGuide: () => void }).releaseGuide());
}

test('stale cached EPG stays visible while a refresh is in flight', async ({ page }) => {
  const now = new Date('2024-03-09T12:00:00Z');
  const epgUrl = 'http://epg.example.com/guide.xml';
  const epg = (title: string) => `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="one"><display-name>Channel One</display-name></channel>
<programme channel="one" start="20240309110000 +0000" stop="20240309130000 +0000"><title>${title}</title></programme>
</tv>`;
  let epgRequests = 0;
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });

  await routePlaylist(page);
  await seedPlaylist(page);
  await pinClock(page, now);
  await page.route('**/guide.xml', async (route) => {
    epgRequests++;
    if (epgRequests > 1) await refreshGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/xml',
      body: epg(epgRequests === 1 ? 'Cached Show' : 'Fresh Show'),
    });
  });

  try {
    await page.goto('/');
    const nowPlaying = page.locator('.epg-hero-title');
    await expect(nowPlaying).toContainText('Cached Show');

    await ageCachedGuide(page, epgUrl, now.getTime() - 24 * 60 * 60 * 1000);

    await page.reload();
    await expect.poll(() => epgRequests).toBe(2);
    await expect(nowPlaying).toContainText('Cached Show');

    releaseRefresh();
    await expect(nowPlaying).toContainText('Fresh Show');
  } finally {
    releaseRefresh();
  }
});

test('the Guide opens before the cached guide is read', async ({ page }) => {
  await routePlaylist(page);
  await seedPlaylist(page);
  await pinClock(page);
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="one"><display-name>Channel One</display-name></channel>
<programme channel="one" start="20240309110000 +0000" stop="20240309130000 +0000"><title>Cached Show</title></programme>
</tv>`,
  }));
  await page.goto('/');
  const firstRow = page.locator('.tl-row').first();
  await expect(page.locator('.epg-hero-title')).toHaveText('Cached Show');

  // The next launch's guide read never completes.
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      if (this.name === 'epg-cache') return {} as IDBRequest;
      return get.call(this, query);
    };
  });
  await page.reload();
  await liveLoaded(page);
  await expect(firstRow).toBeVisible();
});

test('the auto-played channel shows its programme once the cached guide is read', async ({ page }) => {
  await routePlaylist(page);
  await routeLiveManifest(page);
  await seedPlaylist(page);
  await pinClock(page);
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="one"><display-name>Channel One</display-name></channel>
<programme channel="one" start="20240309110000 +0000" stop="20240309130000 +0000"><title>Cached Show</title></programme>
</tv>`,
  }));
  await page.goto('/');
  await expect(page.locator('.epg-hero-title')).toHaveText('Cached Show');
  await page.keyboard.press('Enter');
  await expect(page.locator('.osd-channel-name')).toHaveText('Channel One');
  await page.evaluate(() => localStorage.setItem('iptv_auto_play', 'true'));

  await holdGuideRead(page);
  await page.reload();
  await expect(page.locator('.osd-channel-name')).toHaveText('Channel One');
  await expect(page.locator('.osd-programme-title')).toHaveCount(0);

  await releaseGuideRead(page);
  await expect(page.locator('.osd-programme-title')).toHaveText('Cached Show');
});

test('a Guide opened while the cached guide is read shows it once read', async ({ page }) => {
  const now = new Date('2024-03-09T12:00:00Z');
  let guideRequests = 0;
  await routePlaylist(page);
  await seedPlaylist(page);
  await pinClock(page, now);
  await page.route('**/guide.xml', async (route) => {
    // Only the first launch downloads; the refresh of the aged copy hangs.
    if (++guideRequests > 1) return;
    await route.fulfill({
      status: 200,
      contentType: 'application/xml',
      body: `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="one"><display-name>Channel One</display-name></channel>
<programme channel="one" start="20240309110000 +0000" stop="20240309130000 +0000"><title>Cached Show</title></programme>
</tv>`,
    });
  });
  await page.goto('/');
  await expect(page.locator('.epg-hero-title')).toContainText('Cached Show');
  await ageCachedGuide(page, 'http://epg.example.com/guide.xml', now.getTime() - 24 * 60 * 60 * 1000);

  await holdGuideRead(page);
  await page.reload();
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('#view-epg')).toBeVisible();
  await releaseGuideRead(page);
  await expect(page.locator('.epg-hero-title')).toContainText('Cached Show');
});

test.describe('EPG live badge', () => {
  // Fixed "now" placed inside the middle program so the hero displays LIVE.
  // UTC device + +0000 EPG keeps wall-clock == absolute time, so the live/past/
  // future split is unambiguous regardless of timezone mode.

  const M3U = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="ch1" group-title="News",Channel 1',
    'http://streams.example.com/ch1.m3u8',
  ].join('\n');

  const EPG = `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="ch1"><display-name>Channel 1</display-name></channel>
<programme channel="ch1" start="20240309100000 +0000" stop="20240309110000 +0000"><title>Earlier Show</title></programme>
<programme channel="ch1" start="20240309110000 +0000" stop="20240309130000 +0000"><title>Live Show</title></programme>
<programme channel="ch1" start="20240309130000 +0000" stop="20240309140000 +0000"><title>Later Show</title></programme>
</tv>`;

  async function setup(page: Page): Promise<void> {
    await routePlaylist(page, M3U);
    await page.route('**/epg.xml', r => r.fulfill({ status: 200, contentType: 'application/xml', body: EPG }));
    await pinClock(page);
    await page.addInitScript(() => {
      localStorage.setItem('iptv_playlists', JSON.stringify([{ id: 'p1', name: 'P', url: 'http://host/playlist.m3u' }]));
      localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://host/epg.xml', playlistIds: [] }]));
      localStorage.setItem('iptv_tz_mode', JSON.stringify('device'));
    });
  }

  test('the EPG marks the currently-airing program with a pulsing LIVE badge', async ({ page }) => {
    await setup(page);
    await page.goto('/');
    await liveLoaded(page);

    // Open the guide (Red / Programme Guide remote key).
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 403, bubbles: true })));
    await expect(page.locator('#view-epg')).toBeVisible();
    await expect(page.locator('.epg-hero-title')).toHaveText('Live Show');

    const badge = page.locator('.epg-hero .live-badge');
    await expect(badge).toHaveCount(1);
    await expect(badge).toHaveText(/LIVE/);

    const dot = badge.locator('.live-badge-dot');
    await expect(dot).toHaveCount(1);
    await expect(dot).toHaveCSS('animation-name', 'liveBadgeDotPulse');
    await expect(dot).toHaveCSS('animation-iteration-count', 'infinite');

    if (!isChromium53()) {
      const anim = await dot.evaluate((el) => {
        const a = el.getAnimations()[0];
        const opacities = (a.effect as KeyframeEffect).getKeyframes().map((k) => k.opacity);
        return { playState: a.playState, distinctOpacities: new Set(opacities).size };
      });
      expect(anim.playState).toBe('running');
      expect(anim.distinctOpacities).toBeGreaterThan(1);
    }

    // Earlier show is no longer live when focused in timeline.
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.epg-hero-title')).toHaveText('Earlier Show');
    await expect(page.locator('.epg-hero .live-badge')).toHaveCount(0);
  });

  // The search box's focus styling is reached two ways: a `.focused` class the
  // D-pad path adds, and `:focus-within` for pointer focus. Chromium 53 does
  // not know `:focus-within`, so keep `.focused` in its own rule.
  test('the EPG search box keeps its focus styling without :focus-within', async ({ page }) => {
    await setup(page);
    await page.goto('/');
    await liveLoaded(page);
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 403, bubbles: true })));
    await expect(page.locator('#view-epg')).toBeVisible();

    const wrap = page.locator('.epg-search-wrap');
    await expect(wrap).toHaveCount(1);
    const styles = await wrap.evaluate((element) => {
      const read = (): { outline: string; border: string; bg: string } => {
        const computed = getComputedStyle(element);
        return {
          outline: computed.outlineStyle,
          border: computed.borderTopColor,
          bg: computed.backgroundColor,
        };
      };
      const idle = read();
      element.classList.add('focused');
      const pillFocused = read();
      element.classList.add('is-open');
      const openFocused = read();
      element.classList.remove('focused', 'is-open');
      return { idle, pillFocused, openFocused };
    });

    expect(styles.pillFocused.bg).not.toBe(styles.idle.bg);
    expect(styles.pillFocused.border).not.toBe(styles.idle.border);
    expect(styles.openFocused.outline).not.toBe('none');
    expect(styles.openFocused.border).not.toBe(styles.idle.border);
  });

  test('the LIVE badge keeps pulsing when the OS prefers reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setup(page);
    await page.goto('/');
    await liveLoaded(page);

    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 403, bubbles: true })));
    await expect(page.locator('#view-epg')).toBeVisible();
    await expect(page.locator('.epg-hero-title')).toHaveText('Live Show');

    const dot = page.locator('.epg-hero .live-badge .live-badge-dot');
    await expect(dot).toHaveCount(1);
    await expect(dot).toHaveCSS('animation-name', 'liveBadgeDotPulse');
  });
});

// [M6 declutter] Schedule-layout-only tests (#epg-channels / #epg-programmes /
// #epg-dates) removed; timeline layout is locked permanently.
test('stored schedule preference is ignored and Guide opens in timeline layout', async ({ page }) => {
  await routePlaylist(page);
  await seedPlaylist(page);
  await page.addInitScript(() => localStorage.setItem('iptv_guide_layout', JSON.stringify('schedule')));
  await pinClock(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('.epg-tl-surface')).toBeVisible();
  await expect(page.locator('#epg-channels')).toHaveCount(0);
  await expect(page.locator('#epg-programmes')).toHaveCount(0);
});

test('timeline aligns playlist and mapped guide logos without moving names', async ({ page }) => {
    await pinClock(page);
    await seedPlaylist(page);
    await page.addInitScript(() => localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([
      { url: 'http://host/guide.xml', playlistIds: [] },
      { url: 'http://host/backup.xml', playlistIds: [] },
    ])));
    await routePlaylist(page, `#EXTM3U
#EXTINF:-1 tvg-id="ch1" tvg-logo="http://host/a.png",Alpha
http://host/a
#EXTINF:-1 tvg-id="ch2",Bravo
http://host/b
#EXTINF:-1 tvg-id="ch3" tvg-logo="http://host/missing.png",Charlie
http://host/c
#EXTINF:-1 tvg-id="ch4",Delta
http://host/d
#EXTINF:-1 tvg-id="ch5" tvg-logo="http://host/missing.png",Echo
http://host/e
#EXTINF:-1 tvg-id="ch6" tvg-logo="http://host/missing.png",Foxtrot
http://host/f`);
    await page.route('**/guide.xml', route => route.fulfill({
      contentType: 'application/xml',
      body: `<tv>
        <channel id="ch1"><display-name>Alpha</display-name><icon src="http://host/c.png"/></channel>
        <channel id="ch2"><display-name>Bravo</display-name><icon src="http://host/broken.png"/></channel>
        <channel id="ch3"><display-name>Charlie</display-name><icon src="http://host/missing.png"/></channel>
        <channel id="ch5"><display-name>Echo</display-name><icon src="http://host/other.png"/></channel>
        <channel id="ch6"><display-name>Foxtrot</display-name><icon src="http://host/other.png"/></channel>
        <programme channel="ch2" start="20240309110000 +0000" stop="20240309123000 +0000"><title>P</title></programme>
        <programme channel="ch3" start="20240309110000 +0000" stop="20240309123000 +0000"><title>Q</title></programme>
      </tv>`,
    }));
    await page.route('**/backup.xml', route => route.fulfill({
      contentType: 'application/xml',
      body: `<tv>
        <channel id="ch2"><display-name>Bravo</display-name><icon src="http://host/b.png"/></channel>
        <channel id="ch3"><display-name>Charlie</display-name><icon src="http://host/d.png"/></channel>
        <channel id="ch5"><display-name>Echo</display-name><icon src="http://host/e.png"/></channel>
        <programme channel="ch2" start="20240309110000 +0000" stop="20240309123000 +0000"><title>R</title></programme>
      </tv>`,
    }));
    await page.route('http://host/*.png', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="20" fill="orange"/></svg>',
    }));
    await page.route('http://host/missing.png', route => route.fulfill({ status: 404, body: '' }));
    await page.route('http://host/broken.png', route => route.fulfill({ status: 404, body: '' }));
    await page.route('http://host/other.png', route => route.fulfill({ status: 404, body: '' }));
    await page.goto('/');
    await liveLoaded(page);
    await enterTab(page, 'epg');
    const rows = page.locator('.tl-row');
    const logoSize = 52;
    const logoWidth = '52px';
    const initial = rows.nth(3).locator('.channel-logo-placeholder');
    await expect(initial).toHaveText('D');
    await expect(initial).toHaveCSS('width', logoWidth);
    await expect(rows.nth(4).locator('img.channel-logo')).toHaveAttribute('src', 'http://host/e.png');
    const blank = rows.nth(5).locator('.channel-logo-wrap');
    await expect(blank).toBeEmpty();
    await expect(blank).not.toHaveClass(/channel-logo-placeholder/);
    await expect(blank).toHaveCSS('width', logoWidth);
    await expect(blank).toHaveCSS('height', logoWidth);
    for (const [index, src] of ['http://host/a.png', 'http://host/b.png', 'http://host/d.png'].entries()) {
      const row = rows.nth(index);
      const logo = row.locator('img.channel-logo');
      await expect(logo).toHaveAttribute('src', src);
      const box = (await logo.boundingBox())!;
      expect([box.width, box.height]).toEqual([logoSize, logoSize]);
      const name = (await row.locator('.tl-name, .epg-ch-name').boundingBox())!;
      expect(box.x + box.width).toBeLessThan(name.x);
      expect(Math.abs(box.y + box.height / 2 - name.y - name.height / 2)).toBeLessThanOrEqual(1);
    }
  });

async function openTimelineGuide(page: Page): Promise<void> {
  await routePlaylist(page);
  await seedPlaylist(page);
  await page.addInitScript(() => localStorage.setItem('iptv_guide_layout', JSON.stringify('timeline')));
  await pinClock(page, new Date('2024-03-09T12:10:00Z'));
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200,
    contentType: 'application/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="one"><display-name>Channel One</display-name></channel>
<channel id="two"><display-name>Channel Two</display-name></channel>
<programme channel="one" start="20240309110000 +0000" stop="20240309123000 +0000"><title>Show One</title></programme>
<programme channel="one" start="20240309123000 +0000" stop="20240309133000 +0000"><title>Show Two</title></programme>
<programme channel="one" start="20240309133000 +0000" stop="20240309150000 +0000"><title>Show Three</title></programme>
<programme channel="one" start="20240309150000 +0000" stop="20240309160000 +0000"><title>Show Five</title></programme>
<programme channel="two" start="20240309090000 +0000" stop="20240309120000 +0000"><title>Show Early</title></programme>
<programme channel="two" start="20240309120000 +0000" stop="20240309140000 +0000"><title>Show Four</title></programme>
</tv>`,
  }));
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('.epg-tl-surface')).toBeVisible();
}

test('the timeline keeps program times legible in every theme', async ({ page }) => {
  await openTimelineGuide(page);
  const cell = page.locator('.tl-cell').filter({ hasText: 'Show Two' });
  await expect(cell.locator('.tl-time')).toBeVisible();
  for (const { id } of THEMES) {
    const [time, under] = await cell.evaluate((el, theme) => {
      document.documentElement.dataset.theme = theme;
      return [getComputedStyle(el.querySelector('.tl-time')!).color, getComputedStyle(el).backgroundColor];
    }, id);
    expect(contrast(normalizeHex(time)!, normalizeHex(under)!), `time contrast in ${id}`).toBeGreaterThanOrEqual(3);
  }
});

test('the timeline guide follows the remote, the pointer, and the wheel', async ({ page }) => {
  await openTimelineGuide(page);
  await expect(page.locator('.epg-tl-count')).toHaveText(/\b2 channels\b/);
  const surface = page.locator('.epg-tl-surface');
  const hero = page.locator('.epg-hero');
  await expect(hero).toContainText('Show One');
  const stack = await page.evaluate(() => {
    const nowLine = document.querySelector('.tl-now-line')!;
    const layer = document.querySelector('.tl-layer')!;
    return {
      nowLineZ: Number(getComputedStyle(nowLine).zIndex),
      layerZ: Number(getComputedStyle(layer).zIndex),
      pointerEvents: getComputedStyle(nowLine).pointerEvents,
    };
  });
  expect(stack.nowLineZ).toBe(2);
  expect(stack.layerZ).toBe(1);
  expect(stack.nowLineZ).toBeGreaterThan(stack.layerZ);
  expect(stack.pointerEvents).toBe('none');

  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.epg-tl-focus')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowRight');
  await expect(hero).toContainText('Show Two');
  await page.keyboard.press('ArrowDown');
  await expect(hero).toContainText('Show Four');
  await expect(page.locator('.focused')).toHaveCount(1);

  // The 12:00-15:00 page spans the timeline's 1440px from x=480; row one (104px) sits under a 58px ruler.
  const box = (await surface.boundingBox())!;
  const xAt = (minutes: number) => box.x + 480 + (minutes / 180) * 1440;
  await page.mouse.move(xAt(120), box.y + 58 + 52);
  await expect(hero).toContainText('Show Three');
  await expect(page.locator('.focused')).toHaveCount(1);

  await page.mouse.wheel(0, 120);
  await expect(hero).toContainText('Show Four');

  // A press of the wheel would act on the ring; a real move takes the pointer's row back.
  await page.mouse.move(xAt(130), box.y + 58 + 52);
  await expect(hero).toContainText('Show Three');
  await page.mouse.click(xAt(130), box.y + 58 + 52);
  await expect(page.locator('.toast')).toContainText('Reminder set');
});

test('the timeline guide searches channels and goes down to the first match', async ({ page }) => {
  await openTimelineGuide(page);
  const hero = page.locator('.epg-hero');
  await expect(hero).toContainText('Show One');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  const searchWrap = page.locator('.epg-pill-bar .epg-search-wrap');
  for (let i = 0; i < 10 && !(await searchWrap.evaluate(el => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  const input = page.locator('.epg-pill-bar .epg-search-input');
  await expect(searchWrap).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await page.keyboard.type('Two');
  await expect(input).toHaveAttribute('data-search-pending', 'false');
  await expect(page.locator('.focused')).toHaveCount(1);

  await page.keyboard.press('ArrowDown');
  await expect(input).not.toBeFocused();
  await expect(hero).toContainText('Show Four');
  await expect(page.locator('.tl-name.is-focused:visible')).toHaveText('Channel Two');
  await expect(page.locator('.epg-tl-focus')).toHaveClass(/focused/);
  await expect(page.locator('.focused')).toHaveCount(1);
});

// The pill sits at the cells' edge toward now, every ruler time under it is
// hidden, and every other one shows.
async function expectNowPillAtEdge(page: Page, side: 'earlier' | 'later'): Promise<void> {
  const pill = page.locator(`.epg-now-pill.is-${side}`);
  await expect(pill).toBeVisible();
  const box = (await pill.boundingBox())!;
  const surface = (await page.locator('.epg-tl-surface').boundingBox())!;
  if (side === 'earlier') expect(Math.abs(box.x - (surface.x + 484))).toBeLessThanOrEqual(1);
  else expect(Math.abs(box.x + box.width - (surface.x + 1920 - 4))).toBeLessThanOrEqual(1);
  expect(await pill.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await pill.hover();
  await expect.poll(() => pill.evaluate(el => getComputedStyle(el).transform)).toContain('1.02');
  const hovered = (await pill.boundingBox())!;
  expect(Math.abs(hovered.y + hovered.height / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(1);
  await expect.poll(async () => {
    let hidden = 0;
    for (const label of await page.locator('.tl-ruler-label').all()) {
      const r = (await label.boundingBox())!;
      const under = r.x < box.x + box.width && r.x + r.width > box.x;
      if (under === await label.isVisible()) return `"${await label.textContent()}" under=${String(under)}`;
      if (under) hidden++;
    }
    return hidden > 0 ? 'ok' : 'nothing hidden';
  }).toBe('ok');
}

test('the timeline guide puts Back to now on the ruler edge toward now, hiding only the times under it', async ({ page }) => {
  await openTimelineGuide(page);
  const hero = page.locator('.epg-hero');
  const labels = page.locator('.tl-ruler-label');
  await page.keyboard.press('ArrowDown');
  for (const title of ['Show Two', 'Show Three', 'Show Five']) {
    await page.keyboard.press('ArrowRight');
    await expect(hero).toContainText(title);
  }
  await expectNowPillAtEdge(page, 'earlier');

  await page.locator('.epg-now-pill').click();
  await expect(hero).toContainText('Show One');
  await expect(page.locator('.epg-now-pill')).toHaveCount(0);
  for (const label of await labels.all()) await expect(label).toBeVisible();
  await expect(page.locator('.epg-tl-focus')).toHaveClass(/focused/);
  await expect(page.locator('.focused')).toHaveCount(1);

  await page.keyboard.press('ArrowDown');
  await expect(hero).toContainText('Show Four');
  await page.keyboard.press('ArrowLeft');
  await expect(hero).toContainText('Show Early');
  await expectNowPillAtEdge(page, 'later');

  await page.evaluate(() =>
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 403, bubbles: true })));
  await expect(page.locator('.epg-now-pill')).toHaveCount(0);
  for (const label of await labels.all()) await expect(label).toBeVisible();
});

test('the timeline guide fits the whole Back to now in a long language at the largest text size', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('iptv_locale', JSON.stringify('ru'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await openTimelineGuide(page);
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expectNowPillAtEdge(page, 'earlier');
});

test('the timeline hero sits above the grid with the channel, time, programme, and hint', async ({ page }) => {
  await openTimelineGuide(page);
  const surface = (await page.locator('.epg-tl-surface').boundingBox())!;
  const viewport = page.viewportSize()!;
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  const stage = await box('.epg-top-stage');
  const pillBar = await box('.epg-pill-bar');
  const column = await box('.tl-column');

  expect(Math.abs(stage.x - surface.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(stage.x + stage.width - viewport.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(stage.height - 294)).toBeLessThanOrEqual(1);
  expect(Math.abs(stage.y + stage.height - surface.y)).toBeLessThanOrEqual(1);
  expect(pillBar.y + pillBar.height).toBeLessThanOrEqual(stage.y + stage.height);
  expect(Math.abs(column.y + column.height - viewport.height)).toBeLessThanOrEqual(1);
  await expect(page.locator('.epg-hero')).toContainText('Channel One');
  await expect(page.locator('.epg-hero')).toContainText('11:00 – 12:30');
  await expect(page.locator('.epg-hero-title')).toHaveText('Show One');
  const title = await box('.epg-hero-title');
  expect(Math.abs(title.x - 64)).toBeLessThanOrEqual(1);
  const hint = await box('.epg-hero-hint');
  expect(Math.abs(hint.x + hint.width - (viewport.width - 64))).toBeLessThanOrEqual(1);
});

test('the open group menu shows over the timeline ruler', async ({ page }) => {
  const manyGroups = Array.from({ length: 17 }, (_, i) =>
    `#EXTINF:-1 tvg-id="c${String(i + 1)}" group-title="Group ${String(i + 1)}",Channel ${String(i + 1)}\nhttp://streams.example.com/${String(i + 1)}.m3u8`);
  await routePlaylist(page, ['#EXTM3U', ...manyGroups].join('\n'));
  await seedPlaylist(page);
  await page.addInitScript(() => localStorage.setItem('iptv_guide_layout', JSON.stringify('timeline')));
  await pinClock(page, new Date('2024-03-09T12:10:00Z'));
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('.epg-tl-surface')).toBeVisible();

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  const more = page.locator('.epg-group-more');
  for (let i = 0; i < 25 && !(await more.evaluate(el => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(more).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  const menu = page.locator('.epg-group-menu');
  await expect(menu).toBeVisible();
  const menuBox = (await menu.boundingBox())!;
  const rulerBox = (await page.locator('.tl-ruler').boundingBox())!;
  expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.epg-group-menu'),
    { x: menuBox.x + menuBox.width / 2, y: rulerBox.y + rulerBox.height / 2 })).toBe(true);
});

test('the timeline number column widens for long numbers and narrows again after filtering', async ({ page }) => {
  const channels = Array.from({ length: 1000 }, (_, i) => `#EXTINF:-1,ch${String(i + 1)}\nhttp://host/${String(i)}.m3u8`);
  await routePlaylist(page, `#EXTM3U\n${channels.join('\n')}`);
  await seedPlaylist(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_guide_layout', JSON.stringify('timeline'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('.tl-name.is-focused:visible')).toHaveText('ch1');

  const nameLeft = () => page.evaluate(() => {
    const name = Array.from(document.querySelectorAll<HTMLElement>('.tl-name.is-focused'))
      .find(el => el.offsetParent && getComputedStyle(el.parentElement!).visibility !== 'hidden')!;
    return name.getBoundingClientRect().left;
  });
  // Four digits at 150% outgrow the 48px number column.
  const open = await nameLeft();
  expect(open).toBeGreaterThan(78 + 4);

  // Three-digit results narrow the column again.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  const searchWrap = page.locator('.epg-pill-bar .epg-search-wrap');
  for (let i = 0; i < 10 && !(await searchWrap.evaluate(el => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('Enter');
  await page.keyboard.type('ch9');
  await expect(page.locator('.epg-tl-count')).toHaveText(/\b111 channels\b/);
  const found = await nameLeft();
  expect(found).toBeLessThan(open);
});

test('the timeline guide clears the hero without a channel', async ({ page }) => {
  await openTimelineGuide(page);
  await expect(page.locator('.epg-hero-title')).toBeVisible();

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  const searchWrap = page.locator('.epg-pill-bar .epg-search-wrap');
  for (let i = 0; i < 10 && !(await searchWrap.evaluate(el => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('Enter');
  await page.keyboard.type('zzz');
  await expect(page.locator('.epg-tl-empty')).toBeVisible();
  await expect(page.locator('.epg-hero-title')).toHaveCount(0);
});

// `count` URL playlists of one channel each, opening the Guide in `layout`.
async function openGuideWithPlaylists(page: Page, count: number, textSize = '100') {
  await page.route('**/p*.m3u', (route) => {
    const index = /p(\d+)\.m3u/.exec(route.request().url())?.[1] ?? '0';
    return route.fulfill({
      status: 200,
      contentType: 'application/x-mpegurl',
      body: `#EXTM3U\n#EXTINF:-1,Channel ${index}\nhttp://streams.example.com/${index}.m3u8`,
    });
  });
  await page.addInitScript(({ count, textSize }) => {
    localStorage.setItem('iptv_playlists', JSON.stringify(Array.from({ length: count }, (_, i) =>
      ({ id: `p${String(i)}`, name: `A rather long playlist name ${String(i)}`, url: `http://host/p${String(i)}.m3u` }))));
    localStorage.setItem('iptv_text_size', JSON.stringify(textSize));
  }, { count, textSize });
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
}

test('the timeline puts the playlist tabs above the hero and horizontal pill bar', async ({ page }) => {
  await openGuideWithPlaylists(page, 2);
  await expect(page.locator('.epg-tl-surface')).toBeVisible();
  const box = async (selector: string) => (await page.locator(`#view-epg ${selector}`).boundingBox())!;
  const tabs = await box('.epg-stage-left .epg-playlist-tabs');
  const hero = await box('.epg-hero');
  const pillBar = await box('.epg-pill-bar');
  const surface = await box('.epg-tl-surface');

  expect(tabs.y + tabs.height).toBeLessThanOrEqual(hero.y + 1);
  expect(hero.y + hero.height).toBeLessThanOrEqual(pillBar.y + 1);
  expect(pillBar.y + pillBar.height).toBeLessThanOrEqual(surface.y + 1);

  // Up from the active group pill reaches the tabs, Down comes back.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.epg-group-pill.active')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#view-epg .playlist-tab.active')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.epg-group-pill.active')).toHaveClass(/focused/);
  await expect(page.locator('.focused')).toHaveCount(1);
});

test('the timeline top stage scrolls many playlist tabs at the largest text size', async ({ page }) => {
  await openGuideWithPlaylists(page, 10, '150');
  const tabs = page.locator('.epg-stage-left .epg-playlist-tabs');
  await expect(tabs.locator('.playlist-tab')).toHaveCount(11);

  const viewport = page.viewportSize()!;
  for (const selector of ['.epg-group-pills', '.epg-search-wrap', '.epg-reminder-entry']) {
    const box = (await page.locator(`.epg-pill-bar ${selector}`).boundingBox())!;
    expect(box.x + box.width, `${selector} stays on screen`).toBeLessThanOrEqual(viewport.width);
  }
  expect(await tabs.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);

  // The keys reach the last tab, which scrolls into the strip.
  // The first key only shows the ring that the pointer's tab click hid.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.epg-group-pill.active')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowUp');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  const last = tabs.locator('.playlist-tab').last();
  await expect(last).toHaveClass(/focused/);
  await expect.poll(async () => {
    const strip = (await tabs.boundingBox())!;
    const box = (await last.boundingBox())!;
    return box.x >= strip.x - 1 && box.x + box.width <= strip.x + strip.width + 1;
  }).toBe(true);
  await expect(page.locator('.focused')).toHaveCount(1);
});

test('the timeline pages and scrolls while the pointer rests at its edges, and stops when it leaves', async ({ page }) => {
  const channels = Array.from({ length: 20 }, (_, i) =>
    `#EXTINF:-1 tvg-id="c${String(i + 1)}",Channel ${String(i + 1)}\nhttp://streams.example.com/${String(i + 1)}.m3u8`);
  await routePlaylist(page, ['#EXTM3U url-tvg="http://epg.example.com/guide.xml"', ...channels].join('\n'));
  // Hourly programs from six hours back to a day ahead, so there are pages to turn.
  const hour = NOW.getTime();
  const programmes = Array.from({ length: 20 }, (_, c) => Array.from({ length: 30 }, (_, h) =>
    `<programme channel="c${String(c + 1)}" start="${xmltvTime(hour + (h - 6) * 3600_000)}" stop="${xmltvTime(hour + (h - 5) * 3600_000)}"><title>Show ${String(h)}</title></programme>`).join('')).join('');
  await page.route('**/guide.xml', route => route.fulfill({
    status: 200, contentType: 'application/xml', body: `<?xml version="1.0" encoding="UTF-8"?><tv>${programmes}</tv>`,
  }));
  await seedPlaylist(page);
  await page.addInitScript(() => localStorage.setItem('iptv_guide_layout', JSON.stringify('timeline')));
  await startClock(page);
  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  const surface = page.locator('.epg-tl-surface');
  await expect(page.locator('.tl-row').first()).toBeVisible();
  const box = (await surface.boundingBox())!;
  const firstTime = page.locator('.tl-ruler-label').first();
  const layer = page.locator('.tl-layer');
  const transform = () => layer.evaluate(el => el.style.transform);
  // Reads until two reads 400 ms apart agree, then runs the clock to check nothing moves on.
  const expectStill = async (read: () => Promise<string | null>) => {
    let last: string | null = null;
    await expect.poll(async () => {
      const now = await read();
      const still = now === last;
      last = now;
      return still;
    }, { intervals: [400], timeout: 5000 }).toBe(true);
    await runTimers(page, 800);
    expect(await read()).toBe(last);
  };

  const start = await firstTime.textContent();
  await page.mouse.move(box.x + 1000, box.y + 120, { steps: 4 });
  await page.mouse.move(box.x + 1890, box.y + 120, { steps: 4 });
  await expect.poll(() => firstTime.textContent(), { timeout: 5000 }).not.toBe(start);
  await page.mouse.move(box.x + 1000, box.y + 120, { steps: 4 });
  await expectStill(() => firstTime.textContent());

  const top = await transform();
  const rowsBottom = box.y + box.height;
  await page.mouse.move(box.x + 1000, rowsBottom - 10, { steps: 4 });
  await expect.poll(transform, { timeout: 5000 }).not.toBe(top);
  await page.mouse.move(box.x + 1000, box.y + 300, { steps: 4 });
  await expectStill(transform);
  await expect(page.locator('.focused')).toHaveCount(1);
});

test('picking a past programme on a live-DVR channel seeks to its start in TIMESHIFT', async ({ page }) => {
  // NOW is 12:00Z; seed a 2h live-DVR window (10:00Z..12:00Z, media 0..7200).
  const streamUrl = 'http://streams.example.com/one.m3u8';
  const dvrKey = fnv1a(streamUrl);
  const m3u = `#EXTM3U url-tvg="http://epg.example.com/guide.xml"\n#EXTINF:-1 tvg-id="one",Channel One\n${streamUrl}\n`;
  const epg = '<?xml version="1.0" encoding="UTF-8"?><tv>'
    + '<channel id="one"><display-name>Channel One</display-name></channel>'
    + `<programme channel="one" start="${xmltvTime(NOW.getTime() - 90 * 60_000)}" stop="${xmltvTime(NOW.getTime() - 30 * 60_000)}"><title>Past Show</title></programme>`
    + `<programme channel="one" start="${xmltvTime(NOW.getTime() - 30 * 60_000)}" stop="${xmltvTime(NOW.getTime() + 30 * 60_000)}"><title>Live Show</title></programme>`
    + '</tv>';

  await routePlaylist(page, m3u);
  await routeLiveManifest(page);
  await page.route('**/guide.xml', route => route.fulfill({ status: 200, contentType: 'application/xml', body: epg }));
  await pinClock(page);
  await seedPlaylist(page);
  await page.addInitScript(({ key, now }) => {
    localStorage.setItem('iptv_guide_layout', JSON.stringify('timeline'));
    localStorage.setItem('iptv_tz_mode', JSON.stringify('device'));
    localStorage.setItem('iptv_live_dvr_windows', JSON.stringify({ [key]: { length: 7200, at: now } }));
  }, { key: dvrKey, now: NOW.getTime() });

  await page.goto('/');
  await liveLoaded(page);
  await enterTab(page, 'epg');
  await expect(page.locator('.epg-hero-title')).toHaveText('Live Show');

  // Enter the timeline grid from the Guide tab, then move left to Past Show.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.epg-hero-title')).toHaveText('Past Show');
  await expect(page.locator('.epg-hero-state.is-replay')).toBeVisible();
  await expect(page.locator('.epg-hero-hint')).toContainText('Watch from start');

  // Install a live-DVR stand-in on #video-player before confirming playback so
  // reconcileLiveDvrPosition sees the 2h window (media 0..7200) and seeks to 10:30Z (1800).
  await page.evaluate(() => {
    const v = document.getElementById('video-player') as HTMLVideoElement;
    let ct = 7200;
    Object.defineProperty(v, 'duration', { configurable: true, get: () => Infinity });
    Object.defineProperty(v, 'currentTime', { configurable: true, get: () => ct, set: (t: number) => { ct = t; } });
    Object.defineProperty(v, 'paused', { configurable: true, get: () => false });
    Object.defineProperty(v, 'seekable', {
      configurable: true,
      get: () => ({ length: 1, start: () => 0, end: () => 7200 }),
    });
  });

  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await page.evaluate(() => {
    document.getElementById('video-player')?.dispatchEvent(new Event('timeupdate'));
  });

  const osd = page.locator('#player-osd');
  await expect(osd).toBeVisible();
  await expect(osd.locator('.osd-now-label')).toHaveText('TIMESHIFT');
  await expect(osd.locator('.osd-dvr-offset')).toHaveText('-1:30:00');
  await expect(osd.locator('.osd-dvr-behind')).toHaveText('10:30');
  expect(await page.locator('#video-player').evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(1800);
});
