import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { StorageItem, StorageTotals } from '../src/lib/api/types.ts';
import {
  agentRows,
  categoryRows,
  chartScale,
  compareDays,
  dayMessage,
  formatBytes,
  formatChange,
  historyNote,
  lastDays,
  lostNote,
  needsMeasure,
  ownerDetail,
  resultWhen,
  storageMode,
  tabSize,
} from '../src/lib/storage.ts';
import { atlas, atlasItems, storageResult, worktreesLost, node } from '../src/storybook/scenes/storage.ts';

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const now = new Date(2026, 11, 16, 23, 44);

describe('大小的写法', () => {
  it('1000 MB 起写 GB，100 GB 以下留一位小数，MB 和 KB 取整', () => {
    for (const [bytes, text] of [
      [0, '0 KB'],
      [300, '不到 1 KB'],
      [20 * KB, '20 KB'],
      [MB - 1, '1 MB'],
      [999 * MB, '999 MB'],
      [999.6 * MB, '1.0 GB'],
      [11.46 * GB, '11.5 GB'],
      [99.97 * GB, '100 GB'],
      [460.4 * GB, '460 GB'],
    ] as const)
      expect(formatBytes(bytes)).toBe(text);
  });

  it('任何大小都按上面的单位写，和原来的数相差不超过一半个末位', () => {
    const unit = { KB, MB, GB };
    fc.assert(
      fc.property(fc.integer({ min: KB, max: 4000 * GB }), (bytes) => {
        const [, number, name] = /^(\d+(?:\.\d)?) (KB|MB|GB)$/.exec(formatBytes(bytes))!;
        const scale = unit[name as keyof typeof unit];
        expect(Math.abs(Number(number) * scale - bytes)).toBeLessThanOrEqual(
          scale * (number!.includes('.') ? 0.051 : 0.5),
        );
        if (name === 'GB') expect(number!.includes('.')).toBe(Number(number) < 100);
        else expect(Number(number)).toBeLessThan(name === 'MB' ? 1000 : 1024);
      }),
      { seed: 1217 },
    );
  });

  it('变化用文字写，不到 1 MB 算没变', () => {
    expect(formatChange(8 * GB, 2.1 * GB)).toBe('多 5.9 GB');
    expect(formatChange(80 * MB, 200 * MB)).toBe('少 120 MB');
    expect(formatChange(80 * MB, 80 * MB + MB - 1)).toBe('没变');
  });
});

describe('设备的情况', () => {
  const old = new Date(now.getTime() - 61 * 60_000).toISOString();
  it('按有没有结果、在线、正在算、失败分开', () => {
    expect(storageMode(atlas(now))).toBe('ready');
    expect(storageMode(atlas(now, { measuring: true }))).toBe('measuring');
    expect(storageMode(atlas(now, { error: 'timeout' }))).toBe('failed');
    expect(storageMode(atlas(now, { online: false, error: 'timeout' }))).toBe('offline');
    expect(storageMode(atlas(now, { result: null }))).toBe('first');
    expect(storageMode(atlas(now, { result: null, error: 'unavailable' }))).toBe('firstFailed');
    expect(storageMode(atlas(now, { result: null, online: false }))).toBe('never');
  });

  it('在线、没在算、结果超过 1 小时或还没有结果，才自动算', () => {
    const stale = { ...atlas(now).result!, at: old };
    expect(needsMeasure(atlas(now), now)).toBe(false);
    expect(needsMeasure(atlas(now, { result: stale }), now)).toBe(true);
    expect(needsMeasure(atlas(now, { result: null }), now)).toBe(true);
    expect(needsMeasure(atlas(now, { result: stale, measuring: true }), now)).toBe(false);
    expect(needsMeasure(atlas(now, { result: stale, online: false }), now)).toBe(false);
  });

  it('设备名旁边写占多少', () => {
    expect(tabSize(atlas(now))).toBe('11.8 GB');
    expect(tabSize(node(now, { online: false }))).toBe('122 MB · 离线');
    expect(tabSize(worktreesLost(now))).toBe('至少 9.4 GB');
    expect(tabSize(atlas(now, { result: null, measuring: true }))).toBe('正在计算');
    expect(tabSize(atlas(now, { result: null, online: false }))).toBe('离线');
  });

  it('结果的时间', () => {
    expect(resultWhen(now.toISOString(), now)).toBe('刚刚');
    expect(resultWhen(new Date(2026, 11, 16, 21, 10).toISOString(), now)).toBe('今天 21:10');
    expect(resultWhen(new Date(2026, 11, 15, 22, 10).toISOString(), now)).toBe('昨天 22:10');
  });
});

