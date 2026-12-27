import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { devicesNamed as namedInTerminal, programsFor as programsInTerminal } from '../../../packages/home/src/update.ts';
import type { UpdateStatus } from '../src/lib/api/types.ts';
import {
  askKey,
  type Block,
  dayTime,
  devicesNamed,
  firstSentence,
  noteLines,
  notePieces,
  type Piece,
  programsFor,
  type UpdateButton,
  type UpdateInput,
  type UpdateMarks,
  type UpdateView,
  updateView,
  type WatchView,
} from '../src/lib/update-view.ts';
import {
  afterEight,
  afterThree,
  FAILURES,
  failedRun,
  forLinux,
  got,
  LOG,
  newer,
  NOW,
  ready,
  RECOVER,
  release,
  run,
  status,
  unfinished,
} from './support/update-status.ts';

// What every place of the page says at each step of an update (kb/plans/2026-12-23-in-app-update/pages.md): the
// tables of that plan, word for word.

const NO_MARKS: UpdateMarks = { asked: null, dismissed: [], seen: null, shut: null };
const LATER: UpdateMarks = { ...NO_MARKS, asked: askKey(ready), seen: '1.4.0' };

const at = (held: UpdateStatus | undefined, changes: Partial<UpdateInput> = {}) =>
  updateView({
    status: held,
    watch: undefined,
    unsaved: undefined,
    marks: NO_MARKS,
    home: false,
    now: NOW,
    ...changes,
  });

const words = (pieces: Piece[]) =>
  pieces.map((piece) => (typeof piece === 'string' ? piece : Object.values(piece)[0])).join('');
const labels = (buttons: UpdateButton[]) => buttons.map(({ label }) => label);

function said(block: Block): string {
  switch (block.is) {
    case 'text':
      return words(block.text);
    case 'facts':
      return block.facts.map(({ text, small }) => text + (small ? `（${small}）` : '')).join('\n');
    case 'notes':
      return block.notes.map((note) => `· ${note}`).join('\n');
    case 'versions':
      return block.versions.map(({ version, notes }) => [version, ...notes.map((note) => `· ${note}`)].join('\n')).join('\n');
    case 'fold':
      return `▸ ${block.title}`;
    case 'command':
      return `${block.title ? `${block.title} ` : ''}$ ${block.text}`;
    case 'progress':
      return `[${block.percent ?? '…'}]${block.text ? ` ${block.text}` : ''}`;
    case 'newer':
      return `${block.title}｜${words(block.text)}｜${block.button?.label ?? ''}`;
  }
}
const lines = (view: UpdateView) => view.panel?.blocks.map(said);

/** The strip in one line each: title, desktop, phone, buttons. */
const strip = ({ strip: held }: UpdateView) =>
  held && [held.title, words(held.detail), held.phone, labels(held.buttons).join(' ')];

const downloading = status({ latest: release, run: run({ kind: 'download', step: 'downloading', download: got(12) }) });
const checkingPackage = status({ latest: release, run: run({ kind: 'download' }) });
const waiting = status({ latest: release, ready });
const checks = status({ latest: release, ready, run: run() });
const restarting = { is: 'restarting', kind: 'upgrade', from: '1.3.1', to: '1.4.0', seconds: 12 } as const;

describe('有新版', () => {
  const found = status({ latest: release });

  it('画卡片的首页只有卡片，别处是小点', () => {
    const home = at(found, { home: true });
    expect(home.card).toEqual({
      title: 'Vibench 1.4.0 可以更新',
      detail: '现在是 1.3.1。下载时照常使用，下载好再问你要不要重启。',
      notes: ['手机上的列表打开更快', '写意见时可以贴图片', '可以随时打断 Coordinator，新消息马上送到'],
      buttons: [
        { label: '以后再说', act: { do: 'dismiss' }, look: 'quiet' },
        { label: '下载更新', act: { do: 'download', version: '1.4.0' }, look: 'go' },
      ],
    });
    expect(home.dot).toBeUndefined();
    expect(at(found)).toMatchObject({ dot: '有新版本 1.4.0，在首页更新' });
    expect(at(found).card).toBeUndefined();
  });

  it('看过菜单就没有小点；「以后再说」以后卡片也没有，更新的版本都会再出', () => {
    expect(at(found, { marks: { ...NO_MARKS, seen: '1.4.0' } }).dot).toBeUndefined();
    const dismissed = { ...NO_MARKS, dismissed: ['1.4.0'], seen: '1.4.0' };
    const home = at(found, { home: true, marks: dismissed });
    expect([home.card, home.dot]).toEqual([undefined, undefined]);
    expect(home.row).toEqual({ text: '可以更新到 1.4.0', small: '现在 1.3.1', off: false });
    const again = status({ latest: newer });
    expect(at(again, { home: true, marks: dismissed }).card?.title).toBe('Vibench 1.4.1 可以更新');
    expect(at(again, { marks: dismissed }).dot).toBe('有新版本 1.4.1，在首页更新');
  });

  it('面板是全部说明、手机那句和终端命令', () => {
    const view = at(found);
    expect(view.panel?.title).toBe('Vibench 1.4.0 可以更新');
    expect(lines(view)).toEqual([
      '现在是 1.3.1。下载时照常使用，下载好再问你要不要重启。',
      '· 手机上的列表打开更快\n· 写意见时可以贴图片\n· 可以随时打断 Coordinator，新消息马上送到\n· 修好了 iPhone 锁屏回来后偶尔连不上',
      '手机上的网页会一起换成新版，不用另外操作。',
      '▸ 也可以在终端更新',
    ]);
    expect(labels(view.panel!.buttons)).toEqual(['下载更新']);
    expect(view.panel!.aside?.label).toBe('检查更新');
    const same = at(status({ latest: { ...release, affectsPhone: false } }));
    expect(lines(same)).not.toContain('手机上的网页会一起换成新版，不用另外操作。');
  });

  it('点下载时版本变了，先看新的说明', () => {
    expect(lines(at(status({ latest: newer }), { asked: { changed: true } }))![0]).toBe(
      '刚刚又出了 1.4.1，看过说明再下载。',
    );
  });

  it.each([
    ['needs_earlier_version', '1.4.0 不能从 1.1.0 直接更新，要先更新到 1.2.0。', '~/.vibench/bin/vibench upgrade'],
    ['macos_too_old', '1.4.0 需要 macOS 15。', null],
  ] as const)('不能从网页更新（%s）：写原因，没有「下载更新」', (code, message, command) => {
    const view = at(status({ latest: release, blocked: { code, message, command } }), { home: true });
    expect(view.card).toMatchObject({ detail: message, ...(command && { command }) });
    expect(view.card && 'command' in view.card).toBe(command !== null);
    expect(labels(view.card!.buttons)).toEqual(['以后再说']);
    expect(view.panel!.buttons).toEqual([]);
    expect(lines(view)!.includes(`$ ~/.vibench/bin/vibench upgrade`)).toBe(command !== null);
    expect(lines(view)).not.toContain('▸ 也可以在终端更新');
  });
});

