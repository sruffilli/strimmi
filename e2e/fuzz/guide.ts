import type { Page } from '../helpers';
import { channelPlaylist } from '../fixtures/live';
import {
  CATCHUP_PROGRAMMES, GUIDE_CHANNELS, GUIDE_START, HALF_HOUR, TAB_BAR, clickAt, openTab, waitShown, type Surface,
} from './shared';

async function enterGuide(page: Page, shows: string): Promise<boolean> {
  if (await page.locator('#view-epg').isVisible()) return waitShown(page, shows, 1000);
  return await openTab(page, 'epg') && waitShown(page, shows);
}

// Opens the first part-watched programme on a channel with a guide.
async function enterCatchup(page: Page): Promise<void> {
  if (!await enterGuide(page, '#view-epg .epg-tl-surface')) return;
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await waitShown(page, '.catchup-resume-prompt:not(.hidden)');
}

export const guideFuzzSurfaces: Record<string, Surface> = {
  'guide-timeline': {
    scope: 'guide.grid:timeline',
    shows: '#view-epg .epg-tl',
    from: TAB_BAR, needs: [], avoid: [],
    enter: async (page) => { await enterGuide(page, '#view-epg .epg-tl'); },
  },
  'guide-groups': {
    scope: 'guide.groups',
    shows: '#view-epg .epg-group-menu',
    from: TAB_BAR, needs: [], avoid: [],
    // Forty groups, so the virtualized menu scrolls.
    async seed(page) {
      const playlist = channelPlaylist(200, { group: (i) => `Group ${String(i % 40 + 1)}` });
      await page.route('**/get.php*', (r) => r.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: playlist }));
    },
    async enter(page) {
      if (!await enterGuide(page, '#view-epg [data-epg-group-toggle]')) return;
      if (await clickAt(page, '#view-epg [data-epg-group-toggle]')) await waitShown(page, '#view-epg .epg-group-option');
    },
  },
  'catchup': {
    scope: 'prompt.epg',
    shows: '.catchup-resume-prompt:not(.hidden)',
    from: TAB_BAR, needs: ['catchup'], enter: enterCatchup,
    // Start over clears the progress the prompt needs.
    avoid: ['.catchup-resume-btn[data-action="start-over"]'],
  },
};

export { CATCHUP_PROGRAMMES, GUIDE_CHANNELS, GUIDE_START, HALF_HOUR };
