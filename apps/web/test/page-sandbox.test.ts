import type { PageSize } from '@vibench/connection/artifact-page';
import { type PageSays, pageSays, readViewerSaid, type ViewerSays } from '@vibench/connection/page-marks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pageSandbox,
  readShellMessage,
  relayedMarks,
  relayedSize,
  renderedHtml,
  renderMessage,
  SANDBOX_TIMEOUT,
  SANDBOX_VERSION,
  type SandboxStatus,
  SandboxView,
  shellMessage,
  sizeMessage,
  toldPage,
} from '../src/lib/page-sandbox.ts';

// HTML artifacts on the hosted page, run on the sandbox site (kb/plans/2026-11-10-design-session-
// artifact-pages.md「C 期」): the app frames the shell, the shell says it is ready, the app sends the
// page, the shell puts it in a sandboxed blob: frame and says it is rendered. The app reads only
// the sandbox's origin from the frame it shows; the shell only the app's origin from its parent. A
// version either side does not know is not rendered: the viewer says the sandbox cannot open.

const SANDBOX = 'https://artifact.vibench.dev';

describe('沙箱站点的配置', () => {
  it('有沙箱源：壳在源下的 frame.html，8 秒内要回答', () => {
    expect(pageSandbox(SANDBOX)).toEqual({ origin: SANDBOX, frame: `${SANDBOX}/frame.html`, timeout: SANDBOX_TIMEOUT });
    expect(SANDBOX_TIMEOUT).toBe(8_000);
  });

  it('没有沙箱源（dev、没带参数的构建）：没有沙箱，退回不跑脚本的框', () => {
    expect(pageSandbox(null)).toBeUndefined();
  });
});

describe('消息的格式（v: 1）', () => {
  it('壳说的：ready、rendered，带版本号', () => {
    expect(shellMessage('ready')).toEqual({ v: 1, type: 'ready' });
    expect(shellMessage('rendered')).toEqual({ v: 1, type: 'rendered' });
    expect(SANDBOX_VERSION).toBe(1);
  });

  it('app 发的：render 带页面的全文', () => {
    expect(renderMessage('<p>x</p>')).toEqual({ v: 1, type: 'render', html: '<p>x</p>' });
  });

  it('壳只认这一版的 render、html 是字符串；别的版本、别的类型、缺字段都不渲染', () => {
    expect(renderedHtml({ v: 1, type: 'render', html: '<p>x</p>' })).toBe('<p>x</p>');
    expect(renderedHtml({ v: 1, type: 'render', html: '' })).toBe('');
    for (const data of [
      { v: 2, type: 'render', html: '<p>x</p>' },
      { v: '1', type: 'render', html: '<p>x</p>' },
      { type: 'render', html: '<p>x</p>' },
      { v: 1, type: 'ready' },
      { v: 1, type: 'render' },
      { v: 1, type: 'render', html: 42 },
      { v: 1, type: 'render', html: new String('<p>x</p>') },
      '<p>x</p>',
      null,
      undefined,
      [1, 'render', '<p>x</p>'],
    ])
      expect(renderedHtml(data), JSON.stringify(data)).toBeUndefined();
  });

  it('app 读壳说的：这一版的 ready、rendered；版本不对是 other_version；不是壳的消息（缺 v、类型不认识）undefined', () => {
    expect(readShellMessage({ v: 1, type: 'ready' })).toBe('ready');
    expect(readShellMessage({ v: 1, type: 'rendered' })).toBe('rendered');
    expect(readShellMessage({ v: 2, type: 'ready' })).toBe('other_version');
    expect(readShellMessage({ v: 0, type: 'rendered' })).toBe('other_version');
    for (const data of [{ type: 'ready' }, { v: 1, type: 'render' }, { v: 1 }, 'ready', null, undefined, { v: '1', type: 'ready' }])
      expect(readShellMessage(data), JSON.stringify(data)).toBeUndefined();
  });
});