/** What opens under a fold, by its title. */
const folded = (view: UpdateView, title: string) => {
  const fold = view.panel?.blocks.find((block) => block.is === 'fold' && block.title === title);
  return fold?.is === 'fold' ? fold.blocks.map(said) : undefined;
};

describe('一次更新好几版', () => {
  const three = [
    '1.4.0\n· 手机上的列表打开更快\n· 写意见时可以贴图片\n· 可以随时打断 Coordinator，新消息马上送到\n· 修好了 iPhone 锁屏回来后偶尔连不上',
    '1.3.3\n· 首页的列表可以按项目分组\n· 修好了 `vibench status` 在没有设备时报错',
    '1.3.2\n· 附件可以一次选多个\n· 会话停下后，提示写明是谁停的',
  ].join('\n');

  it('面板按版本分段，新的在前', () => {
    expect(lines(at(status({ latest: afterThree })))![1]).toBe(three);
  });

  it('卡片还是三行：最近的几版各占一行，写着版本', () => {
    const card = (skipped: typeof afterThree.skipped) =>
      at(status({ latest: { ...afterThree, skipped } }), { home: true }).card!;
    expect(card(afterThree.skipped)).toMatchObject({
      notes: ['**1.4.0** 手机上的列表打开更快', '**1.3.3** 首页的列表可以按项目分组', '**1.3.2** 附件可以一次选多个'],
      all: '看全部 3 版的说明',
    });
    expect(card(afterThree.skipped.slice(0, 1))).toMatchObject({
      notes: ['**1.4.0** 手机上的列表打开更快', '写意见时可以贴图片', '**1.3.3** 首页的列表可以按项目分组'],
      all: '看全部 2 版的说明',
    });
    expect(card(afterEight.skipped)).toMatchObject({ notes: { length: 3 }, all: '看全部 8 版的说明' });
    expect(card([]).all).toBeUndefined();
  });

  it('超过 5 版：先显示 5 版，其余的收起，可以展开', () => {
    const view = at(status({ latest: afterEight }));
    const versions = (block: string) => block.split('\n').filter((line) => /^\d/.test(line));
    expect(versions(lines(view)![1]!)).toEqual(['1.4.0', '1.3.8', '1.3.7', '1.3.6', '1.3.5']);
    expect(lines(view)![2]).toBe('▸ 更早的 3 版');
    expect(folded(view, '更早的 3 版')?.flatMap(versions)).toEqual(['1.3.4', '1.3.3', '1.3.2']);
    const five = at(status({ latest: { ...afterEight, skipped: afterEight.skipped.slice(0, 4) } }));
    expect(lines(five)!.some((line) => line.includes('更早的'))).toBe(false);
  });

  it('下载中、问要不要重启、更新完以后，都看得到这几版的', () => {
    const { skipped } = afterThree;
    const title = '1.4.0 和中间的 2 版更新了什么';
    const midway = run({ kind: 'download', step: 'downloading', download: got(12), skipped });
    expect(folded(at(status({ latest: afterThree, run: midway })), title)).toEqual([three]);
    expect(folded(at(status({ latest: afterThree, ready: { ...ready, skipped } })), title)).toEqual([three]);
    const done = at(
      status({ current: '1.4.0', run: run({ state: 'succeeded', step: 'confirming', finishedAt: NOW - 4000, skipped }) }),
    );
    expect(lines(done)).toEqual([three]);
    expect(done.strip?.phone).toBe('看这几版更新了什么');
  });
});

