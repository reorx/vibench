import { describe, expect, it } from 'vitest';
import { NO_SHELL } from '../src/lib/shell-protocol.ts';
import type { OfflineShell } from '../sw/shell.ts';
import {
  type Build,
  build,
  filesIn,
  get,
  type MemoryCaches,
  memoryCaches,
  navigate,
  ORIGIN,
  shell,
  staticSite,
} from './support/shell-site.ts';

// The hosted page's offline shell in its service worker (kb/plans/2026-11-05-hosted-offline-shell.md
// 「service worker」): installing keeps every page file of its build, each checked against the
// manifest's SHA-256, or nothing; the page's navigations are answered from the kept index.html without
// waiting for the network; the files from the kept builds, this one first; older builds than the one
// before are dropped. An install cut short (the browser ended the worker) leaves part of a cache behind,
// with no chance to clean up: it is not a build, neither read from nor kept in place of the build before
// (kb/reviews/2026-11-06-hosted-offline-shell-review.md 发现 2). The build before is the one whose worker
// took over last before this one, not the cache made last: a rollback reuses an old cache, and a build
// installed whole may never take over (the review's 修复复核 3, 4). Which build a worker keeps is in
// sw-page.test.ts; here nothing is paired, and each keeps its own.

const A = build('a', {
  'index.html': '<html>a</html>',
  'assets/index-aaaaaaaa.js': 'code a',
  'assets/IssuePage-aaaaaaaa.js': 'issue page a',
  'manifest.webmanifest': '{"v":"a"}',
  'icons/icon-192.png': 'png',
});

const B = build('b', {
  'index.html': '<html>b</html>',
  'assets/index-bbbbbbbb.js': 'code b',
  'manifest.webmanifest': '{"v":"b"}',
  'icons/icon-192.png': 'png',
});

/** A build released and opened: its worker installs it from the site and takes over. */
async function serve(of: Build, caches: MemoryCaches) {
  const { shell: served } = shell(of, caches, staticSite(of.files));
  await served.install();
  await served.takeOver();
  return served;
}

/**
 * Installs `of` until every file but `stalled` is in, and leaves it there, as the browser does when it
 * ends an installing worker: nothing of the install runs after.
 */
async function cutShort(
  of: Build,
  caches: MemoryCaches,
  stalled: string,
) {
  const site = staticSite(of.files, { [stalled]: 'hang' });
  void shell(of, caches, site).shell.install();
  await expect.poll(() => site.asked.length).toBe(Object.keys(of.files).length);
  // What was fetched is kept by now.
  await new Promise((resolve) => setTimeout(resolve, 10));
}

const none = { manifest: { ...NO_SHELL, build: 'dev', versions: { apiVersion: 1, tunnelVersion: 1 } } };

