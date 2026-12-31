import {
  dismissPlayerOsd,
  enterTab,
  expect,
  liveLoaded,
  pinClock,
  routeLiveManifest,
  test,
  xmltvTime,
  type Page,
} from './helpers';
import { fnv1a } from '../src/utils/channel-identity';

// [M6] Exhaustive layout invariant sweep across all supported text sizes and
// both primary UI locales ('it' and 'en') on every surviving screen.
const TEXT_SIZES = ['100', '120', '130', '140', '150'] as const;
const LOCALES = ['it', 'en'] as const;
const SETTINGS_CATEGORIES = ['general', 'sources', 'guide', 'appearance', 'playback', 'system'] as const;

const VIEWPORT_W = 1920;
const VIEWPORT_H = 1080;
const STREAM_BASE = 'http://streams.example.com';

const CHANNELS = [
  { id: 'rai1', group: 'News', name: 'Channel One HD' },
  { id: 'rai2', group: 'Entertainment', name: 'Channel Two Cinema' },
  { id: 'rai3', group: 'Sports', name: 'Channel Three Sport' },
  { id: 'rai4', group: 'Documentary', name: 'Channel Four Docs' },
] as const;

const M3U = [
  '#EXTM3U url-tvg="http://epg.example.com/guide.xml"',
  ...CHANNELS.flatMap((c) => [
    `#EXTINF:-1 tvg-id="${c.id}" group-title="${c.group}" catchup="default" catchup-source="${STREAM_BASE}/ts/${c.id}.m3u8?start={utc}&end={utcend}" catchup-days="7",${c.name}`,
    `${STREAM_BASE}/${c.id}.m3u8`,
  ]),
].join('\n');

function buildEpgXml(): string {
  const now = new Date('2024-03-09T12:00:00Z').getTime();
  const h = 3_600_000;
  const programmes = CHANNELS.flatMap((c) => [
    `<programme channel="${c.id}" start="${xmltvTime(now - 2 * h)}" stop="${xmltvTime(now - 1 * h)}"><title>Morning News Edition</title><desc>Previous broadcast on ${c.name}.</desc></programme>`,
    `<programme channel="${c.id}" start="${xmltvTime(now - 1 * h)}" stop="${xmltvTime(now + 1 * h)}"><title>Live Documentary Special</title><desc>Currently airing feature programme on ${c.name}.</desc></programme>`,
    `<programme channel="${c.id}" start="${xmltvTime(now + 1 * h)}" stop="${xmltvTime(now + 2 * h)}"><title>Afternoon Roundtable</title><desc>Upcoming live studio programme on ${c.name}.</desc></programme>`,
  ]);
  return `<?xml version="1.0" encoding="UTF-8"?><tv>${
    CHANNELS.map((c) => `<channel id="${c.id}"><display-name>${c.name}</display-name></channel>`).join('')
  }${programmes.join('')}</tv>`;
}

interface LayoutReport {
  overflows: string[];
  clipped: string[];
  overlaps: string[];
}

