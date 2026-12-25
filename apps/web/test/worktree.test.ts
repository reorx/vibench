import { describe, expect, it } from 'vitest';
import {
  BEHIND_NOTICE_MIN,
  behindNotice,
  canFastForward,
  changesText,
  checkedText,
  commitLines,
  mergeBlock,
  mergeText,
  rebaseBlock,
  rebaseLabel,
  recycledBranchText,
  restoreCommand,
  terminalCommand,
  worktreeActions,
  worktreeDetail,
  worktreeFault,
  worktreeStateLabel,
  worktreeTag,
  workerWorktreeWords,
} from '../src/lib/worktree.ts';
import type { CoordinatorWorkerWorktree } from '../src/lib/api/types.ts';
import { issue, observation, session, worktree } from '../src/storybook/fixtures.ts';

// What the web says about a worktree issue's worktree (worktree PRD「worktree 的显示」): the mark on
// the cards, the facts and the actions of the worktree card. All of
// it read from `issue.worktree`, which the server works `state` out for; git's answers are in
// `observation`, null where git could not tell.

const worktreeIssue = (changes: Parameters<typeof worktree>[0] = {}, rest: Parameters<typeof issue>[0] = {}) =>
  issue({ ...rest, run: { workspace: 'worktree', worktree: worktree(changes), ...rest.run } });

describe('worktree 标签 worktreeTag', () => {
  const fresh = worktree();
  /** The task branch still where the worktree started: no commits of its own. */
  const atBase = (changes: Parameters<typeof observation>[0] = {}) =>
    observation({
      head: { commit: fresh.baseCommit, subject: 'Release 1.4', committedAt: fresh.createdAt },
      ahead: 0,
      integrated: true,
      ...changes,
    });
  const tagOf = (seen: ReturnType<typeof observation> | null) => worktreeTag(worktreeIssue({ observation: seen }));

  it('主分支 Issue 没有标签', () => {
    expect(worktreeTag(issue({ run: { workspace: 'main' } }))).toBeUndefined();
  });

  it('这个分支有 3 个提交，目标分支还没有：↑3', () => {
    expect(tagOf(observation({ ahead: 3, behind: 0 }))).toEqual({
      tone: 'plain',
      ahead: 3,
      behind: 0,
      dirty: false,
      label: 'worktree：这个分支有 3 个提交，main 还没有',
    });
  });

  it('目标分支有 12 个新提交，这个分支还没有：↓12', () => {
    expect(tagOf(atBase({ behind: 12 }))).toMatchObject({
      tone: 'plain',
      ahead: 0,
      behind: 12,
      label: 'worktree：main 有 12 个新提交，这个分支还没有',
    });
  });

  it('两边都有对方没有的提交：↑3 ↓2；有没提交的改动加 *', () => {
    expect(tagOf(observation({ ahead: 3, behind: 2, dirty: 4 }))).toEqual({
      tone: 'plain',
      ahead: 3,
      behind: 2,
      dirty: true,
      label: 'worktree：这个分支有 3 个提交，main 有 2 个新提交，有没提交的改动',
    });
    expect(tagOf(atBase({ behind: 0, dirty: 1 }))).toMatchObject({ ahead: 0, behind: 0, dirty: true });
  });

  it('和目标分支一样、已并入目标分支、还没查看过：只有图标', () => {
    expect(tagOf(atBase({ behind: 0 }))).toMatchObject({
      ahead: 0,
      behind: 0,
      dirty: false,
      label: 'worktree：和 main 一样',
    });
    expect(tagOf(null)).toMatchObject({ tone: 'plain', ahead: 0, behind: 0, dirty: false, label: 'worktree：还没查看过' });
  });

  it('已并入目标分支后，--no-ff 的合并提交不算目标分支的新提交：不写 ↓1', () => {
    expect(tagOf(observation({ ahead: 0, behind: 1, integrated: true }))).toMatchObject({
      tone: 'plain',
      ahead: 0,
      behind: 0,
      label: 'worktree：已并入 main',
    });
  });

  it('任务分支或目标分支不在了：只有图标', () => {
    expect(
      tagOf(observation({ branchExists: false, head: null, ahead: null, behind: null, integrated: null })),
    ).toMatchObject({ ahead: 0, behind: 0, label: 'worktree：任务分支不在了' });
    expect(tagOf(observation({ head: null, ahead: null, behind: null, integrated: null }))).toMatchObject({
      ahead: 0,
      behind: 0,
      label: 'worktree：目标分支 main 不在了',
    });
  });

  it('合并会冲突是琥珀色，照常写提交差异', () => {
    expect(tagOf(observation({ ahead: 5, behind: 8, wouldConflict: true }))).toMatchObject({
      tone: 'caution',
      ahead: 5,
      behind: 8,
      label: 'worktree：这个分支有 5 个提交，main 有 8 个新提交，合并会冲突',
    });
  });

  it('还没建 worktree（没启动的草稿）：虚线，只有图标', () => {
    expect(worktreeTag(issue({ run: { workspace: 'worktree', status: 'draft', session: null, worktree: null } }))).toEqual({
      tone: 'none',
      ahead: 0,
      behind: 0,
      dirty: false,
      label: 'worktree：还没创建',
    });
  });

  it('目录丢失、回收失败是红色，已回收是淡色，回收中照常：都只有图标，不看观测', () => {
    const busy = observation({ dirty: 4, wouldConflict: true, ahead: 2, behind: 3 });
    const tag = (state: string) => worktreeTag(worktreeIssue({ state, observation: busy }));
    expect(tag('missing')).toEqual({ tone: 'fault', ahead: 0, behind: 0, dirty: false, label: 'worktree：目录丢失' });
    expect(tag('recycle_failed')).toEqual({
      tone: 'fault',
      ahead: 0,
      behind: 0,
      dirty: false,
      label: 'worktree：回收失败',
    });
    expect(tag('recycled')).toEqual({ tone: 'off', ahead: 0, behind: 0, dirty: false, label: 'worktree：已回收' });
    expect(tag('recycling')).toEqual({ tone: 'plain', ahead: 0, behind: 0, dirty: false, label: 'worktree：回收中' });
  });

  it('不认识的 state 照原名说', () => {
    expect(worktreeTag(worktreeIssue({ state: 'archived' }))).toMatchObject({ tone: 'plain', label: 'worktree：archived' });
  });
});

