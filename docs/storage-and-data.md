# Storage and Data Management

The app keeps your setup and viewing state on the TV so it can reopen quickly
and remember where you left off. It separates important user data from
downloaded data that can be recreated.

## What is stored

| Data | Examples | Where it is kept | Removed by Clear Cache? |
| --- | --- | --- | --- |
| Setup and preferences | M3U playlist and manual EPG sources, theme, language, text size, time zone, HTTP header mode, last channel | Small app-private browser storage (`localStorage`) | No |
| Personal data | Favorites, reminders, channel order and names, hidden channels, parental controls, Recently Watched, catch-up progress, audio and subtitle choices, aspect ratio and quality picks | App-private database on the TV (`IndexedDB`) | No |
| Downloaded cache | Parsed playlists, program guides, stream MIME hints, channel health results, search index | App-private database on the TV (`IndexedDB`) | Yes |
| Service state | `.setup-token` and `.lan-port` for the on-demand LAN setup server | Private data directory owned by the bundled service | No |

## Implementation architecture

The persistence layer has four modules with separate responsibilities:

```mermaid
flowchart LR
  subgraph App["Browser app"]
    direction LR
    UI["UI components"]
    Storage["StorageService"]
    UserData["idb-user-data"]
    Producers["Cache producers<br/>Playlist / EPG / Stream MIME<br/>Channel health / Search index"]
    Cache["idb-cache<br/>TTL / LRU / budgets"]
    Database["idb-database<br/>schema / transactions"]
    Reminders["ReminderService"]
    Setup["SetupClient"]

    UI --> Storage
    UI --> Producers
    Storage --> UserData
    Producers --> Cache
    UserData --> Database
    Cache --> Database
    Reminders --> Storage
  end

  Local["localStorage<br/>sources / preferences<br/>last selection / DVR windows"]

  subgraph IDB["IndexedDB: iptv (DB_VERSION = 8)"]
    direction TB
    UserStores["Active user stores<br/>favorites / reminders / channel-state<br/>playback-progress / recently-watched / parental-control"]
    CacheStores["Active cache stores<br/>playlist / EPG / stream MIME<br/>channel health / search index"]
  end

  Activity["Activity Manager<br/>reminder schedules"]
  Service["Bundled IPTV service<br/>Luna methods / on-demand LAN HTTP"]
  Files["Service files<br/>.setup-token / .lan-port"]
  Device["Phone or computer"]

  Storage --> Local
  Database --> UserStores
  Database --> CacheStores
  Reminders -->|create / cancel| Activity
  Setup <-->|Luna| Service
  Activity -->|scheduled callback| Service
  Service --> Files
  Device -->|HTTP over LAN| Service
```

- `src/services/storage-service.ts` is the application-facing facade. It keeps
  user data in memory so existing getters remain synchronous.
- `src/services/idb-user-data.ts` owns durable, non-evictable user records and
  serializes their writes.
- `src/services/idb-cache.ts` owns disposable records, byte accounting,
  expiration, LRU access times, budgeting, and eviction.
- `src/services/idb-database.ts` owns the shared IndexedDB schema, connection,
  requests, and transaction completion (`DB_VERSION = 8`).
- `bundled-service/src/lan/` runs in the separate Node service because the
  webOS browser sandbox cannot listen on the LAN. `setup/` owns phone setup
  state and actions.

### localStorage

Small boot-critical values retain the `iptv_` prefix. `StorageService` values
use JSON encoding; the logger's standalone `iptv_log_level` key is a raw string.
Active keys:

