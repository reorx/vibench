import { describe, expect, it, vi } from 'vitest';
import type { VersionInfo } from '@vibench/http';
import { createKeptDraftStore } from '../src/lib/coordinator-draft.ts';
import { createReloadDrafts } from '../src/lib/connection/reload-drafts.ts';
import {
  forgetReloads,
  RELOAD_MARK,
  reloadedForHost,
  reloadOnce,
  type ReloadTarget,
} from '../src/lib/connection/reload.ts';
import { type ConnectionMode, VersionControl } from '../src/lib/connection/version-control.ts';
import { VersionGate, type VersionState } from '../src/lib/connection/version-gate.ts';
import { versionNotice } from '../src/lib/connection/version-notice.ts';
import { keptReview } from '../src/lib/plan-review.ts';
import { SHELL_NOT_THERE, SHELL_USED } from '../src/lib/shell-protocol.ts';
import { ShellUpdates } from '../src/lib/shell-update.ts';
import { fakeWorker } from './support/shell-worker.ts';

// What happens once the versions differ: the drafts written down, a hosted page changed into the one that
// goes with its Mac with one reload (kb/plans/2026-12-24-continuous-release/phone-page.md), and what the
// page says (api-version spec「Web 对接与草稿」).

/** A sessionStorage stand-in; `refuse` makes every write throw, as a full or blocked storage does. */
function memoryStorage() {
  const held = new Map<string, string>();
  const storage = {
    refuse: false,
    held,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (storage.refuse) throw new DOMException('QuotaExceededError');
      held.set(key, value);
    },
    removeItem: (key: string) => void held.delete(key),
  };
  return storage;
}

const TARGET: ReloadTarget = {
  relayOrigin: 'https://relay.vibench.dev',
  hostId: 'host_1',
  apiVersion: 2,
  tunnelVersion: 1,
};