describe('提交差异 commitLines', () => {
  const fresh = worktree();
  const head = { commit: fresh.baseCommit, subject: 'Release 1.4', committedAt: fresh.createdAt };

  it('这个分支有自己的提交、目标分支有新提交：各一行，前面是标签上的符号', () => {
    expect(commitLines(worktree({ observation: observation({ ahead: 3, behind: 0 }) }))).toEqual([
      { glyph: '↑3', text: '这个分支有 3 个提交，main 还没有' },
    ]);
    expect(commitLines(worktree({ observation: observation({ ahead: 3, behind: 2 }) }))).toEqual([
      { glyph: '↑3', text: '这个分支有 3 个提交，main 还没有' },
      { glyph: '↓2', text: 'main 有 2 个新提交，这个分支还没有' },
    ]);
    expect(
      commitLines({ ...fresh, observation: observation({ head, ahead: 0, behind: 4, integrated: true }) }),
    ).toEqual([{ glyph: '↓4', text: 'main 有 4 个新提交，这个分支还没有' }]);
  });

  it('两边没有差异，也没合并过：= 和目标分支一样', () => {
    expect(
      commitLines({ ...fresh, observation: observation({ head, ahead: 0, behind: 0, integrated: true }) }),
    ).toEqual([{ glyph: '=', text: '和 main 一样，还没有新提交' }]);
  });

  it('已并入目标分支：✓，不写 --no-ff 的合并提交（R 第 5 条）', () => {
    expect(commitLines(worktree({ observation: observation({ ahead: 0, behind: 1, integrated: true }) }))).toEqual([
      { glyph: '✓', text: '已并入 main，没有要合并的提交' },
    ]);
  });

  it('没查看过，或者任务分支、目标分支不在了', () => {
    expect(commitLines(worktree({ observation: null }))).toEqual([
      { glyph: '', text: '还没有查看过', tone: 'faded' },
    ]);
    expect(
      commitLines(
        worktree({
          observation: observation({ branchExists: false, head: null, ahead: null, behind: null, integrated: null }),
        }),
      ),
    ).toEqual([{ glyph: '!', text: '任务分支不在了', tone: 'caution' }]);
    expect(
      commitLines(worktree({ observation: observation({ head: null, ahead: null, behind: null, integrated: null }) })),
    ).toEqual([{ glyph: '!', text: '目标分支 main 不在了', tone: 'caution' }]);
  });

  it('目标分支用 worktree 自己的 target', () => {
    expect(commitLines(worktree({ target: 'master', observation: observation({ ahead: 1, behind: 0 }) }))).toEqual([
      { glyph: '↑1', text: '这个分支有 1 个提交，master 还没有' },
    ]);
  });
});

