import { dismissPlayerOsd, enterTab, test, expect, isChromium53, neuterVideo, routeLiveManifest, routePlaylist, routeFakeAi, type FakeAiServer, type Page, liveLoaded, settled, pinClock, holdClock, NOW, HOUR_MS, xmltvTime } from './helpers';
import { type Browser } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { findGappedLooseText, measureLooseText, newLegacyPage, pixelDiff } from './pixel-parity';
import { seedXtream } from './fixtures/xtream';
import { channelKey } from '../src/utils/channel';
import { type Channel } from '../src/types';

// Every box's layout and scroll position: two equal reads mean nothing is still
// moving. Transforms are left out, since a looping CSS animation never rests and
// screenshots finish CSS animation themselves; this waits out scripted motion.
function layoutOf(p: Page): Promise<string> {
  return p.evaluate(() => {
    const els = document.querySelectorAll<HTMLElement>('*');
    let hash = 0;
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      for (const n of [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight, el.scrollLeft, el.scrollTop]) {
        hash = (hash * 31 + Math.round(n || 0)) | 0;
      }
    }
    return `${String(els.length)}:${String(hash)}`;
  });
}

// webOS 4/5/6 lack flex `gap`, CSS Grid and backdrop-filter, so the app ships a
// second layout built from `> * + *` margins and float/inline-block fallbacks.
// Those fallbacks are meant to *reproduce* the modern layout, not merely to
// avoid collapsing — but nothing checked that they land in the same place.
//
// Both engines here are the same headless Chromium with the same fonts, so text
// rasterizes identically and every differing pixel is a layout difference. That
// makes this the one comparison that is trustworthy pixel-wise: the real TV
// ships a wider font, which shifts glyphs on its own and drowns the signal.

// Rendered frames land here so a run can be eyeballed, not just read as
// percentages.
const DIFF_DIR = 'test-output/legacy-parity';

// A pinned clock keeps the EPG's "now" marker, the header time and every
// relative timestamp identical between the two pages.

const at = (hours: number): string => xmltvTime(NOW.getTime() + hours * HOUR_MS);

const EPG = `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="one"><display-name>Channel One</display-name></channel>
<channel id="two"><display-name>Channel Two</display-name></channel>
<programme channel="one" start="${at(-2)}" stop="${at(-1)}"><title>Earlier Show</title><desc>An earlier description.</desc></programme>
<programme channel="one" start="${at(-1)}" stop="${at(1)}"><title>Current Show</title><desc>A current description.</desc></programme>
<programme channel="one" start="${at(1)}" stop="${at(3)}"><title>Later Show</title><desc>A later description.</desc></programme>
<programme channel="two" start="${at(-1)}" stop="${at(2)}"><title>Other Current</title><desc>Another description.</desc></programme>
</tv>`;

// The audio and subtitle pickers fall back to the parsed master manifest when
// the pipeline exposes no native track, so renditions alone populate them.
const MASTER_MANIFEST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Track 1",LANGUAGE="l1",DEFAULT=YES',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Track 2",LANGUAGE="l2"',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Sub 1",LANGUAGE="l1",URI="http://host/s1.m3u8"',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Sub 2",LANGUAGE="l2",URI="http://host/s2.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a",SUBTITLES="s"',
  'http://host/v.m3u8',
  '',
].join('\n');

// The desktop preview has no LAN service, so the device-setup panel in the
// general pane renders a placeholder and its QR and instructions are never
// compared. Answer the calls the app makes at boot so it renders for real.
async function stubLanService(page: Page): Promise<void> {
  await page.route('http://127.0.0.1:9999/info', (r) => r.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ip: '192.168.1.2',
      port: 9999,
      setupUrl: 'http://192.168.1.2:9999/?token=abc123',
      manualUrl: 'http://192.168.1.2:9999',
      pairingCode: '1234',
    }),
  }));
  await page.route('http://127.0.0.1:9999/uploads', (r) => r.fulfill({
    status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('http://127.0.0.1:9999/setup-state', (r) => r.fulfill({
    status: 200, contentType: 'application/json', body: '{"updated":true}' }));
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

      cancel(): void {
        this.onservicecallback = null;
      }
    }
    (window as unknown as {
      PalmServiceBridge?: unknown;
    }).PalmServiceBridge = FakePalmServiceBridge;
  });
}

// The player's OSD, menu, and sidebar hide after idle seconds on the page's
// timers. A screen
// holds the clock while both pages are sampled, so a slow machine's sampling
// never counts as the viewer's idle time; the next screen's input runs it.
const holdWhileSampled = holdClock;

async function releaseClock(p: Page): Promise<void> {
  await p.clock.resume();
  await pinClock(p);
}

