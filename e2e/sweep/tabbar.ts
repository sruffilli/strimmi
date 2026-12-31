import { expect } from '../helpers';
import { openTab, type Screen } from './shared';

export const tabbarScreens: Screen[] = [
  {
    name: 'Tab bar search box',
    scope: 'tabbar:search',
    inTabBar: true,
    root: '.tab-bar .tab-bar-search',
    focusables: '.tab-bar-search-input',
    columns: [],
    tags: [],
    cross: [],
    async open(page) {
      await openTab(page, 'search');
      await expect(page.locator('.tab-bar-search-input')).toBeFocused();
    },
  },
];
