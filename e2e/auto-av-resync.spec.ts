import { test, expect, routePlaylist, seedPlaylist, liveLoaded } from './helpers';

const SKEW_BASE = 'http://streams.example.com/skew';
const SKEW_PLAYLIST = [
  '#EXTM3U',
  '#EXTINF:-1 group-title="Sports",Skew Test TV',
  `${SKEW_BASE}/master.m3u8`,
].join('\n');

const MASTER_M3U8 = [
  '#EXTM3U',
  '#EXT-X-VERSION:4',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Italian",LANGUAGE="it",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO="aud"',
  'video.m3u8',
].join('\n');

const VIDEO_M3U8 = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:4,\nv10.ts\n';
const AUDIO_M3U8 = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:4,\na10.ts\n';

function buildTsSegment(pid: number, streamId: number, ptsSeconds: number): Buffer {
  const ticks = Math.round(ptsSeconds * 90000);
  const pkt1 = Buffer.alloc(188, 0xff);
  pkt1[0] = 0x47;
  pkt1[1] = 0x40 | ((pid >>> 8) & 0x1f);
  pkt1[2] = pid & 0xff;
  pkt1[3] = 0x10;
  pkt1[4] = 0x00;
  pkt1[5] = 0x00;
  pkt1[6] = 0x01;
  pkt1[7] = streamId;
  pkt1[8] = 0x00;
  pkt1[9] = 0x00;
  pkt1[10] = 0x80;
  pkt1[11] = 0x80; // PTS only
  pkt1[12] = 0x05;
  pkt1[13] = 0x21 | ((Math.floor(ticks / 0x40000000) & 0x07) << 1);
  pkt1[14] = Math.floor(ticks / 0x400000) & 0xff;
  pkt1[15] = 0x01 | ((Math.floor(ticks / 0x8000) & 0x7f) << 1);
  pkt1[16] = Math.floor(ticks / 0x80) & 0xff;
  pkt1[17] = 0x01 | ((ticks & 0x7f) << 1);

  const pkt2 = Buffer.alloc(188, 0xff);
  pkt2[0] = 0x47;
  pkt2[1] = (pid >>> 8) & 0x1f;
  pkt2[2] = pid & 0xff;
  pkt2[3] = 0x10;
  return Buffer.concat([pkt1, pkt2, Buffer.from(pkt2)]);
}

async function installNativeVideoStub(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 WebAppManager',
    });

    const seeks: number[] = [];
    const osdMessages: string[] = [];
    const state = { currentTime: 20, paused: false, readyState: 4, networkState: 2 };
    const win = window as unknown as {
      __autoResyncSeeks: number[];
      __autoResyncOsdMessages: string[];
    };
    win.__autoResyncSeeks = seeks;
    win.__autoResyncOsdMessages = osdMessages;

    // Prevent Chromium from firing fatal decode errors on synthetic native HLS sources.
    document.addEventListener('error', (event) => {
      if (event.isTrusted && event.target instanceof HTMLMediaElement) {
        event.stopImmediatePropagation();
      }
    }, true);

    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get: () => state.currentTime,
      set: (value: number) => {
        seeks.push(value);
        state.currentTime = value;
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
      configurable: true,
      get: () => Infinity,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      configurable: true,
      get: () => state.readyState,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'networkState', {
      configurable: true,
      get: () => state.networkState,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
      configurable: true,
      get: () => state.paused,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'seeking', {
      configurable: true,
      get: () => false,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'seekable', {
      configurable: true,
      get: () => ({
        length: 1,
        start: () => 0,
        end: () => 30,
      }),
    });

    const origLoad = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load = function (this: HTMLMediaElement) {
      if (this.querySelector('source') || this.getAttribute('src')) {
        state.paused = false;
        setTimeout(() => {
          this.dispatchEvent(new Event('loadedmetadata'));
          this.dispatchEvent(new Event('loadeddata'));
          this.dispatchEvent(new Event('playing'));
        }, 20);
        return;
      }
      origLoad.call(this);
    };
    HTMLMediaElement.prototype.play = function () {
      state.paused = false;
      setTimeout(() => this.dispatchEvent(new Event('playing')), 0);
      return Promise.resolve();
    };

    const observer = new MutationObserver(() => {
      document.querySelectorAll('#player-osd .osd-message').forEach(el => {
        const text = (el.textContent || '').trim();
        if (text) osdMessages.push(text);
      });
    });
    window.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
  });
}

async function routeSkewHls(
  page: import('@playwright/test').Page,
): Promise<{ segmentRanges: Array<{ url: string; range: string }>; masterRequests: number }> {
  const segmentRanges: Array<{ url: string; range: string }> = [];
  let masterRequests = 0;
  const videoBuf = buildTsSegment(0x100, 0xe0, 100.0);
  const audioBuf = buildTsSegment(0x101, 0xc0, 98.02);

  await page.route(`${SKEW_BASE}/**`, (route) => {
    const req = route.request();
    const url = req.url();
    if (url.endsWith('/master.m3u8')) {
      masterRequests += 1;
      return route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: MASTER_M3U8 });
    }
    if (url.endsWith('/video.m3u8')) {
      return route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: VIDEO_M3U8 });
    }
    if (url.endsWith('/audio.m3u8')) {
      return route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: AUDIO_M3U8 });
    }
    if (url.endsWith('/v10.ts')) {
      if (req.resourceType() === 'fetch') {
        segmentRanges.push({ url, range: req.headers()['range'] || '' });
      }
      return route.fulfill({ status: 206, contentType: 'video/mp2t', body: videoBuf });
    }
    if (url.endsWith('/a10.ts')) {
      if (req.resourceType() === 'fetch') {
        segmentRanges.push({ url, range: req.headers()['range'] || '' });
      }
      return route.fulfill({ status: 206, contentType: 'video/mp2t', body: audioBuf });
    }
    return route.abort();
  });

  return {
    segmentRanges,
    get masterRequests() {
      return masterRequests;
    },
  };
}

test('auto A/V resync silently seeks once on skewed demuxed HLS when On', async ({ page }) => {
  await installNativeVideoStub(page);
  await routePlaylist(page, SKEW_PLAYLIST);
  const probe = await routeSkewHls(page);
  await seedPlaylist(page);
  await page.addInitScript(() => localStorage.setItem('iptv_auto_play', 'true'));

  await page.goto('/');
  await liveLoaded(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();

  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __autoResyncSeeks: number[] }).__autoResyncSeeks,
  )).toEqual([19.5]);

  expect(probe.segmentRanges).toHaveLength(2);
  expect(probe.segmentRanges.every(entry => entry.range === 'bytes=0-4095')).toBe(true);
  const osdMessages = await page.evaluate(() =>
    (window as unknown as { __autoResyncOsdMessages: string[] }).__autoResyncOsdMessages,
  );
  expect(osdMessages.some(msg => /resync/i.test(msg))).toBe(false);
});

test('auto A/V resync skips probing and seeking when Off', async ({ page }) => {
  await installNativeVideoStub(page);
  await routePlaylist(page, SKEW_PLAYLIST);
  const probe = await routeSkewHls(page);
  await seedPlaylist(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_auto_play', 'true');
    localStorage.setItem('iptv_auto_av_resync', 'false');
  });

  await page.goto('/');
  await liveLoaded(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect.poll(() => probe.masterRequests).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(300);

  expect(probe.segmentRanges).toEqual([]);
  const seeks = await page.evaluate(() =>
    (window as unknown as { __autoResyncSeeks: number[] }).__autoResyncSeeks,
  );
  expect(seeks).toEqual([]);
});
