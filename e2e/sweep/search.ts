import { expect, type Page } from '../helpers';
import { openTab, seedM3u, type Screen } from './shared';

const SEARCH: Omit<Screen, 'name' | 'open' | 'scope'> = {
  root: '#view-search',
  focusables: '[data-focusable]',
  columns: [],
  tags: [],
  cross: [],
};

async function searchFor(page: Page, query: string): Promise<void> {
  await openTab(page, 'search');
  await page.locator('.tab-bar-search-input').fill(query);
}

// Down from the box while a query or a source is still in flight races the
// re-rank that replaces the results, and can leave the focus nowhere.
async function leaveSearchBox(page: Page): Promise<void> {
  await expect(page.locator('#view-search .search-view[data-search-pending="false"][data-search-partial="false"]'))
    .toHaveCount(1);
  await page.locator('.tab-bar-search-input').press('ArrowDown');
}

export const searchScreens: Screen[] = [
  {
    ...SEARCH,
    name: 'Search M3U',
    scope: 'view.search',
    seed: (page) => seedM3u(page, 1, 200),
    async open(page) {
      await searchFor(page, 'one');
      const view = page.locator('#view-search');
      await expect(view.locator('.search-channel-rail .search-channel-tile').first()).toBeVisible();
      await expect(view.locator('.search-program-row').first()).toBeVisible();
      await leaveSearchBox(page);
    },
  },
  {
    name: 'Search Recent searches',
    scope: 'search.history',
    root: '.search-history-dropdown',
    focusables: '[data-focusable]',
    columns: [['clear', '.search-history-clear'], ['searches', '.search-history-tiles']],
    tags: [],
    cross: [
      { from: 'searches', direction: 'right', to: 'clear', why: 'Right from the end of the top line reaches Clear above it' },
      { from: 'clear', direction: 'left', to: 'searches', why: 'Left from Clear returns to the end of the top line' },
    ],
    async seed(page) {
      await page.addInitScript(() => {
        localStorage.setItem('iptv_search_history', JSON.stringify(
          ['one', 'Ch 2', 'Show 3', 'Alpha', 'Bravo', 'Charlie', 'Ch 40', 'One 21']));
      });
    },
    async open(page) {
      await openTab(page, 'search');
      const tiles = page.locator('.search-history-dropdown .search-history-tile');
      await expect(tiles.first()).toBeVisible();
      await page.locator('.tab-bar-search-input').press('ArrowDown');
      await expect(tiles.first()).toHaveClass(/focused/);
    },
  },
];
