// The Setup page: pairing, language picker, configured M3U playlist URLs,
// manual XMLTV EPG sources, and toast feedback.
// [M6 declutter] Remote/Search tabs, Xtream accounts, Online subtitles, AI
// settings, and M3U file uploads were removed from this page; backend routes
// and remote.ts/remote.css stay dormant on disk for upstream compatibility.
import type { ManualEpgSource, SetupActionPayload, SetupState } from '../shared/setup';
import { authenticatedUrl, onTokenRejected, onTokenReplaced, rejectSetupToken, setSetupToken, setupToken } from './auth';
import { isLocale, locale, LOCALE_CODES, localeName, setLocale, tr, type Locale, type MessageKey } from './i18n';
import { byId, clear, query } from './dom';
import { ROUTES, setupActionPath } from '../shared/routes';

type Field = HTMLInputElement | HTMLSelectElement;

const TOAST_MS = 3500;

const configuredList = byId('configured-list');
const pairCard = byId('pair-card');
const pairForm = byId<HTMLFormElement>('pair-form');
const pairCode = byId<HTMLInputElement>('pair-code');
const pairSlots = pairForm.querySelectorAll<HTMLElement>('.pair-slot');
const pairStatus = query('.pair-status', pairForm);
export const setupCard = byId('setup-card');
const toast = byId('phone-toast');
const languageTrigger = byId<HTMLButtonElement>('language-trigger');
const languageMenu = byId('language-menu');
const languageCurrent = byId('language-current');
const epgSourceList = byId('epg-source-list');
const addEpgSource = byId<HTMLButtonElement>('add-epg-source');

let manualEpgSources: ManualEpgSource[] = [];
let epgPlaylists: Array<{ id: string; name: string }> = [];
let epgDirty = false;
let lastState: Partial<SetupState> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(key: MessageKey, detail = ''): void {
  setMessage(toast, key, detail);
  toast.hidden = false;
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
    toastTimer = null;
  }, TOAST_MS);
}

function closeLanguageMenu(): void {
  languageMenu.hidden = true;
  languageTrigger.setAttribute('aria-expanded', 'false');
}

function renderLanguageMenu(): void {
  clear(languageMenu);
  const current = locale();
  (Object.keys(LOCALE_CODES) as Locale[]).forEach((value) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = `language-option${value === current ? ' active' : ''}`;
    option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-checked', value === current ? 'true' : 'false');
    option.dataset.locale = value;
    option.textContent = localeName(value);
    languageMenu.appendChild(option);
  });
  languageCurrent.textContent = LOCALE_CODES[current];
  languageTrigger.setAttribute('aria-label', `Language: ${localeName(current)}`);
  languageTrigger.setAttribute('title', localeName(current));
}

export function setStaticMessages(): void {
  document.documentElement.lang = locale();
  renderLanguageMenu();
  document.title = tr('title');
  query('meta[name="description"]').setAttribute('content', tr('subtitle'));
  query('.pair-title').textContent = tr('pairTitle');
  query('.pair-instructions').textContent = tr('pairInstructions');
  pairCode.setAttribute('aria-label', tr('pairCode'));
  query('.title').textContent = tr('title');
  query('.subtitle').textContent = tr('subtitle');
  document.querySelectorAll('[data-message]').forEach((el) => {
    el.textContent = tr(el.getAttribute('data-message') as MessageKey);
  });
  document.querySelectorAll('[data-placeholder-message]').forEach((el) => {
    el.setAttribute('placeholder', tr(el.getAttribute('data-placeholder-message') as MessageKey));
  });
  document.querySelectorAll('[data-label-message]').forEach((el) => {
    const label = tr(el.getAttribute('data-label-message') as MessageKey);
    el.setAttribute('aria-label', label);
    el.setAttribute('title', label);
  });
  renderEpgSources();
}