describe('有其他平台的设备，程序还没齐', () => {
  const held = status({ waiting: forLinux });

  it('不提示新版；点「检查更新」看得到在等什么', () => {
    const view = at(held, { home: true });
    expect([view.card, view.dot, view.strip, view.chip]).toEqual([undefined, undefined, undefined, undefined]);
    expect(view.row).toEqual({ text: 'Vibench 1.3.1', small: '检查更新', off: false });
    const checked = at(held, { asked: { checked: true } });
    expect([checked.panel?.title, ...lines(checked)!]).toEqual([
      'Vibench 1.3.1',
      '1.4.0 已发布，正在等 Linux 设备的程序，好了会提示你。',
      '现在就更新的话，「树莓派」可能连不上，要等程序好了才能重新连上。',
      '▸ 不想等，可以在终端更新',
      '上次检查：刚刚。每小时自动查一次。',
    ]);
    expect(folded(checked, '不想等，可以在终端更新')).toEqual(['$ ~/.vibench/bin/vibench upgrade']);
    expect(labels(checked.panel!.buttons)).toEqual(['检查更新']);
  });

  it('关掉了每天的检查：不说会提示；这次没查到：说没查到', () => {
    const off = status({ waiting: forLinux, daily: false });
    expect(lines(at(off))![0]).toBe('1.4.0 已发布，正在等 Linux 设备的程序。过一会儿再来检查。');
    expect(lines(at(off))!.at(-1)).toBe('上次检查：今天 09:12。');
    const failed = at(status({ waiting: forLinux, error: 'offline' }), { asked: { checked: true } });
    expect(lines(failed)![0]).toContain('没查到');
  });

  it('等满一天照常提示：卡片和两个面板都写着哪台可能连不上', () => {
    const late = status({ latest: release, waiting: forLinux });
    const warning = '更新后「树莓派」可能连不上，要等程序好了或下一版才能重新连上。';
    expect(at(late, { home: true }).card).toMatchObject({
      title: 'Vibench 1.4.0 可以更新',
      detail: `现在是 1.3.1，还没有 Linux 设备的程序。${warning}`,
    });
    const fact = `${warning}（1.4.0 还没有 Linux 设备的程序。）`;
    expect(lines(at(late))).toContain(fact);
    const downloaded = status({ latest: release, ready, waiting: forLinux });
    expect(lines(at(downloaded))![0]).toContain(fact);
    const other = status({ latest: newer, ready, waiting: { ...forLinux, version: '1.4.1' } });
    expect(lines(at(other))![0]).not.toContain('树莓派');
  });

  it('等的是什么、哪几台，和终端写的一样', () => {
    for (const platforms of [['linux-x64'], ['darwin-x64'], ['darwin-x64', 'linux-arm64', 'linux-x64']])
      expect(programsFor(platforms)).toBe(programsInTerminal(platforms));
    for (const names of [['甲'], ['甲', '乙'], ['甲', '乙', '丙', '丁']]) expect(devicesNamed(names)).toBe(namedInTerminal(names));
  });
});

describe('下载和检查', () => {
  it('首页是卡片，别处是带字的提示，都写进度', () => {
    const home = at(downloading, { home: true });
    expect(home.card).toEqual({
      title: '正在下载 1.4.0 · 12 / 62 MB',
      detail: '照常使用，下载好再问你要不要重启。',
      progress: 19,
      buttons: [{ label: '取消', act: { do: 'cancel' } }],
    });
    expect(home.chip).toBeUndefined();
    expect(at(downloading).chip).toEqual({
      text: '正在下载 1.4.0 · 19%',
      short: '下载 19%',
      shortest: '19%',
      tip: '正在下载 1.4.0，照常使用',
      busy: true,
    });
    expect(at(downloading).row).toEqual({ text: '正在下载 1.4.0', small: '19%', off: false });
    expect(lines(at(downloading))).toEqual([
      '[19] 12 / 62 MB',
      '可以关掉这里照常使用，关掉网页也会接着下。下载好再问你要不要重启。',
      '▸ 1.4.0 更新了什么',
    ]);
    expect(labels(at(downloading).panel!.buttons)).toEqual(['取消下载']);
  });

  it('检查安装包', () => {
    expect(at(checkingPackage, { home: true }).card).toEqual({
      title: '正在检查安装包',
      detail: '核对它完整、是我们签名的，再用数据的副本试一遍。照常使用。',
      progress: null,
      buttons: [{ label: '取消', act: { do: 'cancel' } }],
    });
    expect(at(checkingPackage).chip).toMatchObject({ text: '正在检查 1.4.0', short: '检查中' });
    expect(at(checkingPackage).row).toEqual({ text: '正在检查 1.4.0', off: false });
    expect(lines(at(checkingPackage))![1]).toBe(
      '核对它完整、是我们签名的，再用数据的副本试一遍。你的数据不会动，可以照常使用。',
    );
  });

  it('还不知道总大小时不写数字', () => {
    const early = status({ latest: release, run: run({ kind: 'download', step: 'downloading' }) });
    expect(at(early, { home: true }).card).toMatchObject({ title: '正在下载 1.4.0', progress: null });
    expect(at(early).chip).toMatchObject({ text: '正在下载 1.4.0', short: '下载中' });
    expect(at(early).row).toEqual({ text: '正在下载 1.4.0', off: false });
  });

  it('收起过卡片的设备，下载时首页也有卡片', () => {
    const marks = { ...NO_MARKS, dismissed: ['1.4.0'], seen: '1.4.0' };
    expect(at(downloading, { home: true, marks }).card?.title).toContain('正在下载 1.4.0');
  });

  it('终端开始的不能在这里取消', () => {
    const busy = { code: 'busy', message: '正在更新到 1.4.0，等它结束再试。', command: '~/.vibench/bin/vibench upgrade' } as const;
    // The Server puts these before busy: they do not say that it can be cancelled.
    const own = { code: 'own_build', message: '这是自己编译的版本，不能从网页更新。', command: null } as const;
    for (const blocked of [busy, own]) {
      const view = at({ ...downloading, blocked }, { home: true });
      expect(view.card).toMatchObject({ detail: '在终端开始的，照常使用。', buttons: [] });
      expect(view.panel?.buttons).toEqual([]);
      expect(at({ ...checks, blocked }).strip?.buttons).toEqual([]);
    }
  });
});

