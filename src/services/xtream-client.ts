import { FetchTextError, fetchLimitedText } from '../utils/fetch-helper';
import { xtreamPlayerApi, type XtreamCredentials } from '../utils/xtream-url';
import { createLogger } from '../utils/logger';
import { CONFIG } from '../config';
import { runAppWorkerTask } from '../workers/app-worker-client';

function programmeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (text.length === 4 && !text.endsWith('=')) return text;
  if (text.length < 4 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return text;
  try {
    const binary = atob(text);
    if (btoa(binary) !== text) return text;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    for (let i = 0; i < decoded.length; i++) {
      const code = decoded.charCodeAt(i);
      if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)) return text;
    }
    return decoded.trim();
  } catch {
    return text;
  }
}

function panelFlag(value: unknown): boolean | null {
  const flag = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (flag === 1 || flag === true || flag === '1' || flag === 'true') return true;
  if (flag === 0 || flag === false || flag === '0' || flag === 'false') return false;
  return null;
}

function outputFormats(value: unknown): string[] {
  const values = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [];
  const formats: string[] = [];
  for (const entry of values) {
    if (typeof entry !== 'string') continue;
    const format = entry.trim().toLowerCase();
    if (format && formats.indexOf(format) < 0) formats.push(format);
  }
  return formats;
}

function timestampMs(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  let timestamp = NaN;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const number = Number(text);
    timestamp = number < 1e12 ? number * 1000 : number;
  } else if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    timestamp = Date.parse(text);
  }
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
}

function timestampSeconds(value: unknown): number {
  return Math.floor((timestampMs(value) ?? 0) / 1000);
}

function categoryId(value: unknown): string {
  if (typeof value === 'string') return value.trim() ? value : '';
  return typeof value === 'number' ? String(value) : '';
}

function categoryIds(source: Record<string, unknown>): string[] {
  const ids: string[] = [];
  const primary = categoryId(source.category_id);
  if (primary) ids.push(primary);
  if (Array.isArray(source.category_ids)) {
    for (const value of source.category_ids) {
      const id = categoryId(value);
      if (id && ids.indexOf(id) < 0) ids.push(id);
    }
  }
  return ids;
}

const log = createLogger('Xtream');

// Account check is an interactive "verify these credentials" call, so fail fast.
const ACCOUNT_INFO_TIMEOUT = 15000;
// Catalog calls can be large; use the default network timeout.
const CATALOG_TIMEOUT = 30000;

export type XtreamRequestErrorCode =
  | 'cancelled'
  | 'timeout'
  | 'too_large'
  | 'invalid_json'
  | 'request_failed';

export class XtreamRequestError extends Error {
  constructor(
    public readonly code: XtreamRequestErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'XtreamRequestError';
  }
}

export function isXtreamRequestCancelled(err: unknown): boolean {
  return err instanceof XtreamRequestError && err.code === 'cancelled';
}

/** Account status from the portal's `user_info`, normalized for display. */
export interface XtreamAccountInfo {
  /** False = the panel reached us but rejected the credentials (`auth: 0`). */
  auth: boolean;
  status: string;
  /** Unix seconds, or null for an unlimited/non-expiring account. */
  expiresAt: number | null;
  maxConnections: number;
  activeConnections: number;
  allowedOutputFormats: string[];
}

export interface XtreamLiveStream {
  isAdult?: boolean;
  streamId: string;
  name: string;
  icon: string;
  epgChannelId: string;
  categoryId: string;
  /** `category_id` plus any extra ids from a panel's `category_ids` array. */
  categoryIds: string[];
  directSource: string;
  directExactOnly?: boolean;
  archive: boolean;
  archiveDurationDays: number;
}

export interface XtreamLiveCatalogResult {
  available: boolean;
  streams: XtreamLiveStream[];
}

export interface XtreamLiveCategory {
  isAdult?: boolean;
  id: string;
  name: string;
  parentId: string;
}

export interface XtreamServerClock {
  timeZone: string;
  offsetMinutes: number | null;
}

export interface XtreamArchiveListing {
  start: number;
  stop: number;
  hasArchive: boolean | null;
  title?: string;
  description?: string;
}