async function prepareM3U(page: Page): Promise<void> {
  await pinClock(page);
  await routePlaylist(page, [
    '#EXTM3U url-tvg="http://epg.example.com/guide.xml"',
    '#EXTINF:-1 tvg-id="one" group-title="News" catchup="default" catchup-source="http://streams.example.com/one.m3u8?start=${start}",Channel One',
    'http://streams.example.com/one.m3u8',
    '#EXTINF:-1 tvg-id="two" group-title="Movies",Channel Two',
    'http://streams.example.com/two.m3u8',
  ].join('\n'));
  await routeLiveManifest(page);
  await page.route('**/one.m3u8', (r) => r.fulfill({
    status: 200, contentType: 'application/vnd.apple.mpegurl', body: MASTER_MANIFEST }));
  await neuterVideo(page);
  await page.route('**/guide.xml', (r) =>
    r.fulfill({ status: 200, contentType: 'application/xml', body: EPG }));
  await stubLanService(page);
  await page.addInitScript((key) => {
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'Source 1', url: 'http://host/playlist.m3u' },
      {
        id: 'p2', name: 'Source 2', url: 'http://host/secondary.m3u',
        enabled: false,
      },
    ]));
    localStorage.setItem('iptv_reminders', JSON.stringify([{
      channelKey: key,
      channelName: 'Channel One',
      title: 'Later Show',
      startMs: Date.now() + 3600_000,
      stopMs: Date.now() + 7200_000,
    }]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://epg.example.com/guide.xml', playlistIds: [] }]));
    localStorage.setItem('iptv_favorites', JSON.stringify([key]));
    // A half-watched past program, so the EPG offers to resume it.
    const start = Date.now() - 2 * 3600_000;
    const end = start + 3600_000;
    localStorage.setItem('iptv_catchup_progress', JSON.stringify({
      [`${key}|${start}`]: {
        channelKey: key, progStart: start, progEnd: end,
        position: 1800, duration: 3600, updatedAt: start,
        completed: false, expiresAt: end + 7 * 86400_000,
      },
    }));
  }, channelKey({ url: 'http://streams.example.com/one.m3u8' } as Channel));
  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('.epg-tl-surface')).toBeVisible();
  await expect(page.locator('.tl-row')).toHaveCount(2);
}

async function prepareXtream(page: Page): Promise<void> {
  await pinClock(page);
  await seedXtream(page, { catalog: 'large' });
  await stubLanService(page);
  await page.goto('/');
  await liveLoaded(page);
}

// Wait out a smooth scroll so both engines are sampled at rest.
async function railAtRest(p: Page, selector: string): Promise<void> {
  let last = '';
  await expect.poll(async () => {
    const now = await p.locator(selector).evaluate((el) => `${String(el.scrollLeft)},${String(el.scrollTop)}`);
    const settled = now === last;
    last = now;
    return settled;
  }, { intervals: [100] }).toBe(true);
}

interface Screen {
  name: string;
  /** Budget as a fraction of the viewport; see the calibration note below. */
  budget: number;
  go: (page: Page) => Promise<void>;
  /** Boxes that must match exactly where a budget allows antialiasing residue. */
  geometry?: (page: Page) => Promise<string[]>;
}

async function openSettingsPane(p: Page, pane: string): Promise<void> {
  await enterTab(p, 'settings');
  // The phone setup server starts stopped on launch, showing the on-demand
  // start button until the viewer clicks it.
  await expect(p.locator('#start-phone-setup')).toBeVisible();
  // Clicking the nav item starts the app's scroll animation, which can still
  // be running when the frame is taken; that behavior has its own spec.
  // Place the column where the animation would rest instead — sampling the
  // top of every pane would be steadier, but then nothing below the fold is
  // ever compared.
  await p.evaluate((name) => {
    const scroll = document.querySelector('.settings-scroll') as HTMLElement;
    const target = document.querySelector(`#settings-${name}`)!;
    // The scroller sets `scroll-behavior: smooth`, so even assigning
    // scrollTop animates. Go through `setProperty`: the simulation deletes
    // the CSSOM reflection but cannot take the property away from the real
    // engine.
    scroll.style.setProperty('scroll-behavior', 'auto');
    scroll.scrollTop += target.getBoundingClientRect().top
      - scroll.getBoundingClientRect().top;
  }, pane);
  await p.locator(`.settings-nav-item[data-settings-target="${pane}"]`).click();
  await railAtRest(p, '.settings-scroll');
  await p.evaluate((name) => {
    const scroll = document.querySelector('.settings-scroll') as HTMLElement;
    const target = document.querySelector(`#settings-${name}`)!;
    scroll.style.setProperty('scroll-behavior', 'auto');
    scroll.scrollTop += target.getBoundingClientRect().top
      - scroll.getBoundingClientRect().top;
  }, pane);
  await p.mouse.move(960, 10);
  await expect(p.locator(`.settings-nav-item.active[data-settings-target="${pane}"]`))
    .toBeVisible();
}

// Turning parental controls on persists across reloads, so these screens run
// after every screen that would otherwise meet a PIN prompt.
const PIN = '1234';

async function enterPin(p: Page): Promise<void> {
  await p.locator('.parental-pin-prompt .parental-pin-input').fill(PIN);
}

/** Leave the manager with an unlock duration of "Once", so locks apply. */
async function leaveParentalLocked(p: Page): Promise<void> {
  await p.locator('[data-parental-tab="options"]').click();
  await p.locator('#parental-duration [data-value="once"]').click();
  await expect(p.locator('#parental-duration .active')).toHaveAttribute('data-value', 'once');
  await p.locator('[data-parental-back]').click();
  await expect(p.locator('#view-parental-controls')).toBeHidden();
}