| Key | Type | Stored content | Classification |
| --- | --- | --- | --- |
| `iptv_playlists` | `PlaylistEntry[]` | Stable id, display name, source URL/type, and enabled flag | Configuration |
| `iptv_manual_epg_sources` | `ManualEpgSource[]` | Manually configured XMLTV URLs in order, each with the playlist ids it applies to (empty for all) | Configuration |
| `iptv_last_channel` | `{ index, key?, stream?, exact? }` | Last played channel: its array index, stable channel key, stream hash (URL with rotating tokens dropped, plus headers and DRM options), and exact hash (URL as written). Autoplay resolves exact, then stream, then key, then index | Navigation state |
| `iptv_show_hidden_channels` | `boolean` | Whether normal lists reveal hidden channels in a dimmed state | Preference |
| `iptv_auto_play` | `boolean` | Whether startup automatically plays the selected channel | Preference |
| `iptv_auto_av_resync` | `boolean` | Whether live demuxed HLS streams run one silent flush seek when initial A/V PTS skew is detected (default `true`) | Preference |
| `iptv_live_reconnect_attempts` | `number` | Live channel reconnection limit (0–5, or unlimited) | Preference |
| `iptv_number_entry_osd_timeout_ms` | `number` | Timeout for direct channel-number entry OSD | Preference |
| `iptv_player_osd_timeout_ms` | `number` | Auto-hide timeout for the player OSD | Preference |
| `iptv_playlist_refresh_interval_hours` | `number` | Channel-list refresh interval: 0 (off), 1, 3, 6, 12, or 24 hours; default 6 | Preference |
| `iptv_epg_refresh_interval_hours` | `number` | Program-guide refresh interval: 0 (off), 1, 3, 6, 12, or 24 hours; default 6 | Preference |
| `iptv_locale` | `string` | Explicit interface locale or `system` | Preference |
| `iptv_theme` | `string` | Selected built-in theme id (17 themes) | Preference |
| `iptv_text_size` | `string` | Selected text-scale id (`80` to `150`) | Preference |
| `iptv_animation_mode` | `essential \| reduced \| full` | Animation profile; Essential disables costly motion | Preference |
| `iptv_overlay_style` | `dark \| frosted` | Player OSD/sidebar/menu glass style | Preference |
| `iptv_tz_mode` | `device \| feed` | Which time zone displays EPG times | Preference |
| `iptv_video_quality` | `auto \| highest \| max2160 \| max1440 \| max1080 \| max720 \| lowest` | Default video quality every stream starts with unless it has its own pick; default `auto` | Preference |
| `iptv_header_playback` | `off \| luna \| proxy` | HTTP header playback mode; default `luna` (Media service) | Preference |
| `iptv_channel_cycle_mode` | `global \| active` | CH+/CH- zap scope | Preference |
| `iptv_aspect_dirty` | `true` (absent when clear) | The app left a non-`original` TV aspect ratio that it has not restored; Reset App keeps it | Playback state |
| `iptv_luna_window_unsupported` | `string` | User agent where `getForegroundAppInfo` returned `Unknown method` | Playback state |
| `iptv_live_dvr_windows` | `Record<string, { length, at }>` | Known live DVR window lengths per channel (7-day TTL, 250-entry cap) | Playback state |
| `iptv_epg_tz_offset` | `number \| null` | Last known feed offset in minutes east of UTC | Small derived state |
| `iptv_epg_offsets` | `Record<string, number>` | User time correction in minutes, keyed by EPG source URL | Preference |
| `iptv_parental_throttle` | `ParentalPinThrottle` | Failed PIN attempt backoff across restarts | Security state |
| `iptv_log_level` | `string` | Optional runtime logger threshold used by diagnostics | Developer preference |

If a localStorage write reports quota exhaustion, `StorageService` evicts
derived playlist and stream-MIME data and retries once. A second failure is
reported as `persistence.local.write.failed`; it is not silently treated as a
successful save.

### IndexedDB schema

The database is named `iptv` at `DB_VERSION = 8`. webOS already isolates
IndexedDB by application origin, so object-store names do not repeat the
`iptv_` prefix.

All stores created in `DB_VERSION = 8` remain in `src/services/idb-database.ts`
so existing installs upgrade cleanly without a destructive schema migration.
Dormant legacy stores (`watchlist`, `online-sub-picks`, `catalog-cache`,
`subtitle-cache`, and `llm-cache`) stay in the schema unused by Strimmi's UI.

#### User-data stores