describe('worktree 详情卡 worktreeDetail', () => {
  it('主分支 Issue 没有', () => {
    expect(worktreeDetail(issue({ run: { workspace: 'main' } }))).toBeUndefined();
  });

  it('使用中：提交差异，再是没提交的改动、冲突；带上次查看的时间', () => {
    const seen = observation({ ahead: 3, behind: 2, dirty: 4, wouldConflict: true });
    expect(worktreeDetail(worktreeIssue({ observation: seen }))).toEqual({
      state: '使用中',
      lines: [
        { glyph: '↑3', text: '这个分支有 3 个提交，main 还没有' },
        { glyph: '↓2', text: 'main 有 2 个新提交，这个分支还没有' },
        { glyph: '*', text: '有 4 个文件改了还没提交' },
        { glyph: '!', text: '现在合并到 main 会冲突', tone: 'caution' },
      ],
      checkedAt: seen.checkedAt,
    });
  });

  it('没有改动、不会冲突时只有提交差异；还没查看过时没有查看时间', () => {
    expect(worktreeDetail(worktreeIssue({ observation: observation({ ahead: 3, behind: 0 }) }))?.lines).toEqual([
      { glyph: '↑3', text: '这个分支有 3 个提交，main 还没有' },
    ]);
    expect(worktreeDetail(worktreeIssue({ observation: null }))).toEqual({
      state: '使用中',
      lines: [{ glyph: '', text: '还没有查看过', tone: 'faded' }],
      checkedAt: null,
    });
  });

  it('已并入后不说会冲突', () => {
    const seen = observation({ ahead: 0, behind: 1, integrated: true, wouldConflict: true });
    expect(worktreeDetail(worktreeIssue({ observation: seen }))?.lines).toEqual([
      { glyph: '✓', text: '已并入 main，没有要合并的提交' },
    ]);
  });

  it('目录丢失：红色说明，写去哪里处理；被外部删掉和重新打开后还没建回来分开说', () => {
    expect(worktreeDetail(worktreeIssue({ state: 'missing' }))).toMatchObject({
      state: '目录丢失',
      lines: [
        {
          glyph: '!',
          text: 'worktree 的目录不见了。手动恢复之后，到 Issue 页的 worktree 那块重新检查',
          tone: 'fault',
        },
      ],
    });
    expect(
      worktreeDetail(worktreeIssue({ state: 'missing', recycledAt: '2026-10-22T10:00:00.000Z' }))?.lines,
    ).toEqual([
      { glyph: '!', text: '重新打开后 worktree 还没建回来。到 Issue 页的 worktree 那块重建', tone: 'fault' },
    ]);
  });

  it('回收失败：红色说明，写去哪里看原因', () => {
    expect(worktreeDetail(worktreeIssue({ state: 'recycle_failed' }, { run: { status: 'done' } }))).toMatchObject({
      state: '回收失败',
      lines: [{ glyph: '!', text: '回收没有成功，目录可能还在。到 Issue 页的 worktree 那块看原因', tone: 'fault' }],
    });
  });

  it('已回收：目录已删除，任务分支删了没有', () => {
    expect(
      worktreeDetail(worktreeIssue({ state: 'recycled', branchDeleted: true }, { run: { status: 'done' } })),
    ).toMatchObject({
      state: '已回收',
      lines: [{ glyph: '', text: '目录已删除。任务分支已删除，它已经并入 main', tone: 'faded' }],
    });
    expect(
      worktreeDetail(worktreeIssue({ state: 'recycled', branchDeleted: false }, { run: { status: 'done' } }))?.lines,
    ).toEqual([{ glyph: '', text: '目录已删除。任务分支保留着，没有并入 main，可以在终端里找回', tone: 'faded' }]);
  });

  it('回收中、不认识的 state', () => {
    expect(worktreeDetail(worktreeIssue({ state: 'recycling' }, { run: { status: 'done' } }))).toMatchObject({
      state: '回收中',
      lines: [{ glyph: '', text: '正在删除 worktree 的目录', tone: 'faded' }],
    });
    expect(worktreeDetail(worktreeIssue({ state: 'archived' }))).toMatchObject({ state: 'archived', lines: [] });
  });

  it('还没创建：启动时会创建', () => {
    expect(worktreeDetail(issue({ run: { workspace: 'worktree', status: 'draft', session: null, worktree: null } }))).toEqual({
      state: '还没创建',
      lines: [{ glyph: '', text: '启动时在主设备上创建 worktree 和任务分支', tone: 'faded' }],
      checkedAt: null,
    });
  });
});

