<div align="center">
  <img src="assets/icon.svg" alt="Strimmi icon">
  <h1>Strimmi</h1>
  <p>A 10-foot, M3U-only live TV fork of <a href="https://github.com/lennylxx/webos-iptv-player">lennylxx/webos-iptv-player</a> for LG webOS TVs, focused on a calm living-room interface, persistent picture-in-picture browsing, and live DVR timeshift.</p>
  <p>
    <a href="#supported-webos-versions"><img src="https://img.shields.io/badge/webOS-4%2B-e6007e?logo=webos&logoColor=white" alt="webOS 4+"></a>
    <a href="https://github.com/sruffilli/strimmi/releases/latest"><img src="https://img.shields.io/github/v/release/sruffilli/strimmi" alt="Latest release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0 license"></a>
  </p>
</div>

Strimmi keeps the Apache-2.0 license from upstream and uses its own package ID (`com.1010010.iptv`) so it installs cleanly alongside `com.lennylxx.iptv` without colliding on Homebrew Channel or overwriting an upstream build. Everything outside M3U live channels, XMLTV program guides, catch-up, and live DVR has been trimmed away to leave a simpler remote-driven app for TV viewing.

## Screenshots

| Guide with live PiP | Live DVR OSD |
| --- | --- |
| ![Guide with live PiP](docs/screenshots/guide-pip.png) | ![Live DVR OSD](docs/screenshots/player-osd-dvr.png) |

| Channel drawer | Player menu |
| --- | --- |
| ![Channel drawer](docs/screenshots/player-drawer.png) | ![Player menu](docs/screenshots/player-menu.png) |

| Settings with live PiP | Search |
| --- | --- |
| ![Settings with live PiP](docs/screenshots/settings-pip.png) | ![Search](docs/screenshots/search.png) |

## What changed from upstream

Upstream packs a lot of features into a dense layout. This fork reworks the UI and narrows the scope around live TV on a physical remote:

- Cinema Obsidian 10-foot UI with solid high-contrast focus inversion, a 20px minimum font size floor, opaque on-TV OSD and drawer backgrounds, a wider 520px player menu, and 100% to 150% text-size layout invariants checked in E2E tests.
- Guide-first navigation with the separate Live tab removed. On startup the app resumes your last channel when available, and pressing Back opens the Timeline Guide with a persistent 480x270 live PiP cutout in the top-right corner. Moving between Guide and Settings keeps the same video stream running without reloading, and the red now indicator sits above program blocks instead of disappearing behind them.
- Live DVR timeshift and remote ergonomics. A local registry tracks live-DVR windows per channel (7-day TTL, 250-entry cap) so past programs in the Guide and Search offer direct start-of-program playback, the OSD adds previous and next program chapter buttons (`|◀` and `▶|`) with a `Start over` label while timeshifting, and D-pad Up/Down open and navigate the OSD controls instead of changing channels. Channel switching stays on CH+/CH- and the channel drawer.
- M3U-only declutter. Xtream Codes accounts, Movies and Series VOD views, AI features, online subtitle search, the alternate Schedule guide layout, the custom theme editor, playback speed, the phone remote, and local `.m3u` uploads are removed. Settings drops from 9 categories down to 6.
- On-demand LAN setup server. Port 16888 stays closed during boot and normal playback. It starts only when you press `Start phone setup` under Settings -> Sources (to enter M3U and XMLTV URLs from a phone or computer) and stops automatically when you stop it, leave Settings, move to the background, or hit the 10-minute idle timer.

## Core features kept from upstream

Playback and platform support stay close to upstream:

- Native webOS `<video>` pipeline with untouched HDR10, HLG, Dolby Vision, and Dolby Atmos passthrough (see [docs/native-vs-hls.js.md](docs/native-vs-hls.js.md) for why this fork avoids hls.js on TV hardware).
- Multiple M3U/M3U8 playlists with automatic deduplication and per-source enable/disable toggles, plus automatic and manual XMLTV guides with per-source time offsets.
- HLS, MPEG-TS, and MPEG-DASH playback, including native PlayReady and on-demand Shaka Widevine/ClearKey paths, plus custom HTTP headers from `#EXTVLCOPT`, `#KODIPROP`, `#EXTHTTP`, or pipe-suffix URLs.
- M3U catch-up (`default`, `append`, `shift`, `archive`, `timeshift`, `vod`, Flussonic, and `xc` formats), seek-bar thumbnail previews, A/V resync, and capped automatic playback recovery.
- Parental controls with PIN locking, program reminders (still scheduled via Luna without keeping port 16888 bound), channel customization (reorder, hide, rename, regroup, favorites, XMLTV mapping, health check), built-in color themes, 80% to 150% text scaling, and 11 UI languages.

## Settings

Open Settings with the Blue key or the Settings tab in the top bar. Categories are trimmed to six:

- General - UI language and parental controls.
- Sources - on-demand phone/computer setup button, M3U playlists, and channel management (health checks, reorder, rename, regroup, hide, XMLTV mapping).
- Program Guide - manual XMLTV URLs, device vs feed time zone, per-source 15-minute time correction, and upcoming reminders.
- Appearance - built-in color themes, text size (80% to 150%), and animation mode.
- Playback - startup auto-play, channel zap scope, default video quality, aspect ratio, OSD timeouts, and error recovery behavior.
- System - background refresh intervals, data refresh, cache cleanup, viewing history reset, and full app reset.

Changes apply on Save Changes and discard on Cancel.

## Remote control mapping

