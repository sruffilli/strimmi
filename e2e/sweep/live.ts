import { expect, CONFIG, type Page } from '../helpers';
import { channelPlaylist } from '../fixtures/live';
import { hover } from '../navigation-helpers';
import { openTab, type Screen } from './shared';

const { RED, BLUE } = CONFIG.KEYS;

const LIVE: Omit<Screen, 'name' | 'open' | 'scope'> = {
  root: '#view-channels',
  focusables: '[data-focusable]',
  columns: [['groups', '.sidebar'], ['channels', '.channel-main']],
  tags: [],
  cross: [
    { from: 'groups', direction: 'right', to: 'channels', why: 'Right enters the channel list where it was left' },
    { from: 'channels', direction: 'left', to: 'groups', why: 'Left returns to the group shown' },
  ],
};

// The channel editor with its footer of edit actions.
const LIVE_FOOTER: Omit<Screen, 'name' | 'open' | 'scope'> = {
  ...LIVE,
  columns: [...LIVE.columns, ['actions', '.edit-hints']],
};

const PICKER: Omit<Screen, 'name' | 'open' | 'scope'> = {
  root: '#view-channels .group-picker',
  focusables: '[data-focusable]',
  columns: [],
  tags: [],
  cross: [],
};

// Color keys have no Playwright key name: dispatched as the remote sends them.
const pressCode = (page: Page, keyCode: number) => page.evaluate(
  (k) => { document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true })); }, keyCode);

const row = (page: Page, position: number) =>
  page.locator(`#view-channels .channel-main [data-list-position="${String(position)}"]`);

// The channel editor opened from Settings -> Sources -> Edit Channel List,
// with focus on its first row.
async function openEdit(page: Page): Promise<void> {
  await openTab(page, 'settings');
  await page.locator('#view-settings .settings-nav-item[data-settings-target="sources"]').click();
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels .channel-view.editing .edit-hints')).toBeVisible();
  await expect(row(page, 0)).toBeVisible();
  await row(page, 0).evaluate((el) => el.dispatchEvent(new CustomEvent('nav:hover', { bubbles: true })));
  await expect(row(page, 0)).toHaveClass(/\bfocused\b/);
  await page.mouse.move(1, 1);
}

