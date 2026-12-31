import { CONFIG } from '../config';
import { createLogger } from '../utils/logger';
import { isLunaAvailable, lunaRequest, type LunaRequestHandle } from './luna';
import { ReminderService } from './reminder-service';
import { setServicePort } from './service-http';

const log = createLogger('BundledService');

// [M6 declutter] The local LAN server (:16888) is now strictly on-demand from
// Settings -> Sources and auto-stops after 10 minutes of idle time, on leaving
// Settings, or when the app is backgrounded. Boot/resume auto-start is bypassed;
// getDevMode() stays active standalone so developer-mode reminder alerts work.
export const SETUP_SERVER_IDLE_MS = 10 * 60 * 1000;

export interface BundledServiceHost {
  // The app went to the background; the service stops right after.
  onBackground(): void;
  onStop(): void;
  // The service started; its events were subscribed (best-effort) and
  // Developer Mode was checked.
  onReady(): Promise<void>;
  onSetupChanged(): void;
  onCompanionRequest(): void;
  onUploadsChanged(): void;
}

// The app's side of the bundled service: queries Developer Mode on boot without
// binding :16888, and starts/stops the temporary phone-setup server on demand.
export class BundledServiceLifecycle {
  private starting = false;
  private running = false;
  private startRequested = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private events: LunaRequestHandle | null = null;
  private remindersInitialized = false;

