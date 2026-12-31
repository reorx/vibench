import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PAGE_FONT_SOURCES, PAGE_SCRIPT_SOURCES, PAGE_STYLE_SOURCES } from '@vibench/connection/artifact-page';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOSTED_DIRECT_ORIGINS,
  HOSTED_ORIGIN,
  HOSTED_RELAY_URL,
  holdStylesheets,
  hostedCsp,
  hostedEntry,
  moveInlineScripts,
  pageCsp,
  probeManifest,
  sandboxCsp,
  shellManifest,
  topBarFrom,
  webBuildFrom,
  withBootNotice,
  withPageCsp,
  workspaceNotices,
  writeBuildRecord,
} from '../build/web-build.ts';
import { HELD_STYLESHEET } from '../src/hosted/stylesheet.ts';
import { THEME_COLOR, WORK_THEME_COLOR } from '../src/lib/theme.ts';
import { shortBuild } from '../src/lib/web-build.ts';

// The two builds from the same code (kb/plans/2026-10-29-hosted-pwa-relay/relay-service.md「托管 Web 构建与发布交接」):
// local as before, and hosted for app.vibench.dev. What the build is asked for comes from the
// process's environment only; the hosted page's address, relay and build are public parameters.

const SHA = 'a'.repeat(40);

describe('webBuildFrom', () => {
  it('不说就是本机构建，构建号是 dev', () => {
    expect(webBuildFrom({}, 'production')).toEqual({
      mode: 'local',
      build: 'dev',
      origin: null,
      relayUrl: null,
      sandboxOrigin: null,
      directOrigins: [],
    });
  });

  it('本机构建也带上发布注入的构建号，不读托管的地址和沙箱源', () => {
    const env = {
      VIBENCH_BUILD_ID: SHA,
      VIBENCH_WEB_ORIGIN: 'https://elsewhere.example',
      VIBENCH_RELAY_URL: 'wss://x.example/ws',
      VIBENCH_SANDBOX_ORIGIN: 'https://artifact.example',
    };
    expect(webBuildFrom(env, 'production')).toEqual({
      mode: 'local',
      build: SHA,
      origin: null,
      relayUrl: null,
      sandboxOrigin: null,
      directOrigins: [],
    });
  });

  it('托管构建默认 app.vibench.dev 和香港的中转，没有沙箱源（和以前一样）', () => {
    expect(webBuildFrom({}, 'hosted')).toEqual({
      mode: 'hosted',
      build: 'dev',
      origin: HOSTED_ORIGIN,
      relayUrl: HOSTED_RELAY_URL,
      sandboxOrigin: null,
      directOrigins: ['wss://*.ts.net'],
    });
    expect(HOSTED_ORIGIN).toBe('https://app.vibench.dev');
    expect(HOSTED_RELAY_URL).toBe('wss://relay.vibench.dev/ws');
  });

  it('VIBENCH_WEB_MODE=hosted 和 --mode hosted 是同一件事，两者矛盾时不构建', () => {
    expect(webBuildFrom({ VIBENCH_WEB_MODE: 'hosted' }, 'production').mode).toBe('hosted');
    expect(webBuildFrom({ VIBENCH_WEB_MODE: 'hosted' }, 'hosted').mode).toBe('hosted');
    expect(() => webBuildFrom({ VIBENCH_WEB_MODE: 'local' }, 'hosted')).toThrow(/VIBENCH_WEB_MODE/);
    expect(() => webBuildFrom({ VIBENCH_WEB_MODE: 'public' }, 'production')).toThrow(/VIBENCH_WEB_MODE/);
  });

  it('托管的地址和中转可以换，规范成 origin 和不带 query 的 wss 地址', () => {
    const web = webBuildFrom(
      {
        VIBENCH_WEB_ORIGIN: 'https://app.example.com/',
        VIBENCH_RELAY_URL: 'wss://relay.example.com/ws',
        VIBENCH_BUILD_ID: SHA,
      },
      'hosted',
    );
    expect(web).toEqual({
      mode: 'hosted',
      build: SHA,
      origin: 'https://app.example.com',
      relayUrl: 'wss://relay.example.com/ws',
      sandboxOrigin: null,
      directOrigins: ['wss://*.ts.net'],
    });
  });

  it('VIBENCH_SANDBOX_ORIGIN：HTML 产物运行的沙箱站点，规范成 origin', () => {
    expect(webBuildFrom({ VIBENCH_SANDBOX_ORIGIN: 'https://artifact.vibench.dev/' }, 'hosted').sandboxOrigin).toBe(
      'https://artifact.vibench.dev',
    );
    // Loopback http, for the stack and the build's own checks on this Mac.
    expect(
      webBuildFrom(
        { VIBENCH_WEB_ORIGIN: 'http://127.0.0.1:4700', VIBENCH_SANDBOX_ORIGIN: 'http://127.0.0.1:4701' },
        'hosted',
      ).sandboxOrigin,
    ).toBe('http://127.0.0.1:4701');
  });

  it('VIBENCH_DIRECT_ORIGINS：空格分隔的直连形状；本机构建没有，托管构建默认 wss://*.ts.net，空串是不开直连', () => {
    expect(webBuildFrom({ VIBENCH_DIRECT_ORIGINS: 'wss://*.ts.net' }, 'production').directOrigins).toEqual([]);
    expect(webBuildFrom({}, 'hosted').directOrigins).toEqual(['wss://*.ts.net']);
    expect(webBuildFrom({ VIBENCH_DIRECT_ORIGINS: '' }, 'hosted').directOrigins).toEqual([]);
    expect(webBuildFrom({ VIBENCH_DIRECT_ORIGINS: 'ws://127.0.0.1:*' }, 'hosted').directOrigins).toEqual([
      'ws://127.0.0.1:*',
    ]);
    expect(
      webBuildFrom({ VIBENCH_DIRECT_ORIGINS: '  wss://*.ts.net   ws://localhost:*  wss://exact.example.com ' }, 'hosted')
        .directOrigins,
    ).toEqual(['wss://*.ts.net', 'ws://localhost:*', 'wss://exact.example.com']);
  });

  it.each([
    ['带分号', 'wss://*.ts.net; script-src *'],
    ['空白里夹引号', "wss://*.ts.net 'unsafe-inline'"],
    ['裸的 *', '*'],
    ['wss://*', 'wss://*'],
    ['非回环的 ws://', 'ws://atlas.ts.net'],
    ['非回环的 ws:// 任意端口', 'ws://atlas.ts.net:*'],
    ['带路径', 'wss://*.ts.net/vibench'],
    ['https', 'https://*.ts.net'],
    ['只有一级的后缀', 'wss://*.net'],
    ['双引号', 'wss://"x".ts.net'],
    ['逗号', 'wss://*.ts.net,wss://x.example.com'],
    ['wss 的任意端口', 'wss://atlas.ts.net:*'],
  ])('VIBENCH_DIRECT_ORIGINS %s：不构建', (_, value) => {
    expect(() => webBuildFrom({ VIBENCH_DIRECT_ORIGINS: value }, 'hosted')).toThrow(/VIBENCH_DIRECT_ORIGINS/);
  });

  it('沙箱源不是 HTTPS、带路径、query、fragment 或用户名，或者就是托管页面自己的源时不构建', () => {
    for (const sandbox of [
      'http://artifact.vibench.dev',
      'https://artifact.vibench.dev/sandbox',
      'https://artifact.vibench.dev/?x=1',
      'https://artifact.vibench.dev/#x',
      'https://me:secret@artifact.vibench.dev',
      'not a url',
      HOSTED_ORIGIN,
      `${HOSTED_ORIGIN}/`,
      '',
    ]) {
      expect(() => webBuildFrom({ VIBENCH_SANDBOX_ORIGIN: sandbox }, 'hosted'), sandbox).toThrow(
        /VIBENCH_SANDBOX_ORIGIN/,
      );
    }
  });

  it('本机测试可以用环回地址的 http 和 ws', () => {
    const web = webBuildFrom(
      { VIBENCH_WEB_ORIGIN: 'http://localhost:4623', VIBENCH_RELAY_URL: 'ws://127.0.0.1:3470/ws' },
      'hosted',
    );
    expect(web.origin).toBe('http://localhost:4623');
    expect(web.relayUrl).toBe('ws://127.0.0.1:3470/ws');
  });

  it('地址不是 HTTPS、带路径、query、fragment 或用户名时不构建', () => {
    for (const origin of [
      'http://app.vibench.dev',
      'https://app.vibench.dev/web',
      'https://app.vibench.dev/?x=1',
      'https://app.vibench.dev/#x',
      'https://me:secret@app.vibench.dev',
      'not a url',
    ]) {
      expect(() => webBuildFrom({ VIBENCH_WEB_ORIGIN: origin }, 'hosted'), origin).toThrow(/VIBENCH_WEB_ORIGIN/);
    }
  });

  it('中转不是 WSS、带 query、fragment 或用户名时不构建', () => {
    for (const relay of [
      'ws://relay.vibench.dev/ws',
      'https://relay.vibench.dev/ws',
      'wss://relay.vibench.dev/ws?host=1',
      'wss://relay.vibench.dev/ws#x',
      'wss://me:secret@relay.vibench.dev/ws',
    ]) {
      expect(() => webBuildFrom({ VIBENCH_RELAY_URL: relay }, 'hosted'), relay).toThrow(/VIBENCH_RELAY_URL/);
    }
  });

  it('构建号和 Server 的规则一样：1–128 个字母、数字、点、下划线、短横线', () => {
    expect(webBuildFrom({ VIBENCH_BUILD_ID: 'v1.2_3-rc' }, 'production').build).toBe('v1.2_3-rc');
    for (const build of ['', 'bad build', 'a'.repeat(129), '<script>', 'a"b']) {
      expect(() => webBuildFrom({ VIBENCH_BUILD_ID: build }, 'production'), build).toThrow(/VIBENCH_BUILD_ID/);
    }
  });
});