const M3U_SCREENS: Screen[] = [
  { name: 'guide', budget: 0, go: async () => { /* the landing view */ } },
  ...(['general', 'sources', 'guide', 'appearance', 'playback', 'system']
    .map((pane) => ({
      name: `settings-${pane}`,
      // The system pane prints a storage budget (merged from data), and
      // `storage.estimate()` is Chromium 61 — so webOS 4 budgets from the
      // prefixed quota API. Environment, not layout.
      budget: pane === 'system' ? 0.0005 : 0,
      go: (p: Page) => openSettingsPane(p, pane),
    }))),
  {
    name: 'settings-dropdown-open',
    budget: 0,
    go: async (p) => {
      await openSettingsPane(p, 'appearance');
      await p.locator('#text-size [data-dropdown-trigger]').click();
      await expect(p.locator('#text-size.open .dropdown-menu')).toBeVisible();
    },
  },
  {
    name: 'settings-guide-multi-source',
    budget: 0,
    go: async (p) => {
      await p.keyboard.press('Escape');
      await expect(p.locator('#text-size.open')).toHaveCount(0);
      await enterTab(p, 'settings');
      await p.locator('[data-settings-target="guide"]').click();
      await p.locator('#add-epg-source').click();
      const sources = p.locator('[data-manual-epg-source]');
      await expect(sources).toHaveCount(2);
      await sources.nth(1).locator('.manual-epg-url').fill('http://host/guide-2.xml');
      const firstScope = sources.nth(0).locator('[data-playlist-id]').first();
      const secondScope = sources.nth(1).locator('[data-playlist-id]').nth(1);
      await firstScope.click();
      await secondScope.click();
      await expect(firstScope).toHaveClass(/active/);
      await expect(secondScope).toHaveClass(/active/);
      await p.locator('.epg-scope-option.focused').evaluateAll((options) => {
        options.forEach(option => option.classList.remove('focused'));
      });
      await p.evaluate(() => {
        const scroll = document.querySelector('.settings-scroll') as HTMLElement;
        const target = document.querySelector('#settings-guide')!;
        scroll.style.setProperty('scroll-behavior', 'auto');
        scroll.scrollTop += target.getBoundingClientRect().top
          - scroll.getBoundingClientRect().top;
      });
      await expect(sources.nth(1).locator('.manual-epg-scope-options')).toBeVisible();
    },
  },
  {
    name: 'settings-sources-setup-open',
    budget: 0,
    go: async (p) => {
      await openSettingsPane(p, 'sources');
      await p.locator('#start-phone-setup').click();
      await expect(p.locator('.setup-qr')).toBeVisible();
      await expect(p.locator('#stop-phone-setup')).toBeVisible();
      await expect(p.locator('#reset-pairing')).toBeVisible();
    },
  },
  {
    name: 'search',
    budget: 0,
    go: async (p) => {
      await enterTab(p, 'search');
      // The results view only covers the current one once a query is typed.
      await p.locator('.tab-bar-search-input').fill('channel');
      await expect(p.locator('#view-search')).toBeVisible();
    },
  },
  {
    name: 'channel-editor',
    budget: 0,
    go: async (p) => {
      await enterTab(p, 'settings');
      await p.locator('#edit-channel-list').click();
      await expect(p.locator('.channel-view.editing .edit-hints')).toBeVisible();
    },
  },
  {
    name: 'player-osd',
    budget: 0,
    go: async (p) => {
      await p.keyboard.press('Escape');
      await expect(p.locator('#view-settings')).toBeVisible();
      await enterTab(p, 'epg');
      await expect(p.locator('.epg-tl-surface')).toBeVisible();
      // Click Channel One's left channel column so playback starts live directly
      // (one.m3u8 serves MASTER_MANIFEST for the Audio/Subtitles menu scenes).
      const row = p.locator('#view-epg .tl-row').filter({ hasText: 'Channel One' });
      await expect(row).toBeVisible();
      const box = (await row.boundingBox())!;
      await p.mouse.click(box.x + 120, box.y + box.height / 2);
      await expect(p.locator('#player-osd')).toBeVisible();
      await holdWhileSampled(p);
    },
  },
  {
    // Geometry matches exactly; the residue is the backdrop-filter fallback's
    // opaque panel, which shifts glyph antialiasing against the video plane,
    // so it grows with each row of text (eight rows measure about 0.103%).
    name: 'player-menu',
    budget: 0.0012,
    go: async (p) => {
      await releaseClock(p);
      await dismissPlayerOsd(p);
      await p.keyboard.press('ArrowRight');
      await expect(p.locator('#player-menu')).toBeVisible();
      await holdWhileSampled(p);
    },
  },
  {
    name: 'menu-audio',
    budget: 0.001,
    go: async (p) => {
      await releaseClock(p);
      await p.locator('[data-menu-action="__audio_open__"]').click();
      await expect(p.locator('[data-menu-action="__audio_track__"]').first()).toBeVisible();
      await holdWhileSampled(p);
    },
  },
  {
    name: 'menu-subtitles',
    budget: 0.001,
    go: async (p) => {
      await releaseClock(p);
      await p.locator('[data-menu-action="__menu_back__"]').click();
      await p.locator('[data-menu-action="__subs_open__"]').click();
      await expect(p.locator('[data-menu-action="__subs_track__"]').first()).toBeVisible();
      await holdWhileSampled(p);
    },
  },
  {
    name: 'player-sidebar',
    budget: 0.001, // same opaque-panel residue as the menu
    go: async (p) => {
      await releaseClock(p);
      await p.keyboard.press('Escape');
      await p.keyboard.press('ArrowLeft');
      await p.keyboard.press('ArrowLeft');
      await expect(p.locator('#player-sidebar')).toBeVisible();
      await holdWhileSampled(p);
    },
  },
  {
    name: 'sidebar-search',
    budget: 0.001,
    go: async (p) => {
      await releaseClock(p);
      await p.locator('.sidebar-search-input').fill('one');
      await expect(p.locator('#player-sidebar .sidebar-ch-item')).toHaveCount(1);
      await holdWhileSampled(p);
    },
  },
  {
    name: 'sidebar-groups',
    budget: 0.001,
    go: async (p) => {
      await releaseClock(p);
      await p.locator('[data-open-groups]').click();
      await expect(p.locator('#player-sidebar .sidebar-group-item').first()).toBeVisible();
      await holdWhileSampled(p);
    },
  },
  {
    name: 'number-entry',
    budget: 0.005, // opaque backdrop-filter fallback now sits over the player
    go: async (p) => {
      // sidebar-groups leaves the group view open inside #player-sidebar; close both layers without leaving #view-player.
      for (let i = 0; i < 2 && await p.locator('#player-sidebar').isVisible(); i++) {
        await p.keyboard.press('Escape');
      }
      await expect(p.locator('#player-sidebar')).toBeHidden();
      await expect(p.locator('#view-player')).toBeVisible();
      // Held until the next screen abandons it: the entry's debounce runs on
      // the page's timers, and a loaded machine samples this page past it.
      await holdClock(p);
      await p.keyboard.press('2');
      await p.keyboard.press('4');
      await expect(p.locator('.number-entry.visible')).toBeVisible();
    },
  },
  {
    name: 'search-empty',
    budget: 0,
    go: async (p) => {
      // Abandon the number typed before this: left to its debounce, it tunes.
      await p.keyboard.press('Shift');
      await expect(p.locator('.number-entry.visible')).toHaveCount(0);
      await releaseClock(p);
      await p.keyboard.press('Escape');
      await expect(p.locator('#view-epg')).toBeVisible();
      await enterTab(p, 'search');
      await p.locator('.tab-bar-search-input').fill('zzqqxx');
      await expect(p.locator('#view-search')).toBeVisible();
      await expect(p.locator('#view-search .catalog-tile')).toHaveCount(0);
    },
  },
  {
    name: 'reminders',
    budget: 0,
    go: async (p) => {
      await enterTab(p, 'settings');
      await p.locator('#manage-reminders').click();
      await expect(p.locator('.reminder-manager-view')).toBeVisible();
    },
  },
  {
    name: 'confirm-clear-reminders',
    budget: 0,
    go: async (p) => {
      await p.locator('.reminder-manager-clear').click();
      await expect(p.locator('.confirmation-prompt')).toBeVisible();
    },
  },
  {
    // A past program only offers to resume when a checkpoint exists for it;
    // prepareM3U seeds one for Channel One's Earlier Show. Hover the channel
    // column to focus Current Show, step Left to Earlier Show, and press Enter.
    name: 'catchup-resume',
    budget: 0,
    go: async (p) => {
      await p.keyboard.press('Escape');
      await p.keyboard.press('Escape');
      await enterTab(p, 'epg');
      await expect(p.locator('.epg-tl-surface')).toBeVisible();
      const row = p.locator('#view-epg .tl-row').filter({ hasText: 'Channel One' });
      await expect(row).toBeVisible();
      const box = (await row.boundingBox())!;
      await p.mouse.move(box.x + 120, box.y + box.height / 2);
      await expect(p.locator('.epg-hero')).toContainText('Current Show');
      await p.keyboard.press('ArrowLeft');
      await expect(p.locator('.epg-hero')).toContainText('Earlier Show');
      await p.keyboard.press('Enter');
      await expect(p.locator('.catchup-resume-prompt')).toBeVisible();
    },
  },
  {
    // Reload into timeline Guide, start Channel Two, then press Back to enter Guide PiP.
    name: 'guide-pip',
    budget: 0,
    go: async (p) => {
      await p.evaluate(() => {
        localStorage.removeItem('iptv_last_channel');
      });
      await p.reload();
      await liveLoaded(p);
      await expect(p.locator('.epg-tl-surface')).toBeVisible();
      // Channel One has catchup start-over prompt; move to Channel Two for direct fullscreen -> PiP.
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      await expect(p.locator('#view-player')).toBeVisible();
      await dismissPlayerOsd(p);
      await p.keyboard.press('Escape');
      await expect(p.locator('#view-epg.has-epg-pip .epg-pip-slot')).toBeVisible();
      await expect(p.locator('.epg-pip-label')).toContainText('Channel Two');
    },
  },
  {
    // Already on timeline from guide-pip; stop PiP to inspect the full-width timeline hero.
    name: 'guide-timeline',
    budget: 0,
    go: async (p) => {
      await p.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 413, bubbles: true })));
      await expect(p.locator('#view-epg.has-epg-pip')).toHaveCount(0);
      await expect(p.locator('.epg-tl-surface')).toBeVisible();
    },
  },
  {
    // The keys put the ring on a program cell of the pooled surface.
    name: 'guide-timeline-focus',
    budget: 0,
    go: async (p) => {
      await p.keyboard.press('ArrowDown');
      await expect(p.locator('.epg-tl-focus')).toHaveClass(/focused/);
    },
  },
  {
    // A due reminder prompts at boot, so this one arrives through a reload.
    name: 'reminder-prompt',
    budget: 0,
    go: async (p) => {
      await p.addInitScript((k) => {
        localStorage.removeItem('iptv_last_channel');
        localStorage.setItem('iptv_reminders', JSON.stringify([{
          channelKey: k, channelName: 'Channel One', title: 'Later Show',
          startMs: Date.now() - 60_000, stopMs: Date.now() + 3600_000,
        }]));
      }, channelKey({ url: 'http://streams.example.com/one.m3u8' } as Channel));
      await p.reload();
      await expect(p.locator('.reminder-prompt:not(.hidden)')).toBeVisible();
    },
  },
  {
    name: 'parental-pin-create',
    budget: 0,
    go: async (p) => {
      await p.keyboard.press('Escape');
      await expect(p.locator('.reminder-prompt:not(.hidden)')).toHaveCount(0);
      await openSettingsPane(p, 'general');
      await p.locator('#manage-parental-controls').click();
      await expect(p.locator('.parental-pin-prompt .parental-pin-dialog')).toBeVisible();
    },
  },
  {
    name: 'parental-controls',
    budget: 0,
    go: async (p) => {
      await enterPin(p);
      await expect(p.locator('.parental-pin-prompt h2')).toContainText('Confirm');
      await enterPin(p);
      await expect(p.locator('#view-parental-controls')).toBeVisible();
      const news = p.locator('[data-parental-group]').filter({ hasText: 'News' });
      await news.click();
      await expect(news.locator('.lock-badge.is-locked')).toBeVisible();
    },
  },
  {
    name: 'parental-options',
    budget: 0,
    go: async (p) => {
      await p.locator('[data-parental-tab="options"]').click();
      await expect(p.locator('#parental-duration')).toBeVisible();
    },
  },
  {
    name: 'settings-parental-on',
    budget: 0,
    go: async (p) => {
      await leaveParentalLocked(p);
      await openSettingsPane(p, 'general');
      await expect(p.locator('.parental-entry-status.is-on')).toBeVisible();
    },
  },
  {
    name: 'guide-locked',
    budget: 0,
    go: async (p) => {
      await enterTab(p, 'epg');
      await expect(p.locator('#view-epg .tl-row .lock-badge.is-locked').first()).toBeVisible();
    },
  },
  {
    name: 'parental-pin-challenge',
    budget: 0,
    go: async (p) => {
      // .tl-row delegates pointer clicks to .epg-tl-surface; click Channel One's left column directly.
      await p.locator('#view-epg .epg-tl-surface').click({ position: { x: 120, y: 58 + 52 } });
      await expect(p.locator('.parental-pin-prompt .parental-pin-dialog')).toBeVisible();
    },
  },
  {
    // Last two: both reload with the playlist state rewritten.
    name: 'loading',
    budget: 0,
    go: async (p) => {
      await p.route('**/playlist.m3u', (r) => new Promise(() => { void r; }));
      // Without its cached copy, the playlist loads from the hanging request.
      await p.evaluate(() => new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('iptv');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('playlist-cache', 'readwrite');
          tx.objectStore('playlist-cache').clear();
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      }));
      await p.reload();
      await expect(p.locator('#view-epg')).toContainText('Loading channels…');
    },
  },
  {
    name: 'first-run',
    budget: 0,
    go: async (p) => {
      // prepareM3U's init script re-seeds the playlist on every navigation, so
      // drop it from a later one, which runs after it.
      await p.addInitScript(() => localStorage.removeItem('iptv_playlists'));
      await p.reload();
      await expect(p.locator('#view-settings')).toBeVisible();
    },
  },
];

