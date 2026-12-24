import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPLASH_MIN_MS,
  buildSplashHtml,
  resolveSplashMinMs,
} from '../../apps/desktop/src/main/splash';

describe('splash screen', () => {
  it('builds a self-contained splash page with the brand, tagline and logo', () => {
    const html = buildSplashHtml({
      appName: 'ElfSync',
      tagline: 'Your files, quietly kept.',
      logoDataUrl: 'data:image/png;base64,AAAA',
    });
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('ElfSync');
    expect(html).toContain('Your files, quietly kept.');
    expect(html).toContain('data:image/png;base64,AAAA');
    expect(html).toContain('data-testid="splash-screen"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("img-src data:");
    expect(html).not.toContain('<script');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
  });

  it('escapes text placed into the splash page', () => {
    const html = buildSplashHtml({
      appName: '<Elf & "Sync">',
      tagline: "<don't inject>",
      logoDataUrl: 'data:image/png;base64,AAAA',
    });
    expect(html).toContain('&lt;Elf &amp; &quot;Sync&quot;&gt;');
    expect(html).toContain('&lt;don&#39;t inject&gt;');
    expect(html).not.toContain('<Elf & "Sync">');
  });

  it('keeps the minimum display time long enough to avoid a flash in production', () => {
    expect(DEFAULT_SPLASH_MIN_MS).toBeGreaterThanOrEqual(300);
    expect(resolveSplashMinMs({})).toBe(DEFAULT_SPLASH_MIN_MS);
    expect(resolveSplashMinMs({ ELS_TEST_SPLASH_MS: '5000' })).toBe(DEFAULT_SPLASH_MIN_MS);
  });

  it('only honours the test splash delay inside explicit test mode', () => {
    expect(resolveSplashMinMs({ ELS_TEST_MODE: '1' })).toBe(0);
    expect(resolveSplashMinMs({ ELS_TEST_MODE: '1', ELS_TEST_SPLASH_MS: '1200' })).toBe(1200);
    expect(resolveSplashMinMs({ ELS_TEST_MODE: '1', ELS_TEST_SPLASH_MS: 'nonsense' })).toBe(0);
    expect(resolveSplashMinMs({ ELS_TEST_MODE: '1', ELS_TEST_SPLASH_MS: '-50' })).toBe(0);
  });
});
