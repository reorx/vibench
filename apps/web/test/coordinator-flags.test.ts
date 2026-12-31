import { expect, it } from 'vitest';
import {
  flagStatus,
  flagWaits,
  handledWords,
  NOTE_HINT,
  reportedLine,
  reportedRow,
} from '../src/lib/coordinator-flags.ts';
import { flag } from '../src/storybook/coordinator/build.ts';

// What a Flag is called where it stands, and once the user reported it as handled
// (kb/plans/2026-12-24-flag-handled/index.md 功能 4).

const today = new Date(2026, 11, 24, 18, 0);
const at = new Date(2026, 11, 24, 16, 2).toISOString();
const sent = { entry: 8, at, checking: false };
const checking = { entry: 8, at, checking: true };

it('标题旁的状态：报告过的不再写「挡着工作」或「未关闭」，关闭的照旧', () => {
  expect(flagStatus(flag(1, '试一次', { blocking: true }))).toBe('挡着工作');
  expect(flagStatus(flag(1, '试一次'))).toBe('未关闭');
  expect(flagStatus(flag(1, '试一次', { blocking: true, reported: sent }))).toBe('已报告处理');
  expect(flagStatus(flag(1, '试一次', { reported: checking }))).toBe('已报告处理');
  expect(flagStatus(flag(1, '试一次', { blocking: true, status: 'closed' }))).toBe('已关闭');
});

it('等用户的只有开着、现在能做、没有搁置或报告过的', () => {
  expect(flagWaits(flag(1, '试一次', { blocking: true }))).toBe(true);
  expect(flagWaits(flag(1, '试一次'))).toBe(false);
  expect(flagWaits(flag(1, '试一次', { blocking: false, canActSince: at }))).toBe(true);
  expect(flagWaits(flag(1, '试一次', { blocking: true, canActSince: null }))).toBe(false);
  const later = flag(1, '试一次', { blocking: true, shelved: { entry: 9, at } });
  expect(flagWaits(later)).toBe(false);
  expect(flagStatus(later)).toBe('挡着工作');
  expect(flagWaits(flag(1, '试一次', { blocking: true, status: 'closed' }))).toBe(false);
  expect(flagWaits(flag(1, '试一次', { blocking: true, reported: sent }))).toBe(false);
  expect(flagWaits(flag(1, '试一次', { blocking: true, reported: checking }))).toBe(false);
});

it('报告以后等谁：左栏一行，详情底部带时间，隔天写上哪天', () => {
  expect(reportedRow(sent)).toBe('已报告处理 · 等 Coordinator 确认');
  expect(reportedRow(checking)).toBe('已报告处理 · Coordinator 正在验证');
  expect(reportedLine(sent, today)).toBe('16:02 报告了已处理，等 Coordinator 确认');
  expect(reportedLine(checking, today)).toBe('16:02 报告了已处理，Coordinator 正在验证');
  expect(reportedLine(sent, new Date(2026, 11, 25, 9, 0))).toBe('昨天 16:02 报告了已处理，等 Coordinator 确认');
});

it('消息的第一行，和不写附言时会带上的那一句', () => {
  expect(handledWords({ flag: 'F13', title: '各试一次 **新查看器**' })).toBe('已处理 F13 各试一次 **新查看器**');
  expect(NOTE_HINT).toBe('附言（可选），不写就发：请先验证一下，再决定要不要关');
});