const XTREAM_SCREENS: Screen[] = [
  {
    // The Movies kind drops the playlist column and docks the account slot.
    // Parental controls still keeps AccountSwitcher and kind tabs in M6.
    name: 'parental-controls-movies',
    budget: 0,
    go: async (p) => {
      // The Xtream setup has no LAN stub, and the entry sits at the top of
      // the first pane anyway.
      await enterTab(p, 'settings');
      await p.locator('#manage-parental-controls').click();
      await enterPin(p);
      await expect(p.locator('.parental-pin-prompt h2')).toContainText('Confirm');
      await enterPin(p);
      const view = p.locator('#view-parental-controls');
      await view.locator('#parental-kind [data-value="vod"]').click();
      const category = view.locator('[data-parental-group]').filter({ hasText: 'Cat A' });
      await category.click();
      await expect(category.locator('.lock-badge.is-locked')).toBeVisible();
      await expect(view.locator('[data-parental-item]').filter({ hasText: 'Movie One' })).toBeVisible();
    },
  },
];

// The AI features' surfaces that survive M6 (EPG mapping suggestions and
// parental Find with AI), against one fake AI server per page that answers
// each request by its shape.
interface FakeAi { server: FakeAiServer; failProbe: boolean }

const fakeAi = new WeakMap<Page, FakeAi>();