function parseListings(data: unknown, streamId: string): XtreamArchiveListing[] | null {
  const raw = record(data)?.epg_listings;
  if (!Array.isArray(raw)) return null;
  const listings: XtreamArchiveListing[] = [];
  for (const row of asArray(raw)) {
    const listedId = toStr(row.stream_id).trim();
    if (listedId && listedId !== streamId) continue;
    const start = timestampSeconds(row.start_timestamp);
    const stop = timestampSeconds(row.stop_timestamp);
    if (!start || stop <= start || stop > 8640000000000) continue;
    const item: XtreamArchiveListing = { start, stop, hasArchive: panelFlag(row.has_archive) };
    const title = programmeText(row.title);
    if (title) {
      item.title = title;
      item.description = programmeText(row.description);
    }
    listings.push(item);
  }
  return listings;
}

function toNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function toStr(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function mapFetchError(err: unknown): XtreamRequestError {
  if (err instanceof XtreamRequestError) return err;
  if (err instanceof FetchTextError) {
    if (err.code === 'aborted') {
      return new XtreamRequestError('cancelled', 'Xtream request was cancelled');
    }
    if (err.code === 'timeout') {
      return new XtreamRequestError('timeout', 'Xtream request timed out');
    }
    if (err.code === 'too_large') {
      return new XtreamRequestError('too_large', 'Xtream response exceeded its size limit');
    }
  }
  return new XtreamRequestError('request_failed', 'Xtream request failed');
}

function diagnosticEndpoint(url: string): string {
  try {
    return new URL(url).searchParams.get('action') || 'account_info';
  } catch {
    return 'unknown';
  }
}

function logRequestFailure(
  url: string,
  error: XtreamRequestError,
  timeout: number,
  maxBytes: number,
): void {
  if (error.code === 'cancelled') return;
  log.warn(
    'Xtream request failed',
    'event=xtream.request.failed',
    `endpoint=${diagnosticEndpoint(url)}`,
    `code=${error.code}`,
    `timeoutMs=${timeout}`,
    `limitBytes=${maxBytes}`,
  );
}

async function fetchJsonValue(
  url: string,
  timeout: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<unknown> {
  let text: string;
  try {
    text = await fetchLimitedText(url, maxBytes, timeout, signal);
  } catch (err) {
    throw mapFetchError(err);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new XtreamRequestError('invalid_json', 'Xtream response was not valid JSON');
  }
}

async function fetchJsonStrict(
  url: string,
  timeout: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    return await fetchJsonValue(url, timeout, maxBytes, signal);
  } catch (err) {
    if (err instanceof XtreamRequestError) logRequestFailure(url, err, timeout, maxBytes);
    throw err;
  }
}

export interface XtreamLiveStreamsRequest {
  url: string;
  timeout: number;
  maxBytes: number;
  /** Names the load for xtream.live-streams.cancel. */
  token?: string;
}

export interface XtreamLiveStreamsResponse extends XtreamLiveCatalogResult {
  failure?: XtreamRequestErrorCode;
}

const liveStreamsLoads = new Map<string, AbortController>();
let nextLiveStreamsToken = 1;

export function cancelLiveStreamsCatalog(token: string): void {
  liveStreamsLoads.get(token)?.abort();
}

/** Worker side of `getLiveStreamsResult`: never throws, so the main thread logs. */
export async function loadLiveStreamsCatalog(
  request: XtreamLiveStreamsRequest,
): Promise<XtreamLiveStreamsResponse> {
  const { token } = request;
  const abort = token ? new AbortController() : null;
  if (token && abort) liveStreamsLoads.set(token, abort);
  try {
    const value = await fetchJsonValue(request.url, request.timeout, request.maxBytes, abort?.signal);
    return { available: Array.isArray(value), streams: parseLiveStreams(value) };
  } catch (err) {
    return {
      available: false,
      streams: [],
      failure: err instanceof XtreamRequestError ? err.code : 'request_failed',
    };
  } finally {
    if (token) liveStreamsLoads.delete(token);
  }
}

export type XtreamClockFailure = XtreamRequestErrorCode | 'no_server_info';

export interface XtreamServerClockResult {
  clock: XtreamServerClock | null;
  failure?: XtreamClockFailure;
}

/** Worker side of `getServerClock`: never throws or logs, so the page logs why. */
export async function loadServerClockResult(
  creds: XtreamCredentials,
  signal?: AbortSignal,
): Promise<XtreamServerClockResult> {
  let data: unknown;
  try {
    data = await fetchJsonValue(
      xtreamPlayerApi(creds),
      ACCOUNT_INFO_TIMEOUT,
      CONFIG.XTREAM.ACCOUNT_MAX_BYTES,
      signal,
    );
  } catch (err) {
    return {
      clock: null,
      failure: err instanceof XtreamRequestError ? err.code : 'request_failed',
    };
  }
  const clock = serverClockFrom(data);
  return clock ? { clock } : { clock: null, failure: 'no_server_info' };
}

async function loadServerClock(
  creds: XtreamCredentials,
  signal?: AbortSignal,
): Promise<XtreamServerClock | null> {
  return serverClockFrom(await fetchJson(
    xtreamPlayerApi(creds),
    ACCOUNT_INFO_TIMEOUT,
    CONFIG.XTREAM.ACCOUNT_MAX_BYTES,
    signal,
  ));
}

function serverClockFrom(data: unknown): XtreamServerClock | null {
  if (!data || typeof data !== 'object') return null;
  const server = (data as { server_info?: unknown }).server_info;
  if (!server || typeof server !== 'object') return null;
  const record = server as Record<string, unknown>;
  return {
    timeZone: toStr(record.timezone),
    offsetMinutes: parseServerOffset(record),
  };
}

// Tolerant metadata callers model unsupported endpoints as null/empty.
// Cancellation still propagates to the request owner.
async function fetchJson(
  url: string,
  timeout: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    return await fetchJsonStrict(url, timeout, maxBytes, signal);
  } catch (err) {
    if (isXtreamRequestCancelled(err)) throw err;
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

// Coerce an unknown JSON value to an array of plain objects (empty if not an array).
function asArray(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    : [];
}

function parseLiveStreams(value: unknown): XtreamLiveStream[] {
  const streams: XtreamLiveStream[] = [];
  for (const stream of asArray(value)) {
    const streamId = toStr(stream.stream_id);
    if (!streamId) continue;
    const primary = categoryId(stream.category_id);
    const item: XtreamLiveStream = {
      streamId,
      name: toStr(stream.name),
      icon: toStr(stream.stream_icon),
      epgChannelId: toStr(stream.epg_channel_id),
      categoryId: primary,
      categoryIds: Array.isArray(stream.category_ids) ? categoryIds(stream) : primary ? [primary] : [],
      directSource: toStr(stream.direct_source),
      archive: panelFlag(stream.tv_archive) === true,
      archiveDurationDays: Math.max(0, toNumber(stream.tv_archive_duration)),
    };
    if (panelFlag(stream.is_adult)) item.isAdult = true;
    streams.push(item);
  }
  return streams;
}

function parseServerOffset(server: Record<string, unknown>): number | null {
  const timestamp = timestampSeconds(server.timestamp_now);
  const timeNow = toStr(server.time_now);
  const match = timeNow.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!timestamp || !match) return null;
  const wallClockAsUtc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] || 0),
  );
  return Math.round((wallClockAsUtc - timestamp * 1000) / 60000);
}

