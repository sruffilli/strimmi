// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LunaRequestOptions } from './luna';
import {
  BundledServiceLifecycle,
  SETUP_SERVER_IDLE_MS,
  type BundledServiceHost,
} from './bundled-service-lifecycle';

const { calls, order, setServicePort } = vi.hoisted(() => ({
  calls: [] as { method: string; options: LunaRequestOptions }[],
  order: [] as string[],
  setServicePort: vi.fn<(port: number | null) => void>(),
}));

vi.mock('./luna', () => ({
  isLunaAvailable: () => true,
  lunaRequest: (_uri: string, options: LunaRequestOptions) => {
    calls.push({ method: options.method ?? '', options });
    order.push(options.method ?? '');
    return { cancel: () => order.push('cancel ' + (options.method ?? '')) };
  },
}));
vi.mock('./service-http', () => ({ setServicePort }));
vi.mock('./reminder-service', () => ({
  ReminderService: { setDevMode: vi.fn(), reschedulePending: vi.fn() },
}));

function host(): BundledServiceHost {
  return {
    onBackground: vi.fn(() => { order.push('background'); }),
    onStop: vi.fn(() => { order.push('onStop'); }),
    onReady: vi.fn<BundledServiceHost['onReady']>(async () => {}),
    onSetupChanged: vi.fn(),
    onCompanionRequest: vi.fn(),
    onUploadsChanged: vi.fn(),
  };
}

let visibility: DocumentVisibilityState = 'visible';
const listeners: EventListenerOrEventListenerObject[] = [];
const methods = () => calls.map(call => call.method);
const reply = (method: string, response: Record<string, unknown>) =>
  calls.filter(call => call.method === method).pop()!.options.onSuccess!(response);
