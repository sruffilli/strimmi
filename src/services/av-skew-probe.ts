import { CONFIG } from '../config';

const TS_PACKET_SIZE = 188;
const TS_SYNC_BYTE = 0x47;
const TS_PROBE_BYTES = 4096;
const PTS_CLOCK_HZ = 90000;
const PTS_WRAP_TICKS = 8589934592; // 2^33
const PTS_WRAP_SECONDS = PTS_WRAP_TICKS / PTS_CLOCK_HZ;

export interface DemuxedHlsUrls {
  videoUrl: string;
  audioUrl: string;
}

export interface SharedTsSegments {
  videoSegmentUrl: string;
  audioSegmentUrl: string;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    attrs[match[1]] = match[3] !== undefined ? match[3] : match[2].trim();
  }
  return attrs;
}

function resolveUrl(uri: string, baseUrl: string): string | null {
  try {
    return new URL(uri, baseUrl).href;
  } catch {
    return null;
  }
}

export function extractDemuxedHlsUrls(
  masterText: string,
  masterUrl: string,
): DemuxedHlsUrls | null {
  const cleaned = masterText.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) return null;
  if (!lines.some(line => line.startsWith('#EXT-X-STREAM-INF:'))) return null;

  let chosenAudio: { uri: string; groupId: string; priority: number } | null = null;
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
    if (attrs.TYPE !== 'AUDIO' || !attrs.URI) continue;
    const priority = attrs.DEFAULT === 'YES' ? 3 : attrs.AUTOSELECT === 'YES' ? 2 : 1;
    if (!chosenAudio || priority > chosenAudio.priority) {
      chosenAudio = {
        uri: attrs.URI,
        groupId: attrs['GROUP-ID'] || '',
        priority,
      };
    }
  }
  if (!chosenAudio) return null;

  let firstVariantUri = '';
  let matchedVariantUri = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
    let variantUri = '';
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].startsWith('#')) {
        variantUri = lines[j];
        i = j;
        break;
      }
    }
    if (!variantUri) continue;
    if (!firstVariantUri) firstVariantUri = variantUri;
    if (!matchedVariantUri && chosenAudio.groupId && attrs.AUDIO === chosenAudio.groupId) {
      matchedVariantUri = variantUri;
    }
  }

  const videoUri = matchedVariantUri || firstVariantUri;
  if (!videoUri) return null;

  const videoUrl = resolveUrl(videoUri, masterUrl);
  const audioUrl = resolveUrl(chosenAudio.uri, masterUrl);
  if (!videoUrl || !audioUrl) return null;
  return { videoUrl, audioUrl };
}

function parseMediaPlaylistSegments(text: string): Map<number, string> | null {
  const cleaned = text.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let seq = 0;
  const segments = new Map<number, string>();

  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) return null;
    if (line.startsWith('#EXT-X-MAP:')) return null;
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      if (attrs.METHOD !== 'NONE') return null;
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const parsed = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length).trim(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) seq = parsed;
      continue;
    }
    if (line.startsWith('#')) continue;
    segments.set(seq, line);
    seq += 1;
  }

  return segments;
}

export function pickSharedTsSegment(
  videoPlaylist: string,
  videoBaseUrl: string,
  audioPlaylist: string,
  audioBaseUrl: string,
): SharedTsSegments | null {
  const videoSegments = parseMediaPlaylistSegments(videoPlaylist);
  const audioSegments = parseMediaPlaylistSegments(audioPlaylist);
  if (!videoSegments || !audioSegments) return null;

  let bestSeq = -1;
  videoSegments.forEach((_uri, seq) => {
    if (seq > bestSeq && audioSegments.has(seq)) bestSeq = seq;
  });
  if (bestSeq < 0) return null;

  const videoUri = videoSegments.get(bestSeq)!;
  const audioUri = audioSegments.get(bestSeq)!;
  const videoSegmentUrl = resolveUrl(videoUri, videoBaseUrl);
  const audioSegmentUrl = resolveUrl(audioUri, audioBaseUrl);
  if (!videoSegmentUrl || !audioSegmentUrl) return null;
  return { videoSegmentUrl, audioSegmentUrl };
}

function findTsSyncOffset(bytes: Uint8Array): number {
  const limit = bytes.length - TS_PACKET_SIZE;
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] !== TS_SYNC_BYTE) continue;
    if (i + TS_PACKET_SIZE * 2 < bytes.length) {
      if (bytes[i + TS_PACKET_SIZE] === TS_SYNC_BYTE && bytes[i + TS_PACKET_SIZE * 2] === TS_SYNC_BYTE) {
        return i;
      }
      continue;
    }
    if (i + TS_PACKET_SIZE < bytes.length) {
      if (bytes[i + TS_PACKET_SIZE] === TS_SYNC_BYTE) return i;
      continue;
    }
    if (i === 0) return 0;
  }
  return -1;
}