async function auditLayout(
  page: Page,
  scopeSelector: string,
  options: { checkTabBar?: boolean; pipRailSelector?: string } = {},
): Promise<LayoutReport> {
  return page.evaluate(({ scopeSelector, checkTabBar, pipRailSelector, vw, vh }) => {
    const labelOf = (el: Element): string => {
      const id = el.id ? `#${el.id}` : '';
      const cls = typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
      const key = el.getAttribute('data-key');
      return `${el.tagName.toLowerCase()}${id}${cls}${key ? `[data-key=${key}]` : ''}`;
    };

    const isShown = (el: HTMLElement): boolean => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const isInsideScroll = (el: HTMLElement, stopAt: HTMLElement): { x: boolean; y: boolean } => {
      let x = false;
      let y = false;
      let cur = el.parentElement;
      while (cur && cur !== document.body && cur !== stopAt) {
        const st = getComputedStyle(cur);
        if (st.overflowX === 'auto' || st.overflowX === 'scroll') x = true;
        if (st.overflowY === 'auto' || st.overflowY === 'scroll') y = true;
        cur = cur.parentElement;
      }
      return { x, y };
    };

    const clippedRect = (el: HTMLElement, stopAt: HTMLElement | null): { left: number; top: number; right: number; bottom: number } | null => {
      const r = el.getBoundingClientRect();
      let left = r.left;
      let top = r.top;
      let right = r.right;
      let bottom = r.bottom;
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        if (stopAt && cur === stopAt.parentElement) break;
        const st = getComputedStyle(cur);
        if (/(hidden|auto|scroll|clip)/.test(st.overflowX) || /(hidden|auto|scroll|clip)/.test(st.overflowY)) {
          const cr = cur.getBoundingClientRect();
          if (/(hidden|auto|scroll|clip)/.test(st.overflowX)) {
            left = Math.max(left, cr.left);
            right = Math.min(right, cr.right);
          }
          if (/(hidden|auto|scroll|clip)/.test(st.overflowY)) {
            top = Math.max(top, cr.top);
            bottom = Math.min(bottom, cr.bottom);
          }
        }
        cur = cur.parentElement;
      }
      if (right - left <= 1 || bottom - top <= 1) return null;
      return { left, top, right, bottom };
    };

    const overflows: string[] = [];
    const clipped: string[] = [];
    const overlaps: string[] = [];

    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 2) {
      overflows.push(`html: ${document.documentElement.scrollWidth} > ${document.documentElement.clientWidth}`);
    }

    const roots: HTMLElement[] = [];
    const scope = document.querySelector<HTMLElement>(scopeSelector);
    if (scope) roots.push(scope);
    if (checkTabBar) {
      const bar = document.querySelector<HTMLElement>('#tab-bar');
      if (bar && !bar.classList.contains('hidden')) roots.push(bar);
    }

    const pipRail = pipRailSelector ? document.querySelector<HTMLElement>(pipRailSelector) : null;
    const pipRailRect = pipRail && isShown(pipRail) ? pipRail.getBoundingClientRect() : null;

    for (const root of roots) {
      const rootRect = root.getBoundingClientRect();
      // For views with intentional inner scrollers, still ensure the root itself
      // never overflows horizontally past its client width.
      if (root.scrollWidth > root.clientWidth + 2) {
        overflows.push(`${labelOf(root)}: ${root.scrollWidth} > ${root.clientWidth}`);
      }
      const settingsScroll = root.querySelector<HTMLElement>('.settings-scroll');
      if (settingsScroll && settingsScroll.scrollWidth > settingsScroll.clientWidth + 2) {
        overflows.push(`.settings-scroll: ${settingsScroll.scrollWidth} > ${settingsScroll.clientWidth}`);
      }

      const candidates = Array.from(root.querySelectorAll<HTMLElement>('[data-focusable]'))
        .filter((el) => !el.hasAttribute('disabled') && isShown(el));

      const visibleRects: Array<{ el: HTMLElement; rect: { left: number; top: number; right: number; bottom: number }; full: DOMRect }> = [];
      for (const el of candidates) {
        const full = el.getBoundingClientRect();
        const visible = clippedRect(el, root);
        if (!visible) continue;
        // Skip controls fully scrolled outside a vertical scroll region's viewport.
        if (visible.bottom < rootRect.top + 1 || visible.top > rootRect.bottom - 1) continue;
        const sc = isInsideScroll(el, root);
        if (!sc.x) {
          if (full.left < -1 || full.right > vw + 1) {
            clipped.push(`${labelOf(el)} x=[${Math.round(full.left)}, ${Math.round(full.right)}]`);
          }
          if (pipRailRect && !pipRail?.contains(el) && full.top < pipRailRect.bottom - 1 && full.bottom > pipRailRect.top + 1) {
            if (full.right > pipRailRect.left + 2) {
              clipped.push(`${labelOf(el)} right=${Math.round(full.right)} > pipRail.left=${Math.round(pipRailRect.left)}`);
            }
          }
        }
        if (!sc.y) {
          if (full.top < -1 || full.bottom > vh + 1) {
            clipped.push(`${labelOf(el)} y=[${Math.round(full.top)}, ${Math.round(full.bottom)}]`);
          }
        }
        visibleRects.push({ el, rect: visible, full });
      }

      // Check overlapping focusable siblings sharing the same parentElement.
      const byParent = new Map<HTMLElement, typeof visibleRects>();
      for (const item of visibleRects) {
        const parent = item.el.parentElement;
        if (!parent) continue;
        const list = byParent.get(parent) ?? [];
        list.push(item);
        byParent.set(parent, list);
      }
      for (const siblings of byParent.values()) {
        for (let i = 0; i < siblings.length; i++) {
          for (let j = i + 1; j < siblings.length; j++) {
            const a = siblings[i];
            const b = siblings[j];
            if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
            const ox = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
            const oy = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
            if (ox > 1.5 && oy > 1.5) {
              overlaps.push(`${labelOf(a.el)} <-> ${labelOf(b.el)} (${Math.round(ox)}x${Math.round(oy)})`);
            }
          }
        }
      }
    }

    return { overflows, clipped, overlaps };
  }, {
    scopeSelector,
    checkTabBar: !!options.checkTabBar,
    pipRailSelector: options.pipRailSelector ?? null,
    vw: VIEWPORT_W,
    vh: VIEWPORT_H,
  });
}

