import type { Page } from '../helpers';
import { TAB_BAR, openTab, waitShown, type Surface } from './shared';

async function enterSearch(page: Page): Promise<void> {
  if (await openTab(page, 'search')) await waitShown(page, '.tab-bar-search.expanded');
}

export const tabbarFuzzSurfaces: Record<string, Surface> = {
  'search': {
    // The search box lives in the tab bar.
    scope: 'tabbar:search',
    shows: '.tab-bar-search.expanded',
    from: TAB_BAR, needs: ['search-history'], enter: enterSearch,
    // Clearing the recent searches would leave nothing to drop down.
    avoid: ['[data-history-clear]'],
    // An emptied box drops the recent searches down.
    text: { kind: 'fill', values: ['ch', 'Ch 1', 'show', 'Show 2', 'zz', '', ''] },
  },
};