describe('刷新前的草稿交接', () => {
  it('flush 写下在场页面的草稿；刷新后同一个 key 只交还一次', () => {
    const storage = memoryStorage();
    const before = createReloadDrafts(storage);
    before.keep('message:ses_a', () => '  还没发出的消息\n');
    before.keep('issue-form:new:prj_1', () => ({ title: '标题', description: '描述', extraRequirements: null }));

    expect(before.flush()).toBe(true);

    const after = createReloadDrafts(storage);
    expect(after.take('message:ses_a', asText)).toBe('  还没发出的消息\n');
    expect(after.take('message:ses_a', asText)).toBeUndefined();
    expect(after.take('issue-form:new:prj_1', (kept) => kept)).toEqual({
      title: '标题',
      description: '描述',
      extraRequirements: null,
    });
  });

  it('离开后又回来，发出的字不再交接，没人登记的草稿继续留着', () => {
    const storage = memoryStorage();
    const drafts = createReloadDrafts(storage);
    let current: string | undefined = '已发送';
    drafts.keep('message', () => current);
    const release = drafts.keep('other', () => '另一页的草稿');
    drafts.flush();
    release();
    current = undefined;
    drafts.flush();
    const after = createReloadDrafts(storage);
    expect(after.take('message', asText)).toBeUndefined();
    expect(after.take('other', asText)).toBe('另一页的草稿');
  });

  it('没有内容的草稿不留记录；放开的草稿不再写', () => {
    const storage = memoryStorage();
    const drafts = createReloadDrafts(storage);
    drafts.keep('message:ses_a', () => undefined);
    const release = drafts.keep('message:ses_b', () => '写了一半');
    release();

    expect(drafts.flush()).toBe(true);

    const after = createReloadDrafts(storage);
    expect(after.take('message:ses_a', asText)).toBeUndefined();
    expect(after.take('message:ses_b', asText)).toBeUndefined();
  });

  it('还没被页面取走的草稿在下一次 flush 时保留', () => {
    const storage = memoryStorage();
    const first = createReloadDrafts(storage);
    first.keep('new-session:iss_1', () => ({ name: 'fix', title: '', prompt: '返工' }));
    first.flush();

    const second = createReloadDrafts(storage);
    second.keep('message:ses_a', () => '另一条');
    second.flush();

    const third = createReloadDrafts(storage);
    expect(third.take('new-session:iss_1', (kept) => kept)).toEqual({ name: 'fix', title: '', prompt: '返工' });
    expect(third.take('message:ses_a', asText)).toBe('另一条');
  });

  it('存储拒绝写入：flush 失败；没有存储而有草稿也失败；没有草稿时不需要存储', () => {
    const storage = memoryStorage();
    storage.refuse = true;
    const refused = createReloadDrafts(storage);
    refused.keep('message:ses_a', () => '写了一半');
    expect(refused.flush()).toBe(false);

    const none = createReloadDrafts(undefined);
    expect(none.flush()).toBe(true);
    none.keep('message:ses_a', () => '写了一半');
    expect(none.flush()).toBe(false);
  });

  it('读不懂的草稿（别的版本留下的）不交还，也不再留着', () => {
    const storage = memoryStorage();
    const before = createReloadDrafts(storage);
    before.keep('message:ses_a', () => ({ not: 'text' }));
    before.flush();

    const after = createReloadDrafts(storage);
    expect(after.take('message:ses_a', asText)).toBeUndefined();
    expect(createReloadDrafts(storage).take('message:ses_a', (kept) => kept)).toBeUndefined();
  });

  it('版本不一致时离开的页面立刻写下草稿；一致时离开不留', () => {
    const storage = memoryStorage();
    let blocked = false;
    const drafts = createReloadDrafts(storage, () => blocked);
    drafts.keep('message:ses_a', () => '一致时离开')();
    blocked = true;
    drafts.keep('message:ses_b', () => '不一致时离开')();
    drafts.keep('message:ses_c', () => undefined)();

    const after = createReloadDrafts(storage);
    expect(after.take('message:ses_a', asText)).toBeUndefined();
    expect(after.take('message:ses_b', asText)).toBe('不一致时离开');
    expect(after.take('message:ses_c', asText)).toBeUndefined();
  });

  it('渲染时只读不取：页面就位后才取走，渲染作废再读一次仍在', () => {
    const storage = memoryStorage();
    const before = createReloadDrafts(storage);
    before.keep('issue-form:new:prj_1', () => ({ title: '标题' }));
    before.flush();

    const after = createReloadDrafts(storage);
    expect(after.peek('issue-form:new:prj_1', (kept) => kept)).toEqual({ title: '标题' });
    expect(after.peek('issue-form:new:prj_1', (kept) => kept)).toEqual({ title: '标题' });
    after.drop('issue-form:new:prj_1');
    expect(after.peek('issue-form:new:prj_1', (kept) => kept)).toBeUndefined();
  });

  it('退出登录清掉交接的草稿', () => {
    const storage = memoryStorage();
    const drafts = createReloadDrafts(storage, () => true);
    const store = createKeptDraftStore(drafts);
    const release = drafts.keep('message:ses_a', () => '写了一半');
    store.edit('a', '登出前');
    drafts.flush();

    drafts.clear();
    store.clear();
    drafts.flush();
    release();
    expect(storage.held.size).toBe(0);

    store.edit('b', '重新登录后');
    drafts.flush();
    const after = createKeptDraftStore(createReloadDrafts(storage));
    expect(after.get('a').text).toBe('');
    expect(after.get('b').text).toBe('重新登录后');
  });

  it('plan 的批注草稿按批注的形状读回，别的形状不认', () => {
    const review = {
      comment: '整体意见',
      annotations: [{ id: 'a1', quote: '第一步', start: 0, end: 3, comment: '改', createdAt: 't', updatedAt: 't' }],
    };
    expect(keptReview(review)).toEqual(review);
    expect(keptReview({ comment: 1, annotations: [] })).toBeUndefined();
    expect(keptReview('text')).toBeUndefined();
  });
});

const PAGE_BUILD = 'a'.repeat(40);

