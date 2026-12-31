import {
  liveLoaded,
  test,
  expect,
  routePlaylist,
  seedPlaylist,
  type Page,
} from './helpers';

// Tidy up in the Live list's edit mode: built-in and AI suggestions to clean
// names, hide duplicate streams, and move channels out of the catch-all
// group, each applied or dismissed in the suggestion review.

const YELLOW = 405;

const TIDY_M3U = [
  '#EXTM3U',
  '#EXTINF:-1 group-title="News",Alpha News FHD',
  'http://streams.example.com/1.m3u8',
  '#EXTINF:-1 group-title="News",Alpha News SD',
  'http://streams.example.com/2.m3u8',
  '#EXTINF:-1,Bravo Sports',
  'http://streams.example.com/3.m3u8',
  '#EXTINF:-1 group-title="Sports",Delta Sports',
  'http://streams.example.com/4.m3u8',
  '#EXTINF:-1,Charlie',
  'http://streams.example.com/5.m3u8',
  '#EXTINF:-1 group-title="News",Golf ~VIP',
  'http://streams.example.com/6.m3u8',
].join('\n');

function key(page: Page, keyCode: number): Promise<void> {
  return page.evaluate(
    (k) => { document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: k, bubbles: true })); },
    keyCode,
  );
}

async function openChannelEditor(page: Page): Promise<void> {
  await page.locator('.tab-bar-item[data-section="settings"]').click();
  await page.locator('#edit-channel-list').click();
  await expect(page.locator('#view-channels .channel-view.editing')).toBeVisible();
  await expect(page.locator('.channel-main .channel-name').first()).toBeVisible();
}

async function boot(page: Page): Promise<void> {
  await routePlaylist(page, TIDY_M3U);
  await seedPlaylist(page);
  await page.goto('/');
  await liveLoaded(page);
  await openChannelEditor(page);
  await page.mouse.move(1, 1);
}

async function tidyUp(page: Page): Promise<void> {
  await page.locator('.edit-hints [data-tidy-action]').click();
}

function detail(page: Page, name: string) {
  return row(page, name).locator('.suggestion-review-detail');
}

function row(page: Page, name: string) {
  const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  return page.locator('.suggestion-review-row')
    .filter({ has: page.locator('.suggestion-review-name', { hasText: exact }) });
}

test('built-in suggestions rename, hide a duplicate, and regroup, and stay after a reload', async ({ page }) => {
  await boot(page);
  await tidyUp(page);

  const review = page.locator('.suggestion-review');
  await expect(review.locator('.suggestion-review-row')).toHaveCount(3);
  await expect(detail(page, 'Alpha News FHD')).toHaveText('Rename to “Alpha News”');
  await expect(detail(page, 'Alpha News SD')).toHaveText('Duplicate of “Alpha News FHD”');
  await expect(detail(page, 'Bravo Sports')).toHaveText('Move to “Sports”');
  await expect(review.locator('.suggestion-review-row em')).toHaveCount(0);
  await expect(review.locator('.suggestion-review-caption', { hasText: 'Built-in suggestions' })).toBeVisible();
  // No AI is set up, so the review offers none.
  await expect(review.locator('[data-review-action]')).toHaveCount(0);

  await review.locator('[data-review-all]').click();
  await expect(review.locator('.suggestion-review-row.is-accepted')).toHaveCount(3);
  await review.locator('[data-review-done]').click();
  await expect(review).toBeHidden();
  await expect(page.locator('.edit-hints [data-tidy-action]')).toHaveClass(/focused/);

  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.reload();
  await liveLoaded(page);
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Alpha News', 'Bravo Sports', 'Delta Sports', 'Charlie', 'Golf ~VIP']);
  await page.locator('[data-epg-pill="source:Sports"]').click();
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Bravo Sports', 'Delta Sports']);
});

test('the detail line reads at 20px, scaled with the text size, under the title', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('iptv_text_size', JSON.stringify('150')); });
  await boot(page);
  await tidyUp(page);
  const line = detail(page, 'Alpha News FHD');
  await expect(line).toBeVisible();
  const box = await row(page, 'Alpha News FHD').evaluate((el) => {
    const name = el.querySelector('.suggestion-review-name')!.getBoundingClientRect();
    const text = el.querySelector('.suggestion-review-detail')!;
    const rect = text.getBoundingClientRect();
    return { size: getComputedStyle(text).fontSize, below: rect.top >= name.bottom - 1, inside: rect.bottom <= el.getBoundingClientRect().bottom };
  });
  expect(box).toEqual({ size: '30px', below: true, inside: true });
});

test('undo restores a change, and a dismissed suggestion stays dismissed', async ({ page }) => {
  await boot(page);
  await tidyUp(page);

  await row(page, 'Alpha News FHD').locator('[data-key^="a|"]').click();
  await expect(page.locator('.channel-main .channel-name', { hasText: /^Alpha News$/ })).toHaveCount(1);
  await row(page, 'Alpha News FHD').locator('[data-key^="u|"]').click();
  await expect(page.locator('.channel-main .channel-name', { hasText: 'Alpha News FHD' })).toHaveCount(1);

  await row(page, 'Bravo Sports').locator('[data-key^="r|"]').click();
  await page.locator('.suggestion-review [data-review-done]').click();
  await page.locator('.edit-hints [data-tidy-action]').click();
  await expect(page.locator('.suggestion-review-row')).toHaveCount(2);
  await expect(row(page, 'Bravo Sports')).toHaveCount(0);
});

test('a genre moves channels to the group already named for it, in any UI language', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('iptv_locale', JSON.stringify('zh-CN')); });
  await boot(page);
  await tidyUp(page);

  // The playlist's "Sports" group, not a new group named in the UI's language.
  await expect(detail(page, 'Bravo Sports')).toHaveText('移动到“Sports”');
  await row(page, 'Bravo Sports').locator('[data-key^="a|"]').click();
  await page.locator('.suggestion-review [data-review-done]').click();
  await expect(page.locator('.suggestion-review')).toBeHidden();
  await expect(page.locator('[data-group="source:体育"]')).toHaveCount(0);
  await key(page, YELLOW);
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.locator('#cancel-settings').click();
  await liveLoaded(page);
  await expect(page.locator('[data-epg-pill="source:体育"]')).toHaveCount(0);
  await page.locator('[data-epg-pill="source:Sports"]').click();
  await expect(page.locator('#view-epg .tl-name:visible'))
    .toHaveText(['Bravo Sports', 'Delta Sports']);
});
