import { onlineManager, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import type { CoordinatorSummary } from '../src/lib/api/types.ts';
import { nextPathFrom } from '../src/lib/auth-redirect.ts';
import { PAGE_DISCOVERY, versionHeaders } from '../src/lib/connection/versions.ts';
import { threadEntries } from '../src/lib/coordinator-thread-cache.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import type { EventSourceLike } from '../src/lib/stream.ts';
import { detailOf, summaryOf, userSays } from '../src/storybook/coordinator/build.ts';
import { overviewView } from '../src/storybook/coordinator/project.ts';
// Compiled while the file loads, not within the first test's time: each test imports it anew.
import '../src/app/runtime.ts';

// What a page asks as it opens, before anything has answered (src/app/first-reads.ts), and what becomes of
// those answers: the app's own runtime, with the server played by hand.

vi.mock('@/pages/coordinator-routes.ts', () => ({}));
vi.mock('@/features/deck/DeckPage.tsx', () => ({}));
vi.mock('@/features/sidebar/Sidebar.tsx', () => ({}));
vi.mock('@/features/sidebar/PhoneShell.tsx', () => ({}));

interface Asked {
  method: string;
  url: string;
  answer: (status: number, body: unknown, versions?: { apiVersion: number; tunnelVersion: number }) => void;
}

interface Source extends EventSourceLike {
  url: string;
  readyState: number;
}

const HERE = 'crd_1';
const AT = '2026-12-22T07:00:00.000Z';
const s = deckExample();
const USER = { id: 'usr_1', username: 'reorx' };
const NEWER = { ...PAGE_DISCOVERY, apiVersion: PAGE_DISCOVERY.apiVersion + 1 };

function storage(): Storage {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  } as Storage;
}

/** Opens the app at `address` as the Mac's own page. Nothing answers until the test does. */
async function open(address: string, { phone = false, sessionStorage = storage() } = {}) {
  const { pathname, search } = new URL(address, 'http://localhost');
  const asked: Asked[] = [];
  const sources: Source[] = [];
  const page = Object.assign(new EventTarget(), {
    location: { pathname, search },
    history: { replaceState: () => undefined },
    localStorage: storage(),
    sessionStorage,
    matchMedia: (query: string) => ({ matches: query === '(min-width: 768px)' && !phone }),
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true }));
  // Its own handle would keep the test process open.
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'fetch',
    (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve) =>
        asked.push({
          method: init.method ?? 'GET',
          url,
          answer: (status, body, versions = PAGE_DISCOVERY) =>
            resolve(Response.json(body, { status, headers: versionHeaders(versions) })),
        }),
      ),
  );
  vi.stubGlobal(
    'EventSource',
    class {
      onmessage = null;
      onerror = null;
      readyState = 0;
      constructor(readonly url: string) {
        sources.push(this);
      }
      close() {
        this.readyState = 2;
      }
    },
  );
  const runtime = await import('../src/app/runtime.ts');
  const { coordinatorCode, deckCode, phoneCode, sidebarCode } = await import('../src/app/first-reads.ts');
  const location = { pathname, search };
  const went: string[] = [];
  runtime.routerRef.current = {
    state: { location },
    navigate: (to) => {
      went.push(to);
      const next = new URL(to, 'http://localhost');
      Object.assign(location, { pathname: next.pathname, search: next.search });
    },
  };
  runtime.startRuntime({ kind: 'local' });
  await settle();
  /** The oldest request to `url` not answered yet, taken off the list. */
  const take = (url: string): Asked => {
    const at = asked.findIndex((each) => each.url === url);
    if (at < 0) throw new Error(`no request to ${url}; waiting: ${asked.map((each) => each.url).join(', ')}`);
    return asked.splice(at, 1)[0]!;
  };
  const answer = async (url: string, body: unknown) => {
    take(url).answer(200, body);
    await settle();
  };
  const say = async (message: unknown) => {
    sources.at(-1)!.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
    await settle();
  };
  const ready = () => say({ type: 'ready', streamId: 'str_1', versions: PAGE_DISCOVERY });
  const waiting = () => asked.map(({ method, url }) => `${method} ${url}`);
  /** The page code here already. */
  const codes = { coordinators: coordinatorCode, deck: deckCode, phone: phoneCode, sidebar: sidebarCode };
  const downloaded = () => Object.entries(codes).flatMap(([name, code]) => (code.here ? [name] : []));
  return { ...runtime, downloaded, asked, sources, went, take, answer, say, ready, waiting };
}

