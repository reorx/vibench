// What a bench found, as JSON and as text. No title, no words of the user's and no id is in it.
import { type Opened, type Typed, type Visited, median } from './measure.ts';
import type { Switches } from './visits.ts';
import type { Request } from './page.ts';
import type { RenderRow } from './renders.ts';

export type GroupName = 'desk' | 'phone' | 'relay';
/** `new` is this checkout, or the only side; `old` is what it is compared with. */
export type SideName = 'old' | 'new';

export const GROUP_WORDS: Record<GroupName, string> = {
  desk: '桌面',
  phone: '手机条件（CPU 慢 4 倍，有网络延迟）',
  relay: '手机条件，经中转的托管页面',
};

export interface OpenedPage {
  /** `home`, or the label of a Coordinator. */
  page: string;
  /** `first`: nothing cached. `again`: the page's files are cached. */
  cache: 'first' | 'again';
  runs: Opened[];
  /** The API requests of the last run, in order. */
  requests: Request[];
}

export interface RenderScene {
  scene: string;
  rows: RenderRow[];
  memory: { step: number; elements: number; listeners: number; heapBytes: number }[];
}

export interface SideReport {
  opened: OpenedPage[];
  visited: Visited[];
  switches?: Switches[];
  typed: Typed[];
  renders?: RenderScene[];
}

export interface GroupReport {
  group: GroupName;
  /** How often each step was measured; the first opening over a slow connection only once. */
  runs: number;
  /** How long measuring took, without building and starting. */
  tookMs: number;
  /** The smallest share of a core a program got before one of the rounds, in percent (ENOUGH_CORE_PERCENT). */
  corePercent: number;
  sides: Partial<Record<SideName, SideReport>>;
}

export interface BenchReport {
  at: string;
  /** What was asked for with --compare. */
  compare: string | null;
  delayMs: number;
  coordinators: { label: string; workers: number; entries: number }[];
  groups: GroupReport[];
}

/** With less than this of a core, the times on the clock are this Mac's more than the page's. */
export const ENOUGH_CORE_PERCENT = 80;

interface Line {
  name: string;
  values: Partial<Record<SideName, number[]>>;
  unit: 'ms' | 'kb' | 'count';
}

const CACHE_WORDS = { first: '第一次打开', again: '再次打开' };
const STEP_WORDS = {
  open: '首页点开大的 Coordinator',
  back: '马上返回首页',
  again: '再点开一次',
  away: '离开 6 分钟后回首页',
};
const PAGE_WORDS: Record<string, string> = { home: '首页', big: '大的 Coordinator', small: '小的 Coordinator' };

/** Every number of a group, per side: the rows of both the plain table and the comparison. */
export function linesOf({ sides }: GroupReport): Line[] {
  const both = Object.entries(sides) as [SideName, SideReport][];
  const line = (name: string, unit: Line['unit'], values: (side: SideReport) => number[]): Line => ({
    name,
    unit,
    values: Object.fromEntries(both.map(([side, report]) => [side, values(report)])),
  });
  const [, first] = both[0]!;
  const lines = first.opened.flatMap(({ page, cache }) => {
    const of = (value: (run: Opened) => number) => (side: SideReport) =>
      side.opened.find((other) => other.page === page && other.cache === cache)!.runs.map(value);
    const name = `${CACHE_WORDS[cache]}${PAGE_WORDS[page]}`;
    return [
      line(
        `${name}：内容出现`,
        'ms',
        of((run) => run.contentMs),
      ),
      line(
        `  首次绘制`,
        'ms',
        of((run) => run.paintMs),
      ),
      line(
        `  主线程 CPU`,
        'ms',
        of((run) => run.cpuMs),
      ),
      line(
        `  长任务合计`,
        'ms',
        of((run) => run.longMs),
      ),
      line(
        `  最长一次`,
        'ms',
        of((run) => run.longestMs),
      ),
      line(
        `  元素，内容出现时`,
        'count',
        of((run) => run.elementsShown),
      ),
      line(
        `  元素，稳定后`,
        'count',
        of((run) => run.elements),
      ),
      line(
        `  接口请求`,
        'count',
        of((run) => run.apiRequests),
      ),
      line(
        `  接口数据，解压后`,
        'kb',
        of((run) => run.apiBytes),
      ),
      line(
        `  接口数据，线上`,
        'kb',
        of((run) => run.apiWireBytes),
      ),
      line(
        `  页面文件，线上`,
        'kb',
        of((run) => run.fileBytes),
      ),
    ];
  });
  if (first.visited.length)
    lines.push(
      ...(['open', 'back', 'again', 'away'] as const).flatMap((step) => [
        line(STEP_WORDS[step], 'ms', (side) => side.visited.map((run) => run[step].ms)),
        line('  主线程 CPU', 'ms', (side) => side.visited.map((run) => run[step].cpuMs)),
        line('  接口请求', 'count', (side) => side.visited.map((run) => run[step].requests)),
      ]),
    );
  if (first.switches?.length) {
    const add = (name: string, unit: Line['unit'], read: (run: Switches) => number | undefined) => {
      const row = line(name, unit, (side) => (side.switches ?? []).flatMap((run) => read(run) ?? []));
      if (
        both.every(
          ([side, report]) => row.values[side]!.length === report.switches?.length && report.switches.length > 0,
        )
      )
        lines.push(row);
    };
    add('侧栏直切', 'ms', (run) => run.direct);
    add('读到约 500 条后从侧栏切回来', 'ms', (run) => run.history);
    for (const [key, name] of [
      ['five', '看过另外 5 个再回来'],
      ['afterGrowth', '收到 1000 条后'],
    ] as const) {
      add(name + '打字，按键到出字', 'ms', (run) => run[key]?.keyMs);
      add('  每个字的主线程 CPU', 'ms', (run) => run[key]?.cpuPerKeyMs);
    }
    for (const step of [0, 500, 1000]) {
      const point = (run: Switches) => run.growth?.find((sample) => sample.step === step);
      add((step ? '收到 ' + step + ' 条' : '接收前') + '的网页元素', 'count', (run) => point(run)?.elements);
      add('  事件监听器', 'count', (run) => point(run)?.listeners);
      add('  回收后的 JS 堆', 'kb', (run) => point(run)?.heapBytes);
    }
  }
  if (first.typed.length)
    lines.push(
      line('大的 Coordinator 里打字：按键到出字', 'ms', (side) => side.typed.map((run) => run.keyMs)),
      line('  最慢一次', 'ms', (side) => side.typed.map((run) => run.slowestKeyMs)),
      line('  每个字的主线程 CPU', 'ms', (side) => side.typed.map((run) => run.cpuPerKeyMs)),
    );
  // A relay side cannot tell what was read from what was sent, and its page's files come from the service worker.
  return lines.filter(({ values }) => Object.values(values).some((side) => side.some((value) => value > 0)));
}