/** A per-account handle over the Xtream `player_api.php` JSON endpoint. Flat
 *  composition (no inheritance); catalog methods grow on the same factory. */
export function createXtreamClient(creds: XtreamCredentials) {
  return {
    /** Account status, or null when the panel is unreachable / returns non-JSON. */
    async getAccountInfo(signal?: AbortSignal): Promise<XtreamAccountInfo | null> {
      const data = await fetchJson(
        xtreamPlayerApi(creds),
        ACCOUNT_INFO_TIMEOUT,
        CONFIG.XTREAM.ACCOUNT_MAX_BYTES,
        signal,
      ) as { user_info?: Record<string, unknown> } | null;
      const u = data?.user_info;
      if (!u) return null;
      return {
        auth: panelFlag(u.auth) === true,
        status: typeof u.status === 'string' ? u.status : '',
        expiresAt: timestampSeconds(u.exp_date) || null,
        maxConnections: toNumber(u.max_connections),
        activeConnections: toNumber(u.active_cons),
        allowedOutputFormats: outputFormats(u.allowed_output_formats),
      };
    },

    async getLiveStreams(signal?: AbortSignal): Promise<XtreamLiveStream[]> {
      return parseLiveStreams(await fetchJson(
        xtreamPlayerApi(creds, 'get_live_streams'),
        CATALOG_TIMEOUT,
        CONFIG.XTREAM.CATALOG_MAX_BYTES,
        signal,
      ));
    },

    async getLiveStreamsResult(signal?: AbortSignal): Promise<XtreamLiveCatalogResult> {
      const url = xtreamPlayerApi(creds, 'get_live_streams');
      const maxBytes = CONFIG.XTREAM.CATALOG_MAX_BYTES;
      // A 50k-stream catalog parses for seconds on a TV; keep it off the UI
      // thread. A cancel stops the worker's download and frees the caller.
      if (typeof Worker !== 'undefined') {
        const cancelled = (): XtreamRequestError =>
          new XtreamRequestError('cancelled', 'Xtream request was cancelled');
        if (signal?.aborted) throw cancelled();
        const token = signal ? `live-${String(nextLiveStreamsToken++)}` : undefined;
        const task = runAppWorkerTask('xtream.live-streams', {
          url,
          timeout: CATALOG_TIMEOUT,
          maxBytes,
          ...(token ? { token } : {}),
        });
        let onAbort = (): void => undefined;
        const aborted = new Promise<never>((_, reject) => {
          onAbort = () => {
            if (token) runAppWorkerTask('xtream.live-streams.cancel', { token }).catch(() => undefined);
            reject(cancelled());
          };
          signal?.addEventListener('abort', onAbort);
        });
        let result: XtreamLiveStreamsResponse | null = null;
        try {
          result = await (signal ? Promise.race([task, aborted]) : task);
        } catch (err) {
          if (isXtreamRequestCancelled(err)) throw err;
          // The worker itself broke, not the request: retry on this thread.
          log.warn('Xtream live catalog worker failed', 'event=xtream.live_catalog.worker_failed', err);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
        if (result) {
          if (result.failure) {
            logRequestFailure(
              url,
              new XtreamRequestError(result.failure, 'Xtream request failed'),
              CATALOG_TIMEOUT,
              maxBytes,
            );
          }
          return { available: result.available, streams: result.streams };
        }
      }
      try {
        const value = await fetchJsonStrict(
          url,
          CATALOG_TIMEOUT,
          maxBytes,
          signal,
        );
        return {
          available: Array.isArray(value),
          streams: parseLiveStreams(value),
        };
      } catch (err) {
        if (isXtreamRequestCancelled(err)) throw err;
        return { available: false, streams: [] };
      }
    },

    async getLiveCategories(signal?: AbortSignal): Promise<XtreamLiveCategory[]> {
      const arr = asArray(await fetchJson(
        xtreamPlayerApi(creds, 'get_live_categories'),
        CATALOG_TIMEOUT,
        CONFIG.XTREAM.CATEGORY_MAX_BYTES,
        signal,
      ));
      return arr
        .map((category) => ({
          ...(panelFlag(category.is_adult) ? { isAdult: true } : {}),
          id: categoryId(category.category_id),
          name: toStr(category.category_name),
          parentId: categoryId(category.parent_id),
        }))
        .filter(category => category.id !== '');
    },

    getServerClock(signal?: AbortSignal): Promise<XtreamServerClock | null> {
      return loadServerClock(creds, signal);
    },

    async getShortEpg(streamId: string, signal?: AbortSignal): Promise<XtreamArchiveListing[] | null> {
      return parseListings(await fetchJson(
        xtreamPlayerApi(creds, 'get_short_epg', { stream_id: streamId, limit: CONFIG.XTREAM.SHORT_EPG_LIMIT }),
        CATALOG_TIMEOUT,
        CONFIG.XTREAM.DETAIL_MAX_BYTES,
        signal,
      ), streamId);
    },

    async getArchiveListings(
      streamId: string,
      signal?: AbortSignal,
    ): Promise<XtreamArchiveListing[] | null> {
      const request = (action: string): Promise<unknown> => fetchJson(
        xtreamPlayerApi(creds, action, { stream_id: streamId }),
        CATALOG_TIMEOUT,
        CONFIG.XTREAM.DETAIL_MAX_BYTES,
        signal,
      );
      const listings = parseListings(await request('get_simple_data_table'), streamId);
      // Some legacy panels shipped `date` instead of Xtream's `data` action spelling.
      return listings ?? parseListings(await request('get_simple_date_table'), streamId);
    },
  };
}

export type XtreamClient = ReturnType<typeof createXtreamClient>;