/** Lets what was answered run on: a Response's body takes a few turns of the event loop. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

const row = (title: string): CoordinatorSummary => summaryOf(HERE, { title });
const overview = (rev: number, title: string, lastSeq = 1) =>
  overviewView(detailOf(row(title), { rev, lastSeq, stableSeq: lastSeq }));
const thread = (rev: number, words: string[]) => ({
  rev,
  entries: words.map((text, at) => userSays(at + 1, AT, text, 1)),
  blocks: [],
  hasBefore: false,
  hasAfter: false,
  lastSeq: words.length,
  stableSeq: words.length,
});

const OPENING = ['GET /api/version', 'GET /api/auth/me'];
const WORK = `/api/coordinators/${HERE}`;
const SIDEBAR = ['attention', 'coordinators', 'layout'].map((name) => `/api/deck/${name}`);
const DECK = [
  ...SIDEBAR,
  ...['projects', 'start-settings', 'stats', 'issues?group=open'].map((name) => `/api/deck/${name}`),
];

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

it('同版本整页打开通知、返回、手动刷新，没发的字只还一份，断开后不写回', async () => {
  const sessionStorage = storage();
  const load = async (address: string) => {
    vi.resetModules();
    return open(address, { phone: true, sessionStorage });
  };
  const work = '/coordinators/' + HERE;
  const first = await load(work);
  await first.answer('/api/version', PAGE_DISCOVERY);
  first.coordinatorDrafts.edit(HERE, '  先看窄屏\n');
  for (const address of [
    `/notification?host=local&version=${PAGE_DISCOVERY.apiVersion}&coordinator=crd_2&question=2`,
    work,
    work,
  ]) {
    window.dispatchEvent(new Event('pagehide'));
    const page = await load(address);
    expect(page.coordinatorDrafts.get(HERE).text).toBe('  先看窄屏\n');
    expect(page.drafts.peek('coordinators', (value) => value)).toBeUndefined();
  }
  const current = await import('../src/app/runtime.ts');
  current.drafts.keep('message', () => '旧主机');
  current.forgetHost();
  window.dispatchEvent(new Event('pagehide'));
  expect(sessionStorage.getItem('vibench:reload-drafts')).toBeNull();
});

describe('打开页面：什么都没回答之前就都发出去了', () => {
  it.each([
    ['手机上打开就是列表', '/', true, ['phone'], [...SIDEBAR, '/api/deck/projects']],
    [
      '手机首页',
      '/deck',
      true,
      ['deck', 'phone'],
      ['attention', 'projects', 'start-settings', 'stats', 'issues?group=open'].map((name) => `/api/deck/${name}`),
    ],
    [
      '手机上的一个项目',
      '/projects/prj_a',
      true,
      ['deck', 'phone'],
      ['attention', 'projects', 'start-settings', 'stats?projectId=prj_a', 'issues?projectId=prj_a&group=open'].map(
        (name) => `/api/deck/${name}`,
      ),
    ],
    ['桌面上新建 Coordinator', '/?new=1', false, ['deck', 'sidebar'], DECK],
    ['桌面首页', '/', false, ['deck', 'sidebar'], DECK],
    [
      '桌面的一个项目',
      '/projects/prj_a',
      false,
      ['deck', 'sidebar'],
      [
        ...SIDEBAR,
        '/api/deck/projects',
        '/api/deck/start-settings',
        '/api/deck/stats?projectId=prj_a',
        '/api/deck/issues?projectId=prj_a&group=open',
      ],
    ],
    ['手机工作页', `/coordinators/${HERE}?reply=3`, true, ['coordinators', 'phone'], [WORK, `${WORK}/thread`, '/api/projects']],
    [
      '桌面工作页',
      `/coordinators/${HERE}/`,
      false,
      ['coordinators', 'sidebar'],
      [...SIDEBAR, WORK, `${WORK}/thread`, '/api/projects'],
    ],
  ])('%s：版本、登录、推送通道、页面代码和第一份读取', async (_name, address, phone, code, reads) => {
    const t = await open(address, { phone });

    expect(t.waiting().sort()).toEqual([...OPENING, ...reads.map((url) => `GET ${url}`)].sort());
    expect(t.sources.map((source) => source.url)).toEqual([
      `/api/stream?apiVersion=${PAGE_DISCOVERY.apiVersion}&tunnelVersion=${PAGE_DISCOVERY.tunnelVersion}`,
    ]);
    expect(t.downloaded()).toEqual(code);
  });

  it.each(['/v1/projects', '/devices', '/projects/prj_a?state=open', `/coordinators/${HERE}/report`])(
    '别的页面 %s：只有版本、登录和推送通道',
    async (address) => {
      const t = await open(address);
      expect(t.waiting().sort()).toEqual([...OPENING].sort());
      expect(t.sources).toHaveLength(1);
      expect(t.downloaded()).toEqual([]);
    },
  );

  it.each(['/login', '/login?next=%2Fcoordinators%2Fcrd_1'])('登录页 %s：只问版本', async (address) => {
    const t = await open(address);
    expect(t.waiting()).toEqual(['GET /api/version']);
    expect(t.sources).toEqual([]);
    expect(t.downloaded()).toEqual([]);
  });
});

it('页面代码下载失败不留着：下一个要它的再试一次，到了之后谁要都不再下载', async () => {
  const { pageCode } = await import('../src/app/first-reads.ts');
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ Page: 'page' });
  const code = pageCode(load);
  await expect(code()).rejects.toThrow('offline');
  expect(code.here).toBeUndefined();
  await Promise.all([code(), code()]);
  expect(code.here).toEqual({ Page: 'page' });
  expect(pageCode(code)).toBe(code);
  await code();
  expect(load).toHaveBeenCalledTimes(2);
});

describe('版本', () => {
  it('写操作在版本确认之前不发出，别的都回答了也一样', async () => {
    const t = await open('/', { phone: true });
    const sent = t.api.markCoordinatorRead(HERE, { seq: 1 });
    await t.answer('/api/auth/me', { user: USER });
    await t.answer('/api/deck/coordinators', { rows: [] });
    expect(t.waiting().filter((each) => !each.startsWith('GET'))).toEqual([]);

    await t.answer('/api/version', PAGE_DISCOVERY);

    expect(t.waiting()).toContain(`PUT ${WORK}/read`);
    await t.answer(`${WORK}/read`, { readSeq: 1 });
    await expect(sent).resolves.toEqual({ readSeq: 1 });
  });

  it.each(['回答先到', '版本先到'])(
    '版本不一致（%s）：主机的内容一点都不留，写操作没有发出，通道关掉',
    async (order) => {
      const t = await open(`/coordinators/${HERE}`);
      const sent = t.api.markCoordinatorRead(HERE, { seq: 1 });
      sent.catch(() => undefined);
      const work = await overview(1, '看板');
      const version = t.take('/api/version');
      const early = [
        () => t.take('/api/auth/me').answer(200, { user: USER }, NEWER),
        () => t.take(WORK).answer(200, work, NEWER),
        () => t.take(`${WORK}/thread`).answer(200, thread(1, ['内容']), NEWER),
      ];
      if (order === '版本先到') version.answer(200, NEWER, NEWER);
      await settle();
      for (const arrive of early) arrive();
      await settle();
      if (order === '回答先到') version.answer(200, NEWER, NEWER);
      await settle();

      expect(t.version.state).toMatchObject({ status: 'mismatch' });
      expect(
        t.queryClient
          .getQueryCache()
          .getAll()
          .filter((query) => query.state.data !== undefined),
      ).toEqual([]);
      await expect(sent).rejects.toMatchObject({ name: 'VersionMismatchError' });
      expect(t.waiting().filter((each) => !each.startsWith('GET'))).toEqual([]);
      expect(t.sources.at(-1)!.readyState).toBe(2);
      expect(t.stream.state).toBe('closed');
      // Not a lost login: a newer server's answers say nothing about it.
      expect(t.went).toEqual([]);
    },
  );
});

describe('没登录或登录过期', () => {
  it.each([
    ['/', true, '/login'],
    [`/coordinators/${HERE}?reply=3`, false, `/login?next=${encodeURIComponent(`/coordinators/${HERE}?reply=3`)}`],
  ])('打开 %s：每一份都是 401，只去一次登录页，记着原地址；通道停下', async (address, phone, login) => {
    const t = await open(address, { phone });
    const refused = { error: { code: 'unauthorized', message: '请先登录' } };
    await t.answer('/api/version', PAGE_DISCOVERY);
    for (const each of t.asked.splice(0)) each.answer(401, refused);
    await settle();

    expect(t.went).toEqual([login]);
    expect(nextPathFrom(new URL(login, 'http://localhost').search)).toBe(address);
    expect(t.stream.state).toBe('closed');
    expect(t.queryClient.getQueryData(queryKeys.me)).toBeUndefined();
  });

  it('登录之前发出的读取，登录之后才回 401：不再被送去登录页', async () => {
    const t = await open('/');
    const refused = { error: { code: 'unauthorized', message: '请先登录' } };
    await t.answer('/api/version', PAGE_DISCOVERY);
    const late = t.take('/api/deck/stats');
    t.take('/api/auth/me').answer(401, refused);
    await settle();
    expect(t.went).toEqual(['/login']);

    // What the login page does (pages/LoginPage.tsx).
    t.queryClient.setQueryData(queryKeys.me, USER);
    t.routerRef.current!.navigate('/');
    late.answer(401, refused);
    await settle();

    expect(t.went).toEqual(['/login', '/']);
    expect(t.queryClient.getQueryData(queryKeys.me)).toEqual(USER);
  });
});

describe('第一次读取和通道就绪之间', () => {
  it('手机的列表：在途的回答留下、先显示，通道就绪之后再读一次，中间的变化显示出来', async () => {
    const t = await open('/', { phone: true });
    await t.answer('/api/version', PAGE_DISCOVERY);
    await t.answer('/api/auth/me', { user: USER });
    const stop = new QueryObserver(t.queryClient, t.sync.deck.read.attention(null)).subscribe(() => undefined);
    await t.ready();
    expect(t.waiting().filter((each) => each === 'GET /api/deck/attention')).toHaveLength(1);

    const shown = () => t.queryClient.getQueryData(queryKeys.deck.attention(null));
    await t.answer('/api/deck/attention', s.attention);
    expect(shown()).toEqual(s.attention);

    await t.answer('/api/deck/attention', { ...s.attention, rows: [] });
    expect(shown()).toMatchObject({ rows: [] });
    expect(t.waiting()).not.toContain('GET /api/deck/attention');
    stop();
  });

  it('工作页：全貌和 Thread 都留下，通道就绪之后各补一次', async () => {
    const t = await open(`/coordinators/${HERE}`);
    await t.answer('/api/version', PAGE_DISCOVERY);
    await t.answer('/api/auth/me', { user: USER });
    t.sync.coordinators.watch(HERE);
    await t.ready();
    await t.answer(WORK, await overview(1, '旧标题'));
    await t.answer(`${WORK}/thread`, thread(1, ['第一条']));
    const shown = () => threadEntries(t.sync.coordinators.thread(HERE)).map((entry) => entry.content);
    expect(t.sync.coordinators.detail(HERE)?.detail.summary.title).toBe('旧标题');
    expect(shown()).toEqual([{ text: '第一条' }]);

    const again = t.asked.find((each) => each.url.startsWith(`${WORK}?have=`))!;
    await t.answer(again.url, await overview(2, '新标题', 2));
    await t.answer(`${WORK}/thread?after=1&limit=1`, {
      ...thread(2, ['第一条', '第二条']),
      entries: [userSays(2, AT, '第二条', 1)],
    });

    expect(t.sync.coordinators.detail(HERE)?.detail.summary.title).toBe('新标题');
    expect(shown()).toEqual([{ text: '第一条' }, { text: '第二条' }]);
  });

  it('桌面首页：登录的回答到了、通道就绪了，在途的读取都留着；正在看的各再读一次', async () => {
    const t = await open('/');
    await t.answer('/api/version', PAGE_DISCOVERY);
    await t.answer('/api/auth/me', { user: USER });
    const stop = new QueryObserver(t.queryClient, t.sync.deck.read.stats(null)).subscribe(() => undefined);
    await t.ready();
    expect(
      t
        .waiting()
        .filter((each) => each.includes('/api/deck/'))
        .sort(),
    ).toEqual(DECK.map((url) => `GET ${url}`).sort());

    await t.answer('/api/deck/stats', s.stats);
    await t.answer('/api/deck/attention', s.attention);
    expect(t.queryClient.getQueryData(queryKeys.deck.stats(null))).toEqual(s.stats);
    expect(t.queryClient.getQueryData(queryKeys.deck.attention(null))).toEqual(s.attention);

    expect(t.waiting()).toContain('GET /api/deck/stats');
    expect(t.waiting()).not.toContain('GET /api/deck/attention');
    await t.answer('/api/deck/stats', { ...s.stats, rows: [] });
    expect(t.queryClient.getQueryData(queryKeys.deck.stats(null))).toMatchObject({ rows: [] });
    expect(t.waiting()).not.toContain('GET /api/deck/stats');
    stop();
  });
});

it.each(['断开主机', '另一个标签页退出登录'])('%s：迟到的列表不写回来，也不在新登录下重发', async (how) => {
  const t = await open('/', { phone: true });
  await t.answer('/api/version', PAGE_DISCOVERY);
  await t.answer('/api/auth/me', { user: USER });
  await t.answer('/api/deck/projects', s.projects);
  const late = t.take('/api/deck/coordinators');

  if (how === '断开主机') t.forgetHost();
  else t.loginAgain();
  late.answer(200, { rows: [] });
  await settle();

  if (how === '断开主机') {
    expect(
      t.queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.data !== undefined),
    ).toEqual([]);
  }
  expect(t.queryClient.getQueryData(queryKeys.deck.coordinators(null))).toBeUndefined();
  expect(t.stream.state).toBe('closed');
  expect(t.waiting()).not.toContain('GET /api/deck/coordinators');
});
