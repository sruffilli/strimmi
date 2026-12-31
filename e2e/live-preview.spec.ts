import {
  dismissPlayerOsd,
  liveLoaded,
  test,
  expect,
  enterTab,
  routeLiveManifest,
  routePlaylist,
  type Page,
  pinClock,
} from './helpers';
import { THEMES, TEXT_SIZES } from '../src/config/themes';

const CHANNELS = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="ch1" group-title="Group 1",ch1',
  'http://host/ch1.m3u8',
  '#EXTINF:-1 tvg-id="ch2" group-title="Group 1",ch2',
  'http://host/ch2.m3u8',
].join('\n');
const EPG = `<tv>
  <channel id="ch1"><display-name>ch1</display-name></channel>
  ${[11, 13, 14, 15, 16].map((hour, index) =>
    `<programme channel="ch1" start="20260915${hour}0000 +0000"
      stop="20260915${index === 0 ? 13 : hour + 1}0000 +0000">
      <title>Program ${index + 1}</title></programme>`).join('')}
</tv>`;
const EPG_VIEW = '#view-epg';
const SETTINGS_VIEW = '#view-settings';
const PIP_SLOT = `${EPG_VIEW}.has-epg-pip .epg-pip-slot[data-epg-pip-expand]`;
const PIP_LABEL = `${PIP_SLOT} .epg-pip-label-text`;
const SETTINGS_PIP_SLOT = `${SETTINGS_VIEW}.has-settings-pip .settings-pip-slot[data-settings-pip-expand]`;
const SETTINGS_PIP_LABEL = `${SETTINGS_PIP_SLOT} .settings-pip-label-text`;
const HERO_CHANNEL = `${EPG_VIEW} .epg-hero-channel`;
const ROW = `${EPG_VIEW} .tl-row:visible`;
const CH_UP = 33;
const STOP = 413;

interface MediaProbe {
  video: HTMLMediaElement | null;
  loads: number;
  pauses: number;
  plays: number;
}
type ProbeWindow = Window & { previewProbe: MediaProbe };

async function setup(
  page: Page,
  options: {
    enabled?: boolean;
    stub?: boolean;
    epg?: boolean | string;
    now?: string;
    playlist?: string;
    autoPlay?: boolean;
    lastChannel?: Record<string, unknown>;
  } = {},
): Promise<void> {
  await pinClock(page, new Date(options.now || '2026-09-15T12:00:00Z'));
  await routePlaylist(page, options.playlist ?? CHANNELS);
  await routeLiveManifest(page);
  await page.route('http://host/guide.xml', route => route.fulfill({
    contentType: 'application/xml',
    body: typeof options.epg === 'string' ? options.epg : options.epg ? EPG : '<tv></tv>',
  }));
  await page.addInitScript(({ enabled, stub, autoPlay, lastChannel }) => {
    if (!sessionStorage.getItem('preview-seeded')) {
      localStorage.setItem('iptv_playlists', JSON.stringify([
        { id: 'p1', name: 'P1', url: 'http://host/playlist.m3u' },
      ]));
      localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://host/guide.xml', playlistIds: [] }]));
      localStorage.setItem('iptv_tz_mode', JSON.stringify('device'));
      if (enabled !== undefined) localStorage.setItem('iptv_live_preview', JSON.stringify(enabled));
      if (autoPlay !== undefined) localStorage.setItem('iptv_auto_play', JSON.stringify(autoPlay));
      if (lastChannel !== undefined) localStorage.setItem('iptv_last_channel', JSON.stringify(lastChannel));
      sessionStorage.setItem('preview-seeded', 'true');
    }
    const probe: MediaProbe = { video: null, loads: 0, pauses: 0, plays: 0 };
    (window as unknown as ProbeWindow).previewProbe = probe;
    const proto = HTMLMediaElement.prototype;
    const nativeLoad = proto.load;
    const nativePause = proto.pause;
    const nativePlay = proto.play;
    let paused = true;
    proto.load = function () {
      probe.video = probe.video || this;
      probe.loads++;
      if (!stub) nativeLoad.call(this);
    };
    proto.pause = function () {
      probe.pauses++;
      paused = true;
      if (!stub) nativePause.call(this);
    };
    proto.play = function () {
      probe.plays++;
      if (!stub) return nativePlay.call(this);
      paused = false;
      Promise.resolve().then(() => {
        this.dispatchEvent(new Event('loadedmetadata'));
        this.dispatchEvent(new Event('playing'));
      });
      return Promise.resolve();
    };
    if (!stub) return;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true, value: 'Web0S Chrome/108.0',
    });
    Object.defineProperty(proto, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(proto, 'paused', { configurable: true, get: () => paused });
    // Native Chromium cannot decode the synthetic HLS source; keep its DOM/source real.
    document.addEventListener('error', event => {
      if (event.isTrusted && event.target instanceof HTMLMediaElement) event.stopImmediatePropagation();
    }, true);
  }, {
    enabled: options.enabled,
    stub: options.stub !== false,
    autoPlay: options.autoPlay,
    lastChannel: options.lastChannel,
  });
  await page.goto('/');
  if (options.lastChannel && options.autoPlay !== false) return;
  await liveLoaded(page);
  if (options.playlist) await expect(page.locator(ROW).first()).toBeVisible();
  else await expect(page.locator(ROW)).toHaveCount(2);
}

