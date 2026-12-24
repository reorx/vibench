import { describe, expect, it, vi } from 'vitest';
import { type Reloader, reloadOnce } from '../src/lib/connection/reload.ts';
import { VersionGate } from '../src/lib/connection/version-gate.ts';
import { createUnsavedEdits } from '../src/lib/unsaved-edits.ts';
import { createUpdateMarks, UPDATE_MARKS_KEY } from '../src/lib/update-marks.ts';

// What a page keeps of updates and asks before it reloads (kb/plans/2026-12-23-in-app-update/pages.md W8, W10): the
// answers of this browser, the edits a reload would lose, and the 503 of a Mac that is trying a new version.

function browser(entries: [string, string][] = []) {
  const map = new Map(entries);
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe('这个浏览器答过什么', () => {
  it('记在一条里，别的标签页跟着，再打开还在', () => {
    const kept = browser();
    const [here, other] = [createUpdateMarks(() => kept), createUpdateMarks(() => kept)];
    const told = vi.fn();
    other.watch(told);
    here.answered('1.4.0@1');
    here.dismissed('1.3.9');
    here.shut('run-1');
    expect(other.marks.asked).toBeNull();
    other.follow({ key: UPDATE_MARKS_KEY });
    const all = { asked: '1.4.0@1', dismissed: ['1.3.9'], seen: '1.3.9', shut: 'run-1' };
    expect([other.marks, createUpdateMarks(() => kept).marks]).toEqual([all, all]);
    expect(told).toHaveBeenCalledTimes(1);
    other.follow({ key: 'vibench.theme' });
    expect(told).toHaveBeenCalledTimes(1);
    expect(kept.map.size).toBe(1);
  });

  it('没处理完的只在这个标签页收起', () => {
    const kept = browser();
    const here = createUpdateMarks(() => kept);
    here.shut('stuck-1', true);
    expect([here.marks.shut, createUpdateMarks(() => kept).marks.shut]).toEqual(['stuck-1', null]);
    // Another answer after it does not write it down either.
    here.seen('1.4.0');
    expect([here.marks.shut, createUpdateMarks(() => kept).marks]).toEqual([
      'stuck-1',
      { asked: null, dismissed: [], seen: '1.4.0', shut: null },
    ]);
  });

  it('只留最近收起的几版；同一个对象在没变时不换', () => {
    const marks = createUpdateMarks(() => browser());
    for (let patch = 0; patch < 12; patch += 1) marks.dismissed(`1.4.${patch}`);
    marks.dismissed('1.4.9');
    expect(marks.marks.dismissed).toEqual(['1.4.9', ...[11, 10, 8, 7, 6, 5, 4].map((patch) => `1.4.${patch}`)]);
    const held = marks.marks;
    marks.seen('1.4.9');
    expect(marks.marks).toBe(held);
  });

  it('存储不能用、内容坏了时照常用', () => {
    const refusing = createUpdateMarks(() => {
      throw new Error('denied');
    });
    refusing.answered('1.4.0@1');
    expect(refusing.marks.asked).toBe('1.4.0@1');
    for (const text of ['', 'null', '7', '{"asked":3,"dismissed":"1.4.0"}', '{"dismissed":[1,"1.4.0"]}']) {
      const { marks } = createUpdateMarks(() => browser([[UPDATE_MARKS_KEY, text]]));
      expect([marks.asked, marks.dismissed.length <= 1, marks.seen, marks.shut]).toEqual([null, true, null, null]);
    }
  });
});

describe('没保存的改动', () => {
  it('有改动时写「修改」，只有提示词时写「提示词」，都没有就没有', () => {
    const edits = createUnsavedEdits();
    const told = vi.fn();
    edits.watch(told);
    const endPrompt = edits.hold('prompt');
    const endOther = edits.hold('prompt');
    expect(edits.current).toBe('prompt');
    const endName = edits.hold('edit');
    expect(edits.current).toBe('edit');
    endName();
    endOther();
    endOther();
    expect(edits.current).toBe('prompt');
    endPrompt();
    expect(edits.current).toBeUndefined();
    expect(told).toHaveBeenCalledTimes(6);
  });
});

describe('版本变了要刷新', () => {
  const target = { apiVersion: 198, tunnelVersion: 1, hostId: 'h1', relayOrigin: 'https://relay.test' };
  const reloaderWith = (changes: Partial<Reloader>) => {
    const reload = vi.fn();
    const flushDrafts = vi.fn(() => true);
    const marks = browser();
    return { reload, flushDrafts, marks, reloader: { marks, build: 'old', flushDrafts, reload, ...changes } };
  };

  it('有没保存的改动时不刷新，也不算刷新过；保存后照常', () => {
    const unsaved = createUnsavedEdits();
    const { reload, marks, flushDrafts, reloader } = reloaderWith({ unsaved });
    const end = unsaved.hold('prompt');
    expect(reloadOnce(target, reloader)).toBe('unsaved');
    expect([reload.mock.calls.length, flushDrafts.mock.calls.length, marks.map.size]).toEqual([0, 0, 0]);
    end();
    expect(reloadOnce(target, reloader)).toBe('reloading');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('Mac 正在试新版本', () => {
  const gate = (status: number, body: unknown) =>
    new VersionGate({ fetch: async () => new Response(JSON.stringify(body), { status }) });

  it('只有它自己的 503 算「正在更新」，别的 5xx 是连不上', async () => {
    const updating = { error: { code: 'updating', message: 'Vibench 正在更新，稍后再试' } };
    expect(await gate(503, updating).check()).toEqual({ status: 'offline', updating: true });
    expect(await gate(503, { error: { code: 'halted' } }).check()).toEqual({ status: 'offline' });
    expect(await gate(502, updating).check()).toEqual({ status: 'offline' });
    expect(await gate(503, 'Bad gateway').check()).toEqual({ status: 'offline' });
  });
});