describe('装入：按清单下载、核对 SHA-256，全部成功才算装好', () => {
  it('每个文件存进以这个构建命名的缓存，内容就是清单里的那份', async () => {
    const { shell: a, caches, site } = shell(A, memoryCaches(), staticSite(A.files));

    await a.install();

    const kept = caches.held.get(A.manifest.cache)!;
    expect(filesIn(caches, A.manifest.cache)).toEqual(
      Object.keys(A.files)
        .map((path) => `${ORIGIN}/${path}`)
        .toSorted(),
    );
    expect(kept.get(`${ORIGIN}/index.html`)?.body).toBe('<html>a</html>');
    expect(kept.get(`${ORIGIN}/index.html`)?.type).toBe('text/html');
    expect(site.asked.toSorted()).toEqual(
      Object.keys(A.files)
        .map((path) => `/${path}`)
        .toSorted(),
    );
  });

  it.each([
    ['断网', 'network'],
    ['静态站回 404', 404],
    ['内容和清单对不上（发布到一半，混进了下一次的文件）', 'wrong'],
  ] as const)('%s：装入失败，这次的缓存整个删掉', async (_name, fault) => {
    const { shell: a, caches } = shell(
      A,
      memoryCaches(),
      staticSite(A.files, { 'assets/IssuePage-aaaaaaaa.js': fault }),
    );

    await expect(a.install()).rejects.toThrow();

    expect(caches.held.has(A.manifest.cache)).toBe(false);
  });

  it('一个失败后其余还没下完的取消，不等它们', async () => {
    const site = staticSite(A.files, { 'assets/index-aaaaaaaa.js': 'hang', 'icons/icon-192.png': 404 });
    const { shell: a, caches } = shell(A, memoryCaches(), site);

    await expect(a.install()).rejects.toThrow();

    expect(site.aborted).toEqual(['/assets/index-aaaaaaaa.js']);
    expect(caches.held.has(A.manifest.cache)).toBe(false);
  });

  it('装到一半时缓存里没有 index.html：它等别的文件都存好了才存，有它的缓存才是装完整的', async () => {
    const caches = memoryCaches();

    await cutShort(A, caches, 'assets/IssuePage-aaaaaaaa.js');

    expect(filesIn(caches, A.manifest.cache)).toEqual(
      ['assets/index-aaaaaaaa.js', 'icons/icon-192.png', 'manifest.webmanifest'].map((path) => `${ORIGIN}/${path}`),
    );
  });

  it('上一次装到一半（iOS 中途结束了 worker）留下的不算：重装时照样全部下载核对', async () => {
    const caches = memoryCaches();
    // Cut short with no chance to clean up: one file in, and it is not even this build's.
    await (await caches.open(A.manifest.cache)).put(`${ORIGIN}/assets/index-aaaaaaaa.js`, new Response('half'));
    const site = staticSite(A.files);

    await shell(A, caches, site).shell.install();

    expect(site.asked).toHaveLength(Object.keys(A.files).length);
    expect(filesIn(caches, A.manifest.cache)).toHaveLength(Object.keys(A.files).length);
    expect(caches.held.get(A.manifest.cache)?.get(`${ORIGIN}/assets/index-aaaaaaaa.js`)?.body).toBe('code a');
  });

  it('同名的缓存已经装完整（回滚到还留着的构建）：原样留着、照常可用，不删也不重新下载', async () => {
    const caches = memoryCaches();
    await shell(A, caches, staticSite(A.files)).shell.install();
    // The site cannot be reached now: a reinstall that dropped the cache first would lose it.
    const site = staticSite(A.files, { 'index.html': 'network', 'assets/IssuePage-aaaaaaaa.js': 'network' });

    await shell(A, caches, site).shell.install();

    expect(site.asked).toEqual([]);
    expect(filesIn(caches, A.manifest.cache)).toHaveLength(Object.keys(A.files).length);
    const { shell: a } = shell(A, caches, site);
    expect(await (await a.respond(get('/assets/IssuePage-aaaaaaaa.js')))?.text()).toBe('issue page a');
    expect(await (await a.respond(navigate('/')))?.text()).toBe('<html>a</html>');
  });

  it('没有外壳（本机页面、开发）：什么都不下载，不建缓存', async () => {
    const { shell: empty, caches, site } = shell(none, memoryCaches(), staticSite(A.files));

    await empty.install();

    expect(site.asked).toEqual([]);
    expect(caches.held.size).toBe(0);
  });
});