function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('BundledServiceLifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    order.length = 0;
    setServicePort.mockClear();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'visibilitychange' && listener) listeners.push(listener);
      add(type, listener, options);
    });
  });
  afterEach(() => {
    for (const listener of listeners.splice(0)) document.removeEventListener('visibilitychange', listener);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('initializes Developer Mode on boot without starting :16888', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    lifecycle.bindVisibility();
    const ready = lifecycle.initDevMode();
    expect(methods()).toEqual(['getDevMode']);
    expect(lifecycle.isRunning()).toBe(false);
    reply('getDevMode', { devmode: true });
    await expect(ready).resolves.toBe(true);
    expect(methods()).toEqual(['getDevMode']);
    expect(lifecycle.isRunning()).toBe(false);
    expect(h.onReady).not.toHaveBeenCalled();

    // Foreground resume must NOT auto-start :16888.
    setVisibility('hidden');
    expect(h.onBackground).toHaveBeenCalledTimes(1);
    expect(methods()).toEqual(['getDevMode']);
    setVisibility('visible');
    expect(methods()).toEqual(['getDevMode']);
  });

  it('starts :16888 on demand, subscribes events, and stops via stopSetupServer', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    const starting = lifecycle.startSetupServer();
    expect(methods()).toEqual(['start']);
    reply('start', { running: true, port: 16888 });
    await Promise.resolve();
    reply('getDevMode', { devmode: false });
    await expect(starting).resolves.toBe(true);
    expect(lifecycle.isRunning()).toBe(true);
    expect(setServicePort).toHaveBeenLastCalledWith(16888);
    expect(methods()).toContain('serviceEvents');
    expect(h.onReady).toHaveBeenCalledTimes(1);

    order.length = 0;
    lifecycle.stopSetupServer();
    expect(lifecycle.isRunning()).toBe(false);
    expect(order).toEqual(['cancel serviceEvents', 'onStop', 'stop']);
    expect(setServicePort).toHaveBeenLastCalledWith(null);
  });

  it('auto-stops the temporary setup server on background without restarting on resume', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    lifecycle.bindVisibility();
    const starting = lifecycle.startSetupServer();
    reply('start', { running: true, port: 16888 });
    await Promise.resolve();
    reply('getDevMode', { devmode: false });
    await expect(starting).resolves.toBe(true);
    expect(lifecycle.isRunning()).toBe(true);

    order.length = 0;
    setVisibility('hidden');
    expect(lifecycle.isRunning()).toBe(false);
    expect(order).toEqual(['background', 'cancel serviceEvents', 'onStop', 'stop']);
    expect(setServicePort).toHaveBeenLastCalledWith(null);

    order.length = 0;
    setVisibility('visible');
    expect(order).toEqual([]);
    expect(lifecycle.isRunning()).toBe(false);
  });

  it('auto-stops the temporary setup server after the 10-minute idle timer', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    const starting = lifecycle.startSetupServer();
    reply('start', { running: true, port: 16888 });
    await Promise.resolve();
    reply('getDevMode', { devmode: false });
    await expect(starting).resolves.toBe(true);
    expect(lifecycle.isRunning()).toBe(true);

    vi.advanceTimersByTime(SETUP_SERVER_IDLE_MS - 1);
    expect(lifecycle.isRunning()).toBe(true);

    order.length = 0;
    vi.advanceTimersByTime(1);
    expect(lifecycle.isRunning()).toBe(false);
    expect(order).toEqual(['cancel serviceEvents', 'onStop', 'stop']);
    expect(setServicePort).toHaveBeenLastCalledWith(null);
  });

  it('stops a service that finished starting after cancellation or hide', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    const started = lifecycle.start();
    visibility = 'hidden';
    reply('start', { running: true, port: 8080 });
    await expect(started).resolves.toBe(false);
    expect(lifecycle.isRunning()).toBe(false);
    expect(methods()).toEqual(['start', 'stop']);
    expect(setServicePort).toHaveBeenLastCalledWith(null);
  });

  it('cancels an in-flight start when stopSetupServer is called before Luna replies', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    const starting = lifecycle.startSetupServer();
    lifecycle.stopSetupServer();
    expect(methods()).toEqual(['start', 'stop']);
    reply('start', { running: true, port: 16888 });
    await expect(starting).resolves.toBe(false);
    expect(lifecycle.isRunning()).toBe(false);
    expect(methods()).toEqual(['start', 'stop', 'stop']);
    expect(setServicePort).toHaveBeenLastCalledWith(null);
  });

  it('still initializes a start that answers after its timeout', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    const started = lifecycle.start();
    vi.advanceTimersByTime(3000);
    await expect(started).resolves.toBe(false);
    reply('start', { running: true, port: 8080 });
    expect(lifecycle.isRunning()).toBe(true);
    expect(setServicePort).toHaveBeenLastCalledWith(8080);
    expect(methods()).toContain('serviceEvents');
  });

  it('hands each pushed event to the app', async () => {
    const h = host();
    const lifecycle = new BundledServiceLifecycle(h);
    const ready = lifecycle.init();
    reply('getDevMode', { devmode: false });
    await ready;
    expect(h.onReady).toHaveBeenCalled();
    reply('serviceEvents', { subscribed: true });
    reply('serviceEvents', { event: 'setup-changed' });
    reply('serviceEvents', { event: 'companion-request' });
    reply('serviceEvents', { event: 'uploads-changed' });
    expect(h.onSetupChanged).toHaveBeenCalledTimes(1);
    expect(h.onCompanionRequest).toHaveBeenCalledTimes(1);
    expect(h.onUploadsChanged).toHaveBeenCalledTimes(1);
  });

  it('asks for Developer Mode only until one query answers', async () => {
    const lifecycle = new BundledServiceLifecycle(host());
    const first = lifecycle.init();
    reply('getDevMode', { devmode: true });
    await first;
    await lifecycle.init();
    expect(methods().filter(method => method === 'getDevMode')).toHaveLength(1);
  });

  it('flushes, drops its events, and notifies onStop when backgrounded while active', async () => {
    const lifecycle = new BundledServiceLifecycle(host());
    const ready = lifecycle.init();
    reply('getDevMode', { devmode: false });
    await ready;
    lifecycle.bindVisibility();
    order.length = 0;
    setVisibility('hidden');
    expect(order).toEqual(['background', 'cancel serviceEvents', 'onStop', 'stop']);
    expect(setServicePort).toHaveBeenLastCalledWith(null);
  });
});