async function openPlayerFromGuide(page: Page, name = 'ch1'): Promise<void> {
  await expect(page.locator(HERO_CHANNEL)).toHaveText(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
}

async function enterPip(page: Page, name = 'ch1'): Promise<void> {
  await openPlayerFromGuide(page, name);
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText(name);
  await expect(page.locator('#view-player')).toBeHidden();
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    const video = document.querySelector<HTMLVideoElement>('#video-player')!;
    const probe = (window as unknown as ProbeWindow).previewProbe;
    if (!probe.video) probe.video = video;
    return {
      sameNode: probe.video === video,
      src: video.getAttribute('src'),
      source: video.querySelector('source')?.getAttribute('src') || '',
      loads: probe.loads,
      pauses: probe.pauses,
      plays: probe.plays,
      muted: video.muted,
      currentTime: video.currentTime,
    };
  });
}

async function expectPipGeometry(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const slot = document.querySelector('.epg-pip-slot')!.getBoundingClientRect();
    const video = document.querySelector('#video-player')!.getBoundingClientRect();
    return Math.max(
      Math.abs(video.x - slot.x), Math.abs(video.y - slot.y),
      Math.abs(video.width - slot.width), Math.abs(video.height - slot.height),
    );
  })).toBeLessThan(3);
  const geometry = await page.evaluate(() => {
    const stageLeft = document.querySelector('.epg-stage-left')!.getBoundingClientRect();
    const frame = document.querySelector('.epg-pip-frame')!;
    const slot = document.querySelector('.epg-pip-slot')!;
    const label = slot.querySelector('.epg-pip-label')!.getBoundingClientRect();
    const slotRect = slot.getBoundingClientRect();
    const epgView = document.getElementById('view-epg')!;
    const timelineView = document.querySelector('.epg-view--timeline')!;
    const stage = document.querySelector('.epg-top-stage')!;
    const video = document.getElementById('video-player')!;
    return {
      stageLeftRight: stageLeft.right,
      left: slotRect.left,
      width: slotRect.width,
      height: slotRect.height,
      labelInside: label.left >= slotRect.left && label.right <= slotRect.right
        && label.top >= slotRect.top && label.bottom <= slotRect.bottom,
      backgrounds: [epgView, timelineView, stage, frame, slot].map(el => getComputedStyle(el).backgroundColor),
      videoZ: getComputedStyle(video).zIndex,
      epgZ: getComputedStyle(epgView).zIndex,
    };
  });
  expect(geometry.stageLeftRight).toBeLessThanOrEqual(geometry.left);
  expect(geometry.width).toBeCloseTo(480, 0);
  expect(geometry.height).toBeCloseTo(270, 0);
  expect(Math.abs(geometry.width / geometry.height - 16 / 9)).toBeLessThan(0.01);
  expect(geometry.labelInside).toBe(true);
  expect(geometry.backgrounds).toEqual([
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
  ]);
  expect(geometry.videoZ).toBe('1');
  expect(geometry.epgZ).toBe('2');
}

