import { describe, expect, it } from 'vitest';
import { autopilotMarks, homeAgo, homeIndicator, routerWaitTitle } from '../src/lib/coordinator-home.ts';

// Local times: the lists read days the way the user's clock does.
const NOW = new Date(2026, 11, 3, 16, 0);
const at = (hour: number, minute = 0, day = 3) => new Date(2026, 11, day, hour, minute).toISOString();

describe('homeAgo：右边多久以前', () => {
  it('今天写多久，昨天写「昨天」，更早写日期', () => {
    expect(homeAgo(at(15, 21), NOW)).toBe('39m');
    expect(homeAgo(at(13, 15), NOW)).toBe('2h45m');
    expect(homeAgo(at(22, 0, 2), NOW)).toBe('昨天');
    expect(homeAgo(at(10, 0, 1), NOW)).toBe('12月1日');
  });
});

describe('一条 Coordinator 的图标和「等你」', () => {
  it('挡路的是琥珀色的「等你 N」，Router 要人管是红色的，红色优先；都没有就看有没有在工作', () => {
    expect(homeIndicator(null, 2, 1)).toEqual({ icon: 'waiting_user', wait: { text: '等你 2', tone: 'amber' } });
    const stopped = routerWaitTitle({ state: 'stopped', reason: null });
    expect(homeIndicator(stopped, 2, 1)).toEqual({
      icon: 'error',
      wait: { text: 'Coordinator 停下了', tone: 'red' },
    });
    expect(routerWaitTitle({ state: 'waiting', reason: null })).toBe('Coordinator 在等额度');
    expect(homeIndicator(null, 0, 1)).toEqual({ icon: 'working', wait: null });
    expect(homeIndicator(null, 0, 0)).toEqual({ icon: 'idle', wait: null });
  });

  it('开着 autopilot 有标记，deputy 定了没看过的写几题；关着的什么都不多', () => {
    expect(autopilotMarks({ autopilot: true, deputyUnseen: 4 })).toEqual(['deputy 定了 4 题', 'autopilot']);
    expect(autopilotMarks({ autopilot: true, deputyUnseen: 0 })).toEqual(['autopilot']);
    // Turned off with some not looked at.
    expect(autopilotMarks({ autopilot: false, deputyUnseen: 1 })).toEqual(['deputy 定了 1 题']);
    expect(autopilotMarks({ autopilot: false, deputyUnseen: null })).toEqual([]);
  });
});