async function routeParityAi(page: Page): Promise<void> {
  const state: FakeAi = { server: { sent: [] }, failProbe: false };
  state.server = await routeFakeAi(page, (user) => answerAi(user, state));
  fakeAi.set(page, state);
}

function answerAi(user: string, state: FakeAi): unknown {
  if (/^\[[TD]?1\] /.test(user)) return user.split('\n').map((line) => `${line} (l2)`).join('\n');
  if (/^Channel: /m.test(user)) return { matches: [{ number: 1, confidence: 'high' }] };
  if (user.indexOf('Return ok=true') >= 0) return state.failProbe ? 500 : { ok: true, word: 'bravo' };
  let sent: { items?: Array<{ i: number; name?: string }>; types?: unknown; query?: unknown } = {};
  try {
    sent = JSON.parse(user) as typeof sent;
  } catch { /* answered below */ }
  if (sent.items) {
    return sent.items[0]?.name === undefined
      ? { items: sent.items.map((item) => ({ i: item.i, g: 'sports' })) }
      : { flagged: sent.items.flatMap((item) => item.name === 'Group B' ? [{ i: item.i, verdict: 'adult', confidence: 'high' }]
        : item.name === 'Group A' ? [{ i: item.i, verdict: 'mature', confidence: 'low' }] : []) };
  }
  if (sent.types) {
    if (sent.query === 'talk') return 400;
    return { types: ['program'], keywords: [], groups: [], genres: ['Sports'], time: 'any', from_hour: -1, to_hour: -1 };
  }
  if (typeof sent.query === 'string' && Object.keys(sent).length === 1) {
    return { alternatives: [{ text: 'bravo', lang: 'l1', kind: 'translation' }] };
  }
  console.log(`legacy layout parity: unexpected AI request ${JSON.stringify(user.slice(0, 120))}`);
  return 500;
}