describe('查看器和壳之间', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** The viewer with its outer frame's window, what it posted and every status it went through. */
  function setup({ timeout = SANDBOX_TIMEOUT } = {}) {
    const frame = { name: 'outer frame' };
    const posted: unknown[] = [];
    const statuses: SandboxStatus[] = [];
    const view = new SandboxView({
      sandbox: { origin: SANDBOX, frame: `${SANDBOX}/frame.html`, timeout },
      frame: () => frame,
      post: (message) => posted.push(message),
      changed: (status) => statuses.push(status),
    });
    view.open();
    const fromShell = (data: unknown) => view.message({ origin: SANDBOX, source: frame, data });
    return { view, frame, posted, statuses, fromShell };
  }

  it('壳 ready、页面读好了：发 render（补过外壳的全文）；壳 rendered：显示', () => {
    const t = setup();
    expect(t.view.status).toBe('opening');
    t.fromShell({ v: 1, type: 'ready' });
    expect(t.view.status).toBe('ready');
    expect(t.posted).toEqual([]);
    t.view.document('<!doctype html><p>x</p>');
    expect(t.posted).toEqual([{ v: 1, type: 'render', html: '<!doctype html><p>x</p>' }]);
    t.fromShell({ v: 1, type: 'rendered' });
    expect(t.view.status).toBe('rendered');
    expect(t.statuses).toEqual(['ready', 'rendered']);
  });

  it('页面先读好、壳后 ready：ready 时才发，只发一次', () => {
    const t = setup();
    t.view.document('<p>a</p>');
    expect(t.posted).toEqual([]);
    t.fromShell({ v: 1, type: 'ready' });
    t.fromShell({ v: 1, type: 'ready' });
    t.view.document('<p>b</p>');
    expect(t.posted).toEqual([{ v: 1, type: 'render', html: '<p>a</p>' }]);
  });

  it('不是沙箱源的消息、不是自己那个框发的消息：都不理（页面伪造的 ready 来自 "null"，同源的别的窗口不是这个框）', () => {
    const t = setup();
    t.view.document('<p>x</p>');
    t.view.message({ origin: 'null', source: t.frame, data: { v: 1, type: 'ready' } });
    t.view.message({ origin: 'https://evil.example', source: t.frame, data: { v: 1, type: 'ready' } });
    t.view.message({ origin: SANDBOX, source: { name: 'another window' }, data: { v: 1, type: 'ready' } });
    t.view.message({ origin: SANDBOX, source: null, data: { v: 1, type: 'ready' } });
    expect(t.view.status).toBe('opening');
    expect(t.posted).toEqual([]);
    // Nor a version it does not know, from anyone but the shell.
    t.view.message({ origin: 'null', source: t.frame, data: { v: 2, type: 'ready' } });
    expect(t.view.status).toBe('opening');
  });

  it('框换了窗口（重新加载）：认的是现在的框', () => {
    let current: unknown = { name: 'first' };
    const posted: unknown[] = [];
    const view = new SandboxView({
      sandbox: { origin: SANDBOX, frame: `${SANDBOX}/frame.html`, timeout: SANDBOX_TIMEOUT },
      frame: () => current,
      post: (message) => posted.push(message),
      changed: () => {},
    });
    view.open();
    const before = current;
    current = { name: 'second' };
    view.message({ origin: SANDBOX, source: before, data: { v: 1, type: 'ready' } });
    expect(view.status).toBe('opening');
    view.message({ origin: SANDBOX, source: current, data: { v: 1, type: 'ready' } });
    expect(view.status).toBe('ready');
  });

  it('rendered 在 ready 之前、在 render 发出之前：不理', () => {
    const t = setup();
    t.fromShell({ v: 1, type: 'rendered' });
    expect(t.view.status).toBe('opening');
    t.fromShell({ v: 1, type: 'ready' });
    t.fromShell({ v: 1, type: 'rendered' });
    expect(t.view.status).toBe('ready');
  });

  it('壳是别的版本（旧的 app 遇到新的壳）：立刻打不开，不发页面', () => {
    const t = setup();
    t.view.document('<p>x</p>');
    t.fromShell({ v: 2, type: 'ready' });
    expect(t.view.status).toBe('failed');
    expect(t.posted).toEqual([]);
    // Nothing after that brings it back.
    t.fromShell({ v: 1, type: 'ready' });
    expect(t.view.status).toBe('failed');
    expect(t.statuses).toEqual(['failed']);
  });

  it('8 秒内壳没有 ready（断网、被拦截）：打不开；读页面花多久都不算在里面', () => {
    const t = setup();
    vi.advanceTimersByTime(SANDBOX_TIMEOUT - 1);
    expect(t.view.status).toBe('opening');
    vi.advanceTimersByTime(1);
    expect(t.view.status).toBe('failed');
    t.fromShell({ v: 1, type: 'ready' });
    t.view.document('<p>x</p>');
    expect(t.posted).toEqual([]);
    expect(t.view.status).toBe('failed');
  });

  it('ready 之后页面一直没读好：不算壳打不开', () => {
    const t = setup();
    t.fromShell({ v: 1, type: 'ready' });
    vi.advanceTimersByTime(SANDBOX_TIMEOUT * 5);
    expect(t.view.status).toBe('ready');
    t.view.document('<p>x</p>');
    t.fromShell({ v: 1, type: 'rendered' });
    expect(t.view.status).toBe('rendered');
    vi.advanceTimersByTime(SANDBOX_TIMEOUT * 2);
    expect(t.view.status).toBe('rendered');
  });

  it('发了 render、8 秒内没有 rendered（壳不认这一版的 render）：打不开', () => {
    const t = setup();
    t.fromShell({ v: 1, type: 'ready' });
    t.view.document('<p>x</p>');
    vi.advanceTimersByTime(SANDBOX_TIMEOUT);
    expect(t.view.status).toBe('failed');
    t.fromShell({ v: 1, type: 'rendered' });
    expect(t.view.status).toBe('failed');
  });

  it('关掉之后：计时停下，消息和页面都不再理', () => {
    const t = setup();
    t.view.close();
    vi.advanceTimersByTime(SANDBOX_TIMEOUT * 2);
    t.fromShell({ v: 1, type: 'ready' });
    t.view.document('<p>x</p>');
    expect(t.statuses).toEqual([]);
    expect(t.posted).toEqual([]);
  });
});

