import { describe, expect, it } from 'vitest';
import type { DeviceProcess, MonitorPoint } from '../src/lib/api/types.ts';
import {
  byCpu,
  chartClock,
  chartRuns,
  cpuText,
  formatBytes,
  gapText,
  peak,
  pressureText,
  processSummaryText,
  unattributedReasonText,
  updatedText,
} from '../src/lib/monitor.ts';

// What the device page says about its processes, resources and charts (kb/plans/2026-11-15-idle-reclaim-
// and-process-monitor/process-monitor.md, PRD 功能与交互): sizes, a session's state, the summary of the
// devices list, and where a chart's lines break.

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const MINUTE = 60_000;
const T0 = Date.parse('2026-11-15T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function point(minutes: number, changes: Partial<MonitorPoint> = {}): MonitorPoint {
  return {
    at: iso(T0 + minutes * MINUTE),
    working: 1,
    idle: 0,
    unattributed: 0,
    agentRssBytes: 0,
    load1: 1,
    cpuCount: 10,
    ...changes,
  };
}

describe('字节数', () => {
  it('不到 1 MB 写 KB，不到 1 GB 写整数 MB，GB 到 10 以下带一位小数', () => {
    expect(formatBytes(300 * 1024)).toBe('300 KB');
    expect(formatBytes(512 * MB)).toBe('512 MB');
    expect(formatBytes(1.24 * GB)).toBe('1.2 GB');
    expect(formatBytes(28.6 * GB)).toBe('29 GB');
    expect(formatBytes(0)).toBe('0 KB');
  });
});

describe('设备列表的摘要', () => {
  it('N 个进程 · 合计内存；没有进程时说没有', () => {
    expect(processSummaryText({ count: 3, rssBytes: 1.5 * GB, unattributed: 0 })).toBe('3 个进程 · 1.5 GB');
    expect(processSummaryText({ count: 0, rssBytes: 0, unattributed: 2 })).toBe('没有 Agent 进程');
  });
});

describe('会话进程的顺序', () => {
  it('CPU 从高到低；一样时内存大的在前；还没有数的排在最后，它们之间按内存', () => {
    const row = (pid: number, cpuPercent: number | null, rssBytes: number) =>
      ({ pid, cpuPercent, rssBytes }) as DeviceProcess;
    const rows = [
      row(1, null, 100),
      row(2, 0, 900),
      row(3, 320, 50),
      row(4, null, 800),
      row(5, 12.5, 700),
      row(6, 0, 950),
    ];
    expect([...rows].sort(byCpu).map(({ pid }) => pid)).toEqual([3, 5, 6, 2, 4, 1]);
  });
});

describe('其余的说法', () => {
  it('CPU 第一次采样没有值；内存压力三档，不知道的原样', () => {
    expect(cpuText(null)).toBe('—');
    expect(cpuText(4.46)).toBe('4.5%');
    expect(cpuText(123)).toBe('123%');
    expect(pressureText('normal')).toBe('正常');
    expect(pressureText('warn')).toBe('警告');
    expect(pressureText('critical')).toBe('严重');
    expect(pressureText(null)).toBe('未知');
    expect(pressureText('odd' as never)).toBe('odd');
  });

  it('未归属的原因', () => {
    expect(unattributedReasonText('session_not_alive')).toBe('会话已经不在运行');
    expect(unattributedReasonText('leftover')).toBe('退出的 Agent 留下的');
  });

  it('更新于多久以前', () => {
    expect(updatedText(iso(T0 - 2000), T0)).toBe('刚刚更新');
    expect(updatedText(iso(T0 - 25_000), T0)).toBe('更新于 25 秒前');
    expect(updatedText(iso(T0 - 7 * MINUTE), T0)).toBe('更新于 7 分钟前');
  });
});

describe('曲线', () => {
  const bucket = 5 * MINUTE;

  it('相邻的桶连成一段', () => {
    const points = [point(0), point(5), point(10)];
    expect(chartRuns(points, [], bucket)).toEqual([points]);
  });

  it('中间少了一整桶就断开', () => {
    const points = [point(0), point(5), point(15), point(20)];
    expect(chartRuns(points, [], bucket)).toEqual([points.slice(0, 2), points.slice(2)]);
  });

  it('桶都在、但其中有断口（几分钟没有采样）：从断口开始的那个桶之后断开', () => {
    const points = [point(0), point(5), point(10)];
    const gaps = [{ from: iso(T0 + 7 * MINUTE), to: iso(T0 + 9 * MINUTE) }];
    expect(chartRuns(points, gaps, bucket)).toEqual([points.slice(0, 2), points.slice(2)]);
  });

  it('没有点就没有段', () => {
    expect(chartRuns([], [], bucket)).toEqual([]);
  });

  it('断口写明是哪天：同一天只写一次日子，跨天两头都写', () => {
    const at = (day: number, hours: number, minutes: number) => new Date(2026, 10, day, hours, minutes).toISOString();
    const now = new Date(2026, 10, 15, 12, 0).getTime();
    expect(gapText({ from: at(15, 10, 43), to: at(15, 11, 13) }, now)).toBe('今天 10:43 到 11:13');
    expect(gapText({ from: at(14, 23, 50), to: at(15, 8, 2) }, now)).toBe('昨天 23:50 到 今天 08:02');
    expect(gapText({ from: at(11, 9, 0), to: at(11, 9, 30) }, now)).toBe('11月11日 09:00 到 09:30');
  });

  it('24 小时图的时刻：今天的只写时刻，不在今天的带上日子，横轴不会看着像倒着走', () => {
    const at = (day: number, hours: number, minutes: number) => new Date(2026, 10, day, hours, minutes).getTime();
    const now = at(15, 14, 47);
    expect(chartClock(at(15, 2, 47), now)).toBe('02:47');
    expect(chartClock(at(14, 14, 47), now)).toBe('昨天 14:47');
    expect(chartClock(at(15, 0, 0), now)).toBe('00:00');
    expect(chartClock(at(14, 23, 59), now)).toBe('昨天 23:59');
  });

  it('最大值：没有点时是 null', () => {
    expect(peak([point(0, { load1: 2 }), point(5, { load1: 6.5 })], (p) => p.load1)).toBe(6.5);
    expect(peak([], (p) => p.load1)).toBeNull();
  });
});
