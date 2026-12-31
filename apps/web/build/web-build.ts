import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PAGE_FONT_SOURCES, PAGE_SCRIPT_SOURCES, PAGE_STYLE_SOURCES } from '@vibench/connection/artifact-page';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { HELD_STYLESHEET } from '../src/hosted/stylesheet.ts';
import { LICENSES_FILE, NOT_IN_SHELL, SHELL_CACHE_PREFIX, type ShellManifest } from '../src/lib/shell-protocol.ts';
import { THEME_COLOR, WORK_THEME_COLOR } from '../src/lib/theme.ts';
import type { TopBarMode } from '../src/lib/feature-flags.ts';
import type { WebBuild } from '../src/lib/web-build.ts';

// The two builds of the web from the same code (kb/plans/2026-10-29-hosted-pwa-relay/relay-service.md「托管 Web
// 构建与发布交接」), for vite.config.ts: what a build was asked for, the hosted page's CSP, the changes
// to its index.html, and dist-hosted/build.json. Only public parameters, and only from the process's
// environment: a hosted build reads no .env file. Given a sandbox origin, the hosted build also holds
// the sandbox site (sandbox/, kb/plans/2026-11-10-design-session-artifact-pages.md「C 期」) and its CSP.

export const HOSTED_ORIGIN = 'https://app.vibench.dev';
export const HOSTED_RELAY_URL = 'wss://relay.vibench.dev/ws';
/**
 * The shapes a host's direct address may have on app.vibench.dev (kb/plans/2026-12-04-hosted-direct-connect/
 * direct-connection.md 关键决策 7): a Mac's name on a tailnet. In the CSP's connect-src, and what the
 * page checks the address against (src/lib/tunnel/path.ts).
 */
export const HOSTED_DIRECT_ORIGINS: readonly string[] = ['wss://*.ts.net'];
export const HOSTED_OUT_DIR = 'dist-hosted';
/** Where the sandbox site's files are in the hosted build: their own static site serves this directory. */
export const SANDBOX_DIR = 'sandbox';

/** The bundled dependencies' licenses, beside the hosted page. */
export const LICENSES = LICENSES_FILE;

/** The same rule as the server's VIBENCH_BUILD_ID (apps/server/src/config.ts). */
const BUILD_ID = /^[A-Za-z0-9._-]{1,128}$/;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

type Env = Record<string, string | undefined>;

/**
 * The top bar's width (src/lib/feature-flags.ts), from VIBENCH_TOP_BAR: full (not set, or empty) spans
 * the window, column follows the page. Anything else is a mistake worth stopping the build for.
 */
export function topBarFrom(env: Env): TopBarMode {
  const asked = env.VIBENCH_TOP_BAR;
  if (asked === undefined || asked === '' || asked === 'full') return 'full';
  if (asked === 'column') return 'column';
  throw new Error(`VIBENCH_TOP_BAR must be full or column, not ${JSON.stringify(asked)}`);
}

/**
 * What to build. `viteMode` hosted (`build:hosted`, `vite --mode hosted`) and VIBENCH_WEB_MODE=hosted
 * mean the same; anything else is the local page. The hosted page's address and relay default to
 * production's; http and ws are allowed only on a loopback host, for tests on this Mac. The sandbox
 * site's origin (VIBENCH_SANDBOX_ORIGIN, artifact.vibench.dev for a release) has no default: without
 * it the hosted page shows HTML artifacts in a frame that runs nothing, as before.
 */
