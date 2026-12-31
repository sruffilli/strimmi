import { type Page } from '../helpers';
import { channelPlaylist } from '../fixtures/live';
import { hover } from '../navigation-helpers';
import {
  TAB_BAR, clickAt, openSettings, pressRemote, waitShown,
  type Surface,
} from './shared';

async function enterChannelEditor(page: Page): Promise<void> {
  if (!await openSettings(page, 'sources') || !await clickAt(page, '#edit-channel-list')) return;
  await waitShown(page, '#view-channels .channel-view.editing');
}

const VIEW = '#view-channels .channel-view';
const EDITING = `${VIEW}.editing`;
const ROW0 = '#view-channels .channel-main [data-list-position="0"]';
const GROUP_PICKER = `${VIEW} > .group-picker:not(.epg-mapping-picker):not(.epg-offset-picker)`;
const GROUP_LIST = `${GROUP_PICKER} > .group-picker-list`;
// Whatever the walk left open over the list: a picker or a text field.
const EPG_MENU = `${VIEW} .edit-epg-menu`;
const LEFT_OPEN = `${VIEW} > .group-picker, ${VIEW} .edit-text-input, ${EPG_MENU}`;
const DONE_EDITING = '[data-edit-action="yellow"]';
const TIDY = '#view-channels [data-tidy-action]';
const TIDY_REVIEW = '.suggestion-review:not(.hidden)';

// Tidy up from edit mode opens its review.
async function enterTidy(page: Page): Promise<void> {
  if (!await page.locator(EDITING).isVisible()) await enterChannelEditor(page);
  if (await clickAt(page, TIDY)) await waitShown(page, TIDY_REVIEW);
}

async function shown(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).first().isVisible().catch(() => false);
}

// Editor opened, scrolled back to its first row, so the enters below find it.
async function openEditor(page: Page): Promise<boolean> {
  if (!await shown(page, EDITING)) await enterChannelEditor(page);
  if (!await waitShown(page, '#view-channels .channel-main')) return false;
  await page.locator('#view-channels .channel-main').evaluate((el) => { el.scrollTop = 0; }).catch(() => undefined);
  return waitShown(page, ROW0);
}

// Back out of what the walk left open, one layer a press.
async function closeLeftOpen(page: Page, keep?: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    if (keep && await shown(page, keep)) return;
    if (!await shown(page, LEFT_OPEN)) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  }
}

// Edit mode with the first channel grabbed, as every edit overlay needs.
async function grabFirst(page: Page): Promise<boolean> {
  if (!await openEditor(page)) return false;
  await closeLeftOpen(page);
  const grabbed = `${ROW0}.grabbed`;
  if (await shown(page, grabbed)) return true;
  await hover(page.locator(ROW0).first());
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Enter');
    if (await waitShown(page, grabbed, 1500)) return true;
  }
  return false;
}

// Hovers an edit action and presses OK on it.
async function activate(page: Page, selector: string, opened: string): Promise<void> {
  const el = page.locator(selector).first();
  if (!await el.isVisible().catch(() => false)) return;
  await hover(el);
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Enter');
    if (await waitShown(page, opened, 1500)) return;
  }
}

async function enterRename(page: Page): Promise<void> {
  if (!await grabFirst(page)) return;
  if (!await clickAt(page, '#view-channels [data-edit-action="blue"]', 2000)) await pressRemote(page, 'Blue');
  await waitShown(page, `${EDITING} .channel-main .edit-text-input`);
}

async function enterGroupPicker(page: Page): Promise<boolean> {
  if (!await openEditor(page)) return false;
  await closeLeftOpen(page, GROUP_LIST);
  if (await shown(page, GROUP_LIST)) return true;
  if (!await grabFirst(page)) return false;
  if (!await clickAt(page, '#view-channels [data-edit-action="red"]', 2000)) await pressRemote(page, 'Red');
  return waitShown(page, GROUP_LIST);
}

