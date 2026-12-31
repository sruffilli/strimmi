import {
  liveLoaded,
  test, expect, type Page, routePlaylist, routeLiveManifest, LIVE_MANIFEST, neuterVideo,
  pressStepsAndReadPlayer,
  pinClock,
} from './helpers';

// Catch-up resume markers + resume prompt.

// "Now" sits inside the middle program: Earlier (past, catch-up-able), Live, Later.
const PAST_START = Date.parse('2024-03-09T10:00:00Z');
const PAST_END = Date.parse('2024-03-09T11:00:00Z');

// A single channel that advertises catch-up, so past programs are resumable.
const CH_URL = 'http://streams.example.com/ch1.m3u8';
const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="ch1" group-title="News" catchup="default" ' +
    'catchup-source="http://streams.example.com/catchup.m3u8?start={utc}&end={utcend}" catchup-days="7",Channel 1',
  CH_URL,
].join('\n');

const EPG = `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="ch1"><display-name>Channel 1</display-name></channel>
<programme channel="ch1" start="20240309100000 +0000" stop="20240309110000 +0000"><title>Earlier Show</title></programme>
<programme channel="ch1" start="20240309110000 +0000" stop="20240309130000 +0000"><title>Live Show</title></programme>
<programme channel="ch1" start="20240309130000 +0000" stop="20240309140000 +0000"><title>Later Show</title></programme>
</tv>`;

interface Seed { startMs: number; endMs: number; position: number; duration: number; completed: boolean }

async function setup(page: Page, seed?: Seed): Promise<void> {
  await routePlaylist(page, M3U);
  await routeLiveManifest(page); // live stream for the channel
  await page.route('**/catchup.m3u8**', (r) =>
    r.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: LIVE_MANIFEST }));
  await page.route('**/epg.xml', (r) => r.fulfill({ status: 200, contentType: 'application/xml', body: EPG }));
  await pinClock(page);
  await page.addInitScript(({ url, s }) => {
    localStorage.setItem('iptv_playlists', JSON.stringify([{ id: 'p1', name: 'P', url: 'http://host/playlist.m3u' }]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://host/epg.xml', playlistIds: [] }]));
    localStorage.setItem('iptv_tz_mode', JSON.stringify('device'));
    if (!s) return;
    // Mirror channelKey(): FNV-1a of the URL with query/fragment stripped.
    const stable = url.split('#')[0].split('?')[0];
    let h = 0x811c9dc5;
    for (let i = 0; i < stable.length; i++) { h ^= stable.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    // No padStart: init scripts run before the app installs its polyfills, and
    // the simulation project has already removed the post-Chromium-53 API.
    let key = (h >>> 0).toString(16);
    while (key.length < 8) key = `0${key}`;
    const rec = {
      [`${key}|${s.startMs}`]: {
        channelKey: key, progStart: s.startMs, progEnd: s.endMs,
        position: s.position, duration: s.duration, updatedAt: s.startMs,
        completed: s.completed, expiresAt: s.endMs + 7 * 86400 * 1000,
      },
    };
    localStorage.setItem('iptv_catchup_progress', JSON.stringify(rec));
  }, { url: CH_URL, s: seed ?? null });
}

async function openEpg(page: Page): Promise<void> {
  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('#view-epg .epg-tl-surface')).toBeVisible();
  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Live Show');
}

function key(page: Page, keyCode: number): Promise<void> {
  return page.evaluate(
    (k) => { document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true })); },
    keyCode,
  );
}

// Move left from the live programme onto the earlier, already-ended program and open it.
async function focusPastProgramme(page: Page): Promise<void> {
  await key(page, 37); // LEFT → Earlier Show
  await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Earlier Show');
  await key(page, 13); // ENTER → activate
}

const partial: Seed = { startMs: PAST_START, endMs: PAST_END, position: 1800, duration: 3600, completed: false };

