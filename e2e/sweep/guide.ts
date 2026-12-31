import { expect } from '../helpers';
import { channelPlaylist } from '../fixtures/live';
import { openTab, REPLAY_TITLE, RESUME_PROMPT, type Screen } from './shared';

export const guideScreens: Screen[] = [
  {
    name: 'Guide timeline',
    scope: 'guide.grid:timeline',
    root: '#view-epg',
    // The timeline paints its own cells and one ring over the focused one.
    focusables: '[data-hover-target]:not(.epg-tl-surface), .epg-search-wrap, [data-epg-reminders], .tl-cell',
    cells: '.tl-cell',
    cellRow: '.tl-name',
    ring: '.epg-tl-focus',
    surface: '.epg-tl-surface',
    columns: [['menu', '.epg-group-menu'], ['timeline', '.epg-tl']],
    tags: [],
    cross: [],
    async open(page) {
      await openTab(page, 'epg');
      await expect(page.locator('#view-epg .epg-tl-surface .tl-cell').first()).toBeVisible();
    },
  },
  {
    name: 'Guide group list',
    scope: 'guide.groups',
    root: '#view-epg .epg-group-menu',
    focusables: '.epg-group-option',
    columns: [],
    tags: [],
    cross: [],
    followScroll: true,
    // Forty groups, so the virtualized menu scrolls.
    async seed(page) {
      const playlist = channelPlaylist(200, {
        name: (i) => `${i % 20 === 1 ? 'One' : 'Ch'} ${i}`, group: (i) => `Group ${String(i % 40 + 1)}`,
      });
      await page.route('**/get.php*', (r) => r.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: playlist }));
    },
    // Left closes the menu, back to its toggle.
    closedBy: {
      keys: ['left'],
      closed: async (page) => await page.locator('#view-epg .epg-group-menu').count() === 0,
    },
    async open(page) {
      const menu = page.locator('#view-epg .epg-group-menu');
      if (!await page.locator('#view-epg').isVisible()) {
        await openTab(page, 'epg');
        await expect(page.locator('#view-epg .epg-tl-surface')).toBeVisible();
      }
      if (!await menu.count()) await page.locator('#view-epg [data-epg-group-toggle]').click();
      await page.mouse.move(1, 1);
      await expect(menu.locator('.epg-group-option').first()).toBeVisible();
    },
  },
  {
    ...RESUME_PROMPT,
    name: 'Guide resume prompt',
    scope: 'prompt.epg',
    async open(page) {
      await openTab(page, 'epg');
      await expect(page.locator('#view-epg .epg-tl-surface')).toBeVisible();
      // Pointer-clicking the Guide tab defers the ring; the first key only reveals it.
      if (await page.locator('[data-ring-owner="deferred"]').count()) {
        await page.keyboard.press('ArrowLeft');
      }
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await expect(page.locator('#view-epg .epg-hero-title')).toHaveText(REPLAY_TITLE);
      await page.keyboard.press('Enter');
      await expect(page.locator('.catchup-resume-prompt:not(.hidden) .catchup-resume-message')).toContainText(REPLAY_TITLE);
    },
  },
];