// An embedded preview in a plan (kb/plans/2026-11-14-plan-artifact-links/inline-preview.md): the page
// in the shell's frame reports its size (PAGE_MEASURE_SCRIPT's `{vibenchPageSize}`), the shell passes
// it on as `size`, four numbers, and the app takes it after `rendered`. The messages' version stays 1:
// the release before ignores a type it does not know.

const SIZE: PageSize = { w: 1280, h: 3891, vw: 1280, vh: 800 };
/** Not sizes: a number that is none, a negative or endless one, one missing. */
const NOT_SIZES = [
  { ...SIZE, h: '3891' },
  { ...SIZE, w: -1 },
  { ...SIZE, h: Number.NaN },
  { ...SIZE, vh: Number.POSITIVE_INFINITY },
  { w: 1280, h: 3891, vw: 1280 },
];

describe('壳转发页面的尺寸（size）', () => {
  const inner = { name: 'inner frame' };
  const page = { vibenchPageSize: SIZE };

  it('size 消息：四个数，带版本号；页面多带的字段不带过去', () => {
    expect(sizeMessage(SIZE)).toEqual({ v: 1, type: 'size', w: 1280, h: 3891, vw: 1280, vh: 800 });
    expect(sizeMessage({ ...SIZE, cause: 'viewport' } as PageSize)).toEqual({ v: 1, type: 'size', ...SIZE });
  });

  it('只转发自己建的内层框发来的（窗口是它、来源是 "null"）、readPageSize 认得出的消息', () => {
    expect(relayedSize({ origin: 'null', source: inner, data: page }, inner)).toEqual({ v: 1, type: 'size', ...SIZE });
    expect(relayedSize({ origin: 'null', source: inner, data: { vibenchPageSize: { ...SIZE, cause: 'x' } } }, inner)).toEqual({
      v: 1,
      type: 'size',
      ...SIZE,
    });
  });

  it('还没渲染（没有内层框）：谁发的都不转', () => {
    for (const source of [null, undefined, inner])
      for (const none of [null, undefined]) expect(relayedSize({ origin: 'null', source, data: page }, none)).toBeUndefined();
  });

  it('不是内层框的窗口（本站、别的窗口）、内层框到了别的源：不转', () => {
    expect(relayedSize({ origin: 'https://app.vibench.dev', source: { name: 'the app' }, data: page }, inner)).toBeUndefined();
    expect(relayedSize({ origin: 'null', source: { name: 'another frame' }, data: page }, inner)).toBeUndefined();
    expect(relayedSize({ origin: 'null', source: null, data: page }, inner)).toBeUndefined();
    expect(relayedSize({ origin: 'https://evil.example', source: inner, data: page }, inner)).toBeUndefined();
    expect(relayedSize({ origin: SANDBOX, source: inner, data: page }, inner)).toBeUndefined();
  });

  it('内层框发的别的东西（伪造的壳消息、不是数的尺寸）：不转', () => {
    for (const data of [
      { v: 1, type: 'size', ...SIZE },
      { v: 1, type: 'rendered' },
      { v: 1, type: 'render', html: '<p>x</p>' },
      ...NOT_SIZES.map((size) => ({ vibenchPageSize: size })),
      { vibenchPageSize: [1280, 3891, 1280, 800] },
      SIZE,
      'size',
      null,
      undefined,
    ])
      expect(relayedSize({ origin: 'null', source: inner, data }, inner), JSON.stringify(data)).toBeUndefined();
  });
});

