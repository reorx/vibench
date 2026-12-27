import type { UpdateRun, UpdateStatus, VersionNotes } from './api/types.ts';

// What the page says of an update of Vibench, in all of its places at once
// (kb/plans/2026-12-23-in-app-update/pages.md): the line across the top, the chip and the dot beside the menu, the home
// page's card, the menu's row and the panel. They are told together because only one of them may ask at a time. Every
// word is here; features/update/ only draws. What a page knows by itself while the Server is away comes from
// update-watch.ts.

/** A line's text: plain, a command, or a part a narrower window leaves out. */
export type Piece = string | { code: string } | { strong: string } | { wide: string };

export type UpdateIcon = 'up' | 'ring' | 'ok' | 'bad' | 'back' | 'pen';

export type UpdateAct =
  /** The panel. `base`: with the restart, the new version or the installed one, not with how the last update ended. */
  | { do: 'open'; view?: 'base' }
  | { do: 'close' }
  | { do: 'download' | 'restart'; version: string }
  | { do: 'cancel' }
  /** 以后再说, to the question. */
  | { do: 'later' }
  /** 以后再说, to the card. */
  | { do: 'dismiss' }
  /** The outcome has been read. */
  | { do: 'shut' }
  | { do: 'check' }
  | { do: 'reload' }
  | { do: 'copy'; text: string };

export interface UpdateButton {
  label: string;
  act: UpdateAct;
  /** go: the black one, one in a place. */
  look?: 'go' | 'quiet';
}

export interface StripView {
  tone: 'info' | 'good' | 'bad' | 'hold';
  icon: UpdateIcon;
  title: string;
  detail: Piece[];
  /** In place of `detail` on a phone. */
  phone: string;
  /** In place of a `title` too long for a phone. */
  phoneTitle?: string;
  buttons: UpdateButton[];
  /** Has something to open: on a phone the whole line does. */
  panel: boolean;
  /** Has an ×. */
  shut: boolean;
}

export interface ChipView {
  text: string;
  /** Where there is little room: a Coordinator's left column, a phone's head. */
  short: string;
  /** What a very narrow phone leaves out of `short`. */
  shortest: string;
  tip: string;
  busy: boolean;
}

export interface Fact {
  icon: 'clock' | 'cut' | 'hand' | 'pen';
  text: string;
  small?: string;
  warn?: boolean;
}

export type Block =
  | { is: 'text'; text: Piece[]; meta?: boolean }
  | { is: 'facts'; facts: Fact[] }
  | { is: 'notes'; notes: string[] }
  /** Of several versions, each under its number. */
  | { is: 'versions'; versions: VersionLines[] }
  | { is: 'fold'; title: string; open?: boolean; blocks: Block[] }
  | { is: 'command'; title?: string; text: string }
  /** percent null: how much there is, is not known. */
  | { is: 'progress'; percent: number | null; text?: string }
  | { is: 'newer'; title: string; text: Piece[]; button?: UpdateButton; percent?: number | null };

export interface VersionLines {
  version: string;
  notes: string[];
}

export interface PanelView {
  title: string;
  blocks: Block[];
  buttons: UpdateButton[];
  /** At the left of the buttons, where there is room for it (not on a phone). */
  aside?: UpdateButton;
}

export interface CardView {
  title: string;
  detail: string;
  /** The first of the notes, and the way to all of them. */
  notes?: string[];
  /** What that way says when they are of several versions. */
  all?: string;
  command?: string;
  progress?: number | null;
  buttons: UpdateButton[];
}

export interface RowView {
  text: string;
  small?: string;
  /** Nothing opens. */
  off: boolean;
  /** For the panel it opens. */
  view?: 'base';
}

export interface UpdateView {
  strip?: StripView;
  chip?: ChipView;
  /** What the dot says to the mouse. */
  dot?: string;
  card?: CardView;
  row?: RowView;
  panel?: PanelView;
}

/** What the user has not saved here and a reload does not bring back: a prompt or a template, or a name being changed. */
export type Unsaved = 'prompt' | 'edit';

/** What the page itself knows of a restart (update-watch.ts). */
export type WatchView =
  | undefined
  /** `to` is null when all that is known is that an update is under way. */
  | {
      is: 'restarting' | 'reverting' | 'lost';
      kind: 'upgrade' | 'rollback';
      from: string | null;
      to: string | null;
      seconds: number;
    }
  /**
   * Another version runs than this page is of. `same`: the API is the same, so the page still reads and saves. `won`: it
   * has read that the update succeeded; until then it does not say so (the new version also runs when the way back
   * failed). `why`: what keeps it from reloading by itself, beside what is not saved.
   */
  | { is: 'stale'; kind: 'upgrade' | 'rollback'; to: string; same: boolean; won: boolean; why: 'drafts' | 'away' };

/** What this browser has answered and seen (update-marks.ts). */
export interface UpdateMarks {
  /** `askKey` of the question answered 以后再说. */
  asked: string | null;
  /** The versions whose card was put away. */
  dismissed: readonly string[];
  /** The version whose dot was seen. */
  seen: string | null;
  /** The run whose outcome was put away. */
  shut: string | null;
}

export interface UpdateInput {
  status: UpdateStatus | undefined;
  watch: WatchView;
  unsaved: Unsaved | undefined;
  marks: UpdateMarks;
  /** The page draws the card (UpdateCard.tsx): it says there what the chip and the dot say elsewhere. */
  home: boolean;
  /** The versions differ and nothing is known of an update: the version notice speaks (VersionBanner). */
  barred?: boolean;
  /** What the panel was opened for, and what was answered in it. */
  asked?: { view?: 'base'; changed?: boolean; checked?: boolean };
  /** 检查更新 is on its way. */
  checking?: boolean | undefined;
  /** The last button's request did not go through; `what`: why, for the user. */
  refused?: string | undefined;
  /** The Mac's name, on the hosted page. */
  host?: string | undefined;
  now: number;
}