async function pressRemoteKey(page: Page, keyCode: number): Promise<void> {
  await page.evaluate(code => document.dispatchEvent(
    new KeyboardEvent('keydown', { keyCode: code, bubbles: true }),
  ), keyCode);
}

async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true, get: () => value ? 'hidden' : 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('Player Back keeps live playback alive in Guide PiP even with live_preview default Off', async ({ page }) => {
  await setup(page);
  expect(await page.evaluate(() => localStorage.getItem('iptv_live_preview'))).toBeNull();
  await openPlayerFromGuide(page);
  const playing = await snapshot(page);
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await liveLoaded(page);
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText('ch1');
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);
});

test('Back from full screen focuses the channel changed in the player and updates Guide PiP', async ({ page }) => {
  await setup(page);
  await openPlayerFromGuide(page);
  await pressRemoteKey(page, CH_UP);
  await expect(page.locator('#video-player source')).toHaveAttribute('src', 'http://host/ch2.m3u8');
  const playing = await snapshot(page);
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');

  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText('ch2');
  await expect(page.locator(HERO_CHANNEL)).toHaveText('ch2');
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);
});

test('OK on the playing channel or clicking .epg-pip-slot expands Guide PiP with zero reload and keeps mute', async ({ page }) => {
  await setup(page);
  await openPlayerFromGuide(page);
  await page.locator('#video-player').evaluate(video => {
    let position = 37;
    Object.defineProperty(video, 'currentTime', {
      configurable: true, get: () => position, set: (value: number) => { position = value; },
    });
    (video as HTMLVideoElement).muted = true;
  });
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  const before = await snapshot(page);
  expect(before.muted).toBe(true);

  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect.poll(() => page.locator('#video-player').evaluate(
    video => video.getBoundingClientRect().width,
  )).toBe(1920);
  expect(await snapshot(page)).toEqual(before);

  await dismissPlayerOsd(page);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#player-sidebar')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#player-sidebar')).toBeHidden();
  await expect(page.locator('#view-player')).toBeVisible();
  expect(await snapshot(page)).toEqual(before);

  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(before);

  await page.locator(PIP_SLOT).click({ position: { x: 30, y: 80 } });
  await expect(page.locator('#view-player')).toBeVisible();
  expect(await snapshot(page)).toEqual(before);
});

test('D-pad focuses .epg-pip-slot and OK expands Guide PiP with zero reload', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  const before = await snapshot(page);

  await page.keyboard.press('ArrowUp');
  for (let i = 0; i < 8 && !(await page.locator(PIP_SLOT).evaluate(el => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(page.locator(PIP_SLOT)).toHaveClass(/focused/);
  await expect(page.locator('.focused')).toHaveCount(1);
  expect(await page.locator(PIP_SLOT).evaluate(el => ({
    bg: getComputedStyle(el).backgroundColor,
    shadow: getComputedStyle(el).boxShadow,
  }))).toEqual(expect.objectContaining({
    bg: 'rgba(0, 0, 0, 0)',
    shadow: expect.stringContaining('100px'),
  }));

  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(page.locator(EPG_VIEW)).toBeHidden();
  expect(await snapshot(page)).toEqual(before);
});

test('selecting another channel in Guide switches full screen and updates PiP on Back', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  const first = await snapshot(page);

  await page.keyboard.press('ArrowDown');
  await expect(page.locator(HERO_CHANNEL)).toHaveText('ch2');
  await expect(page.locator(PIP_LABEL)).toContainText('ch1');
  expect(await snapshot(page)).toEqual(first);

  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  const second = await snapshot(page);
  expect(second.sameNode).toBe(true);
  expect(second.source).toBe('http://host/ch2.m3u8');
  expect(second.loads - first.loads).toBe(1);

  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText('ch2');
  await expectPipGeometry(page);
});

test('Player Stop (413) stops playback and opens Guide with no PiP', async ({ page }) => {
  await setup(page);
  await openPlayerFromGuide(page);
  await dismissPlayerOsd(page);
  await pressRemoteKey(page, STOP);

  await liveLoaded(page);
  await expect(page.locator(EPG_VIEW)).not.toHaveClass(/has-epg-pip/);
  await expect(page.locator('.epg-pip-slot')).toHaveCount(0);
  await expect(page.locator('#view-player')).toBeHidden();
  const stopped = await snapshot(page);
  expect(stopped.source).toBe('');
  expect(stopped.pauses).toBeGreaterThan(0);

  await enterTab(page, 'settings');
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await expect(page.locator(EPG_VIEW)).not.toHaveClass(/has-epg-pip/);
  expect(await snapshot(page)).toMatchObject({
    sameNode: true, source: '', src: null, plays: stopped.plays,
  });
});

test('selecting the active Guide tab keeps an existing Guide PiP session', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  const before = await snapshot(page);
  await enterTab(page, 'epg');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(before);
});

