# bundled-service — AGENTS.md

Scoped to `bundled-service/`; the root `AGENTS.md` still applies.

A sandbox-separate Node (CommonJS) webOS service,
`com.1010010.iptv.service`. It hosts on-demand LAN M3U/XMLTV phone setup
and, in Developer Mode, interactive program-reminder alerts. It also reads
manifests with channel headers for the app's Luna playback, proxies header
streams on loopback for Local proxy mode, and sets the TV's per-app aspect
ratio. `src/index.ts` wires `lan/`, `setup/`, `reminder/`, `fetch/`,
`proxy/`, and `aspect/`.

**Read `docs/lan-service.md` before changing it.**

## Runtime: Node.js 16.19.1+

It targets webOS 24+'s Node.js runtime (16.19.1 on webOS 24, 16.20.2 on
webOS 25, 20.12.2 on webOS 26):

- `tsconfig.json` compiles to `ES2021` / CommonJS;
- use native Node 16.19+ APIs directly (`Buffer.from`,
  `fs.mkdirSync(..., { recursive: true })`, `String.prototype.padStart`,
  `crypto.randomInt`, `new URL`).

Log through `createLogger(tag)` (`src/logger.ts`), never bare `console`:
only its lines, plus every warning and error, reach the service log file
that `tv.sh logs --service` and `tv.sh diag` read. `serviceLogDir()` in
`src/service-log.ts` selects `/tmp` on Node 16 (webOS 24/25) and
`/media/internal` on Node 20 (webOS 26).

## Contract with the app

- **Luna:** `start` / `stop` / `heartbeat` / `serviceEvents`
  (`setup-changed` push events) for the on-demand setup server;
  `getDevMode` / `fireReminderAlert` for reminders; `fetchManifest`
  (app-only) for Luna header playback; `openProxy` / `touchProxy` /
  `closeProxy` (app-only) for Local proxy header playback; `setAspectRatio`
  (app-only) for the TV's per-app aspect ratio, which settingsservice
  denies the app but answers on an anonymous palmbus handle
  (`docs/lan-service.md`). Register an app-only method with `appMethod` in
  `src/luna-reply.ts`, which owns the caller check, the `outcome=denied`
  log, the one-shot responder, and `lunaFailure`.
- **HTTP:** the Setup-only phone page (`src/phone-page/`, built into one
  file by `scripts/build-phone-page.mjs`); a separate loopback-only proxy
  server for Local proxy sessions, plus its `POST /open`, `/touch`, and
  `/close` control routes when run standalone off the TV
  (`docs/lan-service.md`).
- Changes are pushed through `serviceEvents`; nothing polls.
- The LAN setup server does not bind at boot or on foreground resume. It
  binds only when the user clicks Start phone setup in Settings -> Sources
  and stops when stopped, on leaving Settings, when backgrounded
  (`visibilitychange -> hidden`), after 10 minutes idle, or 10 seconds
  after its `serviceEvents` subscription drops.

Each contract between the service, the app, and the phone page is defined
once in the top-level `shared/`, which `src/shared` links to; the service
compiles it there with `preserveSymlinks`. A file in `shared/` imports
only its siblings (ESLint enforces it) and must stay compatible with
Chromium 108 and Node.js 16.19.1+. Never redeclare a wire type, route, or
method name on either side.

Keep both sides aligned with `src/services/setup-client.ts`,
`src/services/manifest-service.ts`, and `src/services/proxy-service.ts` in
the app, and update their colocated tests with any messaging change.

## Reminder alerts

`com.webos.notification/createAlert` (with buttons) is denied to every
identity the app or service can present; the block is identity-based in the
notification daemon, not an `appinfo.json`/ACG gap. Passive `createToast`
works. Only `/usr/bin/luna-send-pub` (Luna role `type:"devmode"`) may raise
`createAlert`, and only while Developer Mode is on, so the service execs it
through `child_process` for the dev-mode alert; retail falls back to a toast
plus an in-app prompt.

Reminders are scheduled through the Activity Manager
(`com.webos.service.activitymanager` `create` with a `callback` and
`schedule.start`, `local: true`), which fires at air time **even with the
app closed**. The dev callback targets the service's `fireReminderAlert`;
the retail callback targets `createToast`.

## Verify

```bash
npm run service:smoke          # build + real Node.js 16.19.1 smoke
npm run service:smoke:matrix   # Node.js 16.19.1 + 20.12.2 (webOS 24-26)
```

`service:smoke` downloads the official Node.js 16.19.1 archive, verifies
its published SHA-256, caches it under `~/.cache/strimmi/node-runtimes`,
then parses and exercises the compiled service with that exact runtime. CI
runs `--matrix` across Node.js 16.19.1 and 20.12.2 (webOS 24 through 26).
Both run natively as arm64 on Apple Silicon and x64 on Linux.
