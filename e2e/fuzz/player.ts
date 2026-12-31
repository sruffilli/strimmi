import { dismissPlayerOsd, type Page } from '../helpers';
import { TAB_BAR, type Surface, clickStill, openTab, waitShown } from './shared';

// Every channel's master: two audio renditions, two subtitles, and three
// variants, so the live menu lists every track page and Video Quality.
const MASTER = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Track 1",LANGUAGE="l1",DEFAULT=YES',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Track 2",LANGUAGE="l2"',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Sub 1",LANGUAGE="l1",URI="http://host/s1.m3u8"',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Sub 2",LANGUAGE="l2",URI="http://host/s2.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480,AUDIO="a",SUBTITLES="s"',
  'http://host/v480.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,AUDIO="a",SUBTITLES="s"',
  'http://host/v720.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,AUDIO="a",SUBTITLES="s"',
  'http://host/v1080.m3u8',
  '',
].join('\n');

// A variant with no segment is an empty level to hls.js, which zaps away.
const VARIANT = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:6,\nhttp://host/seg.ts\n';

// Registered after the shared seed's manifest route, so these win.
async function seedTracks(page: Page): Promise<void> {
  const hls = (body: string) => ({ status: 200, contentType: 'application/vnd.apple.mpegurl', body });
  await page.route(/^http:\/\/host\/\d+\.m3u8$/, (r) => r.fulfill(hls(MASTER)));
  await page.route(/^http:\/\/host\/v\d+\.m3u8$/, (r) => r.fulfill(hls(VARIANT)));
}

const PLAYER = '#view-player';
const MENU = '#player-menu.visible';
const SIDEBAR = '#player-sidebar.visible';
const OSD = '#player-osd .osd-channel-name';
const FROM = `${PLAYER}, ${TAB_BAR}`;
const row = (action: string) => `${MENU} [data-menu-action="${action}"]`;

const shown = (page: Page, selector: string) => page.locator(selector).first().isVisible();

// Backs out of the player, so the next enter starts playback afresh.
async function leavePlayer(page: Page): Promise<void> {
  for (let i = 0; i < 4 && await shown(page, PLAYER); i++) await page.keyboard.press('Escape');
}

async function playLive(page: Page): Promise<boolean> {
  if (await shown(page, PLAYER)) return true;
  if (!await shown(page, '#view-epg') && !await openTab(page, 'epg')) return false;
  if (!await waitShown(page, '#view-epg .epg-tl-surface')) return false;
  await page.keyboard.press('Enter');
  return waitShown(page, OSD);
}

// Closes the menu and the sidebar, leaving the bare player.
async function closeOverlays(page: Page): Promise<void> {
  await page.mouse.move(960, 540);
  for (let i = 0; i < 3 && (await shown(page, MENU) || await shown(page, SIDEBAR)); i++) {
    await page.keyboard.press('ArrowRight');
  }
}

// The menu at its main page, by the pointer at the right edge, which then
// rests over it and keeps it from hiding itself.
async function openMainMenu(page: Page): Promise<boolean> {
  if (await shown(page, SIDEBAR)) await closeOverlays(page);
  if (!await shown(page, MENU)) {
    await page.mouse.move(1700, 540);
    await page.mouse.move(1900, 540);
    if (!await waitShown(page, MENU)) return false;
  }
  for (let i = 0; i < 3 && await page.locator(row('__menu_back__')).count(); i++) {
    await clickStill(page, row('__menu_back__'));
  }
  return !await page.locator(row('__menu_back__')).count();
}

// The main page with `action` listed; a live stream's tracks list theirs
// only once parsed, so the menu reopens until they do.
async function openMenuWith(page: Page, action: string): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    if (!await openMainMenu(page)) return false;
    if (await waitShown(page, row(action), 2000)) return true;
    await page.mouse.move(960, 540);
    await page.keyboard.press('ArrowRight');
  }
  return false;
}

async function openMenuPage(page: Page, open: string, rowAction: string): Promise<boolean> {
  if (!await openMenuWith(page, open) || !await clickStill(page, row(open))) return false;
  return waitShown(page, row(rowAction));
}

const LIVE_PAGES: Record<string, [string, string] | null> = {
  main: null,
  audio: ['__audio_open__', '__audio_track__'],
  subtitles: ['__subs_open__', '__subs_track__'],
  aspect: ['__aspect_open__', '__aspect_ratio__'],
  quality: ['__quality_open__', '__quality_pick__'],
};

async function enterLiveMenu(page: Page, variant: string | undefined): Promise<void> {
  if (!await playLive(page)) return;
  const target = LIVE_PAGES[variant ?? 'main'];
  const ok = target ? await openMenuPage(page, target[0], target[1]) : await openMenuWith(page, '__audio_open__');
  if (!ok) await leavePlayer(page);
}

export const playerFuzzSurfaces: Record<string, Surface> = {
  player: {
    scope: 'view.player',
    shows: PLAYER,
    from: TAB_BAR, player: true, needs: [], seed: seedTracks, avoid: [],
    async enter(page) {
      if (await playLive(page)) await closeOverlays(page);
    },
  },
  'player-sidebar': {
    scope: 'player.sidebar',
    shows: SIDEBAR,
    from: FROM, player: true, needs: [], seed: seedTracks, avoid: [],
    async enter(page) {
      if (!await playLive(page)) return;
      await closeOverlays(page);
      await dismissPlayerOsd(page);
      await page.keyboard.press('ArrowLeft');
      await waitShown(page, `${SIDEBAR} .sidebar-ch-item`);
    },
  },
  'player-menu': {
    scope: {
      main: 'player.menu:main',
      audio: 'player.menu:audio',
      subtitles: 'player.menu:subtitles',
      aspect: 'player.menu:aspect',
      quality: 'player.menu:quality',
    },
    variants: Object.keys(LIVE_PAGES),
    shows: MENU,
    from: FROM, player: true, needs: [], seed: seedTracks, enter: enterLiveMenu, avoid: [],
  },
};
