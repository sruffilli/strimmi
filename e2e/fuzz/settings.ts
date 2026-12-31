import type { Page } from '../helpers';
import { CONFIRM, clickAt, openSettings, TAB_BAR, waitShown, type Surface } from './shared';
import { enterReminders } from './reminders';

// A settings dropdown other than the language, by the category it sits in.
const SETTINGS_DROPDOWNS: Record<string, string> = {
  appearance: '#text-size',
};

async function enterSettings(page: Page, category: string | undefined): Promise<void> {
  await openSettings(page, category ?? 'general');
}

async function enterConfirm(page: Page, from: string | undefined): Promise<void> {
  if (from === 'reminders') {
    await enterReminders(page, 'settings');
    if (!await clickAt(page, '.reminder-manager-clear')) return;
  } else if (!await openSettings(page, 'system') || !await clickAt(page, '#clear-recently-watched')) {
    return;
  }
  await waitShown(page, '.confirmation-prompt:not(.hidden)');
}

async function enterSettingsMenu(page: Page, category: string | undefined): Promise<void> {
  const target = category ?? 'appearance';
  const shown = await page.locator('#view-settings').isVisible();
  if (!(shown ? await clickAt(page, `[data-settings-target="${target}"]`) : await openSettings(page, target))) return;
  const dropdown = SETTINGS_DROPDOWNS[target];
  if (await clickAt(page, `${dropdown} .dropdown-trigger`)) await waitShown(page, `${dropdown}.open .dropdown-menu`);
}

export const settingsFuzzSurfaces: Record<string, Surface> = {
  'settings': {
    scope: 'view.settings:pane',
    shows: '#view-settings',
    from: TAB_BAR, needs: [], enter: enterSettings,
    variants: ['general', 'sources', 'guide', 'appearance', 'playback', 'system'],
    avoid: [],
  },
  'settings-menu': {
    scope: 'view.settings:menu',
    shows: '#view-settings .dropdown.open .dropdown-menu',
    from: `#view-settings, ${TAB_BAR}`,
    needs: [], enter: enterSettingsMenu, variants: Object.keys(SETTINGS_DROPDOWNS), avoid: [],
  },
  'confirm': {
    scope: { settings: 'prompt.settings', reminders: 'prompt.reminder_manager' },
    shows: '.confirmation-prompt:not(.hidden)',
    from: TAB_BAR, needs: ['reminders'], enter: enterConfirm, variants: ['settings', 'reminders'], avoid: [CONFIRM],
  },
};