export function parseFirstTsPts(bytes: Uint8Array, kind: 'video' | 'audio'): number | null {
  const start = findTsSyncOffset(bytes);
  if (start < 0) return null;

  const minStreamId = kind === 'video' ? 0xe0 : 0xc0;
  const maxStreamId = kind === 'video' ? 0xef : 0xdf;

  for (let pos = start; pos + TS_PACKET_SIZE <= bytes.length; pos += TS_PACKET_SIZE) {
    if (bytes[pos] !== TS_SYNC_BYTE) break;
    const pusi = (bytes[pos + 1] & 0x40) !== 0;
    const pid = ((bytes[pos + 1] & 0x1f) << 8) | bytes[pos + 2];
    const afc = (bytes[pos + 3] >>> 4) & 0x03;
    if (!pusi || pid === 0 || pid === 0x1fff || (afc & 1) === 0) continue;

    let payload = pos + 4;
    if ((afc & 2) !== 0) {
      if (payload >= pos + TS_PACKET_SIZE) continue;
      payload += 1 + bytes[payload];
    }

    const packetEnd = pos + TS_PACKET_SIZE;
    if (payload + 14 > packetEnd) continue;
    if (bytes[payload] !== 0x00 || bytes[payload + 1] !== 0x00 || bytes[payload + 2] !== 0x01) {
      continue;
    }

    const streamId = bytes[payload + 3];
    if (streamId < minStreamId || streamId > maxStreamId) continue;

    const ptsDtsFlags = (bytes[payload + 7] >>> 6) & 0x03;
    if ((ptsDtsFlags & 2) === 0) continue;
    if (bytes[payload + 8] < 5) continue;

    const b0 = bytes[payload + 9];
    const b1 = bytes[payload + 10];
    const b2 = bytes[payload + 11];
    const b3 = bytes[payload + 12];
    const b4 = bytes[payload + 13];

    // Float arithmetic avoids signed 32-bit overflow from `<< 29` on 33-bit PTS.
    const ticks =
      ((b0 & 0x0e) * 0x20000000)
      + (b1 * 0x400000)
      + ((b2 & 0xfe) * 0x4000)
      + (b3 * 0x80)
      + (b4 >>> 1);
    return ticks / PTS_CLOCK_HZ;
  }

  return null;
}

export function ptsSkewSeconds(videoPts: number, audioPts: number): number {
  const diff = Math.abs(videoPts - audioPts) % PTS_WRAP_SECONDS;
  return Math.min(diff, PTS_WRAP_SECONDS - diff);
}

async function readFirstBytes(resp: Response, limit: number): Promise<Uint8Array> {
  const body = resp.body;
  if (!body || typeof body.getReader !== 'function') {
    const declared = Number(resp.headers?.get('content-length') || 0);
    if (!Number.isFinite(declared) || declared > limit) return new Uint8Array(0);
    const bytes = new Uint8Array(await resp.arrayBuffer());
    return bytes.length > limit ? bytes.subarray(0, limit) : bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.length) continue;
      const take = Math.min(value.length, limit - total);
      chunks.push(take === value.length ? value : value.subarray(0, take));
      total += take;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function fetchTextBounded(url: string, signal: AbortSignal): Promise<string | null> {
  const resp = await fetch(url, { signal });
  if (!resp.ok) return null;
  const bytes = await readFirstBytes(resp, CONFIG.PLAYER.MANIFEST_MAX_BYTES);
  if (!bytes.length) return null;
  return new TextDecoder().decode(bytes);
}

async function fetchSegmentHead(url: string, signal: AbortSignal): Promise<Uint8Array | null> {
  const resp = await fetch(url, {
    headers: { Range: `bytes=0-${String(TS_PROBE_BYTES - 1)}` },
    signal,
  });
  if (!resp.ok) return null;
  const bytes = await readFirstBytes(resp, TS_PROBE_BYTES);
  return bytes.length ? bytes : null;
}

export async function probeDemuxedHlsAvSkew(
  masterText: string,
  masterUrl: string,
  signal: AbortSignal,
): Promise<number | null> {
  if (signal.aborted) return null;
  const urls = extractDemuxedHlsUrls(masterText, masterUrl);
  if (!urls) return null;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort);
  const timer = setTimeout(
    () => controller.abort(),
    CONFIG.PLAYER.AUTO_RESYNC_PROBE_TIMEOUT_MS,
  );

  try {
    const [videoPlaylist, audioPlaylist] = await Promise.all([
      fetchTextBounded(urls.videoUrl, controller.signal),
      fetchTextBounded(urls.audioUrl, controller.signal),
    ]);
    if (controller.signal.aborted || !videoPlaylist || !audioPlaylist) return null;

    const shared = pickSharedTsSegment(videoPlaylist, urls.videoUrl, audioPlaylist, urls.audioUrl);
    if (!shared) return null;

    const [videoBytes, audioBytes] = await Promise.all([
      fetchSegmentHead(shared.videoSegmentUrl, controller.signal),
      fetchSegmentHead(shared.audioSegmentUrl, controller.signal),
    ]);
    if (controller.signal.aborted || !videoBytes || !audioBytes) return null;

    const videoPts = parseFirstTsPts(videoBytes, 'video');
    const audioPts = parseFirstTsPts(audioBytes, 'audio');
    if (videoPts === null || audioPts === null) return null;

    return ptsSkewSeconds(videoPts, audioPts);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
