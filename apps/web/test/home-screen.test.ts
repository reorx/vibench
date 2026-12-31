import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Adding Vibench to the home screen (kb/plans/2026-10-28-public-access/web-push.md, PRD 1, 验收标准 1): its
// name and icon, full screen without the address bar, the status bar following the theme's
// theme-color. What index.html and the manifest say, and that every icon they name is there at its size.

const web = path.resolve(import.meta.dirname, '..');
const html = readFileSync(path.join(web, 'index.html'), 'utf8');
const manifest = JSON.parse(readFileSync(path.join(web, 'public/manifest.webmanifest'), 'utf8')) as {
  icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
} & Record<string, unknown>;

/** The width and height in a PNG's IHDR. */
function pngSize(src: string): string {
  const bytes = readFileSync(path.join(web, 'public', src));
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

/** PNG colour type 2 (truecolour) has no alpha: iOS fills a transparent apple-touch-icon with black. */
function pngHasAlpha(src: string): boolean {
  const colourType = readFileSync(path.join(web, 'public', src))[25];
  return colourType === 4 || colourType === 6;
}

const tag = (pattern: string) => new RegExp(`<${pattern}\\s*/?>`);

describe('index.html', () => {
  it('链到 manifest、图标和 iOS 的主屏幕图标', () => {
    expect(html).toMatch(tag('link rel="manifest" href="/manifest.webmanifest"'));
    expect(html).toMatch(tag('link rel="icon" href="/icons/favicon.svg" type="image/svg\\+xml"'));
    expect(html).toMatch(tag('link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"'));
  });

  it('从主屏幕打开全屏，名字是 Vibench，状态栏用 default 跟着 theme-color', () => {
    expect(html).toMatch(tag('meta name="apple-mobile-web-app-title" content="Vibench"'));
    expect(html).toMatch(tag('meta name="apple-mobile-web-app-capable" content="yes"'));
    expect(html).toMatch(tag('meta name="mobile-web-app-capable" content="yes"'));
    expect(html).toMatch(tag('meta name="apple-mobile-web-app-status-bar-style" content="default"'));
    // The theme's colour is still set before the first frame, light or dark.
    expect(html).toMatch(tag('meta name="theme-color" content="#ffffff"'));
  });

  it('仍有 viewport-fit=cover，顶栏靠 safe-area 让出状态栏', () => {
    expect(html).toContain('viewport-fit=cover');
  });
});

describe('manifest', () => {
  it('名字、范围、全屏、语言和浅色主题的颜色', () => {
    expect(manifest).toMatchObject({
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      // On a desktop the title bar can be put away (app/window-frame.css); a phone goes by `display`.
      display_override: ['window-controls-overlay'],
      name: 'Vibench',
      short_name: 'Vibench',
      lang: 'zh-CN',
      theme_color: '#f2f2f1',
      background_color: '#ffffff',
    });
  });

  it('192、512 的普通图标和 512 的 maskable，文件在、尺寸对', () => {
    expect(manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`)).toEqual([
      '192x192 any',
      '512x512 any',
      '512x512 maskable',
    ]);
    for (const icon of manifest.icons) {
      expect(icon.type).toBe('image/png');
      expect(pngSize(icon.src)).toBe(icon.sizes);
    }
  });

  it('iOS 的主屏幕图标 180×180、不透明', () => {
    expect(pngSize('icons/apple-touch-icon.png')).toBe('180x180');
    expect(pngHasAlpha('icons/apple-touch-icon.png')).toBe(false);
  });

  it('service worker 通知用的图标就是 manifest 里 192 的那个', async () => {
    const { NOTICE_ICON } = await import('../src/lib/push-notice.ts');
    expect(manifest.icons.some((icon) => `/${icon.src.replace(/^\//, '')}` === NOTICE_ICON)).toBe(true);
  });
});
