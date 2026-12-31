import type { Page } from '../helpers';
import { TAB_BAR, openTab, waitShown, type Surface } from './shared';

const SEARCH_INPUT = '.tab-bar-search-input';
const SEARCH_RESULTS = '#view-search .catalog-tile, #view-search .search-program-row';
const SEARCH_SETTLED = '#view-search .search-view[data-search-pending="false"][data-search-partial="false"]';
const HISTORY_TILE = '.search-history-dropdown .search-history-tile';
const SEARCH_QUERIES: Record<string, string> = { channels: 'Ch 1', programs: 'Show 2' };

async function openSearch(page: Page, query: string): Promise<boolean> {
  if (!await openTab(page, 'search') || !await waitShown(page, '.tab-bar-search.expanded')) return false;
  return page.locator(SEARCH_INPUT).fill(query, { timeout: 1000 }).then(() => true, () => false);
}

// Down from the box while a query is still in flight races the re-rank that
// replaces the results, and can leave the focus nowhere.
async function leaveSearchBox(page: Page): Promise<boolean> {
  if (!await waitShown(page, SEARCH_RESULTS) || !await waitShown(page, SEARCH_SETTLED)) return false;
  return page.locator(SEARCH_INPUT).press('ArrowDown', { timeout: 1000 }).then(() => true, () => false);
}

async function enterSearchResults(page: Page, variant: string | undefined): Promise<void> {
  if (await openSearch(page, SEARCH_QUERIES[variant ?? 'channels'])) await leaveSearchBox(page);
}

async function enterSearchHistory(page: Page): Promise<void> {
  if (!await openSearch(page, '') || !await waitShown(page, HISTORY_TILE)) return;
  await page.locator(SEARCH_INPUT).press('ArrowDown', { timeout: 1000 }).catch(() => undefined);
}

export const searchFuzzSurfaces: Record<string, Surface> = {
  'search-results': {
    scope: { channels: 'view.search', programs: 'view.search' },
    shows: SEARCH_RESULTS,
    from: TAB_BAR, needs: [], enter: enterSearchResults, variants: Object.keys(SEARCH_QUERIES), avoid: [],
    text: { kind: 'fill', values: ['ch', 'Ch 1', 'show', 'Show 2', 'one'] },
  },
  'search-history': {
    scope: 'search.history',
    shows: HISTORY_TILE,
    from: TAB_BAR, needs: ['search-history'], enter: enterSearchHistory,
    // Enough recent searches to wrap onto a second line.
    async seed(page) {
      await page.addInitScript(() => {
        localStorage.setItem('iptv_search_history', JSON.stringify(
          ['ch', 'Ch 2', 'Show 3', 'Alpha', 'Bravo', 'Charlie', 'Ch 40', 'one']));
      });
    },
    // Clearing the recent searches would leave nothing to drop down.
    avoid: ['[data-history-clear]'],
  },
};
