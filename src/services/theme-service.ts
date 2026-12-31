import { DEFAULT_THEME, DEFAULT_OVERLAY, DEFAULT_TEXT_SIZE, isValidTheme, isValidOverlayStyle, isValidTextSize } from '../config/themes';
import { frostedOsdInk, normalizeHex } from '../config/custom-theme';
import { StorageService } from './storage-service';

// Theme switching is a single attribute write on <html>; the CSS variable
// overrides live in css/themes.css keyed by `[data-theme="<id>"]`.

let frostedInkTheme = '';

export function isKnownTheme(id: string | null | undefined): id is string {
  return isValidTheme(id);
}

function setThemeAttr(id: string | null | undefined): void {
  const root = document.documentElement;
  root.dataset.theme = isValidTheme(id) ? id! : DEFAULT_THEME;
  root.removeAttribute('data-overlay-blur');
}

/** Persisted theme applied to the document root. */
export function applyTheme(id: string): void {
  setThemeAttr(id);
}

/** Temporary preview (no persistence) — used by the Settings picker while the
 *  D-pad moves across swatches. */
export function previewTheme(id: string): void {
  setThemeAttr(id);
}

/** Player overlay glass style → `data-overlay` on the document root; the light
 *  variants live in css/player.css. */
export function applyOverlayStyle(style: string): void {
  const root = document.documentElement;
  root.dataset.overlay = isValidOverlayStyle(style) ? style : DEFAULT_OVERLAY;
  if (root.dataset.overlay !== 'frosted') return;
  const key = root.dataset.theme ?? '';
  if (key === frostedInkTheme) return;
  const accent = normalizeHex(getComputedStyle(root).getPropertyValue('--accent'));
  if (!accent) {
    root.style.removeProperty('--osd-frosted-ink');
    return;
  }
  root.style.setProperty('--osd-frosted-ink', frostedOsdInk(accent));
  frostedInkTheme = key;
}

/** App-wide text size → `data-text-size` on the document root; the
 *  `--font-scale` factors live in css/main.css. Doubles as the Settings live
 *  preview (nothing is persisted here). */
export function applyTextSize(size: string): void {
  document.documentElement.dataset.textSize = isValidTextSize(size) ? size : DEFAULT_TEXT_SIZE;
}

/** Re-assert the stored theme + overlay style on boot (belt-and-suspenders
 *  alongside the inline <head> script that beats the first paint). */
export function initTheme(): void {
  applyTheme(StorageService.getTheme());
  applyOverlayStyle(StorageService.getOverlayStyle());
  applyTextSize(StorageService.getTextSize());
}