async function expectCleanLayout(
  page: Page,
  screenName: string,
  scopeSelector: string,
  options: { checkTabBar?: boolean; pipRailSelector?: string } = {},
): Promise<void> {
  const report = await auditLayout(page, scopeSelector, options);
  expect(report.overflows, `${screenName} horizontal overflow`).toEqual([]);
  expect(report.clipped, `${screenName} clipped focusable controls`).toEqual([]);
  expect(report.overlaps, `${screenName} overlapping focusable siblings`).toEqual([]);
}

async function expectExactPip(page: Page, selector: string, label: string): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  expect(box, `${label} PiP box exists`).not.toBeNull();
  expect(Math.abs(box!.width - 480), `${label} PiP width=${box!.width}`).toBeLessThanOrEqual(1);
  expect(Math.abs(box!.height - 270), `${label} PiP height=${box!.height}`).toBeLessThanOrEqual(1);
}

async function seedApp(page: Page, locale: 'it' | 'en', textSize: string): Promise<void> {
  const epgXml = buildEpgXml();
  const remKey = fnv1a(`${STREAM_BASE}/rai1.m3u8`);
  const remStart = new Date('2024-03-09T13:00:00Z').getTime();

  await page.route('**/playlist.m3u', (route) =>
    route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: M3U }));
  await page.route('**/guide.xml', (route) =>
    route.fulfill({ status: 200, contentType: 'application/xml', body: epgXml }));
  await routeLiveManifest(page);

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
          : method === 'stop'
            ? { running: false }
            : method === 'serviceEvents'
              ? { subscribed: true }
              : { returnValue: false, errorText: 'unmocked: ' + method };
        setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), 0);
      }
      cancel(): void { this.onservicecallback = null; }
    }
    (window as unknown as { PalmServiceBridge?: unknown }).PalmServiceBridge = FakePalmServiceBridge;
  });

  await page.addInitScript(({ locale, textSize, remKey, remStart }) => {
    localStorage.setItem('iptv_locale', JSON.stringify(locale));
    localStorage.setItem('iptv_text_size', JSON.stringify(textSize));
    localStorage.setItem('iptv_playlists', JSON.stringify([
      { id: 'p1', name: 'Main Playlist', url: 'http://host.example.com/playlist.m3u' },
    ]));
    localStorage.setItem('iptv_manual_epg_sources', JSON.stringify([
      { url: 'http://epg.example.com/guide.xml', playlistIds: [] },
    ]));
    localStorage.setItem('iptv_tz_mode', JSON.stringify('device'));
    localStorage.setItem('iptv_reminders', JSON.stringify([{
      channelKey: remKey,
      channelName: 'Channel One HD',
      title: 'Afternoon Roundtable',
      startMs: remStart,
      stopMs: remStart + 3_600_000,
    }]));
    localStorage.setItem('iptv_search_history', JSON.stringify(['Channel']));
  }, { locale, textSize, remKey, remStart });

  await pinClock(page);
  await page.goto('/');
  await liveLoaded(page);
}