describe('回答请求', () => {
  /** The builds released one after another, each opened: the last one serves now. */
  async function installed(...builds: Array<Build>) {
    const caches = memoryCaches();
    for (const each of builds) await serve(each, caches);
    return caches;
  }

  it('页面的导航（首页、深链接、/probe、通知的入口）都回缓存里这个构建的 index.html，不走网络', async () => {
    const caches = await installed(A);
    const site = staticSite(B.files);
    const { shell: a } = shell(A, caches, site);

    for (const path of ['/', '/issues/iss_01/sessions?session=ses_1', '/probe', '/notification?x=1', '/account/cli/authorize?code=ABCD-EFGH']) {
      const answer = await a.respond(navigate(path));
      expect(await answer?.text(), path).toBe('<html>a</html>');
    }
    expect(site.asked).toEqual([]);
  });

  it('缓存里没有 index.html（被系统清掉）：导航走网络', async () => {
    const site = staticSite(B.files);
    const { shell: a } = shell(A, memoryCaches(), site);

    expect(await (await a.respond(navigate('/')))?.text()).toBe('<html>b</html>');
    expect(site.asked).toEqual(['/']);
  });

  it('清单里的文件先查本构建的缓存，再查上一代的；都没有才走网络', async () => {
    const caches = await installed(A, B);
    const site = staticSite({ 'assets/Later-cccccccc.js': 'later' });
    const { shell: b } = shell(B, caches, site);

    // This build's own, though the build before has a file of the same name.
    expect(await (await b.respond(get('/manifest.webmanifest')))?.text()).toBe('{"v":"b"}');
    // A page of the build before, taken over by this worker, loads its own chunk.
    expect(await (await b.respond(get('/assets/IssuePage-aaaaaaaa.js')))?.text()).toBe('issue page a');
    expect(site.asked).toEqual([]);
    // Neither has it.
    expect(await (await b.respond(get('/assets/Later-cccccccc.js')))?.text()).toBe('later');
    expect(site.asked).toEqual(['/assets/Later-cccccccc.js']);
  });

  it.each([
    ['没装完', (caches: MemoryCaches) => cutShort(B, caches, 'icons/icon-192.png')],
    ['装完整了但没接管过', (caches: MemoryCaches) => shell(B, caches, staticSite(B.files)).shell.install()],
  ])('%s的缓存不算一代：不从它取文件', async (_name, leave) => {
    const caches = await installed(A);
    await leave(caches);
    const site = staticSite({ 'assets/index-bbbbbbbb.js': 'code b from the site' });
    const { shell: a } = shell(A, caches, site);

    expect(await (await a.respond(get('/assets/index-bbbbbbbb.js')))?.text()).toBe('code b from the site');
    expect(site.asked).toEqual(['/assets/index-bbbbbbbb.js']);
  });

  it('导航到清单里的文件（manifest）回那个文件，不回页面', async () => {
    const { shell: a } = shell(A, await installed(A));

    expect(await (await a.respond(navigate('/manifest.webmanifest')))?.text()).toBe('{"v":"a"}');
  });

  it.each([
    ['别的源', { url: 'https://relay.vibench.dev/x', method: 'GET', mode: 'cors' }],
    ['不是 GET', { url: `${ORIGIN}/`, method: 'POST', mode: 'navigate' }],
    ['产物下载', navigate('/__download/dl_1')],
    ['属于主机的路径', navigate('/api/version')],
    ['主机的命令行下载', navigate('/cli/download')],
    ['build.json', navigate('/build.json')],
    ['sw.js', get('/sw.js')],
    ['第三方许可', navigate('/third-party-licenses.md')],
  ] as const)('不接管：%s', async (_name, request) => {
    const { shell: a } = shell(A, await installed(A));

    expect(a.respond(request)).toBeUndefined();
  });

  it('页面不在用的文件（不在清单里）：走网络，不拿页面顶替', async () => {
    const site = staticSite({ 'robots.txt': 'User-agent: *', 'index.html': '<html>b</html>' });
    const { shell: a } = shell(A, await installed(A), site);

    expect(await (await a.respond(get('/robots.txt')))?.text()).toBe('User-agent: *');
    expect(site.asked).toEqual(['/robots.txt']);
  });

  it('没有外壳：什么都不接管', async () => {
    const { shell: empty } = shell(none, await installed(A));

    expect(empty.respond(navigate('/'))).toBeUndefined();
    expect(empty.respond(get('/assets/index-aaaaaaaa.js'))).toBeUndefined();
  });
});

