// @vitest-environment node

import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { buildPhonePage, loadMessages } from '../../../scripts/build-phone-page.mjs';

const PAGE_HTML = buildPhonePage();

// Advance past the 5s periodic refreshSetupState() timer without changing
// language (which intentionally rebuilds static labels and EPG rows).
async function triggerPeriodicRefresh(): Promise<void> {
  await vi.advanceTimersByTimeAsync(5000);
  await vi.advanceTimersByTimeAsync(0);
}

function response(data: unknown, status = 200): {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
} {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

describe('phone page setup', () => {
  it('omits decluttered tabs, remote, search, Xtream, subtitle, AI, and upload UI', () => {
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host:1234/',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
      },
    });
    const doc = dom.window.document;

    expect(doc.querySelector('#app-tabs')).toBeNull();
    expect(doc.querySelector('#remote-card')).toBeNull();
    expect(doc.querySelector('#search-card')).toBeNull();
    expect(doc.querySelector('[data-action="xtream"]')).toBeNull();
    expect(doc.querySelector('[data-action="online-subtitles"]')).toBeNull();
    expect(doc.querySelector('[data-action="ai"]')).toBeNull();
    expect(doc.querySelector('#drop')).toBeNull();
    expect(doc.querySelector('#file')).toBeNull();
    expect(doc.querySelector('#list')).toBeNull();
    expect(doc.querySelector('#pair-card')).not.toBeNull();
    expect(doc.querySelector('#setup-card')).not.toBeNull();
    expect(doc.querySelector('#phone-toast')).not.toBeNull();
    expect(doc.querySelector('[data-action="playlist"]')).not.toBeNull();
    expect(doc.querySelector('[data-action="manual-epg-sources"]')).not.toBeNull();
    expect(PAGE_HTML).not.toContain('id="app-tabs"');
    expect(PAGE_HTML).not.toContain('id="remote-card"');
    expect(PAGE_HTML).not.toContain('id="search-card"');
    expect(PAGE_HTML).not.toContain('// bundled-service/src/phone-page/remote.ts');
    expect(PAGE_HTML).not.toContain('.dpad');
    dom.window.close();
  });

  it('switches language from the globe menu and saves it in a cookie', () => {
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host:1234/',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
      },
    });

    const trigger = dom.window.document.querySelector<HTMLButtonElement>('#language-trigger')!;
    trigger.click();
    const option = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-locale="zh-CN"]',
    )!;
    option.click();

    const zh = (loadMessages() as Record<string, Record<string, string>>)['zh-CN'];
    expect(dom.window.document.documentElement.lang).toBe('zh-CN');
    expect(dom.window.document.querySelector('.pair-title')!.textContent).toBe('连接电视');
    expect(dom.window.document.querySelector('.subtitle')!.textContent).toBe(zh.subtitle);
    expect(dom.window.document.querySelector('#language-current')!.textContent).toBe('ZH');
    expect(dom.window.document.querySelector('[data-message="programGuideSources"]')!.textContent)
      .toBe('手动 XMLTV 源');
    expect(dom.window.document.cookie).toContain('iptv_setup_locale=zh-CN');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(dom.window.document.activeElement).toBe(trigger);
    dom.window.close();
  });

  it('relabels the sources list at once when the language changes', async () => {
    let stateReads = 0;
    const fetchMock = vi.fn((url: string) => {
      if (url.indexOf('/setup-state?token=abc123') === 0) {
        stateReads += 1;
        // The TV is busy after the first read; the page relabels without it.
        if (stateReads > 1) return new Promise(() => {});
        return Promise.resolve(response({
          playlists: [], xtreamAccounts: [], uploadedPlaylists: [], manualEpgSources: [],
        }));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const doc = dom.window.document;
    const messages = loadMessages() as Record<string, Record<string, string>>;
    expect(doc.querySelector('.configured-empty')!.textContent).toBe(messages.en.noConfiguredSources);

    doc.querySelector<HTMLButtonElement>('#language-trigger')!.click();
    doc.querySelector<HTMLButtonElement>('[data-locale="zh-CN"]')!.click();
    expect(doc.querySelector('.configured-empty')!.textContent).toBe(messages['zh-CN'].noConfiguredSources);
    expect(fetchMock.mock.calls.some(call => String(call[0]).indexOf('/uploads') === 0)).toBe(false);
    dom.window.close();
  });

  it('keeps unsaved playlist input when the language changes before the TV answers again', async () => {
    let stateReads = 0;
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url.indexOf('/setup-state?token=abc123') === 0) {
        stateReads += 1;
        // After the initial read the TV is busy and doesn't answer.
        if (stateReads > 1) return Promise.resolve(response({ error: 'busy' }, 503));
        return Promise.resolve(response({
          playlists: [], xtreamAccounts: [], uploadedPlaylists: [], manualEpgSources: [],
        }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') return Promise.resolve(response({ id: 7 }, 201));
      if (url === '/setup-actions/7?token=abc123') return Promise.resolve(response({ id: 7, pending: false }));
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
        window.HTMLFormElement.prototype.reportValidity = () => true;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const doc = dom.window.document;
    const form = doc.querySelector<HTMLFormElement>('.config-fields[data-action="playlist"]')!;
    const urlInput = form.querySelector<HTMLInputElement>('[name="url"]')!;
    urlInput.value = 'http://new.test/list.m3u';

    doc.querySelector<HTMLButtonElement>('#language-trigger')!.click();
    doc.querySelector<HTMLButtonElement>('[data-locale="zh-CN"]')!.click();
    expect(urlInput.value).toBe('http://new.test/list.m3u');
    dom.window.close();
  });

  it('relabels save status and toast feedback when the language changes', async () => {
    const fetchMock = vi.fn((url: string, options?: { method?: string }) => {
      if (url.indexOf('/setup-state?token=abc123') === 0) {
        return Promise.resolve(response({ playlists: [], xtreamAccounts: [], uploadedPlaylists: [], manualEpgSources: [] }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') return Promise.resolve(response({ id: 3 }, 201));
      if (url === '/setup-actions/3?token=abc123') return Promise.resolve(response({ id: 3, pending: false }));
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
        window.HTMLFormElement.prototype.reportValidity = () => true;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const doc = dom.window.document;
    const form = doc.querySelector<HTMLFormElement>('.config-fields[data-action="playlist"]')!;
    form.querySelector<HTMLInputElement>('[name="url"]')!.value = 'http://host/list.m3u';
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    const messages = loadMessages() as Record<string, Record<string, string>>;
    const status = form.querySelector('.config-status')!;
    const toast = doc.querySelector<HTMLElement>('#phone-toast')!;
    expect(status.textContent).toBe(messages.en.savedToTv);
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toBe(messages.en.savedToTv);

    doc.querySelector<HTMLButtonElement>('#language-trigger')!.click();
    doc.querySelector<HTMLButtonElement>('[data-locale="zh-CN"]')!.click();
    expect(status.textContent).toBe(messages['zh-CN'].savedToTv);
    expect(toast.textContent).toBe(messages['zh-CN'].savedToTv);
    dom.window.close();
  });

  it('defines every English message in every locale', () => {
    const messages = loadMessages() as Record<string, Record<string, string | Record<string, string>>>;
    const englishKeys = Object.keys(messages.en).sort();
    for (const [locale, text] of Object.entries(messages)) {
      expect(Object.keys(text).sort(), locale).toEqual(englishKeys);
      const rules = new Intl.PluralRules(locale);
      const forms = text.channelCount as Record<string, string>;
      // A lone `other` form is deliberate for languages whose nouns don't inflect after numbers.
      if (Object.keys(forms).length === 1) {
        expect(forms.other, locale).toContain('{count}');
        continue;
      }
      for (let n = 0; n <= 200; n += 1) {
        const category = rules.select(n);
        expect(forms[category], `${locale}:${n}:${category}`).toContain('{count}');
      }
    }
  });

  it('connects automatically after the fourth pairing digit and opens setup directly', async () => {
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url === '/pair' && options?.method === 'POST') {
        return Promise.resolve(response({ token: 'paired-token' }));
      }
      if (url === '/setup-state?token=paired-token') {
        return Promise.resolve(response({
          playlists: [],
          xtreamAccounts: [],
          manualEpgSources: [],
        }));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
        window.HTMLFormElement.prototype.reportValidity = () => true;
      },
    });

    const code = dom.window.document.querySelector<HTMLInputElement>('#pair-code')!;
    code.value = '1234';
    code.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    expect(Array.from(dom.window.document.querySelectorAll('.pair-slot'))
      .map(slot => slot.textContent)).toEqual(['1', '2', '3', '4']);
    await new Promise(resolve => setTimeout(resolve, 0));

    const request = fetchMock.mock.calls.find(call => call[0] === '/pair');
    expect(JSON.parse(String(request![1]?.body))).toEqual({ code: '1234' });
    expect(dom.window.document.querySelector<HTMLElement>('#pair-card')!.hidden).toBe(true);
    expect(dom.window.document.querySelector<HTMLElement>('#setup-card')!.hidden).toBe(false);
    expect(dom.window.document.querySelector('[data-message="programGuideSources"]')!.textContent)
      .toBe('Manual XMLTV sources');
    expect(dom.window.document.querySelector('.epg-source-empty')?.textContent)
      .toBe('No EPG sources added yet');
    expect(fetchMock.mock.calls.some(call => String(call[0]).indexOf('/uploads') === 0)).toBe(false);
    dom.window.close();
  });

  it('submits a playlist with the QR token and waits for TV acknowledgement', async () => {
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url === '/setup-state?token=abc123') {
        return Promise.resolve(response({
          playlists: [],
          xtreamAccounts: [],
          manualEpgSources: [],
        }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') {
        return Promise.resolve(response({ id: 7, type: 'playlist' }, 201));
      }
      if (url === '/setup-actions/7?token=abc123') {
        return Promise.resolve(response({ id: 7, pending: false }));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const errors: Error[] = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', error => errors.push(error));
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      virtualConsole,
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
        window.HTMLFormElement.prototype.reportValidity = () => true;
      },
    });

    const form = dom.window.document.querySelector<HTMLFormElement>(
      '.config-fields[data-action="playlist"]',
    )!;
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = 'Alpha';
    form.querySelector<HTMLInputElement>('[name="url"]')!.value = 'http://host/a.m3u';
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    const post = fetchMock.mock.calls.find(call => call[0] === '/setup-actions?token=abc123');
    expect(post).toBeDefined();
    expect(JSON.parse(String(post![1]?.body))).toEqual({
      type: 'playlist',
      name: 'Alpha',
      url: 'http://host/a.m3u',
    });
    expect(form.querySelector('.config-status')!.textContent).toBe('Saved on TV');
    expect(dom.window.document.querySelector<HTMLElement>('#phone-toast')!.textContent).toBe('Saved on TV');
    expect(form.querySelector<HTMLInputElement>('[name="url"]')!.value).toBe('');
    expect(errors).toEqual([]);
    dom.window.close();
  });

  it('renders M3U playlist sources only and removes a playlist by id', async () => {
    let removed = false;
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url === '/setup-state?token=abc123') {
        return Promise.resolve(response({
          playlists: removed ? [] : [{ id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' }],
          xtreamAccounts: [{ id: 'x1', name: 'host', serverUrl: 'http://host', username: 'u1' }],
          uploadedPlaylists: [{ id: 'u1', uploadId: 'upload-1', enabled: true }],
          manualEpgSources: [{
            url: 'http://host/epg.xml',
            playlistIds: ['p1'],
          }],
        }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') {
        return Promise.resolve(response({ id: 9, type: 'remove-source' }, 201));
      }
      if (url === '/setup-actions/9?token=abc123') {
        removed = true;
        return Promise.resolve(response({ id: 9, pending: false }));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(dom.window.document.querySelectorAll('.configured-item')).toHaveLength(1);
    expect(dom.window.document.querySelector('#configured-list')!.textContent).toContain('Alpha');
    expect(dom.window.document.querySelector('#configured-list')!.textContent).not.toContain('host · u1');
    expect(dom.window.document.querySelectorAll('.epg-source-row')).toHaveLength(1);
    expect(Array.from(dom.window.document.querySelectorAll('.epg-scope-option'))
      .map(option => option.textContent)).toEqual(['All playlists', 'Alpha']);
    expect(Array.from(dom.window.document.querySelectorAll('.epg-scope-option.selected'))
      .map(option => option.textContent)).toEqual(['Alpha']);
    const buttons = dom.window.document.querySelectorAll<HTMLButtonElement>('.configured-remove');
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));

    const post = fetchMock.mock.calls.find(call =>
      call[0] === '/setup-actions?token=abc123' && call[1]?.method === 'POST');
    expect(JSON.parse(String(post![1]?.body))).toEqual({
      type: 'remove-source',
      sourceId: 'p1',
    });
    expect(dom.window.document.querySelector('#configured-list')!.textContent)
      .toContain('No sources configured yet');
    dom.window.close();
  });

  it('submits ordered EPG sources with playlist scopes', async () => {
    const posts: unknown[] = [];
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url === '/setup-state?token=abc123') {
        return Promise.resolve(response({
          playlists: [
            { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' },
            { id: 'p2', name: 'Bravo', url: 'http://host/b.m3u' },
          ],
          xtreamAccounts: [],
          manualEpgSources: [
            { url: 'http://host/a.xml', playlistIds: ['p1'] },
            { url: 'http://host/b.xml', playlistIds: [] },
          ],
        }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') {
        posts.push(JSON.parse(String(options.body)));
        return Promise.resolve(response({ id: 30, type: 'manual-epg-sources' }, 201));
      }
      if (url === '/setup-actions/30?token=abc123') {
        return Promise.resolve(response({ id: 30, pending: false }));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
        window.HTMLFormElement.prototype.reportValidity = () => true;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    const rows = dom.window.document.querySelectorAll<HTMLElement>('.epg-source-row');
    rows[0].querySelector<HTMLButtonElement>('.epg-source-control.down')!.click();
    const reordered = dom.window.document.querySelectorAll<HTMLElement>('.epg-source-row');
    expect(reordered[0].querySelector<HTMLInputElement>('.epg-url-input')!.value)
      .toBe('http://host/b.xml');
    const alpha = Array.from(reordered[0].querySelectorAll<HTMLButtonElement>(
      '.epg-scope-option',
    )).find(option => option.textContent === 'Alpha')!;
    alpha.click();

    dom.window.document.querySelector<HTMLFormElement>('#epg-form')!
      .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(posts).toEqual([{
      type: 'manual-epg-sources',
      sources: [
        { url: 'http://host/b.xml', playlistIds: ['p1'] },
        { url: 'http://host/a.xml', playlistIds: ['p1'] },
      ],
    }]);
    dom.window.close();
  });

  it('rejects duplicate EPG URLs before submitting', async () => {
    const posts: unknown[] = [];
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url === '/setup-state?token=abc123') {
        return Promise.resolve(response({
          playlists: [{ id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' }],
          xtreamAccounts: [],
          manualEpgSources: [
            { url: 'http://host/a.xml', playlistIds: ['p1'] },
            { url: 'http://host/b.xml', playlistIds: [] },
          ],
        }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') {
        posts.push(JSON.parse(String(options.body)));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
        window.HTMLFormElement.prototype.reportValidity = () => true;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    const inputs = dom.window.document.querySelectorAll<HTMLInputElement>('.epg-url-input');
    inputs[1].value = inputs[0].value;
    inputs[1].dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    dom.window.document.querySelector<HTMLFormElement>('#epg-form')!
      .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(posts).toEqual([]);
    expect(dom.window.document.querySelector('#epg-form .config-status')?.textContent)
      .toBe('Each EPG source must use a unique URL.');
    expect(dom.window.document.querySelector('#phone-toast')?.textContent)
      .toBe('Each EPG source must use a unique URL.');
    expect(dom.window.document.activeElement).toBe(inputs[1]);
    dom.window.close();
  });

  it('does not overwrite unsaved EPG scope changes during state refresh', async () => {
    vi.useFakeTimers();
    try {
      let stateRequests = 0;
      const fetchMock = vi.fn((url: string) => {
        if (url === '/setup-state?token=abc123') {
          stateRequests += 1;
          return Promise.resolve(response({
            playlists: [{ id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' }],
            xtreamAccounts: [],
            manualEpgSources: [{
              url: 'http://host/epg.xml',
              playlistIds: ['p1'],
            }],
          }));
        }
        return Promise.resolve(response({ error: 'unexpected request' }, 500));
      });
      const dom = new JSDOM(PAGE_HTML, {
        runScripts: 'dangerously',
        url: 'http://host/?token=abc123',
        beforeParse(window) {
          Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
          window.fetch = fetchMock as unknown as typeof window.fetch;
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      const alpha = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>(
        '.epg-scope-option',
      )).find(option => option.textContent === 'Alpha')!;
      alpha.click();
      expect(Array.from(dom.window.document.querySelectorAll('.epg-scope-option.selected'))
        .map(option => option.textContent)).toEqual(['All playlists']);
      const input = dom.window.document.querySelector<HTMLInputElement>('.epg-url-input')!;
      input.focus();

      await triggerPeriodicRefresh();

      expect(stateRequests).toBeGreaterThanOrEqual(2);
      expect(dom.window.document.querySelector('.epg-url-input')).toBe(input);
      expect(dom.window.document.activeElement).toBe(input);
      expect(Array.from(dom.window.document.querySelectorAll('.epg-scope-option.selected'))
        .map(option => option.textContent)).toEqual(['All playlists']);
      dom.window.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconciles dirty EPG scopes when playlists change', async () => {
    vi.useFakeTimers();
    try {
      let stateRequests = 0;
      const fetchMock = vi.fn((url: string) => {
        if (url === '/setup-state?token=abc123') {
          stateRequests += 1;
          return Promise.resolve(response({
            playlists: stateRequests === 1
              ? [
                { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' },
                { id: 'p2', name: 'Bravo', url: 'http://host/b.m3u' },
              ]
              : [
                { id: 'p2', name: 'Bravo', url: 'http://host/b.m3u' },
                { id: 'p3', name: 'Charlie', url: 'http://host/c.m3u' },
              ],
            xtreamAccounts: [],
            manualEpgSources: [{
              url: 'http://host/epg.xml',
              playlistIds: ['p1'],
            }],
          }));
        }
        return Promise.resolve(response({ error: 'unexpected request' }, 500));
      });
      const dom = new JSDOM(PAGE_HTML, {
        runScripts: 'dangerously',
        url: 'http://host/?token=abc123',
        beforeParse(window) {
          Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
          window.fetch = fetchMock as unknown as typeof window.fetch;
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      const input = dom.window.document.querySelector<HTMLInputElement>('.epg-url-input')!;
      input.value = 'http://host/unsaved.xml';
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      input.focus();

      await triggerPeriodicRefresh();

      expect(dom.window.document.querySelector('.epg-url-input')).toBe(input);
      expect(input.value).toBe('http://host/unsaved.xml');
      expect(dom.window.document.activeElement).toBe(input);
      expect(Array.from(dom.window.document.querySelectorAll('.epg-scope-option'))
        .map(option => option.textContent)).toEqual([
        'All playlists',
        'Bravo',
        'Charlie',
      ]);
      expect(Array.from(dom.window.document.querySelectorAll('.epg-scope-option.selected'))
        .map(option => option.textContent)).toEqual(['All playlists']);
      dom.window.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('toggles M3U playlist sources through setup actions', async () => {
    let nextId = 20;
    const posts: unknown[] = [];
    const fetchMock = vi.fn((url: string, options?: { method?: string; body?: string }) => {
      if (url === '/setup-state?token=abc123') {
        return Promise.resolve(response({
          playlists: [
            { id: 'p1', name: 'Alpha', url: 'http://host/a.m3u' },
            { id: 'p2', name: 'Bravo', url: 'http://host/b.m3u', enabled: false },
          ],
          xtreamAccounts: [{
            id: 'x1',
            name: 'host',
            serverUrl: 'http://host',
            username: 'u1',
            enabled: false,
          }],
          uploadedPlaylists: [{
            id: 'u1',
            uploadId: 'upload-1',
            enabled: false,
          }],
          manualEpgSources: [],
        }));
      }
      if (url === '/setup-actions?token=abc123' && options?.method === 'POST') {
        posts.push(JSON.parse(String(options.body)));
        return Promise.resolve(response({
          id: nextId++,
          type: 'set-source-enabled',
        }, 201));
      }
      if (url.indexOf('/setup-actions/') === 0) {
        return Promise.resolve(response({ pending: false }));
      }
      return Promise.resolve(response({ error: 'unexpected request' }, 500));
    });
    const dom = new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url: 'http://host/?token=abc123',
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.fetch = fetchMock as unknown as typeof window.fetch;
      },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));

    const switches = dom.window.document.querySelectorAll<HTMLButtonElement>('.source-switch');
    expect(switches).toHaveLength(2);
    expect(Array.from(switches).map(button => button.getAttribute('aria-pressed')))
      .toEqual(['true', 'false']);
    switches.forEach(button => button.click());
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(posts).toEqual([
      { type: 'set-source-enabled', sourceId: 'p1', enabled: false },
      { type: 'set-source-enabled', sourceId: 'p2', enabled: true },
    ]);
    dom.window.close();
  });
});

describe('phone page pairing memory', () => {
  const emptyState = { playlists: [], xtreamAccounts: [], manualEpgSources: [] };

  function open(url: string, fetchMock: (url: string) => Promise<unknown>, storedToken = ''): JSDOM {
    return new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url,
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        if (storedToken) window.localStorage.setItem('iptv_setup_token', storedToken);
        window.fetch = vi.fn(fetchMock) as unknown as typeof window.fetch;
      },
    });
  }

  it('keeps the QR token out of the address bar and remembers it', async () => {
    const dom = open('http://host/?token=abc123', (url) => {
      if (url === '/setup-state?token=abc123') return Promise.resolve(response(emptyState));
      return new Promise(() => {});
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(dom.window.location.href).toBe('http://host/');
    expect(dom.window.localStorage.getItem('iptv_setup_token')).toBe('abc123');
    expect(dom.window.document.querySelector<HTMLElement>('#pair-card')!.hidden).toBe(true);
    expect(dom.window.document.querySelector<HTMLElement>('#setup-card')!.hidden).toBe(false);
    dom.window.close();
  });

  it('opens paired from an earlier visit without a token in the address', async () => {
    const dom = open('http://host/', (url) => {
      if (url === '/setup-state?token=kept') return Promise.resolve(response(emptyState));
      return new Promise(() => {});
    }, 'kept');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(dom.window.document.querySelector<HTMLElement>('#pair-card')!.hidden).toBe(true);
    expect(dom.window.document.querySelector<HTMLElement>('#setup-card')!.hidden).toBe(false);
    dom.window.close();
  });

  it('asks for the pairing code again once the TV rejects a remembered token', async () => {
    const dom = open('http://host/', (url) => {
      if (url.indexOf('token=stale') >= 0) return Promise.resolve(response({ error: 'Invalid setup token' }, 403));
      return new Promise(() => {});
    }, 'stale');
    await new Promise(resolve => setTimeout(resolve, 0));

    const doc = dom.window.document;
    expect(doc.querySelector<HTMLElement>('#pair-card')!.hidden).toBe(false);
    expect(doc.querySelector<HTMLElement>('#setup-card')!.hidden).toBe(true);
    expect(dom.window.localStorage.getItem('iptv_setup_token')).toBeNull();
    dom.window.close();
  });
});

describe('phone page pairing across tabs', () => {
  const emptyState = { playlists: [], xtreamAccounts: [], manualEpgSources: [] };

  function open(url: string, fetchMock: (url: string) => Promise<unknown>, storedToken: string): JSDOM {
    return new JSDOM(PAGE_HTML, {
      runScripts: 'dangerously',
      url,
      beforeParse(window) {
        Object.defineProperty(window.navigator, 'languages', { value: ['en'] });
        window.localStorage.setItem('iptv_setup_token', storedToken);
        window.fetch = vi.fn(fetchMock) as unknown as typeof window.fetch;
      },
    });
  }

  const answer = (good: string) => (url: string): Promise<unknown> => {
    if (url.indexOf(`token=${good}`) < 0) return Promise.resolve(response({ error: 'Invalid setup token' }, 403));
    if (url.indexOf('/setup-state?') === 0) return Promise.resolve(response(emptyState));
    return new Promise(() => {});
  };

  it('keeps a token another tab saved when its own old one is refused', async () => {
    const dom = open('http://host/', answer('fresh'), 'stale');
    dom.window.localStorage.setItem('iptv_setup_token', 'fresh');
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(dom.window.localStorage.getItem('iptv_setup_token')).toBe('fresh');
    expect(dom.window.document.querySelector<HTMLElement>('#pair-card')!.hidden).toBe(true);
    expect(dom.window.document.querySelector<HTMLElement>('#setup-card')!.hidden).toBe(false);
    dom.window.close();
  });

  it('falls back to the saved token when an old QR link is refused', async () => {
    const dom = open('http://host/?token=old', answer('kept'), 'kept');
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(dom.window.localStorage.getItem('iptv_setup_token')).toBe('kept');
    expect(dom.window.document.querySelector<HTMLElement>('#pair-card')!.hidden).toBe(true);
    expect(dom.window.document.querySelector<HTMLElement>('#setup-card')!.hidden).toBe(false);
    dom.window.close();
  });
});