describe('app 读 size', () => {
  it('这一版的 size、四个数都是有限的非负数：读出这四个数；别的版本是 other_version', () => {
    expect(readShellMessage({ v: 1, type: 'size', ...SIZE })).toEqual(SIZE);
    expect(readShellMessage({ v: 1, type: 'size', ...SIZE, cause: 'x', html: '<p>' })).toEqual(SIZE);
    expect(readShellMessage({ v: 1, type: 'size', w: 0, h: 0, vw: 0, vh: 0 })).toEqual({ w: 0, h: 0, vw: 0, vh: 0 });
    expect(readShellMessage({ v: 2, type: 'size', ...SIZE })).toBe('other_version');
  });

  it('数不对的 size、页面自己那种形状的消息：不是壳的消息', () => {
    for (const size of NOT_SIZES) expect(readShellMessage({ v: 1, type: 'size', ...size }), JSON.stringify(size)).toBeUndefined();
    expect(readShellMessage({ v: 1, type: 'size' })).toBeUndefined();
    expect(readShellMessage({ vibenchPageSize: SIZE })).toBeUndefined();
    expect(readShellMessage({ v: 1, type: 'size', vibenchPageSize: SIZE })).toBeUndefined();
  });

  it('上一版的 app 不认 size：忽略它，不当成别的版本（所以版本号不用变）', () => {
    // readShellMessage as it was released before `size` (2026-11-10, word for word).
    const before = (data: unknown) => {
      const message: { v?: unknown; type?: unknown } | undefined =
        typeof data === 'object' && data !== null && !Array.isArray(data) ? data : undefined;
      if (typeof message?.v !== 'number' || (message.type !== 'ready' && message.type !== 'rendered')) return undefined;
      return message.v === 1 ? message.type : 'other_version';
    };
    expect(before(sizeMessage(SIZE))).toBeUndefined();
    expect(before(shellMessage('ready'))).toBe('ready');
    expect(before(shellMessage('rendered'))).toBe('rendered');
  });
});

