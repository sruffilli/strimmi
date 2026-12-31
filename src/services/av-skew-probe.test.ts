import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  extractDemuxedHlsUrls,
  parseFirstTsPts,
  pickSharedTsSegment,
  probeDemuxedHlsAvSkew,
  ptsSkewSeconds,
} from './av-skew-probe';

function encodePtsBytes(ticks: number): number[] {
  const b0 = 0x21 | ((Math.floor(ticks / 0x40000000) & 0x07) << 1);
  const b1 = Math.floor(ticks / 0x400000) & 0xff;
  const b2 = 0x01 | ((Math.floor(ticks / 0x8000) & 0x7f) << 1);
  const b3 = Math.floor(ticks / 0x80) & 0xff;
  const b4 = 0x01 | ((ticks & 0x7f) << 1);
  return [b0, b1, b2, b3, b4];
}

function makeTsPacket(options: {
  pid?: number;
  pusi?: boolean;
  adaptationLen?: number;
  streamId?: number;
  ptsTicks?: number;
  ptsDtsFlags?: number;
  payloadOnly?: boolean;
}): Uint8Array {
  const packet = new Uint8Array(188);
  packet.fill(0xff);
  const pid = options.pid ?? 0x100;
  const pusi = options.pusi ?? true;
  const hasAdaptation = options.adaptationLen !== undefined;
  const afc = hasAdaptation ? 0x03 : 0x01;

  packet[0] = 0x47;
  packet[1] = (pusi ? 0x40 : 0x00) | ((pid >>> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = (afc << 4) | 0x00;

  let offset = 4;
  if (hasAdaptation) {
    packet[offset] = options.adaptationLen!;
    offset += 1 + options.adaptationLen!;
  }

  if (options.payloadOnly || options.streamId === undefined) {
    return packet;
  }

  packet[offset] = 0x00;
  packet[offset + 1] = 0x00;
  packet[offset + 2] = 0x01;
  packet[offset + 3] = options.streamId;
  packet[offset + 4] = 0x00;
  packet[offset + 5] = 0x00;
  packet[offset + 6] = 0x80;
  const ptsDtsFlags = options.ptsDtsFlags ?? (options.ptsTicks !== undefined ? 0x02 : 0x00);
  packet[offset + 7] = ptsDtsFlags << 6;
  packet[offset + 8] = 5;
  const ptsBytes = encodePtsBytes(options.ptsTicks ?? 0);
  for (let i = 0; i < 5; i++) packet[offset + 9 + i] = ptsBytes[i];
  return packet;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('extractDemuxedHlsUrls', () => {
  it('extracts SuperTennis-style demuxed video and audio playlists', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Italiano",LANGUAGE="it",DEFAULT=YES,AUTOSELECT=YES,URI="audio/index.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,AUDIO="audio"',
      'video/1080p.m3u8',
    ].join('\n');

    expect(extractDemuxedHlsUrls(master, 'https://cdn.example.com/live/master.m3u8')).toEqual({
      videoUrl: 'https://cdn.example.com/live/video/1080p.m3u8',
      audioUrl: 'https://cdn.example.com/live/audio/index.m3u8',
    });
  });

  it('prefers DEFAULT=YES, then AUTOSELECT=YES, then first audio URI', () => {
    const withDefault = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="alt",NAME="Alt",AUTOSELECT=YES,URI="alt.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Main",DEFAULT=YES,URI="main.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO="alt"',
      'v_alt.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000,AUDIO="main"',
      'v_main.m3u8',
    ].join('\n');

    expect(extractDemuxedHlsUrls(withDefault, 'http://host/hls/master.m3u8')).toEqual({
      videoUrl: 'http://host/hls/v_main.m3u8',
      audioUrl: 'http://host/hls/main.m3u8',
    });

    const withAutoselect = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="g1",NAME="First",URI="first.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="g2",NAME="Auto",AUTOSELECT=YES,URI="auto.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1000',
      'v_only.m3u8',
    ].join('\n');

    expect(extractDemuxedHlsUrls(withAutoselect, 'http://host/hls/master.m3u8')).toEqual({
      videoUrl: 'http://host/hls/v_only.m3u8',
      audioUrl: 'http://host/hls/auto.m3u8',
    });
  });

  it('returns null for muxed HLS and non-master playlists', () => {
    const muxed = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Default",DEFAULT=YES',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000,AUDIO="a"',
      'index.m3u8',
    ].join('\n');
    expect(extractDemuxedHlsUrls(muxed, 'http://host/master.m3u8')).toBeNull();

    const media = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-MEDIA-SEQUENCE:10',
      '#EXTINF:6.0,',
      'seg10.ts',
    ].join('\n');
    expect(extractDemuxedHlsUrls(media, 'http://host/video.m3u8')).toBeNull();
  });
});

