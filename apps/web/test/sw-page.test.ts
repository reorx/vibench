import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { samePair, type VersionPair } from '../src/lib/connection/versions.ts';
import { pageRecordPath, SHELL_NOT_THERE, SHELL_USED } from '../src/lib/shell-protocol.ts';
import type { OfflineShell } from '../sw/shell.ts';
import {
  type Build,
  build,
  type Fault,
  filesIn,
  get,
  IMMUTABLE,
  keptOnSite,
  memoryCaches,
  opened,
  ORIGIN,
  released,
  shell,
  type Site,
  staticSite,
  versions,
} from './support/shell-site.ts';

// Which build the service worker keeps and serves (kb/plans/2026-12-24-continuous-release/phone-page.md):
// the page and its Mac must have the same versions, and the site has released past both. The last page of
// every pair of versions stays on the site; the worker, always the site's latest, takes the one the Mac
// said last, on installing and when a page asks (SHELL_USE).

/** One build per API version, unless a test needs a second. */
const page = (name: string, api: number): Build =>
  build(
    name,
    {
      'index.html': `<html>${name}</html>`,
      [`assets/index-${name.repeat(8).slice(0, 8)}.js`]: `code ${name}`,
      'assets/shared-00000000.js': 'shared',
      'manifest.webmanifest': `{"v":"${name}"}`,
    },
    versions(api),
  );

const A = page('a', 1);
const B = page('b', 2);
const C = page('c', 3);
const html = (of: Build) => of.files['index.html']!;

/** A phone with A's page kept and served, by a worker of A. */
async function phoneWithA() {
  const caches = memoryCaches();
  const { shell: a } = shell(A, caches, staticSite(A.files), () => A.manifest.versions);
  await a.install();
  await a.takeOver();
  return { caches, a };
}