describe('分类和各项', () => {
  const rows = categoryRows(atlas(now), '2026-12-16');
  const row = (key: string) => rows.find((each) => each.key === key)!;

  it('顺序固定，各类之和等于合计，各项之和等于那一类', () => {
    expect(rows.map((each) => each.name)).toEqual(['备份', 'worktree', '会话', '程序', '文件', '其他数据']);
    const total = rows.reduce((sum, each) => sum + each.bytes, 0);
    expect(total).toBe(atlas(now).result!.totalBytes);
    for (const each of rows) expect(each.items.reduce((sum, item) => sum + (item.bytes ?? 0), 0)).toBe(each.bytes);
  });

  it('任何一组项目，页面上的各项都不漏也不重', () => {
    const items = atlasItems();
    fc.assert(
      fc.property(
        fc.array(fc.record({ index: fc.nat(items.length - 1), bytes: fc.nat(50 * MB), lost: fc.boolean() })),
        (picks) => {
          const picked = picks.map(
            ({ index, bytes, lost }, i): StorageItem => ({
              ...items[index]!,
              parts: undefined,
              path: `/Users/me/.vibench/${i}`,
              bytes,
              error: lost ? 'timeout' : undefined,
            }),
          );
          const result = storageResult(picked);
          const shown = categoryRows({ ...atlas(now), result }, '2026-12-16');
          expect(shown.reduce((sum, each) => sum + each.bytes, 0)).toBe(result.totalBytes);
          for (const each of shown)
            expect(each.items.reduce((sum, item) => sum + (item.bytes ?? 0), 0)).toBe(each.bytes);
        },
      ),
      { seed: 1217 },
    );
  });

  it('升级备份和原始事件的保留期限取自结果，手工备份不自动清理', () => {
    const [upgrade, hand] = row('backup').items;
    expect(upgrade).toMatchObject({
      name: '升级时留的数据库副本',
      detail: '只留最近 5 份，升级时自动清理 · ~/.vibench/backups',
    });
    expect(hand!.detail).toBe('不会自动清理 · ~/.vibench/backups');
    expect(row('session').items[0]!.detail).toBe('原始事件 777 MB，会话结束 7 天后清理；整理后的时间线 170 MB，7 天没再用过的会话，只留每一步的摘要');
    expect(row('program').items[0]).toMatchObject({ name: '安装的版本，3 个' });
    expect(row('program').items[0]!.each[0]).toMatchObject({ name: '0.33.7-local.202612161457，正在用' });
  });

  it('设备库的文件合在一项里，说明不同版本的清理规则，不推断这台设备是否已升级', () => {
    const policy =
      '新版 Dispatcher 每次成功打开会话库后，只留最近一份迁移备份。未升级的设备保留全部迁移备份。手工改名的文件和损坏的库文件不会自动清理。';
    expect(row('backup').items[2]).toMatchObject({
      name: '设备会话库的备份和旧文件',
      detail: `${policy} · ~/.vibench/dispatcher/dsp_atlas`,
    });
    const result = storageResult([{ category: 'backup', kind: 'deviceBackup', count: 1, bytes: MB }]);
    const device = node(now, { online: false, result });
    expect(categoryRows(device, '2026-12-16')[0]!.items[0]!.detail).toBe(policy);
  });

  it('搬到别的磁盘、只剩链接的备份不列出来', () => {
    expect(row('backup').items[1]!.each).toHaveLength(7);
  });

  it('worktree 从大到小：Issue 的写编号和标题，Coordinator 的写 worktree 的名字和谁建的', () => {
    expect(row('worktree').items.map(({ name }) => name)).toEqual([
      '#115 用户为 issue 上传文件',
      '#47 系统性改善执行 issue 的返回速度',
      'fts5-tokenizer',
      '#120 reporter 提供回复选项',
    ]);
    expect(row('worktree').items[1]).toMatchObject({ detail: 'vibench · 已结束', owner: { id: 'i47' } });
    expect(row('worktree').items[2]).toMatchObject({
      detail: 'vibench · Coordinator「Coordinator 机制优化」的 coder 建的',
      owner: { kind: 'coordinator', id: 'c-search' },
    });
  });

  it('Coordinator 自己建的不写 Worker；没有标题、已经结束的照样看得出；记录里没有的写明没有对应', () => {
    const made = (worktree: { name: string; worker: string | null }, title: string, ended: boolean): StorageItem => ({
      category: 'worktree',
      kind: 'worktree',
      count: 1,
      bytes: MB,
      path: '/Users/me/.vibench/worktrees/vibench/a',
      parts: [
        {
          path: '/Users/me/.vibench/worktrees/vibench/a',
          bytes: MB,
          owner: { kind: 'coordinator', id: 'c1', number: null, title, projectId: 'p1', projectName: 'vibench', ended, worktree },
        },
      ],
    });
    const shown = (item: StorageItem) =>
      categoryRows({ ...atlas(now), result: storageResult([item]) }, '2026-12-16')[0]!.items[0]!;
    expect(shown(made({ name: 'announce', worker: null }, '公告板', true))).toMatchObject({
      name: 'announce',
      detail: 'vibench · Coordinator「公告板」建的 · 已结束',
    });
    expect(shown(made({ name: 'announce', worker: 'coder' }, '', false)).detail).toBe(
      'vibench · Coordinator「没有标题」的 coder 建的',
    );
    expect(shown({ ...made({ name: 'a', worker: null }, '', false), parts: undefined }).detail).toBe(
      '没有对应的 Issue 或 Coordinator',
    );
  });

  it('其他数据写明数据库文件多大、多少算在别处；小目录收成一项，能看到名字', () => {
    const other = row('other').items;
    expect(other[0]!.detail).toBe('数据库文件共 444 MB，其中会话 285 MB 和文件 136 MB 已经算在「会话」和「文件」里');
    expect(other.at(-1)).toMatchObject({ name: '配置和其余的小目录' });
    expect(other.at(-1)!.each.map(({ name }) => name)).toContain('relay');
  });

  it('以后新加的大目录单独写出名字，根目录外的写出路径', () => {
    const extra: StorageItem[] = [
      { category: 'other', kind: 'other', count: 1, bytes: 40 * MB, path: '/Users/me/.vibench/cache' },
      { category: 'worktree', kind: 'worktree', count: 1, bytes: MB, path: '/Volumes/work/trees/a/1' },
    ];
    const shown = categoryRows({ ...atlas(now), result: storageResult(extra) }, '2026-12-16');
    expect(shown.map(({ key, items }) => [key, items[0]!.name])).toEqual([
      ['worktree', '/Volumes/work/trees/a/1'],
      ['other', '~/.vibench/cache'],
    ]);
  });
});