// Russian at text size 150, whose labels overflow the edit toolbar, so it
// folds its EPG actions into a menu.
async function seedFoldedToolbar(page: Page): Promise<void> {
  const playlist = channelPlaylist(6);
  await page.route('**/get.php*', (r) => r.fulfill({
    status: 200, contentType: 'application/x-mpegurl', body: playlist,
  }));
  await page.addInitScript(() => {
    localStorage.setItem('iptv_locale', JSON.stringify('ru'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
}

async function openFoldedEdit(page: Page): Promise<void> {
  await openEdit(page);
  await expect(page.locator('#view-channels .edit-hints [data-epg-menu]')).toBeVisible();
  await expect(page.locator('#view-channels .edit-hints [data-epg-action]')).toHaveCount(0);
}

// Edit mode with the first channel grabbed, as each of its pickers needs.
async function grabFirst(page: Page): Promise<void> {
  await openEdit(page);
  await page.keyboard.press('Enter');
  await expect(row(page, 0)).toHaveClass(/\bgrabbed\b/);
}

async function openGroupPicker(page: Page): Promise<void> {
  await grabFirst(page);
  await pressCode(page, RED);
  await expect(page.locator('#view-channels .group-picker .group-picker-option').first()).toBeVisible();
}

export const liveScreens: Screen[] = [
  {
    ...LIVE_FOOTER,
    name: 'Live editing',
    scope: 'live.channels:edit',
    async seed(page) {
      // Few enough channels that Down reaches the edit hints footer.
      const playlist = channelPlaylist(6);
      await page.route('**/get.php*', (r) => r.fulfill({
        status: 200, contentType: 'application/x-mpegurl', body: playlist,
      }));
    },
    open: openEdit,
  },
  {
    ...LIVE_FOOTER,
    name: 'Live editing, EPG actions folded',
    scope: 'live.channels:edit',
    seed: seedFoldedToolbar,
    open: openFoldedEdit,
    async check(page) {
      // One row, inside the bar's padding.
      const bar = await page.locator('#view-channels .edit-hints').evaluate((el) => {
        const boxes = Array.from(el.children).map((child) => child.getBoundingClientRect());
        const middles = boxes.map((box) => (box.top + box.bottom) / 2);
        const end = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight);
        return {
          past: Math.max(...boxes.map((box) => box.right)) - end,
          spread: Math.max(...middles) - Math.min(...middles),
        };
      });
      expect(bar.past).toBeLessThanOrEqual(1);
      expect(bar.spread).toBeLessThanOrEqual(1);
    },
  },
  {
    ...PICKER,
    name: 'Live EPG menu',
    scope: 'live.channels:epg-menu',
    root: '#view-channels .edit-epg-menu',
    seed: seedFoldedToolbar,
    async open(page) {
      await openFoldedEdit(page);
      await hover(page.locator('#view-channels [data-epg-menu]'));
      await page.keyboard.press('Enter');
      await expect(page.locator('#view-channels .edit-epg-menu [data-epg-action]')).toBeVisible();
    },
  },
  {
    name: 'Live tidy-up review',
    scope: 'prompt.channel-tidy-review',
    root: '.suggestion-review',
    focusables: '[data-focusable]',
    columns: [['actions', '.suggestion-review-actions'], ['list', '.suggestion-review-list']],
    tags: [],
    cross: [],
    followScroll: true,
    async seed(page) {
      // Names the rules clean, so the list scrolls.
      const playlist = channelPlaylist(40, { name: (i) => `Ch ${i} HD` });
      await page.route('**/get.php*', (r) => r.fulfill({
        status: 200, contentType: 'application/x-mpegurl', body: playlist,
      }));
    },
    async open(page) {
      await openEdit(page);
      await hover(page.locator('#view-channels [data-tidy-action]'));
      await page.keyboard.press('Enter');
      await page.mouse.move(1, 1);
      await expect(page.locator('.suggestion-review .focused')).toHaveCount(1);
    },
  },
  {
    ...LIVE,
    name: 'Live renaming a channel',
    scope: 'live.channels:rename',
    // The field keeps every key: its row is all there is to reach.
    root: '#view-channels .channel-main',
    focusables: '[data-list-position="0"]',
    columns: [],
    cross: [],
    async open(page) {
      await grabFirst(page);
      await pressCode(page, BLUE);
      await expect(row(page, 0).locator('.edit-text-input')).toBeFocused();
    },
  },
  {
    ...PICKER,
    name: 'Live new group',
    scope: 'live.channels:new-group',
    focusables: '.edit-text-input',
    async open(page) {
      await openGroupPicker(page);
      await hover(page.locator('#view-channels .group-picker-option[data-group-choice="new"]'));
      await page.keyboard.press('Enter');
      await expect(page.locator('#view-channels .group-picker .edit-text-input')).toBeFocused();
    },
  },
  {
    ...PICKER,
    name: 'Live group picker',
    scope: 'live.channels:group-picker',
    open: openGroupPicker,
  },
  {
    ...PICKER,
    name: 'Live guide channel picker',
    scope: 'live.channels:guide-picker',
    root: '#view-channels .epg-mapping-picker',
    focusables: '.epg-mapping-search-wrap, [data-focusable]',
    followScroll: true,
    async open(page) {
      await grabFirst(page);
      await hover(page.locator('#view-channels [data-epg-action]'));
      await page.keyboard.press('Enter');
      const picker = page.locator('#view-channels .epg-mapping-picker');
      await expect(picker.locator('.epg-mapping-search')).toBeFocused();
      await expect(picker.locator('.epg-mapping-search')).toHaveAttribute('data-search-pending', 'false');
      await expect(picker.locator('.epg-mapping-option').first()).toBeVisible();
    },
  },
  {
    ...PICKER,
    name: 'Live guide time offset',
    scope: 'live.channels:guide-offset',
    root: '#view-channels .epg-offset-picker',
    // A stepper: Left and Right change the offset, so its middle button is
    // its one key stop, and - and + are for the pointer.
    focusables: '[data-epg-offset-reset]',
    async open(page) {
      await grabFirst(page);
      await hover(page.locator('#view-channels [data-epg-offset-action]'));
      await page.keyboard.press('Enter');
      await expect(page.locator('#view-channels .epg-offset-picker .epg-offset-current')).toBeVisible();
    },
  },
];