languageTrigger.addEventListener('click', () => {
  const opening = languageMenu.hidden;
  languageMenu.hidden = !opening;
  languageTrigger.setAttribute('aria-expanded', opening ? 'true' : 'false');
  if (opening) languageMenu.querySelector<HTMLElement>('.active')?.focus();
});

languageMenu.addEventListener('click', (event) => {
  const option = (event.target as Element).closest<HTMLElement>('[data-locale]');
  const value = option?.dataset.locale;
  if (!value || !isLocale(value)) return;
  setLocale(value);
  closeLanguageMenu();
  pairStatus.textContent = '';
  setStaticMessages();
  // Relabel now, rather than wait on a TV that may be busy.
  relabelSetup();
  languageTrigger.focus();
  if (!setupCard.hidden) void refreshSetupState();
});

// A touch anywhere else closes it, swipes included, which never click.
for (const type of ['click', 'touchstart']) {
  document.addEventListener(type, (event) => {
    if (!(event.target as Element).closest('.language-picker')) closeLanguageMenu();
  }, { passive: true });
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !languageMenu.hidden) {
    closeLanguageMenu();
    languageTrigger.focus();
  }
});

function showSetup(): void {
  pairCard.hidden = true;
  // [M6 declutter] app-tabs / remote / search removed; go straight to Setup after pairing.
  setupCard.hidden = false;
  void refreshSetupState();
}

function updatePairSlots(): void {
  const activeIndex = Math.min(pairCode.value.length, pairSlots.length - 1);
  pairSlots.forEach((slot, i) => {
    slot.textContent = pairCode.value.charAt(i);
    slot.classList.toggle('filled', i < pairCode.value.length);
    slot.classList.toggle('active', document.activeElement === pairCode && i === activeIndex);
  });
}

pairCode.addEventListener('input', () => {
  pairCode.value = pairCode.value.replace(/[^0-9]/g, '').slice(0, 4);
  updatePairSlots();
  if (pairCode.value.length === 4 && !pairCode.disabled) {
    pairForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }
});
pairCode.addEventListener('focus', updatePairSlots);
pairCode.addEventListener('blur', updatePairSlots);

pairForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (pairCode.disabled || !pairForm.reportValidity()) return;
  pairCode.disabled = true;
  pairStatus.textContent = '';
  fetch(ROUTES.pair, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: pairCode.value }),
  }).then(response => response.json().then((data: { token: string }) => {
    if (!response.ok) throw new Error(response.status === 429 ? 'locked' : 'invalid');
    return data;
  })).then((data) => {
    setSetupToken(data.token);
    showSetup();
  }).catch((error: Error) => {
    pairStatus.textContent = tr(error.message === 'locked' ? 'pairLocked' : 'pairFailed');
    pairCode.disabled = false;
    pairCode.select();
  });
});

function requestSetupAction(payload: SetupActionPayload, onQueued?: () => void): Promise<void> {
  return fetch(authenticatedUrl(ROUTES.setupActions), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).then(response => response.json().then((data: { id: number }) => {
    if (!response.ok) throw new Error('request');
    return data;
  })).then((data) => {
    if (onQueued) onQueued();
    return waitForSetup(data.id, 0);
  });
}

function epgControl(className: string, label: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `epg-source-control ${className}`;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.disabled = disabled;
  button.onclick = onClick;
  return button;
}