export function printReport(report: BenchReport): string {
  const sizes = report.coordinators.map(({ label, workers, entries }) => {
    return `${PAGE_WORDS[label]}：${workers} 个 Worker，${entries} 条`;
  });
  return [
    sizes.join('；'),
    report.groups[0]?.sides.new?.renders
      ? '组件按自身累计用时排序。探针会影响用时，请用普通测速比较快慢。'
      : `每个数是几次里的中位数${report.compare ? `；新旧交替跑，旧 = ${report.compare}` : ''}`,
    ...report.groups.map((group) => printGroup(group, report)),
  ].join('\n');
}

function printScene({ scene, rows, memory }: RenderScene): string {
  return [
    '### ' + scene,
    rows.length
      ? table([
          ['组件', '次数', '自身 ms', '原因'],
          ...rows.map(({ name, count, selfMs, reason }) => [name, String(count), selfMs.toFixed(1), reason]),
        ])
      : '没有重画',
    ...memory.map(
      ({ step, elements, listeners, heapBytes }) =>
        `第 ${step} 步 · ${elements} 个元素 · ${listeners} 个监听 · 回收后 ${(heapBytes / 1024 ** 2).toFixed(1)} MiB`,
    ),
  ].join('\n');
}

function printGroup(group: GroupReport, { delayMs }: BenchReport): string {
  if (group.sides.new?.renders)
    return ['## ' + GROUP_WORDS[group.group], ...group.sides.new.renders.map(printScene)].join('\n\n');
  const lines = linesOf(group);
  const compared = group.sides.old !== undefined;
  const rows = lines.map(({ name, unit, values }) => {
    const [before, after] = [values.old, values.new!];
    const now = format(median(after), unit);
    const range = unit === 'ms' ? `${format(Math.min(...after), unit)}–${format(Math.max(...after), unit)}` : '';
    if (!before) return [name, now, range];
    const [was, is] = [median(before), median(after)];
    return [name, format(was, unit), now, was ? `${is >= was ? '+' : ''}${Math.round((is / was - 1) * 100)}%` : '-'];
  });
  const delay = group.group === 'desk' ? '' : `，单程延迟 ${delayMs} 毫秒`;
  return [
    '',
    `## ${GROUP_WORDS[group.group]}${delay}`,
    `量了 ${group.runs} 次，用时 ${Math.round(group.tookMs / 1000)} 秒。本机最忙时一个程序分到 ${group.corePercent}% 的一个核${
      group.corePercent < ENOUGH_CORE_PERCENT ? '：太忙，毫秒数偏大，只看主线程 CPU、请求和字节' : ''
    }`,
    '',
    table([compared ? ['', '旧', '新', '变化'] : ['', '中位', '最小–最大'], ...rows]),
    ...printRequests(group),
  ].join('\n');
}

/** The order the last reopening of each page sent its API requests in. */
function printRequests({ group, sides }: GroupReport): string[] {
  return (['old', 'new'] as const).flatMap((side) =>
    (sides[side]?.opened ?? [])
      .filter(({ cache }) => cache === 'again')
      .flatMap(({ page, requests }) => {
        // The host's log only knows what it sent.
        const relayed = group === 'relay';
        const title = `${CACHE_WORDS.again}${PAGE_WORDS[page]} 的接口请求${sides.old ? (side === 'old' ? '（旧）' : '（新）') : ''}`;
        if (!requests.length) return ['', `${title}：这份代码的 Server 不记隧道里的请求，看不到`];
        const cells = requests.map(({ method, path, at, end, body, wire }) => [
          `  ${method} ${path}`,
          `${at}`,
          end === null ? '一直开着' : `${end}`,
          ...(relayed ? [] : [format(body, 'kb')]),
          format(wire, 'kb'),
        ]);
        const heads = relayed ? ['到主机 ms', '答完 ms', '线上'] : ['发出 ms', '收完 ms', '解压后', '线上'];
        return ['', table([[title, ...heads], ...cells])];
      }),
  );
}

function format(value: number, unit: Line['unit']): string {
  if (unit === 'ms') return `${Math.round(value)} ms`;
  if (unit === 'kb') return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return String(Math.round(value));
}

/** Columns for a terminal: the first to the left, the others to the right. A Chinese character is two wide. */
function table(rows: string[][]): string {
  const width = (text: string) =>
    [...text].reduce((sum, char) => sum + (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]/.test(char) ? 2 : 1), 0);
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => width(row[column] ?? ''))));
  return rows
    .map((row) =>
      row
        .map((cell, column) => {
          const space = ' '.repeat(widths[column]! - width(cell));
          return column === 0 ? cell + space : space + cell;
        })
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}