| Object store | Key examples | Additional indexes | Contents |
| --- | --- | --- | --- |
| `favorites` | `favorite:<channel-key>` | None | Stable channel keys |
| `reminders` | `reminder:<channel-key>\|<start-ms>` | None | Channel key/name, EPG source URL, program title, start/stop milliseconds, answered flag; `updatedAt` is the start time |
| `channel-state` | `custom:meta` | None | Customization version, channel/group order, and user-created group keys |
| `channel-state` | `custom:channel:<channel-key>` | None | Optional renamed display name, destination group, and hidden flag |
| `channel-state` | `custom:group:<group-key>` | None | Optional renamed group name and hidden flag |
| `channel-state` | `audio:<channel-key>` | None | Preferred audio rendition name and language |
| `channel-state` | `subtitle:<channel-key>` | None | Explicit off state or preferred subtitle name/language/CC mode |
| `channel-state` | `offset:<channel-key>` | None | Subtitle timing adjustment in seconds |
| `channel-state` | `aspect:<channel-key>` | None | Aspect ratio other than Auto: `16x9`, `4x3`, or `zoom` |
| `channel-state` | `quality:<channel-key>` | None | A stream's own Video quality pick: `auto`, `tier:<height>:<bandwidth>`, or `tier:<width>x<height>:<bandwidth>` (MSE) |
| `playback-progress` | `catchup:<channel-key>\|<program-start>` | `expiresAt`, `updatedAt` | EPG source URL, program start/stop, title/description/icon snapshot, position, completion, update time, and computed expiry |
| `playback-progress` | `channel-resume:<channel-key>` | `updatedAt` | Position, duration, and update time for a playlist channel that plays a finite media file; capped to the newest 50 |
| `recently-watched` | `live:<channel-key>` | `updatedAt` | Channel key and last-confirmed watch time; capped to 30 live entries |
| `parental-control` | `config` | None | Parental control enabled flag, PIN hash/salt, and locked channel/group rules |
| `user-meta` | — | None | Internal metadata store cleared on Reset App |

Every user store uses `key` as its key path. The common record shape is:

```ts
interface UserDataRecord<T> {
  key: string;
  value: T;
  scope?: string;
  updatedAt?: number;
  expiresAt?: number;
}
```

These stores are not included in cache accounting and are never passed to the
eviction algorithm.

#### Cache stores

| Object store | Key path | Indexes | Contents |
| --- | --- | --- | --- |
| `playlist-cache` | `key` | `expiresAt`, `lastAccessedAt` | Key `combined-v6`: playlist-source signature, derived EPG sources, timestamp, and chunk and channel counts. A small first chunk holds ready-to-render channels; later chunks flatten common fields. Eviction removes chunks with the head |
| `epg-cache` | `url` | `expiresAt`, `lastAccessedAt` | Parsed XMLTV channels, aliases/icons, programs, feed offset, channel filter, and timestamp (`epg-packed-v3`). Catch-up IDs remain sparse |
| `stream-mime-cache` | `key` | `expiresAt`, `lastAccessedAt` | Normalized provider route mapped to detected MIME and probe time; accounted and evicted in the `catalog` category |
| `channel-health-cache` | `key` | `expiresAt`, `lastAccessedAt` | Per-channel healthy, suspect, or unavailable status from the latest stream check |
| `search-index-cache` | `key` | `expiresAt`, `lastAccessedAt` | Folded Search text keyed by source store, key, timestamp, and index format (`search` format 6 in `idb-schema.ts`). Clearing a source store removes its indexes |
| `cache-meta` | `category` | None | `{bytes, entries, updatedAt}` per category and `total` |

Cache payloads use a shared envelope:

```ts
interface CacheFields {
  cacheCategory: 'playlist' | 'epg' | 'catalog' | 'subtitle' | 'health' | 'search' | 'ai';
  createdAt: number;
  updatedAt: number;
  lastAccessedAt: number;
  expiresAt: number | null;
  byteSize: number;
}
```

`byteSize` is the UTF-8 size of the serialized JSON record when `TextEncoder`
is available. It is an accounting estimate, not IndexedDB's internal on-disk
allocation.

