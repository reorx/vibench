import { CancelledError } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { ApiError } from '../src/lib/api/client.ts';
import { createFlagReports } from '../src/lib/coordinator-flag-reports.ts';
import { flag } from '../src/storybook/coordinator/build.ts';

// The user reports a Flag as handled (kb/plans/2026-12-24-flag-handled/index.md 功能 2): what did not go stays with its
// note and why, and one report is never two messages, however often it is pressed.

const C = 'c1';
type Fault = 'ok' | 'refused' | 'lost-before' | 'lost-after' | 'changed';

/** A host as the Server is: a message sent again under its `sendId` is the first one. */
function host() {
  const written = new Map<string, { flag: string; note: string }>();
  const state = { fault: 'ok' as Fault, asked: 0, ids: 0 };
  const lost = () => new ApiError(0, 'network_error', '连不上主机');
  const reports = createFlagReports({
    newId: () => `s${(state.ids += 1)}`,
    say: async (_, n, note, sendId) => {
      state.asked += 1;
      if (state.fault === 'refused') throw new ApiError(404, 'not_found', '没有这个 Flag');
      if (state.fault === 'changed') throw new CancelledError();
      if (state.fault === 'lost-before') throw lost();
      if (!written.has(sendId)) written.set(sendId, { flag: `F${n}`, note });
      if (state.fault === 'lost-after') throw lost();
    },
  });
  return { reports, state, messages: () => [...written.values()] };
}

it('搁置重试沿用原消息，快捷搁置和取消另发且不带详情草稿', async () => {
  const { reports, state, messages } = host();
  reports.write(C, 13, '  明天再说  ');
  state.fault = 'lost-after';
  expect(await reports.send(C, 13, 'shelve')).toBe(false);
  expect(reports.get(C, 13).note).toBe('  明天再说  ');
  state.fault = 'ok';
  expect(await reports.send(C, 13, 'shelve')).toBe(true);
  expect(messages()).toEqual([{ flag: 'F13', note: '  明天再说  ' }]);
  reports.write(C, 13, '不要带走');
  state.fault = 'lost-after';
  await reports.send(C, 13, 'quick');
  state.fault = 'ok';
  await reports.send(C, 13, 42);
  expect(state.ids).toBe(3);
  expect(messages().map((m) => m.note)).toEqual(['  明天再说  ', '', '']);
  expect(reports.get(C, 13).note).toBe('不要带走');
});

describe('报告 Flag 已处理', () => {
  it('附言原样发出；发成功就清空，别的 Flag 和别的 Coordinator 的附言不动', async () => {
    const { reports, messages } = host();
    reports.write(C, 13, '  前两步过了\n**第 3 步**没做  ');
    reports.write(C, 15, '另一个');
    reports.write('c2', 13, '别处的');
    const sent = reports.send(C, 13);
    expect(reports.get(C, 13)).toMatchObject({ sending: true, failure: null });
    expect(await sent).toBe(true);
    expect(messages()).toEqual([{ flag: 'F13', note: '  前两步过了\n**第 3 步**没做  ' }]);
    expect(reports.get(C, 13)).toEqual({ note: '', sending: false, failure: null });
    expect(reports.get(C, 15).note).toBe('另一个');
    expect(reports.get('c2', 13).note).toBe('别处的');
  });

  it('正在发送时再点不再发，也改不了附言', async () => {
    const { reports, state } = host();
    reports.write(C, 13, '好了');
    const first = reports.send(C, 13);
    reports.write(C, 13, '改一改');
    expect(reports.get(C, 13)).toEqual({ note: '好了', sending: true, failure: null });
    expect(await reports.send(C, 13)).toBe(false);
    expect(await first).toBe(true);
    expect(state.asked).toBe(1);
  });

  it('没发成功：附言还在，写明原因；改了附言，那句原因就收起', async () => {
    const { reports, state } = host();
    reports.write(C, 13, '好了');
    state.fault = 'refused';
    expect(await reports.send(C, 13)).toBe(false);
    expect(reports.get(C, 13)).toEqual({ note: '好了', sending: false, failure: '没发出去：没有这个 Flag' });
    state.fault = 'changed';
    await reports.send(C, 13);
    expect(reports.get(C, 13).failure).toBe('没发出去：连接换过了，可以再点一次');
    state.fault = 'lost-before';
    await reports.send(C, 13);
    expect(reports.get(C, 13).failure).toBe('不确定送到没有：连不上主机。Thread 里没出现再点一次');
    reports.write(C, 13, '都好了');
    expect(reports.get(C, 13)).toEqual({ note: '都好了', sending: false, failure: null });
  });

  it('其实已经送到的：读到报告以后，附言和原因一起收起，之后同样的附言是新的一次', async () => {
    const { reports, state, messages } = host();
    state.fault = 'lost-after';
    await reports.send(C, 13);
    reports.write(C, 15, '还没发的');
    const reported = { entry: 8, at: '2026-12-24T08:02:00.000Z', checking: false };
    reports.settle(C, [flag(13, '试一次', { reported }), flag(15, '转告', { reported })]);
    expect(reports.get(C, 13)).toEqual({ note: '', sending: false, failure: null });
    // Reported somewhere else: what is written here was in no message.
    expect(reports.get(C, 15).note).toBe('还没发的');
    // The Coordinator asked again: the next report is one of its own.
    state.fault = 'ok';
    expect(await reports.send(C, 13)).toBe(true);
    expect(messages()).toHaveLength(2);
  });

  it('退出登录：全部清空，还在路上的回来了也不写回', async () => {
    const { reports, state } = host();
    reports.write(C, 13, '好了');
    state.fault = 'refused';
    const sent = reports.send(C, 13);
    reports.clear();
    await sent;
    expect(reports.get(C, 13)).toEqual({ note: '', sending: false, failure: null });
  });

  it('同一句附言不管失败几次、怎么失败，最后只有一条消息', async () => {
    const faults = fc.array(fc.constantFrom<Fault>('refused', 'lost-before', 'lost-after', 'changed'), {
      maxLength: 6,
    });
    await fc.assert(
      fc.asyncProperty(faults, fc.string(), async (before, note) => {
        const { reports, state, messages } = host();
        reports.write(C, 13, note);
        for (const fault of before) {
          state.fault = fault;
          expect(await reports.send(C, 13)).toBe(false);
          expect(reports.get(C, 13).note).toBe(note);
          expect(reports.get(C, 13).failure).not.toBeNull();
        }
        state.fault = 'ok';
        expect(await reports.send(C, 13)).toBe(true);
        expect(messages()).toEqual([{ flag: 'F13', note }]);
      }),
      { seed: 151, numRuns: 60 },
    );
  });
});