test.describe('EPG catch-up resume prompt', () => {
  test('selecting a partial program opens the prompt at the stored position', async ({ page }) => {
    await setup(page, partial);
    await openEpg(page);
    await focusPastProgramme(page);

    const prompt = page.locator('.catchup-resume-prompt');
    await expect(prompt).toBeVisible();
    await expect(prompt.locator('.catchup-resume-message')).toContainText('Earlier Show');
    await expect(prompt.locator('.catchup-resume-message')).toContainText('30:00'); // 1800s
    // Still in the EPG — no playback started yet.
    await expect(page.locator('#view-player')).toBeHidden();
  });

  test('Resume plays the program and dismisses the prompt', async ({ page }) => {
    await setup(page, partial);
    await openEpg(page);
    await focusPastProgramme(page);
    await expect(page.locator('.catchup-resume-prompt')).toBeVisible();

    await key(page, 13); // ENTER on Resume (default focus)
    await expect(page.locator('#view-player')).toBeVisible();
    await expect(page.locator('.catchup-resume-prompt')).toBeHidden();
  });

  test('Start Over clears the stored entry and plays from the beginning', async ({ page }) => {
    await setup(page, partial);
    await openEpg(page);
    await focusPastProgramme(page);
    await expect(page.locator('.catchup-resume-prompt')).toBeVisible();

    await key(page, 39); // RIGHT → Start Over
    await key(page, 13); // ENTER
    await expect(page.locator('#view-player')).toBeVisible();

    const stored = await page.evaluate(() => localStorage.getItem('iptv_catchup_progress'));
    expect(Object.keys(stored ? JSON.parse(stored) : {})).toHaveLength(0);
  });

  test('the program on air keeps its four actions on one line, each label unbroken', async ({ page }) => {
    const onAir = Date.parse('2024-03-09T11:00:00Z');
    await setup(page, { startMs: onAir, endMs: onAir + 7200_000, position: 1132, duration: 7200, completed: false });
    await page.addInitScript(() => localStorage.setItem('iptv_locale', JSON.stringify('zh-CN')));
    await openEpg(page);
    await key(page, 13); // Live Show is focused initially
    const buttons = page.locator('.catchup-resume-prompt:not(.hidden) .catchup-resume-btn');
    await expect(buttons).toHaveCount(4);
    const boxes = await buttons.evaluateAll(els => els.map((el) => {
      const line = parseFloat(getComputedStyle(el).fontSize) * 2; // one line, with room; two are ~3x
      const r = el.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom);
      return { top: r.top, text: r.height - pad, line };
    }));
    for (const box of boxes) {
      expect(Math.abs(box.top - boxes[0].top)).toBeLessThanOrEqual(2);
      expect(box.text).toBeLessThan(box.line);
    }
  });

  test('Cancel keeps the EPG open and does not start playback', async ({ page }) => {
    await setup(page, partial);
    await openEpg(page);
    await focusPastProgramme(page);
    await expect(page.locator('.catchup-resume-prompt')).toBeVisible();

    await key(page, 39); // RIGHT → Start Over
    await key(page, 39); // RIGHT → Cancel
    await key(page, 13); // ENTER
    await expect(page.locator('.catchup-resume-prompt')).toBeHidden();
    await expect(page.locator('#view-epg')).toBeVisible();
    await expect(page.locator('#view-player')).toBeHidden();
  });

  // Magic-Remote/mouse parity: a real click on the program cell opens the prompt,
  // and a click on Resume plays it — the click-driven activation path.
  test('a pointer click on the program opens the prompt, and clicking Resume plays it', async ({ page }) => {
    await setup(page, partial);
    await openEpg(page);

    // Move to Earlier Show so its cell sits inside the timeline viewport.
    await key(page, 37);
    await expect(page.locator('#view-epg .epg-hero-title')).toHaveText('Earlier Show');
    const focusRect = await page.locator('#view-epg .epg-tl-focus').boundingBox();
    expect(focusRect).not.toBeNull();
    await page.mouse.click(focusRect!.x + focusRect!.width / 2, focusRect!.y + focusRect!.height / 2);
    await expect(page.locator('.catchup-resume-prompt')).toBeVisible();

    await page.locator('.catchup-resume-btn[data-action="resume"]').click();
    await expect(page.locator('#view-player')).toBeVisible();
    await expect(page.locator('.catchup-resume-prompt')).toBeHidden();
  });
});

// Catch-up from the EPG on a fake element with a known duration, so the OSD
// can seek and the Pause path through the app sets the user-paused state.
async function startFakeCatchup(page: Page): Promise<void> {
  await setup(page);
  await neuterVideo(page);
  await openEpg(page);
  await focusPastProgramme(page);
  await expect(page.locator('#view-player')).toBeVisible();
  await page.locator('#video-player').evaluate((video: HTMLVideoElement) => {
    let paused = false;
    let time = 0;
    Object.defineProperty(video, 'duration', { configurable: true, get: () => 3600 });
    Object.defineProperty(video, 'currentTime', {
      configurable: true, get: () => time, set: (t: number) => { time = t; },
    });
    Object.defineProperty(video, 'paused', { configurable: true, get: () => paused });
    video.play = () => { paused = false; return Promise.resolve(); };
    video.pause = () => { paused = true; };
  });
}

const [ENTER, RIGHT, BACK, YELLOW] = [13, 39, 461, 405];

test('catch-up Back hides automatic tune-in info before leaving playback', async ({ page }) => {
  await startFakeCatchup(page);
  const [shown, hidden, left] = await pressStepsAndReadPlayer(page, [[], [BACK], [BACK]]);
  expect(shown).toMatchObject({ osd: true, paused: false });
  expect(hidden).toMatchObject({ player: true, osd: false, paused: false });
  expect(left).toMatchObject({ osdBefore: false, player: false });
  await liveLoaded(page);
});

test('catch-up Back hides a paused OSD, so Right reaches the menu, then leaves', async ({ page }) => {
  await startFakeCatchup(page);
  const [paused, seeked, hidden, menu, closed, left] = await pressStepsAndReadPlayer(page, [
    // OK applies the pending seek target without unpausing.
    [YELLOW, ENTER], [RIGHT, ENTER], [BACK], [RIGHT], [BACK], [BACK],
  ]);
  expect(paused).toMatchObject({ osd: true, message: false, paused: true, currentTime: 0 });
  expect(seeked).toMatchObject({ osd: true, menu: false, paused: true });
  expect(seeked.currentTime).toBeGreaterThan(0);
  expect(hidden).toMatchObject({ osdBefore: true, osd: false, player: true, paused: true });
  expect(menu).toMatchObject({ osd: false, menu: true, paused: true, currentTime: seeked.currentTime });
  expect(closed).toMatchObject({ osd: false, menu: false, player: true });
  expect(left.player).toBe(false);
  await liveLoaded(page);
});