function pressKeyCode(p: Page, keyCode: number): Promise<void> {
  return p.evaluate((k) => {
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true }));
  }, keyCode);
}

const YELLOW = 405;

// Only the guide's own pick contains Alpha One's name, so the EPG picker
// lists a similar name after it.
const AI_EPG = `<?xml version="1.0" encoding="UTF-8"?><tv>
<channel id="c1"><display-name>Alpha-One Plus HD</display-name></channel>
<channel id="c2"><display-name>Bravo-Two Plus HD</display-name></channel>
<channel id="c3"><display-name>Alpha-Oneworld</display-name></channel>
<programme channel="c1" start="${at(-1)}" stop="${at(1)}"><title>Alpha Show Time Cup</title><desc>A synthetic description.</desc></programme>
<programme channel="c1" start="${at(1)}" stop="${at(2)}"><title>Alpha Show Time Final</title><desc>A later description.</desc></programme>
<programme channel="c2" start="${at(-1)}" stop="${at(2)}"><title>Alpha Show Time Talk</title><desc>Another description.</desc><category>Genre B</category></programme>
</tv>`;

async function prepareAiM3U(page: Page): Promise<void> {
  await pinClock(page);
  await routePlaylist(page, [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="c1" group-title="Group A",Alpha One', 'http://host/a.m3u8',
    '#EXTINF:-1 tvg-id="c2" group-title="Group B",Bravo Two', 'http://host/b.m3u8',
  ].join('\n'));
  await routeLiveManifest(page);
  await neuterVideo(page);
  await page.route('**/guide.xml', (r) =>
    r.fulfill({ status: 200, contentType: 'application/xml', body: AI_EPG }));
  await stubLanService(page);
  await page.addInitScript(() => {
    localStorage.setItem('iptv_playlists', JSON.stringify([{ id: 'p1', name: 'Source 1', url: 'http://host/playlist.m3u' }]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([{ url: 'http://host/guide.xml', playlistIds: [] }]));
  });
  await routeParityAi(page);
  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('.epg-tl-surface')).toBeVisible();
  await expect(page.locator('.tl-row')).toHaveCount(2);
}