describe('同一主机同一版本，同一个网页只自动刷新一次', () => {
  function reloader(marks = memoryStorage(), { flushed = true, build = PAGE_BUILD } = {}) {
    const order: string[] = [];
    return {
      marks,
      build,
      order,
      flushDrafts: vi.fn(() => {
        order.push('drafts');
        return flushed;
      }),
      reload: vi.fn(() => order.push(`reload:${marks.getItem(RELOAD_MARK) !== null}`)),
    };
  }

  it('第一次：先存草稿、再写标记、最后刷新', () => {
    const tools = reloader();

    expect(reloadOnce(TARGET, tools)).toBe('reloading');

    expect(tools.order).toEqual(['drafts', 'reload:true']);
  });

  it('刷新后还是同一个网页、同一个目标版本：不再刷新', () => {
    const marks = memoryStorage();
    reloadOnce(TARGET, reloader(marks));
    const after = reloader(marks);

    expect(reloadOnce(TARGET, after)).toBe('reloaded_before');

    expect(after.reload).not.toHaveBeenCalled();
    expect(after.flushDrafts).not.toHaveBeenCalled();
  });

  it('在两个网页之间也不来回刷：各刷一次就停', () => {
    const marks = memoryStorage();
    const pages = [PAGE_BUILD, 'b'.repeat(40), PAGE_BUILD, 'b'.repeat(40)];

    const outcomes = pages.map((build) => reloadOnce(TARGET, reloader(marks, { build })));

    expect(outcomes).toEqual(['reloading', 'reloading', 'reloaded_before', 'reloaded_before']);
  });

  it.each([
    ['目标换成更新的版本', { apiVersion: 3 }],
    ['换了隧道版本', { tunnelVersion: 2 }],
    ['换了主机', { hostId: 'host_2' }],
    ['换了中转', { relayOrigin: 'https://relay.example' }],
  ])('%s：允许再刷新一次', (_name, changes) => {
    const marks = memoryStorage();
    reloadOnce(TARGET, reloader(marks));
    const after = reloader(marks);

    expect(reloadOnce({ ...TARGET, ...changes }, after)).toBe('reloading');
    expect(after.reload).toHaveBeenCalledOnce();
  });

  it('对上以后标记清掉：Mac 退回先前的版本时，这个标签页还能跟着换回去', () => {
    const marks = memoryStorage();
    reloadOnce(TARGET, reloader(marks));
    expect(reloadedForHost(TARGET.hostId, marks)).toBe(true);

    forgetReloads(marks);

    expect(marks.held.size).toBe(0);
    expect(reloadedForHost(TARGET.hostId, marks)).toBe(false);
    expect(reloadOnce(TARGET, reloader(marks))).toBe('reloading');
  });

  it('标记被写坏：当作没有', () => {
    const marks = memoryStorage();
    marks.setItem(RELOAD_MARK, '{"target":');

    expect(reloadedForHost(TARGET.hostId, marks)).toBe(false);
    expect(reloadOnce(TARGET, reloader(marks))).toBe('reloading');
  });

  it('草稿存不下：不刷新、不写标记', () => {
    const marks = memoryStorage();
    const tools = reloader(marks, { flushed: false });

    expect(reloadOnce(TARGET, tools)).toBe('drafts_unsaved');

    expect(tools.reload).not.toHaveBeenCalled();
    expect(marks.held.size).toBe(0);
  });

  it('标记写不下：不刷新（否则可能一直刷新）', () => {
    const marks = memoryStorage();
    marks.refuse = true;
    const tools = reloader(marks);

    expect(reloadOnce(TARGET, tools)).toBe('mark_unsaved');
    expect(tools.reload).not.toHaveBeenCalled();
  });

  it('没有每标签的存储：不刷新', () => {
    const tools = { flushDrafts: vi.fn(() => true), reload: vi.fn() };

    expect(reloadOnce(TARGET, { ...tools, build: PAGE_BUILD, marks: undefined })).toBe('mark_unsaved');
    expect(tools.reload).not.toHaveBeenCalled();
  });
});

const SAME: VersionInfo = { apiVersion: 1, tunnelVersion: 1, dispatcherProtocolVersion: 10, build: 'dev' };

/** A trusted transport stand-in: the versions the host says, read through a fetch the test controls. */
function hostedGate(versions: VersionInfo) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(versions), { status: 200 }));
  return new VersionGate({ fetch, client: { apiVersion: 1, tunnelVersion: 1 } });
}