describe('topBarFrom', () => {
  it('不设是 full，设 column 是 column', () => {
    expect(topBarFrom({})).toBe('full');
    expect(topBarFrom({ VIBENCH_TOP_BAR: '' })).toBe('full');
    expect(topBarFrom({ VIBENCH_TOP_BAR: 'full' })).toBe('full');
    expect(topBarFrom({ VIBENCH_TOP_BAR: 'column' })).toBe('column');
  });

  it('不认识的值抛错，错误里写着可选值', () => {
    expect(() => topBarFrom({ VIBENCH_TOP_BAR: 'wide' })).toThrow(/full.*column/);
  });
});

describe('CSP', () => {
  it('响应头照总 plan，另加 manifest-src（default-src none 会挡住 manifest）', () => {
    expect(hostedCsp(HOSTED_RELAY_URL)).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; " +
        "font-src 'self'; connect-src 'self' wss://relay.vibench.dev wss://*.ts.net; manifest-src 'self'; worker-src 'self'; " +
        "frame-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
  });

  it('connect-src 只放中转的 origin，不放路径', () => {
    expect(hostedCsp('ws://127.0.0.1:3470/ws', null, [])).toContain("connect-src 'self' ws://127.0.0.1:3470;");
  });

  it('connect-src 在中转之后接上直连允许的形状；只传两个参数时是正式构建的 wss://*.ts.net', () => {
    expect(HOSTED_DIRECT_ORIGINS).toEqual(['wss://*.ts.net']);
    expect(hostedCsp(HOSTED_RELAY_URL)).toBe(hostedCsp(HOSTED_RELAY_URL, null, HOSTED_DIRECT_ORIGINS));
    expect(hostedCsp(HOSTED_RELAY_URL)).toContain("connect-src 'self' wss://relay.vibench.dev wss://*.ts.net;");
    expect(hostedCsp('ws://127.0.0.1:3470/ws', null, ['ws://127.0.0.1:*'])).toContain(
      "connect-src 'self' ws://127.0.0.1:3470 ws://127.0.0.1:*;",
    );
    expect(pageCsp(HOSTED_RELAY_URL, null, [])).toBe(hostedCsp(HOSTED_RELAY_URL, null, []).replace("; frame-ancestors 'none'", ''));
    expect(pageCsp(HOSTED_RELAY_URL)).toContain('wss://*.ts.net');
  });

  it('有沙箱源时 frame-src 多这一个源（blob: 还在：SVG 和没有沙箱时的页面）；别的不变', () => {
    const csp = hostedCsp(HOSTED_RELAY_URL, 'https://artifact.vibench.dev');
    expect(csp).toBe(hostedCsp(HOSTED_RELAY_URL).replace('frame-src blob:;', 'frame-src blob: https://artifact.vibench.dev;'));
    expect(pageCsp(HOSTED_RELAY_URL, 'https://artifact.vibench.dev')).toBe(csp.replace("; frame-ancestors 'none'", ''));
  });

  it('页面里的 meta 和响应头相同，只少 meta 里不起作用的 frame-ancestors', () => {
    const header = hostedCsp(HOSTED_RELAY_URL);
    expect(pageCsp(HOSTED_RELAY_URL)).toBe(header.replace("; frame-ancestors 'none'", ''));
    expect(pageCsp(HOSTED_RELAY_URL)).not.toContain('frame-ancestors');
  });
});