describe('没有算出来', () => {
  it('整类都没有：写原因和上次的大小', () => {
    const device = worktreesLost(now);
    const row = categoryRows(device, '2026-12-16').find((each) => each.key === 'worktree')!;
    expect(row).toMatchObject({ lost: 'all', previous: '昨天算出来是 2.1 GB' });
    expect(row.items[0]).toMatchObject({ bytes: null, problem: '读取 ~/.vibench/worktrees 超过 60 秒，停下了' });
    expect(lostNote(categoryRows(device, '2026-12-16'))).toBe('worktree 没有算出来，没有加进来。');
  });

  it('一类里只有一项没有：算出来的照常加，写明少了几项', () => {
    const items = atlasItems().map((item) =>
      item.path?.endsWith('/120') ? { ...item, bytes: 0, error: 'denied' as const, previousBytes: 45531136 } : item,
    );
    const rows = categoryRows({ ...atlas(now), result: storageResult(items) }, '2026-12-16');
    const row = rows.find((each) => each.key === 'worktree')!;
    expect(row.lost).toBe('some');
    expect(row.items.at(-1)).toMatchObject({
      name: '#120 reporter 提供回复选项',
      bytes: null,
      problem: '没有权限读取 ~/.vibench/worktrees/vibench/120。上次是 43 MB',
    });
    expect(lostNote(rows)).toBe('worktree 有 1 项没有算出来，没有加进来。');
  });

  it('会话的两份都写步骤只留摘要的天数，关掉时写不会自动清理', () => {
    const details = (detailKeepDays: number) => {
      const items = atlasItems().map((item) => (item.detailKeepDays === undefined ? item : { ...item, detailKeepDays }));
      const rows = categoryRows({ ...atlas(now), result: { ...atlas(now).result!, items } }, '2026-12-16');
      return rows.find((each) => each.key === 'session')!.items.map((each) => each.detail);
    };
    expect(details(14).slice(0, 2)).toEqual([
      '原始事件 777 MB，会话结束 7 天后清理；整理后的时间线 170 MB，14 天没再用过的会话，只留每一步的摘要',
      '网页显示用。14 天没再用过的会话，只留每一步的摘要',
    ]);
    expect(details(0).slice(0, 2)).toEqual([
      '原始事件 777 MB，会话结束 7 天后清理；整理后的时间线 170 MB',
      '网页显示用，不会自动清理',
    ]);
  });

  it('设备会话库只是读不出内容：文件的大小算进来了，不说少了', () => {
    const items = atlasItems().map((item) =>
      item.kind === 'deviceStore' ? { ...item, error: 'unavailable' as const } : item,
    );
    const rows = categoryRows({ ...atlas(now), result: storageResult(items, { store: null }) }, '2026-12-16');
    expect(rows.every((each) => each.lost === 'none')).toBe(true);
    expect(lostNote(rows)).toBeNull();
    expect(rows.find((each) => each.key === 'session')!.items[0]!.problem).toBe('只有文件的大小，没能读出里面的内容');
  });
});