describe('详情卡底部 checkedText', () => {
  const now = new Date('2026-11-18T10:30:00');
  const at = (iso: string) => new Date(iso).toISOString();

  it('设备名和上次查看的时间', () => {
    expect(checkedText('Atlas', at('2026-11-18T10:26:00'), false, now)).toBe('Atlas 上次查看是 4 分钟前');
    expect(checkedText('Atlas', at('2026-11-18T10:29:50'), false, now)).toBe('Atlas 上次查看是刚刚');
    expect(checkedText('Atlas', at('2026-11-18T08:05:00'), false, now)).toBe('Atlas 上次查看是 08:05');
  });

  it('还没查看过；设备名还没读到时叫主设备', () => {
    expect(checkedText('Atlas', null, false, now)).toBe('还没查看过');
    expect(checkedText(undefined, at('2026-11-18T10:26:00'), false, now)).toBe('主设备上次查看是 4 分钟前');
  });

  it('主设备离线时注明', () => {
    expect(checkedText('Atlas', at('2026-11-18T10:26:00'), true, now)).toBe('Atlas 离线，上次查看是 4 分钟前');
    expect(checkedText('Atlas', null, true, now)).toBe('Atlas 离线，还没查看过');
  });
});

describe('worktree 卡片的说法', () => {
  it('状态的中文名，不认识的照原名', () => {
    expect(
      ['active', 'missing', 'recycling', 'recycled', 'recycle_failed', 'archived'].map(worktreeStateLabel),
    ).toEqual(['使用中', '目录丢失', '回收中', '已回收', '回收失败', 'archived']);
  });

  it('改动：几处未提交，目录不在时说不在', () => {
    expect(changesText(observation({ dirty: 0 }))).toBe('没有未提交的改动');
    expect(changesText(observation({ dirty: 2 }))).toBe('2 处未提交的改动');
    expect(changesText(observation({ exists: false, dirty: null }))).toBe('目录不在了');
  });

  it('合并：已合并、会冲突、不会冲突，不知道时说不知道', () => {
    expect(mergeText(worktree({ observation: observation({ ahead: 0, integrated: true }) }))).toBe('已合并');
    expect(mergeText(worktree({ observation: observation({ wouldConflict: true }) }))).toBe('会冲突');
    expect(mergeText(worktree({ observation: observation({ wouldConflict: false }) }))).toBe('不会冲突');
    expect(mergeText(worktree({ observation: observation({ wouldConflict: null, integrated: null }) }))).toBe('不知道');
  });

  it('还没有新提交时不说已合并', () => {
    const fresh = worktree();
    const head = { commit: fresh.baseCommit, subject: 'Release 1.4', committedAt: fresh.createdAt };
    expect(mergeText({ ...fresh, observation: observation({ head, ahead: 0, integrated: true }) })).toBe(
      '没有要合并的提交',
    );
  });

  it('回收后的任务分支：删了，还是保留下来', () => {
    expect(recycledBranchText(worktree({ state: 'recycled', branchDeleted: true }))).toBe('已删除，它已经并入 main');
    expect(recycledBranchText(worktree({ state: 'recycled', branchDeleted: false }))).toBe(
      '保留着，没有并入 main，可以在终端里找回',
    );
  });
});

