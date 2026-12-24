import { describe, expect, it, vi } from 'vitest';
import { SHELL_NOT_THERE, SHELL_USED } from '../src/lib/shell-protocol.ts';
import { shellNotice, ShellUpdates } from '../src/lib/shell-update.ts';
import { fakeWorker } from './support/shell-worker.ts';

// The hosted page and its offline shell's new versions (kb/plans/2026-11-05-hosted-offline-shell.md PRD
// 功能 2): a worker that serves another build than this page's, every file of it kept, is 新版本已就绪;
// 刷新 hands the drafts over first; the notice can be closed for this page; and a page whose Mac has other
// versions has the worker serve the one that goes with them.

const PAGE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const NEWER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function updates(worker = fakeWorker(), flushed = true) {
  const reloader = { flushDrafts: vi.fn(() => flushed), reload: vi.fn() };
  const shell = new ShellUpdates(worker, PAGE);
  shell.useReloader(reloader);
  shell.listen();
  return { shell, worker, reloader };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('新版本已就绪', () => {
  it('开页时问一次控制页面的 worker；它服务的就是这个构建：不提示', () => {
    const { shell, worker } = updates();

    expect(worker.asked).toBe(1);
    worker.says(PAGE);

    expect(shell.view.ready).toBeUndefined();
    expect(shellNotice(shell.view)).toBeUndefined();
  });

  it('没有 worker 控制这个页面（第一次打开，从网上来的）：不问', () => {
    const worker = fakeWorker({ controlled: false });
    updates(worker);

    expect(worker.asked).toBe(0);
  });

  it('接管的 worker 服务另一个构建：新版本已就绪，带刷新，可以关掉', () => {
    const { shell, worker } = updates();
    const changed = vi.fn();
    shell.watch(changed);

    worker.says(NEWER);

    expect(shell.view.ready).toEqual({ build: NEWER });
    expect(changed).toHaveBeenCalled();
    expect(shellNotice(shell.view)).toMatchObject({
      title: '新版本已就绪',
      action: { kind: 'refresh', label: '刷新' },
    });
  });

  it('worker 又回到这个页面的构建（发布回滚）：不再提示', () => {
    const { shell, worker } = updates();
    worker.says(NEWER);

    worker.says(PAGE);

    expect(shell.view.ready).toBeUndefined();
  });

  it('关掉之后这个页面不再提示，又来了更新的构建也不提示', () => {
    const { shell, worker } = updates();
    worker.says(NEWER);

    shell.dismiss();
    worker.says('cccccccccccccccccccccccccccccccccccccccc');

    expect(shellNotice(shell.view)).toBeUndefined();
    expect(shell.view.ready).toEqual({ build: 'cccccccccccccccccccccccccccccccccccccccc' });
  });

  it('刷新：先交接草稿，再刷新', () => {
    const { shell, worker, reloader } = updates();
    worker.says(NEWER);
    const order: string[] = [];
    reloader.flushDrafts.mockImplementation(() => {
      order.push('drafts');
      return true;
    });
    reloader.reload.mockImplementation(() => order.push('reload'));

    shell.refresh();

    expect(order).toEqual(['drafts', 'reload']);
    expect(shellNotice(shell.view)).toMatchObject({ title: '正在刷新到新版本' });
    expect(shellNotice(shell.view)?.action).toBeUndefined();
  });

  it('草稿写不下：不刷新，说明会丢，给仍然刷新', () => {
    const { shell, worker, reloader } = updates(fakeWorker(), false);
    worker.says(NEWER);

    shell.refresh();

    expect(reloader.reload).not.toHaveBeenCalled();
    const notice = shellNotice(shell.view);
    expect(notice?.body).toContain('没能保存');
    expect(notice?.action).toEqual({ kind: 'force_refresh', label: '仍然刷新' });

    shell.forceRefresh();
    expect(reloader.reload).toHaveBeenCalledOnce();
  });

  it('注册 worker；回到前台时检查静态站有没有新版本，失败不提示', async () => {
    const { shell, worker } = updates();
    await shell.register();
    expect(worker.registered).toBe(1);

    worker.unreachable = true;
    shell.check();
    await settle();

    expect(worker.updates).toBe(1);
    expect(shellNotice(shell.view)).toBeUndefined();
  });
});

describe('换成 Mac 那一对的网页（给版本闸门和配对页）', () => {
  const MAC = { apiVersion: 191, tunnelVersion: 1 };

  it('交给 worker，换好了照它说的回答；这时不提示新版本已就绪，页面自己会刷新', async () => {
    const { shell, worker } = updates();

    const used = shell.use(MAC);
    expect(worker.wanted).toEqual([MAC]);
    worker.says(NEWER, MAC);
    await worker.answers({ type: SHELL_USED, build: NEWER });

    expect(await used).toEqual({ type: SHELL_USED, build: NEWER });
    expect(shell.view.ready).toEqual({ build: NEWER, versions: MAC });
    expect(shellNotice(shell.view)).toBeUndefined();
  });

  it('没换成：照旧，之后有新版本仍会提示', async () => {
    const { shell, worker } = updates();

    const used = shell.use(MAC);
    await worker.answers({ type: SHELL_NOT_THERE, reason: 'offline' });
    worker.says(NEWER);

    expect(await used).toEqual({ type: SHELL_NOT_THERE, reason: 'offline' });
    expect(shellNotice(shell.view)?.title).toBe('新版本已就绪');
  });

  it('浏览器没有 service worker：换不了', async () => {
    const shell = new ShellUpdates(undefined, PAGE);
    shell.listen();

    expect(shell.supported).toBe(false);
    expect(await shell.use(MAC)).toEqual({ type: SHELL_NOT_THERE, reason: 'none' });
  });
});