describe('问要不要重启', () => {
  const asks = (impact: Partial<UpdateStatus['impact']>, changes: Partial<UpdateInput> = {}) =>
    strip(at({ ...waiting, impact: { ...waiting.impact, ...impact } }, changes));
  const title = '1.4.0 已下载好，现在重启更新吗？';
  const buttons = '以后再说 重启更新';

  it('写的是当时的数字', () => {
    expect(asks({})).toEqual([
      title,
      '会打断 2 条在工作的会话，更新后自动接着做；会话留在后台运行的命令会停掉。约半分钟连不上网页。在等你的 3 条会话不受影响。',
      '会打断 2 条在工作的会话',
      buttons,
    ]);
    expect(asks({ resumes: false })).toEqual([
      title,
      '会打断 2 条在工作的会话，更新后要到会话里发一条消息才会继续；会话留在后台运行的命令会停掉。约半分钟连不上网页。',
      '会打断 2 条在工作的会话',
      buttons,
    ]);
    expect(asks({ working: 0 })).toEqual([
      title,
      '现在没有会话在工作。重启通常不到半分钟，期间网页连不上。',
      '现在没有会话在工作',
      buttons,
    ]);
  });

  it('有没保存的提示词先说它', () => {
    expect(asks({}, { unsaved: 'prompt' })).toEqual([
      title,
      '这个网页上有没保存的提示词，先保存再重启。会打断 2 条在工作的会话，更新后自动接着做。',
      '这个网页上有没保存的提示词',
      buttons,
    ]);
    expect(asks({ working: 0 }, { unsaved: 'edit' })![1]).toBe('这个网页上有没保存的修改，先保存再重启。');
  });

  it('答过「以后再说」就不问，同一版重新下载过要再问', () => {
    expect(at(waiting, { marks: LATER }).strip).toBeUndefined();
    const again = { ...waiting, ready: { ...ready, downloadedAt: NOW } };
    expect(at(again, { marks: LATER }).strip?.title).toBe(title);
  });

  it('面板', () => {
    const view = at(waiting, { unsaved: 'prompt' });
    expect(view.panel?.title).toBe(title);
    expect(lines(view)).toEqual([
      [
        '这个网页上有没保存的提示词，先保存再重启。（更新后这个网页要刷新，没保存的会丢。）',
        '会重启 Vibench，通常不到半分钟，期间网页连不上。',
        '有 2 条会话在工作，会被打断，更新后自动接着做。（会话留在后台运行的命令会停掉。）',
        '在等你的 3 条会话不受影响。',
      ].join('\n'),
      '▸ 1.4.0 更新了什么',
    ]);
    const idle = at({ ...waiting, impact: { working: 0, waiting: 0, resumes: true } });
    expect(lines(idle)![0]).toBe('会重启 Vibench，通常不到半分钟，期间网页连不上。');
  });
});

describe('等重启', () => {
  it('每个页面都有带字的提示，首页也有', () => {
    for (const home of [true, false]) {
      const view = at(waiting, { home, marks: LATER });
      expect(view.chip).toEqual({
        text: '1.4.0 已下载，等重启',
        short: '1.4.0 等重启',
        shortest: '等重启',
        tip: '1.4.0 已下载好，重启后换上',
        busy: false,
      });
      expect(view.dot).toBeUndefined();
      expect(view.row).toEqual({ text: '重启并更新到 1.4.0', small: '已下载', off: false });
      expect(view.panel?.title).toBe('1.4.0 已下载好，现在重启更新吗？');
    }
    expect(at(waiting, { home: true, marks: LATER }).card).toEqual({
      title: '重启后换上 1.4.0',
      detail: '已经下载好，什么时候重启都行。',
      buttons: [{ label: '重启更新…', act: { do: 'open' } }],
    });
  });

  it('又出了 1.4.1：提示不变，面板里可以改下', () => {
    const both = status({ latest: newer, ready });
    expect(at(both, { marks: LATER }).chip?.text).toBe('1.4.0 已下载，等重启');
    expect(lines(at(both, { marks: LATER }))).toContain(
      '又出了 1.4.1｜修好了 1.4.0 里手机上偶尔发不出图片｜改下 1.4.1',
    );
    const other = { ...both, run: run({ kind: 'download', to: '1.4.1', step: 'downloading', download: got(12) }) };
    const view = at(other, { marks: LATER });
    expect(view.chip?.text).toBe('1.4.0 已下载，等重启');
    expect(lines(view)).toContain('正在下载 1.4.1｜12 / 62 MB。下载好之前，1.4.0 一直能用。｜取消');
    // Answered or not, what is being downloaded is asked about when it is there.
    expect(at(other).strip).toBeUndefined();
  });
});

describe('重启前的检查', () => {
  it('还能取消', () => {
    expect(strip(at(checks))).toEqual([
      '正在做重启前的检查',
      '通常几秒，数据多时约半分钟。还没有重启，可以照常使用。',
      '还没有重启，照常使用',
      '取消',
    ]);
    expect(labels(at(checks).panel!.buttons)).toEqual(['取消，先不重启']);
    expect(at(checks).row).toEqual({ text: '正在更新到 1.4.0', off: true });
  });

  it('有没保存的：现在就保存', () => {
    const view = at(checks, { unsaved: 'prompt' });
    expect(strip(view)).toEqual([
      '马上要重启，请现在保存提示词',
      '正在做重启前的检查，做完就重启，之后可能保存不了。来不及就先取消。',
      '做完重启前的检查就重启',
      '取消重启',
    ]);
    expect(view.strip?.tone).toBe('hold');
    expect(view.panel?.title).toBe('马上要重启，请现在保存提示词');
    expect(labels(view.panel!.buttons)).toEqual(['取消重启', '去保存']);
    expect(at(checks, { unsaved: 'edit' }).strip?.title).toBe('马上要重启，请现在保存修改');
  });
});