describe('卡片上的操作 worktreeActions', () => {
  it('使用中：刷新、合并、复制终端命令；不落后时没有 Rebase', () => {
    expect(worktreeActions(worktreeIssue())).toEqual({
      refresh: true,
      merge: true,
      rebase: false,
      copy: true,
      rebuild: false,
    });
  });

  it('草稿上已经有的 worktree 不能合并（还没有会话）', () => {
    expect(worktreeActions(worktreeIssue({}, { run: { status: 'draft', session: null } })).merge).toBe(false);
  });

  it('目录被外部删掉：只能重新检查（刷新），不给重建，由用户手动恢复', () => {
    expect(worktreeActions(worktreeIssue({ state: 'missing' }))).toEqual({
      refresh: true,
      merge: false,
      rebase: false,
      copy: false,
      rebuild: false,
    });
  });

  it('重新打开后还没建回来（Vibench 回收的）：刷新、重建', () => {
    expect(worktreeActions(worktreeIssue({ state: 'missing', recycledAt: '2026-10-22T10:00:00.000Z' }))).toEqual({
      refresh: true,
      merge: false,
      rebase: false,
      copy: false,
      rebuild: true,
    });
  });

  it('回收失败：有未提交的改动是强制回收，其他原因是重试回收；目录还在，可以复制命令', () => {
    const problem = (code: string) => ({ action: 'recycle', code, message: '', at: '2026-10-22T10:00:00.000Z' });
    const ended = { run: { status: 'done' as const } };
    expect(
      worktreeActions(worktreeIssue({ state: 'recycle_failed', problem: problem('worktree_dirty') }, ended)),
    ).toEqual({
      refresh: true,
      merge: false,
      rebase: false,
      copy: true,
      rebuild: false,
      recycle: 'force',
    });
    expect(
      worktreeActions(worktreeIssue({ state: 'recycle_failed', problem: problem('dispatcher_offline') }, ended))
        .recycle,
    ).toBe('recycle');
  });

  it('回收中、已回收、还没建：什么都不能做', () => {
    const none = { refresh: false, merge: false, rebase: false, copy: false, rebuild: false };
    expect(worktreeActions(worktreeIssue({ state: 'recycling' }, { run: { status: 'done' } }))).toEqual(none);
    expect(worktreeActions(worktreeIssue({ state: 'recycled' }, { run: { status: 'done' } }))).toEqual(none);
    expect(worktreeActions(issue({ run: { workspace: 'worktree', worktree: null } }))).toEqual(none);
  });
});