describe('查看器收尺寸', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup({ sizes: takesSizes = true } = {}) {
    const frame = { name: 'outer frame' };
    const statuses: SandboxStatus[] = [];
    const sizes: PageSize[] = [];
    const view = new SandboxView({
      sandbox: { origin: SANDBOX, frame: `${SANDBOX}/frame.html`, timeout: SANDBOX_TIMEOUT },
      frame: () => frame,
      post: () => {},
      changed: (status) => statuses.push(status),
      ...(takesSizes ? { onSize: (size: PageSize) => sizes.push(size) } : {}),
    });
    view.open();
    const fromShell = (data: unknown) => view.message({ origin: SANDBOX, source: frame, data });
    /** Up to the page shown: ready, the page sent, rendered. */
    const render = () => {
      fromShell({ v: 1, type: 'ready' });
      view.document('<p>x</p>');
      fromShell({ v: 1, type: 'rendered' });
    };
    return { view, frame, statuses, sizes, fromShell, render };
  }

  it('rendered 之后的 size 交给 onSize，每条都交，状态不变', () => {
    const t = setup();
    t.render();
    t.fromShell(sizeMessage(SIZE));
    t.fromShell(sizeMessage({ ...SIZE, vh: 3891 }));
    expect(t.sizes).toEqual([SIZE, { ...SIZE, vh: 3891 }]);
    expect(t.view.status).toBe('rendered');
    expect(t.statuses).toEqual(['ready', 'rendered']);
    // Long after too: the page grows when it likes.
    vi.advanceTimersByTime(SANDBOX_TIMEOUT * 3);
    t.fromShell(sizeMessage({ ...SIZE, h: 4200 }));
    expect(t.sizes).toHaveLength(3);
  });

  it('rendered 之前的 size 不收（打开中、ready、发了 render 还没回）', () => {
    const t = setup();
    t.fromShell(sizeMessage(SIZE));
    t.fromShell({ v: 1, type: 'ready' });
    t.fromShell(sizeMessage(SIZE));
    t.view.document('<p>x</p>');
    t.fromShell(sizeMessage(SIZE));
    expect(t.sizes).toEqual([]);
    expect(t.view.status).toBe('ready');
    t.fromShell({ v: 1, type: 'rendered' });
    expect(t.view.status).toBe('rendered');
  });

  it('rendered 之后仍然只认沙箱源、自己那个框：内层页面直接发给 app 的 size（来源 "null"）、别的窗口的都不收', () => {
    const t = setup();
    t.render();
    t.view.message({ origin: 'null', source: t.frame, data: sizeMessage(SIZE) });
    t.view.message({ origin: 'null', source: { name: 'inner frame' }, data: sizeMessage(SIZE) });
    t.view.message({ origin: 'null', source: { name: 'inner frame' }, data: { vibenchPageSize: SIZE } });
    t.view.message({ origin: SANDBOX, source: { name: 'another window' }, data: sizeMessage(SIZE) });
    t.view.message({ origin: SANDBOX, source: null, data: sizeMessage(SIZE) });
    t.view.message({ origin: 'https://evil.example', source: t.frame, data: sizeMessage(SIZE) });
    // Nor the page's own shape, even from the shell.
    t.fromShell({ vibenchPageSize: SIZE });
    for (const size of NOT_SIZES) t.fromShell({ v: 1, type: 'size', ...size });
    expect(t.sizes).toEqual([]);
  });

  it('rendered 之后别的消息照旧不理：再来的 ready、rendered、别的版本都不改状态', () => {
    const t = setup();
    t.render();
    t.fromShell({ v: 1, type: 'ready' });
    t.fromShell({ v: 1, type: 'rendered' });
    t.fromShell({ v: 2, type: 'size', ...SIZE });
    t.fromShell({ v: 2, type: 'ready' });
    expect(t.view.status).toBe('rendered');
    expect(t.statuses).toEqual(['ready', 'rendered']);
    expect(t.sizes).toEqual([]);
  });

  it('没给 onSize（放大查看）：size 来了什么都不变', () => {
    const t = setup({ sizes: false });
    t.render();
    t.fromShell(sizeMessage(SIZE));
    expect(t.view.status).toBe('rendered');
    expect(t.statuses).toEqual(['ready', 'rendered']);
  });

  it('打不开、关掉之后：size 不收', () => {
    const failed = setup();
    vi.advanceTimersByTime(SANDBOX_TIMEOUT);
    expect(failed.view.status).toBe('failed');
    failed.fromShell(sizeMessage(SIZE));
    expect(failed.sizes).toEqual([]);

    const closed = setup();
    closed.render();
    closed.view.close();
    closed.fromShell(sizeMessage(SIZE));
    expect(closed.sizes).toEqual([]);
  });
});

