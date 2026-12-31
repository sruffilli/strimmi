import { expect, type Page } from '../helpers';
import { channelPlaylist } from '../fixtures/live';
import { CONFIRMATION, confirmationShown, openTab, type Screen } from './shared';

const PIN = '1234';

// Creates the PIN on the first opening, so the manager shows.
async function openParental(page: Page): Promise<void> {
  await openTab(page, 'settings');
  await page.locator('#manage-parental-controls').click();
  const input = page.locator('.parental-pin-prompt .parental-pin-input');
  await input.fill(PIN);
  await expect(page.locator('.parental-pin-prompt h2')).toContainText('Confirm');
  await input.fill(PIN);
  await expect(page.locator('#view-parental-controls')).toBeVisible();
  await expect(page.locator('#view-parental-controls [data-parental-group]').first()).toBeVisible();
}

export const parentalScreens: Screen[] = [
  {
    name: 'Parental controls',
    scope: 'view.parental-controls',
    root: '#view-parental-controls',
    focusables: '[data-focusable]',
    columns: [
      ['groups', '.parental-column-group'], ['items', '.parental-column-item'],
    ],
    tags: [],
    cross: [
      { from: 'groups', direction: 'right', to: 'items', why: 'Right enters the group\'s items at the row it left' },
      { from: 'items', direction: 'left', to: 'groups', why: 'Left returns to the group shown' },
    ],
    async seed(page) {
      // One short group so both lists fit (keys reach the hints below) and
      // moving between groups does not swap the item column out mid-search.
      const playlist = channelPlaylist(6, { group: () => 'Alpha' });
      await page.route('**/get.php*', (r) => r.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: playlist }));
    },
    async open(page) {
      await openParental(page);
      await expect(page.locator('#view-parental-controls [data-parental-item]').first()).toBeVisible();
      await page.mouse.move(1, 1);
    },
  },
  {
    ...CONFIRMATION,
    name: 'Parental controls confirmation',
    scope: 'prompt.parental',
    async open(page) {
      await openParental(page);
      await page.locator('#view-parental-controls [data-parental-tab="options"]').click();
      await page.locator('#view-parental-controls [data-parental-remove-all]').click();
      await confirmationShown(page);
    },
  },
  {
    name: 'Parental PIN prompt',
    scope: 'prompt.parental_pin',
    root: '.parental-pin-prompt',
    // The field's caret stands in for the ring.
    focusables: '.parental-pin-input, [data-focusable]',
    columns: [],
    tags: [],
    cross: [],
    async open(page) {
      await openTab(page, 'settings');
      await page.locator('#manage-parental-controls').click();
      await expect(page.locator('.parental-pin-prompt .parental-pin-input')).toBeFocused();
    },
  },
  {
    name: 'Parental suggestion review',
    scope: 'prompt.parental-review',
    root: '.suggestion-review',
    focusables: '[data-focusable]',
    columns: [['actions', '.suggestion-review-actions'], ['list', '.suggestion-review-list']],
    tags: [],
    cross: [],
    followScroll: true,
    async seed(page) {
      const playlist = channelPlaylist(6, { group: (i) => (i === 1 ? 'Adult' : 'Alpha') });
      await page.route('**/get.php*', (r) => r.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: playlist }));
    },
    async open(page) {
      await openParental(page);
      await page.locator('#view-parental-controls [data-parental-suggest]').click();
      await page.mouse.move(1, 1);
      await expect(page.locator('.suggestion-review .focused')).toHaveCount(1);
    },
  },
];