export function webBuildFrom(env: Env, viteMode: string): WebBuild {
  const asked = env.VIBENCH_WEB_MODE;
  if (asked !== undefined && asked !== 'local' && asked !== 'hosted') {
    throw new Error(`VIBENCH_WEB_MODE must be local or hosted, not ${JSON.stringify(asked)}`);
  }
  if (viteMode === 'hosted' && asked === 'local') throw new Error('VIBENCH_WEB_MODE=local contradicts --mode hosted');
  const build = env.VIBENCH_BUILD_ID ?? 'dev';
  if (!BUILD_ID.test(build))
    throw new Error(`VIBENCH_BUILD_ID must be 1–128 letters, digits, dots, underscores or dashes`);
  if (viteMode !== 'hosted' && asked !== 'hosted')
    return { mode: 'local', build, origin: null, relayUrl: null, sandboxOrigin: null, directOrigins: [] };
  const origin = originOf(env.VIBENCH_WEB_ORIGIN ?? HOSTED_ORIGIN, 'VIBENCH_WEB_ORIGIN');
  const sandbox = env.VIBENCH_SANDBOX_ORIGIN;
  const sandboxOrigin = sandbox === undefined ? null : originOf(sandbox, 'VIBENCH_SANDBOX_ORIGIN');
  if (sandboxOrigin === origin)
    throw new Error(`VIBENCH_SANDBOX_ORIGIN must be another origin than the page's own: ${sandbox}`);
  return {
    mode: 'hosted',
    build,
    origin,
    relayUrl: relayOf(env.VIBENCH_RELAY_URL ?? HOSTED_RELAY_URL),
    sandboxOrigin,
    directOrigins: directOriginsOf(env.VIBENCH_DIRECT_ORIGINS),
  };
}

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
/** wss://*.<domain>, wss://<domain>, or a loopback ws:// on any port: nothing else goes into the CSP. */
const DIRECT_ORIGIN = new RegExp(
  `^(?:wss://(?:\\*\\.)?${LABEL}(?:\\.${LABEL})+|ws://(?:127\\.0\\.0\\.1|localhost):\\*)$`,
);

/**
 * VIBENCH_DIRECT_ORIGINS, space separated: the shapes of a host's direct address this build takes.
 * Not set: production's; empty: none. Each goes into connect-src as it is written, so anything but
 * the shapes above (a semicolon, a quote, a bare *) stops the build.
 */
function directOriginsOf(text: string | undefined): readonly string[] {
  if (text === undefined) return [...HOSTED_DIRECT_ORIGINS];
  const origins = text.split(' ').filter((origin) => origin !== '');
  for (const origin of origins)
    if (!DIRECT_ORIGIN.test(origin))
      throw new Error(
        `VIBENCH_DIRECT_ORIGINS takes wss://*.<domain>, wss://<domain>, ws://127.0.0.1:* or ws://localhost:*, not ${JSON.stringify(origin)}`,
      );
  return origins;
}

function originOf(text: string, name: string): string {
  const url = parsed(text, name);
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} must be an https origin without a path, query or user: ${text}`);
  }
  return url.origin;
}

function relayOf(text: string): string {
  const url = parsed(text, 'VIBENCH_RELAY_URL');
  const secure = url.protocol === 'wss:' || (url.protocol === 'ws:' && LOOPBACK.has(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) {
    throw new Error(`VIBENCH_RELAY_URL must be a wss address without a query or user: ${text}`);
  }
  return url.href;
}

function parsed(text: string, name: string): URL {
  try {
    return new URL(text);
  } catch {
    throw new Error(`${name} is not an address: ${text}`);
  }
}

/**
 * The hosted page's Content-Security-Policy, as the static site sends it (总 plan Tech Design「模块、
 * 契约与信任边界」), plus manifest-src: under default-src 'none' the browser would refuse to read the
 * manifest, and with it the home screen app's name and icons. connect-src names the relay's origin;
 * frame-src the sandbox site's, when there is one (an SVG's frame, and without a sandbox a page's,
 * are still blob:). connect-src then takes the shapes of a host's direct address: production's
 * unless told otherwise, so a call site that passes two arguments gets what a release builds.
 */
export function hostedCsp(
  relayUrl: string,
  sandboxOrigin: string | null = null,
  directOrigins: readonly string[] = HOSTED_DIRECT_ORIGINS,
): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    ['connect-src', "'self'", new URL(relayUrl).origin, ...directOrigins].join(' '),
    "manifest-src 'self'",
    "worker-src 'self'",
    sandboxOrigin ? `frame-src blob: ${sandboxOrigin}` : 'frame-src blob:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** The same policy in the page's own meta, which browsers enforce wherever it is served; frame-ancestors only works as a header. */
export function pageCsp(
  relayUrl: string,
  sandboxOrigin: string | null = null,
  directOrigins: readonly string[] = HOSTED_DIRECT_ORIGINS,
): string {
  return hostedCsp(relayUrl, sandboxOrigin, directOrigins).replace("; frame-ancestors 'none'", '');
}

/**
 * What a page may do with its scripts besides loading them from the page format's CDNs: inline
 * scripts, and eval, which Alpine.js and Vue compiling its templates at run time need
 * (private archive: 2026-11-10-dsap-c0.md; the user's call, plan 风险第 3 条). Only on the sandbox site,
 * where a page reaches nothing; the hosted page's own policy has neither.
 */
const PAGE_SCRIPT_KEYWORDS = ["'unsafe-inline'", "'unsafe-eval'"];

/**
 * The sandbox site's Content-Security-Policy, sent with every answer of it: the shell's own document
 * and, inherited, the blob frame a page runs in (kb/plans/2026-11-10-design-session-artifact-pages.md
 * 「沙箱的壳」). Scripts from the shell's own site and the page format's CDNs, styles from Google
 * Fonts, images and media only inline; no connection at all. WebKit checks the inherited
 * frame-ancestors for the blob too, including its direct parent (the sandbox shell).
 * frame-src permits blob documents but no network targets. The external sources are
 * @vibench/connection/artifact-page's, the same the design prompt names.
 */
export function sandboxCsp(appOrigin: string): string {
  return [
    "default-src 'none'",
    `script-src 'self' ${[...PAGE_SCRIPT_KEYWORDS, ...PAGE_SCRIPT_SOURCES].join(' ')}`,
    `style-src 'unsafe-inline' ${PAGE_STYLE_SOURCES.join(' ')}`,
    `font-src ${PAGE_FONT_SOURCES.join(' ')} data:`,
    'img-src data: blob:',
    'media-src data: blob:',
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    'frame-src blob:',
    `frame-ancestors 'self' ${appOrigin}`,
  ].join('; ');
}

const LOCAL_ENTRY = '<script type="module" src="/src/main.tsx"></script>';

/** The hosted page starts from its own shell (src/hosted/main.tsx): the local app is not in its build. */
export function hostedEntry(html: string): string {
  if (!html.includes(LOCAL_ENTRY)) throw new Error(`index.html has no ${LOCAL_ENTRY} entry to replace`);
  return html.replace(LOCAL_ENTRY, '<script type="module" src="/src/hosted/main.tsx"></script>');
}

/** The CSP meta right after the charset, before anything it governs. */
export function withPageCsp(html: string, csp: string): string {
  const charset = '<meta charset="UTF-8" />';
  if (!html.includes(charset)) throw new Error('index.html has no charset meta to put the CSP after');
  return html.replace(charset, `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
}