function renderEpgScopeOptions(source: ManualEpgSource): HTMLDivElement {
  const scopeLabel = document.createElement('div');
  scopeLabel.className = 'epg-scope-label';
  scopeLabel.textContent = tr('appliesTo');
  const options = document.createElement('div');
  options.className = 'epg-scope-options';
  options.appendChild(scopeLabel);
  const all = document.createElement('button');
  all.type = 'button';
  all.className = `epg-scope-option${source.playlistIds.length === 0 ? ' selected' : ''}`;
  all.textContent = tr('allPlaylists');
  all.onclick = () => {
    source.playlistIds = [];
    epgDirty = true;
    renderEpgSources();
  };
  options.appendChild(all);
  for (const playlist of epgPlaylists) {
    const selected = source.playlistIds.indexOf(playlist.id) >= 0;
    const option = document.createElement('button');
    option.type = 'button';
    option.className = `epg-scope-option${selected ? ' selected' : ''}`;
    option.textContent = playlist.name;
    option.title = playlist.name;
    option.onclick = () => {
      const selectedIndex = source.playlistIds.indexOf(playlist.id);
      if (selectedIndex >= 0) source.playlistIds.splice(selectedIndex, 1);
      else source.playlistIds.push(playlist.id);
      epgDirty = true;
      renderEpgSources();
    };
    options.appendChild(option);
  }
  return options;
}

function renderEpgSources(): void {
  clear(epgSourceList);
  if (manualEpgSources.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'epg-source-empty';
    empty.textContent = tr('noProgramGuideSources');
    epgSourceList.appendChild(empty);
    return;
  }
  manualEpgSources.forEach((source, index) => {
    const row = document.createElement('div');
    row.className = 'epg-source-row';
    const head = document.createElement('div');
    head.className = 'epg-source-head';
    const priority = document.createElement('span');
    priority.className = 'epg-priority';
    priority.textContent = String(index + 1);
    const title = document.createElement('span');
    title.className = 'epg-source-title';
    title.textContent = tr('programGuideUrl');
    head.appendChild(priority);
    head.appendChild(title);
    head.appendChild(epgControl('up', tr('moveUp'), index === 0, () => {
      const previous = manualEpgSources[index - 1];
      manualEpgSources[index - 1] = manualEpgSources[index];
      manualEpgSources[index] = previous;
      epgDirty = true;
      renderEpgSources();
    }));
    head.appendChild(epgControl('down', tr('moveDown'), index === manualEpgSources.length - 1, () => {
      const next = manualEpgSources[index + 1];
      manualEpgSources[index + 1] = manualEpgSources[index];
      manualEpgSources[index] = next;
      epgDirty = true;
      renderEpgSources();
    }));
    head.appendChild(epgControl('remove', tr('remove'), false, () => {
      manualEpgSources.splice(index, 1);
      epgDirty = true;
      renderEpgSources();
    }));
    row.appendChild(head);

    const label = document.createElement('label');
    label.className = 'config-field';
    const labelText = document.createElement('span');
    labelText.textContent = tr('xmltvUrl');
    const input = document.createElement('input');
    input.className = 'config-input epg-url-input';
    input.type = 'url';
    input.required = true;
    input.placeholder = 'https://example.com/epg.xml';
    input.value = source.url;
    input.oninput = () => {
      source.url = input.value;
      epgDirty = true;
    };
    label.appendChild(labelText);
    label.appendChild(input);
    row.appendChild(label);

    row.appendChild(renderEpgScopeOptions(source));
    epgSourceList.appendChild(row);
  });
}

function refreshDirtyEpgScopes(): void {
  const rows = epgSourceList.querySelectorAll('.epg-source-row');
  manualEpgSources.forEach((source, index) => {
    source.playlistIds = source.playlistIds.filter(id => epgPlaylists.some(playlist => playlist.id === id));
    const current = rows[index] && rows[index].querySelector('.epg-scope-options');
    if (current && current.parentNode) current.parentNode.replaceChild(renderEpgScopeOptions(source), current);
  });
}