describe('Rebase 与快进（Issue #77）', () => {
  const fresh = worktree();
  /** The task branch still at its base: no commits of its own. */
  const atBase = (changes: Parameters<typeof observation>[0] = {}) =>
    observation({
      head: { commit: fresh.baseCommit, subject: 'Release 1.4', committedAt: fresh.createdAt },
      mergeBase: fresh.baseCommit,
      ahead: 0,
      integrated: true,
      ...changes,
    });
  const behindIssue = (seen: ReturnType<typeof observation>, rest: Parameters<typeof issue>[0] = {}) =>
    worktreeIssue({ observation: seen }, rest);

  it('落后时卡片上有 Rebase；不落后、已合并、草稿、To Merge、已结束都没有', () => {
    expect(worktreeActions(behindIssue(atBase({ behind: 3 }))).rebase).toBe(true);
    expect(worktreeActions(behindIssue(observation({ ahead: 2, behind: 5 }))).rebase).toBe(true);
    expect(worktreeActions(behindIssue(atBase({ behind: 0 }))).rebase).toBe(false);
    // Merged: the target is ahead by the --no-ff merge commit alone.
    expect(worktreeActions(behindIssue(observation({ ahead: 0, behind: 1, integrated: true }))).rebase).toBe(false);
    expect(worktreeActions(behindIssue(atBase({ behind: 3 }), { run: { status: 'draft', session: null } })).rebase).toBe(false);
    expect(
      worktreeActions(behindIssue(observation({ ahead: 2, behind: 5 }), { run: { status: 'pending_merge' } })).rebase,
    ).toBe(false);
    expect(
      worktreeActions(
        behindIssue(observation({ ahead: 2, behind: 5 }), { run: { status: 'waiting', toMergeAt: '2026-10-22T10:00:00.000Z' } }),
      ).rebase,
    ).toBe(false);
    expect(worktreeActions(behindIssue(observation({ ahead: 2, behind: 5 }), { run: { status: 'done' } })).rebase).toBe(false);
  });

  it('没查看过、任务分支或目标分支不在了：不知道落后多少，不给 Rebase', () => {
    expect(worktreeActions(behindIssue(null as never)).rebase).toBe(false);
    expect(
      worktreeActions(
        behindIssue(observation({ branchExists: false, head: null, ahead: null, behind: null, integrated: null })),
      ).rebase,
    ).toBe(false);
  });

  it('没有自己的提交、没有未提交的改动才能快进；按钮跟着叫「快进到 <目标分支>」或「Rebase」', () => {
    const fastForward = worktree({ observation: atBase({ behind: 3 }) });
    expect(canFastForward(fastForward)).toBe(true);
    expect(rebaseLabel(fastForward)).toBe('快进到 main');
    const dirty = worktree({ observation: atBase({ behind: 3, dirty: 1 }) });
    expect(canFastForward(dirty)).toBe(false);
    expect(rebaseLabel(dirty)).toBe('Rebase');
    const ahead = worktree({ observation: observation({ ahead: 2, behind: 3 }) });
    expect(canFastForward(ahead)).toBe(false);
    expect(rebaseLabel(ahead)).toBe('Rebase');
    expect(canFastForward(worktree({ observation: atBase({ behind: 0 }) }))).toBe(false);
  });

  it('不能按的原因：主设备离线按快进或 rebase 说，目录不在了用故障的说法', () => {
    expect(rebaseBlock(behindIssue(atBase({ behind: 3 })), true)).toBeUndefined();
    expect(rebaseBlock(behindIssue(atBase({ behind: 3 })), undefined)).toBeUndefined();
    expect(rebaseBlock(behindIssue(atBase({ behind: 3 })), false)).toBe('主设备离线，现在不能快进');
    expect(rebaseBlock(behindIssue(observation({ ahead: 2, behind: 3 })), false)).toBe('主设备离线，现在不能 rebase');
    expect(rebaseBlock(worktreeIssue({ state: 'missing' }), true)).toBe(
      'worktree 的目录不在了。手动恢复之后点「重新检查」',
    );
    expect(rebaseBlock(issue({ run: { workspace: 'worktree', worktree: null } }), true)).toBe('这个 Issue 没有 worktree');
  });

  it(`顶部的提示：落后 ≥ ${BEHIND_NOTICE_MIN} 个提交才出，说落后几个、目标分支、能不能快进`, () => {
    expect(BEHIND_NOTICE_MIN).toBe(10);
    expect(behindNotice(behindIssue(atBase({ behind: 9 })))).toBeUndefined();
    expect(behindNotice(behindIssue(atBase({ behind: 10 })))).toEqual({
      behind: 10,
      target: 'main',
      fastForward: true,
    });
    expect(behindNotice(behindIssue(observation({ ahead: 3, behind: 14 })))).toEqual({
      behind: 14,
      target: 'main',
      fastForward: false,
    });
  });

  it('没有 Rebase 的地方没有提示：To Merge、草稿、已结束、目录不在了', () => {
    const far = atBase({ behind: 30 });
    expect(behindNotice(behindIssue(far, { run: { status: 'pending_merge' } }))).toBeUndefined();
    expect(behindNotice(behindIssue(far, { run: { status: 'draft', session: null } }))).toBeUndefined();
    expect(behindNotice(behindIssue(far, { run: { status: 'cancelled' } }))).toBeUndefined();
    expect(behindNotice(worktreeIssue({ state: 'missing', observation: far }))).toBeUndefined();
  });

  it('rebase 会话正在工作时不提示（它正在做这件事）；停下来以后还落后就再提示', () => {
    const far = observation({ ahead: 3, behind: 14 });
    const rebasing = session({ source: 'rebase', name: 'rebase', status: 'running', busy: true });
    expect(behindNotice(behindIssue(far, { run: { session: rebasing, sessions: [rebasing] } }))).toBeUndefined();
    const stopped = session({ source: 'rebase', name: 'rebase', status: 'running', busy: false });
    expect(behindNotice(behindIssue(far, { run: { session: stopped, sessions: [stopped] } }))?.behind).toBe(14);
  });
});