const HOSTED: ConnectionMode = {
  kind: 'hosted',
  relayOrigin: TARGET.relayOrigin,
  hostId: TARGET.hostId,
  trusted: true,
};

describe('版本变化之后页面做什么', () => {
  function control(mode: ConnectionMode, versions: VersionInfo, marks = memoryStorage()) {
    const gate = hostedGate(versions);
    const reloader = { marks, build: PAGE_BUILD, flushDrafts: vi.fn(() => true), reload: vi.fn() };
    return { gate, reloader, control: new VersionControl(gate, { mode, reloader }) };
  }

  it('Mac 升级后前台自动连上，不刷新页面', async () => {
    vi.useFakeTimers();
    try {
      const host = { ...SAME };
      const gate = new VersionGate({
        fetch: async () => Response.json(host),
        client: { apiVersion: 2, tunnelVersion: 1 },
      });
      const reloader = { marks: memoryStorage(), build: PAGE_BUILD, flushDrafts: vi.fn(() => true), reload: vi.fn() };
      const versions = new VersionControl(gate, { mode: HOSTED, reloader });
      await gate.check();
      expect(versions.view.state.status).toBe('mismatch');
      let visible = false;
      const stop = versions.watchUpgrade(() => visible);
      host.apiVersion = 2;
      await vi.advanceTimersByTimeAsync(30000);
      expect(versions.view.state.status).toBe('mismatch');
      visible = true;
      await vi.advanceTimersByTimeAsync(30000);
      expect(versions.view.state.status).toBe('equal');
      expect(reloader.reload).not.toHaveBeenCalled();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('托管、可信、网页落后，浏览器没有 service worker：站上只有最新的，自动刷新一次', async () => {
    const { gate, reloader, control: versions } = control(HOSTED, { ...SAME, apiVersion: 2 });

    await gate.check();

    expect(reloader.reload).toHaveBeenCalledOnce();
    expect(versions.view.outcome).toBe('reloading');
  });

  it('托管、网页落后、已为这个版本刷新过：停下并说明', async () => {
    const marks = memoryStorage();
    reloadOnce({ ...TARGET, apiVersion: 2 }, { marks, build: PAGE_BUILD, flushDrafts: () => true, reload: () => {} });
    const { gate, reloader, control: versions } = control(HOSTED, { ...SAME, apiVersion: 2 }, marks);

    await gate.check();

    expect(reloader.reload).not.toHaveBeenCalled();
    expect(versions.view.outcome).toBe('reloaded_before');
  });

  it.each([
    ['主机落后', { ...SAME, apiVersion: 0 + 1, tunnelVersion: 1 }, { apiVersion: 2, tunnelVersion: 1 }],
    ['一高一低', { ...SAME, apiVersion: 2, tunnelVersion: 1 }, { apiVersion: 1, tunnelVersion: 2 }],
  ])('托管、%s，浏览器没有 service worker：换不了，不刷新', async (_name, versions, client) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(versions), { status: 200 }));
    const gate = new VersionGate({ fetch, client });
    const reloader = { marks: memoryStorage(), build: PAGE_BUILD, flushDrafts: vi.fn(() => true), reload: vi.fn() };
    new VersionControl(gate, { mode: HOSTED, reloader });

    await gate.check();

    expect(reloader.reload).not.toHaveBeenCalled();
  });

  it('托管但版本不是经可信通道确认的：不自动刷新', async () => {
    const { gate, reloader } = control({ ...HOSTED, trusted: false }, { ...SAME, apiVersion: 2 });

    await gate.check();

    expect(reloader.reload).not.toHaveBeenCalled();
  });

  it('本机页面：从不自动刷新；按刷新先存草稿再刷新', async () => {
    const { gate, reloader, control: versions } = control({ kind: 'local' }, { ...SAME, apiVersion: 2 });
    await gate.check();
    expect(reloader.reload).not.toHaveBeenCalled();

    versions.refresh();

    expect(reloader.flushDrafts).toHaveBeenCalledOnce();
    expect(reloader.reload).toHaveBeenCalledOnce();
  });

  it('按刷新而草稿存不下：不刷新，说明后可以选择仍然刷新', async () => {
    const { gate, reloader, control: versions } = control({ kind: 'local' }, { ...SAME, apiVersion: 2 });
    reloader.flushDrafts.mockReturnValue(false);
    await gate.check();

    versions.refresh();
    expect(reloader.reload).not.toHaveBeenCalled();
    expect(versions.view.outcome).toBe('drafts_unsaved');

    versions.forceRefresh();
    expect(reloader.reload).toHaveBeenCalledOnce();
  });

  it('版本回到一致：之前的结果清掉', async () => {
    const versions = { current: { ...SAME, apiVersion: 2 } };
    const fetch = vi.fn(async () => new Response(JSON.stringify(versions.current), { status: 200 }));
    const gate = new VersionGate({ fetch, client: { apiVersion: 1, tunnelVersion: 1 } });
    const reloader = { marks: memoryStorage(), build: PAGE_BUILD, flushDrafts: vi.fn(() => false), reload: vi.fn() };
    const control = new VersionControl(gate, { mode: { kind: 'local' }, reloader });
    await gate.check();
    control.refresh();
    expect(control.view.outcome).toBe('drafts_unsaved');

    versions.current = SAME;
    await gate.check();

    expect(control.view.outcome).toBeUndefined();
  });
});