describe('装入时选哪个构建：配对的 Mac 说的那一对，不是站上最新的', () => {
  it('网页 A、Mac 到 B、站上是 C：装 B，断网也能打开', async () => {
    const { caches } = await phoneWithA();
    const site = staticSite(released(A, B, C));
    const { shell: latest } = shell(C, caches, site, () => B.manifest.versions);

    await latest.install();
    await latest.takeOver();

    site.offline = true;
    expect(await opened(latest)).toBe(html(B));
    expect((await latest.current()).versions).toEqual(B.manifest.versions);
    expect(filesIn(caches, B.manifest.cache)).toEqual(
      Object.keys(B.files)
        .map((path) => `${ORIGIN}/${path}`)
        .toSorted(),
    );
    // Its assets where every build's are, its other files where the site keeps this build's.
    expect(site.asked).toEqual(
      expect.arrayContaining(['/pages/2-1.json', '/pages/b/index.html', '/assets/index-bbbbbbbb.js']),
    );
    expect(site.asked).not.toContain('/index.html');
  });

  it.each([
    ['没有配对', undefined, {}, C, false],
    ['Mac 和站上最新的一样', C, {}, C, false],
    ['Mac 是 B', B, {}, B, true],
    ['Mac 退回 A，A 还留在手机上', A, {}, A, true],
    ['Mac 是 B，站上没有 B', B, { [pageRecordPath(B.manifest.versions)]: 404 }, C, true],
  ] as [string, Build | undefined, Record<string, Fault>, Build, boolean][])(
    '%s',
    async (_name, mac, faults, served, asks) => {
      const { caches } = await phoneWithA();
      const site = staticSite(released(A, B, C), faults);
      const { shell: latest } = shell(C, caches, site, () => mac?.manifest.versions);

      await latest.install();
      await latest.takeOver();

      expect(await opened(latest)).toBe(html(served));
      expect(site.asked.some((path) => path.startsWith('/pages/'))).toBe(asks);
    },
  );

  it.each([
    ['问不到那一对（断网）', { 'pages/2-1.json': 'network' }],
    ['站点回 500', { 'pages/2-1.json': 500 }],
    ['站点没配规则，拿页面顶替', 'the page'],
    ['那一对的文件少一个', { 'pages/b/index.html': 404 }],
    ['那一对的文件内容不对', { 'assets/index-bbbbbbbb.js': 'wrong' }],
  ] as [string, Record<string, Fault> | 'the page'][])('%s：这次不装，原来的网页照常打开', async (_name, fault) => {
    const { caches, a } = await phoneWithA();
    const files = released(A, B, C);
    if (fault === 'the page') files['pages/2-1.json'] = files['index.html']!;
    const site = staticSite(files, fault === 'the page' ? {} : fault);
    const { shell: latest } = shell(C, caches, site, () => B.manifest.versions);

    await expect(latest.install()).rejects.toThrow();

    expect([...caches.held.keys()]).toEqual([A.manifest.cache]);
    expect(await opened(a)).toBe(html(A));
  });

  it('装 B 时用 B 自己的 CSP，不用站点现在的', async () => {
    const { caches } = await phoneWithA();
    const { shell: latest } = shell(C, caches, staticSite(released(A, B, C)), () => B.manifest.versions);

    await latest.install();

    expect(caches.held.get(B.manifest.cache)?.get(`${ORIGIN}/index.html`)?.csp).toBe(B.csp);
  });

  it('B 的 index.html 从不变的地址取来，交给浏览器时不说不变：换了网页，同一个地址就是另一份', async () => {
    const { caches } = await phoneWithA();
    const { shell: latest } = shell(C, caches, staticSite(released(A, B, C)), () => B.manifest.versions);
    await latest.install();
    await latest.takeOver();

    const said = async (path: string) => (await latest.respond(get(path)))?.headers.get('Cache-Control');
    expect(await said('/index.html')).toBe('no-cache');
    expect(await said('/assets/index-bbbbbbbb.js')).toBe(IMMUTABLE);
  });

  it('装好以后、接管之前 Mac 又换了版本，手机已经有那一版：接管时用新的那一版', async () => {
    const { caches, a } = await phoneWithA();
    let mac = A;
    const site = staticSite(released(A, B, C));
    const { shell: latest } = shell(C, caches, site, () => mac.manifest.versions);
    await latest.install();
    // The page found B meanwhile and asked the worker before.
    mac = B;
    const { shell: before } = shell(A, caches, site, () => mac.manifest.versions);
    expect((await before.use(B.manifest.versions)).type).toBe(SHELL_USED);

    await latest.takeOver();

    expect(await opened(latest)).toBe(html(B));
    expect((await a.respond(get('/assets/index-aaaaaaaa.js')))?.status).toBe(200);
  });

  it('装好以后 worker 被浏览器结束、重新启动再接管：仍是装好的那一版', async () => {
    const { caches } = await phoneWithA();
    const site = staticSite(released(A, B, C));
    await shell(C, caches, site, () => B.manifest.versions).shell.install();
    const { shell: again } = shell(C, caches, site, () => B.manifest.versions);

    await again.takeOver();

    expect(await opened(again)).toBe(html(B));
  });

  it.each([
    ['接着接管', false],
    ['接管前被浏览器结束、重新启动', true],
  ])('站上删掉了手机正用着的那一对（旧网页有漏洞）：下一个 worker 不再用手机里的那份（%s）', async (_name, restarted) => {
    const { caches } = await phoneWithA();
    const mac = () => A.manifest.versions;
    const site = staticSite(released(A, B, C), { [pageRecordPath(A.manifest.versions)]: 404 });
    const { shell: latest } = shell(C, caches, site, mac);
    await latest.install();

    const active = restarted ? shell(C, caches, site, mac).shell : latest;
    await active.takeOver();

    expect(await opened(active)).toBe(html(C));
    expect(await active.follow()).toEqual({ type: SHELL_NOT_THERE, reason: 'none' });
    expect(await opened(active)).toBe(html(C));
  });

  it('同一版有两个 worker 同时在下载，后结束的那个断了网：先装好的照常用', async () => {
    const { caches } = await phoneWithA();
    const host = () => B.manifest.versions;
    const lost = Promise.withResolvers<never>();
    const site = staticSite(released(A, B, C));
    const cut: Site = {
      ...site,
      fetch: (input, init) =>
        input === `${ORIGIN}/assets/index-bbbbbbbb.js` ? lost.promise : site.fetch(input, init),
    };
    const install = shell(C, caches, cut, host).shell.install();
    await expect.poll(() => filesIn(caches, B.manifest.cache).length).toBe(2);
    const { shell: active } = shell(A, caches, site, host);

    expect(await active.use(B.manifest.versions)).toEqual({ type: SHELL_USED, build: 'b' });
    lost.reject(new TypeError('Failed to fetch'));
    await expect(install).rejects.toThrow();

    site.offline = true;
    expect(await opened(active)).toBe(html(B));
    expect(filesIn(caches, B.manifest.cache)).toHaveLength(4);
  });
});

