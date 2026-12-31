import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrast, ensureContrast, frostedOsdInk } from './custom-theme';
import { THEMES } from './themes';

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const mainCss = strip(readFileSync(join(process.cwd(), 'css/main.css'), 'utf8'));
const themesCss = strip(readFileSync(join(process.cwd(), 'css/themes.css'), 'utf8'));

function decls(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

function accentOf(id: string): string {
  const vars = decls(/:root\s*\{([^}]*)\}/.exec(mainCss)![1]);
  for (const m of themesCss.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1].includes(`[data-theme="${id}"]`)) Object.assign(vars, decls(m[2]));
  }
  const resolve = (v: string): string => v.replace(/var\((--[\w-]+)\)/g, (_, n: string) => resolve(vars[n] ?? ''));
  return resolve(vars['--accent'] ?? '');
}

describe('Frosted OSD ink', () => {
  it('keeps each preset readable over black video, including at minimum overlay opacity', () => {
    for (const theme of THEMES) {
      const accent = accentOf(theme.id);
      expect(contrast(frostedOsdInk(accent), '#cdcfd1'), theme.id).toBeGreaterThanOrEqual(4.5);
      expect(contrast(frostedOsdInk(accent, 60), '#abacae'), theme.id).toBeGreaterThanOrEqual(4.5);
    }
    expect(frostedOsdInk('#271533')).toBe('#271533');
  });
});

describe('ensureContrast', () => {
  it('keeps the hue while moving away from the background', () => {
    const fixed = ensureContrast('#ffcc00', '#ffffff', 4.5);
    expect(contrast(fixed, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(fixed).not.toBe('#000000');
  });
});