describe('重启', () => {
  const during = (watch: WatchView) => at(checks, { watch });

  it('写第几秒，超过 30 秒说会自动换回', () => {
    expect(strip(during(restarting))).toEqual([
      '正在更新到 1.4.0，马上自动连上',
      '通常不到半分钟，已经 12 秒。没发出的内容都还在。',
      '通常不到半分钟，已经 12 秒',
      '',
    ]);
    expect(strip(during({ ...restarting, seconds: 45 }))).toEqual([
      '正在更新到 1.4.0，马上自动连上',
      '这次要久一些，已经 45 秒。起不来会自动换回 1.3.1。',
      '这次要久一些，已经 45 秒',
      '',
    ]);
    expect(during(restarting).panel).toBeUndefined();
    expect(during(restarting).row).toEqual({ text: '正在更新到 1.4.0', off: true });
  });

  it('正在换回', () => {
    const view = during({ ...restarting, is: 'reverting' });
    expect(strip(view)).toEqual([
      '新版本没能正常启动，正在换回 1.3.1',
      '换好后自动连上，数据和重启前一样。',
      '换好后自动连上，数据和重启前一样',
      '',
    ]);
    expect(view.strip?.tone).toBe('hold');
    expect(view.row).toEqual({ text: '正在换回 1.3.1', off: true });
  });

  it('不知道版本号；终端里换回旧版', () => {
    const unknown = { ...restarting, from: null, to: null };
    expect(at(undefined, { watch: unknown }).strip?.title).toBe('正在更新 Vibench，马上自动连上');
    const back = { ...restarting, kind: 'rollback', from: '1.4.0', to: '1.3.1' } as const;
    expect(during(back).strip?.title).toBe('正在换回 1.3.1，马上自动连上');
    expect(words(during({ ...back, seconds: 45 }).strip!.detail)).toBe('这次要久一些，已经 45 秒。');
    const done = status({ current: '1.3.1', run: run({ ...backRun, state: 'succeeded', finishedAt: NOW }) });
    expect(at(done).strip?.title).toBe('已换回 1.3.1');
  });
  const backRun = { kind: 'rollback', from: '1.4.0', to: '1.3.1', notes: null } as const;

  it('一直没连上，手机写 Mac 的名字', () => {
    const lost = { ...restarting, is: 'lost', seconds: 170 } as const;
    expect(strip(during(lost))).toEqual([
      '更新后一直没有连上',
      '请在这台 Mac 的终端运行 ~/.vibench/bin/vibench status，看停在哪一步。连上后这里自动恢复。',
      '要到 Mac 的终端看一下',
      '复制命令',
    ]);
    expect(lines(at(checks, { watch: lost, host: 'Atlas' }))).toEqual([
      '请在「Atlas」这台 Mac 的终端运行下面这条命令，看停在哪一步。数据和日志都留着。',
      '$ ~/.vibench/bin/vibench status',
      '连上后这里会自动恢复。',
    ]);
    expect(lines(during(lost))![0]).toContain('请在这台 Mac 的终端');
  });
});

describe('这个网页还要刷新一次', () => {
  const stale = { is: 'stale', kind: 'upgrade', to: '1.4.0', same: false, won: false, why: 'away' } as const;
  const unread = 'Vibench 已经是 1.4.0，这个网页还要刷新一次';
  const read = '已更新到 1.4.0，这个网页还要刷新一次';

  it.each([
    [
      '没保存的提示词，接口变了',
      stale,
      'prompt',
      [unread, '你改的提示词还没保存，现在保存不了。先复制要留的内容，再刷新。', '先复制没保存的提示词，再刷新'],
      ['先去复制', '刷新'],
    ],
    [
      '没保存的提示词，接口没变',
      { ...stale, same: true, won: true },
      'prompt',
      [read, '你改的提示词还没保存。先保存，再刷新。', '先保存提示词，再刷新'],
      ['先去保存', '刷新'],
    ],
    [
      '没发出的内容存不下',
      { ...stale, why: 'drafts' },
      undefined,
      [unread, '没发出的内容没能存下，刷新会丢。先复制要留的内容，再刷新。', '先复制没发出的内容，再刷新'],
      ['先去复制', '刷新'],
    ],
    [
      '更新时没在看',
      { ...stale, same: true, won: true },
      undefined,
      [read, '没发出的内容会先存好，刷新后还在。', '没发出的内容会先存好，刷新后还在'],
      ['刷新'],
    ],
    // The way back failed: the new version runs, and nothing succeeded.
    ['换不回去', { ...stale, same: true }, undefined, [unread], ['刷新']],
  ] as const)('%s', (_, watch, unsaved, told, buttons) => {
    const view = at(undefined, { watch, unsaved });
    expect(strip(view)!.slice(0, told.length)).toEqual(told);
    expect(strip(view)![3]).toBe('刷新');
    // Green only when it is known that it succeeded.
    expect(view.strip?.tone).toBe(watch.won ? 'good' : 'info');
    // The longer title does not fit a phone.
    expect(view.strip?.phoneTitle).toBe(watch.won ? undefined : 'Vibench 已经是 1.4.0，还要刷新一次');
    expect(view.panel?.title).toBe('这个网页还要刷新一次');
    expect(labels(view.panel!.buttons)).toEqual(buttons);
  });
});