Record mutations and their `cache-meta` changes commit in the same IndexedDB
transaction. Cache mutations pass through one promise chain so concurrent
updates cannot apply byte deltas to stale metadata. If metadata is missing or
predates this envelope, the app scans the cache stores and rebuilds it.

The combined playlist uses key `combined-v6` and an FNV-1a signature of the
configured playlist JSON, so a source edit invalidates an unrelated cached
playlist.

### Cache freshness

| Category | Refresh setting | Read behavior |
| --- | --- | --- |
| Playlist | Off, 1, 3, 6, 12, or 24 hours; default 6 | Requires the current cache key, a matching source signature, and non-empty channels. Startup uses a matching cache at any age; overdue caches refresh in the background. Unchanged content renews only refresh, access, and expiry times |
| Program guide | Off, 1, 3, 6, 12, or 24 hours; default 6 | Each source retains its own timestamp and last refresh time. Unchanged content updates only refresh, access, and expiry times. Off stops periodic refresh while still allowing a missing or invalid source to download once |
| Stream MIME probe | 7 days | Expired reads become misses; participates in `catalog` LRU and accounting |
| Channel health result | 30 days | Expired results are discarded; a new health check replaces results for checked channels |
| Search index | 7 days | Used only while its source record's key, timestamp, and format match; otherwise rebuilt from the source record while idle |

Reads update eviction order in memory for the current record version only.
They do not write to storage.

### Refresh scheduling

The two refresh settings live under **Settings → System**. `CONFIG` provides
their defaults (`DEFAULT_PLAYLIST_REFRESH_INTERVAL_MS` and
`DEFAULT_EPG_REFRESH_INTERVAL_MS`, both 6 hours). Off stops periodic refresh
while still allowing a missing guide cache to populate. Only a cold cache blocks
startup on a channel-list download; an overdue cache displays first and
refreshes in the background.

An incomplete automatic channel-list refresh keeps the previous complete list
instead of publishing partial data. **Refresh All Data** remains available in
Off mode; it reloads enabled channel sources and forces configured guide
sources to refresh.

Source URLs are stored in the app's private webOS storage. They are isolated
from other normal TV apps, without an extra app-level encryption layer.

### Program guide size limit

One guide parse keeps at most `CONFIG.EPG.MAX_RETAINED_PROGRAMMES` programs
(120,000), so a large channel count cannot exhaust TV memory. Past the limit
the guide keeps programs nearest the present: currently airing programs first,
then others weighted so ended programs count `CONFIG.EPG.RETAINED_PAST_WEIGHT`
(2) times as far.

A guide that hit the limit logs `event=epg.budget.exhausted` and is shown but
not cached. It refetches on its refresh schedule, when channel selection
changes, or `CONFIG.EPG.TRUNCATED_REFRESH_LEAD_MS` (1 hour) before its kept
window expires, no sooner than `CONFIG.EPG.TRUNCATED_REFRESH_MIN_MS` (2 hours)
after the previous fetch.

## Cache size and the displayed budget

Open **Settings -> System** to see the managed cache total and its breakdown,
alongside the soft cache budget:

```text
budget = min(floor(reportedQuota * 0.7), 1 GiB)
```

On webOS 24+ (Chromium 108+), the quota comes from `navigator.storage.estimate()`.
For example, a quota of about 150 MiB gives a budget of 105 MiB. If no quota is
reported, Settings shows `—`, and cleanup and Search index storage wait for
webOS to reject a write.

The displayed total covers only the managed cache. Settings, personal records,
browser-managed HTTP image caches, and bundled-service files are excluded.

## Automatic cleanup

Cleanup begins when the cache would exceed a budget grounded in a reported
quota, or when overall app storage approaches 80% of that quota. Expired
entries go first, then least-recently-used entries in priority order:

1. Expired entries.
2. Search indexes (`search`).
3. Subtitles (`subtitle`, dormant).
4. AI (`ai`, dormant).
5. Catalog / stream MIME (`catalog`).
6. Program guides (`epg`).
7. Parsed playlists (`playlist`), only after webOS rejects a write.

