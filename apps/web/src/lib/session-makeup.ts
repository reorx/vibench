import type { AgentId, ContextMakeup, ContextStartPart, ContextToolReturns } from '@vibench/http';
import { agentLabel } from './labels.ts';
import { windowWords } from './session-facts.ts';

// What 「会话详情」 says of a session's context (kb/plans/2026-12-26-session-inspect/index.md「界面」): the kinds of
// what is in it, the squares, the names of what the device counted, and why there is nothing to count.

export type Makeup = Extract<ContextMakeup, { state: 'available' }>;
export type SessionRole = 'router' | 'worker';

const sum = (all: readonly { tokens: number }[]) => all.reduce((total, { tokens }) => total + tokens, 0);
const largestFirst = <T extends { tokens: number }>(all: readonly T[]) => [...all].sort((a, b) => b.tokens - a.tokens);

// ---- numbers ----

/** As it is below 1,000, one decimal below 100K, whole K above. */
export function tokenWords(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return tokens < 99_950 ? `${(tokens / 1000).toFixed(1)}K` : `${Math.round(tokens / 1000)}K`;
}

export function shareWords(tokens: number, all: number): string {
  const share = all > 0 ? tokens / all : 0;
  return tokens > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`;
}

/** The fourth of the facts: what is used, and of how much. */
export function usedWords(used: number | null, window: number | null): string {
  if (used === null) return '暂时没有读数';
  const words = `${used.toLocaleString('en-US')} token`;
  return window ? `${words}，占 ${shareWords(used, window)}` : words;
}

// ---- kinds ----

/** `start` stands for the first three where the device has their total only. */
export type SliceKind = 'start' | 'system' | 'tools' | 'project' | 'input' | 'own' | 'results' | 'summary';

export interface Slice {
  kind: SliceKind;
  tokens: number;
}

const FROM_START: Record<ContextStartPart['kind'], SliceKind> = {
  system: 'system',
  tools: 'tools',
  instructions: 'project',
};

const loadedOf = (makeup: Makeup, kind: ContextStartPart['kind']) =>
  makeup.start.parts.filter((part) => part.kind === kind && part.loaded && part.tokens > 0);

/** What was there before the work began, and what the work added: always in this order, nothing for a kind with none. */
export function makeupSlices(makeup: Makeup): { start: Slice[]; grown: Slice[] } {
  const there = (slices: Slice[]) => slices.filter(({ tokens }) => tokens > 0);
  const { start, input, output, summary, tools } = makeup;
  return {
    start: there(
      start.parts.length === 0
        ? [{ kind: 'start', tokens: start.tokens }]
        : (['system', 'tools', 'instructions'] as const).map((kind) => ({
            kind: FROM_START[kind],
            tokens: sum(loadedOf(makeup, kind)),
          })),
    ),
    grown: there([
      { kind: 'input', tokens: input },
      { kind: 'own', tokens: output },
      { kind: 'results', tokens: sum(tools) },
      { kind: 'summary', tokens: summary },
    ]),
  };
}

/** The rows drawn while the numbers are on their way: agy never has the first three apart. */
export function expectedKinds(agent: AgentId): { start: SliceKind[]; grown: SliceKind[] } {
  return {
    start: agent === 'agy' ? ['start'] : ['system', 'tools', 'project'],
    grown: ['input', 'own', 'results'],
  };
}

export function kindWords(kind: SliceKind, role: SessionRole, several = false): { name: string; hint?: string } {
  switch (kind) {
    case 'start':
      return { name: '开工前就占着的' };
    case 'system':
      return { name: '系统说明' };
    case 'tools':
      return { name: '工具说明' };
    case 'project':
      return { name: '项目和你的说明', hint: several ? 'AGENTS.md、记忆、技能' : undefined };
    case 'input':
      return { name: '收到的消息', hint: role === 'router' ? '你的话、Worker 的回报、简报' : '派的活、你的话、简报' };
    case 'own':
      return { name: '它自己写的', hint: '回复、思考、调用工具' };
    case 'results':
      return { name: '工具返回的内容' };
    case 'summary':
      return { name: '压缩后的摘要', hint: '代替压缩前的内容' };
  }
}

export function makeupNote(makeup: Makeup): string {
  return makeup.summary > 0
    ? '这条会话压缩过，压缩前的内容已经不在里面。总数准确，各类是估算，压缩过的会话误差会大一些。'
    : '占比是占已用的。总数准确，各类是估算，大的几类一般差 5% 左右，会话越小差得越多。';
}

/** Under the total of what was there before the work began, where that is all there is. */
export function onlyTotalWords(agent: AgentId, last: boolean): string {
  if (agent === 'agy') return `只有合计。${agentLabel(agent)} 不提供这部分的明细。`;
  return `只有合计。这条会话没有报这部分的明细${last ? '' : '，换一条会话后通常就有'}。`;
}

// ---- squares ----

export const CELLS = 200;
/** `wait`: used, not told yet what by; `far`: past where the session is changed for a new one. */
export type Cell = SliceKind | 'wait' | 'free' | 'far';

interface Room {
  used: number;
  window: number | null;
  /** Where the session is changed for a new one; null: never by its use. */
  limit: number | null;
}

const limited = ({ window, limit }: Room) => limit !== null && window !== null && limit < window;

/** Each kind at least a square; together as many as what is used takes, so nothing moves when they are told apart. */
export function makeupCells(slices: readonly Slice[], room: Room): Cell[] {
  const { used, window } = room;
  const per = (window ?? used) / CELLS;
  const taken = Math.min(CELLS, Math.max(1, slices.length, window === null ? CELLS : Math.round(used / per)));
  const cells: Cell[] =
    slices.length === 0
      ? Array<Cell>(taken).fill('wait')
      : squares(slices, taken).flatMap((count, i) => Array<Cell>(count).fill(slices[i]!.kind));
  const far = limited(room) ? Math.round(room.limit! / per) : CELLS;
  while (cells.length < CELLS) cells.push(cells.length < far ? 'free' : 'far');
  return cells;
}

/** `count` shared out by size, one to each at the least. */
function squares(slices: readonly Slice[], count: number): number[] {
  const all = sum(slices);
  const exact = slices.map(({ tokens }) => (tokens / all) * count);
  const given = exact.map((share) => Math.max(1, Math.floor(share)));
  let left = count - given.reduce((a, b) => a + b, 0);
  while (left !== 0) {
    const step = Math.sign(left);
    let to = -1;
    given.forEach((held, i) => {
      if (step < 0 && held === 1) return;
      if (to < 0 || (exact[i]! - held) * step > (exact[to]! - given[to]!) * step) to = i;
    });
    given[to]! += step;
    left -= step;
  }
  return given;
}

/** What the squares are, only those that are drawn. */
export function cellsLegend(cells: readonly Cell[], room: Room, last: boolean): { cell?: Cell; words: string }[] {
  const per = tokenWords(Math.round((room.window ?? room.used) / CELLS)).replace('.0K', 'K');
  const lines: { cell?: Cell; words: string }[] = [
    {
      words: `一格 ${per} token${room.window === null ? '。不知道窗口多大，只画已用的' : `，共 ${windowWords(room.window)}`}`,
    },
  ];
  if (cells.includes('free')) lines.push({ cell: 'free', words: last ? '没有用到' : '还能用' });
  if (cells.includes('far') && room.limit !== null) {
    const limit = room.limit % 1000 ? room.limit.toLocaleString('en-US') : windowWords(room.limit);
    lines.push({ cell: 'far', words: `满 ${limit} 就自动换会话，后面的用不上` });
  }
  return lines;
}

// ---- names ----

export interface NamedTokens {
  name: string;
  /** Whose it is, after the name. */
  note?: string;
  tokens: number;
}

/** A total alone has no `lines`. */
export interface ToolGroup {
  title: string;
  tokens: number;
  lines: NamedTokens[];
}

const OURS = 'coordinator';
/** agy puts one underscore between them, so where another server's name ends cannot be told. */
const AGY_OURS = new RegExp(`^mcp_(${OURS})_(.+)$`);

/** An MCP tool's own name, and whose it is; any other name as it is. */
export function toolName(name: string): { name: string; by?: string } {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? AGY_OURS.exec(name) ?? [];
  return server && tool ? { name: tool, by: server === OURS ? 'Vibench' : server } : { name };
}

const lines = (parts: readonly ContextStartPart[]): NamedTokens[] =>
  largestFirst(parts).map(({ name, tokens }) => ({ name: toolName(name).name, tokens }));

/** The tools it always has, by where they come from. */
export function toolGroups(makeup: Makeup): ToolGroup[] {
  const by = new Map<string, ContextStartPart[]>();
  const totals = new Map<string, number>();
  for (const part of loadedOf(makeup, 'tools')) {
    const { by: server } = toolName(part.name);
    if (server) by.set(server, [...(by.get(server) ?? []), part]);
    else totals.set(part.name, (totals.get(part.name) ?? 0) + part.tokens);
  }
  const total = (name: string, title: string): ToolGroup[] => {
    const tokens = totals.get(name);
    totals.delete(name);
    return tokens ? [{ title, tokens, lines: [] }] : [];
  };
  const group = (server: string, title: string): ToolGroup[] => {
    const parts = by.get(server);
    by.delete(server);
    if (!parts) return [];
    return [
      { title: parts.length > 3 ? `${title} ${parts.length} 个` : title, tokens: sum(parts), lines: lines(parts) },
    ];
  };
  const own = total('system_tools', `${agentLabel(makeup.agent)} 自带的`);
  const ours = group('Vibench', 'Vibench 的');
  const connected = largestFirst([...by.keys()].flatMap((server) => group(server, `${server} 的（你接的 MCP）`)));
  return [
    ...own,
    ...ours,
    ...connected,
    ...total('mcp_tools', 'MCP 的，合计'),
    ...total('mcp_instructions', 'MCP 的使用说明'),
    ...[...totals].map(([title, tokens]) => ({ title, tokens, lines: [] })),
  ];
}

/** What takes room at its first use only: tools by name, then the totals. */
export function laterTools(makeup: Makeup): { tools: NamedTokens[]; totals: NamedTokens[] } {
  const parts = makeup.start.parts.filter((part) => !part.loaded && part.tokens > 0);
  const TOTALS: Record<string, string> = {
    system_tools_deferred: `${agentLabel(makeup.agent)} 自带的，合计`,
    mcp_tools_deferred: 'MCP 的，合计',
  };
  const isTotal = ({ name }: ContextStartPart) => Object.hasOwn(TOTALS, name);
  return {
    tools: largestFirst(parts.filter((part) => !isTotal(part))).map((part) => {
      const { name, by } = toolName(part.name);
      return { name, ...(by && by !== 'Vibench' && { note: by }), tokens: part.tokens };
    }),
    totals: parts.filter(isTotal).map(({ name, tokens }) => ({ name: TOTALS[name]!, tokens })),
  };
}

export function projectParts(makeup: Makeup, role: SessionRole): NamedTokens[] {
  const NAMES: Record<string, string> = {
    memory_files: '你的说明和记忆，合计',
    skills: '技能的列表',
    custom_agents: '子 Agent 的列表',
    other_instructions: role === 'router' ? '其他说明' : '其他说明，如 AGENTS.md',
  };
  return largestFirst(loadedOf(makeup, 'instructions')).map(({ name, tokens }) => ({
    name: Object.hasOwn(NAMES, name) ? NAMES[name]! : name.replace(/^\/(?:(?:Users|home)\/[^/]+|root)(?=\/)/, '~'),
    tokens,
  }));
}

/** A long list begins with its largest five. */
export function longList<T extends { tokens: number }>(all: readonly T[]): { shown: readonly T[]; more?: string } {
  if (all.length <= 6) return { shown: all };
  const rest = all.slice(5);
  return { shown: all.slice(0, 5), more: `再看 ${rest.length} 个，合计 ${tokenWords(sum(rest))}` };
}

// ---- what the tools returned ----

export interface ReturnedRow {
  /** Stays with the tool, wherever it comes to stand. */
  id: string;
  name: string;
  by?: string;
  calls: number;
  tokens: number;
  /** The largest calls of one tool, under their heading. */
  largest?: { title: string; calls: { text: string; tokens: number }[] };
  /** The tools this row stands for. */
  rest?: (NamedTokens & { calls: number })[];
}

/** Without arguments some Agents give the call's empty object. */
const callText = (text: string) => (/^(?:|\{\s*\}|null)$/.test(text.trim()) ? '没有参数' : text);

/** The first four and the rest in one row; a fifth alone is its own. */
export function returnedRows(tools: readonly ContextToolReturns[]): ReturnedRow[] {
  const some = tools.filter(({ tokens }) => tokens > 0);
  const row = ({ name, calls, tokens, largest }: ContextToolReturns): ReturnedRow => ({
    id: `call:${name}`,
    ...toolName(name),
    calls,
    tokens,
    largest: {
      title: calls > largest.length ? `最大的 ${largest.length} 次` : '每一次',
      calls: largest.map(({ text, tokens }) => ({ text: callText(text), tokens })),
    },
  });
  if (some.length <= 5) return some.map(row);
  const rest = some.slice(4);
  return [
    ...some.slice(0, 4).map(row),
    {
      id: 'rest',
      name: `其余 ${rest.length} 种`,
      calls: rest.reduce((n, { calls }) => n + calls, 0),
      tokens: sum(rest),
      rest: rest.map(({ name, calls, tokens }) => {
        const { by, ...tool } = toolName(name);
        return { ...tool, ...(by && { note: by }), calls, tokens };
      }),
    },
  ];
}

// ---- nothing to count ----

export type NoMakeup = Exclude<ContextMakeup['state'], 'available'>;

/** The read may go another way the next time: what was read before it still stands. */
export const passing = (state: ContextMakeup['state']) =>
  state === 'offline' || state === 'timeout' || state === 'failed';

export interface NothingWords {
  title: string;
  text: string;
  /** Reading again may help. */
  again?: true;
}

const UNREAD = '明细没有读出来';

/** Why there are no parts. `total`: the card has how much is used. */
export function nothingWords(
  { state, device: { name: device }, agent }: Pick<ContextMakeup, 'device' | 'agent'> & { state: NoMakeup },
  { total, last }: { total: boolean; last: boolean },
): NothingWords {
  const next = last ? '这条会话已经结束，不会再有了。' : '它下一次回应以后就会显示。';
  switch (state) {
    case 'offline':
      return { title: `连不上 ${device}`, text: `明细存在 ${device} 上，它连上以后会自动显示。` };
    case 'expired':
      return { title: '明细已经清理', text: '会话结束 7 天后只保留总数。' };
    case 'empty':
      return { title: last ? '没有读数' : '还没有读数', text: next };
    case 'compacted':
      return { title: last ? '压缩完以后没有读数' : '刚压缩完，还没有新的读数', text: next };
    case 'missing':
      return {
        title: `${device} 上找不到这条会话`,
        text: `它的记录不在这台设备上了${total ? '，只剩总数' : ''}。`,
      };
    case 'unsupported':
      return { title: '看不到明细', text: `Vibench 还不能给 ${agentLabel(agent)} 的会话分类。` };
    case 'timeout':
      return { title: UNREAD, text: `${device} 没有及时回答。`, again: true };
    case 'failed':
      return { title: UNREAD, text: `${device} 上的会话记录读不出来。`, again: true };
  }
}

/** The request itself did not come through. */
export const unreadWords = (why: string): NothingWords => ({
  title: UNREAD,
  text: `${why.replace(/。$/, '')}。`,
  again: true,
});

// ---- reading ----

/** Between the beginnings of two reads. */
export const READ_GAP_MS = 5000;

export type Reading = { answer: ContextMakeup } | { error: unknown };

/**
 * Reads while the detail is open: at once, then again whenever something changed, never sooner than READ_GAP_MS
 * after the last read began and never two at a time. A read that fails, or finds the device away, leaves what was
 * read before it.
 */
export class MakeupReader {
  private held: Reading | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private began = -Infinity;
  private reading = false;
  private changedSince = false;
  private readonly abort = new AbortController();

  constructor(
    private readonly read: (signal: AbortSignal) => Promise<ContextMakeup>,
    private readonly show: (reading: Reading | undefined) => void,
  ) {
    this.start();
  }

  /** What it counts may be another now. */
  changed(): void {
    if (this.reading) this.changedSince = true;
    else this.timer ??= setTimeout(() => this.start(), Math.max(0, this.began + READ_GAP_MS - Date.now()));
  }

  /** The user asks: at once, with nothing of the last read. */
  again(): void {
    if (this.reading) return;
    this.held = undefined;
    this.show(undefined);
    this.start();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.abort.abort();
  }

  private start(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.began = Date.now();
    this.reading = true;
    this.changedSince = false;
    this.read(this.abort.signal).then(
      (answer) => this.done({ answer }),
      (error: unknown) => this.done({ error }),
    );
  }

  private done(next: Reading): void {
    if (this.abort.signal.aborted) return;
    this.reading = false;
    const stands = this.held && 'answer' in this.held && !passing(this.held.answer.state);
    if (!(stands && ('error' in next || passing(next.answer.state)))) {
      this.held = next;
      this.show(next);
    }
    if (this.changedSince) this.changed();
  }
}