describe('pickSharedTsSegment', () => {
  it('picks the latest shared sequence number across aligned and offset playlists', () => {
    const video = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:100',
      '#EXTINF:6,',
      'v100.ts',
      '#EXTINF:6,',
      'v101.ts',
      '#EXTINF:6,',
      'v102.ts',
    ].join('\n');
    const audio = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:99',
      '#EXTINF:6,',
      'a99.ts',
      '#EXTINF:6,',
      'a100.ts',
      '#EXTINF:6,',
      'a101.ts',
    ].join('\n');

    expect(
      pickSharedTsSegment(video, 'http://cdn/v/list.m3u8', audio, 'http://cdn/a/list.m3u8'),
    ).toEqual({
      videoSegmentUrl: 'http://cdn/v/v101.ts',
      audioSegmentUrl: 'http://cdn/a/a101.ts',
    });
  });

  it('returns null for encrypted, fMP4, or disjoint playlists', () => {
    const plain = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:4,\nseg1.ts\n';
    const aes = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:4,\nseg1.ts\n';
    const cmap = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:4,\nseg1.m4s\n';
    const noneKey = '#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:4,\na1.ts\n';
    const disjoint = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:50\n#EXTINF:4,\na50.ts\n';

    expect(pickSharedTsSegment(aes, 'http://h/v.m3u8', plain, 'http://h/a.m3u8')).toBeNull();
    expect(pickSharedTsSegment(plain, 'http://h/v.m3u8', cmap, 'http://h/a.m3u8')).toBeNull();
    expect(pickSharedTsSegment(plain, 'http://h/v.m3u8', disjoint, 'http://h/a.m3u8')).toBeNull();
    expect(pickSharedTsSegment(plain, 'http://h/v.m3u8', noneKey, 'http://h/a.m3u8')).toEqual({
      videoSegmentUrl: 'http://h/seg1.ts',
      audioSegmentUrl: 'http://h/a1.ts',
    });
  });
});

describe('parseFirstTsPts', () => {
  it('parses video 0xE0 and audio 0xC0 PTS, skipping PAT, null packets, and adaptation fields', () => {
    const pat = makeTsPacket({ pid: 0x0000, streamId: 0xe0, ptsTicks: 90000 });
    const nullPkt = makeTsPacket({ pid: 0x1fff, streamId: 0xe0, ptsTicks: 90000 });
    const videoPkt = makeTsPacket({ pid: 0x100, adaptationLen: 7, streamId: 0xe0, ptsTicks: 100 * 90000 });
    const audioPkt = makeTsPacket({ pid: 0x101, adaptationLen: 5, streamId: 0xc0, ptsTicks: Math.round(98.02 * 90000) });

    const videoStream = concatBytes([new Uint8Array([0xde, 0xad, 0xbe, 0xef]), pat, nullPkt, videoPkt, makeTsPacket({ payloadOnly: true })]);
    const audioStream = concatBytes([audioPkt, makeTsPacket({ payloadOnly: true })]);

    expect(parseFirstTsPts(videoStream, 'video')).toBeCloseTo(100, 4);
    expect(parseFirstTsPts(audioStream, 'audio')).toBeCloseTo(98.02, 4);
    expect(parseFirstTsPts(videoStream, 'audio')).toBeNull();
  });

  it('handles 33-bit PTS values above 2^31 without signed integer overflow', () => {
    const bigTicks = 0x180000000 + 123456; // 6442574400 (> 2^32)
    const pkt = concatBytes([
      makeTsPacket({ pid: 0x100, streamId: 0xe0, ptsTicks: bigTicks }),
      makeTsPacket({ pid: 0x100, payloadOnly: true }),
    ]);

    expect(parseFirstTsPts(pkt, 'video')).toBeCloseTo(bigTicks / 90000, 4);
  });

  it('returns null for garbage bytes', () => {
    const garbage = new Uint8Array(512);
    garbage.fill(0xaa);
    expect(parseFirstTsPts(garbage, 'video')).toBeNull();
  });
});