describe('托管页面有离线外壳：换成和 Mac 配套的网页，刷新一次', () => {
  const MAC_BUILD = 'b'.repeat(40);
  const MAC = { apiVersion: 2, tunnelVersion: 1 };
  const USED = { type: SHELL_USED, build: MAC_BUILD } as const;
  const NONE = { type: SHELL_NOT_THERE, reason: 'none' } as const;
  const OFFLINE = { type: SHELL_NOT_THERE, reason: 'offline' } as const;

  /** The hosted page (API `page`) with its shell, the Mac at `versions`. */
  function shelled(options: { page?: number; marks?: ReturnType<typeof memoryStorage> } = {}) {
    const versions = { current: { ...SAME, ...MAC } as VersionInfo };
    const fetch = vi.fn(async () => new Response(JSON.stringify(versions.current), { status: 200 }));
    const gate = new VersionGate({ fetch, client: { apiVersion: options.page ?? 1, tunnelVersion: 1 } });
    const worker = fakeWorker();
    const shell = new ShellUpdates(worker, PAGE_BUILD);
    shell.listen();
    const marks = options.marks ?? memoryStorage();
    const reloader = { marks, build: PAGE_BUILD, flushDrafts: vi.fn(() => true), reload: vi.fn() };
    const control = new VersionControl(gate, { mode: HOSTED, reloader, shell });
    return { gate, worker, shell, reloader, control, versions };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it.each([
    ['Mac 更新了（网页旧）', 1],
    ['Mac 退回了旧版本（网页新）', 3],
  ])('%s：先要 Mac 那一对，换好才刷新，先存草稿再写标记', async (_name, page) => {
    const { gate, worker, reloader, control } = shelled({ page });
    await gate.check();
    await settle();

    expect(worker.wanted).toEqual([MAC]);
    expect(control.view.outcome).toBe('switching');
    expect(reloader.reload).not.toHaveBeenCalled();

    await worker.answers(USED);

    expect(control.view.outcome).toBe('reloading');
    expect(reloader.flushDrafts).toHaveBeenCalledOnce();
    expect(reloader.reload).toHaveBeenCalledOnce();
    expect(reloader.marks.getItem(RELOAD_MARK)).not.toBeNull();
  });

  it('换好的消息和回答都到，不论先后：只刷新一次', async () => {
    for (const order of ['message first', 'answer first']) {
      const { gate, worker, reloader, control } = shelled();
      await gate.check();
      await settle();

      if (order === 'message first') worker.says(MAC_BUILD, MAC);
      await worker.answers(USED);
      worker.says(MAC_BUILD, MAC);
      await gate.check();
      await settle();

      expect(reloader.reload, order).toHaveBeenCalledOnce();
      expect(control.view.outcome, order).toBe('reloading');
    }
  });

  it('worker 换成了别的一对（装了站上最新的）：不为它刷新', async () => {
    const { gate, worker, reloader } = shelled();
    await gate.check();
    await settle();

    worker.says('c'.repeat(40), { apiVersion: 7, tunnelVersion: 1 });

    expect(reloader.reload).not.toHaveBeenCalled();
  });

  it('先记下 Mac 的版本再换：写的时候装上的 worker 也按它选', async () => {
    const { gate, worker } = shelled();
    const pending = Promise.withResolvers<'written'>();
    gate.remember = vi.fn(() => pending.promise);

    await gate.check();
    await settle();
    expect(worker.wanted).toEqual([]);

    pending.resolve('written');
    await settle();
    expect(worker.wanted).toEqual([MAC]);
  });

  it('站上没有这一对：说明，不刷新，也不反复去要；重新检查时再要一次', async () => {
    const { gate, worker, reloader, control } = shelled();
    await gate.check();
    await settle();
    await worker.answers(NONE);
    expect(control.view.outcome).toBe('no_page');

    await gate.check();
    await gate.check();
    await settle();
    expect(worker.wanted).toHaveLength(1);

    control.recheck();
    await settle();
    await worker.answers(USED);

    expect(worker.wanted).toHaveLength(2);
    expect(reloader.reload).toHaveBeenCalledOnce();
  });

  it('换的时候断网：说没换成，不刷新；每 30 秒自己再试，联网后换成', async () => {
    vi.useFakeTimers();
    try {
      const { gate, worker, reloader, control } = shelled();
      const stop = control.watchUpgrade(() => true);
      await gate.check();
      await vi.advanceTimersByTimeAsync(0);
      void worker.answers(OFFLINE);
      await vi.advanceTimersByTimeAsync(0);
      expect(control.view.outcome).toBe('switch_failed');
      expect(reloader.reload).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(30000);
      expect(worker.wanted).toHaveLength(2);
      // Asked quietly: the page does not go back and forth between the two sentences.
      expect(control.view.outcome).toBe('switch_failed');
      void worker.answers(USED);
      await vi.advanceTimersByTimeAsync(0);

      expect(reloader.reload).toHaveBeenCalledOnce();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('为这个版本刷新过、回来还是这个网页：停下说明，不再自动换；用户再试一次才重来', async () => {
    const marks = memoryStorage();
    reloadOnce({ ...TARGET, ...MAC }, { marks, build: PAGE_BUILD, flushDrafts: () => true, reload: () => {} });
    const { gate, worker, reloader, control } = shelled({ marks });

    await gate.check();
    await settle();
    expect(control.view.outcome).toBe('reloaded_before');
    expect(worker.wanted).toEqual([]);

    control.recheck();
    await settle();
    await worker.answers(USED);
    expect(reloader.reload).toHaveBeenCalledOnce();
  });

  it('草稿写不下：网页换好了也不自己刷新，用户选仍然刷新', async () => {
    const { gate, worker, reloader, control } = shelled();
    reloader.flushDrafts.mockReturnValue(false);
    await gate.check();
    await settle();
    await worker.answers(USED);

    expect(control.view.outcome).toBe('drafts_unsaved');
    expect(reloader.reload).not.toHaveBeenCalled();

    control.forceRefresh();
    expect(reloader.reload).toHaveBeenCalledOnce();
  });

  it('等的时候版本回到一致：换好了也不刷新', async () => {
    const { gate, worker, reloader, control, versions } = shelled();
    await gate.check();
    await settle();

    versions.current = SAME;
    await gate.check();
    await worker.answers(USED);

    expect(control.view.outcome).toBeUndefined();
    expect(reloader.reload).not.toHaveBeenCalled();
  });

  it('等的时候 Mac 又换了一版：只为后来的那一版刷新', async () => {
    const { gate, worker, reloader, versions } = shelled();
    await gate.check();
    await settle();
    versions.current = { ...SAME, apiVersion: 5 };
    await gate.check();
    await settle();

    worker.says(MAC_BUILD, MAC);
    expect(reloader.reload).not.toHaveBeenCalled();
    worker.says('e'.repeat(40), { apiVersion: 5, tunnelVersion: 1 });

    expect(worker.wanted.map(({ apiVersion }) => apiVersion)).toEqual([2, 5]);
    expect(reloader.reload).toHaveBeenCalledOnce();
  });
});

describe('版本提示', () => {
  const CLIENT = { apiVersion: 1, tunnelVersion: 1 };
  it('本机地址被拒只提示换到安装地址，没有刷新或升级操作', () => {
    const notice = versionNotice(
      {
        state: { status: 'unreadable', reason: 'web_host_forbidden' },
        mode: { kind: 'local' },
        outcome: undefined,
      },
      CLIENT,
    );
    expect(notice?.title).toContain('地址');
    expect(notice?.body).toContain('安装');
    // How to open it from the network, as the Server's refusal page says.
    expect(notice?.body).toContain('~/.vibench/bin/vibench config set server.web_bind <这台 Mac 的 IP>');
    expect(notice?.body).not.toContain('不支持');
    expect(notice?.action?.kind).toBe('recheck');
  });

  const mismatch = (direction: 'host_older' | 'web_older' | 'mixed', host: Partial<VersionInfo>): VersionState => ({
    status: 'mismatch',
    direction,
    host: { ...SAME, ...host },
  });

  it('一致、检查中、离线：不提示（离线由各处的「连不上 Server」说明）', () => {
    for (const state of [{ status: 'equal', host: SAME }, { status: 'checking' }, { status: 'offline' }] as const) {
      expect(versionNotice({ state, mode: { kind: 'local' }, outcome: undefined }, CLIENT)).toBeUndefined();
    }
  });

  it('本机页面不一致：请刷新，写明两边的版本', () => {
    const notice = versionNotice(
      {
        state: mismatch('web_older', { apiVersion: 2, build: 'abc1234' }),
        mode: { kind: 'local' },
        outcome: undefined,
      },
      CLIENT,
    );

    expect(notice).toMatchObject({ title: '页面版本已变化，请刷新', action: { kind: 'refresh', label: '刷新' } });
    expect(notice!.versions).toEqual(['页面 API 1 · 隧道 1', 'Server API 2 · 隧道 1 · 构建 abc1234']);
  });

  it('两边的构建号都写上，完整的 git SHA 只写前 12 位', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const host = { apiVersion: 2, build: 'fedcba9876543210fedcba9876543210fedcba98' };
    const local = versionNotice(
      { state: mismatch('web_older', host), mode: { kind: 'local' }, outcome: undefined },
      CLIENT,
      sha,
    );
    const hosted = versionNotice(
      { state: mismatch('web_older', host), mode: HOSTED, outcome: undefined },
      CLIENT,
      'dev',
    );
    const unreadable = versionNotice(
      { state: { status: 'unreadable' }, mode: HOSTED, outcome: undefined },
      CLIENT,
      sha,
    );

    expect(local!.versions).toEqual([
      '页面 API 1 · 隧道 1 · 构建 0123456789ab',
      'Server API 2 · 隧道 1 · 构建 fedcba987654',
    ]);
    expect(hosted!.versions).toEqual(['网页 API 1 · 隧道 1 · 构建 dev', '主机 API 2 · 隧道 1 · 构建 fedcba987654']);
    expect(unreadable!.versions).toEqual(['网页 API 1 · 隧道 1 · 构建 0123456789ab']);
  });

  it('本机页面按了刷新而草稿存不下：说明会丢，给仍然刷新', () => {
    const notice = versionNotice(
      { state: mismatch('host_older', { tunnelVersion: 1 }), mode: { kind: 'local' }, outcome: 'drafts_unsaved' },
      CLIENT,
    );

    expect(notice!.body).toContain('没能保存');
    expect(notice!.action).toEqual({ kind: 'force_refresh', label: '仍然刷新' });
  });

  it('托管：主机落后要升级主机，不给刷新', () => {
    const notice = versionNotice({ state: mismatch('host_older', {}), mode: HOSTED, outcome: undefined }, CLIENT);

    expect(notice!.title).toBe('这台 Mac 上的 Vibench 需要更新');
    expect(notice!.copy?.kind).toBe('copy_command');
    expect(notice!.body).toContain('~/.vibench/bin/vibench upgrade');
    expect(notice!.action?.kind).not.toBe('refresh');
  });

  it.each(['host_older', 'web_older', 'mixed'] as const)('托管、版本不同（%s）：换网页的每一步各说各的', (direction) => {
    const say = (outcome: Parameters<typeof versionNotice>[0]['outcome']) =>
      versionNotice({ state: mismatch(direction, { apiVersion: 2 }), mode: HOSTED, outcome }, CLIENT)!;

    expect(say('switching')).toMatchObject({
      title: '正在换成和 Mac 配套的网页',
      body: 'Mac 上的 Vibench 换了版本。换好后会自动刷新一次，没发出的内容还在。',
    });
    expect(say('switching').action).toBeUndefined();
    expect(say('reloading')).toEqual(say('switching'));
    expect(say('switch_failed')).toMatchObject({
      title: '没能换成和 Mac 配套的网页',
      action: { kind: 'recheck', label: '再试一次' },
    });
    expect(say('reloaded_before').action).toEqual({ kind: 'recheck', label: '再试一次' });
    for (const outcome of ['drafts_unsaved', 'mark_unsaved'] as const) {
      expect(say(outcome).body).toContain('没能保存');
      expect(say(outcome).action).toEqual({ kind: 'force_refresh', label: '仍然刷新' });
    }
    expect(say('switch_failed').versions).toHaveLength(2);
  });

  it('托管、站上没有和 Mac 配套的网页：Mac 旧就请先更新 Mac，Mac 新就等网站', () => {
    const say = (direction: 'host_older' | 'web_older') =>
      versionNotice({ state: mismatch(direction, {}), mode: HOSTED, outcome: 'no_page' }, CLIENT)!;

    expect(say('host_older').title).toBe('这台 Mac 上的 Vibench 太久没更新');
    expect(say('host_older').body).toContain('请先在 Mac 上更新');
    expect(say('host_older').body).toContain('~/.vibench/bin/vibench upgrade');
    expect(say('host_older').copy?.kind).toBe('copy_command');
    expect(say('web_older').title).toBe('网页还没有这个版本');
    expect(say('web_older').action?.kind).toBe('recheck');
  });

  it('一高一低：列出两组版本，先升级 Mac 再检查', () => {
    const notice = versionNotice(
      { state: mismatch('mixed', { apiVersion: 2, tunnelVersion: 0 + 1 }), mode: HOSTED, outcome: undefined },
      { apiVersion: 1, tunnelVersion: 2 },
    );

    expect(notice!.title).toBe('网页和 Mac 的版本对不上');
    expect(notice!.versions).toEqual(['网页 API 1 · 隧道 2', '主机 API 2 · 隧道 1 · 构建 dev']);
    expect(notice!.body).toContain('~/.vibench/bin/vibench upgrade');
    expect(notice!.copy?.kind).toBe('copy_command');
  });

  it('读不懂：本机说 Server，托管说无法连接主机，都可以重新检查', () => {
    const local = versionNotice(
      { state: { status: 'unreadable' }, mode: { kind: 'local' }, outcome: undefined },
      CLIENT,
    );
    const hosted = versionNotice({ state: { status: 'unreadable' }, mode: HOSTED, outcome: undefined }, CLIENT);

    expect(local!.title).toBe('读不懂 Server 的版本');
    expect(hosted!.title).toBe('无法连接主机');
    expect(local!.action).toEqual({ kind: 'recheck', label: '重新检查' });
    expect(local!.versions).toEqual(['页面 API 1 · 隧道 1']);
  });

  it('提示里没有未验证的主机名和中转地址', () => {
    const mode: ConnectionMode = {
      kind: 'hosted',
      relayOrigin: 'https://evil.example',
      hostId: 'mac-of-someone',
      trusted: false,
    };
    for (const state of [
      mismatch('web_older', { apiVersion: 2 }),
      mismatch('host_older', {}),
      { status: 'unreadable' } as const,
    ]) {
      const text = JSON.stringify(versionNotice({ state, mode, outcome: undefined }, CLIENT));
      expect(text).not.toContain('evil.example');
      expect(text).not.toContain('mac-of-someone');
    }
  });
});

function asText(kept: unknown): string | undefined {
  return typeof kept === 'string' ? kept : undefined;
}
