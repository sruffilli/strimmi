// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyTheme } from './theme-service';

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = '';
  delete document.documentElement.dataset.theme;
  document.documentElement.removeAttribute('data-overlay-blur');
});

describe('theme service', () => {
  it('applies valid built-in themes and falls back to default for unknown ids', () => {
    applyTheme('ember');
    expect(document.documentElement.dataset.theme).toBe('ember');
    applyTheme('custom-gone');
    expect(document.documentElement.dataset.theme).toBe('midnight');
  });
});

describe('first-paint script', () => {
  const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
  const run = () => new Function(script)();

  it('applies the stored theme without injecting custom theme rules', () => {
    localStorage.setItem('iptv_theme', JSON.stringify('ember'));
    run();
    expect(document.documentElement.dataset.theme).toBe('ember');
    expect(document.getElementById('custom-theme-rules')).toBeNull();
  });
});
