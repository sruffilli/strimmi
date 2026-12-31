# LAN Setup Service

A bundled webOS JS service (`com.1010010.iptv.service`) that lets a phone or
computer on the same LAN configure M3U playlist URLs and ordered manual XMLTV
EPG sources, each scoped globally or to selected playlists. The same service
also hosts Developer Mode reminder alerts, header-carrying manifest fetches,
the loopback stream proxy, and per-app picture aspect ratio control.

The service targets webOS 24+'s Node.js runtime (16.19.1 on webOS 24, 16.20.2
on webOS 25, 20.12.2 on webOS 26). `bundled-service/tsconfig.json` compiles
TypeScript to `ES2021` / CommonJS and uses native Node 16.19+ APIs directly.

## Architecture

```
┌──────────────────┐  Luna  ┌─────────────────────────────┐  HTTP  ┌──────────────────┐
│ App (browser)    │◀──────▶│  Bundled service            │◀──────▶│  Phone / laptop  │
│  src/app.ts      │        │  com.1010010.iptv.service   │  LAN   │  setup page      │
│  service clients │        │  lan/ + setup/ + reminder/  │        │  (/)             │
│                  │        │  fetch/ + proxy/ + aspect/  │        │                  │
└──────────────────┘        └─────────────────────────────┘        └──────────────────┘
            ▲                             │
            └─────── serviceEvents ───────┘    push notification on setup changes
```