/**
 * script-src 'self' runs no inline script: each one (the first frame's theme) becomes a classic script
 * of its own in assets/, named by its content's hash, in the same place. It is async: a parser-blocking
 * script that downloads slowly or never would hold the page's loading notice back (WebKit paints
 * nothing until the parser is through). Taken from the shell's cache it still runs before React does,
 * and ThemeProvider sets the same theme in any case.
 */
export function moveInlineScripts(html: string): { html: string; scripts: Array<{ fileName: string; code: string }> } {
  const scripts: Array<{ fileName: string; code: string }> = [];
  const moved = html.replace(/<script>([\s\S]*?)<\/script>/g, (_, code: string) => {
    const hash = createHash('sha256').update(code).digest('base64url').slice(0, 8);
    const fileName = `assets/theme-${hash}.js`;
    scripts.push({ fileName, code });
    return `<script async src="/${fileName}"></script>`;
  });
  return { html: moved, scripts };
}

/**
 * The stylesheet Vite links in the head holds the first paint until it is in (WebKit: wherever it is
 * linked), and the loading notice with it. As print it is still fetched (the preload keeps its
 * priority) but holds nothing; the entry turns it on for the screen once it is in, before React draws
 * (src/hosted/stylesheet.ts).
 */
export function holdStylesheets(html: string): string {
  let found = false;
  const held = html.replace(/<link rel="stylesheet"( crossorigin)? href="([^"]+)">/g, (_, crossorigin = '', href: string) => {
    found = true;
    return `<link rel="preload" as="style"${crossorigin} href="${href}">\n<link rel="stylesheet"${crossorigin} href="${href}" media="print" ${HELD_STYLESHEET}>`;
  });
  if (!found) throw new Error('The hosted index.html links no stylesheet to hold');
  return held;
}

/**
 * The loading notice's ink, as --muted-foreground in src/index.css: the Coordinator's greys, and the
 * enamel's for Signal Box (/v1, <html data-palette=signal-box> from the first frame's script).
 */
const BOOT_INK = { light: '#5f5f5f', dark: '#b4b4b4' };
const BOOT_PANEL_INK = { light: 'oklch(0.44 0.02 205)', dark: 'oklch(0.72 0.02 195)' };