describe('结果', () => {
  const won = status({
    current: '1.4.0',
    run: run({ state: 'succeeded', step: 'confirming', finishedAt: NOW - 4000 }),
  });

  it('成功，在手机的托管网页上：网页另外自己换，这里只说没发出的内容', () => {
    expect(strip(at(won, { host: 'Atlas' }))![1]).toBe('没发出的内容都还在。');
  });

  it('成功', () => {
    const view = at(won);
    expect(strip(view)).toEqual([
      '已更新到 1.4.0',
      '网页已经换成新版，没发出的内容都还在。',
      '看这一版更新了什么',
      '更新了什么',
    ]);
    expect(view.strip).toMatchObject({ tone: 'good', shut: true, panel: true });
    expect(view.panel?.title).toBe('已更新到 1.4.0');
    expect(labels(view.panel!.buttons)).toEqual(['知道了']);
    // The menu's 检查更新 is not the notes of what was just installed.
    expect(at(won, { asked: { view: 'base' } }).panel?.title).toBe('Vibench 1.4.0');
  });

  it('收起后、过了一天就没有；自己打的包没有说明可看', () => {
    expect(at(won, { marks: { ...NO_MARKS, shut: 'run-1' } }).strip).toBeUndefined();
    expect(at(won, { now: NOW + 24 * 3600 * 1000 }).strip).toBeUndefined();
    const own = status({ current: '1.4.0', run: { ...won.run!, notes: null } });
    expect(at(own).strip).toMatchObject({ buttons: [], panel: false, shut: true });
  });

  const kept = status({ latest: release, ready });
  const gone = status({ latest: release });
  const download = { kind: 'download', step: 'downloading' } as const;
  it.each([
    [
      '下载断线',
      gone,
      failedRun({ code: 'download', outcome: 'unchanged' }, download),
      '1.4.0 没有下载完',
      '网络断了，自动重试了 3 次。什么都没动，还是 1.3.1。',
      '网络断了，自动重试了 3 次',
      '再试一次',
    ],
    [
      '没通过检查',
      gone,
      failedRun({ code: 'verify', outcome: 'unchanged' }, download),
      '1.4.0 的安装包没有通过检查',
      '已经删掉。什么都没动，还是 1.3.1。',
      '已经删掉',
      '再试一次',
    ],
    [
      '下载前磁盘不够',
      gone,
      failedRun({ code: 'disk', outcome: 'unchanged', missing: 2.1e9 }, download),
      '磁盘空间不够，没有下载',
      '还差 2.1 GB。什么都没动，还是 1.3.1。',
      '还差 2.1 GB',
      '再试一次',
    ],
    [
      '重启前磁盘不够',
      kept,
      failedRun({ code: 'disk', outcome: 'unchanged', missing: 2.1e9 }),
      '磁盘空间不够，没有更新',
      '还差 2.1 GB。什么都没动，下载好的留着，腾出空间再点。',
      '还差 2.1 GB',
      '重启更新…',
    ],
    [
      '处理不了数据',
      gone,
      failedRun({ code: 'rehearse', outcome: 'unchanged' }),
      '1.4.0 处理不了现有的数据',
      '已经删掉下载好的。什么都没动，还是 1.3.1。',
      '已经删掉下载好的',
      '',
    ],
    [
      '文件坏了',
      gone,
      failedRun({ code: 'damaged', outcome: 'unchanged' }),
      '下载好的 1.4.0 不能用了',
      '文件坏了或被删了。什么都没动，请重新下载。',
      '文件坏了或被删了',
      '重新下载',
    ],
    [
      '已撤回',
      status(),
      failedRun({ code: 'withdrawn', outcome: 'unchanged' }),
      '1.4.0 已撤回，没有更新',
      '下载好的已经删掉。什么都没动，还是 1.3.1。',
      '下载好的已经删掉',
      '',
    ],
    [
      '下载时崩了',
      gone,
      failedRun({ code: 'crashed', outcome: 'unchanged' }, download),
      '1.4.0 没有下载完',
      '更新程序意外停止。什么都没动，还是 1.3.1。',
      '更新程序意外停止',
      '再试一次',
    ],
    [
      '重启前崩了，下载好的还在',
      kept,
      failedRun({ code: 'crashed', outcome: 'unchanged' }),
      '没有更新成功，现在仍是 1.3.1',
      '更新程序意外停止，还没有重启。数据没有变化。',
      '更新程序意外停止，还没有重启',
      '重启更新…',
    ],
    [
      '停不下来，下载好的不在',
      gone,
      failedRun({ code: 'stop', outcome: 'unchanged' }),
      '没有更新成功，现在仍是 1.3.1',
      '重启之前出错了。数据没有变化。',
      '重启之前出错了',
      '重新下载',
    ],
    [
      '换回过',
      gone,
      failedRun({ code: 'start_server', outcome: 'reverted' }),
      '没有更新成功，现在仍是 1.3.1',
      '1.4.0 没能正常启动，已经自动换回。数据没有变化。',
      '1.4.0 没能正常启动，已经自动换回',
      '重新下载',
    ],
    [
      '以后的版本写的原因',
      kept,
      {
        ...failedRun({ code: 'stop', outcome: 'unchanged' }),
        failure: { code: 'moon', message: '月相不对。数据没有变化。', outcome: 'unchanged' },
      },
      '没有更新成功，现在仍是 1.3.1',
      '月相不对。数据没有变化。',
      '月相不对',
      '重启更新…',
    ],
  ] as const)('没成功：%s', (_, held, failed, title, detail, phone, button) => {
    const view = at({ ...held, run: failed }, { home: true });
    expect(strip(view)).toEqual([title, detail, phone, ['详细信息', button].filter(Boolean).join(' ')]);
    expect(view.strip).toMatchObject({ tone: 'bad', shut: true });
    expect([view.card, view.chip, view.dot]).toEqual([undefined, undefined, undefined]);
    expect(view.panel?.title).toBe(title);
    expect(lines(view)![0]).toBe(detail);
    expect(lines(view)!.at(-1)).toMatch(new RegExp(`的日志 \\$ ${LOG}$`));
    expect(labels(view.panel!.buttons)).toEqual(['知道了', button].filter(Boolean));
  });

  it('下载好的还在：从结果直接去重启的面板；收起后是「等重启」', () => {
    const held = { ...kept, run: failedRun({ code: 'disk', outcome: 'unchanged', missing: 1 }) };
    expect(at(held, { asked: { view: 'base' } }).panel?.title).toBe('1.4.0 已下载好，现在重启更新吗？');
    expect(at(held, { marks: { ...LATER, shut: 'run-1' } }).chip?.text).toBe('1.4.0 已下载，等重启');
  });

  it('换回过的面板说会话和下载好的那份', () => {
    expect(lines(at({ ...gone, run: failedRun({ code: 'start_server', outcome: 'reverted' }) }))!.slice(1, 3)).toEqual([
      '被打断的会话会自动接着做。如果有会话停着不动，发一条消息它就继续。',
      '下载好的 1.4.0 已经删掉，再试要重新下载。',
    ]);
    expect(lines(at({ ...gone, run: failedRun({ code: 'download', outcome: 'unchanged' }, download) }))).toContain(
      '$ ~/.vibench/bin/vibench upgrade',
    );
  });

  it('又出了别的版本，不能「再试」没看过说明的那一版', () => {
    const failed = failedRun({ code: 'download', outcome: 'unchanged' }, download);
    expect(labels(at(status({ latest: newer, run: failed })).strip!.buttons)).toEqual(['详细信息']);
  });

  it('自己取消的、版本变了的、过了一天的，都不说', () => {
    const quiet = [
      run({ state: 'cancelled', finishedAt: NOW }),
      failedRun({ code: 'changed', outcome: 'unchanged' }, download),
      failedRun({ code: 'download', outcome: 'unchanged' }, { ...download, finishedAt: NOW - 25 * 3600 * 1000 }),
    ];
    for (const held of quiet)
      expect(at({ ...gone, run: held }, { home: true }).card?.title).toBe('Vibench 1.4.0 可以更新');
  });

  it('换不回去：不写「已更新到」，也不会过一天就消失', () => {
    const stuck = failedRun({ code: 'start_server', outcome: 'stuck' }, { finishedAt: NOW - 72 * 3600 * 1000 });
    const held = status({ current: '1.4.0', blocked: unfinished, run: stuck });
    const view = at(held, { home: true });
    expect(strip(view)).toEqual([
      '更新没有正常结束，现在运行的是 1.4.0',
      '换回 1.3.1 没有成功，现在先用 1.4.0 运行。要留下它还是再换回，请在这台 Mac 的终端里选。',
      '换回 1.3.1 没有成功，现在先用 1.4.0 运行',
      '详细信息 复制命令',
    ]);
    expect(view.strip!.buttons[1]!.act).toEqual({ do: 'copy', text: RECOVER });
    expect(lines(view)!.slice(1, 3)).toEqual([
      '请在这台 Mac 的终端运行下面这条命令。它会先说明会丢掉什么，再让你选。',
      `$ ${RECOVER}`,
    ]);
    expect(labels(view.panel!.buttons)).toEqual(['知道了']);
    const shut = at(held, { home: true, marks: { ...NO_MARKS, shut: stuck.id } });
    expect([shut.strip, shut.card, shut.chip, shut.dot]).toEqual([undefined, undefined, undefined, undefined]);
    expect(shut.row).toEqual({ text: '更新没有正常结束', small: '查看', off: false });
    expect(lines(shut)).toContain(`$ ${RECOVER}`);
    expect(JSON.stringify([view, shut])).not.toContain('已更新到');
  });

  it('两个版本都没起来，之后有人处理好了就不再说', () => {
    const down = failedRun({ code: 'start_server', outcome: 'down' });
    expect(at(status({ blocked: unfinished, run: down })).strip?.title).toBe('更新没有正常结束，现在运行的是 1.3.1');
    expect(at(status({ run: down })).strip).toBeUndefined();
  });

  it('请求没送到：写在按的地方', () => {
    const why = '没连上，还没有开始。再点一次。';
    expect(strip(at(waiting, { refused: why }))!.slice(1, 3)).toEqual([why, '没连上，还没有开始']);
    expect(at(status({ latest: release }), { home: true, refused: why }).card?.detail).toBe(why);
    const open = at(waiting, { refused: why, asked: {} });
    expect(lines(open)![0]).toBe(why);
    expect(open.strip?.phone).toBe('会打断 2 条在工作的会话');
    // Too late to cancel: by the time it is said, the restart is on its way.
    const late = at(checks, { refused: '已经开始重启，不能取消了。', watch: restarting });
    expect(words(late.strip!.detail)).not.toContain('不能取消');
  });
});