// Saves a form through the TV: saving, applying on the TV, then saved or failed.
function save(form: HTMLFormElement, payload: SetupActionPayload, afterQueued: () => void, onSaved?: () => void): void {
  const button = query<HTMLButtonElement>('.config-save', form);
  const status = query('.config-status', form);
  button.disabled = true;
  status.className = 'config-status';
  setMessage(status, 'saving');
  requestSetupAction(payload, () => {
    setMessage(status, 'applyingOnTv');
  }).then(() => {
    afterQueued();
    return refreshSetupState();
  }).then(() => {
    if (onSaved) onSaved();
    status.className = 'config-status ok';
    setMessage(status, 'savedToTv');
    showToast('savedToTv');
    button.disabled = false;
  }).catch((error: Error) => {
    const messageKey: MessageKey = error.message === 'timeout' ? 'setupTimedOut' : 'setupFailed';
    status.className = 'config-status err';
    setMessage(status, messageKey);
    showToast(messageKey);
    button.disabled = false;
  });
}

function submitEpgSetup(form: HTMLFormElement): void {
  if (!form.reportValidity()) return;
  const status = query('.config-status', form);
  const sources = manualEpgSources.map(source => ({ url: source.url.trim(), playlistIds: source.playlistIds.slice() }));
  const seenUrls: Record<string, true> = {};
  for (let i = 0; i < sources.length; i += 1) {
    if (seenUrls[sources[i].url]) {
      status.className = 'config-status err';
      setMessage(status, 'duplicateProgramGuideSource');
      showToast('duplicateProgramGuideSource');
      epgSourceList.querySelectorAll<HTMLInputElement>('.epg-url-input')[i].focus();
      return;
    }
    seenUrls[sources[i].url] = true;
  }
  save(form, { type: 'manual-epg-sources', sources }, () => { epgDirty = false; });
}

function submitSetup(form: HTMLFormElement): void {
  const action = form.getAttribute('data-action');
  // [M6 declutter] Only `playlist` and `manual-epg-sources` forms remain;
  // `xtream`, `online-subtitles`, and `ai` were removed from the phone UI.
  if (action === 'manual-epg-sources') {
    submitEpgSetup(form);
    return;
  }
  if (action !== 'playlist') return;
  if (!form.reportValidity()) return;
  const payload: Record<string, string> = { type: action };
  form.querySelectorAll<Field>('[name]').forEach((input) => {
    payload[input.name] = input.value;
  });
  save(form, payload as unknown as SetupActionPayload, () => { /* the TV took it */ }, () => form.reset());
}

function sourceSwitch(sourceId: string, enabled: boolean): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `source-switch${enabled ? ' on' : ''}`;
  button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  button.setAttribute('aria-label', tr(enabled ? 'enabled' : 'disabled'));
  button.title = tr(enabled ? 'enabled' : 'disabled');
  button.onclick = () => {
    button.disabled = true;
    requestSetupAction({ type: 'set-source-enabled', sourceId, enabled: !enabled })
      .then(refreshSetupState)
      .catch(() => {
        button.disabled = false;
        showToast('setupFailed');
      });
  };
  return button;
}

function configuredItem(kind: string, title: string, detail: string, sourceId: string, enabled: boolean): HTMLDivElement {
  const row = document.createElement('div');
  row.className = `configured-item${enabled ? '' : ' source-off'}`;
  const badge = document.createElement('span');
  badge.className = 'config-type';
  badge.textContent = kind;
  const content = document.createElement('div');
  content.className = 'configured-content';
  const name = document.createElement('div');
  name.className = 'configured-name';
  name.textContent = title;
  const info = document.createElement('div');
  info.className = 'configured-detail';
  info.textContent = detail;
  content.appendChild(name);
  content.appendChild(info);
  row.appendChild(badge);
  row.appendChild(content);
  if (sourceId) {
    row.appendChild(sourceSwitch(sourceId, enabled));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'configured-remove';
    remove.textContent = tr('remove');
    remove.onclick = () => {
      remove.disabled = true;
      remove.textContent = tr('removing');
      requestSetupAction({ type: 'remove-source', sourceId })
        .then(refreshSetupState)
        .catch(() => {
          remove.disabled = false;
          remove.textContent = tr('removeFailed');
          showToast('removeFailed');
        });
    };
    row.appendChild(remove);
  }
  return row;
}