for (const locale of LOCALES) {
  for (const textSize of TEXT_SIZES) {
    test(`layout invariants hold at ${textSize}% text size in '${locale}' across all surviving screens`, async ({ page }) => {
      test.setTimeout(60_000);
      await seedApp(page, locale, textSize);

      // 1. Start live playback so PiP is active when entering Guide & Settings,
      //    and verify Player OSD (with live-DVR chapter controls), Drawer, and Menu.
      await enterTab(page, 'epg');
      const firstRow = page.locator('.epg-tl-surface .tl-row').first();
      await expect(firstRow).toBeVisible();
      const rowBox = (await firstRow.boundingBox())!;
      await page.mouse.click(rowBox.x + 120, rowBox.y + 26);
      await expect(page.locator('#view-player')).toBeVisible();

      // Seed a live-DVR seekable window so live-DVR bar + chapter skip buttons render.
      await page.evaluate(() => {
        const v = document.getElementById('video-player') as HTMLVideoElement;
        let ct = 5400;
        Object.defineProperty(v, 'duration', { configurable: true, get: () => Infinity });
        Object.defineProperty(v, 'currentTime', { configurable: true, get: () => ct, set: (t: number) => { ct = t; } });
        Object.defineProperty(v, 'paused', { configurable: true, get: () => false });
        Object.defineProperty(v, 'seekable', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => 7200 }) });
        document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 405, bubbles: true }));
      });
      await expect(page.locator('#player-osd .osd-controls')).toBeVisible();
      await expectCleanLayout(page, `Player OSD (${locale} ${textSize}%)`, '#player-osd');

      await dismissPlayerOsd(page);
      await page.keyboard.press('ArrowLeft');
      await expect(page.locator('#player-sidebar')).toBeVisible();
      await expectCleanLayout(page, `Player drawer (${locale} ${textSize}%)`, '#player-sidebar');

      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      const menu = page.locator('#player-menu');
      await expect(menu).toBeVisible();
      await expect.poll(() => menu.evaluate((el) => Math.round(el.getBoundingClientRect().right))).toBe(1880);
      await expectCleanLayout(page, `Player menu (${locale} ${textSize}%)`, '#player-menu');

      await page.keyboard.press('Escape');
      await expect(page.locator('#player-menu')).toBeHidden();

      // 2. Guide + PiP (top hero, group pills, 480x270 PiP slot, timeline rows).
      await page.keyboard.press('Escape');
      await expect(page.locator('#view-epg.has-epg-pip .epg-pip-slot')).toBeVisible();
      await expectExactPip(page, '.epg-pip-slot', `Guide (${locale} ${textSize}%)`);
      await expectCleanLayout(page, `Guide + PiP (${locale} ${textSize}%)`, '#view-epg', {
        checkTabBar: true,
        pipRailSelector: '.epg-pip-slot',
      });

      // 3. Settings + PiP across all 6 categories (sources both off and on).
      await enterTab(page, 'settings');
      await expect(page.locator('#view-settings.has-settings-pip .settings-pip-slot')).toBeVisible();
      await expectExactPip(page, '.settings-pip-slot', `Settings (${locale} ${textSize}%)`);

      for (const category of SETTINGS_CATEGORIES) {
        await page.locator(`[data-settings-target="${category}"]`).click();
        await expect(page.locator(`#settings-${category}`)).toBeVisible();
        if (category === 'sources') {
          await expect(page.locator('#start-phone-setup')).toBeVisible();
          await expectCleanLayout(page, `Settings sources-off (${locale} ${textSize}%)`, '#view-settings', {
            checkTabBar: true,
            pipRailSelector: '.settings-pip-rail',
          });
          await page.locator('#start-phone-setup').click();
          await expect(page.locator('.setup-qr')).toBeVisible();
          await expectCleanLayout(page, `Settings sources-on (${locale} ${textSize}%)`, '#view-settings', {
            checkTabBar: true,
            pipRailSelector: '.settings-pip-rail',
          });
        } else {
          await expectCleanLayout(page, `Settings ${category} (${locale} ${textSize}%)`, '#view-settings', {
            checkTabBar: true,
            pipRailSelector: '.settings-pip-rail',
          });
        }
      }

      // 4. Parental Controls (opened from Settings -> General; create PIN first).
      await page.locator('[data-settings-target="general"]').click();
      await page.locator('#manage-parental-controls').click();
      const pinPrompt = page.locator('.parental-pin-prompt');
      await expect(pinPrompt).toBeVisible();
      await expectCleanLayout(page, `Parental PIN prompt (${locale} ${textSize}%)`, '.parental-pin-prompt');
      await pinPrompt.locator('.parental-pin-input').fill('1234');
      await pinPrompt.locator('.parental-pin-input').press('Enter');
      await expect(pinPrompt.locator('.parental-pin-input')).toBeVisible();
      await pinPrompt.locator('.parental-pin-input').fill('1234');
      await pinPrompt.locator('.parental-pin-input').press('Enter');
      await expect(page.locator('#view-parental-controls')).toBeVisible();
      await expectCleanLayout(page, `Parental Controls (${locale} ${textSize}%)`, '#view-parental-controls');
      await page.keyboard.press('Escape');
      await expect(page.locator('#view-settings')).toBeVisible();

      // 5. Reminders manager (opened from Guide bell button).
      await enterTab(page, 'epg');
      await expect(page.locator('#view-epg .epg-reminder-entry')).toBeVisible();
      await page.locator('#view-epg .epg-reminder-entry').click();
      await expect(page.locator('#view-reminders')).toBeVisible();
      await expect(page.locator('.reminder-manager-row')).toHaveCount(1);
      await expectCleanLayout(page, `Reminders (${locale} ${textSize}%)`, '#view-reminders');
      await page.keyboard.press('Escape');
      await expect(page.locator('#view-epg')).toBeVisible();

      // 6. Search results (channels + programmes).
      await enterTab(page, 'search');
      await page.locator('.tab-bar-search-input').fill('Channel');
      await expect(page.locator('#view-search .search-channel-tile').first()).toBeVisible();
      await expect(page.locator('#view-search .search-program-row').first()).toBeVisible();
      await expectCleanLayout(page, `Search results (${locale} ${textSize}%)`, '#view-search', {
        checkTabBar: true,
      });
    });
  }
}