A Search index never causes other data to be removed: it replaces older
indexes of the same source and is skipped when it would take more than 10%
(`CONFIG.SEARCH.INDEX_BUDGET_SHARE`) of the remaining budget.

More precisely:

```text
cacheOver  = currentManagedCache + incomingDelta - softBudget
originOver = reportedOriginUsage + incomingDelta - 80% of reportedQuota
required   = max(cacheOver, originOver)
```

When `required` is positive, cleanup removes `required` plus the larger of
4 MiB (or 10% of the budget when smaller) and 10% of the incoming delta. A
native `QuotaExceededError` triggers a fallback pass that prunes the incoming
record size plus 4 MiB and retries once.

## Clear Cache and Reset App

### Clear Cache

**Clear Cache** removes downloaded and processed data, including cached channel
health results. It keeps:

- Playlist and EPG source settings
- App preferences
- Favorites and reminders
- Parental controls
- Channel customization
- Recently Watched and catch-up progress
- Audio, subtitle, aspect ratio, and quality choices

### Reset App

**Reset App** permanently removes the app's local setup, personal data, and
managed cache, then restarts at initial setup. It keeps `iptv_aspect_dirty`,
since the TV itself retains the last aspect ratio set via `arcPerApp`.

## Storage outside the browser origin

### Bundled-service data directory

The bundled service keeps its pairing token (`.setup-token`) and last bound
port (`.lan-port`) in the first writable directory in this order
(`bundled-service/src/lan/data-dir.ts`):

```text
WEBOS_UPLOAD_DIR environment override
/media/internal/iptv-uploads
<service-install-directory>/uploads
/tmp/iptv-uploads
```

(The legacy directory names are kept so existing installs retain their pairing
token and port across upgrades.)

### webOS Activity Manager

Every pending reminder also creates a persistent OS activity named:

```text
iptvReminder-<channel-key>-<start-ms>
```

The activity stores its local scheduled time and callback. In Developer Mode
the callback targets the bundled service (`fireReminderAlert`); in retail mode
it targets `createToast`. The authoritative reminder record remains in
IndexedDB. Startup reschedules pending reminders with `replace: true`.

### Browser-managed HTTP cache

Channel logos and normal fetched resources may enter Chromium's HTTP cache.
Clear Cache only clears the app-managed IndexedDB cache. The app does not use
the Cache Storage API, `sessionStorage`, or cookies for its own persistence.

## Write ordering and recovery

Changes appear immediately in the interface and are queued for durable storage.
`idb-user-data` serializes all writes through `writeChain`, preserving call
order even when a prior operation rejects.

The app flushes pending writes when it moves to the background and before an
explicit exit. A failed flush triggers one recovery attempt that replaces all
user-data stores in a single transaction from the current in-memory snapshot.
If recovery still fails, an explicit exit is canceled and a save-failure toast
is shown.

When IndexedDB cannot open, user records fall back to localStorage keys and
restore on the next launch that opens IndexedDB.

### Reset transaction order

1. Clear all cache stores and `cache-meta`.
2. Clear all user-data stores and `user-meta`.
3. Clear `localStorage`, except `iptv_aspect_dirty`.
4. Emit the completion event and reload the app.

If either database clear fails, Settings shows an error and leaves the
remaining local configuration intact.

## Diagnostics

Persistence logs use stable component tags:

| Tag | Responsibility |
| --- | --- |
| `PersistenceDB` | Open, blocked open, and schema upgrade |
| `CacheStorage` | Cache reads, writes, accounting, quota, eviction, and clear |
| `UserDataStorage` | User-record writes, recovery, and clear |
| `StorageService` | localStorage quota handling and facade initialization |
| `App` | Background/exit flush and whole-app reset |

Important records include machine-readable `event=` fields such as
`persistence.cache.budget.exceeded`, `persistence.user.flush.recovered`, and
`persistence.reset.completed`. `scripts/tv.sh diag` reads these events without
parsing prose.