function renderSources(state: Partial<SetupState>): void {
  clear(configuredList);
  let count = 0;
  // [M6 declutter] Show M3U playlist URLs only; xtreamAccounts and uploadedPlaylists
  // remain in the shared SetupState wire contract for upstream compatibility.
  for (const item of state.playlists || []) {
    configuredList.appendChild(configuredItem('URL', item.name, item.url, item.id, item.enabled !== false));
    count += 1;
  }
  if (count === 0) {
    const empty = document.createElement('div');
    empty.className = 'configured-empty';
    empty.textContent = tr('noConfiguredSources');
    configuredList.appendChild(empty);
  }
}

function renderSetupState(state: Partial<SetupState>): void {
  lastState = state;
  renderSources(state);
  // [M6 declutter] EPG scope options cover M3U playlist URLs only.
  epgPlaylists = [];
  for (const item of state.playlists || []) epgPlaylists.push({ id: item.id, name: item.name });
  if (!epgDirty) {
    manualEpgSources = (state.manualEpgSources || []).map(source => ({
      url: source.url,
      playlistIds: source.playlistIds.slice(),
    }));
    renderEpgSources();
  } else {
    refreshDirtyEpgScopes();
  }
}

// Shows a message that a language change rewrites: the key and any trailing
// detail, such as the server's reason, are kept on the node.
function setMessage(node: HTMLElement, key: MessageKey, detail = ''): void {
  node.dataset.messageKey = key;
  node.dataset.messageDetail = detail;
  node.textContent = tr(key) + detail;
}

function relabelSetup(): void {
  document.querySelectorAll<HTMLElement>('[data-message-key]').forEach((node) => {
    node.textContent = tr(node.dataset.messageKey as MessageKey) + (node.dataset.messageDetail || '');
  });
  if (lastState) renderSources(lastState);
}

export function refreshSetupState(): Promise<void> {
  const sent = setupToken();
  return fetch(authenticatedUrl(ROUTES.setupState)).then((response) => {
    if (response.status === 403) rejectSetupToken(sent);
    if (!response.ok) throw new Error('state');
    return response.json() as Promise<Partial<SetupState>>;
  }).then(renderSetupState).catch(() => {
    // Keep the last synchronized state while the TV is temporarily busy.
  });
}

function waitForSetup(id: number, attempt: number): Promise<void> {
  return fetch(authenticatedUrl(setupActionPath(id)))
    .then(response => response.json().then((data: { pending: boolean }): Promise<void> | void => {
      if (!response.ok) throw new Error('request');
      if (!data.pending) return;
      if (attempt >= 40) throw new Error('timeout');
      return new Promise<void>(resolve => setTimeout(resolve, 250)).then(() => waitForSetup(id, attempt + 1));
    }));
}

document.querySelectorAll<HTMLFormElement>('.config-fields[data-action]').forEach((form) => {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitSetup(form);
  });
});
addEpgSource.addEventListener('click', () => {
  manualEpgSources.push({ url: '', playlistIds: [] });
  epgDirty = true;
  renderEpgSources();
  const inputs = epgSourceList.querySelectorAll<HTMLInputElement>('.epg-url-input');
  inputs[inputs.length - 1].focus();
});

function showPairing(): void {
  setupCard.hidden = true;
  pairCode.value = '';
  pairCode.disabled = false;
  pairStatus.textContent = '';
  updatePairSlots();
  pairCard.hidden = false;
  pairCode.focus();
}

/** Shows the page: paired already from the QR code or an earlier visit, else the pairing code. */
export function start(): void {
  setStaticMessages();
  onTokenRejected(showPairing);
  onTokenReplaced(showSetup);
  if (setupToken()) {
    showSetup();
  } else {
    showPairing();
  }
  setInterval(() => {
    if (!setupCard.hidden) void refreshSetupState();
  }, 5000);
}
