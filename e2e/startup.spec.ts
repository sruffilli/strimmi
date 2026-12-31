import {
  liveLoaded,
  test,
  expect,
  routePlaylist,
  seedPlaylist,
  PLAYLIST_URL,
  SAMPLE_M3U,
  type Page,
  startClock,
  runTimers,
  ageCachedPlaylist,
} from './helpers';

interface StartupProbe {
  starts: number;
  subscriptions: number;
  devModeQueries: number;
  activities: Array<{ name: string; method: string; replace: boolean }>;
}

async function installStartupHarness(
  page: Page,
  options: { devMode?: boolean } = {},
): Promise<void> {
  await page.addInitScript(({ devMode }) => {
    type LunaParameters = {
      activity?: { name?: string; callback?: { method?: string } };
      replace?: boolean;
    };
    const probe: StartupProbe = {
      starts: 0,
      subscriptions: 0,
      devModeQueries: 0,
      activities: [],
    };
    const win = window as unknown as {
      __startupProbe__?: StartupProbe;
      PalmServiceBridge?: unknown;
    };
    win.__startupProbe__ = probe;
    class FakePalmServiceBridge {
      onservicecallback: ((message: string) => void) | null = null;
      private cancelled = false;

      private respond(response: unknown): void {
        setTimeout(() => {
          if (!this.cancelled) this.onservicecallback?.(JSON.stringify(response));
        }, 0);
      }

      call(uri: string, payload: string): void {
        const method = uri.slice(uri.lastIndexOf('/') + 1);
        const parameters = JSON.parse(payload) as LunaParameters;
        if (method === 'start') {
          probe.starts++;
          this.respond({ running: true, port: 16888 });
        } else if (method === 'serviceEvents') {
          probe.subscriptions++;
          this.respond({ subscribed: true });
        } else if (method === 'getDevMode') {
          probe.devModeQueries++;
          this.respond({ devmode: devMode });
        } else if (method === 'create') {
          const activity = parameters.activity;
          probe.activities.push({
            name: activity?.name ?? '',
            method: activity?.callback?.method ?? '',
            replace: parameters.replace === true,
          });
          this.respond({ returnValue: true });
        } else if (method !== 'stop') {
          this.respond({ returnValue: false, errorText: `unmocked method: ${method}` });
        }
      }

      cancel(): void {
        this.cancelled = true;
      }
    }
    win.PalmServiceBridge = FakePalmServiceBridge;
  }, {
    devMode: options.devMode ?? false,
  });
}

async function startupProbe(page: Page): Promise<StartupProbe> {
  return page.evaluate(() =>
    (window as unknown as { __startupProbe__: StartupProbe }).__startupProbe__);
}

test('boot renders the Guide and queries dev mode without starting the setup service', async ({ page }) => {
  await routePlaylist(page);
  await seedPlaylist(page);
  await installStartupHarness(page);
  await startClock(page);

  await page.goto('/');
  await liveLoaded(page);
  await expect(page.locator('.tl-row')).toHaveCount(2);
  await expect.poll(async () => (await startupProbe(page)).devModeQueries).toBe(1);
  // Give any accidental deferred service start time to fire.
  await runTimers(page, 250);
  expect(await startupProbe(page)).toMatchObject({
    starts: 0,
    subscriptions: 0,
    devModeQueries: 1,
  });
});

test('dev-mode query replaces the reminder fallback activity', async ({ page }) => {
  await routePlaylist(page);
  await seedPlaylist(page);
  await startClock(page);
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('iptv_reminders', JSON.stringify([{
      channelKey: '8a9c7c8b',
      channelName: 'Alpha',
      title: 'Bravo',
      startMs: now + 60000,
      stopMs: now + 120000,
    }]));
  });
  await installStartupHarness(page, { devMode: true });

  await page.goto('/');
  await expect.poll(async () => (await startupProbe(page)).activities.length).toBe(2);
  const [fallback, devAlert] = (await startupProbe(page)).activities;
  expect(fallback.method).toBe('luna://com.webos.notification/createToast');
  expect(devAlert.name).toBe(fallback.name);
  expect(fallback.replace).toBe(true);
  expect(devAlert.replace).toBe(true);
  expect(devAlert.method).toBe('luna://com.1010010.iptv.service/fireReminderAlert');
  expect((await startupProbe(page)).starts).toBe(0);
});

test('an expired playlist cache boots at once and refreshes in the background', async ({ page }) => {
  const freshM3U = SAMPLE_M3U.replace('Channel Two', 'Channel Three');
  let playlistRequests = 0;
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
  // Seed once: re-seeding on reload would assign a new source id and change
  // the cache's source signature, turning the reload into a cache miss.
  await page.addInitScript((url) => {
    if (!localStorage.getItem('iptv_playlists')) {
      localStorage.setItem('iptv_playlists', JSON.stringify([{ id: 'p1', name: 'Test', url }]));
    }
  }, PLAYLIST_URL);
  await page.route('**/playlist.m3u', async (route) => {
    playlistRequests++;
    if (playlistRequests > 1) await refreshGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/x-mpegurl',
      body: playlistRequests === 1 ? SAMPLE_M3U : freshM3U,
    });
  });

  try {
    await page.goto('/');
    const names = page.locator('.channel-main .channel-name');
    await expect(names).toHaveText(['Channel One', 'Channel Two']);

    await ageCachedPlaylist(page);

    await page.reload();
    await expect(names).toHaveText(['Channel One', 'Channel Two']);
    await expect.poll(() => playlistRequests).toBe(2);

    releaseRefresh();
    await expect(names).toHaveText(['Channel One', 'Channel Three']);
  } finally {
    releaseRefresh();
  }
});

test('a reload asked for during a background refresh shows its progress at once', async ({ page }) => {
  let playlistRequests = 0;
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
  await page.addInitScript((url) => {
    if (!localStorage.getItem('iptv_playlists')) {
      localStorage.setItem('iptv_playlists', JSON.stringify([{ id: 'p1', name: 'Test', url }]));
    }
  }, PLAYLIST_URL);
  await page.route('**/playlist.m3u', async (route) => {
    playlistRequests++;
    if (playlistRequests === 2) await refreshGate;
    await route.fulfill({ status: 200, contentType: 'application/x-mpegurl', body: SAMPLE_M3U });
  });

  try {
    await page.goto('/');
    const names = page.locator('.channel-main .channel-name');
    await expect(names).toHaveText(['Channel One', 'Channel Two']);
    await ageCachedPlaylist(page);
    await page.reload();
    await expect(names).toHaveText(['Channel One', 'Channel Two']);
    await expect.poll(() => playlistRequests).toBe(2);
    await expect(page.locator('.tab-bar-progress.active')).toHaveCount(0);

    await page.locator('.tab-bar-item[data-section="settings"]').click();
    await page.locator('#refresh-data').click();
    await expect(page.locator('.tab-bar-progress.active')).toHaveCount(1);
  } finally {
    releaseRefresh();
  }
});