  constructor(private readonly host: BundledServiceHost) {}

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Tie any active temporary setup server to the app's foreground state. On
   * visibility -> hidden we flush user data and shut down :16888 if it was
   * started. On visibility -> visible we deliberately do NOT auto-start it.
   *
   * visibilitychange is reliable on this firmware (verified empirically; the
   * Player module's suspend/resume listens to the same event).
   */
  bindVisibility(): void {
    let lastVisibility = document.visibilityState;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === lastVisibility) return;
      lastVisibility = document.visibilityState;
      if (document.visibilityState === 'hidden') {
        this.host.onBackground();
        // [M6 declutter] Do not auto-restart :16888 on foreground resume;
        // stop the temporary setup server only if it is active or starting.
        if (this.running || this.starting || this.events) {
          log.info('App backgrounded — stopping temporary setup server');
          this.stopSetupServer();
        }
      }
    });
  }

  /**
   * Query Developer Mode over Luna on boot WITHOUT starting the :16888 LAN
   * server, so dev-mode reminder alerts keep working while the port stays closed.
   */
  async initDevMode(): Promise<boolean> {
    if (this.remindersInitialized) return true;
    if (document.visibilityState === 'hidden') return false;
    const initialized = await this.queryDevMode();
    ReminderService.reschedulePending();
    this.remindersInitialized = initialized;
    return initialized;
  }

  /**
   * Start the temporary :16888 phone-setup server on demand, subscribe to its
   * event channel, run host.onReady(), and arm the 10-minute idle auto-stop.
   */
  async startSetupServer(): Promise<boolean> {
    if (this.running) {
      this.armIdleTimer();
      return true;
    }
    const started = await this.start();
    if (!started) return false;
    if (document.visibilityState === 'hidden' || !this.startRequested) {
      this.stopSetupServer();
      return false;
    }
    await this.init();
    if (!this.running || !this.startRequested) return false;
    this.armIdleTimer();
    return true;
  }

  /**
   * Cancel the idle timer and shut down the temporary setup server if active,
   * starting, or subscribed.
   */
  stopSetupServer(): void {
    this.clearIdleTimer();
    if (!this.running && !this.starting && !this.events) {
      this.startRequested = false;
      return;
    }
    this.stop();
  }

  /**
   * Fire-and-forget Luna call to gracefully shut down the bundled service.
   * The service closes its HTTP listener, releases its keepAlive activity,
   * and lets the Node process exit so neither the port nor the process
   * persists in the background.
   */
  stop(): void {
    this.clearIdleTimer();
    this.startRequested = false;
    this.running = false;
    this.cancelEvents();
    this.host.onStop();
    if (!isLunaAvailable()) {
      setServicePort(null);
      return;
    }
    try {
      lunaRequest(`luna://${CONFIG.SERVICE_ID}`, {
        method: 'stop',
        parameters: {},
        onSuccess: (resp: unknown) => log.info('Bundled service stop onSuccess:', JSON.stringify(resp)),
        onFailure: (err: unknown) => log.warn('Bundled service stop onFailure:', JSON.stringify(err)),
      });
    } catch (e) {
      log.warn('Bundled service stop threw:', e);
    }
    // Forget the runtime port — next start will set it again via setServicePort.
    setServicePort(null);
  }

  /**
   * Ask the webOS Luna service bus to start the bundled webOS JS service
   * (see bundled-service/). On non-webOS environments (desktop preview, e2e)
   * this is a no-op — the bundled service is only available on device.
   *
   * We log onSuccess/onFailure explicitly so device logs (ares-inspect or
   * ares-monitor-log) show what happened, instead of guessing from silence.
   */
  start(): Promise<boolean> {
    if (this.starting) return Promise.resolve(false);
    this.starting = true;
    this.startRequested = true;
    if (!isLunaAvailable()) {
      this.starting = false;
      this.startRequested = false;
      log.debug('webOS Luna service bus not available — skipping bundled service start');
      return Promise.resolve(false);
    }
    log.info('Calling luna://' + CONFIG.SERVICE_ID + '/start ...');
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (started: boolean, why: string): void => {
        if (settled) return;
        settled = true;
        this.starting = false;
        log.info('Bundled service start settled:', why);
        resolve(started);
      };
      const timer = setTimeout(() => finish(false, 'timeout after 3s'), 3000);
      // NOTE: no trailing '/' on the URI — the Luna client appends '/' + method,
      // so a trailing slash here produces 'luna://.../service//start' (double
      // slash) which Luna treats as a missing method and returns onFailure.
      try {
        lunaRequest(`luna://${CONFIG.SERVICE_ID}`, {
          method: 'start',
          parameters: {},
          onSuccess: (resp: unknown) => {
            clearTimeout(timer);
            const lateSuccess = settled;
            if (document.visibilityState === 'hidden' || !this.startRequested) {
              log.info('Bundled service started after cancellation or hide — stopping it');
              this.stop();
              finish(false, 'stopped after app hidden');
              return;
            }
            const reply = (resp && typeof resp === 'object' ? resp : {}) as { running?: unknown; port?: unknown };
            log.info('Bundled service start onSuccess:', JSON.stringify(resp));
            // A stop that landed mid-bind answers with the server closed.
            if (reply.running !== true || typeof reply.port !== 'number') {
              this.running = false;
              finish(false, 'not running');
              return;
            }
            this.running = true;
            setServicePort(reply.port);
            finish(true, 'onSuccess');
            if (lateSuccess) {
              this.armIdleTimer();
              void this.init()
                .catch(err => log.error('Late bundled service initialization failed:', err));
            }
          },
          onFailure: (err: unknown) => {
            clearTimeout(timer);
            this.running = false;
            log.error('Bundled service start onFailure:', JSON.stringify(err));
            finish(false, 'onFailure');
          },
        });
      } catch (e) {
        clearTimeout(timer);
        this.running = false;
        log.error('Bundled service start threw:', e);
        finish(false, 'threw');
      }
    });
  }

  // After a start: subscribe, ask for Developer Mode until one query answers,
  // then let the app sync.
  async init(): Promise<void> {
    if (document.visibilityState === 'hidden') return;
    this.subscribe();
    if (!this.remindersInitialized) {
      await this.initDevMode();
    }
    await this.host.onReady();
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.running) return;
      log.info('Phone setup server idle timeout reached — stopping bundled service');
      this.stopSetupServer();
    }, SETUP_SERVER_IDLE_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === null) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private cancelEvents(): void {
    if (!this.events) return;
    try {
      this.events.cancel();
    } catch (e) {
      log.warn('serviceEvents cancellation threw:', e);
    }
    this.events = null;
  }

  /**
   * Ask the bundled service whether Developer Mode is on. In dev mode reminders
   * fire an interactive system alert instead of the passive toast + in-app
   * prompt. Guarded: with no Luna bus (desktop/e2e) dev-mode stays false and we
   * keep the retail in-app path.
   */
  private queryDevMode(): Promise<boolean> {
    ReminderService.setDevMode(false);
    if (!isLunaAvailable()) {
      log.debug('Luna unavailable — dev-mode alert disabled, using in-app prompt');
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (initialized: boolean): void => {
        if (!settled) {
          settled = true;
          resolve(initialized);
        }
      };
      const timer = setTimeout(() => finish(false), 3000);
      try {
        lunaRequest(`luna://${CONFIG.SERVICE_ID}`, {
          method: 'getDevMode',
          parameters: {},
          onSuccess: (resp: unknown) => {
            clearTimeout(timer);
            const lateSuccess = settled;
            if (document.visibilityState === 'hidden') {
              finish(false);
              return;
            }
            const dev = !!(resp && typeof resp === 'object' && (resp as { devmode?: unknown }).devmode);
            ReminderService.setDevMode(dev);
            log.info('getDevMode:', dev);
            finish(true);
            if (lateSuccess) {
              this.remindersInitialized = true;
              ReminderService.reschedulePending();
            }
          },
          onFailure: (err: unknown) => {
            clearTimeout(timer);
            log.warn('getDevMode onFailure:', JSON.stringify(err));
            finish(false);
          },
        });
      } catch (e) {
        clearTimeout(timer);
        log.warn('getDevMode threw:', e);
        finish(false);
      }
    });
  }

  /**
   * Subscribe to the bundled service's `serviceEvents` push channel. Upload
   * changes refresh the managed upload list; phone setup changes consume the
   * queued Playlist, Xtream, or EPG action and reload channel data. No polling.
   *
   * Subscription is best-effort: if Luna isn't available (desktop/e2e) or
   * the subscribe call fails, we silently fall back to the explicit
   * refresh calls that bundled-service initialization runs on open.
   */
  private subscribe(): void {
    if (!isLunaAvailable()) {
      log.debug('Luna unavailable — service event subscription skipped');
      return;
    }
    this.cancelEvents();
    log.info('Subscribing to luna://' + CONFIG.SERVICE_ID + '/serviceEvents ...');
    try {
      this.events = lunaRequest(`luna://${CONFIG.SERVICE_ID}`, {
        method: 'serviceEvents',
        subscribe: true,
        parameters: {},
        onSuccess: (resp: unknown) => {
          log.info('serviceEvents push:', JSON.stringify(resp));
          if (resp && typeof resp === 'object' &&
              (resp as { subscribed?: unknown }).subscribed === true) return;
          if (resp && typeof resp === 'object' &&
              (resp as { event?: unknown }).event === 'setup-changed') {
            this.host.onSetupChanged();
            return;
          }
          if (resp && typeof resp === 'object' &&
              (resp as { event?: unknown }).event === 'companion-request') {
            this.host.onCompanionRequest();
            return;
          }
          this.host.onUploadsChanged();
        },
        onFailure: (err: unknown) => {
          log.warn('serviceEvents subscription failed:', JSON.stringify(err));
        },
      });
    } catch (e) {
      log.warn('serviceEvents subscribe threw:', e);
    }
  }
}
