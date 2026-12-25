import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api/client.ts';
import {
  draftAfter,
  draftDirty,
  draftInput,
  draftPlace,
  draftProblem,
  guidelinesFailure,
  guidelinesFull,
  newGuideline,
  openGuideline,
  removalInput,
} from '../src/lib/own-guidelines.ts';

// 标题设置里这个 Coordinator 自己的 Guidelines（kb/plans/2026-12-24-autopilot/guidelines.md）：写了一半的那条在列表变了
// 以后算哪一条、保存交什么、说什么。

const LINES = ['甲', '乙', '丙'];
const written = (draft: ReturnType<typeof newGuideline>, text: string) => ({ ...draft, text });

describe('保存交的列表', () => {
  it('加在末尾，改只换那一条，去掉只少那一条', () => {
    expect(draftInput(LINES, written(newGuideline(LINES), ' 丁\n'))).toEqual({
      lines: [...LINES, ' 丁\n'],
      was: LINES,
    });
    expect(draftInput(LINES, written(openGuideline(LINES, 2), '乙乙'))).toEqual({
      lines: ['甲', '乙乙', '丙'],
      was: LINES,
    });
    expect(removalInput(LINES, 1)).toEqual({ lines: ['乙', '丙'], was: LINES });
  });

  it('别处改过：先交开始写时的列表，被拒绝以后按显示的来，改的那条挪了位置也认得', () => {
    const draft = written(openGuideline(LINES, 2), '乙乙');
    const now = ['乙', '丙', '丁'];
    expect(draftInput(now, draft)).toEqual({ lines: ['甲', '乙乙', '丙'], was: LINES });
    const refused = { ...draft, was: null };
    expect(draftPlace(now, refused)).toBe(1);
    expect(draftInput(now, refused)).toEqual({ lines: ['乙乙', '丙', '丁'], was: now });
    // 那一条已经不在了：加在末尾，不盖掉别的。
    const gone = ['甲', '别处改的', '丙'];
    expect(draftPlace(gone, refused)).toBeNull();
    expect(draftInput(gone, refused)).toEqual({ lines: [...gone, '乙乙'], was: gone });
  });

  it('自己去掉别的一条不算别处改过；别处先改过的仍然算', () => {
    const draft = written(openGuideline(LINES, 3), '丙丙');
    const after = draftAfter(draft, removalInput(LINES, 1))!;
    expect(draftInput(['乙', '丙'], after)).toEqual({ lines: ['乙', '丙丙'], was: ['乙', '丙'] });
    expect(draftAfter(draft, removalInput(['甲', '丙'], 1))).toBe(draft);
    expect(draftAfter(null, removalInput(LINES, 1))).toBeNull();
  });
});

it('没动过的不算写了一半', () => {
  expect(draftDirty(null)).toBe(false);
  expect(draftDirty(newGuideline(LINES))).toBe(false);
  expect(draftDirty(openGuideline(LINES, 1))).toBe(false);
  expect(draftDirty(written(openGuideline(LINES, 1), '甲 '))).toBe(true);
});

it('满了和太长写明差多少', () => {
  const full = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 条`);
  expect(guidelinesFull(full.slice(1))).toBeNull();
  expect(guidelinesFull(full)).toBe('已经有 20 条，先去掉一条再加');
  expect(draftProblem(full, written(openGuideline(full, 20), '改过'))).toBeNull();
  // 写的时候别处加满了。
  expect(draftProblem(full, { ...written(newGuideline([]), '新的'), was: null })).toBe('已经有 20 条，先去掉一条再加');
  expect(draftProblem(LINES, written(newGuideline(LINES), '😀'.repeat(3_997)))).toBeNull();
  expect(draftProblem(LINES, written(newGuideline(LINES), '😀'.repeat(5_000)))).toBe(
    '所有条目一共最多 4,000 字，现在多了 1,003 字',
  );
  expect(draftProblem(LINES, written(newGuideline(LINES), ' '))).toBeNull();
});

it('没保存成写明原因，写的还在', () => {
  const changed = new ApiError(409, 'guidelines_changed', '这些 Guidelines 刚在别处改过');
  expect(guidelinesFailure(changed, 'save')).toBe('刚在别处改过，已经显示最新的。你写的还在，看过再保存');
  expect(guidelinesFailure(changed, 'save', true)).toBe(
    '刚在别处改过，已经显示最新的。你改的那一条已经不在了，你写的还在，保存会加在末尾',
  );
  expect(guidelinesFailure(changed, 'remove')).toBe('刚在别处改过，已经显示最新的。还要去掉的话，再点一次');
  expect(guidelinesFailure(new ApiError(503, 'dispatcher_offline', '设备离线'), 'save')).toBe(
    '改 Guidelines 没成功：设备离线',
  );
});
