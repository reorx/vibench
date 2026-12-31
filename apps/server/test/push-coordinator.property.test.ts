import { describe, expect, it } from '@vibench/test-kit';
import { PUSH_PAYLOAD_LIMIT } from '@vibench/connection/push';
import { API_VERSION } from '@vibench/connection/version';
import {
  coordinatorAtLimit,
  coordinatorNotices,
  digest,
  PUSH_FIXTURE_HOST_ID,
} from '@vibench/connection/fixtures/push';
import type { PushNoticeContent } from '@vibench/http';
import { fitCoordinatorNotice } from '../src/domain/push.ts';

// A Coordinator's push cut to fit (kb/plans/coordinator/http-and-push.md「通知」的内容): against the longest
// envelope (a hosted one), the title to 80 characters, then the text to as many whole characters as fit; IDs
// never cut. The rule holds for any title and text: random ones from fixed seeds, the same every run.
// VIBENCH_PROPERTY_RUNS=<n> tries more.

type Notice = Extract<PushNoticeContent, { kind: 'coordinator' }>;
const RUNS = Number(process.env.VIBENCH_PROPERTY_RUNS ?? 300);
const FIRST_SEED = Number(process.env.VIBENCH_PROPERTY_SEED ?? 20261214);

const hostedBytes = (notice: Notice) =>
  Buffer.byteLength(JSON.stringify({ apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice }));
const chars = (text: string) => [...text];

describe('a Coordinator push cut to fit', () => {
  it('the fixtures fit as they are, the one at the limit too; one character more is cut back to it', () => {
    for (const notice of [...Object.values(coordinatorNotices), coordinatorAtLimit])
      expect(fitCoordinatorNotice(notice)).toEqual(notice);
    expect(hostedBytes(coordinatorAtLimit)).toBe(PUSH_PAYLOAD_LIMIT);
    const over = { ...coordinatorAtLimit, text: coordinatorAtLimit.text + '回' };
    expect(fitCoordinatorNotice(over)).toEqual(coordinatorAtLimit);
  });

  it('a long title keeps 80 characters; an empty text fits; IDs too long throw rather than being cut', () => {
    const title = '标'.repeat(200);
    const fitted = fitCoordinatorNotice({
      ...coordinatorNotices.reply,
      coordinator: { ...coordinatorNotices.reply.coordinator, title },
    });
    expect(fitted.coordinator.title).toBe('标'.repeat(80));
    expect(fitCoordinatorNotice({ ...coordinatorNotices.flag, text: '' }).text).toBe('');
    expect(() => fitCoordinatorNotice({ ...coordinatorNotices.flag, ref: 'F' + '9'.repeat(3000) })).toThrow();
  });

  it('bounds hosted digests even for long project names, without changing the original', () => {
    for (const unit of ['🪵', '长', '\\', '\u0001']) {
      const title = unit.repeat(200);
      const across = {
        ...digest.question.across,
        top: digest.question.across.top.map((t) => ({ ...t, title, project: title })),
      };
      const fitted = fitCoordinatorNotice({
        ...digest,
        coordinator: { ...digest.coordinator, title, project: title },
        question: { ...digest.question, across },
        text: unit.repeat(3000),
      });
      expect(hostedBytes(fitted)).toBeLessThanOrEqual(PUSH_PAYLOAD_LIMIT);
      expect(fitted.question!.across!.top.map((t) => t.title)).toEqual(Array(2).fill(unit.repeat(80)));
      expect(across.top[0]!.title).toBe(title);
    }
  });

  it('for any title and text: fits, IDs whole, title and text whole-character prefixes, the text as long as fits', () => {
    const notices: Notice[] = [
      ...Object.values(coordinatorNotices),
      digest,
      { ...coordinatorNotices.question, event: 'question_reminder' },
    ];
    for (let run = 0; run < RUNS; run++) {
      const random = generator(FIRST_SEED + run);
      const input: Notice = {
        ...pick(random, notices),
        coordinator: { id: coordinatorNotices.reply.coordinator.id, title: random() < 0.2 ? null : text(random, 160) },
        text: text(random, 1600),
      };
      const fitted = fitCoordinatorNotice(input);
      const label = `seed ${FIRST_SEED + run}`;
      expect(hostedBytes(fitted), label).toBeLessThanOrEqual(PUSH_PAYLOAD_LIMIT);
      expect({ ...fitted, coordinator: { ...fitted.coordinator, title: null }, text: '' }, label).toEqual({
        ...input,
        coordinator: { ...input.coordinator, title: null },
        text: '',
      });
      expect(fitted.coordinator.title, label).toBe(
        input.coordinator.title === null ? null : chars(input.coordinator.title).slice(0, 80).join(''),
      );
      const kept = chars(fitted.text);
      expect(kept, label).toEqual(chars(input.text).slice(0, kept.length));
      if (kept.length < chars(input.text).length) {
        const one = {
          ...fitted,
          text: chars(input.text)
            .slice(0, kept.length + 1)
            .join(''),
        };
        expect(hostedBytes(one), label).toBeGreaterThan(PUSH_PAYLOAD_LIMIT);
      }
    }
  });
});

/** mulberry32: a small deterministic generator. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

/** Up to max characters of every width JSON can make: ASCII, escapes, CJK, emoji (surrogate pairs). */
function text(random: () => number, max: number): string {
  const pieces = ['a', 'Z', ' ', '"', '\\', '\n', '\u0001', 'é', '中', '回', '🪵', '👩‍💻', ' '];
  const length = Math.floor(random() * max);
  let out = '';
  for (let n = 0; n < length; n++) out += pick(random, pieces);
  return out;
}