describe('Agent 自己的会话记录和占用最多的', () => {
  it('按 Claude、Codex、Antigravity 排，写找不到记录的会话', () => {
    expect(agentRows(atlas(now).result!)).toEqual([
      { name: 'Claude Code', detail: '221 个会话 · ~/.claude', bytes: 862712084 },
      { name: 'Codex', detail: '81 个会话，其中 5 个找不到记录，没有算进来 · ~/.codex', bytes: 198915203 },
      { name: 'Antigravity', detail: '2 个会话 · ~/.gemini/antigravity-cli', bytes: 8749056 },
    ]);
    const result = atlas(now).result!;
    const pi = { ...result.agents[0]!, agent: 'pi' as const, count: 3, missing: 0, bytes: 5 };
    expect(agentRows({ ...result, agents: [pi, ...result.agents] }).at(-1)).toEqual({
      name: 'Pi',
      detail: '3 个会话 · ~/.pi/agent',
      bytes: 5,
    });
  });

  it('写会话和文件各多少、哪个 Project、是否已经结束', () => {
    expect(ownerDetail(atlas(now).result!.largest[2]!)).toBe('会话 63 MB，文件 15 MB · recipe-box · 已结束');
  });
});

describe('最近 7 天', () => {
  const totals = (mb: number): StorageTotals => ({
    backup: mb * MB,
    worktree: 0,
    session: MB,
    program: 0,
    file: 0,
    other: 0,
  });
  const day = (date: string, mb: number | null) => ({
    date,
    at: `${date}T12:00:00.000Z`,
    categories: mb === null ? null : totals(mb),
  });

  it('总是 7 个位置，今天在最后；缺的那天留空，开始记之前的也空着', () => {
    const days = lastDays('2026-12-16', [day('2026-12-12', 1), day('2026-12-14', 2), day('2026-12-15', null)]);
    expect(days.map(({ label, kind }) => `${label} ${kind}`)).toEqual([
      '12-10 before',
      '12-11 before',
      '12-12 day',
      '12-13 gap',
      '12-14 day',
      '12-15 part',
      '今天 gap',
    ]);
  });

  it('跨月、跨年也按日历往前排', () => {
    expect(lastDays('2027-01-02', [day('2026-12-27', 1)]).map(({ date }) => date)).toEqual([
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('整段比第一天；点某一天比前一个有记录的日子，跳过缺的', () => {
    const days = lastDays('2026-12-16', [
      day('2026-12-12', 100),
      day('2026-12-14', 2000),
      day('2026-12-15', null),
      day('2026-12-16', 2100),
    ]);
    const whole = compareDays(days, null)!;
    expect([whole.shown.label, whole.base?.label, whole.totalChange]).toEqual(['今天', '12-12', '多 2.0 GB']);
    expect(whole.rows).toEqual([
      { key: 'backup', name: '备份', bytes: 2100 * MB, change: '多 2.0 GB', tone: 'most' },
      { key: 'session', name: '会话', bytes: MB, change: '没变', tone: 'quiet' },
    ]);
    const picked = compareDays(days, '2026-12-16')!;
    expect([picked.base?.label, picked.totalChange]).toEqual(['12-14', '多 100 MB']);
    expect(compareDays(days, '2026-12-12')!.base).toBeNull();
    expect(compareDays(days, '2026-12-15')).toBeNull();
  });

  it('只有一天：没有可比的，说明明天起能看出变化', () => {
    const days = lastDays('2026-12-16', [day('2026-12-16', 5)]);
    expect(compareDays(days, null)).toMatchObject({ base: null, totalChange: null });
    expect(historyNote(days)).toBe('目前只有今天的记录，每天记一次。从明天起，下面会写每一类多了多少。');
  });

  it('今天的结果不完整：表写最近一个完整的日子', () => {
    const days = lastDays('2026-12-16', [day('2026-12-14', 1), day('2026-12-15', 2), day('2026-12-16', null)]);
    expect(compareDays(days, null)!.shown.label).toBe('12-15');
    expect(dayMessage(days.at(-1)!)).toBe('今天的结果不完整，没有画进来。重新算出完整的结果以后会补上。');
    expect(dayMessage(days[5]!)).toBeNull();
    expect(historyNote(days)).toBe('从 12-14 开始有记录，每天记一次。');
  });

  it('一条记录都没有', () => {
    const days = lastDays('2026-12-16', []);
    expect(compareDays(days, null)).toBeNull();
    expect(days.every(({ kind }) => kind === 'before')).toBe(true);
  });

  it('刻度放得下最高的柱子，又不留大半空白', () => {
    fc.assert(
      fc.property(fc.integer({ min: MB, max: 900 * GB }), (max) => {
        const { ceil, labels } = chartScale(max);
        expect(ceil).toBeGreaterThanOrEqual(max);
        expect(ceil).toBeLessThanOrEqual(Math.max(3 * MB, max * 2.6));
        expect(labels).toHaveLength(4);
        for (const label of labels.slice(1)) expect(label).toMatch(/^\d+(\.5)? (MB|GB)$/);
      }),
      { seed: 1217 },
    );
    expect(chartScale(11.5 * GB).labels).toEqual(['0', '4 GB', '8 GB', '12 GB']);
  });
});
