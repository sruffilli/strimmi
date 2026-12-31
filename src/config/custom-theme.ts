// Color helpers used by theme contrast checks and the frosted player OSD.

const HEX_RE = /^#[0-9a-f]{6}$/i;

export interface Hsl { h: number; s: number; l: number }

export function normalizeHex(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (HEX_RE.test(v)) return v;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v);
  if (rgb) return toHex([+rgb[1], +rgb[2], +rgb[3]]);
  return null;
}

function rgbOf(hex: string): [number, number, number] {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex(rgb: number[]): string {
  return '#' + rgb.map(c => {
    const v = Math.max(0, Math.min(255, Math.round(c))).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

export function toHsl(hex: string): Hsl {
  const [r, g, b] = rgbOf(hex).map(c => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h * 60, s, l };
}

export function fromHsl({ h, s, l }: Hsl): string {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  s = clamp(s);
  l = clamp(l);
  const hue = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return toHex([l * 255, l * 255, l * 255]);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return toHex([channel(hue + 1 / 3) * 255, channel(hue) * 255, channel(hue - 1 / 3) * 255]);
}

export function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map(c => c / 255)
    .map(c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Move `fg` away from `bg` in lightness, keeping its hue, until it reaches
// `ratio`. Falls back to the extreme (black or white) if nothing in between
// passes.
export function ensureContrast(fg: string, bg: string, ratio: number): string {
  if (contrast(fg, bg) >= ratio) return fg;
  const hsl = toHsl(fg);
  const lighter = luminance(bg) < 0.18;
  for (let step = 1; step <= 100; step++) {
    const l = hsl.l + (lighter ? step : -step) / 100;
    if (l < 0 || l > 1) break;
    const candidate = fromHsl({ h: hsl.h, s: hsl.s, l });
    if (contrast(candidate, bg) >= ratio) return candidate;
  }
  return lighter ? '#ffffff' : '#000000';
}

function mix(a: string, b: string, weight: number): string {
  const [x, y] = [rgbOf(a), rgbOf(b)];
  return toHex(x.map((c, i) => c * (1 - weight) + y[i] * weight));
}

export function frostedOsdInk(accent: string, opacity = 75): string {
  // Black video gives the darkest glass. The fade reaches 84% just above the text.
  const alpha = Math.min(0.84, Math.min(1, (opacity + 10) / 100));
  return ensureContrast(accent, mix('#000000', '#f4f6f9', alpha), 4.5);
}