it('故事里没成功的原因和命令行写的一样', () => {
  for (const { code, outcome, message, ...rest } of Object.values(FAILURES)) {
    const { kind = 'upgrade' } = rest as { kind?: 'download' | 'upgrade' };
    expect(failedRun({ code, outcome }, { kind }).failure?.message).toBe(message);
  }
});

describe('菜单里的一行和「检查更新」', () => {
  it('没有新版', () => {
    const view = at(status());
    expect(view).toMatchObject({ row: { text: 'Vibench 1.3.1', small: '检查更新', off: false } });
    expect([view.panel?.title, ...lines(view)!]).toEqual([
      'Vibench 1.3.1',
      '已经是最新版本。',
      '上次检查：今天 09:12。每天自动查一次。',
    ]);
    expect(lines(at(status({ daily: false })))![1]).toBe('上次检查：今天 09:12。');
    expect(labels(at(status(), { checking: true }).panel!.buttons)).toEqual(['正在检查…']);
    expect(lines(at(status(), { asked: { checked: true } }))![1]).toBe('上次检查：刚刚。每天自动查一次。');
  });

  it('查不到只在自己点了以后说', () => {
    const offline = status({ error: 'offline' });
    expect(lines(at(offline))![0]).toBe('已经是最新版本。');
    const asked = { checked: true };
    expect(lines(at(offline, { asked }))).toEqual([
      '没查到：连不上发布新版本的网站。检查这台 Mac 的网络，再试一次。',
      '如果这台 Mac 要用代理才能上网，可以在设好代理的终端里更新：',
      '$ ~/.vibench/bin/vibench upgrade',
      '上次检查：今天 09:12。每天自动查一次。',
    ]);
    // On the hosted page, which Mac it is.
    expect(lines(at(offline, { asked, host: 'Atlas' }))!.slice(0, 2)).toEqual([
      '没查到：连不上发布新版本的网站。检查「Atlas」这台 Mac 的网络，再试一次。',
      '如果「Atlas」这台 Mac 要用代理才能上网，可以在设好代理的终端里更新：',
    ]);
  });

  it('自己打的包只写版本，开发环境没有这一行', () => {
    const blocked = { code: 'own_build', message: '这是自己编译的版本，不能从网页更新。', command: null } as const;
    const own = at(status({ current: '1.2.12-local.202612231423', daily: false, blocked }), { home: true });
    expect(own.row).toEqual({ text: 'Vibench', small: '1.2.12-local.202612231423', off: true });
    expect([own.card, own.chip, own.dot, own.strip]).toEqual([undefined, undefined, undefined, undefined]);
    expect(at(status({ current: null })).row).toBeUndefined();
    expect(at(undefined)).toEqual({});
  });
});