test('real desktop MSE attachment survives Guide PiP expand and minimize without reload', async ({ page }) => {
  await setup(page, { stub: false });
  await openPlayerFromGuide(page);
  await expect.poll(() => page.locator('#video-player').getAttribute('src')).toMatch(/^blob:/);
  await expect.poll(async () => (await snapshot(page)).plays).toBeGreaterThan(0);
  const before = await snapshot(page);
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(before);

  await page.locator(PIP_SLOT).click({ position: { x: 30, y: 80 } });
  await expect(page.locator('#view-player')).toBeVisible();
  expect(await snapshot(page)).toEqual(before);
});

test('Guide PiP preserves exact 480x270 geometry and transparency across themes and text sizes', async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page, { epg: true });
  await enterPip(page);
  const sizes = TEXT_SIZES.filter(size => Number(size) >= 100);
  for (const theme of THEMES) {
    for (const size of sizes) {
      await test.step(`${theme.id} at ${size}%`, async () => {
        await page.evaluate(({ themeId, textSize }) => {
          document.documentElement.dataset.theme = themeId;
          document.documentElement.dataset.textSize = textSize;
          window.dispatchEvent(new Event('resize'));
        }, { themeId: theme.id, textSize: size });
        await expectPipGeometry(page);
      });
    }
  }
});

test('waiting or a failed manifest retains the Guide PiP slot and channel identity', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  const before = await page.locator(PIP_SLOT).boundingBox();
  await page.locator('#video-player').evaluate(video => video.dispatchEvent(new Event('waiting')));
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await page.locator(PIP_SLOT).boundingBox()).toEqual(before);

  await page.route('http://host/ch2.m3u8', route => route.fulfill({ status: 503, body: '' }));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText('ch2');
  await expectPipGeometry(page);
  expect(await page.locator(PIP_SLOT).boundingBox()).toEqual(before);
});

test('entering channel edit mode from Settings stops the active Guide PiP', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  await enterTab(page, 'settings');
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('[data-settings-target="sources"]').click();
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels')).toBeVisible();
  await expect(page.locator('#view-channels')).not.toHaveClass(/has-live-preview/);
  await expect(page.locator('#live-preview')).toBeHidden();
  await expect(page.locator('.channel-view')).toHaveClass(/editing/);
  await expect(page.locator(EPG_VIEW)).not.toHaveClass(/has-epg-pip/);
  await expect(page.locator('.preview-list-hints')).toHaveCount(0);
  expect((await snapshot(page)).source).toBe('');
});

test('background resume restores Guide PiP geometry and mute through normal lifecycle', async ({ page }) => {
  await setup(page);
  await openPlayerFromGuide(page);
  await page.locator('#video-player').evaluate(video => { (video as HTMLVideoElement).muted = true; });
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();

  await setHidden(page, true);
  await setHidden(page, false);
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText('ch1');
  await expect(page.locator('#view-player')).toBeHidden();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toMatchObject({ source: 'http://host/ch1.m3u8', muted: true });
});