describe('沙箱站点的 CSP（壳和 blob 框里的页面都按它）', () => {
  const csp = sandboxCsp(HOSTED_ORIGIN);

  it('只放页面规范的 CDN 和字体，不能连网，祖先只能是沙箱和托管页面，只允许 blob 子框', () => {
    expect(csp).toBe(
      "default-src 'none'; " +
        "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com; " +
        "style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; " +
        "img-src data: blob:; media-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; " +
        "form-action 'none'; frame-src blob:; frame-ancestors 'self' https://app.vibench.dev",
    );
  });

  it('页面的脚本可以 eval（Alpine.js、运行时编译模板的 Vue 要它；用户 2026-11-10 定），只在沙箱站点：托管页面自己不放', () => {
    expect(csp.split('; ').find((part) => part.startsWith('script-src '))!.split(' ')).toContain("'unsafe-eval'");
    expect(hostedCsp('wss://relay.vibench.dev/ws', 'https://artifact.vibench.dev')).not.toContain('unsafe-eval');
  });

  it('外部来源取自 @vibench/connection/artifact-page，和「设计」提示词说的是同一份', () => {
    const directive = (name: string) => csp.split('; ').find((part) => part.startsWith(`${name} `))!.split(' ');
    for (const source of PAGE_SCRIPT_SOURCES) expect(directive('script-src')).toContain(source);
    for (const source of PAGE_STYLE_SOURCES) expect(directive('style-src')).toContain(source);
    for (const source of PAGE_FONT_SOURCES) expect(directive('font-src')).toContain(source);
  });

  it('frame-ancestors 是构建时的托管页面源', () => {
    expect(sandboxCsp('http://127.0.0.1:4700')).toMatch(/; frame-ancestors 'self' http:\/\/127\.0\.0\.1:4700$/);
  });

  it('没有换行和双引号：发布按它逐字核对响应头', () => {
    expect(csp).not.toMatch(/[\n"]/);
  });
});

describe('托管页的 index.html', () => {
  const html = readFileSync(path.resolve(import.meta.dirname, '../index.html'), 'utf8');

  it('入口换成托管壳，本机的入口不进托管构建', () => {
    const hosted = hostedEntry(html);
    expect(hosted).toContain('<script type="module" src="/src/hosted/main.tsx"></script>');
    expect(hosted).not.toContain('/src/main.tsx');
    expect(() => hostedEntry('<html></html>')).toThrow(/entry/);
  });

  it('CSP 的 meta 紧跟在 charset 之后，在任何脚本之前', () => {
    const csp = pageCsp(HOSTED_RELAY_URL);
    const withMeta = withPageCsp(html, csp);
    const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`;
    expect(withMeta).toContain(meta);
    expect(withMeta.indexOf('<meta charset="UTF-8" />')).toBeLessThan(withMeta.indexOf(meta));
    expect(withMeta.indexOf(meta)).toBeLessThan(withMeta.indexOf('<script'));
  });

  it('内联脚本（首帧的主题）挪成带哈希的外部经典脚本，内容不变、位置不变，async：下载慢也不挡住加载提示', () => {
    const { html: moved, scripts } = moveInlineScripts(html);
    expect(scripts).toHaveLength(1);
    const [script] = scripts;
    expect(script!.fileName).toMatch(/^assets\/theme-[A-Za-z0-9_-]{8}\.js$/);
    expect(script!.code).toContain("window.localStorage.getItem('vibench.theme.v1')");
    // The account's signal colours ride along in the same script (src/lib/signal-cache.ts).
    expect(script!.code).toContain("window.localStorage.getItem('vibench.signals.v1')");
    expect(moved).toContain(`<script async src="/${script!.fileName}"></script>`);
    expect(moved).not.toMatch(/<script>/);
    expect(moved.indexOf(script!.fileName)).toBeLessThan(moved.indexOf('<title>'));
    // The same code gets the same name; other code another.
    expect(moveInlineScripts(html).scripts[0]!.fileName).toBe(script!.fileName);
    expect(moveInlineScripts('<script>1</script>').scripts[0]!.fileName).not.toBe(script!.fileName);
  });

  it('带 src 的脚本不动', () => {
    const page = '<script type="module" src="/assets/index-abcdefgh.js"></script>';
    expect(moveInlineScripts(page)).toEqual({ html: page, scripts: [] });
  });
});

describe('托管页的加载提示（不靠脚本）', () => {
  const html = readFileSync(path.resolve(import.meta.dirname, '../index.html'), 'utf8');
  const page = '<body>\n<div id="root"></div>\n<script type="module" src="/x.js"></script>\n</body>';
  const noticed = withBootNotice(page);
  const root = noticed.slice('<body>\n<div id="root">'.length, -'</div>\n<script type="module" src="/x.js"></script>\n</body>'.length);

  it('#root 里是正在加载…，8 秒后加上网络较慢和重新加载的链接；React 渲染时整个换掉', () => {
    expect(noticed).toBe(`<body>\n<div id="root">${root}</div>\n<script type="module" src="/x.js"></script>\n</body>`);
    expect(withBootNotice(html)).toContain(`<div id="root">${root}</div>`);
    expect(root).toContain('role="status"');
    expect(root).toContain('正在加载…');
    expect(root).toContain('网络较慢，仍在加载');
    // An empty href: the same address, without the fragment (a link cannot keep it without a script).
    expect(root).toContain('<a href="">重新加载</a>');
    expect(root).toMatch(/animation:[^;}]*\b8s\b/);
    expect(root).toMatch(/animation:[^;}]*\.3s\b/);
    // Faded in, not shown by visibility: WebKit draws nothing of a page whose only text was hidden.
    expect(root).toMatch(/\.vb-boot\{[^}]*opacity:0/);
    expect(root).not.toMatch(/\.vb-boot\{[^}]*visibility:hidden/);
  });

  it('没有脚本、事件属性和外部资源：托管页面的 CSP 只放行内联样式', () => {
    expect(root).not.toMatch(/<script/i);
    expect(root).not.toMatch(/\son[a-z]+=/i);
    expect(root).not.toMatch(/url\(|@import|https?:/);
  });

  it('颜色跟着首帧的 data-theme，取主题的底色；主题脚本还没运行时跟随系统', () => {
    expect(root).toContain(`html[data-theme=dark]`);
    expect(root).toMatch(/@media \(prefers-color-scheme: ?dark\) ?\{ ?html:not\(\[data-theme\]\)/);
  });

  it('底色是 Coordinator 的白和深灰，首帧脚本说是 Signal Box（/v1）时才是搪瓷色', () => {
    expect(root).toContain(`html{background:${WORK_THEME_COLOR.light}}`);
    expect(root).toContain(`html[data-theme=dark]{background:${WORK_THEME_COLOR.dark}}`);
    expect(root).toContain(`html:not([data-theme]){background:${WORK_THEME_COLOR.dark}}`);
    expect(root).toContain(`html[data-palette=signal-box]{background:${THEME_COLOR.light}}`);
    expect(root).toContain(`html[data-palette=signal-box][data-theme=dark]{background:${THEME_COLOR.dark}}`);
  });

  it('没有空的 #root 就不构建', () => {
    expect(() => withBootNotice('<body><div id="root">x</div></body>')).toThrow(/#root/);
  });
});

describe('托管页的样式表不挡住首帧', () => {
  const built = [
    '<head>',
    '<script type="module" crossorigin src="/assets/index-abcdefgh.js"></script>',
    '<link rel="stylesheet" crossorigin href="/assets/index-ABCDEFGH.css">',
    '</head>',
  ].join('\n');

  it('改成 print 媒体（不挡绘制）并标上，由入口加载完后切回；另加同样 crossorigin 的 preload，照常优先下载', () => {
    const held = holdStylesheets(built);
    expect(held).toContain(
      `<link rel="preload" as="style" crossorigin href="/assets/index-ABCDEFGH.css">\n<link rel="stylesheet" crossorigin href="/assets/index-ABCDEFGH.css" media="print" ${HELD_STYLESHEET}>`,
    );
    expect(held).not.toMatch(/<link rel="stylesheet"(?![^>]*media="print")/);
    expect(held).toContain('<script type="module" crossorigin src="/assets/index-abcdefgh.js"></script>');
  });

  it('找不到样式表就不构建（Vite 改了写法时要发现）', () => {
    expect(() => holdStylesheets('<head></head>')).toThrow(/stylesheet/);
  });
});

describe('探测页的 manifest', () => {
  it('从主屏幕打开的是 /probe，名字写明是探测，和正式的 App 分开', () => {
    const manifest = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, '../public/manifest.webmanifest'), 'utf8'),
    );
    const probe = probeManifest(manifest);
    expect(probe).toMatchObject({
      id: '/probe',
      start_url: '/probe',
      scope: '/',
      name: 'Vibench 探测',
      short_name: '探测',
    });
    expect(probe.icons).toEqual(manifest.icons);
    expect(probe.display).toBe('standalone');
    expect(probe).not.toHaveProperty('display_override');
    expect(manifest.start_url).toBe('/');
  });
});

describe('build.json', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

  it('写明构建号、两个版本、地址、CSP，以及除它自己以外每个文件的 SHA-256，按路径排序', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'web-build-'));
    const files = {
      'sw.js': 'worker',
      'index.html': '<html>',
      'assets/index-abcdefgh.js': 'code',
      'icons/a.png': 'png',
    };
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), body);
    }
    // An old build.json is not a file of the build.
    writeFileSync(path.join(dir, 'build.json'), '{}');
    const web = {
      mode: 'hosted' as const,
      build: SHA,
      origin: HOSTED_ORIGIN,
      relayUrl: HOSTED_RELAY_URL,
      sandboxOrigin: null,
      directOrigins: HOSTED_DIRECT_ORIGINS,
    };

    const record = writeBuildRecord(dir, web);
    const written = readFileSync(path.join(dir, 'build.json'), 'utf8');
    expect(written.endsWith('\n')).toBe(true);
    expect(JSON.parse(written)).toEqual(record);
    expect(record).toEqual({
      build: SHA,
      mode: 'hosted',
      apiVersion: API_VERSION,
      tunnelVersion: TUNNEL_VERSION,
      origin: HOSTED_ORIGIN,
      relayUrl: HOSTED_RELAY_URL,
      csp: hostedCsp(HOSTED_RELAY_URL),
      files: {
        'assets/index-abcdefgh.js': sha256('code'),
        'icons/a.png': sha256('png'),
        'index.html': sha256('<html>'),
        'sw.js': sha256('worker'),
      },
    });
    expect(Object.keys(record.files)).toEqual(Object.keys(record.files).toSorted());
  });

  it('有沙箱源：另记沙箱源和沙箱站点的 CSP，csp 的 frame-src 带上它；sandbox/ 下的壳也在清单里', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'web-build-'));
    const files = { 'index.html': '<html>', 'sandbox/frame.html': '<shell>', 'sandbox/frame.js': 'shell()' };
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), body);
    }
    const sandbox = 'https://artifact.vibench.dev';
    const record = writeBuildRecord(dir, {
      mode: 'hosted',
      build: SHA,
      origin: HOSTED_ORIGIN,
      relayUrl: HOSTED_RELAY_URL,
      sandboxOrigin: sandbox,
      directOrigins: HOSTED_DIRECT_ORIGINS,
    });
    expect(record).toEqual({
      build: SHA,
      mode: 'hosted',
      apiVersion: API_VERSION,
      tunnelVersion: TUNNEL_VERSION,
      origin: HOSTED_ORIGIN,
      relayUrl: HOSTED_RELAY_URL,
      csp: hostedCsp(HOSTED_RELAY_URL, sandbox),
      sandboxOrigin: sandbox,
      sandboxCsp: sandboxCsp(HOSTED_ORIGIN),
      files: {
        'index.html': sha256('<html>'),
        'sandbox/frame.html': sha256('<shell>'),
        'sandbox/frame.js': sha256('shell()'),
      },
    });
  });

  it('只给托管构建写', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'web-build-'));
    expect(() =>
      writeBuildRecord(dir!, { mode: 'local', build: 'dev', origin: null, relayUrl: null, sandboxOrigin: null, directOrigins: [] }),
    ).toThrow(/hosted/);
  });
});

describe('离线外壳的清单（交给 sw.js）', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

  function built(files: Record<string, string>): string {
    const made = mkdtempSync(path.join(tmpdir(), 'web-shell-'));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(made, name)), { recursive: true });
      writeFileSync(path.join(made, name), body);
    }
    return made;
  }

  const PAGE = {
    'index.html': '<html>',
    'assets/index-abcdefgh.js': 'code',
    'assets/index-ABCDEFGH.css': 'css',
    'assets/overpass-latin-wght-normal-qAR8M_co.woff2': 'font',
    'icons/icon-192.png': 'png',
    'manifest.webmanifest': '{}',
    'probe.webmanifest': '{"id":"/probe"}',
  };

  it('页面用到的文件都在，各带 SHA-256；service worker 自己、build.json、第三方许可不在', () => {
    dir = built({ ...PAGE, 'sw.js': 'old worker', 'build.json': '{}', 'third-party-licenses.md': 'MIT' });

    const { files } = shellManifest(dir, SHA);

    expect(files).toEqual(Object.fromEntries(Object.entries(PAGE).map(([name, body]) => [name, sha256(body)])));
  });

  it('沙箱的壳（sandbox/）不在：它在另一个源，托管页面从不加载它', () => {
    dir = built({ ...PAGE, 'sandbox/frame.html': '<shell>', 'sandbox/frame.js': 'shell()' });

    const { files } = shellManifest(dir, SHA);

    expect(files).toEqual(Object.fromEntries(Object.entries(PAGE).map(([name, body]) => [name, sha256(body)])));
  });

  it('缓存名带构建号和清单的摘要：文件相同名字相同，文件或构建号变了就换名字', () => {
    dir = built(PAGE);
    const first = shellManifest(dir, SHA).cache;
    expect(first).toMatch(new RegExp(`^vibench-shell-${SHA}-[0-9a-f]{12}$`));
    expect(shellManifest(dir, SHA).cache).toBe(first);
    expect(shellManifest(dir, 'dev').cache).not.toBe(first);
    writeFileSync(path.join(dir, 'index.html'), '<html lang="zh-CN">');
    expect(shellManifest(dir, SHA).cache).not.toBe(first);
  });
});

describe('第三方许可：workspace 包带的声明（审阅第 16 条）', () => {
  it('依赖的 workspace 包有 THIRD_PARTY_NOTICES.md 就整份并进来，连同它的 LICENSE.* 原文：noise 的 Paseo（Apache-2.0）和 noble', () => {
    const notices = workspaceNotices(path.resolve(import.meta.dirname, '..'));
    expect(notices).toContain('## @vibench/noise');
    expect(notices).toContain('derived from Paseo');
    expect(notices).toContain(readFileSync(path.resolve(import.meta.dirname, '../../../packages/noise/LICENSE.paseo'), 'utf8').trim());
    expect(notices).toContain('LICENSE.noble-curves');
    // Packages without notices add nothing.
    expect(notices).not.toContain('## @vibench/http');
  });

  it('包里声明了要带上的 LICENSE 文件却不在：构建失败，不悄悄漏掉', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'notices-'));
    const pkg = path.join(root, 'node_modules', '@vibench', 'thing');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@vibench/thing': 'workspace:*' } }));
    writeFileSync(path.join(pkg, 'THIRD_PARTY_NOTICES.md'), 'Derived from X, see LICENSE.x.');
    try {
      expect(() => workspaceNotices(root)).toThrow(/LICENSE\.x/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('shortBuild', () => {
  it('完整的 git SHA 只显示前 12 位，别的构建号原样', () => {
    expect(shortBuild('0123456789abcdef0123456789abcdef01234567')).toBe('0123456789ab');
    expect(shortBuild('dev')).toBe('dev');
    expect(shortBuild('b2c3d4e')).toBe('b2c3d4e');
  });
});