describe('页面要哪一对（SHELL_USE）', () => {
  /** A phone on C's page and worker, the site with all three. */
  async function phoneWithC(faults: Record<string, Fault> = {}, files = released(A, B, C)) {
    const caches = memoryCaches();
    const { shell: first } = shell(C, caches, staticSite(C.files));
    await first.install();
    await first.takeOver();
    const site = staticSite(files, faults);
    return { caches, site, served: shell(C, caches, site).shell };
  }

  it('正在用的就是：不联网，直接说在用', async () => {
    const { served, site } = await phoneWithC();

    expect(await served.use(C.manifest.versions)).toEqual({ type: SHELL_USED, build: 'c' });
    expect(site.asked).toEqual([]);
  });

  it('站上有：装好再说，之后打开就是它，断网也一样', async () => {
    const { served, site } = await phoneWithC();

    expect(await served.use(B.manifest.versions)).toEqual({ type: SHELL_USED, build: 'b' });

    site.offline = true;
    expect(await opened(served)).toBe(html(B));
    // The page still open is C's: its files are kept.
    expect(await (await served.respond(get('/assets/index-cccccccc.js')))?.text()).toBe('code c');
  });

  it.each([
    ['站上没有这一对', { 'pages/2-1.json': 404 }, 'none'],
    ['断网', { 'pages/2-1.json': 'network' }, 'offline'],
    ['下载到一半断网', { 'assets/index-bbbbbbbb.js': 'network' }, 'offline'],
  ] as [string, Record<string, Fault>, string][])('%s：说没有换成，原来的照常打开', async (_name, faults, reason) => {
    const { served, caches } = await phoneWithC(faults);

    expect(await served.use(B.manifest.versions)).toEqual({ type: SHELL_NOT_THERE, reason });

    expect(await opened(served)).toBe(html(C));
    expect([...caches.held.keys()]).toEqual([C.manifest.cache]);
  });

  it('断网没换成，联网后再要：换成', async () => {
    const { served, site } = await phoneWithC({ 'assets/index-bbbbbbbb.js': 'network' });
    await served.use(B.manifest.versions);

    site.faults = {};

    expect(await served.use(B.manifest.versions)).toEqual({ type: SHELL_USED, build: 'b' });
    expect(await opened(served)).toBe(html(B));
  });

  it('站上删掉了这一对（旧网页有漏洞）：手机上留着的那份也不再用', async () => {
    const { served, site } = await phoneWithC();
    await served.use(B.manifest.versions);
    await served.use(C.manifest.versions);
    site.faults = { 'pages/2-1.json': 404 };

    expect(await served.use(B.manifest.versions)).toEqual({ type: SHELL_NOT_THERE, reason: 'none' });
    expect(await opened(served)).toBe(html(C));
  });

  it('先要的那一对下得慢，这时又要了另一对：一个一个来，停在后要的那一对', async () => {
    const { caches, site } = await phoneWithC();
    const slow = Promise.withResolvers<void>();
    const waits: Site = {
      ...site,
      fetch: async (input, init) => {
        if (input === `${ORIGIN}/pages/1-1.json`) await slow.promise;
        return site.fetch(input, init);
      },
    };
    const { shell: served } = shell(C, caches, waits);

    const first = served.use(A.manifest.versions);
    const second = served.use(B.manifest.versions);
    await new Promise((resolve) => setTimeout(resolve, 10));
    slow.resolve();

    expect([(await first).type, (await second).type]).toEqual([SHELL_USED, SHELL_USED]);
    expect(await opened(served)).toBe(html(B));
  });

  it('旧网页不会要（没有 SHELL_USE）：worker 照它写下的 Mac 版本换', async () => {
    const caches = memoryCaches();
    const site = staticSite(released(A, B, C));
    let mac: Build | undefined;
    const { shell: served } = shell(C, caches, site, () => mac?.manifest.versions);
    await served.install();
    await served.takeOver();

    expect(await served.follow()).toBe('unchanged');
    mac = C;
    expect(await served.follow()).toBe('unchanged');
    mac = A;
    expect(await served.follow()).toEqual({ type: SHELL_USED, build: 'a' });
    expect(await opened(served)).toBe(html(A));
  });
});

// ---- any order of releases, updates and rollbacks ----------------------------------------------------

type Step =
  | { do: 'release'; newVersions: boolean }
  | { do: 'mac'; to: number }
  | { do: 'withdraw'; which: number }
  | { do: 'network'; on: boolean }
  | { do: 'install' }
  | { do: 'open' }
  | { do: 'restart' };

const steps = fc.array(
  fc.oneof(
    { weight: 3, arbitrary: fc.record({ do: fc.constant('release' as const), newVersions: fc.boolean() }) },
    { weight: 3, arbitrary: fc.record({ do: fc.constant('mac' as const), to: fc.nat(20) }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant('withdraw' as const), which: fc.nat(20) }) },
    { weight: 2, arbitrary: fc.record({ do: fc.constant('network' as const), on: fc.boolean() }) },
    { weight: 3, arbitrary: fc.constant({ do: 'install' as const }) },
    { weight: 5, arbitrary: fc.constant({ do: 'open' as const }) },
    { weight: 1, arbitrary: fc.constant({ do: 'restart' as const }) },
  ),
  { minLength: 1, maxLength: 25 },
) satisfies fc.Arbitrary<Step[]>;