test('Guide PiP remains active after backgrounding even when live_preview preference is false', async ({ page }) => {
  await setup(page, { enabled: false });
  await enterPip(page);
  await setHidden(page, true);
  await page.evaluate(() => localStorage.setItem('iptv_live_preview', 'false'));
  await setHidden(page, false);
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toMatchObject({ source: 'http://host/ch1.m3u8' });
});

test('disabling the playing source in Settings leaves no Guide PiP', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  await enterTab(page, 'settings');
  await page.locator('#playlist-entries .source-toggle').click();
  await page.locator('#save-settings').click();
  await liveLoaded(page);
  await expect(page.locator(EPG_VIEW)).not.toHaveClass(/has-epg-pip/);
  await expect(page.locator('.epg-pip-slot')).toHaveCount(0);
  await expect(page.locator(ROW)).toHaveCount(0);
  expect((await snapshot(page)).source).toBe('');
});

test('auto-play defaults to on when iptv_last_channel is set, and Back opens Guide PiP', async ({ page }) => {
  await setup(page, { lastChannel: { index: 0 } });
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(page.locator('.osd-channel-name')).toHaveText('ch1');
  const playing = await snapshot(page);
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await liveLoaded(page);
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expect(page.locator(PIP_LABEL)).toContainText('ch1');
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);
});

test('auto-play off stays on Guide without PiP even when iptv_last_channel is set', async ({ page }) => {
  await setup(page, { autoPlay: false, lastChannel: { index: 0 } });
  await liveLoaded(page);
  await expect(page.locator('#view-player')).toBeHidden();
  await expect(page.locator(EPG_VIEW)).not.toHaveClass(/has-epg-pip/);
  await expect(page.locator('.epg-pip-slot')).toHaveCount(0);
});

test.describe('display timezone', () => {
  test.use({ timezoneId: 'Etc/GMT-2' });

  test('Guide hero times follow device or feed time while PiP stays intact', async ({ page }) => {
    await setup(page, { epg: true });
    await expect(page.locator(`${EPG_VIEW} .epg-hero-title`)).toHaveText('Program 1');
    await expect(page.locator(`${EPG_VIEW} .epg-hero-time`)).toHaveText('13:00 – 15:00');
    await enterPip(page);
    await expectPipGeometry(page);

    await enterTab(page, 'settings');
    await page.locator('#tz-mode [data-value="feed"]').click();
    await page.locator('#save-settings').click();
    await liveLoaded(page);
    await expect(page.locator(`${EPG_VIEW} .epg-hero-title`)).toHaveText('Program 1');
    await expect(page.locator(`${EPG_VIEW} .epg-hero-time`)).toHaveText('11:00 – 13:00');
    await enterPip(page);
    await expectPipGeometry(page);
  });
});

test('essential animation mode preserves Guide PiP geometry and continuity', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('iptv_animation_mode', JSON.stringify('essential'));
  });
  await setup(page);
  await enterPip(page);
  await expectPipGeometry(page);
  const before = await snapshot(page);
  await page.locator(PIP_SLOT).click();
  await expect(page.locator('#view-player')).toBeVisible();
  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(before);
});