describe('Merge 按钮为什么不能按 mergeBlock', () => {
  it('worktree 在、主设备在线（或还没读到设备）时可以合并', () => {
    const waiting = worktreeIssue({}, { run: { status: 'pending_merge', toMergeAt: '2026-11-09T08:00:00.000Z' } });
    expect(mergeBlock(waiting, true)).toBeUndefined();
    expect(mergeBlock(waiting, undefined)).toBeUndefined();
  });

  it('主设备离线时写明不能合并', () => {
    expect(mergeBlock(worktreeIssue({}, { run: { status: 'pending_merge' } }), false)).toBe('主设备离线，现在不能合并');
  });

  it('worktree 的目录不在了：和 Server 一样分两种说法，被外部删掉的不提重建', () => {
    expect(mergeBlock(worktreeIssue({ state: 'missing' }, { run: { status: 'pending_merge' } }), true)).toBe(
      'worktree 的目录不在了。手动恢复之后点「重新检查」',
    );
    expect(
      mergeBlock(worktreeIssue({ state: 'missing', recycledAt: '2026-10-22T10:00:00.000Z' }), true),
    ).toBe('重新打开后 worktree 还没建回来，等它建好，或者在 worktree 卡片上重建');
  });

  it('没有 worktree 的 Issue 不能合并', () => {
    expect(mergeBlock(issue({ run: { workspace: 'main' } }), true)).toBe('这个 Issue 没有 worktree，不能合并');
  });
});

describe('故障 worktreeFault（KI-118）', () => {
  it('目录被外部删掉是 gone，重新打开后还没建回来是 rebuilding', () => {
    expect(worktreeFault(worktreeIssue({ state: 'missing' }))).toBe('gone');
    expect(worktreeFault(worktreeIssue({ state: 'missing', recycledAt: '2026-10-22T10:00:00.000Z' }))).toBe(
      'rebuilding',
    );
  });

  it('目录在、回收中、已回收、没有 worktree、主分支 Issue：不是故障', () => {
    expect(worktreeFault(worktreeIssue())).toBeUndefined();
    expect(worktreeFault(worktreeIssue({ state: 'recycling' }, { run: { status: 'done' } }))).toBeUndefined();
    expect(worktreeFault(worktreeIssue({ state: 'recycled' }, { run: { status: 'done' } }))).toBeUndefined();
    expect(worktreeFault(issue({ run: { workspace: 'worktree', worktree: null } }))).toBeUndefined();
    expect(worktreeFault(issue({ run: { workspace: 'main' } }))).toBeUndefined();
  });
});