describe('标注脚本和查看器经过壳说话', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const inner = { name: 'inner frame' };
  const PLACE = {
    anchor: { path: [1, 0], words: '保存', near: '提醒设置' },
    words: '保存',
    selector: 'button.save',
    rect: { x: -3, y: -3, w: 70, h: 38 },
    strokes: [{ tool: 'arrow' as const, points: [[0, 0], [20, 30]] as [number, number][] }],
    pageWidth: 1004,
  };
  const BOX = { x: 10, y: 20, w: 70, h: 38 };
  const PAGE_SAYS: PageSays[] = [
    { type: 'ready' },
    { type: 'escaped' },
    { type: 'failed', text: 'TypeError: x is not a function' },
    { type: 'picked', fresh: true, place: PLACE, box: BOX },
    { type: 'opened', id: 'm1', box: BOX },
    { type: 'moved', box: null, away: ['m1'] },
    { type: 'shot', request: 'r1', png: new Uint8Array([1, 2, 3]).buffer, width: 3, height: 1, partial: true },
  ];
  const VIEWER_SAYS: ViewerSays[] = [
    { type: 'aim', on: true, touch: false },
    { type: 'marks', marks: [{ id: 'm1', n: 1, sent: false, place: PLACE }], open: { id: null, place: PLACE, tool: 'pen' } },
    { type: 'show', id: 'm1' },
    { type: 'shoot', request: 'r1', place: PLACE },
  ];

  function setup({ marks = true } = {}) {
    const frame = { name: 'outer frame' };
    const posted: unknown[] = [];
    const heard: PageSays[] = [];
    const view = new SandboxView({
      sandbox: { origin: SANDBOX, frame: `${SANDBOX}/frame.html`, timeout: SANDBOX_TIMEOUT },
      frame: () => frame,
      post: (message) => posted.push(message),
      changed: () => {},
      ...(marks && { onPageSaid: (said: PageSays) => heard.push(said) }),
    });
    view.open();
    const fromShell = (data: unknown) => view.message({ origin: SANDBOX, source: frame, data });
    const render = () => {
      fromShell({ v: 1, type: 'ready' });
      view.document('<p>x</p>');
      fromShell({ v: 1, type: 'rendered' });
      posted.length = 0;
    };
    return { view, frame, posted, heard, fromShell, render };
  }
  const relayed = (data: unknown) => relayedMarks({ origin: 'null', source: inner, data }, inner);

  it('脚本说的每一种都到查看器，内容不变', () => {
    const t = setup();
    t.render();
    for (const said of PAGE_SAYS) t.fromShell(relayed(pageSays(said)));
    expect(t.heard).toEqual(PAGE_SAYS);
  });

  it('查看器说的每一种都到脚本，内容不变', () => {
    const t = setup();
    t.render();
    for (const said of VIEWER_SAYS) t.view.tell(said);
    expect(t.posted.map((data) => readViewerSaid(toldPage(data)))).toEqual(VIEWER_SAYS);
  });

  it('壳只转内层框说的、读得懂的话，多带的字段不转', () => {
    const data = pageSays(PAGE_SAYS[0]!);
    expect(relayedMarks({ origin: 'null', source: inner, data }, undefined)).toBeUndefined();
    expect(relayedMarks({ origin: 'null', source: { name: 'another' }, data }, inner)).toBeUndefined();
    expect(relayedMarks({ origin: SANDBOX, source: inner, data }, inner)).toBeUndefined();
    for (const data of [{ vibenchMark: { type: 'picked' } }, { v: 1, type: 'mark' }, { v: 1, type: 'rendered' }, 'ready', null])
      expect(relayed(data), JSON.stringify(data)).toBeUndefined();
    expect(relayed({ vibenchMark: { type: 'ready', html: '<p>' }, v: 9, type: 'rendered' })).toEqual({
      v: 1,
      type: 'mark',
      vibenchMark: { type: 'ready' },
    });
  });

  it('壳只转查看器这一版的 marks', () => {
    const said = { vibenchMarks: VIEWER_SAYS[0] };
    expect(toldPage({ v: 1, type: 'marks', ...said })).toEqual(said);
    for (const data of [said, { v: 2, type: 'marks', ...said }, { v: 1, type: 'render', ...said }, { v: 1, type: 'marks' }, null])
      expect(toldPage(data), JSON.stringify(data)).toBeUndefined();
  });

  it('页面显示出来以前、关掉以后，不听也不说；没有人要听时不理', () => {
    const early = setup();
    early.fromShell(relayed(pageSays({ type: 'ready' })));
    early.view.tell(VIEWER_SAYS[0]!);
    expect([early.heard, early.posted]).toEqual([[], []]);

    const closed = setup();
    closed.render();
    closed.view.close();
    closed.fromShell(relayed(pageSays({ type: 'ready' })));
    closed.view.tell(VIEWER_SAYS[0]!);
    expect([closed.heard, closed.posted]).toEqual([[], []]);

    const unasked = setup({ marks: false });
    unasked.render();
    unasked.fromShell(relayed(pageSays({ type: 'ready' })));
    expect(unasked.view.status).toBe('rendered');
  });

  it('只认沙箱源、自己那个框转来的', () => {
    const t = setup();
    t.render();
    const data = relayed(pageSays({ type: 'ready' }));
    t.view.message({ origin: 'null', source: t.frame, data });
    t.view.message({ origin: SANDBOX, source: { name: 'another window' }, data });
    t.fromShell({ ...data, v: 2 });
    t.fromShell(pageSays({ type: 'ready' }));
    expect(t.heard).toEqual([]);
  });

  it('旧的壳、旧的查看器不认这两种消息：当没听见，不当成别的版本', () => {
    expect(readShellMessage(relayed(pageSays({ type: 'ready' })))).toBeUndefined();
    expect(renderedHtml({ v: 1, type: 'marks', vibenchMarks: VIEWER_SAYS[0] })).toBeUndefined();
  });
});