describe('每一种组合', () => {
  const states: Record<string, UpdateStatus> = {
    平时: status(),
    等程序: status({ waiting: forLinux }),
    等满一天: status({ latest: release, waiting: forLinux }),
    有新版: status({ latest: release }),
    下载: downloading,
    检查: checkingPackage,
    下载好: waiting,
    又出一版: status({ latest: newer, ready }),
    改下: status({ latest: newer, ready, run: run({ kind: 'download', to: '1.4.1', step: 'downloading' }) }),
    重启前检查: checks,
    成功: status({ current: '1.4.0', run: run({ state: 'succeeded', finishedAt: NOW }) }),
    没成功: status({ latest: release, ready, run: failedRun({ code: 'disk', outcome: 'unchanged', missing: 1 }) }),
    换不回去: status({ current: '1.4.0', blocked: unfinished, run: failedRun({ code: 'stop', outcome: 'stuck' }) }),
  };
  const watches: WatchView[] = [
    undefined,
    restarting,
    { ...restarting, is: 'reverting' },
    { ...restarting, is: 'lost' },
    { is: 'stale', kind: 'upgrade', to: '1.4.0', same: false, won: false, why: 'away' },
  ];

  it('同时只有一处在问，下载好的总看得到，一处只有一个黑按钮', () => {
    let seen = 0;
    for (const held of Object.values(states))
      for (const watch of watches)
        for (const home of [true, false])
          for (const marks of [NO_MARKS, LATER, { ...LATER, dismissed: ['1.4.0'], shut: 'run-1' }])
            for (const unsaved of [undefined, 'prompt', 'edit'] as const)
              for (const barred of [false, true]) {
                const view = at(held, { watch, home, marks, unsaved, barred });
                seen += 1;
                const places = [view.strip, view.chip ?? view.card, view.dot].filter(Boolean);
                expect(places.length).toBeLessThanOrEqual(1);
                if (held.ready && !view.strip && !barred) expect(view.chip?.text).toBe('1.4.0 已下载，等重启');
                if (watch) expect(view.strip).toBeDefined();
                for (const buttons of [view.strip?.buttons, view.card?.buttons, view.panel?.buttons])
                  expect((buttons ?? []).filter(({ look }) => look === 'go').length).toBeLessThanOrEqual(1);
              }
    expect(seen).toBe(13 * 5 * 2 * 3 * 3 * 2);
  });
});

it('更新说明：一行一条，去掉前面的符号', () => {
  expect(noteLines('## 1.4.0\n\n- 一\n* 二\n三 - 四\n')).toEqual(['一', '二', '三 - 四']);
  expect(noteLines(null)).toEqual([]);
  expect(firstSentence('还差 2.1 GB。什么都没动。')).toBe('还差 2.1 GB');
});

it('上次检查的时间', () => {
  const day = (d: number, h: number) => new Date(2026, 11, d, h, 5).getTime();
  expect([day(24, 9), day(23, 21), day(3, 9)].map((then) => dayTime(then, NOW))).toEqual([
    '今天 09:05',
    '昨天 21:05',
    '12 月 3 日 09:05',
  ]);
});

describe('更新说明里的行内代码和加粗', () => {
  it('去掉记号，别的原样', () => {
    expect(notePieces('在 Mac 上运行 `vibench upgrade`，**手机不用动**。')).toEqual([
      '在 Mac 上运行 ',
      { code: 'vibench upgrade' },
      '，',
      { strong: '手机不用动' },
      '。',
    ]);
    // A mark by itself, a pair with nothing in it, and a mark inside code are the words themselves.
    for (const line of ['5 * 3 ** 2', '只有一个 ` 的', '** ', '``', '']) {
      expect(words(notePieces(line))).toBe(line);
    }
    expect(notePieces('`**`')).toEqual([{ code: '**' }]);
  });

  it('怎么写都不丢字：只少了成对的记号', () => {
    const back = (piece: Piece) =>
      typeof piece === 'string'
        ? piece
        : 'code' in piece
          ? `\`${piece.code}\``
          : 'strong' in piece
            ? `**${piece.strong}**`
            : piece.wide;
    const line = fc.array(fc.constantFrom('`', '**', '*', '更新', 'a b', ' ', '，', '#12'), { maxLength: 9 });
    fc.assert(
      fc.property(line, (parts) => {
        expect(notePieces(parts.join('')).map(back).join('')).toBe(parts.join(''));
      }),
      { seed: 122401 },
    );
  });
});