describe('手动建回 worktree 的命令 restoreCommand', () => {
  const gone = observation({ exists: false, dirty: null });

  it('任务分支还在：先清掉 git 的登记，再在原路径建回来', () => {
    expect(
      restoreCommand('/Users/me/Code/shop-api', worktree({ state: 'missing', observation: gone })),
    ).toBe(
      `git -C '/Users/me/Code/shop-api' worktree prune && git -C '/Users/me/Code/shop-api' worktree add '${worktree().path}' '${worktree().branch}'`,
    );
  });

  it('路径里的单引号照终端的写法转义', () => {
    expect(
      restoreCommand("/Users/me/it's here", worktree({ path: '/w/a', branch: 'vibench/1', observation: gone })),
    ).toBe("git -C '/Users/me/it'\\''s here' worktree prune && git -C '/Users/me/it'\\''s here' worktree add '/w/a' 'vibench/1'");
  });

  it('任务分支也不在了、还没查看过：不给命令', () => {
    expect(restoreCommand('/p', worktree({ observation: observation({ exists: false, branchExists: false }) }))).toBeUndefined();
    expect(restoreCommand('/p', worktree({ observation: null }))).toBeUndefined();
  });
});

describe('终端命令', () => {
  it('cd 到 worktree，路径用单引号包住，里面的单引号转义', () => {
    expect(terminalCommand('/Users/me/.vibench/worktrees/shop-api/vibench-iss_1')).toBe(
      "cd '/Users/me/.vibench/worktrees/shop-api/vibench-iss_1'",
    );
    expect(terminalCommand("/Users/me/it's here")).toBe("cd '/Users/me/it'\\''s here'");
  });
});

describe('Worker 卡片上，会话开在的 worktree', () => {
  const now = new Date(2026, 11, 25, 16, 30);
  const words = (fields: Partial<CoordinatorWorkerWorktree>, archived = false) =>
    workerWorktreeWords(
      {
        name: 'announce',
        branch: 'vibench/announce',
        target: 'master',
        state: 'active',
        ahead: 3,
        dirty: 2,
        integrated: false,
        observedAt: new Date(2026, 11, 25, 16, 2).toISOString(),
        ...fields,
      },
      archived,
      now,
    );

  it('写分支、没合入和没提交的数量、什么时候查看的', () => {
    expect(words({})).toBe('分支 vibench/announce · 3 个提交还没合入 master · 2 个文件没提交 · 28 分钟前查看');
    expect(words({ dirty: 0 })).toBe('分支 vibench/announce · 3 个提交还没合入 master · 28 分钟前查看');
  });

  it('已合入、还没有提交、和目标分支比较不出来，各说各的', () => {
    expect(words({ ahead: 0, dirty: 0, integrated: true })).toBe('分支 vibench/announce · 已合入 master · 28 分钟前查看');
    expect(words({ ahead: 0, dirty: 1, integrated: null })).toBe(
      '分支 vibench/announce · 还没有提交 · 1 个文件没提交 · 28 分钟前查看',
    );
    expect(words({ ahead: null, dirty: null, integrated: null })).toBe(
      '分支 vibench/announce · 没能和 master 比较 · 28 分钟前查看',
    );
  });

  it('目录丢失、已回收、还没查看过的不写数量', () => {
    expect(words({ state: 'missing' })).toBe('分支 vibench/announce · 目录丢失');
    expect(words({ state: 'recycled' }, true)).toBe('分支 vibench/announce · 已回收，重新启用它时会在原处接回来');
    expect(words({ state: 'recycled' })).toBe('分支 vibench/announce · 已回收');
    expect(words({ ahead: null, dirty: null, integrated: null, observedAt: null })).toBe(
      '分支 vibench/announce · 还没查看过',
    );
  });
});