/** A phone, its Mac and the site, played through steps as the browser and the page do them. */
class Story {
  readonly builds: Build[] = [];
  readonly site: Site = staticSite({});
  readonly caches = memoryCaches();
  mac: Build;
  /** What the page wrote down of its Mac (PairingStore's version record). */
  record: VersionPair | undefined;
  worker: { of: Build; shell: OfflineShell } | undefined;

  constructor() {
    this.release(true);
    this.mac = this.builds[0]!;
  }

  release(newVersions: boolean): void {
    const api = (this.builds.at(-1)?.manifest.versions.apiVersion ?? 0) + (newVersions ? 1 : 0);
    const next = page(`r${this.builds.length}`, api);
    this.builds.push(next);
    Object.assign(this.site.files, keptOnSite(next), next.files);
  }

  /** The record of these versions goes from the site, unless the Mac is at them. */
  withdraw(of: Build): void {
    if (!samePair(of.manifest.versions, this.mac.manifest.versions))
      delete this.site.files[pageRecordPath(of.manifest.versions)];
  }

  /** The browser finds the site's sw.js new. */
  async install(): Promise<void> {
    const of = this.builds.at(-1)!;
    if (this.site.offline || this.worker?.of === of) return;
    const next = this.start(of);
    if (
      await next.install().then(
        () => true,
        () => false,
      )
    ) {
      await next.takeOver();
      this.worker = { of, shell: next };
    }
  }

  /** The browser ended the worker and starts it again: it serves what it served, from what it kept alone. */
  async restart(): Promise<void> {
    if (!this.worker) return;
    const { offline } = this.site;
    this.site.offline = true;
    const before = await this.load();
    this.worker.shell = this.start(this.worker.of);
    expect(await this.load(), 'the page after the worker started again').toBe(before);
    this.site.offline = offline;
  }

  private start(of: Build): OfflineShell {
    return shell(of, this.caches, this.site, () => this.record).shell;
  }

  private async load(): Promise<Build | undefined> {
    const text = this.worker
      ? await opened(this.worker.shell).catch(() => undefined)
      : this.site.offline
        ? undefined
        : this.site.files['index.html'];
    return this.builds.find((each) => html(each) === text);
  }

  /** The page is opened, reaches its Mac if it can, and changes as version-control.ts does; how often it reloaded. */
  async open(): Promise<{ page: Build | undefined; reloads: number }> {
    let page = await this.load();
    // Once a worker has taken over, opening never needs the network.
    if (this.worker) expect(page, 'the page opens').toBeDefined();
    const from = new Set<Build>();
    while (page && !this.site.offline) {
      this.record = this.mac.manifest.versions;
      if (samePair(page.manifest.versions, this.record) || !this.worker || from.has(page)) break;
      if ((await this.worker.shell.use(this.record)).type !== SHELL_USED) break;
      from.add(page);
      page = await this.load();
    }
    return { page, reloads: from.size };
  }

  async play(step: Step): Promise<void> {
    switch (step.do) {
      case 'release':
        return this.release(step.newVersions);
      case 'mac':
        this.mac = this.builds[step.to % this.builds.length]!;
        // The site keeps every pair of the last ninety days, and a Mac that is not older than that.
        Object.assign(this.site.files, this.lastOf(this.mac));
        return;
      case 'withdraw':
        return this.withdraw(this.builds[step.which % this.builds.length]!);
      case 'network':
        this.site.offline = !step.on;
        return;
      case 'install':
        return this.install();
      case 'open': {
        const { reloads } = await this.open();
        expect(reloads, 'reloads').toBeLessThanOrEqual(1);
        return;
      }
      case 'restart':
        return this.restart();
    }
  }

  private lastOf(of: Build): Record<string, string> {
    return keptOnSite(this.builds.findLast((each) => samePair(each.manifest.versions, of.manifest.versions))!);
  }
}

describe('任意顺序的发布、更新、退回、断网、装 worker、打开', () => {
  it('每次打开最多刷新一次；联网打开后总停在 Mac 那一对，断网再开还是它', async () => {
    await fc.assert(
      fc.asyncProperty(steps, async (sequence) => {
        const story = new Story();
        for (const step of sequence) await story.play(step);

        story.site.offline = false;
        await story.install();
        const { page: last, reloads } = await story.open();

        expect(reloads).toBeLessThanOrEqual(1);
        expect(last?.manifest.versions).toEqual(story.mac.manifest.versions);
        story.site.offline = true;
        const { page: again } = await story.open();
        expect(again?.manifest.versions).toEqual(story.mac.manifest.versions);
      }),
    );
  });
});