const AI_M3U_SCREENS: Screen[] = [
  {
    name: 'epg-mapping-similar',
    budget: 0,
    go: async (p) => {
      await enterTab(p, 'settings');
      await p.locator('#edit-channel-list').click();
      await expect(p.locator('.channel-view.editing .edit-hints')).toBeVisible();
      await p.mouse.move(1, 1);
      const channel = p.locator('.channel-main .channel-item').first();
      await channel.hover();
      await expect(channel).toHaveClass(/focused/);
      await pressKeyCode(p, 13);
      await p.locator('[data-epg-action]').click();
      await expect(p.locator('.epg-mapping-caption')).toHaveText('Similar names');
      const suggestion = p.locator('[data-epg-position="1"]');
      await expect(suggestion.locator('.epg-mapping-ai')).toBeVisible();
      // Down onto the AI suggestion. In the search box, the field's focus
      // style is the accepted :focus-within fallback (a glow on the input,
      // not the wrapper; see legacy-webos-overrides.css), which no layout
      // fix can match.
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('ArrowDown');
      await expect(suggestion).toBeFocused();
    },
  },
  {
    // Last: parental controls stay on once a PIN is set.
    name: 'parental-find-ai',
    budget: 0,
    go: async (p) => {
      await p.keyboard.press('Escape');
      await expect(p.locator('.epg-mapping-picker')).toHaveCount(0);
      await pressKeyCode(p, YELLOW);
      await expect(p.locator('.channel-view.editing')).toHaveCount(0);
      await openSettingsPane(p, 'general');
      await p.locator('#manage-parental-controls').click();
      await enterPin(p);
      await expect(p.locator('.parental-pin-prompt h2')).toContainText('Confirm');
      await enterPin(p);
      await expect(p.locator('#view-parental-controls [data-parental-ai] .ai-icon svg')).toHaveCount(1);
    },
  },
  {
    name: 'parental-ai-estimate',
    budget: 0,
    go: async (p) => {
      await p.locator('#view-parental-controls [data-parental-ai]').click();
      await expect(p.locator('.confirmation-prompt')).toContainText('request');
    },
  },
  {
    // The shared SuggestionReview dialog: a likely and a possible AI pick.
    name: 'parental-ai-review',
    budget: 0,
    go: async (p) => {
      await p.locator('.confirmation-prompt [data-confirm-action="confirm"]').click();
      const review = p.locator('.suggestion-review');
      await expect(review.locator('.suggestion-review-row')).toHaveCount(2);
      await expect(review.locator('em.is-accent').first()).toBeVisible();
    },
  },
];

async function looseTextGaps(modern: Page, legacy: Page): Promise<string[]> {
  return measureLooseText(legacy, await findGappedLooseText(modern));
}

// The generated flex gap margins are scoped to `html.q-no-flex-gap`, which
// makes each one more specific than the component rule it used to yield to —
// a `margin-left: auto` push, most often. Unscope every quirk rule in place
// and report each element whose margins differ from the scoped cascade.
async function quirkScopeMarginShifts(page: Page): Promise<{ rewritten: number; shifts: string[] }> {
  return page.evaluate(() => {
    const QUIRK = 'html.q-no-flex-gap ';
    const sheets = [...document.styleSheets].filter((sheet) => /legacy-webos-/.test(sheet.href || ''));
    const elements = [...document.querySelectorAll<HTMLElement>('body *')];
    const margins = () => elements.map((el) => {
      const style = getComputedStyle(el);
      return `${style.marginTop} ${style.marginRight} ${style.marginBottom} ${style.marginLeft}`;
    });
    const scoped = margins();
    const swapped: [CSSStyleSheet, number, string][] = [];
    for (const sheet of sheets) {
      for (let i = 0; i < sheet.cssRules.length; i++) {
        const rule = sheet.cssRules[i];
        if (!(rule instanceof CSSStyleRule) || rule.selectorText.indexOf(QUIRK) < 0) continue;
        // A wrapping row's generated take-back margin is its own declared
        // margin less the gap, so it means to beat that rule; the build
        // refuses any other bottom margin for the row, and the pixel diff
        // checks where it lands.
        if (/legacy-webos-base/.test(sheet.href || '') && rule.selectorText.indexOf('>') < 0) continue;
        swapped.push([sheet, i, rule.cssText]);
        sheet.deleteRule(i);
        sheet.insertRule(rule.cssText.split(QUIRK).join(''), i);
      }
    }
    const unscoped = margins();
    for (const [sheet, i, text] of swapped) {
      sheet.deleteRule(i);
      sheet.insertRule(text, i);
    }
    // An SVG element's className is an SVGAnimatedString, not its classes.
    const name = (node: Element | null) => node?.getAttribute('class') || node?.tagName.toLowerCase();
    const shifts: string[] = [];
    elements.forEach((el, i) => {
      if (scoped[i] !== unscoped[i]) {
        shifts.push(`.${name(el)} in .${name(el.parentElement)}: ${scoped[i]} vs ${unscoped[i]}`);
      }
    });
    return { rewritten: swapped.length, shifts };
  });
}