const DAY_MS = 24 * 3600 * 1000;

export const NOT_SENT = '没连上，还没有开始。再点一次。';

/** The question of one download: the same version downloaded again is asked about again. */
export const askKey = (ready: { version: string; downloadedAt: number }) => `${ready.version}@${ready.downloadedAt}`;

/** The notes, one a line, as the changelog has them. */
export function noteLines(notes: string | null): string[] {
  return (notes ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => line.trim().replace(/^[-*]\s+/, ''));
}

/** One of them, with its `code` and **bold**. */
export function notePieces(line: string): Piece[] {
  // With the two groups in the pattern, every third piece is what is between the marks.
  return line.split(/`([^`]+)`|\*\*([^*]+)\*\*/).flatMap((piece, at): Piece[] => {
    if (!piece) return [];
    return [at % 3 === 0 ? piece : at % 3 === 1 ? { code: piece } : { strong: piece }];
  });
}

/** The notes of a version, and of those skipped on the way to it. */
interface Told {
  notes: string | null;
  skipped: VersionNotes[];
}

const linesOf = ({ version, notes }: VersionNotes): VersionLines => ({ version, notes: noteLines(notes) });

/** The first three lines: of several versions one line each, the rest of the three for the newest. */
function firstNotes(version: string, { notes, skipped }: Told): Pick<CardView, 'notes' | 'all'> {
  const own = noteLines(notes);
  if (skipped.length === 0) return { notes: own.slice(0, 3) };
  const older = skipped.slice(0, 2).map(linesOf);
  const named = (each: VersionLines, lines: number) =>
    each.notes.slice(0, lines).map((line, at) => (at === 0 ? `**${each.version}** ${line}` : line));
  return {
    notes: [...named({ version, notes: own }, 3 - older.length), ...older.flatMap((each) => named(each, 1))],
    all: `看全部 ${skipped.length + 1} 版的说明`,
  };
}

/** More are folded away. */
const VERSIONS_SHOWN = 5;

function allNotes(version: string, { notes, skipped }: Told): Block[] {
  if (skipped.length === 0) return [{ is: 'notes', notes: noteLines(notes) }];
  const versions = [{ version, notes: noteLines(notes) }, ...skipped.map(linesOf)];
  const older = versions.slice(VERSIONS_SHOWN);
  return [
    { is: 'versions', versions: versions.slice(0, VERSIONS_SHOWN) },
    ...(older.length > 0
      ? [{ is: 'fold', title: `更早的 ${older.length} 版`, blocks: [{ is: 'versions', versions: older }] } satisfies Block]
      : []),
  ];
}

/** To be opened; nothing when nobody wrote it down. */
function foldedNotes(version: string, told: Told): Block[] {
  const { length } = told.skipped;
  if (length > 0)
    return [{ is: 'fold', title: `${version} 和中间的 ${length} 版更新了什么`, blocks: allNotes(version, told) }];
  if (noteLines(told.notes).length === 0) return [];
  return [{ is: 'fold', title: `${version} 更新了什么`, blocks: allNotes(version, told) }];
}

// Of the devices whose programs a new version does not have yet; packages/home says the same in a terminal.

/** 「Linux 设备和 Intel Mac 的程序」 */
export function programsFor(platforms: readonly string[]): string {
  const linux = platforms.some((platform) => platform.startsWith('linux-'));
  if (!platforms.includes('darwin-x64')) return 'Linux 设备的程序';
  return `${linux ? 'Linux 设备和 ' : ''}Intel Mac 的程序`;
}

export function devicesNamed(names: readonly string[]): string {
  const quoted = names.map((name) => `「${name}」`);
  return names.length > 2 ? `${quoted.slice(0, 2).join('')}等 ${names.length} 台设备` : quoted.join('和');
}

const cutOff = ({ devices }: Waiting) => `更新后${devicesNamed(devices)}可能连不上，要等程序好了或下一版才能重新连上。`;

/** Whom an update to `version` may cut off. */
function cutOffFacts(version: string, { waiting }: UpdateStatus): Fact[] {
  if (waiting?.version !== version) return [];
  return [{ icon: 'cut', text: cutOff(waiting), small: `${version} 还没有 ${programsFor(waiting.platforms)}。`, warn: true }];
}

/** What is known of the update as a whole, in the order in which one is said before the other. */
type Phase =
  | { is: 'lost' | 'restarting' | 'reverting'; watch: Exclude<WatchView, undefined | { is: 'stale' }> }
  | { is: 'stale'; watch: Extract<WatchView, { is: 'stale' }> }
  | { is: 'checks'; run: UpdateRun }
  | { is: 'failed' | 'stuck'; run: UpdateRun }
  | { is: 'done'; run: UpdateRun }
  | { is: 'ask'; ready: Ready }
  | { is: 'quiet' };

type Ready = NonNullable<UpdateStatus['ready']>;
type Waiting = NonNullable<UpdateStatus['waiting']>;

/** What the strip has to say, if anything. */
function phaseOf({ status, watch, marks, barred, now }: UpdateInput): Phase {
  if (watch) return watch.is === 'stale' ? { is: 'stale', watch } : { is: watch.is, watch };
  if (!status || barred) return { is: 'quiet' };
  const { run, ready } = status;
  if (run?.state === 'running') {
    if (run.kind !== 'download' && run.step === 'checking') return { is: 'checks', run };
    // Before the next look of the watch: the page is told that it restarts the moment it hears of it.
    if (run.step === 'restarting' || run.step === 'confirming' || run.step === 'reverting') {
      const { from, to } = run;
      const kind = run.kind === 'rollback' ? 'rollback' : 'upgrade';
      const is = run.step === 'reverting' ? 'reverting' : 'restarting';
      return { is, watch: { is, kind, from, to, seconds: 0 } };
    }
  }
  const outcome = run && outcomeOf(status, run, marks, now);
  if (outcome) return outcome;
  if (ready && marks.asked !== askKey(ready) && !downloading(status) && !status.blocked) return { is: 'ask', ready };
  return { is: 'quiet' };
}

function outcomeOf(status: UpdateStatus, run: UpdateRun, marks: UpdateMarks, now: number): Phase | undefined {
  if (marks.shut === run.id) return undefined;
  // Of these a person has to make an end: told as long as that is so, and no longer.
  if (run.state === 'failed' && (run.failure?.outcome === 'stuck' || run.failure?.outcome === 'down'))
    return status.blocked?.code === 'unfinished' ? { is: 'stuck', run } : undefined;
  if (now - (run.finishedAt ?? 0) > DAY_MS) return undefined;
  if (run.state === 'failed' && run.failure && run.failure.code !== 'changed') return { is: 'failed', run };
  if (run.state === 'succeeded' && run.kind !== 'download') return { is: 'done', run };
  return undefined;
}

/** The download or its checks, of a run that says so. */
function downloading({ run }: UpdateStatus): UpdateRun | undefined {
  if (run?.state !== 'running') return undefined;
  return run.step === 'downloading' || (run.kind === 'download' && run.step === 'checking') ? run : undefined;
}

/** What to run in a terminal instead, when that helps: not while another one is at work there. */
const commandOf = ({ blocked }: UpdateStatus) => (blocked?.code === 'busy' ? null : (blocked?.command ?? null));

/** One a terminal or a session began is not cancelled here; the Server says so by blocking. */
export const canCancel = ({ run, blocked }: UpdateStatus): boolean =>
  run?.state === 'running' && (run.step === 'downloading' || run.step === 'checking') && blocked === null;

export function updateView(input: UpdateInput): UpdateView {
  const phase = phaseOf(input);
  const strip = stripOf(phase, input);
  const { status } = input;
  const view: UpdateView = {};
  // Said where the button was pressed; once the restart is on its way there is none.
  const refused = phase.is === 'ask' || phase.is === 'checks' || phase.is === 'failed' ? input.refused : undefined;
  if (strip) view.strip = refused && !input.asked ? withRefusal(strip, refused) : strip;
  const row = rowOf(phase, input);
  // The row says what can be done now, not how the last update ended: so does the panel it opens.
  if (row) view.row = phase.is === 'done' || phase.is === 'failed' ? { ...row, view: 'base' } : row;
  const panel = panelOf(phase, input);
  if (panel)
    view.panel =
      input.refused && input.asked && !input.watch
        ? { ...panel, blocks: [text(input.refused), ...panel.blocks] }
        : panel;
  if (!status || strip || input.barred) return view;
  const card = input.home ? cardOf(input, status) : undefined;
  if (card) view.card = input.refused && !input.asked ? { ...card, detail: input.refused } : card;
  const chip = chipOf(status, card !== undefined);
  if (chip) view.chip = chip;
  const { latest } = status;
  if (
    latest &&
    status.blocked?.code !== 'unfinished' &&
    !card &&
    !chip &&
    input.marks.seen !== latest.version &&
    !input.marks.dismissed.includes(latest.version)
  )
    view.dot = `有新版本 ${latest.version}，在首页更新`;
  return view;
}

const withRefusal = (strip: StripView, why: string): StripView => ({ ...strip, detail: [why], phone: firstSentence(why) });

// ── The line across the top ──

function stripOf(phase: Phase, input: UpdateInput): StripView | undefined {
  switch (phase.is) {
    case 'lost':
      return {
        ...line('bad', 'bad', phase.watch.kind === 'rollback' ? '换回后一直没有连上' : '更新后一直没有连上'),
        detail: ['请在这台 Mac 的终端运行 ', { code: STATUS_COMMAND }, '，看停在哪一步。连上后这里自动恢复。'],
        phone: '要到 Mac 的终端看一下',
        buttons: [{ label: '复制命令', act: { do: 'copy', text: STATUS_COMMAND } }],
        panel: true,
      };
    case 'restarting':
      return restarting(phase.watch);
    case 'reverting': {
      const detail = '换好后自动连上，数据和重启前一样';
      const { kind, from, to } = phase.watch;
      return {
        ...line('hold', 'back', `${kind === 'rollback' ? to : '新版本'}${kind === 'rollback' ? ' ' : ''}没能正常启动，正在换回 ${from}`),
        detail: [`${detail}。`],
        phone: detail,
      };
    }
    case 'checks':
      return checking(phase.run, input);
    case 'stale':
      return stale(phase.watch, input);
    case 'failed':
    case 'stuck':
      return failed(phase, input);
    case 'done':
      return done(phase.run, input);
    case 'ask':
      return question(phase.ready, input);
    case 'quiet':
      return undefined;
  }
}

const STATUS_COMMAND = '~/.vibench/bin/vibench status';
const UPGRADE_COMMAND = '~/.vibench/bin/vibench upgrade';

const line = (tone: StripView['tone'], icon: UpdateIcon, title: string): StripView => ({
  tone,
  icon,
  title,
  detail: [],
  phone: '',
  buttons: [],
  panel: false,
  shut: false,
});

/** Longer than this, a restart says what happens when the new version does not start: often nobody is there to say it later. */
const USUAL_S = 30;

function restarting({
  kind,
  from,
  to,
  seconds,
}: {
  kind: 'upgrade' | 'rollback';
  from: string | null;
  to: string | null;
  seconds: number;
}) {
  const what = to === null ? '更新 Vibench' : `${kind === 'rollback' ? '换回' : '更新到'} ${to}`;
  const long = seconds > USUAL_S;
  const detail = long
    ? `这次要久一些，已经 ${seconds} 秒。${kind === 'upgrade' && from ? `起不来会自动换回 ${from}。` : ''}`
    : `通常不到半分钟，已经 ${seconds} 秒。没发出的内容都还在。`;
  return {
    ...line('info', 'ring', `正在${what}，马上自动连上`),
    detail: [detail],
    phone: long ? `这次要久一些，已经 ${seconds} 秒` : `通常不到半分钟，已经 ${seconds} 秒`,
  };
}

const NAMES: Record<Unsaved, string> = { prompt: '提示词', edit: '修改' };

function checking(run: UpdateRun, { unsaved, status }: UpdateInput): StripView {
  const cancel = status && canCancel(status);
  const buttons = (label: string): UpdateButton[] => (cancel ? [{ label, act: { do: 'cancel' } }] : []);
  if (unsaved)
    return {
      ...line('hold', 'pen', `马上要重启，请现在保存${NAMES[unsaved]}`),
      detail: [`正在做重启前的检查，做完就重启，之后可能保存不了。${cancel ? '来不及就先取消。' : ''}`],
      phone: '做完重启前的检查就重启',
      buttons: buttons('取消重启'),
      panel: true,
    };
  return {
    ...line('info', 'ring', '正在做重启前的检查'),
    detail: ['通常几秒，数据多时约半分钟。还没有重启，可以照常使用。'],
    phone: '还没有重启，照常使用',
    buttons: buttons('取消'),
    panel: true,
  };
}

/** Why the page waits for the user to reload it, and what to do first. */
function staleWords({ same, why }: { same: boolean; why: 'drafts' | 'away' }, unsaved: Unsaved | undefined) {
  if (unsaved) {
    const name = NAMES[unsaved];
    return same
      ? { detail: `你改的${name}还没保存。先保存，再刷新。`, phone: `先保存${name}，再刷新`, first: '先去保存' }
      : {
          detail: `你改的${name}还没保存，现在保存不了。先复制要留的内容，再刷新。`,
          phone: `先复制没保存的${name}，再刷新`,
          first: '先去复制',
        };
  }
  if (why === 'drafts')
    return {
      detail: '没发出的内容没能存下，刷新会丢。先复制要留的内容，再刷新。',
      phone: '先复制没发出的内容，再刷新',
      first: '先去复制',
    };
  const kept = '没发出的内容会先存好，刷新后还在';
  return { detail: `${kept}。`, phone: kept };
}

const RELOAD: UpdateButton = { label: '刷新', act: { do: 'reload' }, look: 'go' };

function stale(watch: Extract<WatchView, { is: 'stale' }>, { unsaved }: UpdateInput): StripView {
  const { kind, won, to } = watch;
  const { detail, phone } = staleWords(watch, unsaved);
  const now = won ? `已${kind === 'rollback' ? '换回' : '更新到'} ${to}` : `Vibench 已经是 ${to}`;
  return {
    ...line(won ? 'good' : 'info', won ? 'ok' : 'up', `${now}，这个网页还要刷新一次`),
    detail: [detail],
    phone,
    ...(!won && { phoneTitle: `${now}，还要刷新一次` }),
    buttons: [RELOAD],
    panel: true,
  };
}

function done({ kind, to, notes, skipped }: UpdateRun, { host }: UpdateInput): StripView {
  const back = kind === 'rollback';
  const told = noteLines(notes).length > 0;
  return {
    ...line('good', 'ok', `已${back ? '换回' : '更新到'} ${to}`),
    // A phone's page is changed only when it does not go with the new version.
    detail: [`${host === undefined ? `网页已经换成${back ? '这一版' : '新版'}，` : ''}没发出的内容都还在。`],
    phone: told ? `看${skipped.length > 0 ? '这几版' : '这一版'}更新了什么` : '没发出的内容都还在',
    buttons: told ? [{ label: '更新了什么', act: { do: 'open' } }] : [],
    panel: told,
    shut: true,
  };
}

function question(ready: Ready, { status, unsaved }: UpdateInput): StripView {
  const { working, waiting, resumes } = status!.impact;
  const cut = `会打断 ${working} 条在工作的会话`;
  const goesOn = `更新后${resumes ? '自动接着做' : '要到会话里发一条消息才会继续'}`;
  const detail: Piece[] = unsaved
    ? [`这个网页上有没保存的${NAMES[unsaved]}，先保存再重启。${working > 0 ? `${cut}，${goesOn}。` : ''}`]
    : working > 0
      ? [
          `${cut}，${goesOn}；会话留在后台运行的命令会停掉。约半分钟连不上网页。`,
          ...(waiting > 0 && resumes ? [{ wide: `在等你的 ${waiting} 条会话不受影响。` }] : []),
        ]
      : ['现在没有会话在工作。重启通常不到半分钟，期间网页连不上。'];
  const phone = unsaved ? `这个网页上有没保存的${NAMES[unsaved]}` : working > 0 ? cut : '现在没有会话在工作';
  return {
    ...line('info', 'up', `${ready.version} 已下载好，现在重启更新吗？`),
    detail,
    phone,
    buttons: answers(ready),
    panel: true,
  };
}

const answers = ({ version }: Ready): UpdateButton[] => [
  { label: '以后再说', act: { do: 'later' }, look: 'quiet' },
  { label: '重启更新', act: { do: 'restart', version }, look: 'go' },
];

/** The title, and what can be done now, of an update that did not go through. */
function failureOf({ is, run }: { is: 'failed' | 'stuck'; run: UpdateRun }, status: UpdateStatus | undefined) {
  const { from, to, kind } = run;
  const { code, outcome } = run.failure!;
  const again = (label: string): UpdateButton | undefined =>
    status?.latest?.version === to && status.blocked === null && status.ready?.version !== to
      ? { label, act: { do: 'download', version: to } }
      : undefined;
  const restart: UpdateButton | undefined =
    status?.ready && status.blocked === null ? { label: '重启更新…', act: { do: 'open', view: 'base' } } : undefined;
  if (is === 'stuck') {
    const command = status?.blocked?.command;
    return {
      title: `更新没有正常结束，现在运行的是 ${status?.current ?? to}`,
      button: command ? ({ label: '复制命令', act: { do: 'copy', text: command } } satisfies UpdateButton) : undefined,
    };
  }
  if (kind === 'rollback') return { title: `没有换回 ${to}，现在仍是 ${from}`, button: undefined };
  const stopped = `没有更新成功，现在仍是 ${from}`;
  if (outcome === 'reverted') return { title: stopped, button: again('重新下载') };
  switch (code) {
    case 'download':
      return { title: `${to} 没有下载完`, button: again('再试一次') };
    case 'verify':
      return { title: `${to} 的安装包没有通过检查`, button: again('再试一次') };
    case 'disk':
      return kind === 'download'
        ? { title: '磁盘空间不够，没有下载', button: again('再试一次') }
        : { title: '磁盘空间不够，没有更新', button: restart };
    case 'rehearse':
      return { title: `${to} 处理不了现有的数据`, button: undefined };
    case 'damaged':
      return { title: `下载好的 ${to} 不能用了`, button: again('重新下载') };
    case 'withdrawn':
      return { title: `${to} 已撤回，没有更新`, button: undefined };
    case 'crashed':
    case 'interrupted':
      if (kind === 'download') return { title: `${to} 没有下载完`, button: again('再试一次') };
  }
  return { title: stopped, button: restart ?? again('重新下载') };
}

/** Up to and with the first full stop: it stands on its own (packages/home update-failure.ts). */
export const firstSentence = (text: string) => text.split('。')[0]!;

function failed(phase: { is: 'failed' | 'stuck'; run: UpdateRun }, { status }: UpdateInput): StripView {
  const { message } = phase.run.failure!;
  const { title, button } = failureOf(phase, status);
  return {
    ...line('bad', 'bad', title),
    detail: [message],
    phone: firstSentence(message),
    buttons: [{ label: '详细信息', act: { do: 'open' }, look: 'quiet' }, ...(button ? [button] : [])],
    panel: true,
    shut: true,
  };
}

// ── The chip, the card, the menu's row ──

const percentOf = ({ download }: UpdateRun): number | null =>
  download && download.size > 0 ? Math.min(100, Math.round((download.received / download.size) * 100)) : null;

/** 「12 / 62 MB」 */
function amount({ download }: UpdateRun): string | undefined {
  if (!download || download.size <= 0) return undefined;
  const mb = (bytes: number) => Math.round(bytes / 1e6);
  return `${mb(download.received)} / ${mb(download.size)} MB`;
}

function chipOf(status: UpdateStatus, card: boolean): ChipView | undefined {
  const { ready } = status;
  // One that waits goes on being said while a newer one is downloaded: it can be restarted into all the while.
  if (ready)
    return {
      text: `${ready.version} 已下载，等重启`,
      short: `${ready.version} 等重启`,
      shortest: '等重启',
      tip: `${ready.version} 已下载好，重启后换上`,
      busy: false,
    };
  const run = downloading(status);
  if (!run || card) return undefined;
  if (run.step === 'checking')
    return {
      text: `正在检查 ${run.to}`,
      short: '检查中',
      shortest: '检查中',
      tip: `正在检查 ${run.to} 的安装包，照常使用`,
      busy: true,
    };
  const percent = percentOf(run);
  return {
    text: `正在下载 ${run.to}${percent === null ? '' : ` · ${percent}%`}`,
    short: percent === null ? '下载中' : `下载 ${percent}%`,
    shortest: percent === null ? '下载中' : `${percent}%`,
    tip: `正在下载 ${run.to}，照常使用`,
    busy: true,
  };
}

const CHECKS = '核对它完整、是我们签名的，再用数据的副本试一遍。';
const FROM_TERMINAL = '在终端开始的，照常使用。';

function cardOf({ marks }: UpdateInput, status: UpdateStatus): CardView | undefined {
  const { current, latest, ready, blocked, waiting } = status;
  if (ready)
    return {
      title: `重启后换上 ${ready.version}`,
      detail: '已经下载好，什么时候重启都行。',
      buttons: [{ label: '重启更新…', act: { do: 'open' } }],
    };
  const run = downloading(status);
  if (run) {
    const open = canCancel(status);
    const buttons: UpdateButton[] = open ? [{ label: '取消', act: { do: 'cancel' } }] : [];
    if (run.step === 'checking')
      return { title: '正在检查安装包', detail: `${CHECKS}照常使用。`, progress: null, buttons };
    const got = amount(run);
    return {
      title: `正在下载 ${run.to}${got ? ` · ${got}` : ''}`,
      detail: open ? '照常使用，下载好再问你要不要重启。' : FROM_TERMINAL,
      progress: percentOf(run),
      buttons,
    };
  }
  if (!latest || marks.dismissed.includes(latest.version) || blocked?.code === 'unfinished') return undefined;
  const command = commandOf(status);
  const later: UpdateButton = { label: '以后再说', act: { do: 'dismiss' }, look: 'quiet' };
  const now = waiting
    ? `现在是 ${current}，还没有 ${programsFor(waiting.platforms)}。${cutOff(waiting)}`
    : `现在是 ${current}。下载时照常使用，下载好再问你要不要重启。`;
  return {
    title: `Vibench ${latest.version} 可以更新`,
    detail: blocked ? blocked.message : now,
    ...firstNotes(latest.version, latest),
    ...(command && { command }),
    buttons: blocked ? [later] : [later, download(latest.version)],
  };
}

const download = (version: string): UpdateButton => ({
  label: '下载更新',
  act: { do: 'download', version },
  look: 'go',
});

function rowOf(phase: Phase, { status }: UpdateInput): RowView | undefined {
  if (phase.is === 'restarting' || phase.is === 'reverting') {
    const { kind, from, to } = phase.watch;
    const back = phase.is === 'reverting' ? from : kind === 'rollback' ? to : undefined;
    return { text: back ? `正在换回 ${back}` : `正在更新到 ${to ?? '新版本'}`, off: true };
  }
  if (phase.is === 'checks')
    return { text: `正在${phase.run.kind === 'rollback' ? '换回' : '更新到'} ${phase.run.to}`, off: true };
  if (phase.is === 'stale') return { text: `Vibench ${phase.watch.to}`, off: true };
  if (!status || status.current === null) return undefined;
  const { current, latest, ready, blocked } = status;
  if (phase.is === 'lost') return { text: `Vibench ${current}`, off: true };
  if (blocked?.code === 'own_build') return { text: 'Vibench', small: current, off: true };
  if (blocked?.code === 'unfinished') return { text: '更新没有正常结束', small: '查看', off: false };
  if (ready) return { text: `重启并更新到 ${ready.version}`, small: '已下载', off: false };
  const run = downloading(status);
  if (run) {
    if (run.step === 'checking') return { text: `正在检查 ${run.to}`, off: false };
    const percent = percentOf(run);
    return { text: `正在下载 ${run.to}`, ...(percent !== null && { small: `${percent}%` }), off: false };
  }
  if (latest) return { text: `可以更新到 ${latest.version}`, small: `现在 ${current}`, off: false };
  return { text: `Vibench ${current}`, small: '检查更新', off: false };
}

// ── The panel ──

const text = (...pieces: Piece[]): Block => ({ is: 'text', text: pieces });
const meta = (...pieces: Piece[]): Block => ({ is: 'text', text: pieces, meta: true });
const CLOSE: UpdateButton = { label: '知道了', act: { do: 'shut' }, look: 'quiet' };

function panelOf(phase: Phase, input: UpdateInput): PanelView | undefined {
  const { status } = input;
  const at = input.host ? `「${input.host}」这台 Mac ` : '这台 Mac ';
  switch (phase.is) {
    case 'lost':
      return {
        title: phase.watch.kind === 'rollback' ? '换回后一直没有连上' : '更新后一直没有连上',
        blocks: [
          text(`请在${at}的终端运行下面这条命令，看停在哪一步。数据和日志都留着。`),
          { is: 'command', text: STATUS_COMMAND },
          meta('连上后这里会自动恢复。'),
        ],
        buttons: [],
      };
    case 'restarting':
    case 'reverting':
      return undefined;
    case 'stale':
      return stalePanel(phase.watch, input);
    case 'checks':
      return checksPanel(input);
  }
  if (!status || input.barred) return undefined;
  // The restart was asked for by name: the outcome of the last try is not in the way of it.
  if (input.asked?.view !== 'base' && (phase.is === 'failed' || phase.is === 'stuck' || phase.is === 'done')) {
    if (phase.is !== 'done') return failedPanel({ is: phase.is, run: phase.run }, status, at);
    const { kind, to } = phase.run;
    return {
      title: `已${kind === 'rollback' ? '换回' : '更新到'} ${to}`,
      blocks: allNotes(to, phase.run),
      buttons: [{ ...CLOSE, look: 'go' }],
    };
  }
  // Put away in this tab, and still not settled.
  if (status.blocked?.code === 'unfinished') return unsettledPanel(status, at);
  if (status.ready) return restartPanel(status.ready, status, input);
  const run = downloading(status);
  if (run) return downloadPanel(run, status);
  return status.latest ? releasePanel(status.latest, status, input) : idlePanel(status, input, at);
}

function stalePanel(watch: Extract<WatchView, { is: 'stale' }>, { unsaved }: UpdateInput): PanelView {
  const { detail, first } = staleWords(watch, unsaved) as { detail: string; first?: string };
  const state = watch.same
    ? `Vibench 已经是 ${watch.to}，这个网页还是旧的。`
    : `Vibench 已经是 ${watch.to}，这个网页还是旧的，刷新前不能操作。`;
  return {
    title: '这个网页还要刷新一次',
    blocks: [text(state), text(detail)],
    buttons: [...(first ? [{ label: first, act: { do: 'close' }, look: 'quiet' } satisfies UpdateButton] : []), RELOAD],
  };
}

function checksPanel({ unsaved, status }: UpdateInput): PanelView {
  const cancel = status && canCancel(status);
  const progress: Block = { is: 'progress', percent: null };
  if (!unsaved)
    return {
      title: '正在做重启前的检查',
      blocks: [progress, meta('通常几秒，数据多时约半分钟。还没有重启，可以照常使用。')],
      buttons: cancel ? [{ label: '取消，先不重启', act: { do: 'cancel' } }] : [],
    };
  const name = NAMES[unsaved];
  return {
    title: `马上要重启，请现在保存${name}`,
    blocks: [
      progress,
      text(`这个网页上有没保存的${name}，重启后可能保存不了。关掉这里去保存${cancel ? '，来不及就先取消重启' : ''}。`),
      meta('检查通常几秒，数据多时约半分钟，做完就重启。'),
    ],
    buttons: [
      ...(cancel ? [{ label: '取消重启', act: { do: 'cancel' }, look: 'quiet' } satisfies UpdateButton] : []),
      { label: '去保存', act: { do: 'close' }, look: 'go' },
    ],
  };
}

function failedPanel(phase: { is: 'failed' | 'stuck'; run: UpdateRun }, status: UpdateStatus, at: string): PanelView {
  const { run } = phase;
  const { code, message, outcome } = run.failure!;
  const { title, button } = failureOf(phase, status);
  const blocks: Block[] = [text(message)];
  if (phase.is === 'stuck') blocks.push(...recover(status, at));
  if (outcome === 'reverted') {
    blocks.push(meta('被打断的会话会自动接着做。如果有会话停着不动，发一条消息它就继续。'));
    if (run.kind === 'upgrade' && status.ready?.version !== run.to)
      blocks.push(meta(`下载好的 ${run.to} 已经删掉，再试要重新下载。`));
  }
  if (code === 'download') blocks.push(...behindProxy(at));
  if (run.log)
    blocks.push({ is: 'command', title: run.kind === 'download' ? '这次下载的日志' : '这次更新的日志', text: run.log });
  // The command to run stands in the panel already, with its own 复制.
  const act = phase.is === 'stuck' ? undefined : button;
  return { title, blocks, buttons: [CLOSE, ...(act ? [{ ...act, look: 'go' } satisfies UpdateButton] : [])] };
}

/** The proxies set on the Mac have been tried; one that only a terminal knows has not. */
function behindProxy(at: string): Block[] {
  return [
    meta(`如果${at}要用代理才能上网，可以在设好代理的终端里更新：`),
    { is: 'command', text: UPGRADE_COMMAND },
  ];
}

function recover({ blocked }: UpdateStatus, at: string): Block[] {
  if (!blocked?.command) return [];
  return [
    text(`请在${at}的终端运行下面这条命令。它会先说明会丢掉什么，再让你选。`),
    { is: 'command', text: blocked.command },
  ];
}

function unsettledPanel(status: UpdateStatus, at: string): PanelView {
  const { run, current, blocked } = status;
  const { outcome, message } = run?.failure ?? {};
  const failure = message && (outcome === 'stuck' || outcome === 'down') ? message : blocked!.message;
  return {
    title: `更新没有正常结束，现在运行的是 ${current}`,
    blocks: [
      text(failure),
      ...recover(status, at),
      ...(run?.log ? [{ is: 'command', title: '这次更新的日志', text: run.log } satisfies Block] : []),
    ],
    buttons: [],
  };
}

function restartPanel(ready: Ready, status: UpdateStatus, { unsaved }: UpdateInput): PanelView {
  const { version } = ready;
  const { working, waiting, resumes } = status.impact;
  const facts: Fact[] = [];
  if (unsaved)
    facts.push({
      icon: 'pen',
      text: `这个网页上有没保存的${NAMES[unsaved]}，先保存再重启。`,
      small: '更新后这个网页要刷新，没保存的会丢。',
      warn: true,
    });
  facts.push({ icon: 'clock', text: '会重启 Vibench，通常不到半分钟，期间网页连不上。' });
  if (working > 0)
    facts.push({
      icon: 'cut',
      text: `有 ${working} 条会话在工作，会被打断，更新后${resumes ? '自动接着做' : '要到会话里发一条消息才会继续'}。`,
      small: '会话留在后台运行的命令会停掉。',
    });
  if (waiting > 0) facts.push({ icon: 'hand', text: `在等你的 ${waiting} 条会话不受影响。` });
  facts.push(...cutOffFacts(version, status));
  const blocks: Block[] = [{ is: 'facts', facts }];
  const newer = newerThan(version, status);
  if (newer) blocks.push(newer);
  blocks.push(...foldedNotes(version, ready));
  // Another change is at work, or this one cannot be started here: say why in place of the button.
  const { blocked } = status;
  if (blocked) {
    blocks.push(text(blocked.message));
    return { title: `${version} 已下载好`, blocks, buttons: [{ label: '知道了', act: { do: 'close' } }] };
  }
  return { title: `${version} 已下载好，现在重启更新吗？`, blocks, buttons: answers(ready) };
}

/** 又出了 1.4.1, while 1.4.0 waits. */
function newerThan(version: string, status: UpdateStatus): Block | undefined {
  const run = downloading(status);
  if (run && run.to !== version) {
    const got = amount(run);
    const button: UpdateButton | undefined = canCancel(status) ? { label: '取消', act: { do: 'cancel' } } : undefined;
    const doing =
      run.step === 'checking'
        ? { title: `正在检查 ${run.to}`, text: [`检查好之前，${version} 一直能用。`] }
        : { title: `正在下载 ${run.to}`, text: [`${got ? `${got}。` : ''}下载好之前，${version} 一直能用。`] };
    return {
      is: 'newer',
      ...doing,
      percent: run.step === 'checking' ? null : percentOf(run),
      ...(button && { button }),
    };
  }
  const { latest, blocked } = status;
  if (!latest || latest.version === version || blocked) return undefined;
  return {
    is: 'newer',
    title: `又出了 ${latest.version}`,
    text: notePieces(noteLines(latest.notes)[0] ?? ''),
    button: {
      label: `改下 ${latest.version}`,
      act: { do: 'download', version: latest.version },
    },
  };
}

function downloadPanel(run: UpdateRun, status: UpdateStatus): PanelView {
  const open = canCancel(status);
  const checking = run.step === 'checking';
  const got = amount(run);
  const goesOn = open
    ? '可以关掉这里照常使用，关掉网页也会接着下。下载好再问你要不要重启。'
    : '在终端开始的，关掉网页也会接着下。照常使用。';
  const told = run.notes === null && status.latest?.version === run.to ? status.latest : run;
  return {
    title: checking ? '正在检查安装包' : `正在下载 ${run.to}`,
    blocks: [
      { is: 'progress', percent: checking ? null : percentOf(run), ...(got && !checking && { text: got }) },
      meta(checking ? `${CHECKS}你的数据不会动，可以照常使用。` : goesOn),
      ...foldedNotes(run.to, told),
    ],
    buttons: open ? [{ label: checking ? '取消' : '取消下载', act: { do: 'cancel' } }] : [],
  };
}

const checkButton = (checking: boolean | undefined): UpdateButton => ({
  label: checking ? '正在检查…' : '检查更新',
  act: { do: 'check' },
});

function releasePanel(
  latest: NonNullable<UpdateStatus['latest']>,
  status: UpdateStatus,
  input: UpdateInput,
): PanelView {
  const { blocked, current } = status;
  const { asked, checking } = input;
  const command = commandOf(status);
  const blocks: Block[] = [];
  if (asked?.changed) blocks.push(text(`刚刚又出了 ${latest.version}，看过说明再下载。`));
  blocks.push(meta(blocked ? blocked.message : `现在是 ${current}。下载时照常使用，下载好再问你要不要重启。`));
  const facts = blocked ? [] : cutOffFacts(latest.version, status);
  if (facts.length > 0) blocks.push({ is: 'facts', facts });
  blocks.push(...allNotes(latest.version, latest));
  if (latest.affectsPhone && !blocked) blocks.push(meta('手机上的网页会一起换成新版，不用另外操作。'));
  if (command) blocks.push({ is: 'command', text: command });
  else if (!blocked) blocks.push({ is: 'fold', title: '也可以在终端更新', blocks: [{ is: 'command', text: UPGRADE_COMMAND }] });
  return {
    title: `Vibench ${latest.version} 可以更新`,
    blocks,
    buttons: blocked ? [] : [download(latest.version)],
    aside: { ...checkButton(checking), look: 'quiet' },
  };
}

function idlePanel(status: UpdateStatus, { asked, checking, now }: UpdateInput, at: string): PanelView {
  const { current, checkedAt, error, daily, waiting } = status;
  const failed = error !== null && (asked?.checked === true || checkedAt === null);
  const waits = checking || failed ? null : waiting;
  const state =
    checking
      ? '正在查有没有新版本…'
      : failed
        ? `没查到：连不上发布新版本的网站。检查${at}的网络，再试一次。`
        : checkedAt === null
          ? '还没有查过有没有新版本。'
          : '已经是最新版本。';
  const last = checkedAt === null ? '' : `上次检查：${asked?.checked && !failed ? '刚刚' : dayTime(checkedAt, now)}。`;
  const about = `${last}${daily ? `${waiting ? '每小时' : '每天'}自动查一次。` : ''}`;
  return {
    title: `Vibench ${current}`,
    blocks: [
      ...(waits ? waitingBlocks(waits, daily) : [text(state)]),
      ...(failed && !checking ? behindProxy(at) : []),
      ...(about ? [meta(about)] : []),
    ],
    buttons: [checkButton(checking)],
  };
}

/** A new version is out and not offered yet. */
function waitingBlocks({ version, platforms, devices }: Waiting, daily: boolean): Block[] {
  const then = daily ? '，好了会提示你。' : '。过一会儿再来检查。';
  return [
    text(`${version} 已发布，正在等 ${programsFor(platforms)}${then}`),
    text(`现在就更新的话，${devicesNamed(devices)}可能连不上，要等程序好了才能重新连上。`),
    { is: 'fold', title: '不想等，可以在终端更新', blocks: [{ is: 'command', text: UPGRADE_COMMAND }] },
  ];
}

const two = (n: number) => String(n).padStart(2, '0');

/** 「今天 09:12」, 「昨天 21:40」, 「12 月 3 日 09:12」 */
export function dayTime(at: number, now: number): string {
  const then = new Date(at);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const time = `${two(then.getHours())}:${two(then.getMinutes())}`;
  if (at >= midnight) return `今天 ${time}`;
  if (at >= new Date(midnight).setDate(new Date(midnight).getDate() - 1)) return `昨天 ${time}`;
  return `${then.getMonth() + 1} 月 ${then.getDate()} 日 ${time}`;
}