async function enterNewGroup(page: Page): Promise<void> {
  if (!await enterGroupPicker(page)) return;
  await activate(page, `${GROUP_LIST} [data-group-choice="new"]`, `${GROUP_PICKER} .edit-text-input`);
}

async function enterGuidePicker(page: Page): Promise<void> {
  if (!await grabFirst(page)) return;
  await activate(page, '#view-channels [data-epg-action]', '#view-channels .epg-mapping-picker');
}

async function enterGuideOffset(page: Page): Promise<void> {
  if (!await grabFirst(page)) return;
  await activate(page, '#view-channels [data-epg-offset-action]', '#view-channels .epg-offset-picker');
}

// The edit toolbar folds its EPG actions into a menu where its labels
// overflow, as Russian does at text size 150.
async function seedFoldedToolbar(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('iptv_locale', JSON.stringify('ru'));
    localStorage.setItem('iptv_text_size', JSON.stringify('150'));
  });
}

async function enterEpgMenu(page: Page): Promise<void> {
  if (await shown(page, EPG_MENU)) return;
  if (!await openEditor(page)) return;
  await closeLeftOpen(page);
  await activate(page, '#view-channels [data-epg-menu]', EPG_MENU);
}

const EDIT_OVERLAY: Pick<Surface, 'from' | 'needs' | 'avoid'> = {
  from: TAB_BAR,
  needs: [],
  // Done leaves edit mode, and every overlay with it.
  avoid: [DONE_EDITING],
};

export const liveFuzzSurfaces: Record<string, Surface> = {
  'channel-editor': {
    scope: 'live.channels:edit',
    shows: '#view-channels .channel-view.editing',
    from: TAB_BAR, needs: [], enter: enterChannelEditor,
    avoid: [TIDY],
    keys: ['Red', 'Green', 'Blue', 'Yellow'],
  },
  'live-tidy-review': {
    scope: 'prompt.channel-tidy-review',
    shows: TIDY_REVIEW,
    from: `${EDITING}, ${TAB_BAR}`,
    needs: [],
    // Names the rules clean, so the list scrolls and single decisions leave
    // suggestions to reopen.
    seed: async (page) => {
      const playlist = channelPlaylist(40, { name: (i) => `Ch ${i} HD` });
      await page.route('**/get.php*', (r) => r.fulfill({
        status: 200, contentType: 'application/x-mpegurl', body: playlist,
      }));
    },
    enter: enterTidy,
    avoid: ['[data-review-all]'],
  },
  'live-rename': {
    ...EDIT_OVERLAY,
    scope: 'live.channels:rename',
    shows: `${EDITING} .sidebar .edit-text-input, ${EDITING} .channel-main .edit-text-input`,
    enter: enterRename,
    text: { kind: 'fill', values: ['Ch A', 'Renamed 1', 'Ch 1', ''] },
  },
  'live-new-group': {
    ...EDIT_OVERLAY,
    scope: 'live.channels:new-group',
    shows: `${GROUP_PICKER} .edit-text-input`,
    enter: enterNewGroup,
    text: { kind: 'fill', values: ['Group A', 'Group 1', 'New 2', ''] },
  },
  'live-group-picker': {
    ...EDIT_OVERLAY,
    scope: 'live.channels:group-picker',
    shows: GROUP_LIST,
    enter: async (page) => { await enterGroupPicker(page); },
  },
  'live-guide-picker': {
    ...EDIT_OVERLAY,
    scope: 'live.channels:guide-picker',
    shows: '#view-channels .epg-mapping-picker',
    enter: enterGuidePicker,
    text: { kind: 'fill', values: ['Ch 1', 'ch', 'zz', ''] },
  },
  'live-guide-offset': {
    ...EDIT_OVERLAY,
    scope: 'live.channels:guide-offset',
    shows: '#view-channels .epg-offset-picker',
    enter: enterGuideOffset,
  },
  'live-epg-menu': {
    ...EDIT_OVERLAY,
    scope: 'live.channels:epg-menu',
    shows: EPG_MENU,
    seed: seedFoldedToolbar,
    enter: enterEpgMenu,
  },
};
