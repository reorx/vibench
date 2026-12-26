import type { CoordinatorReportKind } from './api/types.ts';

// What a file is to the user (kb/plans/2026-12-25-report-types/index.md): a plan, nothing of which is done yet, or a
// result, all of it done. Every place that says so has its words from here: the viewer, the left column, the
// notifications, 「等你处理」. Files without a kind are said as files. Runs in the service worker as well
// (lib/push-notice.ts): types are all it imports.

export type ReportKind = CoordinatorReportKind;

/** In the order the kinds are listed. */
export const REPORT_KINDS: Record<
  ReportKind,
  {
    name: string;
    /** Whether what it says is done, and while it waits what for. */
    stands: string;
    waits: string;
    /** What the user is asked to do with it. */
    request: string;
    /** What LGTM says of it: on the button's tip; to a page with nothing to judge; to a file nothing is said of. */
    lgtm: string;
    page: string;
    file: string;
  }
> = {
  plan: {
    name: '方案',
    stands: '还没开始做',
    waits: '等你批准',
    request: '批准',
    lgtm: '同意照它做',
    page: '。点 LGTM 是同意照这一页做',
    file: '点 LGTM 是同意照它做',
  },
  result: {
    name: '结果',
    stands: '已经做完',
    waits: '等你看',
    request: '看',
    lgtm: '认可这个结果',
    page: '，看过点 LGTM 就行',
    file: '看过点 LGTM 就行',
  },
};

export const isReportKind = (value: unknown): value is ReportKind | null =>
  value === null || value === 'plan' || value === 'result';

/** Files said together. `kind`: what they all are; null when they differ, or one has none. */
export interface Bunch {
  count: number;
  kind: ReportKind | null;
}

export function bunchOf(files: readonly { kind: ReportKind | null }[]): Bunch {
  const kind = files[0]?.kind ?? null;
  return { count: files.length, kind: files.every((file) => file.kind === kind) ? kind : null };
}

const several = (count: number) => (count > 1 ? `${count} 份` : '');

/** 「方案等你批准」, 「2 份结果等你看」, 「请你审阅 3 个文件」. */
export function waitWords({ count, kind }: Bunch): string {
  if (!kind) return `请你审阅 ${count} 个文件`;
  const { name, waits } = REPORT_KINDS[kind];
  return `${several(count)}${name}${waits}`;
}

/** 「请你批准 2 份方案」, after whoever asks. */
export function requestWords({ count, kind }: Bunch): string {
  if (!kind) return `请你审阅 ${count} 个文件`;
  const { name, request } = REPORT_KINDS[kind];
  return `请你${request} ${count} 份${name}`;
}

/** 「2 份方案还在等你批准」, said again. */
export function remindWords({ count, kind }: Bunch): string {
  if (!kind) return `${count} 个文件还在等你审阅`;
  const { name, waits } = REPORT_KINDS[kind];
  return `${several(count)}${name}还在${waits}`;
}