/**
 * What the hosted page shows before its scripts are in (PRD 功能 4): 正在加载… after 0.3 s (opened
 * from the shell's cache, React has replaced it by then), and after 8 s 网络较慢 with a link that loads
 * the page again. Static HTML and an inline style only (the CSP runs no inline script), in the theme
 * the first frame's script set, or the system's until it has run. React replaces it, style and all.
 * Its ground is the Coordinator's (lib/theme.ts WORK_THEME_COLOR) unless that script said the page is
 * Signal Box's: before it has run the address is not known, and the app opens at / (the manifest).
 * The notice fades in by opacity, not visibility: WebKit draws nothing of a page whose only text is
 * hidden while its stylesheet or entry is still loading (test/build/hosted-build.test.ts「加载提示」).
 * The link's empty href is this address without its fragment: a #offer= link not yet read is dropped
 * (the browser's own reload keeps it).
 */
const BOOT_NOTICE = [
  '<style>',
  `html{background:${WORK_THEME_COLOR.light}}`,
  `@media (prefers-color-scheme: dark){html:not([data-theme]){background:${WORK_THEME_COLOR.dark}}html:not([data-theme]) .vb-boot{color:${BOOT_INK.dark}}}`,
  `html[data-theme=dark]{background:${WORK_THEME_COLOR.dark}}`,
  `html[data-palette=signal-box]{background:${THEME_COLOR.light}}`,
  `html[data-palette=signal-box][data-theme=dark]{background:${THEME_COLOR.dark}}`,
  `.vb-boot{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px;margin:0;text-align:center;font:15px/1.6 -apple-system,system-ui,"PingFang SC","Noto Sans SC",sans-serif;color:${BOOT_INK.light};opacity:0;animation:vb-boot-show 0s .3s forwards}`,
  `html[data-theme=dark] .vb-boot{color:${BOOT_INK.dark}}`,
  `html[data-palette=signal-box] .vb-boot{color:${BOOT_PANEL_INK.light}}`,
  `html[data-palette=signal-box][data-theme=dark] .vb-boot{color:${BOOT_PANEL_INK.dark}}`,
  '.vb-boot p{margin:0}',
  '.vb-boot-slow{opacity:0;visibility:hidden;animation:vb-boot-slow 0s 8s forwards}',
  '.vb-boot a{color:inherit;text-decoration:underline;text-underline-offset:3px}',
  '@keyframes vb-boot-show{to{opacity:1}}',
  '@keyframes vb-boot-slow{to{opacity:1;visibility:visible}}',
  '</style>',
  '<div class="vb-boot" role="status"><p>正在加载…</p><p class="vb-boot-slow">网络较慢，仍在加载 · <a href="">重新加载</a></p></div>',
].join('');

/** The loading notice in the hosted page's empty #root. */
export function withBootNotice(html: string): string {
  const root = '<div id="root"></div>';
  if (!html.includes(root)) throw new Error('index.html has no empty #root to put the loading notice in');
  return html.replace(root, `<div id="root">${BOOT_NOTICE}</div>`);
}

interface Manifest {
  icons?: unknown;
  [key: string]: unknown;
}

/**
 * The probe page's manifest (/probe.webmanifest): added to the home screen from /probe, it opens
 * /probe, and it is a test app of its own, apart from Vibench's.
 */
export function probeManifest(manifest: Manifest): Manifest {
  // Its page keeps no room for the window's buttons.
  const { display_override: _, ...rest } = manifest;
  return { ...rest, id: '/probe', start_url: '/probe', scope: '/', name: 'Vibench 探测', short_name: '探测' };
}

/**
 * The licenses of the packages the stylesheet imports (`@import "…"` in src/index.css: Tailwind, the
 * Overpass fonts under the OFL, which travels with the font files), in the shape of the licenses Vite
 * writes for the bundled scripts, which leaves these out.
 */
export function stylesheetLicenses(webRoot: string, stylesheet: string): string {
  const packages = [...readFileSync(stylesheet, 'utf8').matchAll(/^@import\s+"([^".][^"]*)";/gm)].map(([, spec]) => {
    const parts = spec!.split('/');
    return spec!.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  });
  return [...new Set(packages)]
    .toSorted()
    .map((name) => {
      const dir = path.join(webRoot, 'node_modules', name);
      const { version, license } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string; license?: string };
      const file = readdirSync(dir).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
      if (!file || !existsSync(path.join(dir, file))) throw new Error(`${name} has no license file to ship`);
      return `## ${name} - ${version} (${license ?? 'see below'})\n\n${readFileSync(path.join(dir, file), 'utf8').trim()}\n`;
    })
    .join('\n');
}