- **Luna bus** — IPC between the app and the service.
- **HTTP** — `0.0.0.0:<port>` for phones and `127.0.0.1:<same>` for the app's
  reconcile fetches. The port is the saved `.lan-port` first, then the first
  free one of `16888`, `13579`, and `19999`, else an ephemeral port (see
  [Setup authorization](#setup-authorization)).
- **Loopback proxy** — a separate `127.0.0.1:<ephemeral>` server for Local
  proxy header playback; see [Loopback proxy](#loopback-proxy).

## APIs

Luna methods (called by the app's service clients and by Activity Manager):

| Method | Subscribe? | Purpose |
|---|---|---|
| `start` | no | Bind the HTTP server; returns the bound port. Idempotent. |
| `stop` | no | Close the HTTP server and release the `keepAlive` activity. |
| `heartbeat` | no | Liveness probe; returns `{running, port}`. |
| `serviceEvents` | **yes** | Push channel for `setup-changed` events. |
| `getDevMode` | no | Report whether Developer Mode is available for interactive reminder alerts. |
| `fireReminderAlert` | no | Raise the Developer Mode reminder alert requested by Activity Manager. |
| `fetchManifest` | no | GET a stream's master playlist or MPD with the channel's HTTP headers; app-only. |
| `openProxy` | no | Open a loopback proxy session that sends a stream's HTTP headers; app-only. |
| `touchProxy` | no | Keep a loopback proxy session alive and report its last upstream status; app-only. |
| `closeProxy` | no | End a loopback proxy session; app-only. |
| `setAspectRatio` | no | Set the TV's picture aspect ratio for the app (settingsservice `arcPerApp`, or `videooutput` where refused); app-only. |

HTTP routes (defined in `shared/routes.ts`):

| Route | Method | Purpose |
|---|---|---|
| `/info` | GET | Loopback-only metadata, including setup URLs and the pairing code. |
| `/` | GET | Public phone setup page; asks for the TV pairing code. |
| `/?token=…` | GET | QR entry that opens the same page already authorized. |
| `/pair` | POST | Rate-limited exchange of the four-digit code for the setup token. |
| `/pair/reset` | POST | Loopback-only: replace the setup token and pairing code so every phone pairs again. |
| `/setup-state` | PUT | Loopback-only sanitized playlist and EPG state published by the TV. |
| `/setup-state?token=…` | GET | Sanitized playlist and EPG state for the phone setup page. |
| `/setup-actions?token=…` | POST | Validate and queue a playlist or manual EPG change. |
| `/setup-actions` | GET | Loopback-only list consumed by the TV app. |
| `/setup-actions/:id` | DELETE | Loopback-only acknowledgement from the TV app. |
| `/setup-actions/:id?token=…` | GET | Phone-facing application status. |

## Manifest fetch

`fetchManifest` reads a header channel's master playlist or MPD with the
channel's HTTP headers for the app's Media service path, which calls it
once per load (`src/services/manifest-service.ts`, `bundled-service/src/fetch/`);
when and how long the app waits is in
[HTTP header playback](http-header-playback.md#manifests-the-page-cannot-read).
The app sends the URL percent-encoded (`new URL(url).href`).

Request:

```json
{"url": "http://host/a.m3u8", "headers": {"Referer": "http://host/", "User-Agent": "Agent 1"}, "maxBytes": 262144, "timeoutMs": 5000}
```

- **Caller:** only the app is answered, identified by the LS2 application
  id, then the sender service name, then webos-service's `message.sender`;
  a lookup that throws counts as empty.
  An application id or `message.sender` must be `com.1010010.iptv`,
  alone or with WAM's `" <pid>"` suffix; only a sender service name may
  also be `com.1010010.iptv-<digits>`, since another app's id can end
  in `-<digits>`. Any other caller gets `denied` without a request being
  made, and the service logs the denial with the caller's id, every digit
  replaced by `N`, and which lookup supplied it.
- **URL:** `http:` and `https:` only.
- **Headers:** the same set the app passes to `com.webos.media/load`: every
  header the playlist parser kept, minus hop-by-hop, framing, and routing
  headers (`Host`, `Connection`, `Content-Length`, `Transfer-Encoding`,
  `Proxy-*`, and the like) and `Accept-Encoding`. Names must be RFC 7230
  tokens and values free of CR, LF, and NUL; at most 32 headers. Cookie and
  Authorization never go over https, as on the Luna path, and never follow
  a redirect to another origin.
- **User-Agent:** Node.js sends none of its own, and many origins refuse a
  request without one, so the app adds the TV's `navigator.userAgent`
  when the channel declares no User-Agent (matched case-insensitively).
- **URL credentials:** a `user:password@` in the URL is sent as Basic
  auth under the Cookie rule: over http only, on the first request and
  same-origin redirects. An Authorization header the channel declares
  takes precedence. The `url` in the answer never carries them.
- **Redirects:** 301, 302, 303, 307, and 308, at most 5, http and https
  only.
- **Limits:** `timeoutMs` (default 5000, at most 10000) covers the whole
  redirect chain; `maxBytes` (at most 1 MiB) caps the decoded body.
- **Encoding:** gzip and deflate bodies are decoded; a leading UTF-8 BOM
  is dropped.

Success returns `{returnValue: true, status, url, text}`, where `url` is the
final URL after redirects; the app resolves relative URIs against it.
Failure returns `{returnValue: false, errorCode, errorText}`, plus `status`
when a response arrived. `errorCode` is one of `bad_url`, `denied`,
`timeout`, `too_large`, `too_many_redirects`, `network`, `decode`, or
`http_NNN`. The service logs only the outcome and the status or error code,
never the URL, headers, or body.

## Loopback proxy

The proxy plays a header channel in Local proxy mode by sending its
headers on every manifest and segment the page's own players request
(`bundled-service/src/proxy/`, `src/services/proxy-service.ts`). When the
app uses it, how sessions are kept and reopened, and its security model
are in [HTTP header playback](http-header-playback.md#local-proxy); this
section is the service contract.

Request (`openProxy`):

```json
{"url": "http://host/a.m3u8", "headers": {"Referer": "http://host/", "User-Agent": "Agent 1"}}
```

Success returns `{returnValue: true, url, token}`; failure returns
`{returnValue: false, errorCode, errorText}` with `errorCode` `bad_url`,
`denied`, `blocked` (a loopback upstream), or `unavailable` (the server
could not bind). `touchProxy {token}` marks the session used and returns
`{returnValue: true, alive, lastStatus, manifestStatus, cookies}`, the
last upstream status of any request and of a manifest (0 before the
first) and the cookies the session's jar refused, counted by `https`,
`domain`, `malformed`, and `cap`
([cookie rules](http-header-playback.md#cookies)). `closeProxy
{token}` returns `{returnValue: true, closed, cookies}`. Callers are
checked as for `fetchManifest`.

- **Server:** `127.0.0.1` only, on an ephemeral port, started on the
  first `openProxy` and closed 30 s after its last session ends. The
  service holds a `proxyKeepAlive` activity from the first session until
  that close. The socket timeout is off.
- **Sessions:** a 128-bit random hex token names one stream's URL and
  headers. A session ends on `closeProxy`, after 2 minutes without a
  request or touch, or when a ninth opens: at most 8 are kept, and the
  oldest idle one goes first, then the oldest streaming one.
- **URL:** `http://127.0.0.1:<port>/p/<token>/<http|https>/<host[:port]><path>?<query>`.
  The upstream path stays intact, so a relative URI resolves under the
  proxy even where the rewriter left it alone. Userinfo and fragments
  are dropped.
- **Upstreams:** a loopback upstream (`127.0.0.0/8`, `::1`, `0.0.0.0`,
  and their mapped forms) fails `openProxy` with `blocked`; a request
  or redirect that reaches one, by name or resolved address, gets 403.
  LAN addresses stay allowed.
- **Requests:** GET, HEAD, and OPTIONS only (OPTIONS answers the CORS
  preflight and allows `Range`); every response carries
  `Access-Control-Allow-Origin: *` and exposes `Content-Length`,
  `Content-Range`, and `Accept-Ranges`. A `Host` other than
  `127.0.0.1:<port>` or `localhost:<port>` gets 403; an unknown or
  expired token gets 404.
- **Headers:** the channel's headers go upstream, sanitized as for
  `fetchManifest`; when the channel sets no User-Agent, the app supplies
  the TV's, as for `fetchManifest`. Cookie, Authorization, and URL credentials
  go only to the session's own origin and never over https; another origin
  gets the rest. Of the client's headers only `Range`, `If-Range`, and
  `Accept` (when the channel sets none) pass; its cookies never do.
  Hop-by-hop headers are dropped both ways, and upstream `Set-Cookie`
  never reaches the client. Cookies the session's jar stored are added
  to matching requests ([cookie rules](http-header-playback.md#cookies)).
- **Redirects:** followed in the service, at most 5, under the
  `fetchManifest` rules.
- **Manifests:** a 200 GET whose type or body is an HLS playlist
  (`#EXTM3U`) or an MPD (`<MPD`) is read whole (at most 4 MiB; gzip and
  deflate decoded) and rewritten against its final URL; a body whose
  first 1 KiB is only whitespace streams through. HLS: URI lines
  and every `URI="…"` attribute (`EXT-X-MEDIA`, `EXT-X-MAP`, `EXT-X-KEY`,
  `EXT-X-I-FRAME-STREAM-INF`, `EXT-X-SESSION-KEY`, …); `data:`, `skd:`, and
  other non-http URIs stay. DASH: `BaseURL`, `Location`, and
  `PatchLocation`; absolute or root-relative `SegmentTemplate@media` and
  `@initialization`, `SegmentURL@media`, and `Initialization@sourceURL`,
  with `$…$` identifiers kept. A `../` above the upstream root stops at
  the root (RFC 3986), never climbing into the proxy's own path. After a
  redirect an MPD without a top-level `BaseURL` gains one, so relative
  segments resolve against the final URL. License URLs (`dashif:laurl`,
  `ms:laurl`, `clearkey:Laurl`) are left alone; license requests keep their
  usual path.
- **Segments:** streamed with backpressure, passing status,
  `Content-Type`, `Content-Length`, `Content-Range`, and `Accept-Ranges`.
  At most 6 upstream requests run per origin, the rest queue. No
  response headers within 10 s gives 504, a body that stalls upstream
  for 30 s ends (time spent waiting on a paused client does not count),
  and a network error gives 502. A client that disconnects aborts
  the upstream request.
- **Logging:** never URLs, headers, or bodies. One line per session when
  it ends, with why it ended and its request, byte, status-class, abort,
  and rewrite counts; a bind failure is a warning.

### Running it on a desktop

Off the TV (no `webos-service`) the service starts the proxy at once on
`IPTV_PROXY_PORT` (default 47390) and adds loopback control routes:
`POST /open` with the `openProxy` JSON body, answering
`{returnValue, url, token}` (400 on failure), and `POST /touch` and
`POST /close` with `{token}`. They take the same `Host` check, accept an
`Origin` only from `localhost` or `127.0.0.1`, and are never served on
webOS. `IPTV_PROXY_ALLOW_LOOPBACK=1` lets the proxy reach an upstream on
this machine (other than itself), as the E2E server is. How to run the
desktop preview against it is in
[HTTP header playback](http-header-playback.md#desktop-preview).

## Aspect ratio

The webOS video plane ignores CSS (`object-fit`, transforms), so the
player menu's Aspect Ratio sets the TV's own per-app setting instead:
`com.webos.settingsservice/setSystemSettings` with category
`aspectRatio`, the app's id as `app_id`, and key `arcPerApp`. The web
app's identity gets `Access denied` from settingsservice, and so does
reading it, so the app calls the service's `setAspectRatio`, which sends
the request on an anonymous palmbus handle.

| Menu | `arcPerApp` | Picture |
|---|---|---|
| Auto | `original` | The stream's own shape |
| 16:9 | `16x9` | Stretched to 16:9 |
| 4:3 | `4x3` | Stretched into a centered 4:3 box |
| Zoom | `allDirZoom` | The TV's 4-way zoom: uniform, edges cropped |

The TV also lists `vertZoom` (vertical stretch only) and hides
`full_wide`, `32x9`, `32x12`, and `twinZoom`; the service accepts only
the four values above. The zoom amount (`allDirZoomHRatio` /
`allDirZoomVRatio`, 0–15, default 12) is left to the TV's menu.

### When the app writes

The TV keeps a single `arcPerApp` value for the app. It persists after
the app exits, and the user can change it from the TV's menu. The
per-channel records say what each channel wants, not who set the value
now on the TV, so `iptv_aspect_dirty` records whether the app set it.
The app writes only:

- a remembered ratio, when it differs from the last value the app wrote;
- `original` on a channel without one, and only while
  `iptv_aspect_dirty` says the current value is the app's;
- any pick from the player menu, which always writes and shows a toast
  on failure.

Tuning in replaces a ratio the user set in the TV's menu only on a
channel with a remembered ratio, or while `iptv_aspect_dirty` is set,
when it writes `original` once; the app cannot read `arcPerApp` to tell.
Reset App keeps `iptv_aspect_dirty`, since the TV keeps the ratio.
On the settingsservice route, after a `denied`, `bad_value`, `no_bus`,
or `settings_failed` failure, tuning in stops writing for the session
(the flag stays) until a menu pick succeeds; a tune-in made meanwhile is
applied once that pick succeeds. Any other failure (`timeout`,
`superseded`, `bus_error`, an unreachable service, or another Luna
error) is retried on the next tune-in. The app gives up on a request the
service has not answered in 7 s and treats it as `timeout`. Failures are
logged as `event=player.aspect_failed reason=…` once per reason per
session.

### videooutput fallback

webOS 26+ refuses `arcPerApp` to every identity, the anonymous handle
included, while still answering other settingsservice keys. When
settingsservice answers a write with a refusal (`Access denied`, not
permitted or allowed, an unknown method, or not supported), the service
logs `event=player.aspect.fallback backend=videooutput
reason=settings_denied|settings_unsupported` once and, for the rest of its
life, sends every write to `com.webos.service.videooutput` on the same
anonymous handle instead; the TV is never probed by version. A timeout, a
broken bus, or a malformed reply is not a refusal: it fails that write
and the next one tries settingsservice again.

videooutput shapes one media at a time, so the app sends its current media
and picture box with each write: `mediaId` is the media's own id (a Luna
pipeline's id on the Luna path), and `display` is `"full"` or the preview
box in the app's 1920x1080 space. The service reads `getStatus` before
each write and acts only on the connected video whose `appId` is the app's
and whose `context` is exactly that `mediaId`; it never touches another
app's video or a global sink. The source size comes from that status row,
not from the page. It then sends `display/setDisplayWindow` with `context`:

| Menu | Request |
|---|---|
| Auto | `fullScreen: true`, or the preview box as `displayOutput`; no input rectangles, which drops an earlier crop |
| 16:9, 4:3 | `displayOutput` the largest centered 16:9 or 4:3 box inside the picture's box, `fullScreen: false`, both inputs the full source |
| Zoom | The Auto picture enlarged by a third: `sourceInput` the centered part of the source that still fits the box (even pixels), `originalInput` the full source; full screen when that fills the screen, else a centered `displayOutput` |

`originalInput` and `sourceInput` are always sent together, since
videooutput rejects either one alone. The fallback's zoom amount is fixed;
the TV menu's zoom strength applies only to the settingsservice route.

The app (`src/services/aspect-ratio.ts`) keeps both routes. On the
settingsservice route nothing changes: the value persists across media and
`iptv_aspect_dirty` behaves as above. Once a reply carries
`backend: "videooutput"`, the app instead writes the channel's ratio
again for each new media once it reaches its metadata (or starts playing),
on every source size change, and on every preview or full-screen layout
change, skipping a write identical to the last one sent. Each of these
writes only after the page has painted the change (two animation frames;
a burst of changes restarts the wait and writes the latest picture once):
the TV moves the picture to the video's new box or source size after the
paint, with the native and the Luna path alike, and drops any crop as it
does, so an earlier write would be undone. Until then a menu pick or any
other write uses the picture as last painted. An Auto media the
app never cropped is left alone. While the app owns a media's window, the
Luna path's own `setDisplayWindow` placement is skipped, so routine
layouts cannot undo the crop, and once the app gives the window back the
next placement is always sent; the legacy route keeps that placement
unchanged. A videooutput write never sets `iptv_aspect_dirty`, since the
TV setting was not written.

A write that reaches the service before the media is connected answers
`video_pending` with `backend: "videooutput"`. That is expected, not a
failure: a menu pick shows no toast, nothing is logged, and the app writes
again when the media is ready. Any other failure on this route
(`video_failed` when videooutput refuses the window or the status read,
`bus_error`, `timeout`) is logged once per reason and toasted on a menu
pick. A pending or failed write keeps its place as the last one sent, so a
routine relayout (the live preview's runs every second) does not resend
it; instead the app retries it at most three times, a second apart. The
media's `loadedmetadata` or `playing` event sends a write that missed once
more with fresh retries, and so does a menu pick; a write that landed is
not resent. A different media, size, box, or mode writes at once,
including one that changed, or a new load that started, while the first
reply was still to say which route the service takes. A new
load drops the retries left, and a videooutput reply for the last load's
media no longer counts toward the new one.

### Service queue

The service writes one value at a time: a request that arrives while one
is in flight waits, a newer one replaces it (the replaced one answers
`superseded`), and a write not answered in 5 s, across all of its
settingsservice and videooutput steps, is canceled before the next goes
out; a late answer to a canceled step is ignored. A palmbus handle that
throws, answers with anything but a JSON object (both `bus_error`), or
lets a write time out is dropped, and the next write builds a new one.
Request: `{ "value": "allDirZoom" }`, optionally with `"mediaId": "m1"` and
`"display": "full"` or `{ "x": 960, "y": 100, "width": 800, "height": 450 }`
(rounded and clipped to the 1920x1080 canvas); reply: `{ "returnValue": true,
"value": … }` (plus `"backend": "videooutput"` on that route) or
`returnValue: false` with `errorCode` `denied`, `bad_value`,
`bad_display`, `no_bus`, `timeout`, `superseded`, `bus_error`,
`settings_failed`, `video_pending`, or `video_failed`. A reply from the
videooutput route, success or failure, carries `backend: "videooutput"`.

## Setup phone page

The phone page (`bundled-service/src/phone-page/`, which
`scripts/build-phone-page.mjs` builds into one HTML file beside `lan/server.js`)
is dedicated to initial and ongoing M3U/XMLTV setup. It shows:

- a four-digit pairing prompt when opened without a valid `?token=…`;
- a language picker matching the app's 11 UI locales;
- currently configured sources (with enable/disable and remove controls);
- an **Add playlist** form (`playlist` action: `name`, `url`);
- a **Manual XMLTV sources** editor (`manual-epg-sources` action: ordered list
  of `{url, playlistIds}` entries).

`SetupState` and `SetupActionPayload` live in `shared/setup.ts`:

- `playlist`: `{ type: 'playlist', name, url }`
- `manual-epg-sources`: `{ type: 'manual-epg-sources', sources }`
- `remove-source`: `{ type: 'remove-source', sourceId }`
- `set-source-enabled`: `{ type: 'set-source-enabled', sourceId, enabled }`

Text from the TV reaches the page only through `textContent`.

## Event-driven updates

When a phone submits a setup change, the TV updates within milliseconds. There
is **no background polling**.

A successful `POST /setup-actions` calls `onChange('setup-changed')`, which
notifies active `serviceEvents` subscribers. `SetupClient` consumes pending
actions, updates `StorageService`, publishes a sanitized `/setup-state`
snapshot, acknowledges each action, and reloads data. `manual-epg-sources`
carries the complete ordered list so priority and playlist scope change
atomically. The phone waits for that acknowledgement before showing “Saved on
TV”. Missing `enabled` fields default to enabled for backward compatibility.

The TV also publishes state after the setup server starts and after local
Settings changes. Setup actions remain in an in-memory queue until the TV
acknowledges them.

## Setup authorization

The setup token is 128 random bits, saved as `.setup-token` in the data
directory so it survives service restarts. The four-digit pairing code is
regenerated per service process. `/info` is loopback-only, so only the TV app
can obtain the tokenized setup URL for the QR code and the pairing code for
browsers opening the short root URL manually.

Pairing attempts count before the code is checked: five failures from one
client lock it out for one minute, and the 21st from any clients closes `/pair`
for a minute that doubles each time up to an hour (`event=pairing.locked`).
**Reset pairing** reopens it. A valid code does not count, ten quiet minutes
clear the count, a lock-free hour resets the cooldown to one minute, a client
quiet for one minute starts over, and a clock set back never lengthens a lock.
`/pair` refuses a request whose `Origin` is another site, and only loopback
answers carry `Access-Control-Allow-Origin: *`. Every request must name the TV
by its address, `localhost`, a single-label name, or a local suffix
(`.local`, `.lan`, `.home`, `.home.arpa`, `.internal`, `.localdomain`), so a
public domain re-pointed at the TV (DNS rebinding) is refused.

The phone page keeps the token in `localStorage` and strips it from the address
bar. A `403` for the active token switches to another saved token if available,
otherwise prompts for the pairing code again.

**Reset pairing** in Settings asks first, then calls `/pair/reset`, replacing
the token and pairing code and invalidating every paired phone. When the new
token cannot be saved it removes the old one; if that fails too it answers
`500`.

The server tries the saved `.lan-port` first, then `16888`, `13579`, and
`19999`, falling back to an ephemeral port if all are refused
(`event=lan.port_taken`). All preferred ports sit below Linux's ephemeral range
(32768+).

## On-demand lifecycle

Port 16888 stays closed during boot and normal playback, and does **not**
auto-start on `visibilitychange -> visible`. `BundledServiceLifecycle`
(`src/services/bundled-service-lifecycle.ts`) calls `getDevMode()` standalone
at boot without binding the HTTP listener.

The HTTP server starts only when the user presses **Start phone setup** in
**Settings -> Sources**, and stops automatically when:

- the user presses **Stop setup server**;
- the user leaves Settings;
- the app moves to the background (`visibilitychange -> hidden`);
- the 10-minute idle timer (`SETUP_SERVER_IDLE_MS`) fires; or
- the `serviceEvents` subscription drops for 10 seconds (`event=lan.idle_stop`,
  for example after `ares-launch --close`).

The service process itself stays alive across stop/start cycles — only the
HTTP server and `keepAlive` activity are torn down. Luna respawns the process
on demand when needed (such as a dev-mode reminder alert at air time, which
opens no LAN port).