async function walk(
  page: Page,
  browser: Browser,
  setUp: (p: Page) => Promise<void>,
  screens: Screen[],
): Promise<void> {
  const legacy = await newLegacyPage(browser);
  await mkdir(DIFF_DIR, { recursive: true });
  try {
    await Promise.all([setUp(page), setUp(legacy.page)]);

    const report: string[] = [];
    const failures: string[] = [];

    for (const screen of screens) {
      await screen.go(page);
      await screen.go(legacy.page);
      const quirkScope = await quirkScopeMarginShifts(legacy.page);
      // Zero means the legacy sheets went unmatched, not that nothing moved.
      expect(quirkScope.rewritten, `${screen.name}: quirk rules unscoped`).toBeGreaterThan(0);
      for (const shift of quirkScope.shifts) {
        const entry = `${screen.name}: quirk scope moved ${shift}`;
        if (failures.indexOf(entry) < 0) failures.push(entry);
      }
      // Clear lingering toasts so fade timing differences never skew comparisons.
      await Promise.all([page, legacy.page].map((p) =>
        p.locator('.toast.visible').evaluateAll((toasts) => {
          toasts.forEach((toast) => toast.classList.remove('visible'));
        })));
      // Let both settle before sampling.
      await Promise.all([page, legacy.page].map((p) => settled(() => layoutOf(p))));

      if (screen.geometry) {
        const [modernBoxes, legacyBoxes] = await Promise.all([screen.geometry(page), screen.geometry(legacy.page)]);
        expect(modernBoxes.length, `${screen.name}: geometry measured`).toBeGreaterThan(0);
        modernBoxes.forEach((box, i) => {
          if (legacyBoxes[i] !== box) failures.push(`${screen.name}: ${box} vs ${String(legacyBoxes[i])}`);
        });
        if (legacyBoxes.length !== modernBoxes.length) {
          failures.push(`${screen.name}: ${String(modernBoxes.length)} boxes vs ${String(legacyBoxes.length)}`);
        }
      }

      const shot = (p: Page) => p.screenshot({ animations: 'disabled', caret: 'hide' });
      const [modernPng, legacyPng] = await Promise.all([shot(page), shot(legacy.page)]);
      const diff = await pixelDiff(page, modernPng, legacyPng, { render: true });

      // Keep the rendered diff for every screen so a passing run stays
      // browsable; the two source frames only when something actually moved.
      if (diff.png) await writeFile(`${DIFF_DIR}/${screen.name}-diff.png`, diff.png);
      if (diff.bbox) {
        await writeFile(`${DIFF_DIR}/${screen.name}-modern.png`, modernPng);
        await writeFile(`${DIFF_DIR}/${screen.name}-legacy.png`, legacyPng);
      }

      // The screen budget is a whole-frame ratio, so a single mis-spaced label
      // can hide under it. Measure that one case directly.
      //
      // Under a loaded suite one page can still be settling when the other is
      // read, which reports a gap that isn't there. A real one does not heal, so
      // only a hit that survives a second look counts.
      const tight = await looseTextGaps(page, legacy.page);
      if (tight.length) {
        await Promise.all([page, legacy.page].map((p) => settled(() => layoutOf(p))));
        const again = await looseTextGaps(page, legacy.page);
        for (const offender of again) {
          const entry = `${screen.name}: ${offender}`;
          if (tight.indexOf(offender) >= 0 && failures.indexOf(entry) < 0) failures.push(entry);
        }
      }

      const pct = (diff.ratio * 100).toFixed(3);
      report.push(`${screen.name}: ${pct}%${diff.bbox ? ` bbox=${JSON.stringify(diff.bbox)}` : ''}`);
      if (diff.ratio <= screen.budget) continue;

      failures.push(`${screen.name}: ${pct}% > ${(screen.budget * 100).toFixed(3)}%`);
      // Attach all three so the report shows what moved, and where.
      await test.info().attach(`${screen.name}-modern`, { body: modernPng, contentType: 'image/png' });
      await test.info().attach(`${screen.name}-legacy`, { body: legacyPng, contentType: 'image/png' });
      if (diff.png) {
        await test.info().attach(`${screen.name}-diff`, { body: diff.png, contentType: 'image/png' });
      }
    }

    console.log(`\nlegacy layout parity:\n  ${report.join('\n  ')}\n  → ${DIFF_DIR}/\n`);
    expect(failures, 'the legacy fallback moved something the modern engine places elsewhere').toEqual([]);
  } finally {
    await legacy.close();
  }
}

test('the webOS 4 fallbacks lay out where the modern engine does, with an M3U playlist only', async ({ page, browser }) => {
  test.skip(isChromium53(), 'this test drives both engines itself, so it runs once');
  test.slow();
  await walk(page, browser, prepareM3U, M3U_SCREENS);
});

// An Xtream account adds the Movies/Series sections and docks the avatar in the
// tab bar — a second tab-bar layout, and the one that exposed its missing gap.
test('the webOS 4 fallbacks lay out where the modern engine does, with an Xtream account', async ({ page, browser }) => {
  test.skip(isChromium53(), 'this test drives both engines itself, so it runs once');
  test.slow();
  await walk(page, browser, prepareXtream, XTREAM_SCREENS);
});

// Surviving AI surfaces: EPG mapping suggestions and parental Find with AI.
test('the webOS 4 fallbacks lay out the AI features where the modern engine does, with an M3U playlist', async ({ page, browser }) => {
  test.skip(isChromium53(), 'this test drives both engines itself, so it runs once');
  test.slow();
  await walk(page, browser, prepareAiM3U, AI_M3U_SCREENS);
});