/**
 * The notices of the workspace packages the page bundles (security review 16): Vite's license output
 * leaves workspace code out, but @vibench/noise carries code derived from Paseo (Apache-2.0) and asks
 * its distributors to ship its THIRD_PARTY_NOTICES.md with the licenses it names. Each package with
 * such a file gives it whole, then every LICENSE.* it names (`LICENSE.noble-*` is each one so named);
 * a named license that is not there fails the build.
 */
export function workspaceNotices(webRoot: string): string {
  const { dependencies = {} } = JSON.parse(readFileSync(path.join(webRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  return Object.keys(dependencies)
    .filter((name) => name.startsWith('@vibench/'))
    .toSorted()
    .flatMap((name) => {
      const dir = path.join(webRoot, 'node_modules', name);
      const noticesFile = path.join(dir, 'THIRD_PARTY_NOTICES.md');
      if (!existsSync(noticesFile)) return [];
      const notices = readFileSync(noticesFile, 'utf8').trim();
      const files = readdirSync(dir);
      const licenses = [...new Set(notices.match(/LICENSE\.[A-Za-z0-9-]+\*?/g) ?? [])].flatMap((named) => {
        const found = named.endsWith('*')
          ? files.filter((file) => file.startsWith(named.slice(0, -1))).toSorted()
          : files.filter((file) => file === named);
        if (found.length === 0) throw new Error(`${name} names ${named} in its notices, which is not there to ship`);
        return found;
      });
      const texts = [...new Set(licenses)].map(
        (file) => `### ${file}\n\n${readFileSync(path.join(dir, file), 'utf8').trim()}\n`,
      );
      return [`## ${name} (workspace package)\n\n${notices}\n\n${texts.join('\n')}`];
    })
    .join('\n');
}

/** dist-hosted/build.json: what the release checks and serves, and what the page says it is. */
export interface BuildRecord {
  build: string;
  mode: 'hosted';
  apiVersion: number;
  tunnelVersion: number;
  origin: string;
  relayUrl: string;
  /** The Content-Security-Policy header the static site must send with this build. */
  csp: string;
  /** Given a sandbox origin: the sandbox site's, which serves sandbox/ (and nothing else). */
  sandboxOrigin?: string;
  /** Given a sandbox origin: the Content-Security-Policy header the sandbox site must send with every answer. */
  sandboxCsp?: string;
  /** Every other file of the build, by its posix path, with its SHA-256 in hex; sorted by path. */
  files: Record<string, string>;
}

/** Writes build.json for the finished build in `outDir` (any old one is replaced, not listed). */
export function writeBuildRecord(outDir: string, web: WebBuild): BuildRecord {
  if (web.mode !== 'hosted' || !web.origin || !web.relayUrl) throw new Error('build.json is for the hosted build only');
  const files: Record<string, string> = {};
  for (const name of filesIn(outDir).filter((file) => file !== 'build.json')) files[name] = fileDigest(outDir, name);
  const record: BuildRecord = {
    build: web.build,
    mode: 'hosted',
    apiVersion: API_VERSION,
    tunnelVersion: TUNNEL_VERSION,
    origin: web.origin,
    relayUrl: web.relayUrl,
    csp: hostedCsp(web.relayUrl, web.sandboxOrigin, web.directOrigins),
    ...(web.sandboxOrigin ? { sandboxOrigin: web.sandboxOrigin, sandboxCsp: sandboxCsp(web.origin) } : {}),
    files,
  };
  writeFileSync(path.join(outDir, 'build.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/**
 * What the hosted page's service worker keeps (sw/shell.ts), from the page's finished build in
 * `outDir`, before sw.js and build.json are written: every other file with its SHA-256, and the
 * cache's name, which changes with the build and with any file. The sandbox site's files are not the
 * page's: they are served at another origin, which the page never loads them from.
 */
export function shellManifest(outDir: string, build: string): ShellManifest {
  const files: Record<string, string> = {};
  const kept = (file: string) => !NOT_IN_SHELL.includes(file) && !file.startsWith(`${SANDBOX_DIR}/`);
  for (const name of filesIn(outDir).filter(kept)) files[name] = fileDigest(outDir, name);
  const digest = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12);
  return { cache: `${SHELL_CACHE_PREFIX}${build}-${digest}`, files };
}

function fileDigest(outDir: string, name: string): string {
  return createHash('sha256')
    .update(readFileSync(path.join(outDir, name)))
    .digest('hex');
}

/** Every file under `root` as a posix path relative to it, in code point order. */
function filesIn(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
