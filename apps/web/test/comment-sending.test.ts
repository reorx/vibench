import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { ApiError } from '../src/lib/api/client.ts';
import type { CoordinatorMessageInput } from '../src/lib/api/types.ts';
import type { DraftPicture } from '../src/lib/comment-pictures.ts';
import { createCommentSender } from '../src/lib/comment-sending.ts';
import type { Going } from '../src/lib/coordinator-annotations.ts';
import { annotationFailure } from '../src/lib/coordinator-error.ts';

// Sending comments with pictures (kb/plans/2026-12-23-viewer-annotation/index.md 功能 5): the pictures first, then the
// message; what did not go goes once, however often it is pressed.

const C = 'c1';
const picture = (id: string, name = `${id}.png`): DraftPicture => ({ id, name, width: 800, height: 600 });
const going = (text: string, ...wordPictures: DraftPicture[]): Going[] => [
  { artifact: 'A3-2', words: text, wordPictures, annotations: [], items: [], marks: [], verdict: null },
];

type Fault = 'ok' | 'upload' | 'refused' | 'lost-before' | 'lost-after' | 'invalid';

/** A host as the Server is: an upload is one message's, and a message sent again under its `sendId` is the first one. */
function host() {
  const uploads = new Map<string, { name: string; bytes: string; free: boolean }>();
  const written = new Map<string, { seq: number; names: string[]; bytes: string[]; body: CoordinatorMessageInput }>();
  const state = { fault: 'ok' as Fault, uploaded: 0, asked: 0 };
  const lost = () => new ApiError(0, 'network_error', '连不上主机');
  const sender = createCommentSender({
    read: async (_, { id }) => (id.startsWith('gone') ? undefined : new Blob([id], { type: 'image/png' })),
    upload: async (blob, { name }) => {
      if (state.fault === 'upload') throw lost();
      state.uploaded += 1;
      const id = `upl_${state.uploaded}`;
      uploads.set(id, { name, bytes: await blob.text(), free: true });
      return { id };
    },
    say: async (_, attachments, target) => {
      state.asked += 1;
      if (state.fault === 'refused') throw new ApiError(409, 'review_not_open', '撤回了');
      if (state.fault === 'lost-before') throw lost();
      const before = written.get(target.sendId!);
      if (before) return { seq: before.seq };
      const held = attachments.map((id) => uploads.get(id));
      if (
        state.fault === 'invalid' ||
        held.some((each) => !each?.free) ||
        new Set(held.map((each) => each!.name)).size < held.length
      )
        throw new ApiError(409, 'attachments_invalid', '附件不在了');
      for (const each of held) each!.free = false;
      const seq = written.size + 1;
      const entry = {
        seq,
        names: held.map((each) => each!.name),
        bytes: held.map((each) => each!.bytes),
        body: { text: '', ...target },
      };
      written.set(target.sendId!, entry);
      if (state.fault === 'lost-after') throw lost();
      return { seq };
    },
    newId: () => `send-${written.size}-${state.asked}-${state.uploaded}`,
  });
  const press = async (what: Going[], fault: Fault = 'ok') => {
    state.fault = fault;
    return sender(C, what).then(
      ({ seq }) => seq,
      (error: unknown) => annotationFailure(error),
    );
  };
  return { press, state, messages: () => [...written.values()] };
}

describe('发出意见', () => {
  it('先传图，再发一条消息；同名的图各有各的名字，序号指着它们', async () => {
    const { press, messages } = host();
    expect(await press(going('一句', picture('a', 'image.png'), picture('b', 'image.png')))).toBe(1);
    expect(messages()).toMatchObject([
      {
        names: ['image.png', 'image-2.png'],
        bytes: ['a', 'b'],
        body: { refs: [{ to: 'A3-2', text: '一句', images: [0, 1] }] },
      },
    ]);
  });

  it('有一张没传成：不发，写明是哪张；再点一次，传好的不重传', async () => {
    const { press, state, messages } = host();
    expect(await press(going('一句', picture('a'), picture('b')), 'upload')).toBe(
      '没发出去：图片 a.png 没传成，连不上主机。你处理的都还在，可以再发',
    );
    expect(state.asked).toBe(0);
    expect(await press(going('一句', picture('a'), picture('b')), 'refused')).toContain('没发出去');
    expect(await press(going('改过', picture('a'), picture('b'), picture('c')))).toBe(1);
    expect(state.uploaded).toBe(3);
    expect(messages()[0]!.bytes).toEqual(['a', 'b', 'c']);
  });

  it('图片在浏览器里找不到了：不发，说要去掉哪张', async () => {
    const { press, state } = host();
    expect(await press(going('一句', picture('gone', '截图.png')))).toBe(
      '没发出去：图片 截图.png 在这个浏览器里找不到了，去掉它才能发。你处理的都还在，可以再发',
    );
    expect(state.uploaded).toBe(0);
  });

  it('没听到回答又点一次：没改就还是那一条；改过是新的一条，图重新传', async () => {
    const { press, state, messages } = host();
    expect(await press(going('一句', picture('a')), 'lost-after')).toContain('不确定送到没有');
    expect(await press(going('一句', picture('a')))).toBe(1);
    expect([messages().length, state.uploaded]).toEqual([1, 1]);
    expect(await press(going('二句', picture('b')), 'lost-after')).toContain('不确定送到没有');
    expect(await press(going('改过', picture('b')))).toBe(3);
    expect(messages().map(({ bytes }) => bytes)).toEqual([['a'], ['b'], ['b']]);
  });

  it('传过的过期了：再点一次重新传', async () => {
    const { press, state } = host();
    expect(await press(going('一句', picture('a')), 'invalid')).toContain('没发出去');
    expect(await press(going('一句', picture('a')))).toBe(1);
    expect(state.uploaded).toBe(2);
  });

  it('任意失败、改动之后发成：主机上每次内容只有一条，图都是它自己的', async () => {
    const step = fc.record({
      text: fc.constantFrom('一', '二'),
      count: fc.nat({ max: 3 }),
      fault: fc.constantFrom<Fault>('ok', 'upload', 'refused', 'lost-before', 'lost-after', 'invalid'),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 8 }), async (steps) => {
        const { press, messages } = host();
        let sure = 0;
        /** What the last press left in doubt: pressed again as it was, it is the same message. */
        let doubt: string | null = null;
        for (const { text, count, fault } of steps) {
          const what = going(text, ...Array.from({ length: count }, (_, n) => picture(`p${n}`, 'image.png')));
          const before = messages().length;
          const answer = await press(what, fault);
          const print = `${text}${count}`;
          if (typeof answer === 'number') {
            sure += 1;
            if (doubt === print) expect(messages().length).toBe(before);
            else expect(messages().length).toBe(before + 1);
            const said = messages().find(({ seq }) => seq === answer)!;
            expect(said.bytes).toEqual(Array.from({ length: count }, (_, n) => `p${n}`));
            expect(said.body.refs).toEqual([
              { to: 'A3-2', text, ...(count > 0 && { images: Array.from({ length: count }, (_, n) => n) }) },
            ]);
            doubt = null;
          } else if (messages().length > before) doubt = print;
          else if (doubt !== print) doubt = null;
        }
        expect(messages().length).toBeGreaterThanOrEqual(sure);
      }),
    );
  });
});