async function expectSettingsPipGeometry(page: Page, epgBox?: { x: number; y: number; width: number; height: number }): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const slot = document.querySelector('.settings-pip-slot')!.getBoundingClientRect();
    const video = document.querySelector('#video-player')!.getBoundingClientRect();
    return Math.max(
      Math.abs(video.x - slot.x), Math.abs(video.y - slot.y),
      Math.abs(video.width - slot.width), Math.abs(video.height - slot.height),
    );
  })).toBeLessThan(3);
  const geometry = await page.evaluate(() => {
    const view = document.getElementById('view-settings')!;
    const root = view.querySelector('.settings-view')!;
    const rail = view.querySelector('.settings-pip-rail')!;
    const frame = view.querySelector('.settings-pip-frame')!;
    const slot = view.querySelector('.settings-pip-slot')!;
    const label = slot.querySelector('.settings-pip-label')!.getBoundingClientRect();
    const slotRect = slot.getBoundingClientRect();
    const mainRect = view.querySelector('.settings-main')!.getBoundingClientRect();
    const video = document.getElementById('video-player')!;
    return {
      mainRight: mainRect.right,
      rect: { x: slotRect.left, y: slotRect.top, width: slotRect.width, height: slotRect.height },
      labelInside: label.left >= slotRect.left && label.right <= slotRect.right
        && label.top >= slotRect.top && label.bottom <= slotRect.bottom,
      backgrounds: [view, root, rail, frame, slot].map(el => getComputedStyle(el).backgroundColor),
      videoZ: getComputedStyle(video).zIndex,
      settingsZ: getComputedStyle(view).zIndex,
    };
  });
  expect(geometry.mainRight).toBeLessThanOrEqual(geometry.rect.x);
  expect(geometry.rect.x).toBeCloseTo(1376, 0);
  expect(geometry.rect.y).toBeCloseTo(108, 0);
  expect(geometry.rect.width).toBeCloseTo(480, 0);
  expect(geometry.rect.height).toBeCloseTo(270, 0);
  if (epgBox) {
    expect(geometry.rect.x).toBeCloseTo(epgBox.x, 0);
    expect(geometry.rect.y).toBeCloseTo(epgBox.y, 0);
    expect(geometry.rect.width).toBeCloseTo(epgBox.width, 0);
    expect(geometry.rect.height).toBeCloseTo(epgBox.height, 0);
  }
  expect(geometry.labelInside).toBe(true);
  expect(geometry.backgrounds).toEqual([
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
    'rgba(0, 0, 0, 0)',
  ]);
  expect(geometry.videoZ).toBe('1');
  expect(geometry.settingsZ).toBe('2');
}

test('Guide PiP transitions to Settings PiP with identical geometry, zero reload, and no horizontal overflow', async ({ page }) => {
  await page.route('http://127.0.0.1:9999/info', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ip: '192.0.2.10',
      port: 9999,
      setupUrl: 'http://192.0.2.10:9999/demo',
      manualUrl: 'http://192.0.2.10:9999',
      pairingCode: '000000',
    }),
  }));
  await page.route('http://127.0.0.1:9999/uploads', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: '[]',
  }));
  await page.route('http://127.0.0.1:9999/setup-state', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"updated":true}',
  }));
  await page.addInitScript(() => {
    class FakePalmServiceBridge {
      onservicecallback: ((message: string) => void) | null = null;
      call(uri: string): void {
        const method = uri.slice(uri.lastIndexOf('/') + 1);
        const response = method === 'start'
          ? { running: true, port: 9999 }
          : method === 'serviceEvents'
            ? { subscribed: true }
            : { returnValue: false, errorText: 'unmocked: ' + method };
        setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), 0);
      }
      cancel(): void { this.onservicecallback = null; }
    }
    (window as unknown as { PalmServiceBridge?: unknown }).PalmServiceBridge = FakePalmServiceBridge;
  });
  await setup(page);
  await enterPip(page);
  await expectPipGeometry(page);
  const epgBox = (await page.locator(PIP_SLOT).boundingBox())!;
  const playing = await snapshot(page);

  await enterTab(page, 'settings');
  await expect(page.locator(SETTINGS_PIP_SLOT)).toBeVisible();
  await expect(page.locator(SETTINGS_PIP_LABEL)).toContainText('ch1');
  await expectSettingsPipGeometry(page, epgBox);
  expect(await snapshot(page)).toEqual(playing);

  // [M6 declutter] Server is strictly on-demand; QR appears only after Start phone setup in Sources.
  await page.locator('[data-settings-target="sources"]').click();
  await expect(page.locator('#start-phone-setup')).toBeVisible();
  await expect(page.locator('.setup-qr')).toHaveCount(0);
  await page.locator('#start-phone-setup').click();
  await expect(page.locator('.setup-qr')).toBeVisible();

  for (const category of ['general', 'sources', 'guide', 'appearance', 'playback', 'system']) {
    await test.step(`no horizontal overflow in ${category}`, async () => {
      await page.locator(`[data-settings-target="${category}"]`).click();
      const overflow = await page.evaluate((cat) => {
        const scroll = document.querySelector<HTMLElement>('.settings-scroll')!;
        const section = document.querySelector<HTMLElement>(`#settings-${cat}`)!;
        const scrollRect = scroll.getBoundingClientRect();
        const railRect = document.querySelector<HTMLElement>('.settings-pip-rail')!.getBoundingClientRect();
        const sectionRect = section.getBoundingClientRect();
        const qrRect = cat === 'sources' ? document.querySelector<HTMLElement>('.setup-qr')?.getBoundingClientRect() : null;
        return {
          scrollOverflow: scroll.scrollWidth - scroll.clientWidth,
          sectionPastScroll: sectionRect.right - scrollRect.right,
          sectionPastRail: sectionRect.right - railRect.left,
          qrPastRail: qrRect ? qrRect.right - railRect.left : -1,
        };
      }, category);
      expect(overflow.scrollOverflow, `${category} scrollWidth`).toBeLessThanOrEqual(1);
      expect(overflow.sectionPastScroll, `${category} vs scroll`).toBeLessThanOrEqual(1);
      expect(overflow.sectionPastRail, `${category} vs pip rail`).toBeLessThanOrEqual(1);
      expect(overflow.qrPastRail, `${category} QR vs pip rail`).toBeLessThanOrEqual(1);
    });
  }

  // Cancel returns to Guide PiP with zero reload.
  await page.locator('#cancel-settings').click();
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);

  // Back returns to Guide PiP with zero reload.
  await enterTab(page, 'settings');
  await expect(page.locator(SETTINGS_PIP_SLOT)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);

  // Guide tab returns to Guide PiP with zero reload.
  await enterTab(page, 'settings');
  await expect(page.locator(SETTINGS_PIP_SLOT)).toBeVisible();
  await enterTab(page, 'epg');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await expectPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);
});