| Key | Player | Channel drawer | Guide (Timeline) |
| --- | --- | --- | --- |
| Up / Down | Open OSD and navigate controls | Navigate channels | Change channel row (keeps time) |
| Left | OSD hidden: open channel drawer, then groups. OSD visible: move focus or rewind | Move toward groups | Previous program or half-hour page |
| Right | OSD hidden: open player menu. OSD visible: move focus or fast-forward | Move toward channels | Next program or half-hour page |
| OK / Enter | Show OSD, pause/resume, confirm seek, or activate focused control | Select channel | Watch live, start from beginning on past DVR programs, or set reminder |
| Back | Step out of panels, hide OSD, or return to Guide with live PiP | Close drawer | Close Guide (or exit app on double Back) |
| Red | Open Guide | Open Guide | Back to now |
| Blue | Open Settings | Open Settings | Open Settings |
| Yellow | Show OSD | Edit channel list | Search guide |
| Green | Toggle favorite (in drawer/menu) | Toggle favorite | - |
| Play / Pause | Pause or resume playback | - | - |
| Rewind / Fast-Forward | Start of program or previous program / go to live edge | - | - |
| CH+ / CH- | Next / previous channel | Next / previous channel | Page 10 channels |
| 0-9 | Direct channel entry | Direct channel entry | - |

Search, Settings, and Reminder Manager use standard D-pad navigation, and Back returns to the previous view.

## Supported webOS versions

The baseline target is webOS 4.0 (Chromium 53). Newer releases ship newer Chromium engines and pass the same Playwright suite.

| webOS version | Released | Chromium engine | Bundled service Node.js | Supported |
| --- | --- | --- | --- | --- |
| webOS 4.x | 2018-2019 | 53 | 0.12.2 | Yes (minimum) |
| webOS 5.0 | 2020 | 68 | 8.12.0 | Yes |
| webOS 6.0 | 2021 | 79 | 8.12.0 | Yes |
| webOS 22 | 2022 | 87 | 12.21.0 | Yes |
| webOS 23 | 2023 | 94 | 12.22.2 | Yes |
| webOS 24 | 2024 | 108 | 16.19.1 | Yes |
| webOS 25 | 2025 | 120 | 16.20.2 | Yes |
| webOS 26 | 2026 | 132 | 20.12.2 | Yes |

webOS 3.x and older (Chromium 38 and earlier) are not supported.

## Install on your TV

Strimmi uses `com.1010010.iptv` in `appinfo.json`, so it installs side by side with upstream `com.lennylxx.iptv` and keeps its own storage and Homebrew Channel updates.

### Developer Mode

1. Download the `.ipk` from the [Releases page](https://github.com/sruffilli/strimmi/releases/latest).
2. Install [Node.js](https://nodejs.org/) (v22+) and `@webos-tools/cli`:

```bash
npm install -g @webos-tools/cli
```

3. Turn on Developer Mode on the TV, note its IP and passphrase, and register it with `ares-cli`:

```bash
ares-setup-device --add tv -i "username=prisoner" -i "host=127.0.0.1" -i "port=9922"
ares-novacom --device tv --getkey
```

4. Install the package:

```bash
ares-install --device tv ./com.1010010.iptv_<version>_all.ipk
```

### Rooted TV with Glasshouse

If your TV runs Glasshouse over SSH, `scripts/deploy-tv.sh` reads the Glasshouse token transiently over SSH (never printed or written locally), uploads and confirms the IPK, closes any stale suspended instance via `luna-send`, and optionally launches the app:

```bash
WEBOS_SSH_KEY=~/.ssh/id_ed25519 ./scripts/deploy-tv.sh <tv-ip> --launch
```

## Development

```bash
npm install
npm run typecheck:all
npm run lint
npm test
npm run test:e2e
```

To lint, build, smoke-test the bundled service, package the `.ipk`, and generate the Homebrew manifest without a global `@webos-tools/cli` install:

```bash
./scripts/package-ipk.sh
```

To run the desktop browser preview (uses HLS.js, mpegts.js, and Shaka on desktop):

```bash
npm run preview
```

It opens at http://localhost:3000.

## Docs

Most upstream deep-dives still apply to the playback engine and storage layout:

- [docs/native-vs-hls.js.md](docs/native-vs-hls.js.md) - why TV playback uses native `<video>` instead of hls.js
- [docs/audio-track-selection.md](docs/audio-track-selection.md) - audio-track switching on the native webOS player
- [docs/hls-subtitles.md](docs/hls-subtitles.md) - in-manifest live HLS subtitles on webOS
- [docs/mpeg-dash.md](docs/mpeg-dash.md) - DASH detection, native PlayReady, Shaka Widevine/ClearKey, and live DVR
- [docs/mpeg-ts.md](docs/mpeg-ts.md) - MPEG-TS playback on webOS
- [docs/http-header-playback.md](docs/http-header-playback.md) - custom Referer, User-Agent, Cookie, and Authorization handling
- [docs/catchup-formats.md](docs/catchup-formats.md) - M3U catch-up attributes and archive URL formats
- [docs/seek-preview.md](docs/seek-preview.md) - seek acceleration and thumbnail preview formats
- [docs/storage-and-data.md](docs/storage-and-data.md) - user data vs disposable cache layout
- [docs/lan-service.md](docs/lan-service.md) - underlying LAN service documentation (note that this fork restricts it to on-demand M3U and XMLTV setup)
- [docs/unsupported-features.md](docs/unsupported-features.md) - webOS platform limits and out-of-scope features

## License and third-party notices

Forked from [lennylxx/webos-iptv-player](https://github.com/lennylxx/webos-iptv-player) and licensed under [Apache-2.0](LICENSE). Third-party software and artwork retain their own licenses, documented in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). Every build copies `LICENSE`, `THIRD_PARTY_NOTICES.txt`, and `licenses/` into `dist/` so notices ship inside the `.ipk`.