describe('ptsSkewSeconds', () => {
  it('computes normal skew and handles 33-bit wraparound', () => {
    const wrap = 8589934592 / 90000;
    expect(ptsSkewSeconds(100.0, 98.02)).toBeCloseTo(1.98, 4);
    expect(ptsSkewSeconds(0.25, wrap - 1.73)).toBeCloseTo(1.98, 4);
  });
});

describe('probeDemuxedHlsAvSkew', () => {
  const MASTER = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="IT",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,AUDIO="a"',
    'video.m3u8',
  ].join('\n');
  const VIDEO_LIST = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:4,\nv10.ts\n';
  const AUDIO_LIST = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:4,\na10.ts\n';

  it('fetches 206 Range heads and returns the measured skew', async () => {
    const vBytes = concatBytes([
      makeTsPacket({ pid: 0x100, streamId: 0xe0, ptsTicks: 100 * 90000 }),
      makeTsPacket({ pid: 0x100, payloadOnly: true }),
    ]);
    const aBytes = concatBytes([
      makeTsPacket({ pid: 0x101, streamId: 0xc0, ptsTicks: Math.round(98.02 * 90000) }),
      makeTsPacket({ pid: 0x101, payloadOnly: true }),
    ]);

    const seenRanges: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('video.m3u8')) return new Response(VIDEO_LIST, { status: 200 });
      if (url.endsWith('audio.m3u8')) return new Response(AUDIO_LIST, { status: 200 });
      const range = new Headers(init?.headers).get('Range') ?? '';
      seenRanges.push(range);
      const body = url.endsWith('v10.ts') ? vBytes : aBytes;
      return new Response(body as Uint8Array<ArrayBuffer>, { status: 206 });
    }));

    const skew = await probeDemuxedHlsAvSkew(
      MASTER,
      'http://cdn.example.com/live/master.m3u8',
      new AbortController().signal,
    );
    expect(skew).toBeCloseTo(1.98, 4);
    expect(seenRanges).toEqual(['bytes=0-4095', 'bytes=0-4095']);
  });

  it('cancels the stream reader after 4 KB when a server ignores Range and sends 200', async () => {
    const vHead = concatBytes([
      makeTsPacket({ pid: 0x100, streamId: 0xe0, ptsTicks: 50 * 90000 }),
      makeTsPacket({ pid: 0x100, payloadOnly: true }),
      makeTsPacket({ pid: 0x100, payloadOnly: true }),
    ]);
    const aHead = concatBytes([
      makeTsPacket({ pid: 0x101, streamId: 0xc0, ptsTicks: Math.round(48.02 * 90000) }),
      makeTsPacket({ pid: 0x101, payloadOnly: true }),
      makeTsPacket({ pid: 0x101, payloadOnly: true }),
    ]);

    let cancelCount = 0;

    function infinite200(first: Uint8Array): Response {
      let pulls = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          if (pulls === 1) {
            const chunk = new Uint8Array(2048);
            chunk.fill(0xff);
            chunk.set(first, 0);
            controller.enqueue(chunk);
          } else {
            const filler = new Uint8Array(4096);
            filler.fill(0xff);
            controller.enqueue(filler);
          }
        },
        cancel() {
          cancelCount += 1;
        },
      });
      return new Response(stream, { status: 200 });
    }

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('video.m3u8')) return new Response(VIDEO_LIST, { status: 200 });
      if (url.endsWith('audio.m3u8')) return new Response(AUDIO_LIST, { status: 200 });
      return infinite200(url.endsWith('v10.ts') ? vHead : aHead);
    }));

    const skew = await probeDemuxedHlsAvSkew(
      MASTER,
      'http://cdn.example.com/live/master.m3u8',
      new AbortController().signal,
    );
    expect(skew).toBeCloseTo(1.98, 4);
    expect(cancelCount).toBe(2);
  });

  it('returns null without throwing when aborted or fetch fails', async () => {
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      probeDemuxedHlsAvSkew(MASTER, 'http://cdn.example.com/live/master.m3u8', aborted.signal),
    ).resolves.toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network down');
    }));
    await expect(
      probeDemuxedHlsAvSkew(MASTER, 'http://cdn.example.com/live/master.m3u8', new AbortController().signal),
    ).resolves.toBeNull();
  });
});