test('Settings PiP expands fullscreen on click and D-pad OK, and stops on Stop (413)', async ({ page }) => {
  await setup(page);
  await enterPip(page);
  const playing = await snapshot(page);

  await enterTab(page, 'settings');
  await expect(page.locator(SETTINGS_PIP_SLOT)).toBeVisible();
  await expectSettingsPipGeometry(page);
  expect(await snapshot(page)).toEqual(playing);

  await page.locator(SETTINGS_PIP_SLOT).click({ position: { x: 30, y: 80 } });
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(page.locator(SETTINGS_VIEW)).toBeHidden();
  expect(await snapshot(page)).toEqual(playing);

  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await enterTab(page, 'settings');
  await expect(page.locator(SETTINGS_PIP_SLOT)).toBeVisible();

  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 8 && !(await page.locator(SETTINGS_PIP_SLOT).evaluate(el => el.classList.contains('focused'))); i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(page.locator(SETTINGS_PIP_SLOT)).toHaveClass(/focused/);
  await expect(page.locator('.focused')).toHaveCount(1);
  await expect.poll(() => page.locator(SETTINGS_PIP_SLOT).evaluate(el => ({
    bg: getComputedStyle(el).backgroundColor,
    shadow: getComputedStyle(el).boxShadow,
  }))).toEqual(expect.objectContaining({
    bg: 'rgba(0, 0, 0, 0)',
    shadow: expect.stringContaining('100px'),
  }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(page.locator(SETTINGS_VIEW)).toBeHidden();
  expect(await snapshot(page)).toEqual(playing);

  await dismissPlayerOsd(page);
  await page.keyboard.press('Escape');
  await expect(page.locator(PIP_SLOT)).toBeVisible();
  await enterTab(page, 'settings');
  await expect(page.locator(SETTINGS_PIP_SLOT)).toBeVisible();
  await pressRemoteKey(page, STOP);

  await expect(page.locator(SETTINGS_VIEW)).not.toHaveClass(/has-settings-pip/);
  await expect(page.locator('.settings-pip-slot')).toHaveCount(0);
  const stopped = await snapshot(page);
  expect(stopped.source).toBe('');
  expect(stopped.pauses).toBeGreaterThan(playing.pauses);
});