describe('接管：上一代按接管的先后认，清理旧缓存', () => {
  const C = build('c', { 'index.html': '<html>c</html>' });
  const D = build('d', { 'index.html': '<html>d</html>' });

  /** The site has only `of`'s files now: the chunks of the builds before are not on it any more. */
  const install = async (of: Build, caches: MemoryCaches) => {
    const site = staticSite(of.files);
    const { shell: installing } = shell(of, caches, site);
    await installing.install();
    return { shell: installing, site };
  };

  /** A's chunk, as a page of A asks for it: from the shell, not the site. */
  async function expectAChunk(served: OfflineShell, site: { asked: string[] }) {
    const chunk = await served.respond(get('/assets/IssuePage-aaaaaaaa.js'));
    expect(chunk?.status).toBe(200);
    expect(await chunk?.text()).toBe('issue page a');
    expect(site.asked).not.toContain('/assets/IssuePage-aaaaaaaa.js');
  }

  it('留下这个构建和上一代，更早的删掉；别的缓存不碰', async () => {
    const caches = memoryCaches();
    await caches.open('someone-else');

    for (const each of [A, B, C]) await serve(each, caches);

    expect([...caches.held.keys()]).toEqual(['someone-else', B.manifest.cache, C.manifest.cache]);
  });

  it('A 正在用、B 装到一半被结束、C 装好接管：留下 A 和 C、删掉 B，A 的页面照常从缓存取到自己的代码块', async () => {
    const caches = memoryCaches();
    await serve(A, caches);
    await cutShort(B, caches, 'icons/icon-192.png');
    const { shell: c, site } = await install(C, caches);

    await c.takeOver();

    expect([...caches.held.keys()]).toEqual([A.manifest.cache, C.manifest.cache]);
    await expectAChunk(c, site);
  });

  it('A 正在用、B 装完整但没接管就被结束、C 装好接管：留下 A 和 C、删掉 B，A 的代码块照常取到', async () => {
    const caches = memoryCaches();
    await serve(A, caches);
    // Installed whole, then ended before it took over: it never served a page.
    await install(B, caches);
    const { shell: c, site } = await install(C, caches);

    await c.takeOver();

    expect([...caches.held.keys()]).toEqual([A.manifest.cache, C.manifest.cache]);
    await expectAChunk(c, site);
  });

  it('发布 C、回滚到 A、打开 A 的新页面、再发布 B：上一代是回滚后在用的 A，不是更晚建的 C；A 的页面照常取到没取过的代码块', async () => {
    const caches = memoryCaches();
    await serve(A, caches);
    await serve(C, caches);
    // Rolled back: A's cache is kept whole still, so A's worker takes over again without fetching a thing.
    const back = await serve(A, caches);
    expect([...caches.held.keys()]).toEqual([A.manifest.cache, C.manifest.cache]);
    expect(await (await back.respond(navigate('/')))?.text()).toBe('<html>a</html>');
    const { shell: b, site } = await install(B, caches);

    await b.takeOver();

    expect([...caches.held.keys()]).toEqual([A.manifest.cache, B.manifest.cache]);
    await expectAChunk(b, site);
  });

  it('中断留下的几个缓存都删掉，上一代留下', async () => {
    const caches = memoryCaches();
    await serve(A, caches);
    await cutShort(B, caches, 'icons/icon-192.png');
    await cutShort(C, caches, 'index.html');

    await serve(D, caches);

    expect([...caches.held.keys()]).toEqual([A.manifest.cache, D.manifest.cache]);
  });

  it.each([
    ['正在装入（还没装完）', (caches: MemoryCaches) => cutShort(D, caches, 'index.html')],
    ['已经装好、还没接管', (caches: MemoryCaches) => install(D, caches)],
  ])('C 接管时更新的构建%s（最新建的缓存）：它、C 和上一代 B 都留下', async (_name, leave) => {
    const caches = memoryCaches();
    for (const each of [A, B]) await serve(each, caches);
    const { shell: c } = await install(C, caches);
    await leave(caches);

    await c.takeOver();

    expect([...caches.held.keys()]).toEqual([B.manifest.cache, C.manifest.cache, D.manifest.cache]);
  });

  it('没有外壳：不删任何缓存', async () => {
    const caches = memoryCaches();
    await serve(A, caches);

    await shell(none, caches).shell.takeOver();

    expect([...caches.held.keys()]).toEqual([A.manifest.cache]);
  });
});
